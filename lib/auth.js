'use strict';

const crypto = require('node:crypto');
const { FirebaseError } = require('./firebase');
const {
  AccessError, fail, requireAdmin, textValue, choice,
  firstRecord, freshActor,
} = require('./helpers');
const { userLinked, ensureUnique } = require('./admin');

function hashKey(email, ip) {
  return crypto.createHash('sha256').update(`${email.trim().toLowerCase()}|${ip}`).digest('hex');
}

async function loginUser(db, authClient, email, password, ip) {
  const key = hashKey(email, ip);
  const nowSec = Math.floor(Date.now() / 1000);
  const allowed = await db.transaction(async () => {
    let attempt = (await db.get('login_attempts', key)) || { failures: 0, started_at: nowSec };
    if (nowSec - Number(attempt.started_at) >= 900) {
      attempt = { failures: 0, started_at: nowSec };
    }
    if (Number(attempt.failures) >= 5) return false;
    attempt.failures = Number(attempt.failures) + 1;
    db.set('login_attempts', key, attempt);
    return true;
  });
  if (!allowed) fail('email', 'Terlalu banyak percobaan. Coba lagi setelah 15 menit.');

  let account;
  try {
    account = await authClient.signIn(email.trim().toLowerCase(), password);
  } catch (err) {
    if (err instanceof FirebaseError && ['UNAVAILABLE', 'RESOURCE_EXHAUSTED', 'PERMISSION_DENIED', 'CONFIGURATION'].includes(err.status)) {
      throw err;
    }
    fail('email', 'Email atau kata sandi tidak cocok.');
  }

  const user = await firstRecord(db, 'users', { auth_uid: account.localId });
  if (!user || user.disabled) {
    fail('email', 'Akun belum memiliki akses aplikasi. Hubungi admin.');
  }

  await db.transaction(async () => {
    db.delete('login_attempts', key);
  });

  const parts = String(account.idToken || '').split('.');
  let payload = null;
  if (parts.length === 3) {
    try {
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      payload = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
    } catch {}
  }
  if (!payload || !Number.isFinite(Number(payload.auth_time))) {
    throw new FirebaseError('INVALID_RESPONSE');
  }
  const remote = await authClient.lookup(user.auth_uid);
  if (!remote || remote.disabled || Number(remote.validSince || 0) > Number(payload.auth_time)) {
    fail('email', 'Sesi Firebase berubah. Coba masuk kembali.');
  }
  return { ...user, auth_time: Number(payload.auth_time) };
}

function userInput(input, isNew) {
  const name = textValue(input, 'name');
  const email = textValue(input, 'email', 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('email', 'Alamat email tidak valid.');
  const role = choice(input, 'role', ['admin', 'dpl', 'lp2m', 'mahasiswa']);
  const password = input.password ?? '';
  if (typeof password !== 'string' || (isNew && password === '') || (password !== '' && (password.length < 12 || password.length > 72))) {
    fail('password', 'Gunakan kata sandi 12 sampai 72 karakter.');
  }
  return { name, email, role, password };
}

async function assertUserRoleChange(db, actor, record, role) {
  if (record.role !== role && (Number(record.id) === Number(actor.id) || (await userLinked(db, Number(record.id))))) {
    fail('role', 'Peran akun sendiri atau akun yang terhubung ke KKN tidak dapat diubah.');
  }
}

async function accountError(db, id, operation, error) {
  if (error instanceof FirebaseError && error.httpStatus >= 400 && error.httpStatus < 500) {
    await db.transaction(async () => {
      const record = await db.get('users', id);
      if (record && record.auth_op === operation) {
        record.auth_pending = false;
        db.set('users', id, record);
      }
    });
  }
  if (error instanceof FirebaseError && ['EMAIL_EXISTS', 'EMAIL_ALREADY_EXISTS'].includes(error.status)) {
    fail('email', 'Email sudah digunakan di Firebase Authentication.');
  }
  fail('record', 'Sinkronisasi akun Firebase belum selesai. Periksa koneksi dan konfigurasi. Buka Ubah, lalu ulangi penyimpanan. Jika koneksi terputus, tunggu dua menit sebelum mencoba kembali.');
}

async function saveUser(db, authClient, actor, id, input) {
  requireAdmin(actor);
  const data = userInput(input, !id);
  const operation = crypto.randomBytes(16).toString('hex');
  const uid = `kkn-${crypto.randomBytes(16).toString('hex')}`;

  const record = await db.transaction(async () => {
    const admin = await freshActor(db, actor);
    requireAdmin(admin);
    const current = id ? await db.get('users', id) : null;
    if (id && !current) fail('record', 'Data tidak ditemukan.');
    const nowSec = Math.floor(Date.now() / 1000);
    if (current) {
      if (current.auth_pending && nowSec - Number(current.auth_started || 0) < 120) {
        fail('record', 'Sinkronisasi akun sedang berlangsung. Tunggu dua menit jika koneksi sebelumnya terputus.');
      }
      await assertUserRoleChange(db, admin, current, data.role);
    }
    await ensureUnique(db, 'users', { email: data.email }, id);
    const newId = id || (await db.nextId('users'));
    const nextRec = current
      ? { ...current }
      : { id: newId, name: data.name, email: data.email, role: data.role, auth_uid: uid, disabled: true };
    nextRec.session_version = operation;
    nextRec.auth_pending = true;
    nextRec.auth_op = operation;
    nextRec.auth_started = nowSec;
    db.set('users', newId, nextRec);
    return nextRec;
  });

  const savedId = Number(record.id);
  try {
    const account = await authClient.lookup(record.auth_uid);
    if (!account) {
      if (data.password === '') fail('password', 'Akun belum tersimpan di Authentication. Isi kata sandi untuk menyelesaikan pembuatan akun.');
      await authClient.createUser(data.email, data.password, data.name, record.auth_uid);
    } else {
      const fields = { email: data.email, displayName: data.name };
      if (data.password !== '') fields.password = data.password;
      await authClient.updateUser(record.auth_uid, fields);
    }
  } catch (err) {
    if (err instanceof FirebaseError) await accountError(db, savedId, operation, err);
    throw err;
  }

  await db.transaction(async () => {
    const current = await db.get('users', savedId);
    if (!current || current.auth_op !== operation) fail('record', 'Data akun berubah. Ulangi penyimpanan.');
    const authActor = Number(actor.id) === savedId ? { ...actor, session_version: operation } : actor;
    requireAdmin(await freshActor(db, authActor));
    await assertUserRoleChange(db, actor, current, data.role);
    await ensureUnique(db, 'users', { email: data.email }, savedId);
    db.set('users', savedId, {
      ...current,
      name: data.name,
      email: data.email,
      role: data.role,
      disabled: false,
      auth_pending: false,
      auth_op: null,
      session_version: crypto.randomBytes(16).toString('hex'),
    });
  });
}

async function deleteUser(db, authClient, actor, id) {
  const operation = crypto.randomBytes(16).toString('hex');
  const record = await db.transaction(async () => {
    requireAdmin(await freshActor(db, actor));
    const current = await db.get('users', id);
    if (!current) fail('record', 'Data tidak ditemukan.');
    if (id === Number(actor.id) || (await userLinked(db, id))) {
      fail('record', 'Akun sendiri atau akun yang terhubung tidak dapat dihapus.');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (current.auth_pending && nowSec - Number(current.auth_started || 0) < 120) {
      fail('record', 'Sinkronisasi akun sedang berlangsung.');
    }
    const updated = {
      ...current,
      disabled: true,
      session_version: operation,
      auth_op: operation,
      auth_pending: true,
      auth_started: nowSec,
    };
    db.set('users', id, updated);
    return updated;
  });

  try {
    if (await authClient.lookup(record.auth_uid)) {
      await authClient.deleteUser(record.auth_uid);
    }
  } catch (err) {
    if (err instanceof FirebaseError) await accountError(db, id, operation, err);
    throw err;
  }

  await db.transaction(async () => {
    requireAdmin(await freshActor(db, actor));
    const current = await db.get('users', id);
    if (!current || current.auth_op !== operation) fail('record', 'Data akun berubah. Muat ulang halaman.');
    if (await userLinked(db, id)) fail('record', 'Akun telah memiliki catatan terkait.');
    db.delete('users', id);
  });
}

async function changePassword(db, authClient, actor, input) {
  const current = input.current_password ?? '';
  const nextPw = input.password ?? '';
  const confirmation = input.password_confirmation ?? '';
  if (typeof current !== 'string' || typeof nextPw !== 'string' || typeof confirmation !== 'string') {
    fail('password', 'Isian kata sandi tidak valid.');
  }
  if (nextPw.length < 12 || nextPw.length > 72) fail('password', 'Gunakan kata sandi 12 sampai 72 karakter.');
  if (nextPw !== confirmation) fail('password_confirmation', 'Konfirmasi kata sandi belum sama.');

  const user = await freshActor(db, actor);
  let account;
  try {
    account = await authClient.signIn(user.email, current);
  } catch (err) {
    if (err instanceof FirebaseError && err.httpStatus >= 500) throw err;
    fail('current_password', 'Kata sandi saat ini tidak cocok.');
  }
  if (account.localId !== user.auth_uid) throw new AccessError('Identitas akun tidak sesuai.');

  const operation = await db.transaction(async () => {
    const fresh = await freshActor(db, actor);
    const nowSec = Math.floor(Date.now() / 1000);
    if (fresh.auth_pending && nowSec - Number(fresh.auth_started || 0) < 120) {
      fail('password', 'Perubahan akun lain sedang berlangsung. Coba kembali setelah dua menit.');
    }
    const op = crypto.randomBytes(16).toString('hex');
    db.set('users', Number(fresh.id), {
      ...fresh,
      session_version: op,
      auth_op: op,
      auth_pending: true,
      auth_started: nowSec,
    });
    return op;
  });

  try {
    await authClient.updatePassword(account.idToken, nextPw);
  } catch (err) {
    if (err instanceof FirebaseError) await accountError(db, Number(actor.id), operation, err);
    throw err;
  }

  await db.transaction(async () => {
    const fresh = await db.get('users', Number(actor.id));
    if (!fresh || fresh.auth_op !== operation) fail('password', 'Data akun berubah. Masuk kembali untuk memeriksa akun.');
    db.set('users', Number(actor.id), {
      ...fresh,
      auth_pending: false,
      auth_op: null,
      session_version: crypto.randomBytes(16).toString('hex'),
    });
  });
}

module.exports = { loginUser, saveUser, deleteUser, changePassword };

'use strict';

const crypto = require('node:crypto');

class FormError extends Error {
  constructor(errors) {
    super(Object.values(errors).join(' '));
    this.name = 'FormError';
    this.errors = errors;
  }
}

class AccessError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AccessError';
  }
}

function fail(field, message) {
  throw new FormError({ [field]: message });
}

function url(page, params = {}) {
  const qs = new URLSearchParams({ page, ...params });
  return `index.php?${qs.toString()}`;
}

function requireAdmin(user) {
  if (!user || user.role !== 'admin') {
    throw new AccessError('Halaman ini memerlukan akses administrator.');
  }
}

function csrfToken(session) {
  if (!session.csrf) {
    session.csrf = crypto.randomBytes(32).toString('hex');
  }
  return session.csrf;
}

function verifyCsrf(session, input) {
  const token = input && typeof input.csrf === 'string' ? input.csrf : '';
  const expected = csrfToken(session);
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new AccessError('Sesi formulir sudah berakhir. Muat ulang halaman lalu ulangi tindakan.');
  }
}

function textValue(input, field, max = 120, required = true) {
  const raw = input[field];
  if (typeof raw !== 'string') fail(field, 'Isian tidak valid.');
  const value = raw.trim();
  if ((required && value === '') || value.length > max) {
    fail(field, `Isi kolom ini dengan maksimal ${max} karakter.`);
  }
  return value;
}

function idValue(input, field) {
  const raw = input[field];
  if (raw === undefined || raw === null || !/^\d+$/.test(String(raw))) {
    fail(field, 'Pilih data yang valid.');
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) {
    fail(field, 'Pilih data yang valid.');
  }
  return n;
}

function choice(input, field, choices) {
  const value = textValue(input, field);
  if (!choices.includes(value)) {
    fail(field, 'Pilih salah satu opsi yang tersedia.');
  }
  return value;
}

function decimalValue(value, field, minimum, maximum) {
  const str = (value === undefined || value === null) ? '' : String(value);
  if (!/^\d{1,9}(?:\.\d{1,4})?$/.test(str)) {
    fail(field, 'Masukkan angka dengan paling banyak empat desimal.');
  }
  const number = Number(str);
  if (number < minimum || number > maximum) {
    fail(field, 'Nilai berada di luar batas yang diizinkan.');
  }
  return number;
}

function fmt(value, decimals = 0) {
  const num = Number(value || 0);
  const fixed = num.toFixed(decimals);
  const [intPart, decPart] = fixed.split('.');
  const withDots = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return decPart !== undefined ? `${withDots},${decPart}` : withDots;
}

function statusLabel(status) {
  return {
    draft: 'Penilaian DM',
    open: 'Konsensus Borda Siap',
    closed: 'Selesai',
    published: 'Dipublikasikan',
  }[status] || status;
}

function roleLabel(role) {
  return {
    admin: 'Admin',
    dpl: 'Dosen Pembimbing (DPL)',
    lp2m: 'Dosen LP2M',
    mahasiswa: 'Ketua KKN (Mahasiswa)',
  }[role] || (role ? role.charAt(0).toUpperCase() + role.slice(1) : '');
}

function oldVal(input, field, fallback = '') {
  const v = input && input[field];
  return (v !== undefined && v !== null && typeof v !== 'object') ? v : fallback;
}

async function records(db, collection, filters = {}) {
  const rows = await db.all(collection);
  const filtered = rows.filter((row) => {
    for (const [k, v] of Object.entries(filters)) {
      if (!(k in row) || String(row[k]) !== String(v)) return false;
    }
    return true;
  });
  filtered.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return filtered;
}

async function findRecord(db, collection, id) {
  if (!id) return null;
  return db.get(collection, id);
}

async function firstRecord(db, collection, filters) {
  const list = await records(db, collection, filters);
  return list[0] || null;
}

async function freshActor(db, actor) {
  const user = await db.get('users', Number(actor.id));
  const a = Buffer.from(String((user && user.session_version) || ''));
  const b = Buffer.from(String(actor.session_version || ''));
  if (!user || user.disabled || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new AccessError('Akses akun berubah. Masuk kembali.');
  }
  return user;
}

async function canAccessGroup(db, group, user) {
  if (user.role === 'admin' || user.role === 'lp2m') return true;
  if (user.role === 'dpl') {
    const dplId = Number(group.dpl_id ?? group.lecturer_id ?? 0);
    return dplId === Number(user.id) || dplId === 0;
  }
  if (user.role === 'mahasiswa') {
    if (Number(group.leader_id || 0) === Number(user.id) || !group.leader_id) return true;
    return Boolean(await firstRecord(db, 'members', { group_id: group.id, user_id: user.id }));
  }
  return false;
}

async function getGroup(db, id, user) {
  const group = await db.get('groups', id);
  if (!group || !(await canAccessGroup(db, group, user))) {
    throw new AccessError('Kelompok tidak ditemukan atau akun Anda tidak memiliki akses.');
  }
  const period = await db.get('periods', Number(group.period_id));
  if (!period) throw new Error('Periode kelompok tidak ditemukan.');
  return {
    ...group,
    period_name: period.name,
    candidate_limit: period.candidate_limit,
    tie_break: period.tie_break,
    locked_at: period.locked_at,
  };
}

async function visibleGroups(db, user) {
  const groups = [];
  const allGroups = await records(db, 'groups');
  for (const group of allGroups) {
    if (!(await canAccessGroup(db, group, user))) continue;
    const period = await db.get('periods', Number(group.period_id));
    const members = await records(db, 'members', { group_id: group.id });
    groups.push({
      ...group,
      period_name: period ? period.name : '',
      member_count: members.length,
    });
  }
  return groups;
}

async function groupMembers(db, groupId) {
  const users = [];
  const members = await records(db, 'members', { group_id: groupId });
  for (const m of members) {
    const u = await db.get('users', Number(m.user_id));
    if (u) users.push(u);
  }
  users.sort((a, b) => a.name.localeCompare(b.name));
  return users;
}

async function lockPeriod(db, id) {
  const period = await db.get('periods', id);
  if (!period) fail('period_id', 'Periode tidak ditemukan.');
  if (period.locked_at) fail('record', 'Data periode terkunci setelah keputusan disahkan.');
  return period;
}

function formatDateTimeId(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr.replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return dateStr;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatShortDateId(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr.replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return dateStr;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function nowJakarta() {
  const d = new Date(Date.now() + 7 * 3600 * 1000);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Mencatat aktivitas perubahan ke koleksi audit_logs secara atomik.
 */
async function logAudit(db, actor, { action, activity, status = 'Selesai', groupId = null }) {
  try {
    await db.transaction(async () => {
      const id = await db.nextId('audit_logs');
      await db.create('audit_logs', id, {
        id,
        created_at: nowJakarta(),
        user_id: Number(actor.id),
        user_name: String(actor.name || ''),
        role: String(actor.role || ''),
        action: String(action || ''),
        activity: String(activity || ''),
        status: String(status || 'Selesai'),
        group_id: groupId !== null && groupId !== undefined ? Number(groupId) : null,
      });
    });
  } catch {
    // Kegagalan pencatatan log tidak menggagalkan transaksi utama.
  }
}

module.exports = {
  FormError, AccessError, fail, url, requireAdmin, csrfToken, verifyCsrf,
  textValue, idValue, choice, decimalValue, fmt, statusLabel, roleLabel, oldVal,
  records, findRecord, firstRecord, freshActor, canAccessGroup, getGroup,
  visibleGroups, groupMembers, lockPeriod, formatDateTimeId, formatShortDateId,
  nowJakarta, logAudit,
};

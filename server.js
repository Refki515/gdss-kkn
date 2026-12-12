'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const cookieSession = require('cookie-session');
const ejs = require('ejs');

const { FirebaseError, FirebaseStore, FirebaseAuth } = require('./lib/firebase');
const {
  FormError, AccessError, url, requireAdmin, verifyCsrf, textValue, idValue,
  records, findRecord, freshActor, getGroup, visibleGroups, groupMembers, logAudit,
} = require('./lib/helpers');
const {
  groupDmCalculations, groupBordaCalculation, assessGroup, calcBorda, accBorda,
  voteGroup, changeVoting,
} = require('./lib/decision');
const {
  adminSections, adminFields, saveRecord, deleteRecord, changeMember,
} = require('./lib/admin');
const { loginUser, changePassword } = require('./lib/auth');
const { createViewHelpers } = require('./lib/viewHelpers');

const app = express();
const PORT = Number(process.env.PORT || 3000);

function loadConfig() {
  let config = {
    project_id: process.env.FIREBASE_PROJECT_ID || '',
    api_key: process.env.FIREBASE_API_KEY || '',
    database_id: process.env.FIREBASE_DATABASE_ID || '(default)',
    service_account: process.env.FIREBASE_SERVICE_ACCOUNT || '',
    service_account_json: process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '',
    emulator: process.env.FIREBASE_EMULATOR === 'true',
  };
  const localPath = path.join(__dirname, 'config.local.json');
  if (fs.existsSync(localPath)) {
    try {
      const local = JSON.parse(fs.readFileSync(localPath, 'utf8'));
      config = { ...config, ...local };
    } catch {}
  }
  return config;
}

app.set('trust proxy', 1);
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; font-src 'self'; form-action 'self'; base-uri 'self'; frame-ancestors 'self'"
  );
  res.setHeader('Cache-Control', 'no-store');
  next();
});

app.use(cookieSession({
  name: 'gdss_kkn_session',
  keys: [process.env.SESSION_SECRET || 'gdss-kkn-node-secret-key-2026'],
  httpOnly: true,
  sameSite: 'lax',
  secure: Boolean(process.env.VERCEL),
  maxAge: 8 * 60 * 60 * 1000,
}));

async function renderPage(res, view, locals) {
  const viewsDir = path.join(__dirname, 'views');
  const body = await ejs.renderFile(path.join(viewsDir, `${view}.ejs`), locals, { views: [viewsDir] });
  const html = await ejs.renderFile(path.join(viewsDir, 'layout.ejs'), { ...locals, body }, { views: [viewsDir] });
  res.send(html);
}

async function handleApp(req, res) {
  let page = typeof req.query.page === 'string' ? req.query.page : 'home';
  let user = null;
  let db = null;
  let authClient = null;
  let errors = {};
  let title = 'GDSS KKN';
  let view = page;
  let section = 'periode';
  let editId = null;
  let group = null;
  let errorMessage = '';
  const input = req.method === 'POST' ? (req.body || {}) : {};
  const notice = req.session.notice || null;
  delete req.session.notice;

  const viewHelpers = createViewHelpers(req.session, req.originalUrl || '/');
  const baseLocals = () => ({
    ...viewHelpers,
    page, user, db, errors, title, input, notice,
    section, editId, group, errorMessage,
    adminSections: adminSections(),
  });

  try {
    const config = loadConfig();
    const missingCreds = !config.project_id || (!config.emulator && (!config.api_key || (!config.service_account && !config.service_account_json)));
    if (missingCreds) {
      page = 'setup';
      view = 'setup';
      title = 'Hubungkan Firebase';
    } else {
      db = new FirebaseStore(config);
      authClient = new FirebaseAuth(config);

      if (req.session.user_id) {
        const sessUser = await db.get('users', Number(req.session.user_id));
        const remote = sessUser ? await authClient.lookup(sessUser.auth_uid) : null;
        const nowSec = Math.floor(Date.now() / 1000);
        const sessVer = String(req.session.session_version || '');
        const userVer = String((sessUser && sessUser.session_version) || '');
        const verMatch = sessVer.length > 0 && sessVer.length === userVer.length &&
          crypto.timingSafeEqual(Buffer.from(sessVer), Buffer.from(userVer));

        if (
          !sessUser || sessUser.disabled || !remote || remote.disabled ||
          sessUser.auth_uid !== req.session.auth_uid ||
          Number(remote.validSince || 0) > Number(req.session.auth_time || 0) ||
          nowSec >= Number(req.session.expires_at || 0) ||
          !verMatch
        ) {
          delete req.session.user_id;
          delete req.session.session_version;
          user = null;
        } else {
          user = sessUser;
        }
      }

      if (!['home', 'login', 'dashboard', 'groups', 'group', 'admin', 'profile'].includes(page)) {
        throw new AccessError('Halaman tidak ditemukan.');
      }
      if (!['home', 'login'].includes(page) && !user) {
        return res.redirect(303, url('login'));
      }
      if (page === 'login' && user) {
        return res.redirect(303, url('dashboard'));
      }
      if (page === 'admin') {
        requireAdmin(user);
        section = typeof req.query.section === 'string' ? req.query.section : 'periode';
        if (!adminSections()[section]) throw new AccessError('Bagian tidak ditemukan.');
        editId = req.query.edit !== undefined ? idValue(req.query, 'edit') : null;
      }
      if (page === 'group') {
        group = await getGroup(db, idValue(req.query, 'id'), user);
      }

      if (req.method === 'POST') {
        verifyCsrf(req.session, input);
        const action = textValue(input, 'action', 32);
        try {
          if (page === 'login' && action === 'login') {
            const password = input.password ?? '';
            if (typeof password !== 'string' || password.length > 1024) fail('password', 'Kata sandi tidak valid.');
            const account = await loginUser(db, authClient, textValue(input, 'email', 254), password, req.ip || 'local');
            req.session.user_id = account.id;
            req.session.session_version = account.session_version;
            req.session.auth_uid = account.auth_uid;
            req.session.auth_time = account.auth_time;
            req.session.expires_at = Math.floor(Date.now() / 1000) + 28800;
            req.session.csrf = crypto.randomBytes(32).toString('hex');
            return res.redirect(303, url('dashboard'));
          }
          if (!user) throw new AccessError('Masuk terlebih dahulu.');
          if (action === 'logout') {
            req.session = null;
            return res.redirect(303, url('login'));
          }
          if (page === 'profile' && action === 'password') {
            await changePassword(db, authClient, user, input);
            await logAudit(db, user, {
              action,
              activity: 'Mengganti kata sandi akun',
              status: 'Selesai',
            });
            req.session.user_id = null;
            req.session.session_version = null;
            req.session.notice = 'Kata sandi berhasil diganti. Masuk kembali dengan kata sandi baru.';
            return res.redirect(303, url('login'));
          } else if (page === 'group') {
            const groupId = Number(group.id);
            const gLabel = `${group.code} (${group.name})`;
            let auditMeta = null;
            if (action === 'assess') {
              await assessGroup(db, user, groupId, input);
              auditMeta = { activity: `Mengirim penilaian TOPSIS pada ${gLabel}`, status: 'Selesai' };
            } else if (action === 'calc_borda') {
              await calcBorda(db, user, groupId);
              auditMeta = { activity: `Menghitung hasil konsensus Borda pada ${gLabel}`, status: 'Selesai' };
            } else if (action === 'acc_borda' || action === 'cancel_acc_borda') {
              await accBorda(db, user, groupId, action === 'cancel_acc_borda');
              auditMeta = action === 'acc_borda'
                ? { activity: `Menyetujui hasil konsensus Borda pada ${gLabel}`, status: 'Disetujui' }
                : { activity: `Membatalkan persetujuan hasil Borda pada ${gLabel}`, status: 'Dibatalkan' };
            } else if (['open', 'close', 'publish', 'unpublish', 'resolve'].includes(action)) {
              if (input.confirm !== '1') fail('confirm', 'Centang konfirmasi untuk melanjutkan.');
              await changeVoting(db, user, groupId, action);
              const statusMap = {
                publish: { activity: `Mengesahkan & memublikasikan keputusan ${gLabel}`, status: 'Disahkan' },
                unpublish: { activity: `Membatalkan publikasi keputusan ${gLabel}`, status: 'Dibatalkan' },
                open: { activity: `Membuka sesi keputusan ${gLabel}`, status: 'Selesai' },
                close: { activity: `Menutup sesi keputusan ${gLabel}`, status: 'Selesai' },
                resolve: { activity: `Menetapkan hasil seri ${gLabel}`, status: 'Disahkan' },
              };
              auditMeta = statusMap[action];
            } else if (action === 'add_member' || action === 'remove_member') {
              const memberId = idValue(input, 'user_id');
              await changeMember(db, user, groupId, memberId, action === 'remove_member');
              auditMeta = {
                activity: `${action === 'add_member' ? 'Menambah' : 'Mengeluarkan'} anggota (#${memberId}) pada ${gLabel}`,
                status: 'Tersimpan',
              };
            } else {
              throw new AccessError('Tindakan tidak ditemukan.');
            }
            if (auditMeta) await logAudit(db, user, { action, ...auditMeta, groupId });
            req.session.notice = 'Perubahan berhasil disimpan.';
            return res.redirect(303, url('group', { id: groupId }));
          } else if (page === 'admin') {
            const secTitle = adminSections()[section].title.toLowerCase();
            if (action === 'save') {
              await saveRecord(db, authClient, user, section, editId, input);
              const itemName = typeof input.name === 'string' && input.name.trim() ? ` (${input.name.trim()})` : '';
              await logAudit(db, user, {
                action,
                activity: `${editId ? 'Memperbarui' : 'Menambahkan'} data ${secTitle}${itemName}`,
                status: 'Tersimpan',
                groupId: section === 'kelompok' && editId ? Number(editId) : null,
              });
            } else if (action === 'delete') {
              if (input.confirm !== '1') fail('confirm', 'Centang konfirmasi hapus terlebih dahulu.');
              const recId = idValue(input, 'record_id');
              await deleteRecord(db, authClient, user, section, recId);
              await logAudit(db, user, {
                action,
                activity: `Menghapus data ${secTitle} (#${recId})`,
                status: 'Dihapus',
              });
            } else {
              throw new AccessError('Tindakan tidak ditemukan.');
            }
            req.session.notice = 'Data berhasil disimpan.';
            return res.redirect(303, url('admin', { section }));
          } else {
            throw new AccessError('Tindakan tidak ditemukan.');
          }
        } catch (err) {
          if (err instanceof FormError) {
            res.status(422);
            errors = err.errors;
          } else {
            throw err;
          }
        }
      }

      const titles = {
        home: 'Pemilihan lokasi KKN',
        login: 'Masuk',
        dashboard: 'Ringkasan',
        groups: 'Kelompok dan keputusan',
        group: (group && group.name) || 'Kelompok',
        admin: adminSections()[section]?.title || 'Administrasi',
        profile: 'Akun saya',
      };
      title = titles[page] || 'GDSS KKN';
    }

    // Prepare page-specific data
    const extra = {};
    if (view === 'dashboard') {
      const accessible = await visibleGroups(db, user);
      const accessibleIds = new Set(accessible.map((g) => Number(g.id)));
      extra.groups = [...accessible].reverse().slice(0, 8);
      const stats = {};
      for (const g of accessible) stats[g.status] = (stats[g.status] || 0) + 1;
      extra.stats = stats;
      const allLogs = await records(db, 'audit_logs');
      extra.auditLogs = allLogs
        .filter((log) => (
          user.role === 'admin' ||
          !log.group_id ||
          accessibleIds.has(Number(log.group_id)) ||
          Number(log.user_id) === Number(user.id)
        ))
        .sort((a, b) => Number(b.id) - Number(a.id))
        .slice(0, 8);
    } else if (view === 'groups') {
      let accessible = await visibleGroups(db, user);
      const filter = typeof req.query.status === 'string' ? req.query.status : '';
      if (['draft', 'open', 'closed', 'published'].includes(filter)) {
        accessible = accessible.filter((item) => item.status === filter);
      }
      const total = accessible.length;
      const maxPage = Math.max(1, Math.ceil(total / 20));
      const offsetPage = Math.min(maxPage, Math.max(1, Number(req.query.p || 1)));
      const offset = (offsetPage - 1) * 20;
      extra.groups = [...accessible].reverse().slice(offset, offset + 20);
      extra.filter = filter;
      extra.total = total;
      extra.offsetPage = offsetPage;
    } else if (view === 'group') {
      const groupId = Number(group.id);
      const bordaCalc = await groupBordaCalculation(db, group);
      const dmCalcs = (bordaCalc && bordaCalc.dm_calculations) || (await groupDmCalculations(db, group));
      const members = await groupMembers(db, groupId);
      const locations = await records(db, 'locations', { period_id: group.period_id });
      const criteria = await records(db, 'criteria', { period_id: group.period_id });
      const locationMap = Object.fromEntries(locations.map((l) => [l.id, l]));
      const isDM = ['mahasiswa', 'lp2m', 'dpl'].includes(user.role);
      const myCalc = isDM ? ((dmCalcs[user.role] && dmCalcs[user.role].calculation) || null) : null;
      const statusMhs = Boolean(dmCalcs.mahasiswa && dmCalcs.mahasiswa.calculation);
      const statusLP2M = Boolean(dmCalcs.lp2m && dmCalcs.lp2m.calculation);
      const statusDPL = Boolean(dmCalcs.dpl && dmCalcs.dpl.calculation);
      const dmCompletedCount = (statusMhs ? 1 : 0) + (statusLP2M ? 1 : 0) + (statusDPL ? 1 : 0);
      const allDMComplete = statusMhs && statusLP2M && statusDPL;
      const bordaCalculated = Boolean(bordaCalc && bordaCalc.is_calculated);
      const bordaByUser = group.borda_calculated_by ? await findRecord(db, 'users', group.borda_calculated_by) : null;
      const bordaCalculatedAt = group.borda_calculated_at || null;
      const dplUser = await findRecord(db, 'users', group.dpl_id ?? group.lecturer_id ?? 0);
      const lp2mUser = await findRecord(db, 'users', group.lp2m_id ?? 0);
      const leaderUser = await findRecord(db, 'users', group.leader_id ?? 0);

      const stored = {};
      if (isDM && group.status !== 'published') {
        for (const val of await records(db, 'assessments', { group_id: groupId, role: user.role })) {
          if (!stored[val.location_id]) stored[val.location_id] = {};
          stored[val.location_id][val.criterion_id] = val.value;
        }
        if (Object.keys(stored).length === 0 && user.role === 'dpl') {
          for (const val of await records(db, 'assessments', { group_id: groupId })) {
            if (val.role === undefined) {
              if (!stored[val.location_id]) stored[val.location_id] = {};
              stored[val.location_id][val.criterion_id] = val.value;
            }
          }
        }
      }

      const accDpl = group.acc_dpl || null;
      const accLp2m = group.acc_lp2m || null;
      const accMhs = group.acc_mahasiswa || null;
      const accCount = (accDpl ? 1 : 0) + (accLp2m ? 1 : 0) + (accMhs ? 1 : 0);
      const myAcc = isDM ? (group[`acc_${user.role}`] || null) : null;

      let availableStudents = [];
      if (user.role === 'admin') {
        const assignedIds = new Set((await records(db, 'members', { period_id: group.period_id })).map((m) => Number(m.user_id)));
        availableStudents = (await records(db, 'users', { role: 'mahasiswa' }))
          .filter((s) => !s.disabled && !assignedIds.has(Number(s.id)))
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((s) => ({ ...s, label: `${s.name} · ${s.email}` }));
      }

      Object.assign(extra, {
        bordaCalc, dmCalcs, members, locations, criteria, locationMap,
        isDM, myCalc, statusMhs, statusLP2M, statusDPL, dmCompletedCount, allDMComplete,
        bordaCalculated, bordaByUser, bordaCalculatedAt,
        dplUser, lp2mUser, leaderUser, stored,
        accDpl, accLp2m, accMhs, accCount, myAcc, availableStudents,
      });
    } else if (view === 'admin') {
      const meta = adminSections()[section];
      const fields = adminFields(section);
      const table = meta.table;
      const record = editId ? await findRecord(db, table, editId) : null;
      const formInput = { ...(record || {}), ...input };
      delete formInput.password;
      const allPeriods = await records(db, 'periods');
      const periodMap = Object.fromEntries(allPeriods.map((p) => [p.id, p]));
      const isLocked = Boolean(record && (section === 'periode' ? record.locked_at : (section === 'pengguna' ? false : (periodMap[record.period_id] && periodMap[record.period_id].locked_at))));
      const periods = [...allPeriods].filter((p) => !p.locked_at).reverse();
      const dpls = (await records(db, 'users', { role: 'dpl' })).filter((u) => !u.disabled).sort((a, b) => a.name.localeCompare(b.name));
      const lp2ms = (await records(db, 'users', { role: 'lp2m' })).filter((u) => !u.disabled).sort((a, b) => a.name.localeCompare(b.name));
      const students = (await records(db, 'users', { role: 'mahasiswa' })).filter((u) => !u.disabled).sort((a, b) => a.name.localeCompare(b.name));
      const allRecords = await records(db, table);
      const total = allRecords.length;
      const maxPage = Math.max(1, Math.ceil(total / 20));
      const offsetPage = Math.min(maxPage, Math.max(1, Number(req.query.p || 1)));
      const offset = (offsetPage - 1) * 20;
      const pageRecords = [...allRecords].reverse().slice(offset, offset + 20);

      Object.assign(extra, {
        meta, fields, record, formInput, periodMap, isLocked,
        periods, dpls, lp2ms, students, total, offsetPage, records: pageRecords,
      });
    }

    await renderPage(res, view, { ...baseLocals(), ...extra });
  } catch (err) {
    if (err instanceof AccessError) {
      res.status(403);
      view = 'error';
      title = 'Akses tidak tersedia';
      errorMessage = err.message;
    } else if (err instanceof FormError) {
      res.status(422);
      view = 'error';
      title = 'Permintaan tidak valid';
      errorMessage = err.message;
    } else if (err instanceof FirebaseError) {
      console.error('[GDSS KKN Node Firebase]', err.status);
      if (err.status === 'CONFIGURATION') {
        page = 'setup';
        view = 'setup';
        title = 'Hubungkan Firebase';
      } else {
        res.status(503);
        view = 'error';
        title = 'Koneksi Firebase belum tersedia';
        errorMessage = 'Periksa koneksi internet, project ID, layanan Firestore/Authentication, izin service account, dan konfigurasi. Muat ulang untuk memeriksa status sebelum mengulangi tindakan.';
      }
    } else {
      console.error('[GDSS KKN Node Error]', err);
      res.status(500);
      view = 'error';
      title = 'Aplikasi belum dapat dibuka';
      errorMessage = 'Terjadi kesalahan saat memproses data. Coba muat ulang atau hubungi admin.';
    }

    try {
      await renderPage(res, view, { ...baseLocals(), title, errorMessage });
    } catch {
      res.status(500).send('Terjadi kesalahan server.');
    }
  }
}

app.all(['/', '/index.php'], handleApp);

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`GDSS KKN (Node.js + Express + Firebase) berjalan di http://localhost:${PORT}`);
  });
}

module.exports = app;

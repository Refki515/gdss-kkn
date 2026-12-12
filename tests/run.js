'use strict';

const assert = require('node:assert');
const { Topsis } = require('../lib/topsis');
const { decimalValue, FormError, logAudit } = require('../lib/helpers');
const { assessGroup, criterionWeightForRole, groupBordaCalculation, calcBorda, accBorda } = require('../lib/decision');

let checks = 0;
function check(cond, name) {
  assert.ok(cond, `FAIL ${name}`);
  checks++;
  console.log(`PASS ${name}`);
}

function rejects(fn, name) {
  try {
    fn();
  } catch (err) {
    check(err instanceof Error, `${name} (${err.name})`);
    return;
  }
  assert.fail(`FAIL ${name}`);
}

const topsis = new Topsis();
const criteria = { 1: { weight: 60, direction: 'benefit' }, 2: { weight: 40, direction: 'cost' } };
const res = topsis.calculate(criteria, { 1: { 1: 80, 2: 10 }, 2: { 1: 100, 2: 20 } });
check(res.ranking[0].location_id === 1 && res.ranking[0].score > 0.5, 'TOPSIS benefit/cost dan ranking');
check(Math.abs(res.values[1][1].normalized - 80 / Math.sqrt(80 ** 2 + 100 ** 2)) < 1e-8, 'Normalisasi vektor TOPSIS');
check(topsis.rank({ 1: { weight: 1, direction: 'benefit' } }, { 1: { 1: 0 } })[0].score === 0, 'TOPSIS benefit nol');
rejects(() => topsis.calculate(criteria, { 1: { 1: 1, 2: 0 } }), 'Cost nol ditolak');
rejects(() => topsis.calculate(criteria, { 1: { 1: 1 } }), 'Matriks tidak lengkap');
rejects(() => topsis.rank({ 1: { weight: 0, direction: 'cost' } }, { 1: { 1: 2 } }), 'Bobot nol');
rejects(() => decimalValue('1e5', 'nilai', 0, 999999), 'Notasi eksponen ditolak');
rejects(() => decimalValue('-1', 'nilai', 0, 999999), 'Negatif ditolak');

// Verifikasi terhadap data Excel TOPSIS + Borda
const excelCrit = {
  1: { weight: 20, direction: 'benefit' }, 2: { weight: 15, direction: 'benefit' },
  3: { weight: 10, direction: 'benefit' }, 4: { weight: 10, direction: 'benefit' },
  5: { weight: 10, direction: 'benefit' }, 6: { weight: 10, direction: 'benefit' },
  7: { weight: 10, direction: 'cost' }, 8: { weight: 15, direction: 'cost' },
};
const resKetua = topsis.calculate(excelCrit, {
  1: { 1: 86, 2: 86, 3: 87, 4: 86, 5: 82, 6: 84, 7: 16, 8: 1250 },
  2: { 1: 86, 2: 84, 3: 89, 4: 84, 5: 85, 6: 77, 7: 13, 8: 1000 },
  3: { 1: 77, 2: 87, 3: 64, 4: 72, 5: 78, 6: 82, 7: 34, 8: 1700 },
  4: { 1: 84, 2: 77, 3: 76, 4: 84, 5: 76, 6: 74, 7: 21, 8: 1300 },
  5: { 1: 74, 2: 80, 3: 79, 4: 75, 5: 86, 6: 92, 7: 27, 8: 1350 },
  6: { 1: 79, 2: 71, 3: 52, 4: 64, 5: 75, 6: 61, 7: 47, 8: 1750 },
});
const resLp2m = topsis.calculate(excelCrit, {
  1: { 1: 88, 2: 92, 3: 87, 4: 91, 5: 88, 6: 83, 7: 18, 8: 1250 },
  2: { 1: 89, 2: 78, 3: 89, 4: 85, 5: 88, 6: 79, 7: 13, 8: 1100 },
  3: { 1: 81, 2: 90, 3: 57, 4: 67, 5: 86, 6: 87, 7: 34, 8: 1600 },
  4: { 1: 86, 2: 78, 3: 82, 4: 81, 5: 77, 6: 74, 7: 24, 8: 1300 },
  5: { 1: 73, 2: 83, 3: 78, 4: 81, 5: 83, 6: 85, 7: 28, 8: 1500 },
  6: { 1: 77, 2: 66, 3: 55, 4: 63, 5: 78, 6: 67, 7: 45, 8: 1700 },
});
const resDpl = topsis.calculate(excelCrit, {
  1: { 1: 88, 2: 89, 3: 83, 4: 87, 5: 88, 6: 76, 7: 17, 8: 1250 },
  2: { 1: 88, 2: 79, 3: 92, 4: 90, 5: 91, 6: 72, 7: 11, 8: 1150 },
  3: { 1: 80, 2: 94, 3: 60, 4: 68, 5: 84, 6: 89, 7: 35, 8: 1650 },
  4: { 1: 89, 2: 77, 3: 79, 4: 83, 5: 77, 6: 68, 7: 21, 8: 1250 },
  5: { 1: 71, 2: 78, 3: 78, 4: 76, 5: 86, 6: 88, 7: 26, 8: 1400 },
  6: { 1: 82, 2: 74, 3: 56, 4: 61, 5: 76, 6: 69, 7: 47, 8: 1700 },
});

check(resKetua.ranking[0].location_id === 2 && Math.abs(resKetua.ranking[0].score - 0.88841492) < 1e-8, 'Excel Ketua KKN TOPSIS');
check(resLp2m.ranking[0].location_id === 1 && Math.abs(resLp2m.ranking[0].score - 0.84775250) < 1e-8, 'Excel Dosen LP2M TOPSIS (Tirto Rejo #1)');
check(resDpl.ranking[0].location_id === 2 && Math.abs(resDpl.ranking[0].score - 0.81742009) < 1e-8, 'Excel DPL TOPSIS');

const bordaTest = topsis.borda({
  mahasiswa: resKetua.ranking,
  lp2m: resLp2m.ranking,
  dpl: resDpl.ranking,
}, 6);
check(
  bordaTest.results[0].location_id === 2 && bordaTest.results[0].total_points === 17 &&
  bordaTest.results[1].location_id === 1 && bordaTest.results[1].total_points === 16,
  'Konsensus Borda TOPSIS (Karang Mulyo #1, Tirto Rejo #2)'
);

const legacyCrit = { id: 1, weight: 20 };
const customCrit = { id: 1, weight: 20, weight_dpl: 35, weight_lp2m: 20, weight_mahasiswa: 10 };
check(
  criterionWeightForRole(legacyCrit, 'dpl') === 20 &&
  criterionWeightForRole(legacyCrit, 'lp2m') === 20 &&
  criterionWeightForRole(legacyCrit, 'mahasiswa') === 20,
  'Fallback bobot default sejajar untuk semua DM'
);
check(
  criterionWeightForRole(customCrit, 'dpl') === 35 &&
  criterionWeightForRole(customCrit, 'lp2m') === 20 &&
  criterionWeightForRole(customCrit, 'mahasiswa') === 10,
  'Pembacaan bobot kriteria berbeda per peran DM'
);

(async () => {
  const savedLogs = [];
  const mockLogDb = {
    async transaction(fn) { return fn(); },
    async nextId() { return savedLogs.length + 1; },
    async create(col, id, data) { savedLogs.push({ col, id, data }); },
  };
  await logAudit(mockLogDb, { id: 2, name: 'DPL', role: 'dpl' }, {
    action: 'assess',
    activity: 'Mengirim penilaian TOPSIS pada KKN-01',
    status: 'Selesai',
    groupId: 1,
  });
  check(
    savedLogs.length === 1 &&
    savedLogs[0].col === 'audit_logs' &&
    savedLogs[0].data.role === 'dpl' &&
    savedLogs[0].data.status === 'Selesai' &&
    savedLogs[0].data.group_id === 1,
    'Pencatatan logAudit ke audit_logs'
  );

  // Uji alur wajib 3 DM + tombol Borda + reset saat edit nilai
  const store = {
    users: [
      { id: 2, name: 'DPL', role: 'dpl', disabled: false },
      { id: 3, name: 'LP2M', role: 'lp2m', disabled: false },
      { id: 4, name: 'Mhs', role: 'mahasiswa', disabled: false },
    ],
    periods: [{ id: 1, name: 'P1', locked_at: null }],
    locations: [{ id: 1, period_id: 1, name: 'Desa A' }, { id: 2, period_id: 1, name: 'Desa B' }],
    criteria: [
      { id: 1, period_id: 1, name: 'K1', direction: 'benefit', weight: 60 },
      { id: 2, period_id: 1, name: 'K2', direction: 'cost', weight: 40 },
    ],
    groups: [{
      id: 1, period_id: 1, dpl_id: 2, lp2m_id: 3, leader_id: 4, lecturer_id: 2,
      code: 'KKN-01', name: 'Grup 1', status: 'open',
      borda_calculated_at: null, borda_calculated_by: null, borda_calculated_role: null,
      acc_dpl: null, acc_lp2m: null, acc_mahasiswa: null,
    }],
    members: [{ id: '1-4', period_id: 1, group_id: 1, user_id: 4 }],
    assessments: [],
  };
  const memDb = {
    async transaction(fn) { return fn(); },
    async all(col) { return store[col] || []; },
    async get(col, id) { return (store[col] || []).find((r) => String(r.id) === String(id)) || null; },
    set(col, id, data) {
      const idx = store[col].findIndex((r) => String(r.id) === String(id));
      if (idx >= 0) store[col][idx] = { ...data, id: store[col][idx].id };
      else store[col].push({ ...data, id });
    },
  };
  const sampleScores = { scores: { 1: { 1: 80, 2: 10 }, 2: { 1: 90, 2: 20 } } };
  await assessGroup(memDb, store.users[2], 1, sampleScores);
  await assessGroup(memDb, store.users[1], 1, sampleScores);

  const partial = await groupBordaCalculation(memDb, store.groups[0]);
  check(
    partial.completed_count === 2 && !partial.is_complete && !partial.is_calculated && partial.borda.length === 0,
    '2 DM belum cukup: tidak ada hasil Borda parsial'
  );
  await assert.rejects(() => calcBorda(memDb, store.users[2], 1), FormError);
  check(true, 'Tombol Borda ditolak saat belum 3 DM mengisi');

  await assessGroup(memDb, store.users[0], 1, sampleScores);
  const beforeBtn = await groupBordaCalculation(memDb, store.groups[0]);
  check(
    beforeBtn.completed_count === 3 && beforeBtn.is_complete && !beforeBtn.is_calculated && beforeBtn.borda.length === 0,
    '3 DM lengkap namun Borda belum muncul sebelum tombol Borda ditekan'
  );
  await assert.rejects(() => accBorda(memDb, store.users[2], 1), FormError);
  check(true, 'ACC Borda ditolak sebelum tombol Borda dijalankan');

  await calcBorda(memDb, store.users[2], 1);
  const afterBtn = await groupBordaCalculation(memDb, store.groups[0]);
  check(
    afterBtn.is_complete && afterBtn.is_calculated && afterBtn.borda.length === 2 && Boolean(store.groups[0].borda_calculated_at),
    'Hasil Borda aktif untuk semua DM setelah tombol Borda ditekan'
  );

  await accBorda(memDb, store.users[1], 1);
  check(Boolean(store.groups[0].acc_lp2m), 'ACC Borda berhasil setelah Borda dihitung');

  await assessGroup(memDb, store.users[0], 1, { scores: { 1: { 1: 85, 2: 10 }, 2: { 1: 90, 2: 20 } } });
  const afterEdit = await groupBordaCalculation(memDb, store.groups[0]);
  check(
    !store.groups[0].borda_calculated_at && !store.groups[0].acc_lp2m && !afterEdit.is_calculated && afterEdit.borda.length === 0,
    'Edit nilai reset hasil Borda dan persetujuan DM'
  );

  console.log(`${checks} pemeriksaan unit Node.js lulus.`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

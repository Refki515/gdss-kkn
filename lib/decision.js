'use strict';

const { Topsis } = require('./topsis');
const {
  FormError, AccessError, fail, requireAdmin, decimalValue, idValue,
  records, freshActor, getGroup, nowJakarta,
} = require('./helpers');

function dmRoles() {
  return {
    mahasiswa: 'Ketua KKN (Mahasiswa)',
    lp2m: 'Dosen LP2M',
    dpl: 'Dosen Pembimbing Lapangan (DPL)',
  };
}

function criterionWeightForRole(crit, dmRole) {
  const val = crit[`weight_${dmRole}`];
  return (val !== undefined && val !== null && val !== '') ? Number(val) : Number(crit.weight);
}

async function groupDmCalculation(db, group, dmRole) {
  const locations = await records(db, 'locations', { period_id: group.period_id });
  const criteria = await records(db, 'criteria', { period_id: group.period_id });
  if (!locations.length || !criteria.length) return null;

  const input = {};
  const roleRows = await records(db, 'assessments', { group_id: group.id, role: dmRole });
  for (const row of roleRows) {
    if (!input[row.location_id]) input[row.location_id] = {};
    input[row.location_id][row.criterion_id] = Number(row.value);
  }

  if (Object.keys(input).length === 0 && dmRole === 'dpl') {
    const legacyRows = await records(db, 'assessments', { group_id: group.id });
    for (const row of legacyRows) {
      if (row.role === undefined) {
        if (!input[row.location_id]) input[row.location_id] = {};
        input[row.location_id][row.criterion_id] = Number(row.value);
      }
    }
  }

  const matrix = {};
  const weights = {};
  for (const loc of locations) {
    matrix[Number(loc.id)] = {};
    for (const crit of criteria) {
      if (input[loc.id]?.[crit.id] === undefined) return null;
      matrix[Number(loc.id)][Number(crit.id)] = input[loc.id][crit.id];
    }
  }
  for (const crit of criteria) {
    weights[Number(crit.id)] = { weight: criterionWeightForRole(crit, dmRole), direction: crit.direction };
  }

  return {
    locations,
    criterion_data: criteria.map((c) => ({ ...c, effective_weight: criterionWeightForRole(c, dmRole) })),
    ...(new Topsis()).calculate(weights, matrix),
  };
}

async function groupDmCalculations(db, group) {
  const results = {};
  for (const [role, label] of Object.entries(dmRoles())) {
    const calculation = await groupDmCalculation(db, group, role);
    results[role] = { role, label, calculation };
  }
  return results;
}

async function groupBordaCalculation(db, group) {
  const locations = await records(db, 'locations', { period_id: group.period_id });
  if (!locations.length) return null;

  const dmCalcs = await groupDmCalculations(db, group);
  const dmRankings = {};
  for (const [role, dm] of Object.entries(dmCalcs)) {
    if (dm.calculation) {
      dmRankings[role] = dm.calculation.ranking;
    }
  }
  const completedCount = Object.keys(dmRankings).length;
  const totalDMs = Object.keys(dmRoles()).length;
  const isComplete = completedCount === totalDMs;
  const isCalculated = Boolean(isComplete && (group.borda_calculated_at || group.status === 'published'));

  if (!isCalculated) {
    return {
      locations,
      dm_calculations: dmCalcs,
      borda: [],
      total_all_points: 0,
      completed_count: completedCount,
      total_dms: totalDMs,
      is_complete: isComplete,
      is_calculated: false,
    };
  }

  const borda = (new Topsis()).borda(dmRankings, locations.length);
  return {
    locations,
    dm_calculations: dmCalcs,
    borda: borda.results,
    total_all_points: borda.total_all_points,
    completed_count: completedCount,
    total_dms: totalDMs,
    is_complete: true,
    is_calculated: true,
  };
}

async function groupCalculation(db, group) {
  const borda = await groupBordaCalculation(db, group);
  if (!borda) return null;
  for (const dm of Object.values(borda.dm_calculations)) {
    if (dm.calculation) return dm.calculation;
  }
  return null;
}

async function groupCandidates(db, groupId) {
  const candidates = [];
  for (const candidate of await records(db, 'candidates', { group_id: groupId })) {
    const location = await db.get('locations', Number(candidate.location_id));
    const votes = await records(db, 'votes', { group_id: groupId, candidate_id: candidate.id });
    candidates.push({
      ...candidate,
      name: location ? location.name : '',
      district: location ? location.district : '',
      votes: votes.length,
    });
  }
  candidates.sort((a, b) => a.rank - b.rank);
  return candidates;
}

async function groupLeaders(db, groupId) {
  const candidates = await groupCandidates(db, groupId);
  const highest = Math.max(0, ...candidates.map((c) => Number(c.votes)));
  return candidates.filter((row) => highest > 0 && Number(row.votes) === highest);
}

const GROUP_KEYS = [
  'id', 'period_id', 'dpl_id', 'lp2m_id', 'leader_id', 'lecturer_id',
  'code', 'name', 'status', 'winner_location_id', 'published_at',
  'borda_calculated_at', 'borda_calculated_by', 'borda_calculated_role',
  'acc_dpl', 'acc_lp2m', 'acc_mahasiswa',
];

function pickGroupFields(group) {
  const out = {};
  for (const k of GROUP_KEYS) {
    if (k in group) out[k] = group[k];
  }
  return out;
}

async function assessGroup(db, actor, groupId, input) {
  await db.transaction(async () => {
    const user = await freshActor(db, actor);
    const group = await getGroup(db, groupId, user);
    if (!['mahasiswa', 'lp2m', 'dpl'].includes(user.role)) {
      throw new AccessError('Penilaian hanya untuk pengambil keputusan (Ketua KKN, Dosen LP2M, DPL).');
    }
    if (group.status === 'published') fail('scores', 'Keputusan sudah dipublikasikan.');

    const locations = await records(db, 'locations', { period_id: group.period_id });
    const criteria = await records(db, 'criteria', { period_id: group.period_id });
    if (!locations.length || !criteria.length) {
      fail('scores', 'Lengkapi lokasi dan kriteria sebelum penilaian.');
    }

    const scores = input.scores;
    const errors = {};
    const data = {};
    for (const loc of locations) {
      for (const crit of criteria) {
        const field = `score-${loc.id}-${crit.id}`;
        const flatVal = input[`score_${loc.id}_${crit.id}`];
        const nestedVal = (scores && typeof scores === 'object') ? scores[loc.id]?.[crit.id] : undefined;
        const rawVal = flatVal !== undefined ? flatVal : (nestedVal ?? '');
        try {
          const val = decimalValue(
            rawVal,
            field,
            crit.direction === 'cost' ? 0.0001 : 0,
            999999999
          );
          const key = `${groupId}-${user.role}-${loc.id}-${crit.id}`;
          data[key] = {
            group_id: groupId,
            user_id: user.id,
            role: user.role,
            location_id: loc.id,
            criterion_id: crit.id,
            assessed_by: user.id,
            value: val,
          };
        } catch (err) {
          if (err instanceof FormError) {
            errors[field] = `${loc.name} / ${crit.name}: ${err.message}`;
          } else {
            throw err;
          }
        }
      }
    }
    if (Object.keys(errors).length > 0) throw new FormError(errors);

    for (const [id, row] of Object.entries(data)) {
      db.set('assessments', id, row);
    }

    group.borda_calculated_at = null;
    group.borda_calculated_by = null;
    group.borda_calculated_role = null;
    group.acc_dpl = null;
    group.acc_lp2m = null;
    group.acc_mahasiswa = null;
    db.set('groups', groupId, pickGroupFields(group));
  });
}

async function calcBorda(db, actor, groupId) {
  await db.transaction(async () => {
    const user = await freshActor(db, actor);
    const group = await getGroup(db, groupId, user);
    if (!['mahasiswa', 'lp2m', 'dpl', 'admin'].includes(user.role)) {
      throw new AccessError('Perhitungan Borda hanya untuk anggota Decision Maker atau Admin.');
    }
    if (group.status === 'published') {
      fail('borda', 'Keputusan sudah disahkan dan dipublikasikan.');
    }
    const bordaCalc = await groupBordaCalculation(db, group);
    if (!bordaCalc || !bordaCalc.is_complete) {
      fail('borda', 'Ketiga Decision Maker (DPL, Dosen LP2M, dan Ketua KKN) wajib mengisi penilaian TOPSIS sebelum menghitung hasil Borda.');
    }
    group.borda_calculated_at = nowJakarta();
    group.borda_calculated_by = user.id;
    group.borda_calculated_role = user.role;
    db.set('groups', groupId, pickGroupFields(group));
  });
}

async function accBorda(db, actor, groupId, cancel = false) {
  await db.transaction(async () => {
    const user = await freshActor(db, actor);
    const group = await getGroup(db, groupId, user);
    if (!['mahasiswa', 'lp2m', 'dpl'].includes(user.role)) {
      throw new AccessError('Persetujuan hasil Borda hanya untuk 3 Decision Maker.');
    }
    if (group.status === 'published') {
      fail('borda', 'Keputusan sudah disahkan dan dipublikasikan.');
    }
    const bordaCalc = await groupBordaCalculation(db, group);
    if (!bordaCalc || !bordaCalc.is_complete || !bordaCalc.is_calculated) {
      fail('borda', 'Persetujuan baru dapat diberikan setelah ketiga Decision Maker mengisi TOPSIS dan hasil Borda dihitung.');
    }
    group[`acc_${user.role}`] = cancel ? null : nowJakarta();
    db.set('groups', groupId, pickGroupFields(group));
  });
}

async function voteGroup(db, actor, groupId, candidateId) {
  await db.transaction(async () => {
    const user = await freshActor(db, actor);
    const group = await getGroup(db, groupId, user);
    if (group.status !== 'open') fail('candidate_id', 'Voting sedang tidak terbuka.');
    const candidate = await db.get('candidates', candidateId);
    if (!candidate || Number(candidate.group_id) !== groupId) {
      fail('candidate_id', 'Pilih kandidat dari kelompok ini.');
    }
    const key = `${groupId}-${user.id}`;
    if (await db.get('votes', key)) fail('candidate_id', 'Suara Anda sudah tercatat.');
    await db.create('votes', key, {
      group_id: groupId,
      user_id: user.id,
      candidate_id: candidateId,
      created_at: nowJakarta(),
    });
  });
}

async function changeVoting(db, actor, groupId, action) {
  await db.transaction(async () => {
    const user = await freshActor(db, actor);
    requireAdmin(user);
    const group = await getGroup(db, groupId, user);
    const period = await db.get('periods', Number(group.period_id));

    if (action === 'publish' || action === 'ratify') {
      const bordaCalc = await groupBordaCalculation(db, group);
      if (!bordaCalc || !bordaCalc.is_complete || !bordaCalc.is_calculated || !bordaCalc.borda.length) {
        fail('voting', 'Lengkapi penilaian ketiga Decision Maker dan hitung hasil Borda sebelum mengesahkan.');
      }
      group.winner_location_id = bordaCalc.borda[0].location_id;
      group.status = 'published';
      group.published_at = nowJakarta();
      period.locked_at = period.locked_at || nowJakarta();
      db.set('periods', Number(period.id), period);
    } else if (action === 'open') {
      group.status = 'open';
    } else if (action === 'close') {
      group.status = 'closed';
    } else if (action === 'unpublish') {
      group.status = 'draft';
      group.winner_location_id = null;
      group.published_at = null;
    }

    db.set('groups', groupId, pickGroupFields(group));
  });
}

module.exports = {
  dmRoles, criterionWeightForRole, groupDmCalculation, groupDmCalculations,
  groupBordaCalculation, groupCalculation, groupCandidates, groupLeaders,
  assessGroup, calcBorda, accBorda, voteGroup, changeVoting,
};

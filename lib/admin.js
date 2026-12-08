'use strict';

const {
  AccessError, fail, requireAdmin, textValue, idValue, choice, decimalValue,
  records, freshActor, getGroup, lockPeriod,
} = require('./helpers');

function adminSections() {
  return {
    periode: { table: 'periods', title: 'Periode' },
    lokasi: { table: 'locations', title: 'Lokasi' },
    kriteria: { table: 'criteria', title: 'Kriteria dan bobot' },
    kelompok: { table: 'groups', title: 'Kelompok' },
    pengguna: { table: 'users', title: 'Pengguna' },
  };
}

function adminFields(section) {
  const map = {
    periode: { name: 'Nama periode', candidate_limit: 'Jumlah kandidat', tie_break: 'Pemecah seri' },
    lokasi: { period_id: 'Periode', name: 'Nama lokasi', district: 'Wilayah', description: 'Keterangan' },
    kriteria: {
      period_id: 'Periode', name: 'Nama kriteria', direction: 'Jenis kriteria',
      weight: 'Bobot default', weight_dpl: 'Bobot DPL', weight_lp2m: 'Bobot Dosen LP2M',
      weight_mahasiswa: 'Bobot Mahasiswa', unit: 'Satuan',
    },
    kelompok: {
      period_id: 'Periode', code: 'Kode kelompok', name: 'Nama kelompok',
      dpl_id: 'Dosen Pembimbing (DPL)', lp2m_id: 'Dosen LP2M', leader_id: 'Ketua Kelompok (Mahasiswa)',
    },
    pengguna: { name: 'Nama', email: 'Email', role: 'Peran', password: 'Kata sandi' },
  };
  if (!map[section]) throw new AccessError('Bagian administrasi tidak ditemukan.');
  return map[section];
}

async function userLinked(db, id) {
  const checks = await Promise.all([
    records(db, 'groups', { dpl_id: id }),
    records(db, 'groups', { lp2m_id: id }),
    records(db, 'groups', { leader_id: id }),
    records(db, 'groups', { lecturer_id: id }),
    records(db, 'members', { user_id: id }),
    records(db, 'assessments', { user_id: id }),
  ]);
  return checks.some((list) => list.length > 0);
}

async function ensureUnique(db, collection, filters, except = null) {
  for (const row of await records(db, collection, filters)) {
    if (Number(row.id) !== except) {
      fail('record', 'Data dengan nama, kode, atau email tersebut sudah ada.');
    }
  }
}

async function saveRecord(db, authClient, actor, section, id, input) {
  if (section === 'pengguna') {
    const { saveUser } = require('./auth');
    await saveUser(db, authClient, actor, id, input);
    return;
  }

  await db.transaction(async () => {
    requireAdmin(await freshActor(db, actor));
    const secMeta = adminSections()[section];
    if (!secMeta) throw new AccessError('Bagian tidak ditemukan.');
    const table = secMeta.table;

    let record = id ? await db.get(table, id) : null;
    if (id && !record) fail('record', 'Data tidak ditemukan.');

    const periodId = section === 'periode' ? id : Number(record ? record.period_id : idValue(input, 'period_id'));
    if (periodId) await lockPeriod(db, periodId);

    const data = { name: textValue(input, 'name') };
    if (section === 'periode') {
      const limit = idValue(input, 'candidate_limit');
      if (limit < 2 || limit > 10) fail('candidate_limit', 'Jumlah kandidat antara 2 dan 10.');
      data.candidate_limit = limit;
      data.tie_break = choice(input, 'tie_break', ['saw', 'manual']);
      await ensureUnique(db, table, { name: data.name }, id);
      record = record || { locked_at: null };
    } else if (section === 'lokasi') {
      data.district = textValue(input, 'district');
      data.description = textValue(input, 'description', 1000, false);
      await ensureUnique(db, table, { period_id: periodId, name: data.name }, id);
    } else if (section === 'kriteria') {
      data.direction = choice(input, 'direction', ['benefit', 'cost']);
      data.weight = decimalValue(input.weight ?? '', 'weight', 0.0001, 999999);
      for (const role of ['dpl', 'lp2m', 'mahasiswa']) {
        const wf = `weight_${role}`;
        const raw = typeof input[wf] === 'string' ? input[wf].trim() : (input[wf] ?? '');
        data[wf] = raw === '' ? data.weight : decimalValue(String(raw), wf, 0.0001, 999999);
      }
      data.unit = textValue(input, 'unit', 24, false);
      if (id && data.direction === 'cost') {
        const zeroRows = await records(db, 'assessments', { criterion_id: id, value: 0 });
        if (zeroRows.length > 0) {
          fail('direction', 'Kriteria memiliki nilai nol. Ubah penilaian menjadi positif sebelum memilih jenis cost.');
        }
      }
      await ensureUnique(db, table, { period_id: periodId, name: data.name }, id);
    } else if (section === 'kelompok') {
      data.code = textValue(input, 'code', 24);
      const dplId = idValue(input, 'dpl_id');
      const lp2mId = idValue(input, 'lp2m_id');
      const leaderId = idValue(input, 'leader_id');
      data.dpl_id = dplId;
      data.lp2m_id = lp2mId;
      data.leader_id = leaderId;
      data.lecturer_id = dplId;
      await ensureUnique(db, table, { period_id: periodId, code: data.code }, id);
      record = record || { status: 'draft', winner_location_id: null, published_at: null };
    }

    if (id) {
      db.set(table, id, { ...record, ...data });
    } else {
      const newId = await db.nextId(table);
      const row = { ...(record || {}), ...data, id: newId };
      if (periodId) row.period_id = periodId;
      await db.create(table, newId, row);
    }
  });
}

async function deleteRecord(db, authClient, actor, section, id) {
  if (section === 'pengguna') {
    const { deleteUser } = require('./auth');
    await deleteUser(db, authClient, actor, id);
    return;
  }

  await db.transaction(async () => {
    requireAdmin(await freshActor(db, actor));
    const secMeta = adminSections()[section];
    if (!secMeta) throw new AccessError('Bagian tidak ditemukan.');
    const table = secMeta.table;

    const record = await db.get(table, id);
    if (!record) fail('record', 'Data tidak ditemukan.');
    await lockPeriod(db, section === 'periode' ? id : Number(record.period_id));

    let linked = false;
    if (section === 'periode') {
      linked = (await records(db, 'groups', { period_id: id })).length > 0 ||
        (await records(db, 'locations', { period_id: id })).length > 0 ||
        (await records(db, 'criteria', { period_id: id })).length > 0;
    } else if (section === 'kelompok') {
      linked = (await records(db, 'members', { group_id: id })).length > 0 ||
        (await records(db, 'assessments', { group_id: id })).length > 0;
    } else if (section === 'lokasi') {
      linked = (await records(db, 'assessments', { location_id: id })).length > 0;
    } else if (section === 'kriteria') {
      linked = (await records(db, 'assessments', { criterion_id: id })).length > 0;
    }
    if (linked) fail('record', 'Data memiliki catatan terkait dan tidak dapat dihapus.');
    db.delete(table, id);
  });
}

async function changeMember(db, actor, groupId, memberId, remove) {
  await db.transaction(async () => {
    const user = await freshActor(db, actor);
    requireAdmin(user);
    const group = await getGroup(db, groupId, user);
    await lockPeriod(db, Number(group.period_id));
    const member = await db.get('users', memberId);
    if (!member || member.role !== 'mahasiswa' || member.disabled) {
      fail('user_id', 'Pilih akun mahasiswa yang aktif.');
    }
    const key = `${group.period_id}-${memberId}`;
    const current = await db.get('members', key);
    if (remove) {
      if (!current || Number(current.group_id) !== groupId) {
        fail('user_id', 'Mahasiswa bukan anggota kelompok ini.');
      }
      db.delete('members', key);
    } else {
      if (current) fail('user_id', 'Mahasiswa sudah memiliki kelompok pada periode ini.');
      await db.create('members', key, { period_id: group.period_id, group_id: groupId, user_id: memberId });
    }
  });
}

module.exports = {
  adminSections, adminFields, userLinked, ensureUnique,
  saveRecord, deleteRecord, changeMember,
};

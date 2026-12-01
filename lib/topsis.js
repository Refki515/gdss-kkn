'use strict';

class Topsis {
  rank(criteria, matrix) {
    return this.calculate(criteria, matrix).ranking;
  }

  calculate(criteria, matrix) {
    const critEntries = Object.entries(criteria);
    const locEntries = Object.entries(matrix);
    if (critEntries.length === 0 || locEntries.length === 0) {
      throw new Error('Matriks TOPSIS harus memiliki lokasi dan kriteria.');
    }

    const totalWeight = critEntries.reduce((sum, [, c]) => sum + Number(c.weight), 0);
    if (!Number.isFinite(totalWeight) || totalWeight <= 0) {
      throw new Error('Jumlah bobot harus positif dan berhingga.');
    }

    const locationIds = locEntries.map(([id]) => Number(id));
    const weightedMatrix = {};
    const idealCriteria = {};
    const contributions = {};
    for (const locId of locationIds) {
      weightedMatrix[locId] = {};
      contributions[locId] = {};
    }

    for (const [idStr, criterion] of critEntries) {
      const id = Number(idStr);
      const direction = criterion.direction;
      const weight = Number(criterion.weight);
      if (weight <= 0 || (direction !== 'benefit' && direction !== 'cost')) {
        throw new Error('Bobot dan jenis kriteria tidak valid.');
      }

      const values = {};
      let sumSquares = 0;
      for (const locId of locationIds) {
        const value = matrix[locId]?.[id];
        if (value === undefined || value === null || !Number.isFinite(value) || value < 0 || (direction === 'cost' && value === 0)) {
          throw new Error('Setiap lokasi memerlukan nilai benefit nonnegatif dan nilai cost positif.');
        }
        values[locId] = value;
        sumSquares += value * value;
      }

      const denom = Math.sqrt(sumSquares);
      const weightedCol = [];
      for (const locId of locationIds) {
        const value = values[locId];
        const normalized = denom > 0 ? value / denom : 0;
        const weighted = weight * normalized;
        weightedMatrix[locId][id] = weighted;
        weightedCol.push(weighted);
        contributions[locId][id] = { value, normalized, weighted };
      }

      const idealPos = direction === 'benefit' ? Math.max(...weightedCol) : Math.min(...weightedCol);
      const idealNeg = direction === 'benefit' ? Math.min(...weightedCol) : Math.max(...weightedCol);
      idealCriteria[id] = { ideal_pos: idealPos, ideal_neg: idealNeg, denom, weight };
    }

    const scores = {};
    const distances = {};
    for (const locId of locationIds) {
      let dPlusSq = 0;
      let dMinusSq = 0;
      for (const [idStr] of critEntries) {
        const id = Number(idStr);
        const y = weightedMatrix[locId][id];
        dPlusSq += (y - idealCriteria[id].ideal_pos) ** 2;
        dMinusSq += (y - idealCriteria[id].ideal_neg) ** 2;
      }
      const dPlus = Math.sqrt(dPlusSq);
      const dMinus = Math.sqrt(dMinusSq);
      const v = (dPlus + dMinus) > 0 ? dMinus / (dPlus + dMinus) : 0;
      scores[locId] = Math.round(v * 1e8) / 1e8;
      distances[locId] = { d_plus: dPlus, d_minus: dMinus };
    }

    locationIds.sort((left, right) => (scores[right] - scores[left]) || (left - right));

    const ranking = locationIds.map((id, index) => ({
      location_id: id,
      score: scores[id],
      d_plus: distances[id].d_plus,
      d_minus: distances[id].d_minus,
      rank: index + 1,
    }));

    return { ranking, criteria: idealCriteria, values: contributions };
  }

  /**
   * Menghitung konsensus kelompok dengan Metode Borda.
   */
  borda(dmRankings, totalLocations) {
    const dmEntries = Object.entries(dmRankings);
    if (dmEntries.length === 0 || totalLocations <= 0) {
      return { results: [], total_all_points: 0 };
    }

    const locations = {};
    for (const [dmKey, ranking] of dmEntries) {
      for (const item of ranking) {
        const locId = Number(item.location_id);
        const rank = Number(item.rank);
        const points = totalLocations - rank + 1;

        if (!locations[locId]) {
          locations[locId] = {
            location_id: locId,
            dm_ranks: {},
            dm_points: {},
            dm_scores: {},
            total_points: 0,
            total_score: 0,
          };
        }

        locations[locId].dm_ranks[dmKey] = rank;
        locations[locId].dm_points[dmKey] = points;
        locations[locId].dm_scores[dmKey] = Number(item.score);
        locations[locId].total_points += points;
        locations[locId].total_score += Number(item.score);
      }
    }

    const list = Object.values(locations);
    const totalAllPoints = list.reduce((sum, r) => sum + r.total_points, 0);

    list.sort((a, b) => {
      if (b.total_points !== a.total_points) return b.total_points - a.total_points;
      if (Math.abs(b.total_score - a.total_score) > 1e-8) return b.total_score - a.total_score;
      return a.location_id - b.location_id;
    });

    const results = list.map((data, idx) => ({
      ...data,
      nilai_borda: totalAllPoints > 0 ? Math.round((data.total_points / totalAllPoints) * 1e8) / 1e8 : 0,
      avg_score: dmEntries.length > 0 ? Math.round((data.total_score / dmEntries.length) * 1e8) / 1e8 : 0,
      rank: idx + 1,
    }));

    return { results, total_all_points: totalAllPoints };
  }
}

module.exports = { Topsis };

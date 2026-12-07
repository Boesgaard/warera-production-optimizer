export const DEFAULT_TRAINING_VALUE = 0.25;

export function remainingTrainingPoints(employee) {
  const spent = employee?.potential;
  const capacity = employee?.potentialMax;
  if (!Number.isInteger(spent) || !Number.isInteger(capacity) || spent < 0 || capacity < spent) return null;
  return capacity - spent;
}

// Each point is spent at the end of a different day. Its incremental earnings
// run from the following day to the end of the selected horizon.
export function trainingPointDays(remaining, horizonDays) {
  const used = Math.min(remaining, Math.max(0, Math.ceil(horizonDays) - 1));
  return used * horizonDays - used * (used + 1) / 2;
}

export function rankSoloScenarios(comparison, model, trainingValuePerPoint = DEFAULT_TRAINING_VALUE, protectedEmployeeIds = []) {
  const value = typeof trainingValuePerPoint === 'number' && Number.isFinite(trainingValuePerPoint)
    ? Math.max(0, trainingValuePerPoint) : DEFAULT_TRAINING_VALUE;
  const protectedIds = new Set(protectedEmployeeIds);
  const cashEligible = [];
  const scenarios = comparison.scenarios.map(scenario => {
    const points = scenario.dismissedIds.map(id => remainingTrainingPoints(model.employeeById[id]));
    const totalsKnown = points.every(remaining => remaining !== null);
    const trainingOpportunityDays = totalsKnown
      ? points.reduce((total, remaining) => total + trainingPointDays(remaining, comparison.horizonDays), 0)
      : null;
    const trainingCost = value === 0 ? 0 : totalsKnown ? value * trainingOpportunityDays : null;
    const adjustedGain = trainingCost === null ? null : scenario.gainOverKeepAll - trainingCost;
    const blocked = scenario.eligibleNow === false;
    const protectedDismissal = scenario.dismissedIds.some(id => protectedIds.has(id));
    const rankingReason = protectedDismissal ? 'Includes a protected employee.'
      : blocked ? scenario.ineligibleReason || 'Dismissal eligibility is unconfirmed at the snapshot time.'
      : adjustedGain === null ? 'The API did not report complete training potential.' : '';
    const row = {...scenario, trainingOpportunityDays, trainingCost, adjustedGain,
      remainingTrainingPoints:totalsKnown ? points.reduce((total,p) => total+p,0) : null,
      breakEvenTrainingValue:trainingOpportunityDays > 0 && scenario.gainOverKeepAll > 0
        ? scenario.gainOverKeepAll / trainingOpportunityDays : null,
      selectable:!rankingReason, rankingReason};
    if (!protectedDismissal && !blocked) cashEligible.push(row);
    return row;
  }).sort((a,b) => Number(b.selectable) - Number(a.selectable)
    || (b.adjustedGain ?? -Infinity) - (a.adjustedGain ?? -Infinity)
    || b.gainOverKeepAll - a.gainOverKeepAll
    || a.dismissedIds.length - b.dismissedIds.length
    || Number(Boolean(b.soloEmployeeId)) - Number(Boolean(a.soloEmployeeId)));
  let rank = 0;
  for (const row of scenarios) row.rank = row.selectable ? ++rank : null;
  const first = scenarios.find(row => row.selectable);
  const cashBest = cashEligible.reduce((best,row) => row.gainOverKeepAll > (best?.gainOverKeepAll ?? 1e-7) ? row : best, null);
  return {...comparison, trainingValuePerPoint:value, scenarios, cashBest,
    best:first && first.adjustedGain > 1e-7 ? first : null};
}

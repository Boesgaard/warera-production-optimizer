import {evaluatePlan, hiringCooldown, normalizeSnapshot, optimizeProduction, optionsFor, resultForPlan} from './engine.mjs';
import {compareAdditionalDismissals, compareDismissalScenarios, compareSoloScenarios} from './solo-scenario.mjs';
import {DEFAULT_TRAINING_VALUE, rankSoloScenarios} from './training-value.mjs';

const EPSILON = 1e-7;

function materialize(reference, candidate, options, search) {
  const {assignments, products, regions, toolAssignments, dismissedIds} = candidate;
  const plan = {assignments, products, regions, toolAssignments, dismissedIds};
  const evaluation = evaluatePlan(reference.model, plan, options);
  if (!evaluation.valid) throw new Error(evaluation.errors.join(' '));
  return resultForPlan(reference.model, plan, reference.baseline, evaluation, options, search);
}

function bestStaffingPlan(model, reference, soloCandidates, options) {
  const rank = candidates => rankSoloScenarios({
    horizonDays:options.horizonDays,
    scenarios:candidates.map(s => ({...s, gainOverKeepAll:s.horizonProfit - reference.proposed.horizonProfit})),
  },model,options.trainingValuePerPoint,options.protectedEmployeeIds);
  const initial = rank([...soloCandidates.filter(s => s.dismissedIds.length), ...compareDismissalScenarios(model, reference, options)]);
  let winner = initial.best;
  let additionalCandidates = 0;
  // Follow the leading pair with a lone operator and the leading ordinary
  // pair. Include negative starting pairs: a larger set can still pay off.
  const pairs = initial.scenarios.filter(s => s.selectable && s.dismissedIds.length === 2);
  const starts = [pairs.find(s => s.soloEmployeeId), pairs.find(s => !s.soloEmployeeId)].filter(Boolean);
  for (let seed of starts) {
    while (seed.dismissedIds.length < options.maxDismissals) {
      const candidates = compareAdditionalDismissals(model, reference, seed, options);
      additionalCandidates += candidates.length;
      const next = rank(candidates).scenarios.find(s => s.selectable);
      if (!next || next.adjustedGain <= seed.adjustedGain + EPSILON) break;
      if (next.adjustedGain > (winner?.adjustedGain ?? 0) + EPSILON) winner = next;
      seed = next;
    }
  }
  return {winner, additionalCandidates};
}

export function optimizeWorkforce(raw, suppliedOptions = {}) {
  const model = normalizeSnapshot(raw);
  const options = optionsFor({
    allowToolMoves:true, allowSoloDismissals:true, trainingValuePerPoint:DEFAULT_TRAINING_VALUE,
    engineLevelOverrides:model.raw.scenarioDefaults?.engineLevelOverrides ?? {},
    ...suppliedOptions,
  });
  let reference = optimizeProduction(model, options);
  let recommendation = reference;
  let solo = null;
  let winner = null;
  if (reference.proposed.valid) {
    const excluded = new Set(options.protectedEmployeeIds ?? []);
    for (const employee of model.employees) {
      if (employee._company.disabled || (options.conservative && employee._company.locks.length)
        || options.lockedCompanyIds?.includes(employee.companyId) || !hiringCooldown([employee],model.observedAt).eligibleNow) excluded.add(employee.id);
    }
    const eligibleCount = model.employees.filter(e => !excluded.has(e.id)).length;
    const searchOptions = {...options,
      maxDismissals:options.allowSoloDismissals ? Math.min(eligibleCount, Math.max(0,Math.floor(options.maxDismissals ?? eligibleCount))) : 0,
      protectedEmployeeIds:[...excluded],
    };
    const comparison = compareSoloScenarios(model, reference, searchOptions);
    // A profitable lone operator can sometimes be arranged just by transferring
    // coworkers. Include that layout in the full-staff opportunity cost.
    const keepAllSolo = comparison.scenarios.find(s => !s.dismissedIds.length && s.horizonProfit > reference.proposed.horizonProfit + EPSILON);
    if (keepAllSolo) {
      reference = materialize(reference, keepAllSolo, options, reference.search);
      solo = keepAllSolo;
    }
    recommendation = reference;
    let additionalCandidates = 0;
    if (searchOptions.maxDismissals > 0) {
      const staffing = bestStaffingPlan(model, reference, comparison.scenarios, searchOptions);
      winner = staffing.winner;
      additionalCandidates = staffing.additionalCandidates;
      if (winner) {
        recommendation = materialize(reference, winner, options, reference.search);
        solo = winner.soloEmployeeId ? winner : null;
      }
    }
    recommendation.search = {...reference.search, staffing:{
      maxDismissals:searchOptions.maxDismissals, additionalCandidates, soloLayouts:comparison.search.layouts,
      soloCompanyEvaluations:comparison.search.companyEvaluations,
    }};
  }
  // The full-roster search itself can leave a machinist alone. Report the
  // actual staffed engine even when the additional solo search tied it.
  if (!solo && recommendation.proposed.valid) {
    const company = recommendation.proposed.companyRows.find(c => {
      if (c.enginePPPerDay <= 0 || c.employeeIds.length !== 1 || !model.employeeById[c.employeeIds[0]]._traits.has('talksToMachines')) return false;
      const base = model.companyById[c.id];
      const level = options.engineLevelOverrides?.[c.id] ?? base.activeUpgradeLevels?.automatedEngine ?? 1;
      return c.enginePPPerDay === 2 * (model.config.upgradesConfig?.automatedEngine?.levels?.[level]?.stats?.dailyProd ?? base.engineDailyPP);
    });
    if (company) solo = {soloEmployeeId:company.employeeIds[0], soloCompanyId:company.id,
      soloEngineLevel:options.engineLevelOverrides?.[company.id] ?? model.companyById[company.id].activeUpgradeLevels?.automatedEngine ?? 1};
  }
  const dismissedIds = winner?.dismissedIds ?? [];
  return {...recommendation, toolInventory:model.toolInventory, plan:{...recommendation.plan, dismissedIds}, options, decision:{
    kind:solo ? 'solo' : dismissedIds.length ? 'staffing' : 'fullStaff',
    dismissedIds, soloEmployeeId:solo?.soloEmployeeId ?? null, soloCompanyId:solo?.soloCompanyId ?? null,
    soloEngineLevel:solo?.soloEngineLevel ?? null, dismissalFees:winner?.dismissalFees ?? 0,
    gainOverKeepAll:winner?.gainOverKeepAll ?? 0, trainingCost:winner?.trainingCost ?? 0,
    adjustedGain:winner?.adjustedGain ?? 0, referenceHorizonProfit:reference.proposed.horizonProfit,
    referenceAveragePerDay:reference.proposed.averageProfitPerDay,
  }};
}

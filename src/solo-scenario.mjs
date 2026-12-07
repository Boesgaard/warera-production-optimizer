import {companyEvaluation, dismissalFee, evaluatePlan, getDefaultPlan, hiringCooldown, normalizeSnapshot, optimizeToolAssignment, optionsFor, retainedModel} from './engine.mjs';

const EPSILON = 1e-8;
const dismissKey = ids => [...ids].sort().join(',');

function dismissalSets(workers, maxDismissals) {
  const sets = [[]];
  if (maxDismissals >= 1) for (const worker of workers) sets.push([worker]);
  if (maxDismissals >= 2) {
    for (let a = 0; a < workers.length; a++) {
      for (let b = a + 1; b < workers.length; b++) sets.push([workers[a], workers[b]]);
    }
  }
  return sets;
}

// Cache whole crews, not individual employees: moving a worker can change the
// output and quit risk of people who stay. Equipment is fixed per scorer.
function crewScorer(model, options, referencePlan, assignments, locked, originalRisk, search) {
  const configGoods = options.allowedProducts?.length ? options.allowedProducts : model.products.map(p => p.code);
  const home = Object.values(model.regions).filter(r => r.country === model.countryId && r.initialCountry === model.countryId)
    .sort((a,b) => String(a.name).localeCompare(String(b.name)))[0]?._id;
  const toolOverrides = Object.fromEntries(model.employees.map(e => [e.id, model.toolById[assignments[e.id]] ?? null]));
  const settings = {...options, toolOverrides};
  const memo = new Map();
  return function score(company, crew, allProducts) {
    const key = [company.id,allProducts ? 1 : 0,...crew.map(e => e.id).sort()].join('|');
    if (memo.has(key)) return memo.get(key);
    const fixed = locked.has(company.id);
    const products = options.allowProducts && !fixed
      ? new Set([company.product,referencePlan.products[company.id],...(allProducts ? configGoods : [])])
      : [company.product];
    const locations = options.allowCompanyMoves && !fixed && home
      ? [...new Set([company.regionId,referencePlan.regions[company.id],home])]
      : [company.regionId];
    let best = null;
    for (const region of locations) {
      if (!fixed && options.homeOnly && options.allowCompanyMoves && home && model.regions[region]?.country !== model.countryId) continue;
      for (const product of products) {
        const row = companyEvaluation(model, company, crew, product, region, settings);
        search.companyEvaluations++;
        if (row.marginPerPP === null || !Number.isFinite(row.horizonProfit)) continue;
        if (options.avoidNewQuitRisk && row.employeeRows.some(e => e.riskDuringHorizon && !originalRisk.has(e.id))) continue;
        if (options.minHappiness !== undefined && row.employeeRows.some(e => e.minimumHappiness < options.minHappiness)) continue;
        if (!best || row.horizonProfit > best.score + EPSILON) {
          best = {score:row.horizonProfit, product, region, fees:row.fees, engine:row.enginePPPerDay};
        }
      }
    }
    memo.set(key,best);
    return best;
  };
}

function evaluateCrews(companies, crews, soloIdx, score, fullSearch = false) {
  const rows = crews.map((crew,i) => score(companies[i],crew,fullSearch || i === soloIdx));
  if (rows.some(row => !row)) return null;
  return {crews, rows, score:rows.reduce((total,row) => total + row.score,0)};
}

function seedSoloLayouts(companies, source, soloIdx, worker, dismissed, locked, options, search, visit) {
  const crews = source.map(crew => crew.filter(e => !dismissed.has(e.id) && e.id !== worker.id));
  const others = crews[soloIdx];
  const soloCompany = companies[soloIdx];
  if (!options.allowEmployeeMoves && (others.length || soloCompany.id !== worker.companyId)) return;
  crews[soloIdx] = [worker];
  const destinations = companies.map((_,i) => i).filter(i => i !== soloIdx && !locked.has(companies[i].id));
  if (destinations.reduce((n,i) => n + companies[i].capacity - crews[i].length,0) < others.length) return;
  let placements = 0;
  function place(index) {
    if (placements >= 256) return;
    if (index === others.length) {
      placements++;
      search.layouts++;
      visit(crews);
      return;
    }
    for (const to of destinations) {
      if (crews[to].length >= companies[to].capacity) continue;
      crews[to].push(others[index]);
      place(index + 1);
      crews[to].pop();
    }
  }
  place(0);
  if (placements === 256) search.placementLimitReached = true;
}

function improveCrews(companies, initial, soloIdx, score, locked, passes, fullSearch = false) {
  let state = initial;
  for (let pass = 0; pass < passes; pass++) {
    let move = null;
    for (let a = 0; a < companies.length; a++) {
      if (a === soloIdx || locked.has(companies[a].id)) continue;
      for (let b = a + 1; b < companies.length; b++) {
        if (b === soloIdx || locked.has(companies[b].id)) continue;
        const left = state.crews[a], right = state.crews[b];
        for (let i = -1; i < left.length; i++) {
          if (i < 0 && left.length >= companies[a].capacity) continue;
          for (let j = -1; j < right.length; j++) {
            if (j < 0 && (i < 0 || right.length >= companies[b].capacity)) continue;
            const aa = left.filter((_,k) => k !== i), bb = right.filter((_,k) => k !== j);
            if (j >= 0) aa.push(right[j]);
            if (i >= 0) bb.push(left[i]);
            const ra = score(companies[a],aa,fullSearch), rb = score(companies[b],bb,fullSearch);
            if (!ra || !rb) continue;
            const gain = ra.score + rb.score - state.rows[a].score - state.rows[b].score;
            if (gain > (move?.gain ?? 0) + EPSILON) move = {a,b,aa,bb,ra,rb,gain};
          }
        }
      }
    }
    if (!move) break;
    const crews = [...state.crews], rows = [...state.rows];
    crews[move.a] = move.aa; crews[move.b] = move.bb;
    rows[move.a] = move.ra; rows[move.b] = move.rb;
    state = {crews, rows, score:state.score + move.gain};
  }
  return state;
}

function planFor(companies, state, referenceTools) {
  const plan = {assignments:{}, products:{}, regions:{}, toolAssignments:{}};
  companies.forEach((c,i) => {
    plan.products[c.id] = state.rows[i].product;
    plan.regions[c.id] = state.rows[i].region;
    for (const e of state.crews[i]) {
      plan.assignments[e.id] = c.id;
      plan.toolAssignments[e.id] = referenceTools[e.id] ?? null;
    }
  });
  return plan;
}

// A profitable team found for one dismissal pair is also a useful start for
// another. Slot the returning workers directly into the newly vacated seats.
// Both permutations are tried when two IDs change; crew identities, product
// bonuses and all coworker interactions are re-evaluated in each alternative.
function* replacementLayouts(source, target) {
  if (source.dismissed.length !== target.dismissed.length || source.key === target.key) return;
  const returning = source.dismissed.filter(e => !target.dismissed.includes(e));
  const leaving = target.dismissed.filter(e => !source.dismissed.includes(e));
  for (const order of returning.length === 2 ? [returning,[...returning].reverse()] : [returning]) {
    const replace = new Map(leaving.map((e,i) => [e.id,order[i]]));
    const teams = source.state.crews.map(crew => crew.map(e => replace.get(e.id) ?? e));
    yield {teams,replace};
  }
}

function borrowLayout(source, target, companies, score) {
  let best = null;
  for (const {teams} of replacementLayouts(source,target)) {
    const alternative = evaluateCrews(companies,teams,source.soloIdx,score);
    if (alternative && (!best || alternative.score > best.score + EPSILON)) best = alternative;
  }
  return best;
}

function compactResult(entry, model, reference, options, setup, evaluation, plan) {
  const dismissedIds = entry.dismissed.map(e => e.id);
  const soloCompany = model.companies[entry.soloIdx];
  const profit = evaluation.horizonProfit - setup;
  return {soloEmployeeId:entry.worker.id, soloCompanyId:soloCompany.id,
    soloEngineLevel:options.engineLevelOverrides?.[soloCompany.id] ?? soloCompany.activeUpgradeLevels?.automatedEngine ?? 1,
    dismissedIds, ...hiringCooldown(entry.dismissed,model.observedAt), ...plan,
    horizonProfit:profit, averageProfitPerDay:evaluation.averageProfitPerDay,
    gainOverKeepAll:profit - reference, oneTimeCosts:evaluation.fees + setup, dismissalFees:setup,
    enginePPPerDay:evaluation.enginePPPerDay};
}

export function compareSoloScenarios(rawOrModel, keepAll, suppliedOptions = {}) {
  const model = normalizeSnapshot(rawOrModel);
  const options = optionsFor(suppliedOptions);
  const quotedFees = [options.dismissalFeePerEmployee, ...Object.values(options.dismissalCostsByEmployee ?? {})];
  if (quotedFees.some(fee => fee != null && (!Number.isFinite(fee) || fee < 0))) {
    throw new Error('Dismissal costs must be finite nonnegative gold amounts.');
  }
  const search = {method:'Dismissal sets and eligible solo factories are screened from current and optimized teams. Leading team layouts are shared between dismissal pairs. Product, tool and team refinement is bounded; earnings are estimates for the best layouts found.',
    layouts:0,companyEvaluations:0,dismissalSets:0,refinedSets:0,placementLimitReached:false};
  const out = {referenceHorizonProfit:keepAll.proposed.horizonProfit, referenceAveragePerDay:keepAll.proposed.averageProfitPerDay,
    horizonDays:options.horizonDays,scenarios:[],search,warnings:[]};
  if (!keepAll.proposed.valid) {out.warnings.push('The keep-all reference failed its model checks.');return out;}
  const companies = model.companies;
  const locked = new Set([...(options.lockedCompanyIds ?? []),...companies.filter(c=>c.disabled || (options.conservative && c.locks.length)).map(c=>c.id)]);
  const workers = model.employees.filter(e => !locked.has(e.companyId));
  const protectedIds = new Set(options.protectedEmployeeIds ?? []);
  const machinists = workers.filter(e => e._traits.has('talksToMachines') && (!options.soloEmployeeId || e.id === options.soloEmployeeId));
  if (!machinists.length) {out.warnings.push('No eligible Talks to Machines employee in an unlocked company.');return out;}
  const originalRisk = new Set(keepAll.baseline.employeeRows.filter(e=>e.riskDuringHorizon).map(e=>e.id));
  const ref = keepAll.plan;
  const tools = options.allowToolMoves ? ref.toolAssignments : model.baseToolAssignments;
  const score = crewScorer(model,options,ref,tools,locked,originalRisk,search);
  const current = getDefaultPlan(model);
  const seeds = [ref,current].filter((p,i) => !i || Object.keys(p.assignments).some(id=>p.assignments[id]!==ref.assignments[id]))
    .map(p => companies.map(c=>model.employees.filter(e=>p.assignments[e.id]===c.id)));
  const maxDismissals = Math.min(2,Math.max(0,Number(options.maxDismissals ?? 2)));
  for (const worker of machinists) {
    const eligible = workers.filter(e=>e.id!==worker.id && !protectedIds.has(e.id));
    const hosts = companies.map((c,i) => ({c,i})).filter(({c})=>!locked.has(c.id) && c.capacity >= 1
      && (options.allowEmployeeMoves || c.id === worker.companyId)
      && (!options.soloCompanyId || c.id === options.soloCompanyId)
      && (!options.soloEngineLevel || (options.engineLevelOverrides?.[c.id] ?? c.activeUpgradeLevels?.automatedEngine ?? 1) === options.soloEngineLevel));
    const openCapacity = companies.reduce((sum,c)=>sum + (locked.has(c.id) ? 0 : c.capacity),0);
    const entries = [];
    for (const dismissed of dismissalSets(eligible,maxDismissals)) {
      const dropped = new Set(dismissed.map(e=>e.id));
      let best = null;
      for (const {c,i} of hosts) {
        if (workers.length-dismissed.length > openCapacity-c.capacity+1) continue;
        for (const source of seeds) {
          seedSoloLayouts(companies,source,i,worker,dropped,locked,options,search,crews=>{
            const state = evaluateCrews(companies,crews,i,score);
            if (state && (!best || state.score > best.state.score + EPSILON)) {
              best = {worker,dismissed,soloIdx:i,state:{...state,crews:crews.map(crew=>[...crew])}};
            }
          });
        }
      }
      if (!best) continue;
      search.dismissalSets++;
      if (options.allowEmployeeMoves) best.state = improveCrews(companies,best.state,best.soloIdx,score,locked,4);
      entries.push(best);
    }
    const priority = new Set((options.priorityDismissalSets ?? []).map(dismissKey));
    // Include all pairs among the five lowest current direct margins as
    // additional starts. These figures choose search starts only: the final
    // values include the entire rearranged portfolio and all interactions.
    const removableIds = new Set(eligible.map(e => e.id));
    const lowMargins = keepAll.baseline.companyRows.flatMap(company => company.employeeRows
      .filter(e => removableIds.has(e.id))
      .map(e => ({id:e.id,margin:e.ppHour*company.marginPerPP-e.wageHour})))
      .sort((a,b) => a.margin-b.margin || a.id.localeCompare(b.id)).slice(0,5);
    for (const set of dismissalSets(lowMargins,maxDismissals)) priority.add(dismissKey(set.map(e=>e.id)));
    const refined = new Set();
    const groups = new Map();
    for (const entry of entries) {
      entry.setup = entry.dismissed.reduce((sum,e)=>sum + dismissalFee(e,options),0);
      entry.key = dismissKey(entry.dismissed.map(e=>e.id));
      const points = entry.dismissed.reduce((sum,e)=>sum + (options.trainingRemainingByEmployee?.[e.id] ?? Math.max(0,(e.potentialMax ?? 0)-(e.potential ?? 0))),0);
      const group = [entry.dismissed.length,points,hiringCooldown(entry.dismissed,model.observedAt).eligibleNow].join('/');
      if (!groups.has(group)) groups.set(group,[]);
      groups.get(group).push(entry);
    }
    for (const group of groups.values()) {
      group.sort((a,b)=>(b.state.score-b.setup)-(a.state.score-a.setup));
      for (const entry of group.slice(0,5)) refined.add(entry);
    }
    for (const entry of entries) if (priority.has(entry.key)) refined.add(entry);
    if (options.allowEmployeeMoves) {
      const templates = [...refined].map(entry=>({...entry}));
      for (const entry of entries) {
        let changed = false;
        for (const source of templates) {
          const state = borrowLayout(source,entry,companies,score);
          if (state && state.score > entry.state.score + EPSILON) {
            entry.state = state; entry.soloIdx = source.soloIdx; changed = true;
          }
        }
        if (changed) entry.state = improveCrews(companies,entry.state,entry.soloIdx,score,locked,4);
      }
    }
    for (const entry of entries) {
      const reduced = retainedModel(model,entry.dismissed);
      const state = evaluateCrews(companies,entry.state.crews,entry.soloIdx,score,true);
      if (!state) continue;
      let plan = planFor(companies,state,tools), evaluation = evaluatePlan(reduced,plan,options);
      if (!evaluation.valid) continue;
      function accept(next) {
        if (next.evaluation.valid && next.evaluation.horizonProfit > evaluation.horizonProfit + EPSILON
          && (!options.avoidNewQuitRisk || !next.evaluation.employeeRows.some(e=>e.riskDuringHorizon&&!originalRisk.has(e.id)))
          && (options.minHappiness === undefined || !next.evaluation.employeeRows.some(e=>e.minimumHappiness < options.minHappiness))) {
          evaluation = next.evaluation; plan = next.plan;
        }
      }
      if (options.allowToolMoves) accept(optimizeToolAssignment(reduced,plan,options));
      if (refined.has(entry) && options.allowEmployeeMoves) {
        search.refinedSets++;
        const joint = crewScorer(model,options,plan,plan.toolAssignments,locked,originalRisk,search);
        const initial = evaluateCrews(companies,state.crews,entry.soloIdx,joint);
        if (initial) {
          const improved = improveCrews(companies,initial,entry.soloIdx,joint,locked,6);
          const repriced = evaluateCrews(companies,improved.crews,entry.soloIdx,joint,true);
          if (repriced) {
            const trial = planFor(companies,repriced,plan.toolAssignments);
            accept({plan:trial,evaluation:evaluatePlan(reduced,trial,options)});
            if (options.allowToolMoves) accept(optimizeToolAssignment(reduced,trial,options));
          }
        }
      }
      entry.result = compactResult(entry,model,out.referenceHorizonProfit,options,entry.setup,evaluation,plan);
    }

    // Revisit leading alternatives after prices and tools have been optimized.
    // This lets a nominated pair compete in a leading pair's solo factory and
    // team layout, even if its own first-pass search selected another factory.
    if (options.allowEmployeeMoves) {
      for (const group of groups.values()) {
        const leaders = group.filter(e=>e.result).sort((a,b)=>b.result.horizonProfit-a.result.horizonProfit);
        for (const e of leaders.slice(0,4)) refined.add(e);
      }
      const finalists = [...refined].filter(e=>e.result);
      const templates = finalists.map(e => ({...e, state:{crews:companies.map(c =>
        model.employees.filter(w => e.result.assignments[w.id] === c.id))}}));
      for (const entry of finalists) {
        const reduced = retainedModel(model,entry.dismissed);
        let best = entry.result, seed = null;
        const safe = result => result.valid && (!options.avoidNewQuitRisk || !result.employeeRows.some(e=>e.riskDuringHorizon&&!originalRisk.has(e.id)))
          && (options.minHappiness===undefined || !result.employeeRows.some(e=>e.minimumHappiness < options.minHappiness));
        for (const source of templates) {
          for (const {teams,replace} of replacementLayouts(source,entry)) {
            const toolAssignments = {};
            for (const crew of source.state.crews) for (const original of crew) {
              const retained = replace.get(original.id) ?? original;
              const id = options.allowToolMoves ? source.result.toolAssignments[original.id] : model.baseToolAssignments[retained.id];
              const tool = model.toolById[id];
              toolAssignments[retained.id] = tool && (tool.optimizable || tool.originalEmployeeId === retained.id) ? id : null;
            }
            const plan = {assignments:Object.fromEntries(companies.flatMap((c,i)=>teams[i].map(e=>[e.id,c.id]))),
              products:source.result.products, regions:source.result.regions, toolAssignments};
            const evaluation = evaluatePlan(reduced,plan,options);
            if (safe(evaluation) && (!seed || evaluation.horizonProfit>seed.evaluation.horizonProfit+EPSILON))
              seed = {evaluation, plan, teams, soloIdx:source.soloIdx};
          }
        }
        if (!seed) continue;
        function consider(plan, evaluation) {
          if (safe(evaluation) && evaluation.horizonProfit-entry.setup>best.horizonProfit+EPSILON)
            best = compactResult({...entry,soloIdx:seed.soloIdx},model,out.referenceHorizonProfit,options,entry.setup,evaluation,plan);
        }
        consider(seed.plan,seed.evaluation);
        if (options.allowToolMoves) {
          const fitted = optimizeToolAssignment(reduced,seed.plan,options);
          if (safe(fitted.evaluation) && fitted.evaluation.horizonProfit>seed.evaluation.horizonProfit+EPSILON) {
            seed.plan = fitted.plan;
            consider(fitted.plan,fitted.evaluation);
          }
        }
        const scoring = crewScorer(model,options,seed.plan,seed.plan.toolAssignments,locked,originalRisk,search);
        const initial = evaluateCrews(companies,seed.teams,seed.soloIdx,scoring);
        if (initial) {
          const state = improveCrews(companies,initial,seed.soloIdx,scoring,locked,6);
          const full = evaluateCrews(companies,state.crews,seed.soloIdx,scoring,true);
          if (full) {
            const plan = planFor(companies,full,seed.plan.toolAssignments);
            consider(plan,evaluatePlan(reduced,plan,options));
            if (options.allowToolMoves) {
              const fitted = optimizeToolAssignment(reduced,plan,options);
              consider(fitted.plan,fitted.evaluation);
            }
          }
        }
        entry.result = best;
      }
    }
    out.scenarios.push(...entries.filter(e=>e.result).map(e=>e.result));
  }
  out.scenarios.sort((a,b)=>b.horizonProfit-a.horizonProfit);
  if (!out.scenarios.length) out.warnings.push('No feasible solo arrangement was found with the selected locks, capacities and dismissal limit.');
  return out;
}

// Screen dismissals even if nobody has Talks to Machines. A worker's effect
// on the rest of the crew can be larger than their own wage or production.
export function compareDismissalScenarios(rawOrModel, keepAll, suppliedOptions = {}) {
  return dismissalCandidates(rawOrModel, keepAll, suppliedOptions, null);
}

// Extend a leading pair's final layout one worker at a time. Every trial is
// repriced against the original full portfolio, including cumulative fees.
export function compareAdditionalDismissals(rawOrModel, keepAll, seed, suppliedOptions = {}) {
  return dismissalCandidates(rawOrModel, keepAll, suppliedOptions, seed);
}

function dismissalCandidates(rawOrModel, keepAll, suppliedOptions, seedPlan) {
  const model = normalizeSnapshot(rawOrModel);
  const options = optionsFor(suppliedOptions);
  const companies = model.companies;
  const maxDismissals = Math.max(0, options.maxDismissals ?? model.employees.length);
  const alreadyDismissed = (seedPlan?.dismissedIds ?? []).map(id => model.employeeById[id]);
  if (alreadyDismissed.length >= maxDismissals || !keepAll.proposed.valid) return [];
  const locked = new Set([...(options.lockedCompanyIds ?? []),
    ...companies.filter(c => c.disabled || (options.conservative && c.locks.length)).map(c => c.id)]);
  const protectedIds = new Set(options.protectedEmployeeIds ?? []);
  const eligible = model.employees.filter(e => !alreadyDismissed.includes(e) && !locked.has(e.companyId) && !protectedIds.has(e.id)
    && hiringCooldown([e], model.observedAt).eligibleNow);
  const reference = seedPlan ?? keepAll.plan;
  const tools = options.allowToolMoves ? reference.toolAssignments : model.baseToolAssignments;
  const originalRisk = new Set(keepAll.baseline.employeeRows.filter(e => e.riskDuringHorizon).map(e => e.id));
  const safe = result => result.valid && !result.employeeRows.some(e =>
    (options.avoidNewQuitRisk && e.riskDuringHorizon && !originalRisk.has(e.id))
    || (options.minHappiness !== undefined && e.minimumHappiness < options.minHappiness));
  const scorer = crewScorer(model, options, reference, tools, locked, originalRisk, {companyEvaluations:0});
  const seeds = [reference];
  if (model.employees.some(e => reference.assignments[e.id] !== e.companyId)) seeds.push(getDefaultPlan(model));
  const teams = seeds.map(plan => companies.map(c => model.employees.filter(e => plan.assignments[e.id] === c.id)));
  const scenarios = [];
  const sets = seedPlan ? eligible.map(employee => [...alreadyDismissed, employee]) : dismissalSets(eligible, maxDismissals);
  for (const dismissed of sets) {
    if (!dismissed.length) continue;
    const ids = new Set(dismissed.map(e => e.id));
    let best = null;
    for (const seed of teams) {
      const crews = seed.map(crew => crew.filter(e => !ids.has(e.id)));
      const state = evaluateCrews(companies, crews, -1, scorer);
      if (state && (!best || state.score > best.score + EPSILON)) best = state;
    }
    if (!best) continue;
    if (options.allowEmployeeMoves) best = improveCrews(companies, best, -1, scorer, locked, 4);
    best = evaluateCrews(companies, best.crews, -1, scorer, true);
    if (!best) continue;
    const reduced = retainedModel(model, dismissed);
    let plan = planFor(companies, best, tools);
    let evaluation = evaluatePlan(reduced, plan, options);
    if (options.allowToolMoves) {
      const fitted = optimizeToolAssignment(reduced, plan, options);
      if (safe(fitted.evaluation) && (!safe(evaluation) || fitted.evaluation.horizonProfit > evaluation.horizonProfit + EPSILON)) {
        plan = fitted.plan;
        evaluation = fitted.evaluation;
      }
    }
    if (!safe(evaluation)) continue;
    const setup = dismissed.reduce((sum, e) => sum + dismissalFee(e, options), 0);
    const horizonProfit = evaluation.horizonProfit - setup;
    const soloIndex = best.crews.findIndex((crew, i) => !companies[i].disabled && crew.length === 1 && crew[0]._traits.has('talksToMachines'));
    const soloCompany = companies[soloIndex];
    scenarios.push({...plan, dismissedIds:[...ids], ...hiringCooldown(dismissed, model.observedAt),
      soloEmployeeId:soloCompany ? best.crews[soloIndex][0].id : null, soloCompanyId:soloCompany?.id ?? null,
      soloEngineLevel:soloCompany ? options.engineLevelOverrides?.[soloCompany.id] ?? soloCompany.activeUpgradeLevels?.automatedEngine ?? 1 : null,
      horizonProfit, averageProfitPerDay:evaluation.averageProfitPerDay,
      gainOverKeepAll:horizonProfit - keepAll.proposed.horizonProfit, oneTimeCosts:evaluation.fees + setup,
      dismissalFees:setup, enginePPPerDay:evaluation.enginePPPerDay});
  }
  return scenarios;
}

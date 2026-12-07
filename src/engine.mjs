/** WarEra v0.27 workforce planner. Pure/read-only; no network or game mutations.
 * API estimates anchor unchanged employees. Contextual effects are rebuilt;
 * unsupported contextual effects freeze their company's roster by default.
 */
import {normalizeToolPool,maximumWeightAssignment,usableToolHours,toolInventorySummary,toolInventoryLabel} from './tools.mjs';
const n = (v, fallback = 0) => Number.isFinite(Number(v)) ? Number(v) : fallback;
const sum = xs => xs.reduce((a, b) => a + b, 0);
const id = x => typeof x === 'string' ? x : x?._id || x?.id;
const traits = e => new Set((e.traits || []).map(t => typeof t === 'string' ? t : t.code));
const has = (e, t) => e._traits?.has(t) ?? traits(e).has(t);
const copy = x => JSON.parse(JSON.stringify(x));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const keys = (o) => Object.keys(o || {});
const label = code => String(code || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, s => s.toUpperCase());
const flatDynamic = new Set(['laborer','craftsman','specialist','cosmopolitan','xenophobe','patriot','expat','homesick','mentor','rival','bully','comic','earlyBloomer']);
const bonusDynamic = new Set(['management','manager','coreRegion','specialization','tool','happiness','loner','sociable','bandOfBrothers','girlPower','misogynist','manHater','oldFriends','nemesis','primaDonna','taxShy','handy','improviser']);
const happyDynamic = new Set(['loner','sociable','specialist','xenophobe','patriot','homesick','nationalist','envious','primaDonna','bully','comic']);
const uncertainContext = new Set(['claustrophobe']);
const knownTraits = new Set(['anchor','bandOfBrothers','bully','burnout','claustrophobe','climber','comic','cosmopolitan','craftsman','creatureOfHabit','diamondInTheRough','earlyBloomer','envious','expat','flightRisk','foreman','gambler','girlPower','greedy','handy','homesick','improviser','jinx','laborer','lateBloomer','loner','loyal','luckyCharm','manHater','mentor','misogynist','modest','nationalist','nemesis','oldFriends','patriot','primaDonna','quickStudy','recruiter','rival','salvager','scavenger','sociable','specialist','sprinter','statist','stockpiler','talksToMachines','taxShy','trainer','veteran','wornOut','xenophobe']);
export const DEFAULT_OPTIONS = Object.freeze({horizonDays:7,allowProducts:true,allowEmployeeMoves:true,allowCompanyMoves:false,homeOnly:false,marketFeePct:0,employeeMoveHappinessPenalty:0,specializationGrowth:true,ageGrowth:true,conservative:true,avoidNewQuitRisk:true,lockedCompanyIds:[],starts:3,maxPasses:12});
export const ASSUMPTIONS = [
  'A read-only, multi-start search for a strong plan; it does not prove a global maximum or apply game changes.',
  'Gold values use the supplied market snapshot, subtract recipe inputs, NPC wages and company manager wages. Market depth and sale execution are not guaranteed.',
  'Tools and toolboxes are not sold. Trainer adds two available manual training sessions per coworker per day; those sessions are not automatically spent or converted into future stats. Lucky Charm coworker luck is shown without inventing gold payouts. Hiring and skill resets are not optimized.',
  'Each working tool adds its rolled production percentage in every industry. Handy gives +40% while holding a tool and Improviser gives +25% with empty hands. A broken tool gives zero rolled bonus.',
  'An employee loses 15 production bonus points while working in the same company as their named Nemesis. A mutual pair incurs the penalty once per person. Separating them removes it.',
  'Band of Brothers adds 15 production bonus points per male coworker in the same company, up to 30. The employee with the trait does not count toward their own bonus.',
  'Automated Engine output uses the company upgrade level. Talks to Machines doubles that output while its holder is the only assigned employee. Self-work is reported separately because energy also funds training and hiring.',
  'Transfers between your own companies are free. The staffing search checks the 12-hour new-hire dismissal window and accounts for transfer-sensitive traits and existing timed effects.',
  'Prices and quoted wages stay fixed. Tools wear over approximately 500 worked hours at full condition. A worn-out hammer contributes zero production bonus for the remaining hours. The plan values one assignment per employee over the horizon. Modern rosters gain one specialization point per completed working day in the selected product (two with Quick Study), capped independently at 20 per product; saved progress in other products remains available. Aging advances one year per completed day. Tick timing is approximated as 24-hour intervals from the snapshot. Known timed bonuses, care, away periods and moving penalties expire on their saved dates. Quitting, retirement and storage stoppages are flagged, not simulated.',
  'Early Bloomer gives +6 production below age 40, +4 at 40–49, +2 at 50–59 and zero from 60. Creature of Habit loses 30 production-bonus percentage points for the first 72 hours after a company transfer. Veteran starts a new 30-day tenure after transfer; unknown existing tenure is not invented. Rival compares contextual production stats before social coworker effects, not tool-boosted output.',
  'Direct employee swaps are supported even when both companies are full (user-confirmed 2 November 2026). Follow each complete chain before the next production tick so production uses the final teams. Repeated transfers add no generic happiness penalty under current rules.',
  'Each paid production change consumes the API changeItemCost quantity of concrete (currently 5), valued at the supplied concrete market price. Its full value is deducted once from setup and horizon profit, including concrete already owned. Explicit free-change credits are honored. Company relocation uses its separate API fee and free moves. No employee transfer gold fee is documented; the plan counts none.',
  'Several trait interactions are inferred from server-produced breakdowns. Unknown contextual traits or material baseline mismatches lock the affected company in conservative mode.',
];

const resolutionForCheck = {
  paused:'Resume the company in WarEra if you want to plan changes for it, then refresh its roster.',
  hiddenTrait:'A fresh roster can clear this check once WarEra reveals the trait.',
  missingBreakdown:'Refresh the live roster. If WarEra still omits an estimate, that company needs a complete API breakdown.',
  unknownTrait:'The planner needs the in-game trait description to calculate how this worker responds to a different team or product.',
  unresolvedTrait:'Check the in-game trait description and any named coworker. The planner needs that rule or target to compare new teams.',
  baselineMismatch:'Refresh live to rule out a change during the import. If it persists, report the employee and both PP/hour figures so the formula can be checked.',
};
function addModelCheck(company, kind, title, employee, details = {}) {
  company.modelChecks.push({kind, title, action:resolutionForCheck[kind], employeeId:employee?.id, employeeName:employee?.name, ...details});
  company.locks.push(employee ? `${employee.name}: ${title}` : title);
}

function baselineDifferences(employee, forecast, historicalAdjustment) {
  const checks = [
    ['Happiness', employee.happinessBreakdown?.value, forecast.happiness],
    ['Production stat', employee.breakdown?.production?.total, forecast.productionStat],
  ];
  if (!historicalAdjustment) checks.push(['Production bonus (%)', employee.productionBonus?.total, forecast.bonusPercent]);
  return checks.filter(([,api,modeled]) => Number.isFinite(api) && Math.abs(api-modeled) > .011)
    .map(([name,api,modeled]) => `${name} · WarEra ${api.toFixed(2)}, model ${modeled.toFixed(2)}`);
}

export function normalizeSnapshot(raw) {
  if (raw?._normalized) return raw;
  if (!raw?.player || !Array.isArray(raw.companies)) throw new Error('A player and company roster snapshot are required.');
  const countries = Array.isArray(raw.countries) ? raw.countries : Object.values(raw.countries || {});
  const model = { _normalized:true, raw, player:raw.player, playerId:id(raw.player), countryId:id(raw.player.country || raw.player.countryId), observedAt:raw.observedAt, source:raw.source, config:raw.config || {}, prices:raw.prices || {}, regions:raw.regions || {}, countries:Object.fromEntries(countries.map(c => [id(c),c])), companies:[], employees:[], warnings:[] };
  model.products = Object.values(model.config.items || {}).filter(p => p.productionPoints > 0 && ['raw','product'].includes(p.type));
  model.companyById = {}; model.employeeById = {};
  for (const rawCompany of raw.companies) {
    const c = {...rawCompany, id:id(rawCompany), name:rawCompany.name || 'Company', product:rawCompany.itemCode || rawCompany.product, regionId:id(rawCompany.region || rawCompany.regionId), employees:[], locks:[], modelChecks:[]};
    c.roster = rawCompany.roster || {employees:rawCompany.employees || [],hourly:rawCompany.estimate || {}};
    c.capacity = n(c.roster.hourly?.cap, n(model.config.upgradesConfig?.breakRoom?.levels?.[c.activeUpgradeLevels?.breakRoom || 1]?.stats?.maxWorkers, 1));
    c.disabled = Boolean(c.disabledAt || c.roster.hourly?.ifEnabled);
    c.managerCostHour = n(c.roster.hourly?.managerCost);
    c.managerBonus = n(c.roster.employees?.[0]?.productionBonus?.contributions?.find(x => x.source === 'manager')?.percent);
    c.ownerManagementBonus = c.roster.employees?.[0]?.productionBonus?.contributions?.find(x => x.source === 'management')?.percent;
    c.engineDailyPP = n(model.config.upgradesConfig?.automatedEngine?.levels?.[c.activeUpgradeLevels?.automatedEngine || 1]?.stats?.dailyProd);
    c.storageMax = n(model.config.upgradesConfig?.storage?.levels?.[c.activeUpgradeLevels?.storage || 1]?.stats?.maxProduction);
    if(c.disabled) addModelCheck(c,'paused','Company is paused.');
    for (const e0 of c.roster.employees || []) {
      const e = {...e0,id:id(e0),companyId:c.id,_traits:traits(e0),_company:c};
      e.nemesisTargetId = id(e.traits?.find(t => t.code === 'nemesis')?.arg) || null;
      e.quotedNemesisPenalty = n(e.productionBonus?.contributions?.find(x => x.source === 'nemesis')?.percent);
      if (!e.nemesisTargetId && (has(e,'nemesis') || e.quotedNemesisPenalty)) {
        addModelCheck(c,'unresolvedTrait','The API reports an unidentified Nemesis.',e,{trait:'nemesis'});
      }
      if(!e.breakdown?.production || !e.happinessBreakdown || !e.productionBonus || !Number.isFinite(e.estimate?.production)) {
        addModelCheck(c,'missingBreakdown','The API returned an incomplete employee production estimate.',e);
      }
      if((e.traits || []).some(t => t.revealed === false)) addModelCheck(c,'hiddenTrait','The roster contains a hidden trait.',e);
      for(const t of e._traits) if(uncertainContext.has(t)) addModelCheck(c,'unresolvedTrait',`${label(t)} has an unverified coworker or company rule.`,e,{trait:t});
      for(const t of e._traits) if(!knownTraits.has(t)) addModelCheck(c,'unknownTrait',`${label(t)} is missing from the model.`,e,{trait:t});
      c.employees.push(e); model.employees.push(e); model.employeeById[e.id] = e;
    }
    model.companies.push(c); model.companyById[c.id] = c;
  }
  model.quadraticIncomeTax = usesQuadraticIncomeTax(model);
  const pool=normalizeToolPool(model.employees,raw.availableTools);
  model.tools=pool.tools;model.toolById=pool.byId;model.baseToolAssignments=pool.assignments;
  model.toolInventory=toolInventorySummary(pool.tools,raw.toolInventory);
  model.warnings.push(...pool.warnings);
  for(const e of model.employees)if(e.toolItem)e.toolItem=model.toolById[model.baseToolAssignments[e.id]];
  model.basePlan = getDefaultPlan(model);
  for(const c of model.companies) {
    const ctx = makeContext(model,c,c.employees,c.product,c.regionId,DEFAULT_OPTIONS);
    for(const e of c.employees) {
      const eCalc = calcEmployee(model,e,ctx,DEFAULT_OPTIONS,false);
      e.baselinePP = n(e.estimate?.production);
      // Rebase only superseded, identifiable effects in older API quotes.
      // Other discrepancies still participate in the company baseline audit.
      let historicBonusDifference = 0;
      if(e.toolItem?.optimizable && e.toolStatus?.isUsable===false && !eCalc.away && !c.disabled) {
        const historicToolPercent=sum((e.productionBonus?.contributions||[])
          .filter(x=>['tool','handy','improviser'].includes(x.source)).map(x=>n(x.percent)));
        const currentToolPercent=eCalc.toolBonus+(has(e,'handy')?40:0);
        historicBonusDifference += historicToolPercent - currentToolPercent;
      }
      if (!modernRules(e) && has(e,'bandOfBrothers') && eCalc.bandOfBrothersBonus === 30) {
        const oldBonus = e.productionBonus?.contributions?.find(x => x.source === 'bandOfBrothers')?.percent;
        const maleCoworkers = c.employees.filter(o => o.id !== e.id && o.gender === 'male').length;
        if (oldBonus > 30 && oldBonus === 15 * maleCoworkers) historicBonusDifference += oldBonus - 30;
      }
      if (historicBonusDifference && !eCalc.away && !c.disabled) {
        const historicPP=Math.max(0,eCalc.productionStat/4*(1+(eCalc.bonusPercent+historicBonusDifference)/100));
        e.baselinePP=Math.max(0,e.baselinePP+eCalc.ppHour-historicPP);
      }
      // API rounds employee quotes to two decimals. Anything beyond that cannot
      // be explained by display rounding and is gated in conservative search.
      const delta = Math.abs(eCalc.ppHour - e.baselinePP);
      e.baselineError = delta;
      if(!c.disabled && !eCalc.away && Number.isFinite(e.estimate?.production) && delta > .011) {
        addModelCheck(c,'baselineMismatch',`Production differs by ${delta.toFixed(3)} PP/hour.`,e,{
          apiPP:e.estimate.production, modeledPP:eCalc.ppHour,
          differences:baselineDifferences(e,eCalc,historicBonusDifference),
          ...(historicBonusDifference ? {adjustedQuotedPP:e.baselinePP} : {}),
        });
      }
    }
    c.locks = [...new Set(c.locks)];
    if(c.locks.length) model.warnings.push(`${c.name}: ${c.locks.join(' ')}`);
  }
  model.validation = {employees:model.employees.length,withinRounding:model.employees.filter(e=>e.baselineError<=.011 || e._company.disabled).length,lockedCompanies:model.companies.filter(c=>c.locks.length).length,maxError:Math.max(0,...model.employees.map(e=>e.baselineError))};
  return model;
}

export function getDefaultPlan(rawOrModel) {
  const m = rawOrModel?._normalized ? rawOrModel : normalizeSnapshot(rawOrModel);
  return {assignments:Object.fromEntries(m.employees.map(e=>[e.id,e.companyId])),products:Object.fromEntries(m.companies.map(c=>[c.id,c.product])),regions:Object.fromEntries(m.companies.map(c=>[c.id,c.regionId])),toolAssignments:{...m.baseToolAssignments}};
}

function countryIncomeTax(m,countryId) {
  const country=m.countries[countryId];
  return n(country?.taxes?.income ?? country?.tax?.income);
}

function usesQuadraticIncomeTax(model) {
  // The November update changed raw tax losses before Loyal mitigation. Each
  // company's roster and its controller's rate provide an independent check.
  let linear=0, quadratic=0;
  for (const c of model.companies) {
    const rate=countryIncomeTax(model,id(model.regions[c.regionId]?.country));
    if (rate<=0) continue;
    const delta=c.employees.flatMap(e => e.happinessBreakdown?.contributions || [])
      .find(x => x.reason==='incomeTax' && Number.isFinite(x.delta))?.delta;
    if (delta===undefined) continue;
    const matchesLinear=Math.abs(delta+rate)<=.011;
    const matchesQuadratic=Math.abs(delta+rate**2/60)<=.011;
    if (matchesLinear && !matchesQuadratic) linear++;
    if (matchesQuadratic && !matchesLinear) quadratic++;
  }
  if (linear!==quadratic) return quadratic>linear;
  // A 0% source country supplies no distinguishing tax contribution. The
  // Nov 16 API census verifies the quadratic rule for snapshots on/after it.
  const observed=Date.parse(model.observedAt);
  return Number.isFinite(observed) ? observed>=Date.UTC(2026,10,16) : model.raw.live===true;
}

function makeContext(m,c,crew,product,regionId,options) {
  const region = m.regions[regionId] || {};
  const controller = id(region.country); const core = id(region.initialCountry);
  const tax = n(options.taxOverridePct ?? countryIncomeTax(m,controller));
  return {company:c,crew,product,regionId,region,controller,core,tax,item:m.config.items?.[product] || {},price:margin(m,product,options.marketFeePct)};
}

export function productMargin(rawOrModel, product, marketFeePct = 0) {
  return margin(rawOrModel?._normalized ? rawOrModel : normalizeSnapshot(rawOrModel),product,marketFeePct);
}
function margin(m,product,marketFeePct = 0) {
  const p = m.config.items?.[product];
  if(!p?.productionPoints || !Number.isFinite(m.prices[product])) return null;
  const needs = p.productionNeeds || {};
  if(keys(needs).some(k=>!Number.isFinite(m.prices[k]))) return null;
  return (m.prices[product]*(1-marketFeePct/100)-sum(Object.entries(needs).map(([k,q])=>m.prices[k]*q))) / p.productionPoints;
}

const modernRules = e => (e.happinessBreakdown?.contributions || []).some(c=>c.reason==='responsibility');
const completedDays = hours => Math.max(0,Math.floor((n(hours)+1e-9)/24));
function ageAt(e,options) { return n(e.age)+(modernRules(e)&&options.ageGrowth!==false?completedDays(options.elapsedHours):0); }
function earlyBloomerBonus(age) { return age<40?6:age<50?4:age<60?2:0; }
function staticP(m,e,ctx,options={}) {
  let p = n(e.base?.production, n(e.breakdown?.production?.base) + n(e.breakdown?.production?.trained));
  p += sum((e.breakdown?.production?.contributions || []).filter(x=>!x.percent && !flatDynamic.has(x.code)).map(x=>n(x.delta)));
  const home = ctx.controller === e.nationality;
  const homeOrCore = home || ctx.core === e.nationality;
  if(has(e,'laborer')) p += ctx.item.type === 'raw' ? 3 : -1;
  if(has(e,'craftsman')) p += ctx.item.type === 'product' ? 3 : -1;
  if(has(e,'specialist') && e.traits.find(t=>t.code === 'specialist')?.arg === ctx.product) p += 3;
  if(has(e,'patriot') && (modernRules(e)?ctx.core===e.nationality:home)) p += 2;
  if(has(e,'expat') && !home) p += 2;
  if(has(e,'homesick') && !homeOrCore) p -= 2;
  if(has(e,'earlyBloomer')) p += earlyBloomerBonus(ageAt(e,options));
  return p;
}

function observedTime(m,e) { return Date.parse(e._company.rosterObservedAt || e._company.observedAt || m.observedAt || 0); }
function activeAt(contribution, now) { return !contribution.until || Date.parse(contribution.until)>now; }

function currentCompanySince(e) {
  for(const value of [e.companyJoinedAt,e.joinedCompanyAt,e.assignmentStartedAt,e.lastMovedAt,e.transferredAt]) {
    const parsed=Date.parse(value);if(Number.isFinite(parsed))return parsed;
  }
  const moved=e.happinessBreakdown?.contributions?.find(c=>c.reason==='recentlyMoved'&&c.until);
  return moved?Date.parse(moved.until)-168*3600000:null;
}
function awayDelayHours(m,e) {
  const observed=observedTime(m,e);
  return Math.max(0,...(e.eventModifiers||[]).filter(x=>x.kind==='away').map(x=>x.until?Math.max(0,(Date.parse(x.until)-observed)/3600000):Infinity));
}
function specializationAt(m,e,ctx,options) {
  const saved=clamp(n(e.specializations?.[ctx.product]),0,20);
  if(!modernRules(e)||options.specializationGrowth===false||ctx.company.disabled)return saved;
  const days=completedDays(Math.max(0,n(options.elapsedHours)-awayDelayHours(m,e)));
  return Math.min(20,saved+days*(has(e,'quickStudy')?2:1));
}
function tenureBonus(m,e,transferred,elapsedHours,now) {
  if(!has(e,'veteran'))return 0;
  if(transferred)return elapsedHours>=720?20:0;
  const since=currentCompanySince(e);
  if(since!==null)return now-since>=720*3600000?20:0;
  // Creation is not a company join date: a previous transfer may have reset tenure.
  return sum((e.productionBonus?.contributions||[]).filter(c=>c.source==='veteran'&&activeAt(c,now)).map(c=>n(c.percent)));
}
function habitBonus(m,e,transferred,elapsedHours,now) {
  if(!has(e,'creatureOfHabit'))return 0;
  if(transferred)return elapsedHours<72?-30:0;
  const since=currentCompanySince(e);
  if(since!==null)return now>=since&&now-since<72*3600000?-30:0;
  return sum((e.productionBonus?.contributions||[]).filter(c=>c.source==='creatureOfHabit'&&activeAt(c,now)).map(c=>n(c.percent)));
}

function calcEmployee(m,e,ctx,options,applyTransfer = true) {
  const others = ctx.crew.filter(o=>o.id!==e.id), count = others.length;
  const same = others.filter(o=>o.nationality===e.nationality).length;
  const foreign = others.filter(o=>o.nationality!==e.nationality);
  const raw = n(e.base?.production);
  const modern=modernRules(e);
  const beforeSocial = staticP(m,e,ctx,options);
  let p = beforeSocial;
  if(has(e,'cosmopolitan')) p += Math.min(modern?4:Infinity,2*new Set(foreign.map(o=>o.nationality)).size);
  if(has(e,'xenophobe') && foreign.length) p -= 2;
  if(has(e,'bully') && count) p += 2;
  if(has(e,'comic') && count) p -= 1;
  if(has(e,'mentor') && (modern||others.some(o=>n(o.base?.production)<raw))) p -= 1;
  p += 2*others.filter(o=>has(o,'mentor') && n(o.base?.production)>raw).length;
  if(has(e,'rival') && count) p += others.some(o=>staticP(m,o,ctx,options)>beforeSocial) ? 3 : modern?0:-1;
  p = Math.max(1,p);
  let responsibility = n(e.base?.responsibility, n(e.breakdown?.responsibility?.base)+n(e.breakdown?.responsibility?.trained));
  responsibility += sum((e.breakdown?.responsibility?.contributions || []).filter(x=>!['nationalist','foreman','statist'].includes(x.code) && !x.percent).map(x=>n(x.delta)));
  responsibility += 3*others.filter(o=>has(o,'foreman')).length;
  if(!modern && has(e,'nationalist') && same) responsibility += 2;
  if(has(e,'statist') && ctx.tax>20) responsibility += 2;
  responsibility = Math.max(1,responsibility);
  const h = e.happinessBreakdown || {base:50,contributions:[],value:50};
  // Modern API rosters expose responsibility as +3 happiness per effective
  // point; historical snapshots used responsibility to mitigate losses instead.
  const modernResponsibility=modern;
  const elapsedHours=n(options.elapsedHours), now=observedTime(m,e)+elapsedHours*3600000;
  let positives = 0, negatives = 0;
  const addH = delta => delta > 0 ? positives += delta : negatives -= delta;
  for(const contribution of h.contributions || []) {
    if(!activeAt(contribution,now))continue;
    if(contribution.reason==='incomeTax' || (modernResponsibility && contribution.reason==='responsibility') || happyDynamic.has(contribution.code) || contribution.reason==='comicCoworker') continue;
    // Legacy paid-transfer comparisons replace an existing move penalty.
    // A free transfer must not invent an early end to a saved API effect.
    if(applyTransfer && options.employeeMoveHappinessPenalty>0 && e.companyId !== ctx.company.id && contribution.reason==='recentlyMoved') continue;
    addH(n(contribution.delta));
  }
  if(modernResponsibility) addH(3*responsibility);
  // The API rounds the raw tax deduction to two decimals before mitigation.
  const taxLoss = m.quadraticIncomeTax ? Math.round(ctx.tax**2/60*100)/100 : ctx.tax;
  addH(-taxLoss);
  if(has(e,'loner') && !count) addH(5);
  if(has(e,'sociable') && !count) addH(-10);
  if(has(e,'nationalist') && (modern?count>0&&same>=count/2:same>0)) addH(modern?10:5);
  if(has(e,'xenophobe') && foreign.length) addH(-5);
  if(has(e,'patriot') && (modern?ctx.core:ctx.controller) === e.nationality) addH(10);
  if(has(e,'homesick') && ctx.controller !== e.nationality && ctx.core !== e.nationality) addH(-10);
  if(has(e,'specialist') && e.traits.find(t=>t.code==='specialist')?.arg===ctx.product) addH(5);
  const betterPaid = others.filter(o=>n(o.wage)>n(e.wage)).length;
  const highestPaid=others.every(o=>n(e.wage)>n(o.wage));
  if(has(e,'envious')) addH(-Math.min(modern?10:Infinity,5*betterPaid));
  if(has(e,'primaDonna') && (modern?!highestPaid:count>0&&betterPaid>0)) addH(-10);
  addH(-10*others.filter(o=>has(o,'bully')).length);
  addH(10*others.filter(o=>has(o,'comic')).length);
  const transferred = applyTransfer && e.companyId!==ctx.company.id;
  if(transferred && elapsedHours<168) addH(-options.employeeMoveHappinessPenalty);
  const mitigation = (modernResponsibility?1:1-clamp(responsibility/10,0,1))*(has(e,'loyal')?.5:1);
  const rawHappiness = n(h.base,50)+positives-negatives*mitigation;
  const happiness = m.quadraticIncomeTax ? Math.min(100,rawHappiness) : rawHappiness;
  let bonus = sum((e.productionBonus?.contributions || []).filter(x=>!bonusDynamic.has(x.source) && !['veteran','creatureOfHabit'].includes(x.source) && activeAt(x,now) && !(x.source==='sprinter' && e.createdAt && Date.parse(e.createdAt)+86400000<=now)).map(x=>n(x.percent)));
  const ownerManagement = n(m.player.skills?.management?.total,n(m.player.skills?.management?.value,1));
  bonus += n(ctx.company.ownerManagementBonus,2*ownerManagement) + ctx.company.managerBonus + (ctx.core===m.countryId?5:0);
  const specialization=specializationAt(m,e,ctx,options);
  bonus += specialization;
  bonus += tenureBonus(m,e,transferred,elapsedHours,now)+habitBonus(m,e,transferred,elapsedHours,now);
  bonus += happiness-50;
  if(has(e,'loner') && !count) bonus+=100;
  if(has(e,'sociable')) bonus+=25*count;
  const bandOfBrothersBonus = has(e,'bandOfBrothers')
    ? 15 * Math.min(2, others.filter(o => o.gender === 'male').length)
    : 0;
  bonus += bandOfBrothersBonus;
  if(has(e,'girlPower')) bonus+=Math.min(modern?30:Infinity,15*others.filter(o=>o.gender==='female').length);
  if(has(e,'misogynist')) bonus-=15*others.filter(o=>o.gender==='female').length;
  if(has(e,'manHater')) bonus-=15*others.filter(o=>o.gender==='male').length;
  if(has(e,'oldFriends') && others.some(o=>o.id===e.traits.find(t=>t.code==='oldFriends')?.arg)) bonus+=15;
  const nemesisPenalty = e.nemesisTargetId
    ? (others.some(o => o.id === e.nemesisTargetId) ? -15 : 0)
    : e.quotedNemesisPenalty;
  bonus += nemesisPenalty;
  if(has(e,'primaDonna') && (modern?highestPaid:count>0&&!betterPaid)) bonus+=20;
  if(has(e,'taxShy')) bonus-=Math.min(30,ctx.tax);
  const tool=assignedTool(e,options);
  const compatible=Boolean(tool && tool.state>0
    && (elapsedHours<usableToolHours(tool) || elapsedHours-awayDelayHours(m,e)<usableToolHours(tool)));
  const toolBonus=compatible?n(tool.skills.production):0;
  bonus+=toolBonus;
  if(has(e,'handy') && tool) bonus+=40;
  if(has(e,'improviser') && !tool) bonus+=25;
  const away = (e.eventModifiers || []).some(x=>x.kind==='away' && activeAt(x,now));
  const ppHour = away || ctx.company.disabled ? 0 : productionPerHour(p,bonus);
  const threshold=has(e,'flightRisk')?50:30;
  const quitRisk = !has(e,'anchor') && happiness<threshold;
  const trainerExtraSessionsPerDay=2*others.filter(o=>has(o,'trainer')).length;
  const luckBase=n(e.base?.luck,n(e.breakdown?.luck?.base)+n(e.breakdown?.luck?.trained));
  const luckStatic=sum((e.breakdown?.luck?.contributions||[]).filter(x=>x.code!=='luckyCharm'&&x.reason!=='luckyCharm'&&!x.percent&&activeAt(x,now)).map(x=>n(x.delta)));
  const luck=luckBase+luckStatic+3*others.filter(o=>has(o,'luckyCharm')).length;
  return {id:e.id,name:e.name,companyId:ctx.company.id,originalCompanyId:e.companyId,product:ctx.product,productionStat:p,responsibility,happiness,bonusPercent:bonus,nemesisPenalty,bandOfBrothersBonus,ppHour,wageHour:ctx.company.disabled||away?0:n(e.wage,n(e.estimate?.wage)),quitRisk,quitThreshold:threshold,transferred,away,toolCompatible:Boolean(compatible),toolId:tool?id(tool):null,toolBonus,specialization,age:ageAt(e,options),trainerExtraSessionsPerDay,luck,traits:[...e._traits]};
}

function productionPerHour(stat, bonus) {
  return Math.max(0, stat / 4 * (1 + bonus / 100));
}

function assignedTool(employee,options) {
  return Object.hasOwn(options.toolOverrides||{},employee.id)?options.toolOverrides[employee.id]:employee.toolItem;
}

function engineOutputForLevel(model,level) {
  if (!Number.isInteger(level) || level < 1) return undefined;
  const output = model.config.upgradesConfig?.automatedEngine?.levels?.[level]?.stats?.dailyProd;
  return Number.isFinite(output) && output >= 0 ? output : undefined;
}

export function companyEvaluation(m,c,crew,product,regionId,options,unchanged=false) {
  const ctx=makeContext(m,c,crew,product,regionId,options);
  const rows=crew.map(e=>calcEmployee(m,e,ctx,options));
  const wage = sum(rows.map(e=>e.wageHour))*24;
  // Preserve authoritative quoted PP for the entire unchanged company. For
  // changed crews use the same unrounded production formula in both branches.
  if(unchanged && ctx.tax===countryIncomeTax(m,ctx.controller)) for(const row of rows) {const e=m.employeeById[row.id];row.ppHour=e.baselinePP;row.happiness=n(e.happinessBreakdown?.value,50);row.quitRisk=n(e.happinessBreakdown?.quitChance)>0;}
  const employeePP=sum(rows.map(e=>e.ppHour));
  const sameCrew = crew.length === c.employees.length && crew.every(e => e.companyId === c.id);
  const quotedMultiplier = c.roster.hourly?.engineMultiplier;
  const soloMachinist = crew.length === 1 && has(crew[0],'talksToMachines');
  const engineMultiplier = sameCrew && Number.isFinite(quotedMultiplier)
    ? quotedMultiplier
    : (soloMachinist ? 2 : 1);
  const baseEnginePP = engineOutputForLevel(m,options.engineLevelOverrides?.[c.id]) ?? c.engineDailyPP;
  const enginePP = c.disabled ? 0 : baseEnginePP * engineMultiplier;
  const manager=c.managerCostHour*24;
  const ppDay=employeePP*24+enginePP;
  const output=ctx.price===null?null:ppDay*ctx.price;
  const productChangeConcrete=product!==c.product?Math.max(0,n(m.config.company?.changeItemCost,5))*(n(c.freeItemChanges ?? c.freeChanges)>0?0:1):0;
  const productChangeUnitPrice=Number.isFinite(m.prices.concrete)&&m.prices.concrete>0?m.prices.concrete:null;
  const productCost=productChangeConcrete===0?0:productChangeUnitPrice===null?null:productChangeConcrete*productChangeUnitPrice;
  const moveCost=regionId!==c.regionId?Math.max(0,n(m.config.company?.moveCost,5))*(n(c.freeMoves)>0?0:1):0;
  const costsKnown=productCost!==null;
  const totalFees=costsKnown?productCost+moveCost:null;
  const profit=(output??0)-wage-manager;
  const end=options.horizonDays*24, moments=new Set([0,end]);
  for(let day=1;day<options.horizonDays;day++)moments.add(day*24);
  if(options.employeeMoveHappinessPenalty>0&&rows.some(e=>e.transferred)&&end>168)moments.add(168);
  if(rows.some(e=>e.transferred&&has(m.employeeById[e.id],'creatureOfHabit'))&&end>72)moments.add(72);
  if(rows.some(e=>e.transferred&&has(m.employeeById[e.id],'veteran'))&&end>720)moments.add(720);
  for(const e of crew) {
    const observation=observedTime(m,e);
    for(const effect of [...(e.happinessBreakdown?.contributions||[]),...(e.productionBonus?.contributions||[]),...(e.eventModifiers||[])]) {
      if(effect.until){const hours=(Date.parse(effect.until)-observation)/3600000;if(hours>0&&hours<end)moments.add(hours);}
    }
    if(has(e,'sprinter')&&e.createdAt){const hours=(Date.parse(e.createdAt)+86400000-observation)/3600000;if(hours>0&&hours<end)moments.add(hours);}
    const since=currentCompanySince(e);
    if(e.companyId===c.id&&since!==null)for(const duration of [has(e,'creatureOfHabit')?72:null,has(e,'veteran')?720:null].filter(x=>x!==null)) {
      const hours=(since+duration*3600000-observation)/3600000;if(hours>0&&hours<end)moments.add(hours);
    }
    const delay=awayDelayHours(m,e);
    const tool=assignedTool(e,options);
    const expires=delay+usableToolHours(tool);
    if(tool?.state>0 && expires>0 && expires<end)moments.add(expires);
    if(options.specializationGrowth!==false&&modernRules(e)&&Number.isFinite(delay)&&delay>0)for(let hours=delay+24;hours<end;hours+=24)moments.add(hours);
  }
  const timeline=[...moments].sort((a,b)=>a-b);
  let horizonProfit=-totalFees;
  const series=[{day:0,gold:-totalFees}];
  for(const row of rows){row.minimumHappiness=row.happiness;row.riskDuringHorizon=row.quitRisk;}
  for(let i=1;i<timeline.length;i++) {
    const duration=timeline[i]-timeline[i-1], elapsedHours=(timeline[i]+timeline[i-1])/2;
    const future=crew.map(e=>calcEmployee(m,e,ctx,{...options,elapsedHours}));
    if(options.toolValuationPeriods && !c.disabled) {
      for (const employee of future) {
        const periods=options.toolValuationPeriods.get(employee.id);
        if (periods && !employee.away) periods.push({hours:duration,stat:employee.productionStat,bonus:employee.bonusPercent,pp:employee.ppHour});
      }
    }
    for(const f of future){const row=rows.find(e=>e.id===f.id);row.minimumHappiness=Math.min(row.minimumHappiness,f.happiness);row.riskDuringHorizon ||= f.quitRisk;}
    const hourProfit=(sum(future.map(e=>e.ppHour))+enginePP/24)*(ctx.price??0)-sum(future.map(e=>e.wageHour))-manager/24;
    horizonProfit+=hourProfit*duration;
    if(timeline[i]===end||Number.isInteger(timeline[i]/24))series.push({day:timeline[i]/24,gold:horizonProfit});
  }
  const settled=crew.map(e=>calcEmployee(m,e,ctx,{...options,elapsedHours:end}));
  for(const future of settled) {
    const row=rows.find(e=>e.id===future.id);
    row.projectedSpecialization=future.specialization;row.projectedAge=future.age;
    row.retirementWithinHorizon=future.age>=65||n(m.employeeById[row.id]?.retireInDays,Infinity)<=options.horizonDays;
  }
  const postTransferProfit=(sum(settled.map(e=>e.ppHour))*24+enginePP)*(ctx.price??0)-sum(settled.map(e=>e.wageHour))*24-manager;
  return {id:c.id,companyId:c.id,name:c.name,product,regionId,regionName:ctx.region.name||'Unknown region',countryId:ctx.controller,capacity:c.capacity,employeeIds:crew.map(e=>e.id),employeeRows:rows,productionPerHour:employeePP,employeePPPerDay:employeePP*24,enginePPPerDay:enginePP,totalPPPerDay:ppDay,marginPerPP:ctx.price,outputValuePerDay:output,wagesPerDay:wage,managerCostPerDay:manager,profitPerDay:profit,averageProfitPerDay:(horizonProfit+(totalFees??0))/options.horizonDays,settledProfitPerDay:postTransferProfit,horizonProfit:costsKnown?horizonProfit:null,fees:totalFees,costsKnown,productChangeConcrete,productChangeUnitPrice,productChangeFee:productCost,companyMoveFee:moveCost,atRiskCount:rows.filter(e=>e.riskDuringHorizon).length,series:costsKnown?series:series.map(p=>({...p,gold:null})),storageHours:c.storageMax && ppDay>0?Math.max(0,c.storageMax-n(c.production))/(ppDay/24):null};
}

export function optionsFor(options={}) { return {...DEFAULT_OPTIONS,...options,horizonDays:clamp(n(options.horizonDays,7),1,365),marketFeePct:clamp(n(options.marketFeePct),0,45),employeeMoveHappinessPenalty:clamp(n(options.employeeMoveHappinessPenalty,0),0,50)}; }

export function retainedModel(model, dismissed) {
  if (!dismissed.length) return model;
  const ids = new Set(dismissed.map(employee => employee.id));
  const employees = model.employees.filter(employee => !ids.has(employee.id));
  // Keep the original company rosters and tool pool as anchors for API quotes,
  // tenure, coworker effects and the gear that becomes available after firing.
  return {...model, employees, baseToolAssignments:Object.fromEntries(employees.map(e => [e.id,model.baseToolAssignments[e.id]]))};
}

export function hiringCooldown(dismissed, observedAt) {
  if (!dismissed.length) return {eligibleNow:true, earliestDismissalAt:null};
  const observed = Date.parse(observedAt);
  const dates = dismissed.map(e => Date.parse(e.createdAt) + 12 * 3_600_000);
  if (!Number.isFinite(observed) || dates.some(date => !Number.isFinite(date))) {
    return {eligibleNow:false, earliestDismissalAt:null, ineligibleReason:'Hire date or snapshot time unavailable. Verify eligibility in WarEra.'};
  }
  const eligibleAt = Math.max(...dates);
  return {eligibleNow:eligibleAt <= observed, earliestDismissalAt:new Date(eligibleAt).toISOString(),
    ...(eligibleAt > observed ? {ineligibleReason:'A recent hire has not completed the 12-hour firing cooldown at the snapshot time.'} : {})};
}

export function dismissalFee(employee,options) {
  const fee = options.dismissalCostsByEmployee?.[employee.id] ?? options.dismissalFeePerEmployee ?? 0;
  if (!Number.isFinite(fee) || fee < 0) throw new Error('Dismissal costs must be finite nonnegative gold amounts.');
  return fee;
}

function isCompanyUnchanged(m,c,plan,crew) { const tools={...m.baseToolAssignments,...plan.toolAssignments};return (plan.products[c.id]||c.product)===c.product && (plan.regions[c.id]||c.regionId)===c.regionId && crew.length===c.employees.length && crew.every(e=>e.companyId===c.id&&(tools[e.id]??null)===(m.baseToolAssignments?.[e.id]??null)); }

function withPlanTools(m,plan,options) {
  const assignments={...m.baseToolAssignments,...plan.toolAssignments};
  return {...options,toolOverrides:Object.fromEntries(m.employees.map(e=>[e.id,assignments[e.id]?m.toolById[assignments[e.id]]:null]))};
}

export function evaluatePlan(rawOrModel, suppliedPlan, suppliedOptions={}) {
  const original=normalizeSnapshot(rawOrModel), plan=suppliedPlan||getDefaultPlan(original);
  const dismissedIds=new Set(plan.dismissedIds ?? []);
  const dismissed=dismissedIds.size ? original.employees.filter(e=>dismissedIds.has(e.id)) : [];
  const m=retainedModel(original,dismissed), options=withPlanTools(m,plan,optionsFor(suppliedOptions));
  const warnings=[],errors=[],rows=[];
  const firingFees=new Map();
  if (dismissedIds.size) {
    if (dismissed.length!==dismissedIds.size) errors.push('The dismissal list includes an employee outside this roster.');
    const cooldown=hiringCooldown(dismissed,m.observedAt);
    if (!cooldown.eligibleNow) errors.push(cooldown.ineligibleReason);
    for (const e of dismissed) {
      if (options.protectedEmployeeIds?.includes(e.id)) errors.push(`${e.name} is protected from dismissal.`);
      if (e._company.disabled) errors.push(`${e.name} works at a paused company.`);
      if (plan.assignments?.[e.id] || plan.toolAssignments?.[e.id]) errors.push(`${e.name} cannot be assigned after dismissal.`);
      firingFees.set(e.companyId,(firingFees.get(e.companyId) ?? 0)+dismissalFee(e,options));
    }
  }
  if (options.engineLevelOverrides != null) {
    if (typeof options.engineLevelOverrides !== 'object' || Array.isArray(options.engineLevelOverrides)) {
      errors.push('Engine levels must be supplied by company ID.');
    } else for (const [companyId,level] of Object.entries(options.engineLevelOverrides)) {
      if (!Object.hasOwn(m.companyById,companyId)) errors.push('Engine level supplied for an unknown company.');
      else if (engineOutputForLevel(m,level) === undefined) errors.push(`Choose a configured Automated Engine level for ${m.companyById[companyId].name}.`);
    }
  }
  const toolAssignments={...m.baseToolAssignments,...plan.toolAssignments},usedTools=new Set();
  for(const e of m.employees) {
    const selected=toolAssignments[e.id],tool=selected?m.toolById[selected]:null;
    if(selected&&!tool)errors.push(`Unknown tool assigned to ${e.name}.`);
    if(selected&&usedTools.has(selected))errors.push('A tool is assigned to more than one employee.');
    if(selected)usedTools.add(selected);
    if(tool&&!tool.optimizable&&selected!==m.baseToolAssignments[e.id])errors.push(`${e.name}: this tool is broken or missing its production percentage.`);
    if(selected!==m.baseToolAssignments[e.id]&&((options.lockedCompanyIds||[]).includes(e.companyId)||(options.conservative&&e._company.locks.length)))errors.push(`${e.name}: a locked company's tool setup must stay unchanged.`);
  }
  const crewByCompany=Object.fromEntries(m.companies.map(c=>[c.id,[]]));
  for(const e of m.employees) {
    const dest=plan.assignments?.[e.id]||e.companyId;
    if(!crewByCompany[dest]) errors.push(`Unknown company for ${e.name}.`); else crewByCompany[dest].push(e);
  }
  for(const c of m.companies) {
    const crew=crewByCompany[c.id],product=plan.products?.[c.id]||c.product,region=plan.regions?.[c.id]||c.regionId;
    if(crew.length>c.capacity) errors.push(`${c.name} exceeds its employee capacity.`);
    if(!m.regions[region]) errors.push(`${c.name} has an unknown region.`);
    const unchanged=isCompanyUnchanged(m,c,{...plan,products:plan.products||{},regions:plan.regions||{}},crew);
    const locked=(options.lockedCompanyIds||[]).includes(c.id)||(options.conservative&&c.locks.length);
    if(locked&&!unchanged) errors.push(`${c.name} is locked; keep its roster, product and location unchanged.`);
    const result=companyEvaluation(m,c,crew,product,region,options,unchanged);
    result.dismissalFees=firingFees.get(c.id) ?? 0;
    if (result.dismissalFees && result.costsKnown) {
      result.fees+=result.dismissalFees;
      result.horizonProfit-=result.dismissalFees;
      for (const point of result.series) point.gold-=result.dismissalFees;
    }
    if(result.marginPerPP===null) errors.push(`Price or recipe data is missing for ${label(product)}.`);
    if(!result.costsKnown) errors.push(`${c.name}: a positive concrete market price is required to value its production change.`);
    rows.push(result);
  }
  const employeeRows=rows.flatMap(c=>c.employeeRows);
  const selfPP=n(m.player.skills?.production?.total,n(m.player.skills?.production?.value,30));
  const best=rows.filter(c=>!m.companyById[c.id].disabled && c.marginPerPP!==null).sort((a,b)=>b.marginPerPP-a.marginPerPP)[0];
  const retiring=employeeRows.filter(e=>e.retirementWithinHorizon);
  if(retiring.length) warnings.push(`${retiring.map(e=>e.name).join(', ')} may reach retirement within this horizon. This fixed-roster estimate does not remove their later output or wages.`);
  if(m.employees.some(e=>has(e,'veteran')&&currentCompanySince(e)===null&&plan.assignments?.[e.id]===e.companyId)) warnings.push('An existing Veteran company-tenure date is unavailable. The forecast preserves the current quoted bonus but does not invent its future activation date.');
  if(rows.some(c=>c.storageHours!==null&&c.storageHours<24)) warnings.push('Some companies can fill storage within a day; collect production often enough.');
  if(employeeRows.some(e=>e.riskDuringHorizon)) warnings.push('Some employees fall below their quitting threshold within this horizon. This fixed-roster value does not deduct future departures.');
  const costsKnown=rows.every(c=>c.costsKnown);
  const fees=costsKnown?sum(rows.map(c=>c.fees)):null,horizonProfit=costsKnown?sum(rows.map(c=>c.horizonProfit)):null;
  const productChangeConcrete=sum(rows.map(c=>c.productChangeConcrete)),productChangeValue=costsKnown?sum(rows.map(c=>c.productChangeFee)):null;
  const series=(rows[0]?.series||[{day:0,gold:0},{day:options.horizonDays,gold:0}]).map((point,i)=>({day:point.day,gold:costsKnown?sum(rows.map(c=>c.series[i]?.gold||0)):null}));
  return {valid:!errors.length,errors,warnings,companyRows:rows,employeeRows,productionPerHour:sum(rows.map(c=>c.productionPerHour)),enginePPPerDay:sum(rows.map(c=>c.enginePPPerDay)),outputValuePerDay:sum(rows.map(c=>c.outputValuePerDay||0)),wagesPerDay:sum(rows.map(c=>c.wagesPerDay)),managerCostPerDay:sum(rows.map(c=>c.managerCostPerDay)),profitPerDay:sum(rows.map(c=>c.profitPerDay)),averageProfitPerDay:sum(rows.map(c=>c.averageProfitPerDay)),settledProfitPerDay:sum(rows.map(c=>c.settledProfitPerDay)),horizonProfit,fees,costsKnown,productChangeConcrete,productChangeValue,series,atRiskCount:employeeRows.filter(e=>e.riskDuringHorizon).length,selfWork:best?{companyId:best.id,companyName:best.name,product:best.product,productionPerAction:selfPP,goldPerAction:selfPP*best.marginPerPP,energyPerAction:10}:null};
}

function optimizeProductionCore(rawOrModel,suppliedOptions={}) {
  const m=normalizeSnapshot(rawOrModel), options=optionsFor(suppliedOptions), baselinePlan=getDefaultPlan(m), baseline=evaluatePlan(m,baselinePlan,options);
  if(!baseline.valid) return {model:m,plan:baselinePlan,baseline,proposed:baseline,gainPerDay:0,averageGainPerDay:0,netGainOverHorizon:0,fees:0,breakEvenDays:null,series:baseline.series.map(p=>({day:p.day,baselineGold:p.gold,proposedGold:p.gold})),actions:[],companyChanges:[],assumptions:ASSUMPTIONS,warnings:baseline.errors,implementation:{requiresSpareSlot:false,executableNow:false,blockedEmployeeMoves:0,spareSlots:0},search:{method:'No search: incomplete source data',evaluations:0,starts:0}};
  const locked=new Set([...(options.lockedCompanyIds||[]),...m.companies.filter(c=>c.disabled||(options.conservative&&c.locks.length)).map(c=>c.id)]);
  const movable=m.employees.filter(e=>!locked.has(e.companyId));
  const companies=m.companies.filter(c=>!locked.has(c.id));
  const spareSlots=sum(companies.map(c=>Math.max(0,c.capacity-c.employees.length)));
  const canReassign=options.allowEmployeeMoves;
  const toolAssignments={...m.baseToolAssignments,...options._fixedToolAssignments};
  const searchOptions=withPlanTools(m,{toolAssignments},options);
  const baselineRisk=new Set(baseline.employeeRows.filter(e=>e.riskDuringHorizon).map(e=>e.id));
  const memo=new Map(); let evaluations=0;
  const configuredProducts=options.allowedProducts?.length?options.allowedProducts:m.products.map(p=>p.code);
  // The same country/core status has identical modelled economics for a whole
  // company. One home representative avoids hundreds of redundant candidates.
  const homeRegions=Object.values(m.regions).filter(r=>id(r.country)===m.countryId && id(r.initialCountry)===m.countryId);
  const homeRegion=homeRegions.sort((a,b)=>String(a.name).localeCompare(String(b.name)))[0];
  function bestFor(c,crew,currentProduct,currentRegion) {
    const ps=options.allowProducts&&!locked.has(c.id)?[...new Set([c.product,...configuredProducts])]:[currentProduct];
    const rs=options.allowCompanyMoves&&!locked.has(c.id)&&homeRegion?[...new Set([c.regionId,id(homeRegion)])]:[currentRegion];
    let best=null;
    for(const regionId of rs) for(const product of ps) {
      if(options.homeOnly&&options.allowCompanyMoves&&homeRegion&&regionId!==id(homeRegion)&&id(m.regions[regionId]?.country)!==m.countryId) continue;
      const cacheKey=[c.id,crew.map(e=>e.id).sort().join(','),product,regionId].join('|');
      let v=memo.get(cacheKey);
      if(!v) {evaluations++; v=companyEvaluation(m,c,crew,product,regionId,searchOptions,isCompanyUnchanged(m,c,{products:{[c.id]:product},regions:{[c.id]:regionId},toolAssignments},crew));memo.set(cacheKey,v);}
      if(v.marginPerPP===null||!v.costsKnown) continue;
      if(options.avoidNewQuitRisk&&v.employeeRows.some(e=>e.riskDuringHorizon&&!baselineRisk.has(e.id))) continue;
      if(options.minHappiness!==undefined&&v.employeeRows.some(e=>e.minimumHappiness<n(options.minHappiness))) continue;
      if(!best||v.horizonProfit>best.horizonProfit+1e-9) best=v;
    }
    return best;
  }
  function configure(assignments) {
    const crew=Object.fromEntries(m.companies.map(c=>[c.id,[]]));
    for(const e of m.employees)crew[assignments[e.id]].push(e);
    let score=0; const results={};
    for(const c of m.companies){if(crew[c.id].length>c.capacity)return null;const v=bestFor(c,crew[c.id],c.product,c.regionId);if(!v)return null;results[c.id]=v;score+=v.horizonProfit;}
    return {assignments:{...assignments},results,score,crew};
  }
  let best=configure(options._seedPlan?.assignments||baselinePlan.assignments);
  if(!best) best={assignments:baselinePlan.assignments,results:Object.fromEntries(baseline.companyRows.map(c=>[c.id,c])),score:baseline.horizonProfit,crew:Object.fromEntries(m.companies.map(c=>[c.id,c.employees]))};
  let rng=0x71b981; const random=()=>{rng^=rng<<13;rng^=rng>>>17;rng^=rng<<5;return (rng>>>0)/4294967296;};
  const starts=canReassign?Math.max(1,Math.min(6,n(options.starts,3))):1;
  for(let start=0;start<starts;start++) {
    let state=start===0?best:configure(best.assignments);
    if(start&&state&&movable.length>1) {
      const randomAssignments={...state.assignments};
      for(let k=0;k<Math.min(movable.length,8);k++){const a=movable[Math.floor(random()*movable.length)],b=movable[Math.floor(random()*movable.length)];[randomAssignments[a.id],randomAssignments[b.id]]=[randomAssignments[b.id],randomAssignments[a.id]];}
      state=configure(randomAssignments)||state;
    }
    if(!canReassign)break;
    for(let pass=0;pass<options.maxPasses;pass++) {
      let improvement=null;
      function attempt(a,dest,b=null) {
        const from=state.assignments[a.id];if(from===dest)return;
        const fromCrew=state.crew[from].filter(e=>e.id!==a.id),toCrew=state.crew[dest].filter(e=>e.id!==b?.id);
        if(b)fromCrew.push(b);toCrew.push(a);
        if(toCrew.length>m.companyById[dest].capacity)return;
        const av=bestFor(m.companyById[from],fromCrew,state.results[from].product,state.results[from].regionId),bv=bestFor(m.companyById[dest],toCrew,state.results[dest].product,state.results[dest].regionId);
        if(!av||!bv)return;
        const score=state.score-state.results[from].horizonProfit-state.results[dest].horizonProfit+av.horizonProfit+bv.horizonProfit;
        if(score>state.score+1e-7&&(!improvement||score>improvement.score))improvement={a,b,from,dest,av,bv,fromCrew,toCrew,score};
      }
      for(let i=0;i<movable.length;i++) {
        const a=movable[i];
        for(const c of companies)if(state.crew[c.id].length<c.capacity)attempt(a,c.id);
        for(let j=i+1;j<movable.length;j++)attempt(a,state.assignments[movable[j].id],movable[j]);
      }
      if(!improvement)break;
      const t=improvement;state.assignments[t.a.id]=t.dest;if(t.b)state.assignments[t.b.id]=t.from;
      state.results[t.from]=t.av;state.results[t.dest]=t.bv;state.crew[t.from]=t.fromCrew;state.crew[t.dest]=t.toCrew;state.score=t.score;
    }
    if(state&&state.score>best.score+1e-7)best=state;
  }
  const plan={toolAssignments,assignments:{...best.assignments},products:Object.fromEntries(m.companies.map(c=>[c.id,best.results[c.id].product])),regions:Object.fromEntries(m.companies.map(c=>[c.id,best.results[c.id].regionId]))};
  let proposed=evaluatePlan(m,plan,options);
  if(!proposed.valid||proposed.horizonProfit<baseline.horizonProfit-1e-7) {proposed=baseline;Object.assign(plan,baselinePlan);}
  return resultForPlan(m,plan,baseline,proposed,options,{method:'Deterministic multi-start single transfers and pair swaps; best product/location for each tested crew',evaluations,starts,cachedCompanyScenarios:memo.size});
}

function toolChangeActions(m,plan) {
  const changes=m.employees.filter(e=>(plan.toolAssignments?.[e.id]??null)!==(m.baseToolAssignments[e.id]??null));
  const actions=[];
  for(const e of changes) {
    const old=m.toolById[m.baseToolAssignments[e.id]];
    if(old)actions.push({type:'unequipTool',employeeId:e.id,companyId:e.companyId,toolId:old.id,title:`Remove the +${n(old.skills.production)}% tool from ${e.name}`,detail:`Open ${e._company.name} and return this tool to inventory.`,cost:0});
  }
  for(const e of changes) {
    const tool=m.toolById[plan.toolAssignments?.[e.id]];
    const companyId=plan.assignments[e.id];
    if(tool) {
      const condition=tool.durabilityAssumed?'condition unreported':`${tool.state}/${tool.maxState||100} condition`;
      const origin=tool.originalEmployeeId?`from ${m.employeeById[tool.originalEmployeeId]?.name||'the employee roster'}`:'from spare inventory';
      actions.push({type:'equipTool',employeeId:e.id,companyId,toolId:tool.id,
        title:`Give the +${tool.skills.production}% tool to ${e.name}`,
        detail:`Use the hammer ${origin} (${condition}) at ${m.companyById[companyId].name}, making ${label(plan.products[companyId])}.`,cost:0});
    }
  }
  return actions;
}

/** For fixed teams/products, tool benefits are additive in the production
 * formula. Solve their one-owner allocation exactly, including empty hands.
 */
export function optimizeToolAssignment(rawOrModel,startingPlan,suppliedOptions={}) {
  const m=normalizeSnapshot(rawOrModel),options=optionsFor(suppliedOptions),plan=copy(startingPlan||getDefaultPlan(m));
  const fixed=new Set(m.employees.filter(e=>e._company.disabled||(options.lockedCompanyIds||[]).includes(e.companyId)||(options.conservative&&e._company.locks.length)||(e.toolItem&&e.toolItem.skills.production===null)).map(e=>e.id));
  const employees=m.employees.filter(e=>!fixed.has(e.id));
  // A holder can keep a broken tool for Handy, replace it, or remove it for
  // Improviser. Only working tools may be newly assigned to someone else.
  const tools=m.tools.filter(t=>!fixed.has(t.originalEmployeeId)&&(t.optimizable||t.originalEmployeeId))
    .sort((a,b)=>Number(a.durabilityAssumed)-Number(b.durabilityAssumed)||usableToolHours(b)-usableToolHours(a));
  const assignments={...m.baseToolAssignments};for(const e of employees)assignments[e.id]=null;
  const without={...plan,toolAssignments:assignments};
  // Sample each employee once per forecast interval with empty hands. A tool
  // changes only its holder's bonus, so duplicate rolls need no crew re-runs.
  const periods=new Map(employees.map(e=>[e.id,[]]));
  const base=evaluatePlan(m,without,{...options,toolValuationPeriods:periods});
  if(!base.valid)return {plan,evaluation:evaluatePlan(m,plan,options)};
  const byCompany=Object.fromEntries(base.companyRows.map(c=>[c.id,c]));
  const weights=employees.map(e=>{
    const price=byCompany[plan.assignments[e.id]].marginPerPP;
    const holdingBonus=(has(e,'handy')?40:0)-(has(e,'improviser')?25:0);
    const values=new Map();
    return [...tools.map(t=>{
      if(!t.optimizable&&t.originalEmployeeId!==e.id)return -1e12;
      const percent=t.state>0?t.skills.production:0;
      let hoursLeft=Math.min(options.horizonDays*24,usableToolHours(t));
      const key=percent+'|'+hoursLeft;
      if(!values.has(key)) {
        let gain=0;
        for(const period of periods.get(e.id)) {
          const working=Math.min(period.hours,hoursLeft);
          const holding=period.bonus+holdingBonus;
          gain+=working*(productionPerHour(period.stat,holding+percent)-period.pp)
            +(period.hours-working)*(productionPerHour(period.stat,holding)-period.pp);
          hoursLeft-=working;
        }
        values.set(key,gain*price);
      }
      return values.get(key)+(m.baseToolAssignments[e.id]===t.id?1e-10:-1e-10);
    }),...employees.map(()=>0)];
  });
  const selected=maximumWeightAssignment(weights);
  employees.forEach((e,i)=>assignments[e.id]=selected[i]<tools.length?tools[selected[i]].id:null);
  const next={...plan,toolAssignments:assignments},evaluation=evaluatePlan(m,next,options);
  return evaluation.valid?{plan:next,evaluation}:{plan,evaluation:evaluatePlan(m,plan,options)};
}

export function optimizeProduction(rawOrModel,suppliedOptions={}) {
  const m=normalizeSnapshot(rawOrModel),options=optionsFor(suppliedOptions);
  const initial=optimizeProductionCore(m,options);
  if(!options.allowToolMoves||!m.tools.some(t=>t.optimizable||t.originalEmployeeId)||!initial.proposed.valid)return initial;
  let best={plan:initial.plan,evaluation:initial.proposed},passes=0,toolCandidates=0;
  const risk=new Set(initial.baseline.employeeRows.filter(e=>e.riskDuringHorizon).map(e=>e.id));
  const accept=candidate=>{
    if(!candidate.evaluation.valid||(options.avoidNewQuitRisk&&candidate.evaluation.employeeRows.some(e=>e.riskDuringHorizon&&!risk.has(e.id))))return false;
    if(candidate.evaluation.horizonProfit>best.evaluation.horizonProfit+1e-7){best=candidate;return true;}return false;
  };
  accept(optimizeToolAssignment(m,getDefaultPlan(m),options));
  accept(optimizeToolAssignment(m,best.plan,options));
  // Alternate whole-workforce search, exact tool matching and product trials.
  // This is a joint local search, not a global optimum claim.
  for(;passes<3;passes++) {
    const before=best.evaluation.horizonProfit;
    const refined=optimizeProductionCore(m,{...options,_fixedToolAssignments:best.plan.toolAssignments,_seedPlan:best.plan});
    accept({plan:refined.plan,evaluation:refined.proposed});
    accept(optimizeToolAssignment(m,best.plan,options));
    if(options.allowProducts)for(const c of m.companies) {
      if(c.disabled||(options.lockedCompanyIds||[]).includes(c.id)||(options.conservative&&c.locks.length))continue;
      for(const product of options.allowedProducts?.length?options.allowedProducts:m.products.map(p=>p.code)) {
        if(product===best.plan.products[c.id])continue;
        const trial={...best.plan,products:{...best.plan.products,[c.id]:product}};
        toolCandidates++;accept(optimizeToolAssignment(m,trial,options));
      }
    }
    if(best.evaluation.horizonProfit<=before+1e-7)break;
  }
  return resultForPlan(m,best.plan,initial.baseline,best.evaluation,options,{...initial.search,method:'Joint local search over teams/products, alternating exact one-to-one allocation of existing tools',toolSearchPasses:passes+1,toolProductCandidates:toolCandidates});
}

export function resultForPlan(m,plan,baseline,proposed,options,search) {
  const homeRegion=Object.values(m.regions).find(r=>id(r.country)===m.countryId&&id(r.initialCountry)===m.countryId);
  const dismissed=(plan.dismissedIds ?? []).map(id=>m.employeeById[id]);
  const spareSlots=sum(m.companies.map(c=>Math.max(0,c.capacity-c.employees.length)))+dismissed.length;
  const tools=toolChangeActions(m,plan);
  const actions=tools.filter(action=>action.type==='unequipTool'),companyChanges=[];
  for (const employee of dismissed) {
    actions.push({type:'dismissEmployee',employeeId:employee.id,companyId:employee.companyId,
      title:`Fire ${employee.name} from ${employee._company.name}`,
      detail:`Open ${employee._company.name}'s employee roster and dismiss ${employee.name}.`,
      cost:dismissalFee(employee,options)});
  }
  for(const c of m.companies) {
    const before=baseline.companyRows.find(x=>x.id===c.id),after=proposed.companyRows.find(x=>x.id===c.id);
    if(after.regionId!==c.regionId)actions.push({type:'moveCompany',companyId:c.id,title:`Move ${c.name} to ${after.regionName}`,detail:'Move the intact company. No new moving happiness penalty is included.',cost:after.companyMoveFee});
    if(after.product!==c.product)actions.push({type:'changeProduct',companyId:c.id,title:`Set ${c.name} to ${label(after.product)}`,detail:`Currently ${label(c.product)}. ${after.productChangeConcrete>0?`Requires ${after.productChangeConcrete} concrete × ${after.productChangeUnitPrice.toFixed(4)} G ≈ ${after.productChangeFee.toFixed(2)} G of materials, deducted once from the forecast.`:'No concrete required: a free production change is available.'} Recipe inputs and this employee team's tool/specialization effects are included.`,concreteRequired:after.productChangeConcrete,unitPrice:after.productChangeUnitPrice,cost:after.productChangeFee});
    const changedTools=after.employeeIds.some(id=>(plan.toolAssignments?.[id]??null)!==(m.baseToolAssignments[id]??null));
    if(after.regionId!==c.regionId||after.product!==c.product||after.employeeIds.join(',')!==before.employeeIds.join(',')||changedTools)companyChanges.push({companyId:c.id,before,after});
  }
  const sequence=sequenceEmployeeTransfers(m,plan,proposed,options);
  actions.push(...sequence.actions,...tools.filter(action=>action.type==='equipTool'));
  const {actions:movementActions,...sequenceStats}=sequence;
  const implementation={requiresSpareSlot:false,executableNow:true,blockedEmployeeMoves:0,spareSlots,dismissalCount:dismissed.length,swapCount:movementActions.filter(a=>a.type==='swapEmployees').length,...sequenceStats};
  const gain=proposed.profitPerDay-baseline.profitPerDay;
  const series=baseline.series.map((point,i)=>({day:point.day,baselineGold:point.gold,proposedGold:proposed.series[i]?.gold||0}));
  let breakEvenDays=null;
  for(let i=1;i<series.length;i++){const prev=series[i-1],point=series[i],a=prev.proposedGold-prev.baselineGold,b=point.proposedGold-point.baselineGold;if(b>0){breakEvenDays=a>=0?prev.day:prev.day+(point.day-prev.day)*(-a)/(b-a);break;}}
  return {model:m,plan,baseline,proposed,employeeMoveHappinessPenalty:options.employeeMoveHappinessPenalty,gainPerDay:gain,averageGainPerDay:proposed.averageProfitPerDay-baseline.averageProfitPerDay,netGainOverHorizon:proposed.horizonProfit-baseline.horizonProfit,fees:proposed.fees,productChangeConcrete:proposed.productChangeConcrete,productChangeValue:proposed.productChangeValue,breakEvenDays,series,actions,companyChanges,implementation,assumptions:[...ASSUMPTIONS,...(options.employeeMoveHappinessPenalty>0?[`Historical comparison override: this scenario applies raw −${options.employeeMoveHappinessPenalty} transfer happiness for seven days; repeated moves replace that loss rather than stacking it.`]:[])],warnings:[...new Set([...m.warnings,...proposed.warnings,...(options.allowProducts&&!(Number.isFinite(m.prices.concrete)&&m.prices.concrete>0)?['Concrete market price is missing or invalid. Paid production changes were excluded; add a positive concrete price and run again.']:[]),...(!homeRegion&&options.allowCompanyMoves?['No controlled home-core region is available in this snapshot.']:[])])],search,validation:m.validation};
}

/** Decompose balanced employee routes into the most cycles we can prove.
 * A k-person cycle needs k-1 swaps. Maximizing the number of disjoint cycles
 * therefore minimizes pair swaps for the chosen final assignment. Parallel
 * routes are interchangeable here, so only one representative is enumerated.
 */
function employeeRouteCycles(routes) {
  const firstIndex=mask=>31-Math.clz32(mask&-mask);
  const active=(mask,i)=>Boolean(mask&(1<<i));
  const fullMask=2**routes.length-1;
  const fallback=()=>{
    const remaining=new Set(routes.map((_,i)=>i)),cycles=[];
    while(remaining.size) {
      const first=remaining.values().next().value, start=routes[first].from;
      const queue=[{at:routes[first].to,path:[first]}],seen=new Set([routes[first].to]);
      let cycle;
      for(let q=0;q<queue.length&&!cycle;q++) {
        const {at,path}=queue[q];
        for(const i of remaining) {
          if(i===first||routes[i].from!==at)continue;
          if(routes[i].to===start){cycle=[...path,i];break;}
          if(!seen.has(routes[i].to)){seen.add(routes[i].to);queue.push({at:routes[i].to,path:[...path,i]});}
        }
      }
      if(!cycle)throw new Error('Could not resolve employee movement cycle.');
      cycles.push(cycle);for(const i of cycle)remaining.delete(i);
    }
    return {cycles,optimal:cycles.every(c=>c.length===2)};
  };
  if(!routes.length)return {cycles:[],optimal:true};
  if(routes.length>18)return fallback();
  let work=0;
  const memo=new Map([[0,[]]]), budgetExceeded={};
  function solve(mask) {
    if(memo.has(mask))return memo.get(mask);
    if(++work>50000)throw budgetExceeded;
    const first=firstIndex(mask),start=routes[first].from,candidates=[];
    function walk(at,path,seen) {
      if(++work>50000)throw budgetExceeded;
      const nextCompanies=new Set();
      for(let i=0;i<routes.length;i++) {
        if(i===first||!active(mask,i)||routes[i].from!==at||nextCompanies.has(routes[i].to))continue;
        nextCompanies.add(routes[i].to);
        if(routes[i].to===start)candidates.push([...path,i]);
        else if(!seen.has(routes[i].to))walk(routes[i].to,[...path,i],new Set([...seen,routes[i].to]));
      }
    }
    walk(routes[first].to,[first],new Set([start,routes[first].to]));
    candidates.sort((a,b)=>a.length-b.length);
    let best=null;
    for(const cycle of candidates) {
      let rest=mask;for(const i of cycle)rest&=~(1<<i);
      const proposal=[cycle,...solve(rest)];
      if(!best||proposal.length>best.length)best=proposal;
      // No cycle contains fewer than two misplaced employees.
      if(best.length===Math.floor(mask.toString(2).replaceAll('0','').length/2))break;
    }
    if(!best)throw new Error('Employee movement routes are not balanced.');
    memo.set(mask,best);return best;
  }
  try{return {cycles:solve(fullMask),optimal:true};}
  catch(error){if(error!==budgetExceeded)throw error;return fallback();}
}

/** Build executable chains without touching employees who stay in place.
 * Full-company cycles pass the temporarily displaced worker forward, limiting
 * each employee to at most two desk changes rather than reusing one shuttle.
 * Mixed headcount transfers are feasible but not claimed globally shortest.
 */
function sequenceEmployeeTransfers(m,plan,final,options) {
  if(!final.valid)throw new Error('Cannot sequence an invalid employee assignment.');
  const dismissed=new Set(plan.dismissedIds ?? []);
  const retained=dismissed.size?m.employees.filter(e=>!dismissed.has(e.id)):m.employees;
  const remaining=retained.filter(e=>(plan.assignments?.[e.id]||e.companyId)!==e.companyId).map(e=>({e,from:e.companyId,to:plan.assignments[e.id]}));
  const counts=Object.fromEntries(m.companies.map(c=>[c.id,0]));
  for (const e of retained) counts[e.companyId]++;
  const actions=[], transferEffect=options.employeeMoveHappinessPenalty>0?`The historical scenario applies raw −${options.employeeMoveHappinessPenalty} happiness for seven days to each moved employee (Loyal and responsibility rules are included).`:'Transfers between your companies are free, with no transfer happiness penalty. Trait-specific effects remain included.';
  const destination=(move,from,to)=>({employeeId:move.e.id,fromCompanyId:from,companyId:to});
  const balanced=()=>{
    const balance={};for(const r of remaining){balance[r.from]=(balance[r.from]||0)+1;balance[r.to]=(balance[r.to]||0)-1;}
    return Object.values(balance).every(v=>v===0);
  };
  const originallyBalanced=balanced();let chainNumber=0;
  const describeChain=routes=>({chainId:`employee-chain-${++chainNumber}`,chainLength:Math.max(1,routes.length-1),chainMemberCount:routes.length,chainMoves:routes.map(r=>({employeeId:r.e.id,name:r.e.name,fromCompanyId:r.from,fromCompanyName:m.companyById[r.from].name,companyId:r.to,companyName:m.companyById[r.to].name}))});
  while(!balanced()) {
    const open=remaining.findIndex(r=>counts[r.to]<m.companyById[r.to].capacity);
    if(open<0)throw new Error('Could not sequence employee transfers into available slots.');
    const move=remaining[open],after=final.employeeRows.find(e=>e.id===move.e.id),chain=describeChain([move]);
    actions.push({type:'moveEmployee',...destination(move,move.from,move.to),...chain,chainStep:1,temporary:false,title:`Move ${move.e.name} to ${m.companyById[move.to].name}`,detail:`From ${m.companyById[move.from].name}; this is their final destination. Projected happiness ${after.happiness.toFixed(1)}. ${transferEffect}`,cost:0});
    counts[move.from]--;counts[move.to]++;remaining.splice(open,1);
  }
  const decomposition=employeeRouteCycles(remaining);
  for(const indices of decomposition.cycles) {
    const routes=indices.map(i=>remaining[i]),chain=describeChain(routes);
    let carried=routes[0];const temporaryCompany=carried.from;
    for(let i=1;i<routes.length;i++) {
      const next=routes[i],destinationCompany=next.from,intermediate=i<routes.length-1;
      const moves=[destination(carried,temporaryCompany,destinationCompany),destination(next,destinationCompany,temporaryCompany)];
      actions.push({type:'swapEmployees',employeeIds:[carried.e.id,next.e.id],moves,...chain,chainStep:i,companyId:destinationCompany,fromCompanyId:temporaryCompany,intermediate,title:`Swap ${carried.e.name} with ${next.e.name}`,detail:`${carried.e.name}: ${m.companyById[temporaryCompany].name} → ${m.companyById[destinationCompany].name} (final). ${next.e.name}: ${m.companyById[destinationCompany].name} → ${m.companyById[temporaryCompany].name}${intermediate?` (temporary; next, swap ${next.e.name} with ${routes[i+1].e.name})`:' (final)'}. ${transferEffect}${intermediate?' Complete this chain before the next production tick to reach the final teams.':' This chain is complete.'}`,cost:0});
      carried=next;
    }
  }
  const touches={};for(const action of actions)for(const move of action.moves||[action])touches[move.employeeId]=(touches[move.employeeId]||0)+1;
  return {actions,moveSequenceOptimal:originallyBalanced&&decomposition.optimal,employeeActionCount:actions.length,repeatedEmployeeCount:Object.values(touches).filter(v=>v>1).length,maxMovesPerEmployee:Math.max(0,...Object.values(touches))};
}

export function employeeTransferActions(rawOrModel,plan,proposed,suppliedOptions={}) {
  const m=normalizeSnapshot(rawOrModel),options=optionsFor(suppliedOptions);
  return sequenceEmployeeTransfers(m,plan,proposed||evaluatePlan(m,plan,options),options).actions;
}

export function planToText(result) {
  const {model,baseline,proposed,actions}=result;
  const lines=[`${model.player.username||model.player.name||'Player'} — WarEra production plan`,
    `Snapshot ${model.observedAt||'time unavailable'}`,toolInventoryLabel(model.toolInventory)];
  if (!proposed.valid) return [...lines,...proposed.errors].join('\n');
  const days=result.options?.horizonDays ?? proposed.series.at(-1)?.day;
  lines.push(`Average operating profit ${baseline.averageProfitPerDay.toFixed(2)} → ${proposed.averageProfitPerDay.toFixed(2)} G/day`,
    `One-time setup ${result.fees.toFixed(2)} G`,
    `Estimated gain over ${days} days after setup ${result.netGainOverHorizon.toFixed(2)} G`);
  if (result.decision?.dismissedIds.length) {
    lines.push(`Estimated gain over keeping all employees ${result.decision.gainOverKeepAll.toFixed(2)} G, or ${result.decision.adjustedGain.toFixed(2)} G after valuing unused training.`);
  }
  if (result.decision?.soloEmployeeId) {
    const employee=model.employeeById[result.decision.soloEmployeeId];
    lines.push(`Final staffing leaves ${employee.name} alone at ${model.companyById[result.decision.soloCompanyId].name} to double its engine output.`);
    if (proposed.employeeRows.find(e=>e.id===employee.id)?.retirementWithinHorizon) {
      const timing=Number.isFinite(employee.retireInDays) && employee.retireInDays<=days
        ? `in ${employee.retireInDays} ${employee.retireInDays===1?'day':'days'}` : 'during this forecast';
      lines.push(`${employee.name} may request retirement ${timing}. This estimate assumes they stay through day ${days}.`);
    }
  }
  if (result.employeeMoveHappinessPenalty>0) lines.push(`Historical transfer assumption of raw −${result.employeeMoveHappinessPenalty} happiness for seven days.`);
  if (!actions.length) return [...lines,'','Keep your current setup.'].join('\n');
  lines.push('');
  for (const [i,action] of actions.entries()) {
    let instruction=action.title;
    if (action.type==='swapEmployees') {
      const [first,second]=action.moves;
      instruction+=` (${model.companyById[first.fromCompanyId].name} ↔ ${model.companyById[second.fromCompanyId].name})`;
    } else if (action.type==='moveEmployee') {
      instruction+=` from ${model.companyById[action.fromCompanyId].name}`;
    } else if (action.type==='equipTool' || action.type==='unequipTool') {
      instruction+=` at ${model.companyById[action.companyId].name}`;
      if(action.type==='equipTool') {
        const tool=model.toolById[action.toolId];
        instruction+=tool.durabilityAssumed?' (condition unreported)':` (${tool.state}/${tool.maxState||100} condition)`;
      }
    } else if (action.type==='changeProduct' && action.concreteRequired) {
      instruction+=` using ${action.concreteRequired} concrete`;
    }
    if (action.cost>0) instruction+=` (${action.cost.toFixed(2)} G)`;
    lines.push(`${i+1}. ${instruction}.`);
  }
  return lines.join('\n');
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeSnapshot,evaluatePlan,getDefaultPlan,optimizeProduction} from '../src/engine.mjs';

const snapshot = (employees,extra={}) => ({
  observedAt:'2026-10-28T12:00:00Z',player:{_id:'owner',country:'US',skills:{management:{total:1},production:{total:30}}},
  regions:{region:{_id:'region',name:'Home',country:'US',initialCountry:'US'}},countries:[{_id:'US',taxes:{income:0}}],
  config:{items:{iron:{code:'iron',type:'raw',productionPoints:1}},company:{changeItemCost:5,moveCost:5},upgradesConfig:{automatedEngine:{levels:{1:{stats:{dailyProd:0}}}}}},prices:{iron:1},
  companies:[{_id:'one',name:'One',region:'region',itemCode:'iron',roster:{employees,hourly:{cap:3,managerCost:0}}}],...extra,
});
const employee = (overrides={}) => ({_id:'a',name:'A',company:'one',nationality:'US',gender:'female',base:{production:4,responsibility:5},traits:[],wage:0,estimate:{production:1.07,wage:0},breakdown:{production:{base:4,total:4,contributions:[]},responsibility:{base:5,total:5,contributions:[]}},happinessBreakdown:{base:50,value:50,contributions:[],quitChance:0},productionBonus:{total:7,contributions:[{source:'management',percent:2},{source:'coreRegion',percent:5}]},...overrides});

test('timed Sprinter bonus expires inside daily profit, while current quote remains authoritative',()=>{
  const e=employee({createdAt:'2026-10-28T00:00:00Z',traits:[{code:'sprinter'}],estimate:{production:1.57,wage:0},productionBonus:{total:57,contributions:[{source:'management',percent:2},{source:'coreRegion',percent:5},{source:'sprinter',percent:50}]}});
  const model=normalizeSnapshot(snapshot([e]));
  const result=evaluatePlan(model,getDefaultPlan(model),{horizonDays:1});
  assert.equal(result.profitPerDay,1.57*24);
  assert.ok(Math.abs(result.horizonProfit-(1.57*12+1.07*12))<1e-8);
  assert.equal(result.series.at(-1).gold,result.horizonProfit);
});

test('unknown contextual traits freeze their company in conservative mode',()=>{
  const model=normalizeSnapshot(snapshot([employee({traits:[{code:'unknownFutureTrait'}]})]));
  assert.equal(model.validation.lockedCompanies,1);
  const result=optimizeProduction(model);
  assert.equal(result.actions.length,0);
  assert.ok(result.warnings.some(x=>x.includes('Unknown Future Trait')));
  const [check]=model.companies[0].modelChecks;
  assert.equal(check.kind,'unknownTrait');
  assert.equal(check.employeeName,'A');
  assert.equal(check.trait,'unknownFutureTrait');
  assert.ok(check.action);
});

test('model checks show the quoted and calculated rates for the specific employee',()=>{
  const e=employee({estimate:{production:1.55,wage:0},happinessBreakdown:{base:50,value:62,contributions:[],quitChance:0}});
  const model=normalizeSnapshot(snapshot([e]));
  const [check]=model.companies[0].modelChecks;
  assert.equal(check.kind,'baselineMismatch');
  assert.equal(check.employeeId,'a');
  assert.equal(check.apiPP,1.55);
  assert.equal(check.modeledPP,1.07);
  assert.ok(check.differences.some(d=>d.includes('Happiness') && d.includes('62.00')));
});

test('old-friend bonuses require that exact relationship ID, not an unrelated matching trait',()=>{
  const a=employee({traits:[{code:'oldFriends',arg:'missing-partner'}]}),b=employee({_id:'b',name:'B',traits:[{code:'oldFriends',arg:'different-partner'}]});
  const model=normalizeSnapshot(snapshot([a,b]));
  assert.equal(model.validation.withinRounding,2);
  assert.equal(model.validation.lockedCompanies,0);
});

test('zero-company portfolio has a usable empty curve and no invented profit',()=>{
  const result=optimizeProduction(snapshot([],{companies:[]}));
  assert.equal(result.baseline.profitPerDay,0);
  assert.equal(result.netGainOverHorizon,0);
  assert.equal(result.actions.length,0);
  assert.equal(result.series.at(-1).day,7);
});

test('Talks to Machines doubles only the engine when its holder works alone, including after a transfer',()=>{
  const machinist=employee({traits:[{code:'talksToMachines'}]});
  const coworker=employee({_id:'b',name:'B'});
  const raw=snapshot([machinist,coworker]);
  raw.config.upgradesConfig.automatedEngine.levels[1].stats.dailyProd=24;
  const original=raw.companies[0];
  original.roster.hourly.engineMultiplier=1;
  raw.companies.push({...original,_id:'two',name:'Two',roster:{employees:[],hourly:{cap:3,engineMultiplier:1}}});
  const model=normalizeSnapshot(raw);
  assert.equal(model.validation.lockedCompanies,0);
  const options={horizonDays:7,allowProducts:false};
  const baseline=evaluatePlan(model,undefined,options);
  assert.equal(baseline.enginePPPerDay,48);
  const plan=getDefaultPlan(model);
  plan.assignments.b='two';
  const split=evaluatePlan(model,plan,options);
  assert.ok(split.valid);
  assert.deepEqual(split.companyRows.map(c=>c.enginePPPerDay),[48,24]);
  assert.equal(split.productionPerHour,baseline.productionPerHour);
  assert.ok(Math.abs(split.horizonProfit-baseline.horizonProfit-24*7)<1e-8);
  const optimized=optimizeProduction(model,options);
  assert.notEqual(optimized.plan.assignments.a,optimized.plan.assignments.b);
  assert.ok(Math.abs(optimized.netGainOverHorizon-24*7)<1e-8);
});

test('the existing sole holder uses the API engine multiplier once, and a paused engine produces nothing',()=>{
  const raw=snapshot([employee({traits:[{code:'talksToMachines'}]})]);
  raw.config.upgradesConfig.automatedEngine.levels[1].stats.dailyProd=24;
  raw.companies[0].roster.hourly.engineMultiplier=2;
  assert.equal(evaluatePlan(raw).enginePPPerDay,48);
  delete raw.companies[0].roster.hourly.engineMultiplier;
  assert.equal(evaluatePlan(raw).enginePPPerDay,48);
  raw.companies[0].disabledAt=raw.observedAt;
  assert.equal(evaluatePlan(raw).enginePPPerDay,0);
});

test('engine-level corrections apply equally to both scenarios and include the solo multiplier at a locked company',()=>{
  const raw=snapshot([employee({traits:[{code:'talksToMachines'}]})]);
  const levels=raw.config.upgradesConfig.automatedEngine.levels;
  levels[5]={stats:{dailyProd:120}};
  levels[6]={stats:{dailyProd:144}};
  raw.companies[0].activeUpgradeLevels={automatedEngine:5};
  raw.companies[0].roster.hourly.engineMultiplier=2;
  const before=JSON.stringify(raw);
  const options={horizonDays:7,lockedCompanyIds:['one']};
  const original=evaluatePlan(raw,undefined,options);
  const corrected=optimizeProduction(raw,{...options,engineLevelOverrides:{one:6}});
  assert.ok(corrected.proposed.valid);
  assert.equal(original.enginePPPerDay,240);
  assert.equal(corrected.baseline.enginePPPerDay,288);
  assert.equal(corrected.proposed.enginePPPerDay,288);
  assert.ok(Math.abs(corrected.baseline.horizonProfit-original.horizonProfit-48*7)<1e-8);
  assert.equal(corrected.netGainOverHorizon,0);
  assert.equal(JSON.stringify(raw),before);
  for (const invalid of [{one:7},{one:'6'},{unknown:6},[6]]) {
    assert.equal(evaluatePlan(raw,undefined,{engineLevelOverrides:invalid}).valid,false);
  }
});

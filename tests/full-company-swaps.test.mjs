import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_OPTIONS,getDefaultPlan,normalizeSnapshot,optimizeProduction,evaluatePlan,employeeTransferActions,planToText} from '../src/engine.mjs';

// Two full factories have employees in the wrong production category.
function fullFactories({flightRisk=false}={}) {
  const employee=(id,company,trait)=>({_id:id,name:id,company,nationality:'US',gender:'female',base:{production:4,responsibility:5},traits:[{code:trait},...(flightRisk&&id==='Craftsman'?[{code:'flightRisk'}]:[])],wage:0,estimate:{production:.8,wage:0},breakdown:{production:{base:4,total:3,contributions:[{code:trait,delta:-1}]},responsibility:{base:5,total:5,contributions:[]}},happinessBreakdown:{base:50,value:50,contributions:[],quitChance:0},productionBonus:{total:7,contributions:[{source:'management',percent:2},{source:'coreRegion',percent:5}]}});
  return {
    observedAt:'2026-11-02T00:00:00Z',player:{_id:'owner',username:'Tester',country:'US',skills:{management:{total:1}}},
    regions:{home:{_id:'home',name:'Home',country:'US',initialCountry:'US'}},countries:[{_id:'US',taxes:{income:0}}],
    config:{items:{iron:{code:'iron',type:'raw',productionPoints:1},steel:{code:'steel',type:'product',productionPoints:1}},company:{changeItemCost:5}},prices:{iron:1,steel:1,concrete:1},
    companies:[{_id:'raw',name:'Raw factory',region:'home',itemCode:'iron',roster:{hourly:{cap:1},employees:[employee('Craftsman','raw','craftsman')]}},{_id:'finished',name:'Finished factory',region:'home',itemCode:'steel',roster:{hourly:{cap:1},employees:[employee('Laborer','finished','laborer')]}}],
  };
}
const options={allowProducts:false,allowCompanyMoves:false,starts:2,maxPasses:4};
function close(a,b) { assert.ok(Math.abs(a-b)<1e-8,`${a} vs ${b}`); }
function applyActions(model,actions,target) {
  const counts=Object.fromEntries(model.companies.map(c=>[c.id,c.employees.length]));
  const placements=Object.fromEntries(model.employees.map(e=>[e.id,e.companyId]));
  for(const action of actions) {
    const moves=action.type==='swapEmployees'?action.moves:action.type==='moveEmployee'?[action]:[];
    if(action.type==='swapEmployees') {
      assert.equal(moves.length,2);
      assert.equal(moves[0].fromCompanyId,moves[1].companyId);
      assert.equal(moves[1].fromCompanyId,moves[0].companyId);
      assert.deepEqual(action.employeeIds,moves.map(m=>m.employeeId));
    }
    for(const move of moves)assert.equal(placements[move.employeeId],move.fromCompanyId);
    for(const move of moves)counts[move.fromCompanyId]--;
    for(const move of moves){counts[move.companyId]++;placements[move.employeeId]=move.companyId;}
    for(const c of model.companies)assert.ok(counts[c.id]>=0&&counts[c.id]<=c.capacity);
  }
  assert.deepEqual(placements,target.assignments);
}
function addStationary(raw,id='Stationary',company='third') {
  const e=structuredClone(raw.companies[0].roster.employees[0]);e._id=e.name=id;e.company=company;
  raw.companies.push({_id:company,name:company,region:'home',itemCode:'iron',roster:{hourly:{cap:1},employees:[e]}});
}

test('full companies search direct swaps by default, with legacy override false harmless',()=>{
  const model=normalizeSnapshot(fullFactories());
  assert.equal(model.validation.lockedCompanies,0);
  for(const extra of [{},{allowFullCompanySwaps:false}]) {
    const result=optimizeProduction(model,{...options,...extra});
    assert.equal(result.plan.assignments.Craftsman,'finished');
    assert.equal(result.plan.assignments.Laborer,'raw');
    assert.ok(result.netGainOverHorizon>0);
    assert.equal(result.implementation.requiresSpareSlot,false);
    assert.equal(result.implementation.executableNow,true);
    assert.equal(result.implementation.swapCount,1);
    assert.equal(result.actions.length,1);
    assert.equal(result.actions[0].type,'swapEmployees');
    applyActions(model,result.actions,result.plan);
    assert.ok(result.proposed.employeeRows.every(e=>e.transferred&&e.happiness===50));
    assert.ok(!result.warnings.some(w=>/spare slot|hypothetical|reassignment is skipped/i.test(w)));
    const exported=planToText(result);
    assert.doesNotMatch(exported,/HYPOTHETICAL|temporary spare/);
    assert.match(exported,/Swap Craftsman with Laborer/);
    assert.doesNotMatch(exported,/raw −5 happiness for seven days/);
  }
});

test('direct swaps still respect locked companies and the Reassign employees switch',()=>{
  const model=normalizeSnapshot(fullFactories());
  for(const extra of [{lockedCompanyIds:['raw']},{allowEmployeeMoves:false}]) {
    const result=optimizeProduction(model,{...options,...extra});
    assert.deepEqual(result.plan,getDefaultPlan(model));
    assert.equal(result.actions.length,0);
  }
});

test('legacy-penalty direct swaps cannot bypass retention protection or final company capacities',()=>{
  const model=normalizeSnapshot(fullFactories({flightRisk:true}));
  const protectedResult=optimizeProduction(model,{...options,employeeMoveHappinessPenalty:5});
  assert.deepEqual(protectedResult.plan,getDefaultPlan(model));
  const unprotected=optimizeProduction(model,{...options,employeeMoveHappinessPenalty:5,avoidNewQuitRisk:false});
  assert.equal(unprotected.plan.assignments.Craftsman,'finished');
  assert.equal(unprotected.proposed.employeeRows.find(e=>e.id==='Craftsman').riskDuringHorizon,true);
  applyActions(model,unprotected.actions,unprotected.plan);
  const invalid=getDefaultPlan(model);invalid.assignments.Craftsman='finished';
  assert.equal(evaluatePlan(model,invalid).valid,false);
  assert.throws(()=>employeeTransferActions(model,invalid),/invalid employee assignment/);
});

test('ordered direct swaps complete a three-company cycle without moving an unchanged employee',()=>{
  const raw=fullFactories();addStationary(raw,'Third','third');addStationary(raw,'Unchanged','fourth');
  const model=normalizeSnapshot(raw), plan=getDefaultPlan(model);
  Object.assign(plan.assignments,{Craftsman:'finished',Laborer:'third',Third:'raw'});
  const actions=employeeTransferActions(model,plan);
  assert.equal(actions.length,2);
  assert.ok(actions.every(a=>a.type==='swapEmployees'));
  assert.ok(actions.every(a=>!a.employeeIds.includes('Unchanged')));
  assert.ok(actions.some(a=>a.intermediate));
  applyActions(model,actions,plan);
  assert.ok(evaluatePlan(model,plan).employeeRows.every(e=>e.happiness===50),'repeated swap-chain touches add no generic happiness loss');
});

test('a free destination uses a direct transfer; product-only changes need no employee action',()=>{
  const raw=fullFactories();raw.companies.push({_id:'buffer',name:'Buffer',region:'home',itemCode:'iron',roster:{hourly:{cap:1},employees:[]}});
  const model=normalizeSnapshot(raw), plan=getDefaultPlan(model);plan.assignments.Laborer='buffer';
  const actions=employeeTransferActions(model,plan);
  assert.equal(actions.length,1);assert.equal(actions[0].type,'moveEmployee');
  applyActions(model,actions,plan);
  assert.equal(evaluatePlan(model,plan).employeeRows.find(e=>e.id==='Laborer').happiness,50);
  const productOnly=fullFactories();productOnly.companies=productOnly.companies.slice(0,1);
  const result=optimizeProduction(productOnly,{...options,allowProducts:true});
  assert.equal(result.plan.products.raw,'steel');
  assert.ok(result.actions.every(a=>a.type==='changeProduct'));
  assert.equal(result.implementation.executableNow,true);
});

test('explicit legacy penalties retain historical responsibility and Loyal mitigation',()=>{
  assert.equal(DEFAULT_OPTIONS.employeeMoveHappinessPenalty,0);
  const raw=fullFactories();addStationary(raw);
  raw.companies[0].roster.employees[0].traits.push({code:'loyal'});
  const model=normalizeSnapshot(raw), plan=getDefaultPlan(model);
  Object.assign(plan.assignments,{Craftsman:'finished',Laborer:'raw'});
  const result=evaluatePlan(model,plan,{employeeMoveHappinessPenalty:5}), noPenalty=evaluatePlan(model,plan);
  const rows=Object.fromEntries(result.employeeRows.map(e=>[e.id,e]));
  assert.equal(rows.Craftsman.happiness,48.75); // R5 halves losses, Loyal halves again.
  assert.equal(rows.Laborer.happiness,47.5);
  assert.equal(rows.Stationary.happiness,50);
  assert.equal(rows.Stationary.transferred,false);
  close(rows.Stationary.ppHour,noPenalty.employeeRows.find(e=>e.id==='Stationary').ppHour);
  assert.ok(result.profitPerDay<noPenalty.profitPerDay);
});

test('an explicitly requested legacy penalty expires at seven days and integrates correctly',()=>{
  const model=normalizeSnapshot(fullFactories()), plan=getDefaultPlan(model);
  Object.assign(plan.assignments,{Craftsman:'finished',Laborer:'raw'});
  const seven=evaluatePlan(model,plan,{horizonDays:7,employeeMoveHappinessPenalty:5});
  const fourteen=evaluatePlan(model,plan,{horizonDays:14,employeeMoveHappinessPenalty:5});
  const noPenalty=evaluatePlan(model,plan,{horizonDays:14,employeeMoveHappinessPenalty:0});
  const before=evaluatePlan(model,plan,{elapsedHours:167.999,employeeMoveHappinessPenalty:5});
  const at=evaluatePlan(model,plan,{elapsedHours:168,employeeMoveHappinessPenalty:5});
  assert.ok(before.employeeRows.every(e=>e.happiness===47.5));
  assert.ok(at.employeeRows.every(e=>e.happiness===50));
  close(seven.horizonProfit,seven.profitPerDay*7);
  close(fourteen.horizonProfit,seven.profitPerDay*7+noPenalty.profitPerDay*7);
  close(fourteen.series.find(p=>p.day===7).gold,seven.horizonProfit);
  close(fourteen.series.at(-1).gold,fourteen.horizonProfit);
  close(seven.settledProfitPerDay,noPenalty.profitPerDay);
  close(fourteen.settledProfitPerDay,noPenalty.profitPerDay);
});

test('an explicit legacy move replaces an old recentlyMoved loss instead of stacking both penalties',()=>{
  const raw=fullFactories(),e=raw.companies[0].roster.employees[0];
  e.happinessBreakdown={base:50,value:45,contributions:[{reason:'recentlyMoved',delta:-10,until:'2026-11-05T00:00:00Z'}],quitChance:0};
  e.productionBonus={total:2,contributions:[{source:'management',percent:2},{source:'coreRegion',percent:5},{source:'happiness',percent:-5}]};
  e.estimate.production=.765;
  const model=normalizeSnapshot(raw),plan=getDefaultPlan(model);
  Object.assign(plan.assignments,{Craftsman:'finished',Laborer:'raw'});
  const unchanged=evaluatePlan(model,getDefaultPlan(model),{horizonDays:7});
  assert.equal(unchanged.employeeRows.find(e=>e.id==='Craftsman').happiness,45);
  assert.equal(unchanged.employeeRows.find(e=>e.id==='Craftsman').transferred,false);
  close(unchanged.horizonProfit,.765*72+.8025*96+.8025*168); // Existing loss expires Nov5.
  const result=evaluatePlan(model,plan,{employeeMoveHappinessPenalty:5});
  assert.equal(result.valid,true);
  assert.equal(result.employeeRows.find(e=>e.id==='Craftsman').happiness,47.5);
});

test('free transfers have no generic day-seven happiness or profit recovery step',()=>{
  const model=normalizeSnapshot(fullFactories()),plan=getDefaultPlan(model);
  Object.assign(plan.assignments,{Craftsman:'finished',Laborer:'raw'});
  const seven=evaluatePlan(model,plan,{horizonDays:7}),fourteen=evaluatePlan(model,plan,{horizonDays:14});
  for(const elapsedHours of [0,72,167.999,168,168.001,336]) {
    const result=evaluatePlan(model,plan,{elapsedHours});
    assert.ok(result.employeeRows.every(e=>e.happiness===50));
    close(result.profitPerDay,seven.profitPerDay);
  }
  close(seven.horizonProfit,seven.profitPerDay*7);
  close(fourteen.horizonProfit,seven.horizonProfit*2);
  close(fourteen.settledProfitPerDay,seven.profitPerDay);
});

test('a free move preserves an API-quoted earlier move penalty until its existing expiry',()=>{
  const raw=fullFactories(),e=raw.companies[0].roster.employees[0];
  e.happinessBreakdown={base:50,value:45,contributions:[{reason:'recentlyMoved',delta:-10,until:'2026-11-05T00:00:00Z'}],quitChance:0};
  e.productionBonus={contributions:[{source:'management',percent:2},{source:'coreRegion',percent:5},{source:'happiness',percent:-5}]};e.estimate.production=.765;
  const model=normalizeSnapshot(raw),plan=getDefaultPlan(model);Object.assign(plan.assignments,{Craftsman:'finished',Laborer:'raw'});
  assert.equal(evaluatePlan(model,plan).employeeRows.find(e=>e.id==='Craftsman').happiness,45);
  assert.equal(evaluatePlan(model,plan,{elapsedHours:71.999}).employeeRows.find(e=>e.id==='Craftsman').happiness,45);
  assert.equal(evaluatePlan(model,plan,{elapsedHours:72}).employeeRows.find(e=>e.id==='Craftsman').happiness,50);
});

test('a Flight Risk at exactly fifty happiness can now swap freely without invented quitting risk',()=>{
  const model=normalizeSnapshot(fullFactories({flightRisk:true})),result=optimizeProduction(model,options);
  assert.equal(result.plan.assignments.Craftsman,'finished');
  const row=result.proposed.employeeRows.find(e=>e.id==='Craftsman');
  assert.equal(row.happiness,50);assert.equal(row.riskDuringHorizon,false);
});

test('free swaps still respect quitting risk from new coworker trait interactions',()=>{
  const raw=fullFactories({flightRisk:true});
  raw.companies[0].roster.employees[0].traits.push({code:'xenophobe'});
  const foreign=raw.companies[1].roster.employees[0];foreign.nationality='BR';
  const second=structuredClone(foreign);second._id=second.name='Second foreign laborer';
  raw.companies[1].roster.employees.push(second);raw.companies[1].roster.hourly.cap=2;
  const model=normalizeSnapshot(raw),protectedResult=optimizeProduction(model,options);
  assert.equal(model.validation.lockedCompanies,0);
  assert.deepEqual(protectedResult.plan,getDefaultPlan(model));
  const unprotected=optimizeProduction(model,{...options,avoidNewQuitRisk:false});
  assert.equal(unprotected.plan.assignments.Craftsman,'finished');
  const row=unprotected.proposed.employeeRows.find(e=>e.id==='Craftsman');
  assert.equal(row.happiness,47.5,'the loss comes from Xenophobe, with historical R5 mitigation, not the free transfer');
  assert.equal(row.riskDuringHorizon,true);
});

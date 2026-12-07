import test from 'node:test';
import assert from 'node:assert/strict';
import {optimizeProduction,planToText} from '../src/engine.mjs';
import {compareSoloScenarios} from '../src/solo-scenario.mjs';
import {optimizeWorkforce} from '../src/workforce-plan.mjs';

function employee(id, production, traits=[]) {
  return {_id:id,name:id,nationality:'US',gender:'female',createdAt:'2026-10-01T00:00:00Z',
    traits:traits.map(code=>({code})),base:{production,responsibility:2},wage:0.1,potential:3,potentialMax:3,
    estimate:{production:production*1.05/4,wage:0.1},
    breakdown:{production:{total:production,contributions:[]},responsibility:{total:2,contributions:[]}},
    happinessBreakdown:{base:50,value:50,contributions:[]},productionBonus:{total:5,contributions:[{source:'coreRegion',percent:5},{source:'management',percent:0}]}};
}
function example() {
  const crews=[[employee('Glenn',6,['talksToMachines']),employee('Pearl',7),employee('Ellen',8)],
    [employee('Leigh',2),employee('Sandro',4),employee('Maureen',3)]];
  crews[1][1].createdAt='2026-12-03T11:00:00Z';
  return {observedAt:'2026-12-03T12:00:00Z',player:{_id:'owner',country:'US',skills:{management:{total:0}}},
    regions:{home:{_id:'home',country:'US',initialCountry:'US'}},countries:[{_id:'US',taxes:{income:0}}],
    config:{items:{iron:{code:'iron',type:'raw',productionPoints:1}},upgradesConfig:{automatedEngine:{levels:{5:{stats:{dailyProd:120}},6:{stats:{dailyProd:144}}}}}},
    prices:{iron:1},companies:crews.map((crew,i)=>({_id:'c'+i,name:'C'+i,region:'home',itemCode:'iron',
      activeUpgradeLevels:{automatedEngine:i===0?6:5},roster:{employees:crew,hourly:{cap:3,managerCost:0,engineMultiplier:1}}}))};
}
const opts={allowProducts:false,allowEmployeeMoves:true,allowCompanyMoves:false,allowToolMoves:true,horizonDays:7,soloEngineLevel:6};
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,a+' vs '+b);
test('pair screening can remove workers from another factory, refill the vacated desks and retain base costs',()=>{
  const raw=example(), copy=structuredClone(raw);
  const ko=optimizeProduction(raw,opts);
  const result=compareSoloScenarios(raw,ko,{...opts,dismissalFeePerEmployee:1,dismissalCostsByEmployee:{Maureen:2}});
  assert.equal(result.scenarios.length,10);
  const best=result.scenarios[0];
  assert.deepEqual([...best.dismissedIds].sort(),['Leigh','Maureen']);
  assert.deepEqual(Object.keys(best.assignments).sort(),['Ellen','Glenn','Pearl','Sandro']);
  assert.equal(best.assignments.Glenn,'c0');
  assert.equal(best.assignments.Ellen,'c1');
  assert.equal(best.assignments.Pearl,'c1');
  assert.equal(best.eligibleNow,true);
  assert.equal(best.enginePPPerDay,2*144+120);
  close(best.dismissalFees,3);
  const lost=(2+3)*1.05/4*24, saved=2*.1*24;
  close(best.gainOverKeepAll,7*(144-lost+saved)-3);
  close(best.gainOverKeepAll,best.horizonProfit-ko.proposed.horizonProfit);
  const blocked=result.scenarios.find(s=>s.dismissedIds.includes('Sandro'));
  assert.equal(blocked.eligibleNow,false);
  assert.equal(blocked.earliestDismissalAt,'2026-12-03T23:00:00.000Z');
  assert.deepEqual(raw,copy);
});
test('solo comparison respects locks, protected employees, term limits and vacancies',()=>{
  const raw=example();
  const options={...opts,lockedCompanyIds:['c1'],protectedEmployeeIds:['Ellen']};
  assert.equal(compareSoloScenarios(raw,optimizeProduction(raw,options),options).scenarios.length,0);
  raw.companies[1].roster.employees=[];
  const keep=optimizeProduction(raw,opts);
  const result=compareSoloScenarios(raw,keep,{...opts,maxDismissals:0});
  assert.equal(result.scenarios.length,1);
  assert.deepEqual(result.scenarios[0].dismissedIds,[]);
  close(result.scenarios[0].horizonProfit,keep.proposed.horizonProfit);
  const unmoved={...opts,allowEmployeeMoves:false};
  const fixed=compareSoloScenarios(raw,optimizeProduction(raw,unmoved),unmoved);
  assert.deepEqual([...fixed.scenarios[0].dismissedIds].sort(),['Ellen','Pearl']);
});
test('a dismissed worker’s tool can be used once by a retained worker',()=>{
  const raw=example(), holder=raw.companies[1].roster.employees[0];
  holder.toolItem={_id:'onlyTool',state:100,skills:{production:30}};
  holder.estimate.production=holder.base.production*1.35/4;
  holder.productionBonus.contributions.push({source:'tool',percent:30});
  const keep=optimizeProduction(raw,opts);
  const result=compareSoloScenarios(raw,keep,opts);
  const pair=result.scenarios.find(s=>s.dismissedIds.includes('Leigh'));
  assert.equal(Object.values(pair.toolAssignments).filter(x=>x==='onlyTool').length,1);
  assert.ok(!Object.hasOwn(pair.toolAssignments,'Leigh'));
});

function replayChecklist(result) {
  const {model,plan,proposed}=result;
  const teams=new Map(model.employees.map(e=>[e.id,e.companyId]));
  const tools=new Map(Object.entries(model.baseToolAssignments));
  const items=new Map(model.companies.map(c=>[c.id,c.product]));
  const regions=new Map(model.companies.map(c=>[c.id,c.regionId]));
  for(const a of result.actions){
    if(a.type==='unequipTool'){
      assert.ok(teams.has(a.employeeId));
      assert.equal(tools.get(a.employeeId),a.toolId);
      tools.set(a.employeeId,null);
    }else if(a.type==='dismissEmployee'){
      assert.equal(teams.get(a.employeeId),a.companyId);
      assert.ok(!tools.get(a.employeeId),'recover held equipment before firing');
      teams.delete(a.employeeId);
      tools.delete(a.employeeId);
    }else if(a.type==='equipTool'){
      assert.ok(teams.has(a.employeeId));
      assert.ok(!tools.get(a.employeeId));
      assert.ok(![...tools.values()].includes(a.toolId));
      tools.set(a.employeeId,a.toolId);
    }else if(a.type==='moveEmployee'||a.type==='swapEmployees'){
      const moves=a.type==='swapEmployees'?a.moves:[a];
      for(const move of moves)assert.equal(teams.get(move.employeeId),move.fromCompanyId);
      for(const move of moves)teams.set(move.employeeId,move.companyId);
    }else if(a.type==='changeProduct'){
      items.set(a.companyId,plan.products[a.companyId]);
    }else if(a.type==='moveCompany'){
      regions.set(a.companyId,plan.regions[a.companyId]);
    }else{
      assert.fail('Unexpected checklist action '+a.type);
    }
    for(const c of model.companies){
      assert.ok([...teams.values()].filter(id=>id===c.id).length<=c.capacity,'capacity during '+a.title);
    }
  }
  assert.deepEqual(Object.fromEntries(teams),plan.assignments);
  assert.deepEqual(Object.fromEntries(items),plan.products);
  assert.deepEqual(Object.fromEntries(regions),plan.regions);
  for(const [employeeId,toolId] of tools)assert.equal(plan.toolAssignments[employeeId]??null,toolId);
  assert.deepEqual([...teams.keys()].sort(),proposed.employeeRows.map(e=>e.id).sort());
  for(const company of proposed.companyRows){
    assert.deepEqual(company.employeeIds.toSorted(),[...teams].filter(([,id])=>id===company.id).map(([id])=>id).sort());
  }
}

test('one Optimize returns a replayable winning checklist with dismissals, recovered tools and all one-time costs',()=>{
  const raw=example();
  const holder=raw.companies[1].roster.employees[0];
  holder.toolItem={_id:'owned-tool',state:100,skills:{production:30}};
  holder.estimate.production=holder.base.production*1.35/4;
  holder.productionBonus.contributions.push({source:'tool',percent:30});
  raw.config.items.steel={code:'steel',type:'product',productionPoints:1};
  raw.config.company={changeItemCost:5};
  raw.prices.steel=2;
  raw.prices.concrete=.4;
  const options={allowToolMoves:true,dismissalFeePerEmployee:1,dismissalCostsByEmployee:{Maureen:2}};
  const result=optimizeWorkforce(raw,options);
  assert.equal(result.decision.kind,'solo');
  assert.deepEqual([...result.decision.dismissedIds].sort(),['Leigh','Maureen']);
  assert.equal(result.baseline.employeeRows.length,6,'baseline describes the actual roster');
  assert.equal(result.proposed.employeeRows.length,4);
  assert.equal(result.proposed.companyRows.find(c=>c.id===result.decision.soloCompanyId).employeeIds.length,1);
  replayChecklist(result);
  const engineOutput=2*144+120;
  const retainedOutput=((6+4+7+8)*1.05+8*.30)*24/4;
  const wages=4*.10*24;
  close(result.proposed.averageProfitPerDay,(engineOutput+retainedOutput)*2-wages);
  assert.equal(result.plan.toolAssignments.Ellen,'owned-tool');
  const firingFees=result.actions.filter(a=>a.type==='dismissEmployee').reduce((total,step)=>total+step.cost,0);
  close(firingFees,3);
  assert.equal(result.actions.filter(a=>a.type==='changeProduct').length,2);
  close(result.fees,7);
  close(result.actions.reduce((total,step)=>total+step.cost,0),result.fees);
  close(result.proposed.averageProfitPerDay*7-result.fees,result.proposed.horizonProfit);
  close(result.proposed.horizonProfit-result.baseline.horizonProfit,result.netGainOverHorizon);
  close(result.proposed.horizonProfit-result.decision.referenceHorizonProfit,result.decision.gainOverKeepAll);
  close(result.series[0].proposedGold,-result.fees);
  close(result.series.at(-1).proposedGold,result.proposed.horizonProfit);
  const copy=planToText(result);
  let end=-1;
  for(const [i,action] of result.actions.entries()){
    const position=copy.indexOf(action.title,end+1);
    assert.ok(position>end,'copied step '+(i+1)+' matches selected plan');
    end=position;
  }
});

test('the single recommendation retains staff when the full team earns more',()=>{
  const raw=example();
  for(const level of Object.values(raw.config.upgradesConfig.automatedEngine.levels))level.stats.dailyProd=0;
  const result=optimizeWorkforce(raw);
  assert.equal(result.decision.kind,'fullStaff');
  assert.ok(result.actions.every(a=>a.type!=='dismissEmployee'));
  close(result.proposed.horizonProfit,optimizeProduction(raw).proposed.horizonProfit);
  replayChecklist(result);
});

test('the default recommendation respects protected employees and new-hire cooldowns',()=>{
  const raw=example();
  const chosen=optimizeWorkforce(raw,{protectedEmployeeIds:['Maureen']});
  assert.equal(chosen.decision.kind,'solo');
  assert.ok(!chosen.decision.dismissedIds.includes('Maureen'));
  assert.ok(!chosen.decision.dismissedIds.includes('Sandro'));
  assert.ok(chosen.plan.assignments.Maureen);
  assert.ok(chosen.plan.assignments.Sandro);
  replayChecklist(chosen);
  const protectedAll=optimizeWorkforce(raw,{protectedEmployeeIds:raw.companies.flatMap(c=>c.roster.employees.map(e=>e._id))});
  assert.equal(protectedAll.decision.kind,'fullStaff');
  assert.equal(protectedAll.proposed.employeeRows.length,6);
});

test('ordinary staffing can win when a worker costs more than their output without an engine trait',()=>{
  const raw=example();
  raw.companies[0].roster.employees[0].traits=[];
  const leigh=raw.companies[1].roster.employees[0];
  leigh.wage=8;
  leigh.estimate.wage=8;
  const winner=optimizeWorkforce(raw,{dismissalFeePerEmployee:2});
  assert.equal(winner.decision.kind,'staffing');
  assert.deepEqual(winner.decision.dismissedIds,['Leigh']);
  const incrementalProfit=24*(leigh.estimate.wage-leigh.estimate.production);
  close(winner.netGainOverHorizon,7*incrementalProfit-2);
  close(winner.fees,2);
  replayChecklist(winner);
  const protectedWorker=optimizeWorkforce(raw,{protectedEmployeeIds:['Leigh']});
  assert.equal(protectedWorker.decision.kind,'fullStaff');
  assert.ok(protectedWorker.plan.assignments.Leigh);
  replayChecklist(protectedWorker);
  leigh.potential=0;
  const trainingRetention=optimizeWorkforce(raw,{trainingValuePerPoint:100});
  assert.equal(trainingRetention.decision.kind,'fullStaff');
  assert.ok(trainingRetention.plan.assignments.Leigh);
});

test('ordinary staffing can dismiss three independent loss-makers while respecting an explicit cap of two',()=>{
  const raw=example();
  raw.companies[0].roster.employees[0].traits=[];
  const lossPerHour={Leigh:2,Maureen:4,Pearl:1};
  for(const company of raw.companies){
    for(const worker of company.roster.employees){
      if(!Object.hasOwn(lossPerHour,worker._id))continue;
      worker.wage=worker.estimate.production+lossPerHour[worker._id];
      worker.estimate.wage=worker.wage;
    }
  }
  const options={dismissalCostsByEmployee:{Leigh:3,Maureen:2,Pearl:5}};
  const unlimited=optimizeWorkforce(raw,options);
  const limited=optimizeWorkforce(raw,{...options,maxDismissals:2});
  for(const [result,dismissed,retained,fees,hourlyGain] of [
    [unlimited,['Leigh','Maureen','Pearl'],['Ellen','Glenn','Sandro'],10,7],
    [limited,['Leigh','Maureen'],['Ellen','Glenn','Pearl','Sandro'],5,6],
  ]){
    assert.equal(result.decision.kind,'staffing');
    assert.deepEqual(result.decision.dismissedIds.toSorted(),dismissed);
    assert.deepEqual(Object.keys(result.plan.assignments).sort(),retained);
    assert.equal(result.actions.filter(step=>step.type==='dismissEmployee').length,dismissed.length);
    close(result.fees,fees);
    close(result.actions.reduce((total,step)=>total+step.cost,0),fees);
    close(result.netGainOverHorizon,7*24*hourlyGain-fees);
    replayChecklist(result);
  }
});

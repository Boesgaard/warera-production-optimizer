import test from 'node:test';
import assert from 'node:assert/strict';
import {maximumWeightAssignment,normalizeToolPool} from '../src/tools.mjs';
import {normalizeSnapshot,getDefaultPlan,evaluatePlan,optimizeProduction,optimizeToolAssignment} from '../src/engine.mjs';

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} vs ${b}`);
const tool=(id,code,percent)=>({_id:id,code,state:100,skills:{production:percent}});
function employee(id,production=4,traits=[],held=null) {
  const traitBonus=traits.includes('handy')&&held?40:traits.includes('improviser')&&!held?25:0;
  const toolBonus=held?.state>0?held.skills.production:0;
  return {_id:id,name:id,nationality:'US',age:30,gender:'female',traits:traits.map(code=>({code})),base:{production,responsibility:2,luck:2},wage:0,specializations:{},
    ...(held?{toolItem:held,toolStatus:{isUsable:held.state>0,isBroken:held.state===0,rolledPercent:held.skills.production}}:{}),
    estimate:{production:production/4*(1+(11+traitBonus+toolBonus)/100),wage:0},
    breakdown:{production:{base:production,contributions:[]},responsibility:{base:2,contributions:[]}},
    happinessBreakdown:{base:50,value:56,contributions:[{reason:'responsibility',delta:6}],quitChance:0},
    productionBonus:{contributions:[{source:'management',percent:0},{source:'coreRegion',percent:5},{source:'happiness',percent:6},...(toolBonus?[{source:'tool',percent:toolBonus}]:[]),...(traitBonus?[{source:traits.includes('handy')?'handy':'improviser',percent:traitBonus}]:[])]}};
}
function snapshot(employees,availableTools=[]) {
  return {observedAt:'2026-11-04T00:00:00Z',player:{_id:'owner',country:'US',skills:{management:{total:0}}},
    countries:[{_id:'US',taxes:{income:0}}],regions:{home:{_id:'home',country:'US',initialCountry:'US'}},
    config:{items:{iron:{code:'iron',type:'raw',productionPoints:1}}},prices:{iron:1},availableTools,
    companies:[{_id:'company',name:'Company',region:'home',itemCode:'iron',roster:{hourly:{cap:10},employees}}]};
}
const options={horizonDays:7,specializationGrowth:false};

test('Hungarian assignment finds the one-to-one optimum where a greedy first pick fails',()=>{
  const weights=[[9,8,0,0],[8,0,0,0]];
  const chosen=maximumWeightAssignment(weights);
  assert.equal(new Set(chosen).size,chosen.length);
  assert.equal(chosen.reduce((total,column,row)=>total+weights[row][column],0),16);
  assert.deepEqual(maximumWeightAssignment([]),[]);
  assert.throws(()=>maximumWeightAssignment([[1],[2]]),/Invalid/);
});

test('rectangular assignment agrees with exhaustive search including empty-hand and negative choices',()=>{
  const weights=[[3,-5,7,0,0,0],[9,2,6,0,0,0],[-3,-2,-1,0,0,0]];
  let optimum=-Infinity;
  function enumerate(row,used,total) {
    if(row===weights.length){optimum=Math.max(optimum,total);return;}
    for(let column=0;column<weights[row].length;column++)if(!used.has(column))enumerate(row+1,new Set([...used,column]),total+weights[row][column]);
  }
  enumerate(0,new Set(),0);
  const chosen=maximumWeightAssignment(weights);
  close(chosen.reduce((total,column,row)=>total+weights[row][column],0),optimum);
  assert.ok(chosen[2]>=3,'all negative tool benefits leave that employee empty-handed');
});

test('equipped and spare copies with the same ID count once, while distinct tools keep their rolls',()=>{
  const sickle=tool('one-sickle','sickle1',8),wrench=tool('wrench','wrench1',30);
  const second=tool('second','tool',8);
  const pool=normalizeToolPool([{id:'employee',toolItem:sickle}],[{...sickle},wrench,second]);
  assert.deepEqual(pool.tools.map(t=>t.skills.production).sort((a,b)=>a-b),[8,8,30]);
  assert.equal(pool.assignments.employee,'one-sickle');
  assert.ok(pool.tools.every(t=>t.optimizable));
  assert.ok(pool.warnings.some(w=>w.includes('counted once')));
});

test('an Improviser benefits from empty hands while Handy gains its holding bonus and the strongest roll',()=>{
  const pickaxe=tool('pickaxe','pickaxe1',10),wrench=tool('wrench','wrench1',30);
  const raw=snapshot([employee('improviser',4,['improviser'],pickaxe),employee('handy',8,['handy'])],[wrench]);
  const original=JSON.stringify(raw),m=normalizeSnapshot(raw),before=evaluatePlan(m,undefined,options),result=optimizeToolAssignment(m,undefined,options);
  assert.equal(m.validation.lockedCompanies,0);
  assert.equal(result.plan.toolAssignments.improviser,null);
  assert.equal(result.plan.toolAssignments.handy,'wrench');
  assert.equal(result.evaluation.valid,true);
  close(result.evaluation.horizonProfit-before.horizonProfit,37.2*7);
  assert.equal(JSON.stringify(raw),original,'normalization and optimization leave the API snapshot untouched');
});

test('fixed-team tool allocation matches exhaustive legal assignment across trait interactions',()=>{
  const raw=snapshot([employee('improviser',4,['improviser']),employee('handy',4,['handy']),employee('strong',8)],
    [tool('pickaxe','pickaxe1',10),tool('hammer','hammer1',21)]);
  const m=normalizeSnapshot(raw),base=getDefaultPlan(m),result=optimizeToolAssignment(m,base,options);
  let optimum=-Infinity;
  const employeeIds=m.employees.map(e=>e.id);
  function enumerate(index,used,assignments) {
    if(index===employeeIds.length){const r=evaluatePlan(m,{...base,toolAssignments:assignments},options);if(r.valid)optimum=Math.max(optimum,r.horizonProfit);return;}
    for(const selected of [null,'pickaxe','hammer'])if(selected===null||!used.has(selected))enumerate(index+1,new Set(selected?[...used,selected]:used),{...assignments,[employeeIds[index]]:selected});
  }
  enumerate(0,new Set(),{});
  close(result.evaluation.horizonProfit,optimum);
  assert.equal(result.plan.toolAssignments.improviser,null);
  assert.equal(result.plan.toolAssignments.handy,'pickaxe');
  assert.equal(result.plan.toolAssignments.strong,'hammer');
});

test('evaluation rejects both a reused tool ID and an item absent from inventory',()=>{
  const m=normalizeSnapshot(snapshot([employee('A'),employee('B')],[tool('pickaxe','pickaxe1',8),tool('wrench','wrench1',30)]));
  const duplicate=getDefaultPlan(m);duplicate.toolAssignments={A:'pickaxe',B:'pickaxe'};
  const result=evaluatePlan(m,duplicate,options);
  assert.equal(result.valid,false);assert.ok(result.errors.some(e=>e.includes('more than one employee')));
  const unknown=getDefaultPlan(m);unknown.toolAssignments.A='missing-ID';
  const unsupported=evaluatePlan(m,unknown,options);
  assert.equal(unsupported.valid,false);assert.ok(unsupported.errors.some(e=>e.includes('Unknown tool')));
});

test('old family codes and new percentage tools give the same roll on raw and manufactured goods',()=>{
  const available=[tool('legacy','wrench1',30),tool('current','tool',30)];
  available[0].compatibleProducts=['steel'];
  const raw=snapshot([employee('worker')],available);
  raw.config.items.cookedFish={code:'cookedFish',type:'product',productionPoints:1};
  raw.prices.cookedFish=1;
  raw.companies[0].freeItemChanges=1;
  const model=normalizeSnapshot(raw);
  for(const product of ['iron','cookedFish']) {
    for(const item of available) {
      const plan=getDefaultPlan(model);
      plan.products.company=product;
      plan.toolAssignments.worker=item._id;
      const result=evaluatePlan(model,plan,options);
      assert.equal(result.valid,true,result.errors.join(', '));
      assert.equal(result.employeeRows[0].toolBonus,30);
      close(result.productionPerHour,1.41);
      close(result.horizonProfit,1.41*24*7);
    }
  }
});

test('the production plan sends its only tool to the factory with the best gold return',()=>{
  const raw=snapshot([employee('miner',8,[],tool('pick','pickaxe1',20))]);
  raw.config.items.steel={code:'steel',type:'product',productionPoints:1,productionNeeds:{iron:1}};
  raw.prices.steel=4;
  raw.companies.push({_id:'forge',name:'Forge',region:'home',itemCode:'steel',roster:{hourly:{cap:1},employees:[employee('smith')]}});
  const result=optimizeProduction(raw,{...options,allowToolMoves:true,allowProducts:false,allowEmployeeMoves:false});
  assert.equal(result.proposed.valid,true,result.proposed.errors.join(', '));
  assert.deepEqual(result.plan.toolAssignments,{miner:null,smith:'pick'});
  assert.deepEqual(result.actions.map(a=>[a.type,a.employeeId]),[['unequipTool','miner'],['equipTool','smith']]);
  close(result.averageGainPerDay,(.2*3-.4)*24);
});

test('an intact tool blocked by its former industry counts in the baseline and its seven-day forecast',()=>{
  const archived=employee('worker');
  archived.toolItem={_id:'old-skillet',code:'skillet1',state:100};
  archived.toolStatus={isUsable:false,isBroken:false,rolledPercent:15};
  const raw=snapshot([archived]);
  const m=normalizeSnapshot(raw),base=evaluatePlan(m,undefined,options);
  assert.equal(m.validation.lockedCompanies,0);
  assert.equal(base.employeeRows[0].toolBonus,15);
  close(base.productionPerHour,1.26);
  close(base.horizonProfit,1.26*24*7);
  close(archived.estimate.production,1.11);
  const plan=getDefaultPlan(m);
  plan.toolAssignments.worker=null;
  close(evaluatePlan(m,plan,options).productionPerHour,1.11);
});

test('broken tools cannot generate a bonus or be recommended for another worker',()=>{
  const broken={...tool('broken','tool',99),state:0};
  const flagged=employee('first');
  flagged.toolItem=tool('flagged','tool',95);
  flagged.toolStatus={isUsable:false,isBroken:true,rolledPercent:95};
  const m=normalizeSnapshot(snapshot([flagged,employee('second')],[broken,tool('usable','tool',10)]));
  assert.equal(evaluatePlan(m,undefined,options).employeeRows[0].toolBonus,0);
  for(const brokenId of ['broken','flagged']) {
    const plan=getDefaultPlan(m);
    plan.toolAssignments={first:null,second:brokenId};
    const result=evaluatePlan(m,plan,options);
    assert.equal(result.valid,false);
    assert.equal(result.employeeRows.find(e=>e.id==='second').toolBonus,0);
  }
  const optimized=optimizeToolAssignment(m,undefined,options);
  assert.ok(!Object.values(optimized.plan.toolAssignments).includes('broken'));
  assert.ok(optimized.plan.toolAssignments.second!=='flagged');
  assert.ok(Object.values(optimized.plan.toolAssignments).includes('usable'));
});

test('a worn high roll loses to a durable lower roll over a week, including when there are over 63 spares',()=>{
  const worker=employee('worker');
  const low=Array.from({length:64},(_,i)=>tool('low-'+i,'hammer',6));
  const raw=snapshot([worker],[...low,{...tool('worn','hammer',40),state:.4},tool('durable','hammer',29)]);
  const m=normalizeSnapshot(raw),base=getDefaultPlan(m);
  const before=evaluatePlan(m,base,options);
  const worn=evaluatePlan(m,{...base,toolAssignments:{worker:'worn'}},options);
  // Two worked hours remain, at 1 base PP/hour and 1 gold/PP.
  close(worn.horizonProfit-before.horizonProfit,2*.4);
  const best=optimizeToolAssignment(m,base,options);
  assert.equal(best.plan.toolAssignments.worker,'durable');
  close(best.evaluation.horizonProfit-before.horizonProfit,168*.29);
  assert.equal(m.tools.length,66);
});

test('tool wear pauses while away and Handy persists after the hammer breaks',()=>{
  const worker=employee('worker',4,['handy']);
  worker.eventModifiers=[{kind:'away',until:'2026-11-04T22:00:00Z'}];
  worker.estimate={production:0,wage:0};
  const m=normalizeSnapshot(snapshot([worker],[{...tool('hammer','hammer',40),state:.2}]));
  const settings={...options,horizonDays:1},base=getDefaultPlan(m);
  const before=evaluatePlan(m,base,settings);
  const result=optimizeToolAssignment(m,base,settings);
  assert.equal(result.plan.toolAssignments.worker,'hammer');
  close(result.evaluation.horizonProfit-before.horizonProfit,.4 + 2*.4);
});

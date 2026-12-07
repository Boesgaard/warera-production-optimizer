import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {normalizeSnapshot,getDefaultPlan,evaluatePlan} from '../src/engine.mjs';

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} vs ${b}`);
const employee=(id,extra={})=>({_id:id,name:id,nationality:'US',gender:'female',age:30,base:{production:4,responsibility:2,luck:2},traits:[],wage:0,
  estimate:{production:1.13,wage:0},breakdown:{production:{base:4,contributions:[]},responsibility:{base:2,contributions:[]},luck:{base:2,contributions:[]}},
  happinessBreakdown:{base:50,value:56,contributions:[{reason:'responsibility',delta:6}],quitChance:0},
  productionBonus:{contributions:[{source:'management',percent:2},{source:'coreRegion',percent:5},{source:'happiness',percent:6}]},specializations:{},...extra});
function snapshot(crew,second=[]) {
  const products={iron:'raw',lead:'raw',steel:'product',cookedFish:'product'};
  return {observedAt:'2026-11-04T00:00:00Z',player:{_id:'owner',country:'US',skills:{management:{total:1}}},
    config:{items:Object.fromEntries(Object.entries(products).map(([code,type])=>[code,{code,type,productionPoints:1}])),company:{changeItemCost:0}},prices:{iron:1,lead:1,steel:1,cookedFish:1,concrete:1},
    countries:[{_id:'US',taxes:{income:0}},{_id:'BR',taxes:{income:0}}],regions:{home:{_id:'home',country:'US',initialCountry:'US'},occupied:{_id:'occupied',country:'BR',initialCountry:'US'}},
    companies:[crew,second].map((employees,i)=>({_id:`c${i}`,name:`C${i}`,itemCode:'iron',region:'home',roster:{hourly:{cap:10},employees}}))};
}
function evaluateChanged(raw,options={}) {
  const m=normalizeSnapshot(raw),p=getDefaultPlan(m);p.products.c0='lead';
  return evaluatePlan(m,p,{conservative:false,...options});
}

test('fresh Hegav baseline independently reconciles every API production quote',()=>{
  const raw=JSON.parse(fs.readFileSync(new URL('../public/data/runs/hegav-2026-11-04.json',import.meta.url)));
  const m=normalizeSnapshot(raw),r=evaluatePlan(m);
  assert.equal(m.validation.employees,24);assert.equal(m.validation.withinRounding,24);assert.equal(m.validation.lockedCompanies,0);
  assert.ok(m.validation.maxError<=.00500001);
  assert.equal(r.employeeRows.find(e=>e.name==='Doyle Cummings').trainerExtraSessionsPerDay,2);
  assert.equal(r.employeeRows.find(e=>e.name==='Sarah Mertz').luck,10);
  assert.equal(r.employeeRows.find(e=>e.name==='Glenn Hills').projectedSpecialization,20);
});

test('modern nationality and gender bonuses cap, and Nationalist requires a coworker majority',()=>{
  const protagonist=employee('A',{traits:[{code:'cosmopolitan'},{code:'girlPower'},{code:'bandOfBrothers'},{code:'nationalist'}]});
  const crew=[protagonist,...['BR','CA','SE'].map((nationality,i)=>employee(`F${i}`,{nationality})),...['US','US','US'].map((nationality,i)=>employee(`M${i}`,{nationality,gender:'male'}))];
  const row=evaluateChanged(snapshot(crew)).employeeRows.find(e=>e.id==='A');
  assert.equal(row.productionStat,8);assert.equal(row.responsibility,2);assert.equal(row.happiness,66);assert.equal(row.bonusPercent,83);
  crew[6].nationality='CH';
  assert.equal(evaluateChanged(snapshot(crew)).employeeRows.find(e=>e.id==='A').happiness,56);
});

test('Prima Donna needs a strictly highest wage; Envious losses cap at ten and quoted wages are not multiplied',()=>{
  const crew=[employee('A',{wage:1,traits:[{code:'primaDonna'},{code:'envious'},{code:'greedy'}]}),employee('B',{wage:1}),employee('C',{wage:2}),employee('D',{wage:3}),employee('E',{wage:4})];
  let row=evaluateChanged(snapshot(crew)).employeeRows.find(e=>e.id==='A');
  assert.equal(row.happiness,36);assert.equal(row.bonusPercent,-7);assert.equal(row.wageHour,1);
  crew[0].wage=5;
  row=evaluateChanged(snapshot(crew)).employeeRows.find(e=>e.id==='A');
  assert.equal(row.happiness,56);assert.equal(row.bonusPercent,33);assert.equal(row.wageHour,5);
  crew[1].wage=5;
  row=evaluateChanged(snapshot(crew)).employeeRows.find(e=>e.id==='A');
  assert.equal(row.happiness,46);assert.equal(row.bonusPercent,3);
});

test('Patriot follows nationality core even when the region is occupied; Mentor and raw/crafted traits recalculate',()=>{
  const a=employee('A',{traits:[{code:'patriot'},{code:'craftsman'},{code:'mentor'}]});
  const raw=snapshot([a,employee('B',{base:{production:2,responsibility:2}})]),m=normalizeSnapshot(raw),p=getDefaultPlan(m);
  p.products.c0='steel';p.regions.c0='occupied';
  const result=evaluatePlan(m,p,{conservative:false});
  const rows=Object.fromEntries(result.employeeRows.map(e=>[e.id,e]));
  assert.equal(rows.A.productionStat,8);assert.equal(rows.A.happiness,66);assert.equal(rows.B.productionStat,4);
  p.products.c0='lead';
  assert.equal(evaluatePlan(m,p,{conservative:false}).employeeRows.find(e=>e.id==='A').productionStat,4);
});

test('product specializations grow independently, Quick Study doubles growth, and training is not automatic',()=>{
  const a=employee('A',{specializations:{iron:19,lead:2,cookedFish:20},traits:[{code:'quickStudy'}]}),b=employee('B',{traits:[{code:'trainer'}]});
  const raw=snapshot([a,b]),before=JSON.stringify(a.specializations);
  let row=evaluateChanged(raw,{horizonDays:7}).employeeRows.find(e=>e.id==='A');
  assert.equal(row.specialization,2);assert.equal(row.projectedSpecialization,16);assert.equal(row.trainerExtraSessionsPerDay,2);assert.equal(row.productionStat,4);
  row=evaluateChanged(raw,{horizonDays:14}).employeeRows.find(e=>e.id==='A');assert.equal(row.projectedSpecialization,20);
  row=evaluateChanged(raw,{horizonDays:7,specializationGrowth:false}).employeeRows.find(e=>e.id==='A');assert.equal(row.projectedSpecialization,2);
  assert.equal(JSON.stringify(a.specializations),before,'forecast must preserve stored product progress');
  const m=normalizeSnapshot(raw),p=getDefaultPlan(m);p.products.c0='cookedFish';
  assert.equal(evaluatePlan(m,p,{conservative:false}).employeeRows.find(e=>e.id==='A').specialization,20);
});

test('Early Bloomer ages through decade boundaries, not minus two every year',()=>{
  const raw=snapshot([employee('A',{age:39,traits:[{code:'earlyBloomer'}]})]);
  const row=hours=>evaluateChanged(raw,{elapsedHours:hours,specializationGrowth:false}).employeeRows[0];
  assert.equal(row(0).productionStat,10);assert.equal(row(24).productionStat,8);assert.equal(row(240).productionStat,8);
  assert.equal(row(264).productionStat,6);assert.equal(row(504).productionStat,4);
  const r=evaluateChanged(raw,{horizonDays:2,specializationGrowth:false});
  close(r.companyRows[0].horizonProfit,(10/4*1.13+8/4*1.13)*24);
});

test('Creature of Habit applies only to company transfers for 72 hours, while Veteran resets and unlocks at day 30',()=>{
  const raw=snapshot([employee('A',{traits:[{code:'creatureOfHabit'},{code:'veteran'}],productionBonus:{contributions:[{source:'management',percent:2},{source:'coreRegion',percent:5},{source:'happiness',percent:6},{source:'veteran',percent:20}]}})],[]);
  assert.equal(evaluateChanged(raw).employeeRows[0].bonusPercent,33,'product change preserves company tenure and adds no Habit penalty');
  const m=normalizeSnapshot(raw),p=getDefaultPlan(m);p.assignments.A='c1';
  const row=hours=>evaluatePlan(m,p,{conservative:false,elapsedHours:hours,specializationGrowth:false}).employeeRows[0];
  assert.equal(row(0).bonusPercent,-17);assert.equal(row(72).bonusPercent,13);assert.equal(row(168).bonusPercent,13);assert.equal(row(720).bonusPercent,33);
  const changed=evaluatePlan(m,p,{conservative:false,horizonDays:4,specializationGrowth:false});
  close(changed.companyRows[1].horizonProfit,.83*72+1.13*24);
});

test('tool override can remove an existing tool; Improviser means no held tool and Handy means holding one',()=>{
  const tool={_id:'sickle',code:'sickle1',state:100,skills:{production:8},compatibleProducts:['coca']};
  const raw=snapshot([employee('A',{traits:[{code:'improviser'}],toolItem:tool,toolStatus:{isUsable:true,isBroken:false,rolledPercent:8}}),employee('B',{traits:[{code:'handy'}]})]);
  const m=normalizeSnapshot(raw),p=getDefaultPlan(m);p.products.c0='lead';
  const toolId=p.toolAssignments.A;p.toolAssignments.A=null;p.toolAssignments.B=toolId;
  let r=evaluatePlan(m,p,{conservative:false});
  let rows=Object.fromEntries(r.employeeRows.map(e=>[e.id,e]));
  assert.equal(rows.A.bonusPercent,38);assert.equal(rows.B.bonusPercent,61);assert.equal(rows.B.toolBonus,8);
  p.toolAssignments.A=toolId;p.toolAssignments.B=null;
  r=evaluatePlan(m,p,{conservative:false});rows=Object.fromEntries(r.employeeRows.map(e=>[e.id,e]));
  assert.equal(rows.A.bonusPercent,21);assert.equal(rows.B.bonusPercent,13);
});

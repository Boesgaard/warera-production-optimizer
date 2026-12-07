import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluatePlan,getDefaultPlan,optimizeProduction,planToText} from '../src/engine.mjs';

// Ten engine PP/day makes the operating gain independently calculable.
// Concrete is a setup input, not one of this fixture's candidate outputs.
function fixture({price=2,count=1}={}) {
  return {
    observedAt:'2026-11-02T00:00:00Z',
    player:{_id:'owner',username:'Tester',country:'US',skills:{management:{total:0}}},
    regions:{home:{_id:'home',name:'Home',country:'US',initialCountry:'US'},other:{_id:'other',name:'Other',country:'US',initialCountry:'US'}},
    countries:[{_id:'US',taxes:{income:0}}],
    config:{items:{iron:{code:'iron',type:'raw',productionPoints:1},grain:{code:'grain',type:'raw',productionPoints:1}},company:{changeItemCost:5,moveCost:5},upgradesConfig:{automatedEngine:{levels:{1:{stats:{dailyProd:10}}}}}},
    prices:{iron:1,grain:2,concrete:price},
    companies:Array.from({length:count},(_,i)=>({_id:`c${i}`,name:`Company ${i}`,region:'home',itemCode:'iron',roster:{hourly:{cap:3},employees:[]}})),
  };
}
const options={horizonDays:7,allowEmployeeMoves:false,allowCompanyMoves:false};
function switched(raw) { const plan=getDefaultPlan(raw);for(const c of raw.companies)plan.products[c._id]='grain';return plan; }
function close(actual,expected) { assert.ok(Math.abs(actual-expected)<1e-9,`${actual} vs ${expected}`); }

test('product changes consume concrete valued at its price once, including the cumulative forecast',()=>{
  const raw=fixture(),plan=switched(raw),value=evaluatePlan(raw,plan,options);
  assert.ok(value.valid);
  const row=value.companyRows[0];
  assert.equal(row.productChangeConcrete,5);
  assert.equal(row.productChangeUnitPrice,2);
  close(row.productChangeFee,10);
  close(value.fees,10);
  close(value.averageProfitPerDay,20);
  close(value.horizonProfit,130);
  close(value.series[0].gold,-10);
  close(value.series.at(-1).gold,130);
  const result=optimizeProduction(raw,options);
  close(result.netGainOverHorizon,60);
  assert.equal(result.productChangeConcrete,5);
  close(result.productChangeValue,10);
  assert.equal(result.proposed.productChangeConcrete,5);
  close(result.proposed.productChangeValue,10);
  assert.equal(result.actions[0].type,'changeProduct');
  assert.equal(result.actions[0].concreteRequired,5);
  assert.equal(result.actions[0].unitPrice,2);
  close(result.actions[0].cost,10);
  assert.match(planToText(result),/5 concrete/i);
});

test('concrete price affects which product change pays back over the selected horizon',()=>{
  const cheap=optimizeProduction(fixture({price:2}),options);
  const dear=optimizeProduction(fixture({price:20}),options);
  assert.equal(cheap.plan.products.c0,'grain');
  assert.equal(dear.plan.products.c0,'iron');
  close(dear.netGainOverHorizon,0);
  close(dear.fees,0);
});

test('unchanged products and explicitly free product changes consume no concrete',()=>{
  const raw=fixture({price:undefined});delete raw.prices.concrete;
  const unchanged=evaluatePlan(raw,getDefaultPlan(raw),options);
  assert.ok(unchanged.valid);
  assert.equal(unchanged.productChangeConcrete,0);
  close(unchanged.fees,0);
  for(const field of ['freeItemChanges','freeChanges']) {
    const free=structuredClone(raw);free.companies[0][field]=1;
    const changed=evaluatePlan(free,switched(free),options);
    assert.ok(changed.valid,field);
    assert.equal(changed.productChangeConcrete,0);
    close(changed.fees,0);
    close(changed.horizonProfit,140);
    assert.equal(optimizeProduction(free,options).plan.products.c0,'grain');
  }
});

test('material quantity follows config, falls back to five, and sums independently of relocation',()=>{
  const raw=fixture({count:2}),plan=switched(raw);plan.regions.c0='other';
  const value=evaluatePlan(raw,plan,{...options,allowCompanyMoves:true});
  assert.ok(value.valid);
  assert.equal(value.productChangeConcrete,10);
  close(value.productChangeValue,20);
  close(value.companyRows[0].companyMoveFee,5);
  close(value.fees,25);
  raw.companies[0].freeMoves=1;
  close(evaluatePlan(raw,plan,options).fees,20);
  raw.config.company.changeItemCost=3;
  assert.equal(evaluatePlan(raw,plan,options).productChangeConcrete,6);
  delete raw.config.company.changeItemCost;
  assert.equal(evaluatePlan(raw,plan,options).productChangeConcrete,10);
});

test('missing or invalid concrete prices block paid switches without breaking the current setup',()=>{
  for(const price of [undefined,null,NaN,Infinity,0,-1]) {
    const raw=fixture();raw.prices.concrete=price;
    const value=evaluatePlan(raw,switched(raw),options);
    assert.equal(value.valid,false,`price ${String(price)}`);
    assert.match(value.errors.join(' '),/concrete/i);
    assert.equal(value.fees,null);
    const baseline=evaluatePlan(raw,getDefaultPlan(raw),options);
    assert.ok(baseline.valid);
    close(baseline.horizonProfit,70);
    const result=optimizeProduction(raw,options);
    assert.equal(result.plan.products.c0,'iron');
    assert.match(result.warnings.join(' '),/concrete/i);
    close(result.fees,0);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {normalizeSnapshot,evaluatePlan,optimizeProduction,getDefaultPlan,productMargin} from '../src/engine.mjs';

const refs=JSON.parse(fs.readFileSync(new URL('../public/data/references.json',import.meta.url)));
const index=JSON.parse(fs.readFileSync(new URL('../public/data/index.json',import.meta.url)));
function snapshot(player) { return {...structuredClone(refs),...JSON.parse(fs.readFileSync(new URL(`../public/data/players/${player.id}.json`,import.meta.url)))}; }
function close(actual,expected,msg) {assert.ok(Math.abs(actual-expected)<1e-8, `${msg}: ${actual} vs ${expected}`);}

test('all 124 unchanged portfolios reconcile to authoritative quoted PP, payroll, manager costs and recipe margins',()=>{
  let employeeCount=0;
  for(const player of index.players){
    const raw=snapshot(player), m=normalizeSnapshot(raw), base=evaluatePlan(m);
    assert.ok(base.valid,`${player.name}: ${base.errors.join('; ')}`);
    close(base.productionPerHour,raw.companies.reduce((s,c)=>s+c.roster.hourly.production,0),`${player.name}: PP`);
    close(base.wagesPerDay,raw.companies.reduce((s,c)=>s+c.roster.hourly.wageCost*24,0),`${player.name}: NPC wages`);
    close(base.managerCostPerDay,raw.companies.reduce((s,c)=>s+c.roster.hourly.managerCost*24,0),`${player.name}: manager cost`);
    for(const row of base.companyRows){
      const c=raw.companies.find(c=>c._id===row.id);
      const item=raw.config.items[c.itemCode];
      const inputCost=Object.entries(item.productionNeeds||{}).reduce((s,[k,v])=>s+raw.prices[k]*v,0);
      const netPP=(raw.prices[c.itemCode]-inputCost)/item.productionPoints;
      close(row.marginPerPP,netPP,`${c.name}: recipe margin`);
      close(row.profitPerDay,row.outputValuePerDay-row.wagesPerDay-row.managerCostPerDay,`${c.name}: profit identity`);
      assert.equal(row.fees,0);
    }
    employeeCount+=m.employees.length;
  }
  assert.equal(employeeCount,index.employeeCount);
});

test('disabling all search choices leaves every portfolio and fee unchanged',()=>{
  for(const player of index.players){
    const m=normalizeSnapshot(snapshot(player));
    const result=optimizeProduction(m,{allowProducts:false,allowEmployeeMoves:false,allowCompanyMoves:false});
    assert.deepEqual(result.plan,getDefaultPlan(m),player.name);
    assert.equal(result.actions.length,0,player.name);
    close(result.netGainOverHorizon,0,player.name);
    close(result.fees,0,player.name);
  }
});

test('representative optimized portfolios preserve all staff, respect capacity/locks, and improve profit after fees',()=>{
  for(const name of ['Hegav','A158SPARTAN','19TDI','CRICKET','ChaosK']){
    const p=index.players.find(p=>p.name===name), raw=snapshot(p), original=JSON.stringify(raw);
    const m=normalizeSnapshot(raw), result=optimizeProduction(m,{starts:2,maxPasses:6});
    assert.ok(result.proposed.valid,`${name}: valid plan`);
    assert.ok(result.netGainOverHorizon>=-1e-7,`${name}: must not lose after fees`);
    assert.equal(JSON.stringify(raw),original,`${name}: raw snapshot mutation`);
    const ids=result.proposed.employeeRows.map(e=>e.id);
    assert.equal(ids.length,m.employees.length);
    assert.equal(new Set(ids).size,ids.length);
    const oldRisk=new Set(result.baseline.employeeRows.filter(e=>e.quitRisk).map(e=>e.id));
    for(const e of result.proposed.employeeRows)if(e.quitRisk)assert.ok(oldRisk.has(e.id),`${name}: new quitting risk`);
    for(const c of m.companies){
      const after=result.proposed.companyRows.find(x=>x.id===c.id);
      assert.ok(after.employeeIds.length<=c.capacity,`${name}: cap`);
      if(c.locks.length){
        assert.equal(after.product,c.product);
        assert.equal(after.regionId,c.regionId);
        assert.deepEqual([...after.employeeIds].sort(),c.employees.map(e=>e.id).sort());
      }
    }
    close(result.fees,result.actions.reduce((s,a)=>s+a.cost,0),`${name}: visible action costs`);
    close(result.netGainOverHorizon,result.proposed.horizonProfit-result.baseline.horizonProfit,`${name}: horizon reconciliation`);
  }
});

test('recipe and price failures invalidate a plan instead of inventing a zero input cost',()=>{
  const p=index.players.find(p=>p.name==='A158SPARTAN');
  const raw=snapshot(p);
  delete raw.prices.iron;
  const m=normalizeSnapshot(raw);
  assert.equal(productMargin(m,'steel'),null);
  const plan=getDefaultPlan(m);
  plan.products[m.companies[0].id]='steel';
  assert.equal(evaluatePlan(m,plan).valid,false);
});

test('every saved portfolio transfer/swap sequence respects capacity and reaches its proposed assignment',()=>{
  let moveCount=0,swapCount=0;
  for(const player of index.players){
    const m=normalizeSnapshot(snapshot(player));
    const result=optimizeProduction(m,{starts:2,maxPasses:6});
    const placements=new Map(m.employees.map(e=>[e.id,e.companyId]));
    const counts=Object.fromEntries(m.companies.map(c=>[c.id,c.employees.length]));
    for(const action of result.actions){
      const moves=action.type==='swapEmployees'?action.moves:action.type==='moveEmployee'?[action]:[];
      if(action.type==='swapEmployees') {
        swapCount++;
        assert.equal(moves.length,2);
        assert.equal(moves[0].companyId,moves[1].fromCompanyId);
        assert.equal(moves[1].companyId,moves[0].fromCompanyId);
      }
      if(action.type==='moveEmployee')moveCount++;
      for(const move of moves)assert.equal(placements.get(move.employeeId),move.fromCompanyId,`${player.name}: incorrect source`);
      for(const move of moves)counts[move.fromCompanyId]--;
      for(const move of moves){counts[move.companyId]++;placements.set(move.employeeId,move.companyId);}
      for(const c of m.companies)assert.ok(counts[c.id]>=0&&counts[c.id]<=c.capacity,`${player.name}: capacity after action`);
    }
    for(const e of m.employees)assert.equal(placements.get(e.id),result.plan.assignments[e.id],`${player.name}: missing final move`);
    assert.ok(result.netGainOverHorizon>=-1e-7,player.name);
    assert.equal(result.implementation.executableNow,true);
  }
  assert.ok(moveCount>0,'real transfer scenarios exercised');
  assert.ok(swapCount>0,'real direct swaps exercised');
});

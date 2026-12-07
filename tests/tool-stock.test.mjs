import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {normalizeSnapshot,optimizeToolAssignment,getDefaultPlan,evaluatePlan} from '../src/engine.mjs';
import {captureToolStock,parseSpareRolls,readToolStock,reconcileToolStock,writeToolStock} from '../src/tool-stock.mjs';
import {savedRunPaths} from '../src/data.mjs';

const player='6a0cb2f8d164a1cfbf44e567';
const raw=JSON.parse(fs.readFileSync(new URL('../public'+savedRunPaths[player],import.meta.url)));

test('Hegav’s 63 pictured tools form one pool with unique copies and one broken equipped hammer',()=>{
  const model=normalizeSnapshot(raw),summary=model.toolInventory;
  assert.equal(summary.total,63);
  assert.deepEqual([summary.equipped,summary.spare,summary.usable,summary.broken,summary.conditionUnreported],[7,56,62,1,2]);
  assert.equal(new Set(model.tools.map(t=>t.id)).size,63);
  assert.deepEqual(model.tools.filter(t=>!t.originalEmployeeId).map(t=>t.skills.production).sort((a,b)=>b-a).slice(0,7),[40,29,21,21,17,17,17]);
  const base=getDefaultPlan(model);
  const options={horizonDays:7,...raw.scenarioDefaults};
  const result=optimizeToolAssignment(model,base,options);
  assert.ok(result.evaluation.valid);
  const assigned=Object.values(result.plan.toolAssignments).filter(Boolean);
  assert.equal(new Set(assigned).size,assigned.length);
  assert.ok(assigned.includes('screenshot-r1c1')&&assigned.includes('screenshot-r1c2'));
  const gain=result.evaluation.averageProfitPerDay-evaluatePlan(model,base,options).averageProfitPerDay;
  assert.ok(gain>17 && gain<17.04);
});

test('saving and refreshing a player consumes one matching spare and releases the previous tool exactly once',()=>{
  const held=raw.companies.flatMap(c=>c.roster.employees).find(e=>e.toolItem?.skills.production===30);
  const previous=held.toolItem._id;
  const record=captureToolStock(raw,raw.availableTools,raw.toolInventory);
  const db=new Map(),storage={getItem:k=>db.get(k)??null,setItem:(k,v)=>db.set(k,v)};
  writeToolStock(storage,record);
  assert.equal(readToolStock(storage,'someone-else'),null);
  const saved=readToolStock(storage,player);
  assert.deepEqual(reconcileToolStock(saved,raw).map(t=>t._id).sort(),raw.availableTools.map(t=>t._id).sort());
  const fresh=structuredClone(raw);
  const e=fresh.companies.flatMap(c=>c.roster.employees).find(e=>e._id===held._id);
  e.toolItem={...e.toolItem,_id:'api-40',skills:{production:40},state:99.8};
  const spares=reconcileToolStock(saved,fresh);
  assert.equal(spares.length,56);
  assert.equal(spares.some(t=>t.skills.production===40),false);
  assert.equal(spares.filter(t=>t._id===previous).length,1);
  const again=captureToolStock(fresh,spares,fresh.toolInventory);
  assert.deepEqual(reconcileToolStock(again,fresh),spares);
  assert.equal(reconcileToolStock(saved,{...raw,player:{_id:'someone-else'}}),null);
});

test('bulk quantities keep duplicate rolls independent and reject incomplete or ambiguous ranges',()=>{
  assert.deepEqual(parseSpareRolls('40%, 21% × 2\n6 x 64'),[
    {percent:40,quantity:1},{percent:21,quantity:2},{percent:6,quantity:64}]);
  for(const entry of ['6–40%', '6-40', '40% x 0', '6% x 1.5', '-6', '40%, bad'])assert.throws(()=>parseSpareRolls(entry));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {normalizeSnapshot,getDefaultPlan,evaluatePlan,employeeTransferActions} from '../src/engine.mjs';

// Independent exhaustive search over company assignments, not the planner's
// cycle decomposition. Only swaps of workers in different companies are legal.
function shortestSwapCount(start,goal) {
  const key=a=>a.join('|'),target=key(goal),queue=[[start,0]],seen=new Set([key(start)]);
  for(let head=0;head<queue.length;head++) {
    const [state,depth]=queue[head];
    if(key(state)===target)return depth;
    for(let i=0;i<state.length;i++)for(let j=i+1;j<state.length;j++) {
      if(state[i]===state[j])continue;
      const next=[...state];[next[i],next[j]]=[next[j],next[i]];
      const nextKey=key(next);
      if(!seen.has(nextKey)){seen.add(nextKey);queue.push([next,depth+1]);}
    }
  }
  return Infinity;
}

function verifySequence(model,plan,actions) {
  const placements=Object.fromEntries(model.employees.map(e=>[e.id,e.companyId]));
  const counts=Object.fromEntries(model.companies.map(c=>[c.id,c.employees.length]));
  const touches=Object.fromEntries(model.employees.map(e=>[e.id,0]));
  for(const action of actions) {
    const moves=action.type==='swapEmployees'?action.moves:action.type==='moveEmployee'?[action]:[];
    for(const move of moves) {
      assert.equal(placements[move.employeeId],move.fromCompanyId,'instructions use the actual current company');
      assert.notEqual(move.fromCompanyId,move.companyId,'no pointless same-company move');
      assert.notEqual(plan.assignments[move.employeeId],model.employeeById[move.employeeId].companyId,'unchanged employees are never borrowed');
    }
    for(const move of moves)counts[move.fromCompanyId]--;
    for(const move of moves){counts[move.companyId]++;placements[move.employeeId]=move.companyId;touches[move.employeeId]++;}
    for(const c of model.companies)assert.ok(counts[c.id]>=0&&counts[c.id]<=c.capacity,`${c.name}: capacity preserved after every atomic action`);
  }
  assert.deepEqual(placements,plan.assignments);
  return touches;
}

function verifyChains(model,plan,actions,expectedLengths,expectedMembers) {
  const chains=new Map();
  for(const action of actions.filter(a=>a.type==='swapEmployees')) {
    assert.ok(action.chainId,'swap has a chain identifier');
    if(!chains.has(action.chainId))chains.set(action.chainId,[]);
    chains.get(action.chainId).push(action);
  }
  assert.deepEqual([...chains.values()].map(a=>a.length).sort((a,b)=>a-b),expectedLengths);
  assert.deepEqual([...chains.values()].map(a=>a[0].chainMemberCount).sort((a,b)=>a-b),expectedMembers);
  for(const chain of chains.values())for(const [index,action] of chain.entries()) {
    assert.equal(action.chainStep,index+1);
    assert.equal(action.chainLength,chain.length);
    assert.equal(action.chainMoves.length,action.chainMemberCount);
    assert.equal(new Set(action.chainMoves.map(m=>m.employeeId)).size,action.chainMemberCount);
    for(const move of action.chainMoves) {
      assert.equal(move.fromCompanyId,model.employeeById[move.employeeId].companyId);
      assert.equal(move.companyId,plan.assignments[move.employeeId]);
    }
  }
}

test('Hegav final teams require five swaps, grouped into two chains with nobody moved more than twice',()=>{
  const raw=JSON.parse(fs.readFileSync(new URL('../public/data/runs/hegav-2026-11-04.json',import.meta.url)));
  const model=normalizeSnapshot(raw),plan=getDefaultPlan(model);
  // Freeze the intended final teams: this exercises executable sequencing,
  // independently of which teams updated traits/prices make most profitable.
  const finalCompanies={
    'Edna Powlowski-McCullough':'Scorched Mining AS','Clifton Hane':'Steel Armstrong',
    'Stacy-Ann Bennett':'Deepground Mining','Leigh Nikolaus':'Metalwork Industries',
    'Ervin Klocko':'Metalwork Industries','Vicente Oliveira':'FSchmidt AS','Patty Conn-Kovacek':'FSchmidt AS',
  };
  for(const [name,companyName] of Object.entries(finalCompanies)) {
    const employee=model.employees.find(e=>e.name===name),company=model.companies.find(c=>c.name===companyName);
    plan.assignments[employee.id]=company.id;
  }
  const movers=model.employees.filter(e=>plan.assignments[e.id]!==e.companyId);
  assert.equal(movers.length,7);
  const shortest=shortestSwapCount(movers.map(e=>e.companyId),movers.map(e=>plan.assignments[e.id]));
  assert.equal(shortest,5);
  const actions=employeeTransferActions(model,plan,evaluatePlan(model,plan));
  assert.equal(actions.length,shortest);
  assert.ok(actions.every(a=>a.type==='swapEmployees'));
  const touches=verifySequence(model,plan,actions);
  assert.equal(Math.max(...Object.values(touches)),2);
  assert.equal(Object.values(touches).filter(n=>n>1).length,3);
  verifyChains(model,plan,actions,[2,3],[3,4]);
});

function synthetic(edges,{spareCompany=null}={}) {
  const companyIds=[...new Set(edges.flatMap(e=>e))];
  return {
    observedAt:'2026-11-04T00:00:00Z',player:{_id:'owner',country:'US',skills:{management:{total:0}}},
    countries:[{_id:'US',taxes:{income:0}}],regions:{home:{_id:'home',country:'US',initialCountry:'US'}},
    config:{items:{iron:{code:'iron',type:'raw',productionPoints:1}}},prices:{iron:1},
    companies:companyIds.map(companyId=>{
      const employees=edges.flatMap(([from],i)=>from!==companyId?[]:[{
        _id:`e${i}`,name:`Employee ${i}`,nationality:'US',gender:'female',traits:[],base:{production:4,responsibility:2},wage:0,
        estimate:{production:1.11,wage:0},breakdown:{production:{base:4,contributions:[]},responsibility:{base:2,contributions:[]}},
        happinessBreakdown:{base:50,value:56,contributions:[{reason:'responsibility',delta:6}],quitChance:0},
        productionBonus:{contributions:[{source:'management',percent:0},{source:'coreRegion',percent:5},{source:'happiness',percent:6}]},
      }]);
      return {_id:companyId,name:companyId,region:'home',itemCode:'iron',roster:{hourly:{cap:employees.length+(companyId===spareCompany?1:0)},employees}};
    }),
  };
}

test('cycle decomposition avoids the former greedy four-swap route when three swaps suffice',()=>{
  // The previous greedy order merged a triangle and reciprocal pair, costing
  // four swaps. They can be completed independently in two plus one swaps.
  const edges=[['A','B'],['B','D'],['B','C'],['C','A'],['D','B']];
  const model=normalizeSnapshot(synthetic(edges)),plan=getDefaultPlan(model);
  edges.forEach(([,to],i)=>plan.assignments[`e${i}`]=to);
  assert.equal(model.validation.lockedCompanies,0);
  const actions=employeeTransferActions(model,plan);
  assert.equal(actions.length,shortestSwapCount(edges.map(([from])=>from),edges.map(([,to])=>to)));
  assert.equal(actions.length,3);
  const touches=verifySequence(model,plan,actions);
  assert.equal(Math.max(...Object.values(touches)),2);
  verifyChains(model,plan,actions,[1,2],[2,3]);
  const result=evaluatePlan(model,plan,{specializationGrowth:false});
  assert.ok(result.employeeRows.every(e=>e.happiness===56),'chain intermediates add no generic move penalty');
  assert.ok(result.employeeRows.every(e=>e.minimumHappiness===56));
});

test('a spare destination and an independent full-company cycle remain executable together',()=>{
  const edges=[['A','B'],['C','D'],['D','C']];
  const model=normalizeSnapshot(synthetic(edges,{spareCompany:'B'})),plan=getDefaultPlan(model);
  edges.forEach(([,to],i)=>plan.assignments[`e${i}`]=to);
  const actions=employeeTransferActions(model,plan);
  assert.ok(actions.some(a=>a.type==='moveEmployee'));
  assert.ok(actions.some(a=>a.type==='swapEmployees'));
  verifySequence(model,plan,actions);
});

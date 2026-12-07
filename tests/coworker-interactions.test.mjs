import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeSnapshot,getDefaultPlan,evaluatePlan,optimizeProduction} from '../src/engine.mjs';

function employee(name,nationality='US',gender='female',traits=[],pp=1.11,flat=[],bonuses=[]) {
  return {_id:name,name,nationality,gender,traits:traits.map(code=>({code})),base:{production:4,responsibility:2},wage:0,
    estimate:{production:pp,wage:0},breakdown:{production:{base:4,trained:0,contributions:flat},responsibility:{base:2,trained:0,contributions:[]}},
    happinessBreakdown:{base:50,value:56,contributions:[{reason:'responsibility',delta:6}],quitChance:0},
    productionBonus:{contributions:[{source:'management',percent:0},{source:'coreRegion',percent:5},{source:'happiness',percent:6},...bonuses]}};
}
function snapshot(a,b) {
  return {observedAt:'2026-11-04T00:00:00Z',player:{_id:'owner',country:'US',skills:{management:{total:0}}},
    config:{items:{iron:{code:'iron',type:'raw',productionPoints:1}},company:{changeItemCost:5}},prices:{iron:1,concrete:2},
    countries:[{_id:'US',taxes:{income:0}}],regions:{home:{_id:'home',country:'US',initialCountry:'US'}},
    companies:[a,b].map((employees,i)=>({_id:`company${i}`,name:`Company ${i}`,itemCode:'iron',region:'home',roster:{hourly:{cap:3},employees}}))};
}
const options={allowProducts:false,allowCompanyMoves:false};
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} vs ${b}`);
function swap(raw,first,second) {
  const plan=getDefaultPlan(raw);
  [plan.assignments[first],plan.assignments[second]]=[plan.assignments[second],plan.assignments[first]];
  return evaluatePlan(raw,plan,options);
}
function cosmopolitanFixture() {
  return snapshot([
    employee('Cosmopolitan','US','female',['cosmopolitan'],1.67,[{code:'cosmopolitan',delta:2}]),
    employee('Victor','US','male'),employee('Brazilian','BR'),
  ],[employee('Becky','US'),employee('Canadian','CA'),employee('American','US','male')]);
}

test('nonmoving Cosmopolitan is recomputed when a swap adds or removes a foreign nationality',()=>{
  const raw=cosmopolitanFixture(),model=normalizeSnapshot(raw);
  assert.equal(model.validation.lockedCompanies,0);
  const baseline=evaluatePlan(model).employeeRows.find(e=>e.name==='Cosmopolitan');
  assert.equal(baseline.productionStat,6);
  const added=swap(model,'Victor','Canadian').employeeRows.find(e=>e.name==='Cosmopolitan');
  assert.equal(added.transferred,false);
  assert.equal(added.productionStat,8);
  close(added.ppHour,2.22);
  close(added.happiness,56);
  const removed=swap(model,'Brazilian','Becky').employeeRows.find(e=>e.name==='Cosmopolitan');
  assert.equal(removed.productionStat,4);
  close(removed.ppHour,1.11);
});

test('the Cosmopolitan model counts distinct foreign nationalities, excluding duplicates and own nationality',()=>{
  // This records the planner's stated assumption; it is not independent proof
  // of unobserved duplicate-nationality mechanics on the live game server.
  const raw=cosmopolitanFixture();raw.companies[0].roster.employees[2].nationality='CA';
  const result=swap(raw,'Victor','Canadian');
  const observer=result.employeeRows.find(e=>e.name==='Cosmopolitan');
  assert.equal(observer.productionStat,6,'two Canadian coworkers contribute one nationality bonus');
  close(observer.ppHour,1.665);
  const sameNationality=swap(cosmopolitanFixture(),'Victor','Becky').employeeRows.find(e=>e.name==='Cosmopolitan');
  assert.equal(sameNationality.productionStat,6,'replacing one US coworker with another changes no nationality bonus');
  close(sameNationality.happiness,56);
});

function genderFixture() {
  return snapshot([
    employee('Edna','US','female',['girlPower'],1.26,[],[{source:'girlPower',percent:15}]),
    employee('Sarah'),employee('Victor','US','male'),
  ],[
    employee('Brother','US','male',['bandOfBrothers']),employee('Becky'),employee('Resident'),
  ]);
}

test('Victor to Becky swap updates nonmoving gender-trait coworkers in both companies',()=>{
  const raw=genderFixture(),model=normalizeSnapshot(raw);
  assert.equal(model.validation.lockedCompanies,0);
  const result=swap(model,'Victor','Becky');
  const edna=result.employeeRows.find(e=>e.name==='Edna'),brother=result.employeeRows.find(e=>e.name==='Brother');
  assert.equal(edna.transferred,false);
  assert.equal(brother.transferred,false);
  close(edna.bonusPercent,41);
  close(edna.ppHour,1.41);
  close(brother.bonusPercent,26);
  close(brother.ppHour,1.26);
  close(edna.happiness,56);
  for(const name of ['Victor','Becky'])close(result.employeeRows.find(e=>e.name===name).happiness,56);
});

test('free swaps can improve nonmoving coworkers without reducing the two movers output',()=>{
  const raw=genderFixture(),baseline=evaluatePlan(raw),result=swap(raw,'Victor','Becky');
  // Two stationary coworkers gain .15 PP/h each, with no flat transfer loss:
  // .30 PP/h * 24 * 7 at one gold per PP = 50.4 gold.
  for(const name of ['Victor','Becky'])close(result.employeeRows.find(e=>e.name===name).ppHour,1.11);
  close(result.averageProfitPerDay-baseline.averageProfitPerDay,7.2);
  close(result.horizonProfit-baseline.horizonProfit,50.4);
  const optimized=optimizeProduction(raw,options);
  assert.ok(optimized.netGainOverHorizon>=50.4-1e-8);
});

test('a mutual Nemesis pair loses 15 points per holder until separated, and unrelated workers keep their output',()=>{
  const pair = ['Maureen','Clifton'].map((name,i) => {
    const worker = employee(name,'US','male',['nemesis'],.96,[],[{source:'nemesis',percent:-15}]);
    worker.traits[0].arg = ['Clifton','Maureen'][i];
    return worker;
  });
  const third = employee('Another Nemesis','US','female',['nemesis']);
  third.traits[0].arg = 'An employee outside this roster';
  const model = normalizeSnapshot(snapshot([...pair,third],[employee('Other')]));
  assert.equal(model.validation.lockedCompanies,0);
  const baseline = evaluatePlan(model);
  assert.deepEqual(baseline.employeeRows.map(e => e.nemesisPenalty),[-15,-15,0,0]);
  close(baseline.employeeRows[0].ppHour,.96);
  const separated = swap(model,'Clifton','Other');
  assert.ok(separated.valid);
  assert.ok(separated.employeeRows.every(e => e.nemesisPenalty === 0));
  close(separated.averageProfitPerDay-baseline.averageProfitPerDay,7.2);
  const result = optimizeProduction(model,options);
  assert.notEqual(result.plan.assignments.Maureen,result.plan.assignments.Clifton);
  close(result.netGainOverHorizon,50.4);
});

test('a directed Nemesis penalizes the holder on joining its target and a missing target preserves the quote',()=>{
  const holder = employee('Holder','US','female',['nemesis']);
  holder.traits[0].arg = 'Target';
  const model = normalizeSnapshot(snapshot([holder,employee('Other')],[employee('Target')]));
  const together = swap(model,'Other','Target');
  assert.ok(together.valid);
  assert.equal(together.employeeRows.find(e => e.name === 'Holder').nemesisPenalty,-15);
  assert.equal(together.employeeRows.find(e => e.name === 'Target').nemesisPenalty,0);
  const unresolved = employee('Unresolved','US','female',['nemesis'],.96,[],[{source:'nemesis',percent:-15}]);
  const incomplete = normalizeSnapshot(snapshot([unresolved],[]));
  assert.match(incomplete.companies[0].locks.join(' '),/unidentified Nemesis/);
  close(evaluatePlan(incomplete).employeeRows[0].ppHour,.96);
});

test('Band of Brothers counts other men in the assigned company and caps at 30 across roster formats',()=>{
  for (const modern of [true,false]) {
    for (const count of [0,1,2,3]) {
      const expected = 15 * Math.min(count,2);
      const quoted = modern ? expected : 15 * count;
      const holder = employee('Brother','US','male',['bandOfBrothers']);
      const others = Array.from({length:count},(_,i) => employee('Coworker '+i,'US','male'));
      holder.productionBonus.contributions.push({source:'bandOfBrothers',percent:quoted});
      if (!modern) {
        holder.happinessBreakdown = {base:50,value:50,contributions:[],quitChance:0};
        holder.productionBonus.contributions = holder.productionBonus.contributions.filter(x => x.source !== 'happiness');
      }
      const base = modern ? 1.11 : 1.05;
      holder.estimate.production = base + quoted / 100;
      const raw = snapshot([holder,...others],[employee('Man elsewhere','US','male')]);
      raw.companies[0].roster.hourly.cap = 4;
      const model = normalizeSnapshot(raw);
      const row = evaluatePlan(model).employeeRows.find(e => e.name === 'Brother');
      assert.equal(model.validation.lockedCompanies,0);
      assert.equal(row.bandOfBrothersBonus,expected);
      close(row.ppHour,base+expected/100);
    }
  }
});

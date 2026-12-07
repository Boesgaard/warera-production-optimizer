import test from 'node:test';
import assert from 'node:assert/strict';
import {rankSoloScenarios,remainingTrainingPoints,trainingPointDays} from '../src/training-value.mjs';

const employees = [
  {id:'trainee',potential:1,potentialMax:10},{id:'veteran',potential:7,potentialMax:7},
  {id:'unspecified',potentialMax:4},
];
const model = {employeeById:Object.fromEntries(employees.map(e=>[e.id,e]))};
const comparison = {horizonDays:7,scenarios:[
  {dismissedIds:['trainee'],gainOverKeepAll:9,eligibleNow:true},
  {dismissedIds:['veteran'],gainOverKeepAll:5,eligibleNow:true},
]};

test('a remaining training point starts earning after the training day and stops at the comparison horizon',()=>{
  assert.equal(remainingTrainingPoints(employees[0]),9);
  assert.equal(remainingTrainingPoints(employees[1]),0);
  assert.equal(remainingTrainingPoints(employees[2]),null);
  assert.equal(trainingPointDays(9,1),0);
  assert.equal(trainingPointDays(0,7),0);
  assert.equal(trainingPointDays(9,7),21);
  assert.equal(trainingPointDays(2,7),11);
  assert.equal(trainingPointDays(9,14),81);
});

test('training value can reverse the preferred dismissal without changing modeled cash',()=>{
  const cash=rankSoloScenarios(comparison,model,0);
  const priced=rankSoloScenarios(cash,model,.25);
  assert.deepEqual(cash.best.dismissedIds,['trainee']);
  assert.deepEqual(priced.best.dismissedIds,['veteran']);
  assert.deepEqual(priced.cashBest.dismissedIds,['trainee']);
  const trainee=priced.scenarios.find(s=>s.dismissedIds[0]==='trainee');
  assert.equal(trainee.adjustedGain,3.75);
  assert.equal(trainee.trainingCost,5.25);
  assert.equal(trainee.gainOverKeepAll,9);
  assert.equal(trainee.breakEvenTrainingValue,9/21);
  assert.deepEqual(rankSoloScenarios(priced,model,0).best.dismissedIds,['trainee']);
  assert.equal(comparison.scenarios[0].trainingCost,undefined);
});

test('blocked, protected and unpriced dismissals cannot displace the actionable best or keeping everyone',()=>{
  const cases={horizonDays:7,scenarios:[
    {dismissedIds:['trainee'],gainOverKeepAll:100,eligibleNow:false},
    {dismissedIds:['unspecified'],gainOverKeepAll:10,eligibleNow:true},
    {dismissedIds:['veteran'],gainOverKeepAll:20,eligibleNow:true},
  ]};
  const result=rankSoloScenarios(cases,model,.25,['veteran']);
  assert.equal(result.best,null);
  assert.deepEqual(result.cashBest.dismissedIds,['unspecified']);
  assert.ok(result.scenarios.every(s=>s.rank===null));
  assert.equal(rankSoloScenarios({horizonDays:7,scenarios:[{dismissedIds:[],gainOverKeepAll:-1}]},model,.25).best,null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {normalizeSnapshot,evaluatePlan,getDefaultPlan} from '../src/engine.mjs';
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} vs ${b}`);

test('2 November API roster reconciles with responsibility adding happiness and full tax losses',()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('./fixtures/modern-steel-roster.json',import.meta.url)));
 const model=normalizeSnapshot(raw), result=evaluatePlan(model);
 assert.equal(model.validation.lockedCompanies,0);
 assert.equal(model.validation.withinRounding,3);
 assert.ok(model.validation.maxError<=.005);
 const expected={'Sarah Mertz':55,'Edna Powlowski-McCullough':58,'Victor Stanton':61};
 for(const e of result.employeeRows)assert.equal(e.happiness,expected[e.name]);
 // Horizon values use the reconstructed formula, not only the saved API quote.
 const noTax=evaluatePlan(model,getDefaultPlan(model),{taxOverridePct:0});
 const expectedTaxCost=(6+8+6)/4*.04*24*7*result.companyRows[0].marginPerPP;
 close(noTax.horizonProfit-result.horizonProfit,expectedTaxCost);
});

const employee=(id,company,{foreman=false,effectiveR=2,loyal=false}={})=>({_id:id,name:id,company,nationality:'US',gender:'female',base:{production:4,responsibility:2},traits:[...(foreman?[{code:'foreman'}]:[]),...(loyal?[{code:'loyal'}]:[])],wage:0,estimate:{production:1+(7+3*effectiveR)/100,wage:0},breakdown:{production:{base:4,total:4,contributions:[]},responsibility:{base:2,total:effectiveR,contributions:effectiveR>2?[{code:'foreman',delta:3}]:[]}},happinessBreakdown:{base:50,contributions:[{reason:'responsibility',delta:3*effectiveR}],value:50+3*effectiveR,mitigated:0,quitChance:0},productionBonus:{total:7+3*effectiveR,contributions:[{source:'management',percent:2},{source:'coreRegion',percent:5},{source:'happiness',percent:3*effectiveR}]}});
function modernFactories({loyal=false}={}) {
 return {observedAt:'2026-11-02T00:00:00Z',player:{_id:'owner',country:'US',skills:{management:{total:1}}},regions:{home:{_id:'home',name:'Home',country:'US',initialCountry:'US'}},countries:[{_id:'US',taxes:{income:0}}],config:{items:{iron:{code:'iron',type:'raw',productionPoints:1}}},prices:{iron:1},companies:[{_id:'a',name:'A',region:'home',itemCode:'iron',roster:{hourly:{cap:2},employees:[employee('Foreman','a',{foreman:true,loyal}),employee('Stays','a',{effectiveR:5})]}},{_id:'b',name:'B',region:'home',itemCode:'iron',roster:{hourly:{cap:1},employees:[employee('Moves','b')]}}]};
}

test('free Foreman swaps recompute coworker responsibility without a generic happiness loss',()=>{
 const model=normalizeSnapshot(modernFactories()),plan=getDefaultPlan(model);
 // Isolate responsibility effects from independently tested specialization growth.
 const forecast={specializationGrowth:false};
 assert.equal(model.validation.lockedCompanies,0);
 Object.assign(plan.assignments,{Foreman:'b',Moves:'a'});
 const result=evaluatePlan(model,plan,{...forecast,horizonDays:7});
 const rows=Object.fromEntries(result.employeeRows.map(e=>[e.id,e]));
 assert.equal(rows.Stays.responsibility,2);
 assert.equal(rows.Stays.happiness,56); // Loses former +9 Foreman-derived happiness, no move loss.
 assert.equal(rows.Stays.transferred,false);
 assert.equal(rows.Foreman.happiness,56); // 50 + 3*2; moving itself is free.
 assert.equal(rows.Moves.happiness,56);
 const noPenalty=evaluatePlan(model,plan,{...forecast,horizonDays:7,employeeMoveHappinessPenalty:0});
 close(noPenalty.horizonProfit,result.horizonProfit);
 const fourteen=evaluatePlan(model,plan,{...forecast,horizonDays:14});
 close(fourteen.horizonProfit,result.horizonProfit+noPenalty.profitPerDay*7);
 const expired=evaluatePlan(model,plan,{elapsedHours:168});
 assert.ok(expired.employeeRows.every(e=>e.happiness===56));
});

test('an explicitly requested legacy penalty still respects Loyal without responsibility mitigating twice',()=>{
 const model=normalizeSnapshot(modernFactories({loyal:true})),plan=getDefaultPlan(model);
 Object.assign(plan.assignments,{Foreman:'b',Moves:'a'});
 const result=evaluatePlan(model,plan,{employeeMoveHappinessPenalty:5});
 assert.equal(result.employeeRows.find(e=>e.id==='Foreman').happiness,53.5);
 assert.equal(result.employeeRows.find(e=>e.id==='Moves').happiness,51);
});

function currentTaxRoster(rate=17,otherHappiness=0) {
 const raw=modernFactories();
 raw.observedAt='2026-12-03T12:00:00Z';
 const c=raw.companies[1], e=c.roster.employees[0];
 raw.companies=[c];
 raw.countries=[{_id:'US',taxes:{income:rate}},{_id:'MX',taxes:{income:20}}];
 raw.regions.other={_id:'other',country:'MX',initialCountry:'US'};
 const taxLoss=Math.round(rate**2/60*100)/100;
 const h=e.happinessBreakdown;
 h.contributions.push({reason:'incomeTax',delta:-taxLoss});
 if(otherHappiness) h.contributions.push({reason:'event',delta:otherHappiness});
 h.value=Math.min(100,h.base+6-taxLoss+otherHappiness);
 const bonus=e.productionBonus;
 bonus.contributions.find(x=>x.source==='happiness').percent=h.value-50;
 bonus.total=7+h.value-50;
 e.estimate.production=Math.round((1+bonus.total/100)*100)/100;
 return raw;
}

test('current income-tax losses match the API at 17% and follow the destination or a manual override',()=>{
 const model=normalizeSnapshot(currentTaxRoster());
 assert.equal(model.validation.lockedCompanies,0);
 const base=getDefaultPlan(model);
 close(evaluatePlan(model,base).employeeRows[0].happiness,51.18);
 const override=evaluatePlan(model,base,{taxOverridePct:12,specializationGrowth:false});
 close(override.employeeRows[0].happiness,53.6);
 close(override.employeeRows[0].ppHour,1.106);
 base.regions.b='other';
 const moved=evaluatePlan(model,base,{specializationGrowth:false});
 assert.equal(moved.valid,true);
 close(moved.employeeRows[0].happiness,49.33);
 close(moved.employeeRows[0].ppHour,1.0633);
});

test('a current 0% source and a capped employee keep the quadratic rule when changing country',()=>{
 const model=normalizeSnapshot(currentTaxRoster(0,47));
 assert.equal(model.validation.lockedCompanies,0);
 const base=getDefaultPlan(model);
 const same=evaluatePlan(model,base,{taxOverridePct:10,specializationGrowth:false});
 close(same.employeeRows[0].happiness,100);
 close(same.employeeRows[0].ppHour,1.57);
 base.regions.b='other';
 const moved=evaluatePlan(model,base,{specializationGrowth:false});
 close(moved.employeeRows[0].happiness,96.33);
 close(moved.employeeRows[0].ppHour,1.5333);
});

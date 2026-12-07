'use client';
import React from 'react';
import {Clipboard} from 'lucide-react';

const amount=value=>Number.isFinite(value)?value.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const change=value=>(value>0?'+':'')+amount(value);
function ActionDetail({action,model}) {
  const company=id=>model.companyById[id]?.name||id;
  if(action.type==='swapEmployees') return action.moves.map(move=><p key={move.employeeId}>{model.employeeById[move.employeeId]?.name} · {company(move.fromCompanyId)} → {company(move.companyId)}</p>);
  if(action.type==='moveEmployee') return <p>{company(action.fromCompanyId)} → {company(action.companyId)}</p>;
  if(action.type==='changeProduct') return <p>Collect finished output, then switch production. {action.concreteRequired>0?`Have ${action.concreteRequired} concrete ready.`:'A free production change is available.'}</p>;
  return action.detail?<p>{action.detail}</p>:null;
}

export default function RecommendedPlan({result,model,done,setDone,copyPlan}) {
  const {baseline,proposed,actions,decision}=result;
  const complete=Object.values(done).filter(Boolean).length;
  const days=result.appliedOptions.horizonDays;
  if(!baseline.valid||!proposed.valid) return <div className="notice error">A profit forecast is unavailable. {Array.from(new Set([...(baseline.errors||[]),...(proposed.errors||[])])).join(' ')}</div>;
  const profit=proposed.averageProfitPerDay;
  const dailyGain=profit-baseline.averageProfitPerDay;
  const soloWorker=model.employeeById[decision?.soloEmployeeId];
  const soloCompany=model.companyById[decision?.soloCompanyId];
  const soloRow=soloWorker&&proposed.employeeRows.find(employee=>employee.id===soloWorker.id);
  const retirementDays=soloRow?.retireInDays??soloWorker?.retireInDays;
  const retirementSoon=soloRow?.retirementWithinHorizon||(Number.isFinite(retirementDays)&&retirementDays>=0&&retirementDays<=days);
  const dismissalCount=decision?.dismissedIds?.length||0;
  const isLocked=model.companies.length>0&&model.companies.every(c=>c.locks?.length||result.appliedOptions.lockedCompanyIds.includes(c.id));
  return <section className="recommended-plan">
    <div className="plan-forecast" aria-label="Profit forecast">
      <div><small>Projected operating profit</small><strong>{amount(profit)} <span>G/day</span></strong><p>Current setup earns {amount(baseline.averageProfitPerDay)} G/day.</p></div>
      <div><small>Daily improvement</small><strong>{change(dailyGain)} <span>G/day</span></strong><p>Average before one-time costs.</p></div>
      <div><small>Net gain over {days} days</small><strong>{change(result.netGainOverHorizon)} <span>G</span></strong><p>Includes {amount(proposed.fees)} G in one-time costs.</p></div>
    </div>
    {(soloWorker||dismissalCount>0)&&<div className="staffing-reason"><p>{soloWorker&&soloCompany&&<><b>{soloWorker.name}</b> runs {soloCompany.name} alone to double its engine output. </>}{dismissalCount>0&&<>Compared with the best plan found that keeps everyone, dismissing {dismissalCount===1?'one employee':`${dismissalCount} employees`} gains <b>{change(decision.gainOverKeepAll)} G</b> over {days} days. {decision.trainingCost>0&&<>That leaves <b>{change(decision.adjustedGain)} G</b> after allowing {amount(decision.trainingCost)} G for unused training potential.</>}</>}</p>
      {soloWorker&&retirementSoon&&<p><b>{soloWorker.name}</b> may request retirement {Number.isFinite(retirementDays)&&retirementDays>=0?(retirementDays===0?'today':`in ${retirementDays} ${retirementDays===1?'day':'days'}`):'within this horizon'}. The forecast assumes you keep them through day {days}.</p>}
    </div>}
    <div className="panel steps-panel"><div className="panel-head"><div><h3>Your checklist</h3>{actions.length>0&&<small>{complete} of {actions.length} steps completed</small>}</div><button className="button ghost" onClick={copyPlan}><Clipboard size={15}/>Copy plan</button></div>
      {actions.length? <ol className="recommended-steps">{actions.map((action,i)=><li key={i}><label className={`plan-step ${done[i]?'complete':''}`}>
        <input type="checkbox" aria-label={`Complete step ${i+1}: ${action.title}`} checked={!!done[i]} onChange={event=>{const checked=event.target.checked;setDone(previous=>({...previous,[i]:checked}));}}/>
        <span className="step">{String(i+1).padStart(2,'0')}</span><div><strong>{action.title}</strong><ActionDetail action={action} model={model}/>{action.cost>0&&<span className="cost-tag">{amount(action.cost)} G one-time</span>}</div>
      </label></li>)}</ol>:<p className="empty-inline">{isLocked?'All company setups are fixed. See company checks and plan settings.':'Keep your current setup. The search found no profitable changes under these settings.'}</p>}
    </div>
    <details className="final-companies"><summary>Final company setups</summary><div className="table-scroll">
      <table><thead><tr><th>Company</th><th>Product</th><th>Employees</th><th>Profit / day</th></tr></thead>
      <tbody>{proposed.companyRows.map(row=><tr key={row.id}><td>{model.companyById[row.id]?.name}</td>
        <td>{row.product.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/^./,c=>c.toUpperCase())}</td>
        <td>{row.employeeIds.map(id=>model.employeeById[id]?.name).join(', ')||'No employees'}</td>
        <td>{amount(row.averageProfitPerDay)} G</td></tr>)}</tbody></table>
    </div></details>
  </section>;
}

'use client';
import React from 'react';
import {remainingTrainingPoints} from '../src/training-value.mjs';

export default function PlanSettings({model, options, setOption}) {
  const levels=Object.values(model.config?.upgradesConfig?.automatedEngine?.levels||{}).sort((a,b)=>a.level-b.level);
  function toggleId(key,id) {
    const values=options[key];
    setOption(key,values.includes(id)?values.filter(value=>value!==id):[...values,id]);
  }
  function setLevel(companyId,value) {
    const overrides={...options.engineLevelOverrides};
    if(value==='') delete overrides[companyId];
    else overrides[companyId]=Number(value);
    setOption('engineLevelOverrides',overrides);
  }
  const permission=(key,label)=><label className="setting-check"><input type="checkbox" checked={!!options[key]} onChange={event=>setOption(key,event.target.checked)}/>{label}</label>;
  return <details className="plan-settings">
    <summary>Plan settings</summary>
    <div className="plan-settings-body">
      <div className="plan-fields">
        <label>Planning horizon<select value={options.horizonDays} onChange={event=>setOption('horizonDays',Number(event.target.value))}>{[7,14,30].map(days=><option key={days} value={days}>{days} days</option>)}</select></label>
        <label>Return per unused training point (G/day)<input aria-label="Net daily gold per trained point" type="number" min="0" step="0.05" value={options.trainingValuePerPoint} onChange={event=>setOption('trainingValuePerPoint',Math.max(0,Number(event.target.value)))}/></label>
        <label>Fallback fee per dismissal (G)<input aria-label="Fallback dismissal charge per employee" type="number" min="0" step="0.1" value={options.dismissalFeePerEmployee} onChange={event=>setOption('dismissalFeePerEmployee',Math.max(0,Number(event.target.value)))}/></label>
      </div>
      <p className="setting-note">The training estimate values the points a departing employee could have used over this horizon. The fallback fee applies when WarEra supplies no dismissal quote.</p>
      <div className="plan-permissions">
        {permission('allowProducts','Change products')}{permission('allowEmployeeMoves','Reassign employees')}{permission('allowToolMoves','Reassign tools')}{permission('allowSoloDismissals','Allow dismissals')}{permission('specializationGrowth','Project specialization growth')}{permission('avoidNewQuitRisk','Avoid new quit risk')}{permission('allowCompanyMoves','Consider moving companies home')}{options.allowCompanyMoves&&permission('homeOnly','Home country only')}
      </div>
      <details className="setting-section"><summary>Protect employees from dismissal{options.protectedEmployeeIds.length>0&&` (${options.protectedEmployeeIds.length})`}</summary>
        <div className="setting-checks">{model.employees.map(employee=>{const points=remainingTrainingPoints(employee);return <label className="setting-check" key={employee.id}><input type="checkbox" checked={options.protectedEmployeeIds.includes(employee.id)} onChange={()=>toggleId('protectedEmployeeIds',employee.id)}/><span>{employee.name}{points!==null&&<small>{points} training points left</small>}</span></label>;})}</div>
      </details>
      <details className="setting-section"><summary>Company settings</summary>
        <div className="settings-companies">{model.companies.map(company=>{const reported=company.activeUpgradeLevels?.automatedEngine;return <div key={company.id}>
          <strong>{company.name}</strong>
          {levels.length>0&&<label>Engine level<select aria-label={`Automated engine level for ${company.name}`} value={options.engineLevelOverrides[company.id]??''} onChange={event=>setLevel(company.id,event.target.value)}><option value="">{reported==null?'Use API level':`Use API level (AE${reported})`}</option>{levels.map(level=><option key={level.level} value={level.level}>AE{level.level} · {level.stats?.dailyProd} PP/day</option>)}</select></label>}
          <label className="setting-check"><input type="checkbox" aria-label={`Keep ${company.name} setup`} checked={options.lockedCompanyIds.includes(company.id)} onChange={()=>toggleId('lockedCompanyIds',company.id)}/>Keep setup</label>
        </div>;})}</div>
      </details>
    </div>
  </details>;
}

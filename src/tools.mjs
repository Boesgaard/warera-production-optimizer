export function toolProductionPercent(item,status) {
  for(const value of [item?.skills?.production,status?.rolledPercent,item?.bonusPercent]) {
    if(value!=null && value!=='' && Number.isFinite(Number(value)) && Number(value)>=0) return Number(value);
  }
  return null;
}

// WarEra quotes approximately 500 worked hours for a full-condition hammer.
export function usableToolHours(tool) {
  const maxState=Number(tool?.maxState)>0?Number(tool.maxState):100;
  return tool ? 500 * Math.min(1,Math.max(0,tool.state / maxState)) : 0;
}

export function toolInventorySummary(tools,metadata) {
  const equipped=tools.filter(tool=>tool.originalEmployeeId).length;
  const spare=tools.length-equipped;
  return {total:tools.length,equipped,spare,usable:tools.filter(tool=>tool.optimizable).length,
    broken:tools.filter(tool=>tool.state===0).length,
    conditionUnreported:tools.filter(tool=>tool.durabilityAssumed).length,
    includesSpareStock:Boolean(metadata)||spare>0,source:metadata?.source??(spare?'Entered inventory':null),
    recordedAt:metadata?.recordedAt??null};
}

export function toolInventoryLabel(summary) {
  return summary.includesSpareStock
    ? `${summary.total} tools · ${summary.equipped} equipped · ${summary.spare} spare · ${summary.usable} usable`
    : `${summary.equipped} equipped tools only. Spare inventory has not been supplied.`;
}

export function normalizeToolPool(employees,availableTools=[]) {
  const tools=[],byId=Object.create(null),assignments={},warnings=[];
  const equipmentIds=new Set([...employees.map(e=>e.toolItem),...(availableTools||[])].filter(Boolean).map(t=>t._id||t.id).filter(Boolean));
  let nextId=1;
  function add(raw,employee=null) {
    let id=raw._id||raw.id;
    if(!id) {
      do {id=`spare-${nextId++}`;} while(equipmentIds.has(id));
    }
    if(byId[id]){warnings.push('A repeated tool ID was counted once.');return byId[id];}
    const percent=toolProductionPercent(raw,employee?.toolStatus);
    const hasState=raw.state!=null && raw.state!=='' && Number.isFinite(Number(raw.state));
    const broken=employee?.toolStatus?.isBroken===true;
    const state=broken?0:hasState?Number(raw.state):100;
    const tool={...raw,id,_id:id,code:'tool',skills:{...raw.skills,production:percent},originalEmployeeId:employee?.id??null,
      optimizable:state>0 && percent!==null,source:raw.source||(employee?'API equipped':'manual'),
      durabilityAssumed:!broken && (raw.durabilityAssumed??!hasState),state};
    if(percent===null)warnings.push(`Tool ${id} is missing its production percentage. Its current assignment is preserved.`);
    byId[id]=tool;tools.push(tool);return tool;
  }
  for(const e of employees) {
    const tool=e.toolItem?add(e.toolItem,e):null;
    assignments[e.id]=tool?.originalEmployeeId===e.id?tool.id:null;
  }
  for(const raw of availableTools||[])add(raw);
  return {tools,byId,assignments,warnings};
}

/** Exact one-to-one maximum-weight assignment for a rectangular score matrix.
 * Every employee row receives one column. Callers include empty-tool columns,
 * so equipment can be left unused rather than making an Improviser worse off.
 */
export function maximumWeightAssignment(weights) {
  const rows=weights.length;if(!rows)return [];
  const cols=weights[0].length;
  if(cols<rows||weights.some(row=>row.length!==cols))throw new Error('Invalid tool assignment matrix.');
  const u=Array(rows+1).fill(0),v=Array(cols+1).fill(0),p=Array(cols+1).fill(0),way=Array(cols+1).fill(0);
  for(let i=1;i<=rows;i++) {
    p[0]=i;let j0=0;
    const minv=Array(cols+1).fill(Infinity),used=Array(cols+1).fill(false);
    do {
      used[j0]=true;const i0=p[j0];let delta=Infinity,j1=0;
      for(let j=1;j<=cols;j++)if(!used[j]) {
        const cur=-weights[i0-1][j-1]-u[i0]-v[j];
        if(cur<minv[j]){minv[j]=cur;way[j]=j0;}
        if(minv[j]<delta){delta=minv[j];j1=j;}
      }
      for(let j=0;j<=cols;j++)if(used[j]){u[p[j]]+=delta;v[j]-=delta;}else minv[j]-=delta;
      j0=j1;
    }while(p[j0]!==0);
    do {const j1=way[j0];p[j0]=p[j1];j0=j1;}while(j0!==0);
  }
  const answer=Array(rows).fill(-1);for(let j=1;j<=cols;j++)if(p[j])answer[p[j]-1]=j-1;
  return answer;
}

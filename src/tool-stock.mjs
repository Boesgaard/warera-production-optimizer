import {normalizeToolPool,toolProductionPercent} from './tools.mjs';

const storageKey=id=>'warera.productionTools.v1.'+id;
const itemId=tool=>tool._id||tool.id;
const roll=tool=>toolProductionPercent(tool);

function equippedTools(snapshot) {
  const employees=snapshot.companies.flatMap(company=>(company.roster?.employees??company.employees??[])
    .map(employee=>({...employee,id:employee._id||employee.id})));
  return normalizeToolPool(employees).tools;
}

function inventoryItem(tool,identified) {
  const item={_id:itemId(tool), code:'tool', skills:{production:roll(tool)},
    source:tool.source||'Entered inventory', identified};
  if (Number.isFinite(tool.state)) item.state=tool.state;
  if (Number.isFinite(tool.maxState)) item.maxState=tool.maxState;
  if (tool.durabilityAssumed) item.durabilityAssumed=true;
  return item;
}

export function captureToolStock(snapshot,spares,metadata) {
  if (!metadata) return null;
  const items=new Map();
  for (const spare of spares||[]) items.set(itemId(spare),inventoryItem(spare,spare.identified===true));
  for (const tool of equippedTools(snapshot)) items.set(itemId(tool),inventoryItem(tool,true));
  return {version:1,playerId:snapshot.player._id||snapshot.player.id,
    source:metadata.source,recordedAt:metadata.recordedAt,tools:[...items.values()]};
}

// Manually counted rolls have no WarEra item ID until they appear on a roster.
// Match known IDs first, then consume a single matching spare for each new ID.
export function reconcileToolStock(record,snapshot) {
  if (!record || record.playerId!==(snapshot.player._id||snapshot.player.id)) return null;
  const equipped=equippedTools(snapshot);
  const spares=new Map(record.tools.map(tool=>[itemId(tool),tool]));
  const newlyEquipped=equipped.filter(tool=>!spares.delete(tool.id));
  for (const tool of newlyEquipped) {
    let best=null, smallestDifference=Infinity;
    for (const spare of spares.values()) {
      if (spare.identified || roll(spare)!==roll(tool) || (tool.state>0 && spare.state===0)) continue;
      const difference=spare.durabilityAssumed||spare.state==null ? 101 : Math.abs(spare.state-tool.state);
      if (difference<smallestDifference) {best=spare;smallestDifference=difference;}
    }
    if (best) spares.delete(itemId(best));
  }
  return [...spares.values()];
}

export function readToolStock(storage,playerId) {
  try {
    const record=JSON.parse(storage.getItem(storageKey(playerId)));
    if (record?.version===1 && record.playerId===playerId && Array.isArray(record.tools)
      && record.tools.every(tool=>tool && typeof itemId(tool)==='string' && tool.skills)) return record;
  } catch { /* The saved screenshot remains usable if local storage is unavailable. */ }
  return null;
}

export function writeToolStock(storage,record) {
  storage.setItem(storageKey(record.playerId),JSON.stringify(record));
}

// Entries are extra, unequipped copies. Reject a range instead of inventing
// the distribution of bonus percentages between its endpoints.
export function parseSpareRolls(text) {
  const entries=text.trim().split(/[,;\n]+/).map(x=>x.trim()).filter(Boolean);
  const groups=[];
  let total=0;
  for (const entry of entries) {
    const match=/^\+?(\d+(?:\.\d+)?)\s*%?(?:\s*[x×]\s*(\d+))?$/i.exec(entry);
    if (!match) throw new Error('Use one bonus per entry, such as 40% or 21% × 2. Separate entries with commas or new lines.');
    const percent=Number(match[1]), quantity=Number(match[2]??1);
    if (!Number.isFinite(percent) || !Number.isSafeInteger(quantity) || quantity<1 || total+quantity>10000)
      throw new Error('Use positive whole quantities, up to 10,000 tools per import.');
    total+=quantity;
    groups.push({percent,quantity});
  }
  return groups;
}

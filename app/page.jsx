'use client';
import React, {useEffect, useMemo, useRef, useState} from 'react';
import Link from 'next/link';
import {ArrowUpRight, ArrowRight, Activity, BarChart3, Check, ChevronDown, ChevronRight, CircleHelp, Coins, Download, Factory, FileText, Globe2, Layers3, LockKeyhole, Menu, RefreshCw, Search, ShieldCheck, Sparkles, Users, Wrench, Plus, Trash2, X, Zap} from 'lucide-react';
import OptimizerWorker from '../src/optimizer.worker.mjs?worker';
import {normalizeSnapshot, evaluatePlan, productMargin, planToText} from '../src/engine.mjs';
import {createApiClient} from '../src/api.mjs';
import {toolInventoryLabel,toolProductionPercent} from '../src/tools.mjs';
import {captureToolStock,parseSpareRolls,readToolStock,reconcileToolStock,writeToolStock} from '../src/tool-stock.mjs';
import {DEFAULT_TRAINING_VALUE,remainingTrainingPoints} from '../src/training-value.mjs';
import PlanSettings from './PlanSettings.jsx';
import RecommendedPlan from './RecommendedPlan.jsx';
import {loadSnapshotPlayer, getPlayerIndex, savedRunPaths} from '../src/data.mjs';

const n=(v,d=2)=>Number.isFinite(Number(v))?Number(v).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
const title=(s='')=>s.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_-]/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
const id=x=>typeof x==='string'?x:(x?._id||x?.id||'');
const name=x=>x?.name||x?.username||'Unnamed';
const signed=v=>(v>0?'+':'')+n(v);
function materialBalance(rows, config, prices){
 const balance={};
 for(const row of rows||[]){const item=config?.items?.[row.product];if(!item?.productionPoints)continue;const units=row.totalPPPerDay/item.productionPoints;balance[row.product]=(balance[row.product]||0)+units;for(const [code,quantity] of Object.entries(item.productionNeeds||{}))balance[code]=(balance[code]||0)-units*quantity;}
 const imports=Object.entries(balance).filter(([,q])=>q<-.000001).map(([code,q])=>({code,quantity:-q,cost:-q*(prices?.[code]??0)}));
 return {balance,imports,cost:imports.reduce((sum,x)=>sum+x.cost,0)};
}
const defaultOptions={horizonDays:7,allowProducts:true,allowEmployeeMoves:true,allowToolMoves:true,specializationGrowth:true,allowCompanyMoves:false,homeOnly:false,marketFeePct:0,avoidNewQuitRisk:true,lockedCompanyIds:[],engineLevelOverrides:{},allowSoloDismissals:true,trainingValuePerPoint:DEFAULT_TRAINING_VALUE,protectedEmployeeIds:[],dismissalFeePerEmployee:0};

function Trend({before,after,settled=after,fees,days,series}){
 const w=690,h=220,l=50,r=15,t=16,b=32;
 const cumulative=d=>after*Math.min(d,7)+settled*Math.max(0,d-7)-fees; const vals=series?.length?series.flatMap(p=>[p.baselineGold,p.proposedGold]):[0,before*days,cumulative(days),-fees]; const low=Math.min(...vals), high=Math.max(...vals,1), span=high-low||1;
 const x=d=>l+d/days*(w-l-r), y=v=>t+(high-v)/span*(h-t-b);
 const points=series?.length?series.map(p=>({d:p.day,a:p.proposedGold,b:p.baselineGold})):Array.from({length:days+1},(_,d)=>({d,a:cumulative(d),b:before*d}));
 const path=k=>points.map((p,i)=>`${i?'L':'M'}${x(p.d)},${y(p[k])}`).join(' ');
 return <svg className="trend" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Estimated cumulative operating margin over ${days} days, before and after changes including setup costs`}>
 <defs><linearGradient id="gain-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#ca6338" stopOpacity=".14"/><stop offset="100%" stopColor="#ca6338" stopOpacity="0"/></linearGradient></defs>
 {[0,.25,.5,.75,1].map(i=><g key={i}><line x1={l} x2={w-r} y1={y(low+i*span)} y2={y(low+i*span)} stroke="#e7e7df" strokeDasharray="3 5"/><text x={l-9} y={y(low+i*span)+4} textAnchor="end">{n(low+i*span,0)}</text></g>)}
 <path d={`${path('a')} L${x(days)},${y(low)} L${x(0)},${y(low)}Z`} fill="url(#gain-fill)"/>
 <path d={path('b')} fill="none" stroke="#9ba3a9" strokeWidth="2" strokeDasharray="5 5"/><path d={path('a')} fill="none" stroke="#bd5933" strokeWidth="3"/>
 {[0,Math.round(days/2),days].map(d=><text key={d} x={x(d)} y={h-5} textAnchor="middle">{d===0?'Today':`Day ${d}`}</text>)}
 <circle cx={x(days)} cy={y(points[points.length-1].a)} r="4" fill="#bd5933"/>
 </svg>;
}
function TeamEffects({employee, target, baselineRow, planRow}){
 const format=value=>value<0?`−${Math.abs(value)}%`:value>0?`+${value}%`:'0%';
 function effect(label,key){
  const before=baselineRow?.[key],after=planRow?.[key];
  return <small className="team-effect">{label}
   {Number.isFinite(before)&&<span>Now {format(before)}</span>}
   {Number.isFinite(after)&&<span>Plan {format(after)}</span>}
  </small>;
 }
 return <>
  {employee._traits.has('nemesis')&&(target
   ? effect(`Nemesis · ${target.name}`,'nemesisPenalty')
   : <small>{employee.nemesisTargetId?'Nemesis target outside this roster':'Nemesis target unreported'}</small>)}
  {employee._traits.has('bandOfBrothers')&&effect('Band of Brothers','bandOfBrothersBonus')}
 </>;
}
function Metric({label,value,unit,note,positive=false,icon:Icon=Coins}){return <div className="metric"><div className="metric-label">{label}<Icon size={15}/></div><div className={`metric-value ${positive?'positive':''}`}>{value}<span>{unit}</span></div><div className="metric-note">{note}</div></div>}


function summarizeModelChecks(checks) {
 const counts = new Map();
 const traits = new Set();
 for (const check of checks) {
  counts.set(check.kind, (counts.get(check.kind) || 0) + 1);
  if ((check.kind === 'unknownTrait' || check.kind === 'unresolvedTrait') && check.trait) traits.add(title(check.trait));
 }
 const captions = {
  baselineMismatch: ['production estimate differs', 'production estimates differ'],
  unknownTrait: ['trait needs a formula', 'employee traits need formulas'],
  unresolvedTrait: ['unresolved trait effect', 'unresolved trait effects'],
  missingBreakdown: ['incomplete employee estimate', 'incomplete employee estimates'],
  hiddenTrait: ['employee with a hidden trait', 'employees with hidden traits'],
  paused: ['paused company', 'paused companies'],
 };
 const summary = Object.entries(captions)
  .filter(([kind]) => counts.has(kind))
  .map(([kind, words]) => `${counts.get(kind)} ${words[counts.get(kind) === 1 ? 0 : 1]}`);
 return [...summary, ...traits].join(' · ');
}

function ModelCoverage({companies}) {
 const fixed = companies.filter(company => company.locks.length);
 if (!fixed.length) return null;
 const checksFor = company => company.modelChecks?.length ? company.modelChecks : company.locks.map(title => ({title}));
 const allChecks = fixed.flatMap(checksFor);
 return <section className="scenario-notice model-coverage" aria-label="Model checks">
  <CircleHelp size={20} aria-hidden="true"/>
  <div className="model-coverage-body">
   <h3>{fixed.length} of {companies.length} {companies.length===1?'company setup':'company setups'} kept fixed</h3>
   <p>{summarizeModelChecks(allChecks)}</p>
   {fixed.map(company => {
    const checks = checksFor(company);
    const actions = [...new Set(checks.map(check => check.action).filter(Boolean))];
    return <details key={company.id} className="company-checks">
     <summary><strong>{company.name}</strong><span>{summarizeModelChecks(checks)}</span></summary>
     <ul>{checks.map((check,index) => <li key={index}>
      {check.employeeName && <strong>{check.employeeName} · </strong>}{check.title}
      {Number.isFinite(check.apiPP) && Number.isFinite(check.modeledPP) && <div className="check-values">
       <span>WarEra <b>{n(check.apiPP,3)}</b></span>{Number.isFinite(check.adjustedQuotedPP)&&<span>Updated rules <b>{n(check.adjustedQuotedPP,3)}</b></span>}<span>Model <b>{n(check.modeledPP,3)}</b></span><span>PP/hour</span>
      </div>}
      {check.differences?.map(difference => <div className="check-difference" key={difference}>{difference}</div>)}
     </li>)}</ul>
     {actions.length>0&&<div className="check-actions"><strong>How to resolve</strong>{actions.map(action => <p key={action}>{action}</p>)}</div>}
    </details>;
   })}
  </div>
 </section>;
}

export default function Home(){
 const [index,setIndex]=useState([]),[query,setQuery]=useState(''),[raw,setRaw]=useState(null),[model,setModel]=useState(null),[result,setResult]=useState(null),[options,setOptions]=useState(defaultOptions),[tab,setTab]=useState('plan'),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[token,setToken]=useState(''),[showConnect,setShowConnect]=useState(false),[showSearch,setShowSearch]=useState(false),[liveResults,setLiveResults]=useState([]),[expanded,setExpanded]=useState(null),[employeeFilter,setEmployeeFilter]=useState(''),[prices,setPrices]=useState({}),[menu,setMenu]=useState(false),[done,setDone]=useState({}),[manualPlan,setManualPlan]=useState(null),[spareTools,setSpareTools]=useState([]);
 const [bulkRolls,setBulkRolls]=useState(''),[toolsEdited,setToolsEdited]=useState(false);
 const inputRef=useRef(null), runRef=useRef(0), workerRef=useRef(null);
 useEffect(()=>()=>workerRef.current?.terminate(),[]);
 useEffect(()=>{getPlayerIndex().then(d=>setIndex(Array.isArray(d)?d:(d.players||[]))).catch(()=>setError('The saved roster could not load. You can still connect to the live API.'));},[]);
 const filtered=useMemo(()=>index.filter(p=>`${p.username||p.name} ${p.id||p._id}`.toLowerCase().includes(query.toLowerCase())).slice(0,8),[index,query]);
 const setOption=(key,value)=>{setOptions(o=>({...o,[key]:value}));setNotice('Settings changed. Run the optimizer to update your plan.');};
 async function loadPlayer(player,live=false){
  const serial=++runRef.current;workerRef.current?.terminate();
  setError('');setNotice('');setBusy('Loading companies and employees…');setShowSearch(false);setDone({});
  try {let snapshot;if(live){if(!token)throw new Error('Add your API key to load a live roster.');const client=createApiClient({token,onProgress:p=>setBusy(typeof p==='string'?p:(p.message||'Reading the WarEra API…'))});snapshot=await client.loadPlayer(id(player));}else{snapshot=await loadSnapshotPlayer(id(player));}
   const samePlayer=id(raw?.player)===id(snapshot.player);
   let saved=live&&samePlayer?raw:snapshot;
   if(live&&!samePlayer&&!snapshot.scenarioDefaults&&(savedRunPaths[id(snapshot.player)]||index.some(entry=>id(entry)===id(snapshot.player)))){
    saved=await loadSnapshotPlayer(id(snapshot.player)).catch(()=>null);
   }
   if(serial!==runRef.current)return;
   const defaults=saved?.scenarioDefaults||{};
   let local=null;
   try {local=readToolStock(window.localStorage,id(snapshot.player));} catch { /* Use the bundled inventory when browser storage is disabled. */ }
   const imported=saved&&captureToolStock(saved,saved.availableTools,saved.toolInventory);
   let record=imported && (!local || Date.parse(imported.recordedAt)>Date.parse(local.recordedAt))?imported:local;
   if(live&&samePlayer&&toolsEdited) {
    record=captureToolStock(raw,spareTools,{source:'Entered inventory',recordedAt:new Date().toISOString()});
   }
   const inventory=reconcileToolStock(record,snapshot)??snapshot.availableTools??[];
   const metadata=record?{source:record.source,recordedAt:record.recordedAt}:snapshot.toolInventory;
   snapshot={...snapshot,availableTools:inventory,toolInventory:metadata};
   if(live&&record) {
    // Remember IDs for previously anonymous rolls once WarEra shows their holder.
    try {writeToolStock(window.localStorage,captureToolStock(snapshot,inventory,metadata));}
    catch {setNotice('Tool stock is available for this session. Browser storage is unavailable.');}
   }
   const m=normalizeSnapshot(snapshot);
   const preferences=samePlayer?options:{...defaultOptions,engineLevelOverrides:defaults.engineLevelOverrides||{}};
   const nextOptions={...preferences,engineLevelOverrides:Object.fromEntries(Object.entries(preferences.engineLevelOverrides).filter(([cid])=>m.companyById[cid])),lockedCompanyIds:preferences.lockedCompanyIds.filter(cid=>m.companyById[cid]),protectedEmployeeIds:preferences.protectedEmployeeIds.filter(eid=>m.employeeById[eid])};
   setOptions(nextOptions);
   setSpareTools(m.tools.filter(tool=>!tool.originalEmployeeId));setToolsEdited(false);if(!samePlayer)setBulkRolls('');
   setRaw(snapshot);setModel(m);setResult(null);setManualPlan(null);setPrices({});setQuery(snapshot.player?.username||name(player));setTab('plan');setShowConnect(false);
   await calculateWith(snapshot,nextOptions);
  }catch(e){if(serial!==runRef.current)return;setError(e.message||'Could not load this player.');setBusy('');}
 }
 async function searchLive(){setError('');if(!token){setShowConnect(true);setError('Enter an API key for live name search, or choose a player from the saved US roster.');return;}setBusy('Searching player names…');try{const c=createApiClient({token});const match=query.match(/[a-f0-9]{24}/i);if(match){await loadPlayer({_id:match[0]},true);return;}const r=await c.searchPlayers(query);setLiveResults(Array.isArray(r)?r:r.players||[]);setShowSearch(true);if(!r.length)setNotice('No matching players found. Try a profile link or player ID.');}catch(e){setError(e.message);}finally{setBusy('');}}
 async function runOptimization(){
  if(!raw)return;
  let stock=spareTools;
  let metadata=raw.toolInventory;
  let storageFailed=false;
  if(toolsEdited||bulkRolls.trim()){
   try {
    const groups=parseSpareRolls(bulkRolls);
    const added=groups.flatMap(({percent,quantity})=>Array.from({length:quantity},()=>({
     _id:'entered-'+crypto.randomUUID(),code:'tool',skills:{production:percent},source:'Entered inventory'
    })));
    stock=[...spareTools,...added];
    if(stock.some(tool=>toolProductionPercent(tool)==null))throw new Error('Enter the missing production bonus or remove the unfinished spare tool.');
   }catch(error){setError(error.message);setTab('tools');return;}
   metadata={source:'Entered inventory',recordedAt:new Date().toISOString()};
   try {writeToolStock(window.localStorage,captureToolStock(raw,stock,metadata));} catch {storageFailed=true;}
   setRaw({...raw,availableTools:stock,toolInventory:metadata});
   setSpareTools(stock);setBulkRolls('');setToolsEdited(false);
  }
  await calculateWith({...raw,availableTools:stock,toolInventory:metadata,prices:{...raw.prices,...prices}},options);
  if(storageFailed)setNotice('Your plan includes these tools for this session. Browser storage is unavailable.');
 }
 async function calculateWith(scenario,runOptions){
  const serial=++runRef.current;
  setBusy('Finding your most profitable setup…');setNotice('');setError('');
  try {
   const nextModel=normalizeSnapshot(scenario);
   workerRef.current?.terminate();
   const computed=await new Promise((resolve,reject)=>{
    const worker=new OptimizerWorker();
    workerRef.current=worker;
    worker.onmessage=event=>{
     worker.terminate();
     if(event.data.error)reject(new Error(event.data.error));
     else resolve(event.data.result);
    };
    worker.onerror=()=>{worker.terminate();reject(new Error('The background optimizer failed. Refresh the page and try again.'));};
    worker.postMessage({raw:scenario,options:runOptions});
   });
   if(serial!==runRef.current)return;
   setModel(nextModel);
   setResult({...computed,appliedOptions:structuredClone(runOptions),appliedAvailableTools:structuredClone(scenario.availableTools),appliedPrices:structuredClone(scenario.prices)});
   setManualPlan(null);setDone({});setTab('plan');
  }catch(error){
   if(serial===runRef.current)setError(`Could not complete optimization: ${error.message}`);
  }finally{
   if(serial===runRef.current)setBusy('');
  }
 }
 function exportFile(){
  if(!result)return;
  const modelChecks = model.companies.filter(company => company.locks.length).map(company => ({
   companyId:company.id, companyName:company.name, checks:company.modelChecks||company.locks,
  }));
  const report={player:raw.player?.username,observedAt:raw.observedAt,exportedAt:new Date().toISOString(),modelChecks,options:result.appliedOptions,result:{...result,model:undefined},prices:result.appliedPrices,availableTools:result.appliedAvailableTools,completedSteps:done};
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
  a.download=`warera-${raw.player?.username||'player'}-production-plan.json`;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
 }
 async function copyPlan(){if(!result)return;try{await navigator.clipboard.writeText(planToText({...result,model}));setNotice('Plan copied.');}catch{setNotice('Clipboard access is unavailable. Download your plan instead.');}}

 const editSpareTool=(toolId,patch)=>{setToolsEdited(true);setSpareTools(items=>items.map(tool=>id(tool)===toolId?{...tool,...patch}:tool));setNotice('Tool inventory changed. Select Optimize to save it and update your plan.');};
 const addSpareTool=()=>{setToolsEdited(true);setSpareTools(items=>[...items,{_id:'entered-'+crypto.randomUUID(),code:'tool',skills:{production:null},source:'manual'}]);setNotice('Enter its production bonus, then select Optimize.');};
 const removeSpareTool=toolId=>{setToolsEdited(true);setSpareTools(items=>items.filter(tool=>id(tool)!==toolId));setNotice('Tool inventory changed. Select Optimize to save it and update your plan.');};

 const manualEvaluation=useMemo(()=>manualPlan&&model&&result?evaluatePlan(model,manualPlan,result.appliedOptions):null,[manualPlan,model,result]);
 const baseline=result?.baseline, proposed=result?.proposed; const analysisDays=result?.appliedOptions?.horizonDays||options.horizonDays;
 const totals=x=>x?.totals||x||{};
 const bt=totals(baseline), pt=totals(proposed);
 const bNet=bt.averageProfitPerDay??bt.profitPerDay??bt.profitDay??bt.netGoldPerDay??bt.netPerDay??bt.dailyProfit??0,pNet=pt.averageProfitPerDay??pt.profitPerDay??pt.profitDay??pt.netGoldPerDay??pt.netPerDay??pt.dailyProfit??0;
 const fee=pt.fees??pt.setupCost??pt.oneTimeCost??result?.oneTimeCost??result?.setupCost??0;
 const concreteNeeded=pt.productChangeConcrete||0;
 const gain=result?.netGainOverHorizon??0;
 const actions=result?.actions||[]; const series=result?.series;
 const companies=model?.companies||[];
 const employees=model?.employees||[];
 const tools=model?.tools||[];
 const holderName=employeeId=>employees.find(e=>id(e)===employeeId)?.name||'Spare inventory';
 const proposedToolHolder=tool=>{if(!result)return tool.originalEmployeeId;return Object.entries(result.plan.toolAssignments||{}).find(([eid,tid])=>tid===id(tool)&&!result.plan.dismissedIds?.includes(eid))?.[0]||null;};
 const plannedHolders=(proposed?.employeeRows||[]).map(row=>({row,
  before:model.toolById[model.baseToolAssignments[row.id]],after:model.toolById[result.plan.toolAssignments[row.id]]}))
  .sort((a,b)=>(b.after?.state>0?b.after.skills.production:0)-(a.after?.state>0?a.after.skills.production:0)||a.row.name.localeCompare(b.row.name));
 const stockSummary=model?.toolInventory;
 const stockTime=stockSummary?.recordedAt?new Date(stockSummary.recordedAt).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'Europe/Copenhagen'}):'';
 const companyRows=proposed?.companyRows||[];
 const fromRows=baseline?.companyRows||[]; const supply=materialBalance(companyRows,raw?.config,result?.appliedPrices||raw?.prices);
 const count=employees.length||companies.reduce((s,c)=>s+(c.roster?.employees?.length||0),0);
 const observed=raw?.observedAt?new Date(raw.observedAt).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'Europe/Copenhagen'}):'';
 const proposedPP=pt.productionPerHour??pt.ppHour??pt.hourlyProduction??0;
 const nav=[['plan',Layers3,'Optimization plan'],['overview',BarChart3,'Overview'],['workforce',Users,'Your workforce'],['tools',Wrench,'Tools & equipment'],['market',Coins,'Products & prices'],['method',FileText,'How it works']];
 const editPlan=(category,key,value)=>{const plan=structuredClone(manualPlan||result?.plan||result?.proposed?.plan);if(!plan)return;plan[category]??={};plan[category][key]=value;setManualPlan(plan);};
 return <div className="app-shell">
 <aside className={`sidebar ${menu?'open':''}`}><Link className="brand" href="/" aria-label="Production Bureau home"><div className="brand-mark"><Factory size={24}/></div><span>PRODUCTION<br/><b>BUREAU</b></span></Link><div className="sidebar-kicker">WARERA / ECONOMIC INTELLIGENCE</div><nav>{nav.map(([key,Icon,label])=><button key={key} className={tab===key?'selected':''} onClick={()=>{setTab(key);setMenu(false);}}><Icon size={18}/><span>{label}</span>{key==='plan'&&actions.length>0&&<em>{actions.length}</em>}</button>)}</nav><div className="sidebar-note"><ShieldCheck size={20}/><strong>Your strategy. Your control.</strong><p>Read-only analysis. Apply your chosen changes in WarEra.</p><span className="small-tag">API ACCESS ONLY</span></div><div className="sidebar-footer"><span className="signal"/> WORKFORCE ENGINE <span>v0.27</span></div></aside>
 <div className="main-shell"><header className="topbar"><button className="icon-button mobile-menu" onClick={()=>setMenu(!menu)} aria-label="Toggle navigation"><Menu size={20}/></button><div className="breadcrumb">Bureau <ChevronRight size={13}/> <strong>{nav.find(n=>n[0]===tab)?.[2]}</strong></div><button className={`connection ${token?'connected':''}`} onClick={()=>setShowConnect(true)}><span className="signal"/>{token?'API key connected':'Connect live API'}<ChevronDown size={13}/></button></header>
 <main><section className="page-heading"><div><div className="eyebrow"><span/> WORK SMARTER. PRODUCE MORE.</div><h1>{tab==='overview'?'Every employee. In the right place.':tab==='plan'?'Your production plan.':tab==='workforce'?'Know your workforce.':tab==='tools'?'Put your tools to work.':tab==='market'?'Make what pays.': 'The numbers behind the plan.'}</h1><p>{tab==='overview'?'Turn your workforce into a more profitable operation. Built around your people, their traits and the market.':tab==='plan'?(raw?'Apply these steps in order in WarEra.':'Load a player to find their most profitable production setup.'):tab==='workforce'?'Production, personality and placement. The details that make a difference.':tab==='tools'?'Compare who gains the most from each tool across all your companies.':tab==='market'?'Compare the value of production after ingredients. Test your own price assumptions.':'Transparent assumptions, measured inputs and honest limits.'}</p></div>{raw&&<button className="button ghost export" onClick={exportFile} disabled={!result||!!busy}><Download size={16}/>Export plan</button>}</section>
 <section className="player-bar"><div className="search-label"><Search size={19}/><span>Find your player</span></div><div className="search-wrap"><input ref={inputRef} value={query} onFocus={()=>setShowSearch(true)} onChange={e=>{setQuery(e.target.value);setShowSearch(true);setLiveResults([]);}} onKeyDown={e=>{if(e.key==='Escape')setShowSearch(false);if(e.key==='Enter'){if(filtered.length===1)loadPlayer(filtered[0]);else searchLive();}}} placeholder="Your name, player ID or profile link" aria-label="Player name or profile link"/><span className="key-hint">↵</span>{showSearch&&<div className="search-results"><div className="result-heading">{liveResults.length?'LIVE SEARCH RESULTS':'SAVED US ROSTER · 28 OCT 2026'}<button className="icon-button" onClick={()=>setShowSearch(false)} aria-label="Close player results"><X size={14}/></button></div>{(liveResults.length?liveResults:filtered).map(p=><button key={id(p)} onClick={()=>loadPlayer(p,!!liveResults.length)}><div className="avatar small">{(p.username||p.name||'?').slice(0,2).toUpperCase()}</div><span><strong>{p.username||p.name}</strong><small>{p.companyCount??p.companies??'—'} companies · {p.employeeCount??p.employees??'—'} employees</small></span><ArrowUpRight size={15}/></button>)}{!filtered.length&&!liveResults.length&&<p className="empty-small">No saved match. Search live with your API key.</p>}<button className="live-search" onClick={searchLive}><Globe2 size={15}/>Search the live API<ArrowRight size={15}/></button></div>}</div><button className="button primary" onClick={()=>{if(query&&filtered.length===1)loadPlayer(filtered[0]);else if(query)searchLive();else {setShowSearch(true);inputRef.current?.focus();}}} disabled={!!busy}>{busy?<RefreshCw size={16} className="spin"/>:<ArrowRight size={17}/>}Load player</button></section>
 {error&&<div role="alert" className="notice error">{error}<button aria-label="Dismiss error" onClick={()=>setError('')}><X size={15}/></button></div>}
 {busy&&<div className="notice working" role="status"><RefreshCw size={15} className="spin"/>{busy}</div>}
 {notice&&!busy&&<div className="notice" role="status"><Check size={15}/>{notice}<button aria-label="Dismiss notice" onClick={()=>setNotice('')}><X size={15}/></button></div>}
 {!raw&&tab==='method'&&<section className="panel method-card"><h3>Compare complete production setups</h3><p>The app uses read-only WarEra API rosters, current recipes and market prices. It searches employee moves, product changes, tool assignments and optional home relocation, subtracting wages, ingredients and one-time fees. The roster and prices are dated. Load a player to inspect their exact assumptions and model coverage.</p><p>Choose a saved player immediately, or enter your API key to refresh live. Your key stays in memory for this tab. The app cannot change the game.</p></section>}
 {!raw&&tab!=='method'&&<><section className="welcome-grid"><div className="welcome-main"><span className="pill">YOUR NEXT PRODUCTION ADVANTAGE</span><h2>Good people.<br/>Better combinations.</h2><p>A miner in the right company. A xenophobe with compatriots. A product worth the production points. Small changes add up.</p><button className="button dark" onClick={()=>{setShowSearch(true);inputRef.current?.focus();}}>Find my setup <ArrowRight size={16}/></button><div className="welcome-foot"><span><Check size={15}/>No game changes</span><span><Check size={15}/>Real API estimates</span></div></div><div className="blueprint"><div className="blueprint-top">OPTIMIZATION MODEL <span>01 / 03</span></div><div className="diagram-people">{['P','R','L'].map((v,i)=><div key={v}><Users size={22}/><span>{['PRODUCTION','RESPONSIBILITY','LUCK'][i]}</span><b>{v}</b></div>)}</div><div className="diagram-line"><span/><span/><span/></div><div className="diagram-factory"><Factory size={37}/><div><strong>THE RIGHT COMPANY</strong><span>Traits × coworkers × product</span></div><Zap size={21}/></div><div className="diagram-bottom"><div><small>INPUT</small>Employee roster</div><ArrowRight size={18}/><div><small>OUTPUT</small>Actionable profit plan</div></div></div></section><div className="feature-grid">{[[Users,'Team chemistry','Group employees by the traits that work together.'],[Factory,'Product fit','Compare recipes, specialization and market margins.'],[Coins,'Real payback','See the gain after wages, ingredients and switching costs.']].map(([Icon,t,d])=><article key={t}><Icon size={22}/><h3>{t}</h3><p>{d}</p></article>)}</div><section className="saved-roster"><div><h3>Start with the 28 October US census</h3><p>{index.length||124} players. Census from 28 October; Hegav refreshed 3 December. Connect your key to refresh any player live.</p></div><div className="player-chips">{index.filter(p=>['Hegav','DirtyDan','SirBaguette','Grillin'].includes(p.name||p.username)).map(p=><button key={id(p)} onClick={()=>loadPlayer(p)}>{p.username||p.name}<ArrowUpRight size={14}/></button>)}</div></section></>}
 {raw&&<><section className="player-identity"><div className="avatar">{(raw.player?.username||'?').slice(0,2).toUpperCase()}</div><div><h2>{raw.player?.username||'Your operation'}<a href={`https://app.warera.io/user/${id(raw.player)}/companies`} target="_blank" rel="noreferrer" aria-label="Open player companies"><ArrowUpRight size={16}/></a></h2><p>{companies.length} companies <span>·</span> {count} employees <span>·</span> {raw.live?'Live API':'Saved API snapshot'}</p></div><div className="snapshot-status"><span className="small-tag">{raw.live?'LIVE READ':'SNAPSHOT'}</span><small>{observed} Copenhagen</small><button onClick={()=>token?loadPlayer(raw.player,true):setShowConnect(true)} disabled={!!busy}><RefreshCw size={12}/>Refresh live</button></div></section>
 <div className="optimization-controls"><button className="button primary" onClick={runOptimization} disabled={!!busy}><Sparkles size={16}/>Optimize</button>
 <PlanSettings model={model} options={options} setOption={setOption}/></div>
 {tab==='plan'&&stockSummary&&<div className="plan-stock"><Wrench size={15}/><span>{toolInventoryLabel(stockSummary)}</span><button onClick={()=>setTab('tools')}>{stockSummary.includesSpareStock?'View tools':'Add spare tools'}</button></div>}
 {tab==='plan'&&result&&<RecommendedPlan result={result} model={model} done={done} setDone={setDone} copyPlan={copyPlan}/>}
 {tab==='plan'&&companies.some(c=>c.locks.length>0)&&<details className="coverage-details"><summary>Company checks</summary><ModelCoverage companies={companies}/></details>}
 {tab==='method'&&<ModelCoverage companies={companies}/>}

 {tab==='overview'&&result&&<><section className="metrics"><Metric label="CURRENT · AVG. DAILY MARGIN" value={n(bNet)} unit="G" note="Estimated over the selected horizon"/><Metric label="OPTIMIZED · AVG. DAILY MARGIN" value={n(pNet)} unit="G" note={`${signed(pNet-bNet)} G/day potential improvement`} positive icon={ArrowUpRight}/><Metric label={`${analysisDays}-DAY NET IMPROVEMENT`} value={signed(gain)} unit="G" note="After inputs, wages, managers & setup" positive={gain>=0} icon={Activity}/><Metric label="SETUP COST" value={n(fee)} unit="G" note={`${concreteNeeded?`${n(concreteNeeded,0)} concrete included · `:''}${pNet>bNet?`Pays back in ${n(result?.breakEvenDays??fee/(pNet-bNet),1)} days`:'No profitable change identified'}`} icon={Factory}/></section><div className="forecast-chart"><div className="panel chart-panel"><div className="panel-head"><div><span className="overline">THE BIG PICTURE</span><h3>A more productive horizon</h3></div><small>{analysisDays} days</small></div><div className="chart-legend"><span><i className="legend-line proposed"/>Optimized, after setup cost</span><span><i className="legend-line"/>Current setup</span><small>G · cumulative margin</small></div><Trend before={bNet} after={pNet} settled={pt.settledProfitPerDay??pNet} fees={fee} days={analysisDays} series={series}/><div className="chart-footer"><span>Snapshot prices; known temporary effects expire along this curve.</span><strong>{n(proposedPP)} <small>PP / hour</small></strong></div></div></div><section className="production-breakdown"><article><Zap size={18}/><div><small>AUTOMATED ENGINES</small><strong>{n(pt.enginePPPerDay,0)} PP / day</strong><p>Included in the operating margin</p></div></article><article><Users size={18}/><div><small>YOUR MANAGEMENT</small><strong>{raw.player?.skills?.management?.total??'—'} points</strong><p>Current owner bonus included</p></div></article><article><Factory size={18}/><div><small>BEST SELF-WORK DESTINATION</small><strong>{pt.selfWork?.companyName||'—'}</strong><p>{n(pt.selfWork?.goldPerAction)} G / 10 energy · excluded above</p></div></article></section>
 <section className="panel supply-panel"><div className="panel-head"><div><span className="overline">THE SUPPLY CHAIN</span><h3>{supply.imports.length?'This plan needs market ingredients':'Your companies cover their ingredients'}</h3></div><Coins size={18}/></div><div className="supply-body">{concreteNeeded>0&&<p className="supply-total">One-time setup materials: <strong>{n(concreteNeeded,0)} concrete ≈ {n(pt.productChangeValue)} G</strong>. This value is already deducted from setup costs and the net forecast, even if you use concrete from stock.</p>}{supply.imports.length?<><div className="supply-items">{supply.imports.map(x=><div key={x.code}><strong>{title(x.code)}</strong><span>{n(x.quantity)} units / day</span><b>≈ {n(x.cost)} G / day</b></div>)}</div><p className="supply-total">Estimated ingredient purchases <strong>{n(supply.cost)} G / day</strong> <span>plus {n(pt.wagesPerDay)} G/day payroll</span></p><p>You must provide these inputs from stock or buy them. Their estimated cost is already subtracted from profit. The optimizer does not purchase them or guarantee supply at the displayed price.</p></>:<p>At current output, your own factories cover recipe inputs. Collect raw materials before producing finished goods; existing stock is not visible to this app.</p>}<small>Net balance across your factories, at current PP output. Reference prices, not live orderbook quotes. Future production changes may change these quantities.</small></div></section>
<div className="section-heading"><h3>Company by company</h3></div><div className="company-grid">{companies.map(c=>{const cid=id(c),row=companyRows.find(r=>id(r)===cid||r.companyId===cid),old=fromRows.find(r=>id(r)===cid||r.companyId===cid);return <article className="panel company-card" key={cid}><div className="company-top"><div className="factory-icon"><Factory size={21}/></div><div><h4>{name(c)}</h4><small>{title(c.itemCode||c.production?.itemCode||c.product||'Company')}</small></div></div><div className="company-stats"><span>Current · daily avg<strong>{n(old?.averageProfitPerDay??old?.profitPerDay??old?.profitDay??old?.dailyProfit??0)} G/day</strong></span><ArrowRight size={16}/><span>Proposed · daily avg<strong className="positive">{n(row?.averageProfitPerDay??row?.profitPerDay??row?.profitDay??row?.dailyProfit??0)} G/day</strong></span></div><button className="company-details" onClick={()=>setExpanded(expanded===cid?null:cid)}>Inspect proposed setup<ChevronDown size={15}/></button>{expanded===cid&&<div className="company-expanded"><dl><div><dt>Product</dt><dd>{title(row?.itemCode||row?.product||c.itemCode||'—')}</dd></div><div><dt>Production</dt><dd>{n(row?.productionPerHour??row?.ppHour??0)} PP/h</dd></div><div><dt>Employees</dt><dd>{row?.employeeIds?.length??row?.employees?.length??row?.employeeCount??c.roster?.employees?.length??0}</dd></div></dl><div className="roster-names">{(row?.employeeIds||[]).map(eid=><span key={eid}>{model.employeeById[eid]?.name}</span>)}</div><p className="company-margin">{n(row?.marginPerPP,4)} G / PP after ingredients · {n(row?.wagesPerDay)} G/day wages</p>{c.locks?.length>0&&<p className="lock-note">Kept fixed: {c.locks.join(' ')}</p>}<a href={`https://app.warera.io/company/${cid}`} target="_blank" rel="noreferrer">Open in WarEra<ArrowUpRight size={13}/></a></div>}</article>})}</div></>}
 {tab==='workforce'&&manualEvaluation&&<div className={`notice ${manualEvaluation.valid?'':'error'}`}><span>{manualEvaluation.valid?`Workforce preview: ${n(manualEvaluation.averageProfitPerDay)} G/day. Your checklist and exports use the recommended plan.`:`This workforce preview is invalid. ${manualEvaluation.errors.join(' ')} The table shows the recommended figures.`}</span><button onClick={()=>setManualPlan(null)}>Discard preview</button></div>}
 {tab==='workforce'&&<section className="panel workforce-panel"><div className="panel-head"><div><span className="overline">THE PEOPLE BEHIND THE PRODUCTION</span><h3>{count} employees</h3></div><div className="filter-input"><Search size={15}/><input value={employeeFilter} onChange={e=>setEmployeeFilter(e.target.value)} placeholder="Find a name or trait" aria-label="Filter employees"/></div></div><div className="table-scroll"><table><thead><tr><th>EMPLOYEE</th><th>NATIONALITY</th><th>TRAITS</th><th>PRODUCTION</th><th>SPECIALIZATION</th><th>WAGE / H</th><th>HAPPINESS</th><th>COMPANY</th></tr></thead><tbody>{employees.filter(e=>`${e.name} ${JSON.stringify(e.traits)}`.toLowerCase().includes(employeeFilter.toLowerCase())).map(e=>{const eid=id(e),dismissed=result?.plan.dismissedIds?.includes(eid),er=((manualEvaluation?.valid?manualEvaluation:proposed)?.employeeRows||[]).find(r=>id(r)===eid||r.employeeId===eid),h=e.happinessBreakdown?.value??e.happiness??0;return <tr key={eid}><td><strong>{e.name}</strong><small>P{e.base?.production??'—'} · R{e.base?.responsibility??'—'} · L{e.base?.luck??'—'}{er?.luck!=null&&er.luck!==e.base?.luck?` → ${n(er.luck,0)} team luck`:null}</small>{remainingTrainingPoints(e)!==null&&<small>{remainingTrainingPoints(e)} of {e.potentialMax} training points unused</small>}{er?.trainerExtraSessionsPerDay>0&&<small className="training-note">+{er.trainerExtraSessionsPerDay} training sessions/day available</small>}</td><td>{model.countries[id(e.nationality)]?.name||'Unknown'}</td><td><div className="traits">{(e.traits||[]).map((t,i)=><span key={i}>{title(typeof t==='string'?t:t.code)}{t.code==='specialist'&&t.arg?` · ${title(t.arg)}`:''}</span>)}</div><TeamEffects employee={e} target={model.employeeById[e.nemesisTargetId]} baselineRow={baseline?.employeeRows?.find(row=>row.id===eid)} planRow={er}/></td><td>{n(e.baselinePP??e.estimate?.production)} → {dismissed?'0.00':n(er?.productionPerHour??er?.ppHour??e.baselinePP??e.estimate?.production)} <small>PP/h · now → plan</small></td><td>{n(er?.specialization??e.specializations?.[er?.product||e._company?.product]??0,1)}%{er?.projectedSpecialization!=null?` → ${n(er.projectedSpecialization,1)}%`:null}<small>{title(er?.product||e._company?.product||'')} · per-product cap 20%</small></td><td>{n(e.wage,4)} <small>G</small></td><td><div className={`happiness ${h<50?'low':''}`}><span style={{width:Math.min(100,Math.max(0,h))+'%'}}/></div><small>{n(h,0)} now{dismissed?'':` → ${n(er?.happiness??h,0)} plan`}</small>{er?.riskDuringHorizon&&<span className="risk-badge">Quit risk in horizon</span>}</td><td>{companies.find(c=>id(c)===e.companyId)?.name||'—'}{dismissed&&<strong className="dismissed-note">Dismiss in plan</strong>}{result?.plan&&!dismissed&&<select aria-label={`Assign ${e.name} to company`} disabled={!!e._company?.locks?.length||result.appliedOptions.lockedCompanyIds.includes(e.companyId)} value={(manualPlan||result.plan).assignments?.[eid]||e.companyId} onChange={ev=>editPlan('assignments',eid,ev.target.value)}>{companies.map(c=><option disabled={(!!c.locks?.length||result.appliedOptions.lockedCompanyIds.includes(id(c)))&&id(c)!==e.companyId} key={id(c)} value={id(c)}>{name(c)}</option>)}</select>}</td></tr>})}</tbody></table></div><p className="table-note">Trait labels are in-game employee personalities. Change a retained employee’s company to preview their output and profit here.</p></section>}
 {tab==='tools'&&<>
  <section className="panel tool-stock-panel">
   <div className="panel-head"><div><h3>Tool inventory</h3><p>{toolInventoryLabel(stockSummary)}</p></div></div>
   <p>{stockSummary.source ? `${stockSummary.source}${stockTime?' · '+stockTime+' Copenhagen':''}. Live refresh updates the equipped tools. Update the spare stock here after opening or scrapping tools.` : 'The API returns the tools held by employees. Add your spare rolls below to include them in the plan.'}</p>
   <p className="quiet">{stockSummary.broken>0&&`${stockSummary.broken} broken. `}{stockSummary.conditionUnreported>0&&`Condition is unreported for ${stockSummary.conditionUnreported}. The forecast assumes full condition for those copies. `}Tool bonuses last for the remaining condition, estimated at 500 worked hours for a full hammer.</p>
   <label className="bulk-rolls">Add missing spare hammers
    <textarea rows={2} value={bulkRolls} onChange={event=>setBulkRolls(event.target.value)} placeholder="40%, 29%, 21% × 2"/>
   </label>
   <div className="tool-editor-footer"><small>Enter only additional unequipped copies. Separate bonuses with commas or new lines.</small>
    <button className="button ghost" disabled={!!busy||!bulkRolls.trim()} onClick={runOptimization}>Add &amp; optimize</button></div>
  </section>
  {result&&<section className="panel tool-holder-table"><div className="panel-head"><div><h3>Tool assignments</h3></div></div>
   <div className="table-scroll"><table><thead><tr><th>Employee</th><th>Company in plan</th><th>Current</th><th>Recommended</th><th>Tool condition</th></tr></thead>
   <tbody>{plannedHolders.map(({row,before,after})=><tr key={row.id}><td>{row.name}</td><td>{model.companyById[row.companyId].name}</td><td>{before?(before.state===0?'Broken':`+${before.skills.production??'?'}%`):'Empty'}</td>
    <td>{after?(after.state===0?'Broken':`+${after.skills.production??'?'}%`):model.employeeById[row.id]._traits.has('improviser')?'Empty · +25% Improviser':'Empty'}</td><td>{after?(after.durabilityAssumed?'Unreported':`${after.state} / ${after.maxState||100}`):'—'}</td></tr>)}</tbody></table></div>
  </section>}
  <section className="panel tool-inventory">
   <details><summary>Inspect all {tools.length} tools</summary>
   {tools.length?<div className="tool-grid">{tools.map(tool=>{
    const current=tool.originalEmployeeId||null,next=proposedToolHolder(tool),changed=!!result&&current!==next;
    const percent=tool.skills?.production;
    return <article className={`tool-card ${changed?'reassigned':''}`} key={id(tool)}>
     <div className="tool-card-head"><Wrench size={19}/><div><strong>Production tool</strong><small>{current?'API · equipped':tool.source==='manual'?'Entered spare':'Spare inventory'}</small></div><b>{Number.isFinite(percent)?`+${percent}%`:'Bonus unknown'}</b></div>
     <div className="tool-holders"><span><small>NOW</small>{holderName(current)}</span><ArrowRight size={14}/><span><small>{result?'PLAN':'NOT RUN YET'}</small>{result?holderName(next):'Run optimization'}</span></div>
     <div className="tool-card-foot"><span>{tool.state===0?'Broken':tool.durabilityAssumed?'Durability unreported (100 assumed)':Number.isFinite(tool.state)?`${n(tool.state,1)} durability`:'Durability unreported'}</span>{changed&&<span className="small-tag">REASSIGNED</span>}</div>
    </article>;
   })}</div>:<p className="empty-inline">No tools in this roster.</p>}</details>
  </section>
  <section className="panel spare-tools">
   <details><summary>Edit individual spare tools and condition</summary>
   <div className="panel-head"><div><span className="overline">YOUR SPARE INVENTORY</span><h3>Add tools you already own</h3></div><button className="button ghost" onClick={addSpareTool}><Plus size={15}/>Add spare tool</button></div>
   <p className="tool-editor-note">Enter one row per unequipped tool, including tools with the same bonus.</p>
   {spareTools.map((tool,i)=><div className="spare-tool-row" key={id(tool)}>
    <span className="step">{String(i+1).padStart(2,'0')}</span>
    <label>Production bonus<div className="number-unit"><input aria-label={`Spare tool ${i+1} production bonus`} type="number" min="0" step="any" value={toolProductionPercent(tool)??''} onChange={e=>editSpareTool(id(tool),{bonusPercent:undefined,skills:{...tool.skills,production:e.target.value===''?null:Math.max(0,Number(e.target.value))}})}/><span>%</span></div></label>
    <label>Durability<div className="number-unit"><input aria-label={`Spare tool ${i+1} durability`} type="number" min="0" max={tool.maxState||100} step=".1" value={tool.state??100} onChange={e=>editSpareTool(id(tool),{state:Math.max(0,Math.min(tool.maxState||100,Number(e.target.value))),durabilityAssumed:false})}/><span>/ {tool.maxState||100}</span></div></label>
    <button className="icon-button" aria-label={`Remove spare tool ${i+1}`} onClick={()=>removeSpareTool(id(tool))}><Trash2 size={16}/></button>
   </div>)}
   {!spareTools.length&&<p className="empty-inline">No unequipped tools entered yet.</p>}
   <div className="tool-editor-footer"><small>Select Optimize to save these edits for {raw.player.username} on this device.</small></div></details>
  </section>
 </>}
 {tab==='market'&&<><section className="panel market-intro"><div><Coins size={24}/><h3>Price is only half the story.</h3><p>The optimizer values products per production point after subtracting recipe ingredients. Adjust a price below to test market swings. Your changes are local to this analysis.</p></div><label>SALE FEE / TAX ASSUMPTION<div className="number-unit"><input type="number" min="0" max="45" step=".1" value={options.marketFeePct} onChange={e=>setOption('marketFeePct',Number(e.target.value))}/><span>%</span></div><small>Applied to sales value; not a tax on wages.</small></label></section><section className="panel product-ranking"><div className="panel-head"><h3>Best margin per production point</h3><span className="quiet">Before employee traits, wages and managers</span></div><div className="ranking-list">{(model?.products||[]).map(p=>({code:p.code,margin:productMargin({...model,prices:{...raw.prices,...prices}},p.code,options.marketFeePct)})).filter(p=>p.margin!==null).sort((a,b)=>b.margin-a.margin).slice(0,6).map((p,i)=><div key={p.code}><span className="step">{i+1}</span><strong>{title(p.code)}</strong><span>{n(p.margin,4)} <small>G / PP</small></span></div>)}</div></section><section className="panel"><div className="panel-head"><h3>Market price assumptions</h3></div><div className="price-grid">{Object.entries({...raw.prices,concrete:raw.prices?.concrete??null}).filter(([k,v])=>k==='concrete'||(typeof v==='number'&&v>=0&&model.products.some(p=>p.code===k))).map(([code,value])=><label className="price-card" key={code}><span>{title(code)}</span><div className="number-unit"><input type="number" aria-label={`${title(code)} market price`} min="0" step=".0001" value={prices[code]??(typeof value==='number'?Number(value.toFixed(6)):'')} onChange={e=>{setPrices({...prices,[code]:Number(e.target.value)});setNotice('Price edited. Select Optimize to update the plan.');}}/><span>G</span></div><small>{value===null?'No API quote; enter a price':`API price: ${n(value,4)} G`}</small></label>)}</div></section></>}
 {tab==='method'&&<><div className="method-grid"><article className="panel method-card"><span className="overline">WHAT WE MEASURE</span><h3>Profit, not just production.</h3><div className="formula">Product sales − ingredients<br/>− employee wages − manager costs<br/><b>= operating profit</b></div><p>The chosen horizon also subtracts one-time setup costs. Each paid production change consumes five concrete, valued at the selected concrete market price, even when taken from stock. This material value is deducted once; it is not a recurring daily charge. Relocation fees are separate. Prices are estimates, not guaranteed sale proceeds.</p></article><article className="panel method-card"><span className="overline">HOW WE SEARCH</span><h3>Complete teams. Real trade-offs.</h3><p>Every proposed move or swap recalculates the entire team in both companies, including employees who stay put. Sharing a company with a named Nemesis costs the trait holder 15% production. The forecast also includes supported nationality, gender, Mentor and other coworker effects. The search compares products and team placements together, preserves locked companies and checks capacities.</p><p>Transfers between your own companies are free, including direct swaps between full companies, and add no general happiness penalty. Creature of Habit can still reduce production after a transfer, and Veteran depends on time in the same company. Current API rosters add 3 happiness per responsibility point; older rosters retain their original loss-mitigation rule. Loyal still halves applicable happiness losses. Final capacities, locked companies and retention protection still apply.</p><p>This is a search for a better plan, not mathematical proof of the global optimum.</p></article></div><section className="panel methods-list"><div className="panel-head"><h3>Assumptions & coverage</h3><CircleHelp size={18}/></div>{[...(result?.assumptions||[]),...(result?.warnings||[])].map((a,i)=><div key={i}><span className="step">{i+1}</span><p>{typeof a==='string'?a:JSON.stringify(a)}</p></div>)}<div><span className="step">API</span><p>Public read-only player, company, employee, market, country and region endpoints. Your API key remains in this browser session and is forwarded only to the WarEra API through this site. It is not saved.</p></div><div><span className="step">01</span><p>Optimize compares keeping everyone with eligible dismissals, including placements that double engine output through Talks to Machines. It scores staffing changes after dismissal fees and the estimated value of the training points released employees give up. Your training choices and card draws determine the actual return. Trainer grants extra sessions. You apply any company or staffing changes yourself in WarEra.</p></div><div><span className="step">LINK</span><p><a href="https://warera.io/en/articles/v0-27-0bfe36" target="_blank" rel="noreferrer">Official v0.27 mechanics ↗</a> · <a href="https://api2.warera.io/docs" target="_blank" rel="noreferrer">API documentation ↗</a>. Current snapshot formulas were cross-checked against the saved API employee estimates. Counterfactual combinations still include inferred trait rules.</p></div><div><span className="step">02</span><p>A fixed-price operating estimate. Product specialization can grow up to 20% separately for each good; changing goods preserves previous specialization. Storage, available inputs, company funding, future events, vacancies and market liquidity can change realized profit. Review warnings before moving employees.</p></div></section></>}
 {result?.warnings?.length>0&&tab!=='method'&&<button className="assumption-banner" onClick={()=>setTab('method')}><CircleHelp size={17}/><span>{result.warnings.length} model notes to review before making changes</span><ArrowRight size={15}/></button>}
 </>}
 <footer className="main-footer"><span>PRODUCTION BUREAU <span>/</span> WARERA</span><p>Built for better decisions. Nothing changes until you make it happen.</p><button onClick={()=>setTab('method')}>Methodology<ArrowUpRight size={13}/></button></footer>
 </main></div>
 {showConnect&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setShowConnect(false);}}><section role="dialog" aria-modal="true" aria-labelledby="connect-title" className="connect-modal"><button className="icon-button modal-close" onClick={()=>setShowConnect(false)} aria-label="Close API connection"><X size={20}/></button><div className="modal-icon"><LockKeyhole size={24}/></div><div className="overline">FRESH DATA. BETTER DECISIONS.</div><h2 id="connect-title">Connect the WarEra API</h2><p>Use your API key to search any player and load their current companies and employee rosters.</p><label>YOUR API KEY<input type="password" value={token} onChange={e=>setToken(e.target.value.trim())} placeholder="wae_…" autoComplete="off" spellCheck={false}/></label><div className="privacy-note"><ShieldCheck size={17}/><p>Kept in memory for this tab only. No account creation, sign-in to the game or game actions. Requests are limited to read-only endpoints.</p></div><button className="button primary wide" onClick={()=>{setShowConnect(false);setNotice(token?'API key is ready. Choose Refresh live or search a player.':'API key cleared. Saved snapshots remain available.');}}> {token?'Use this key':'Continue with saved data'}<ArrowRight size={16}/></button>{token&&<button className="text-button disconnect" onClick={()=>{setToken('');setShowConnect(false);}}>Clear key</button>}</section></div>}
 </div>;
}

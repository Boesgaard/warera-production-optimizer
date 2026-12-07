import {API_ORIGIN,validateQuery} from '../../../src/api-policy.mjs';
export const dynamic='force-dynamic';
const windows=new Map();
const json=(body,status=200,extra={})=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...extra}});
export async function POST(request){
 const origin=request.headers.get('origin');
 if(origin){try{if(new URL(origin).origin!==new URL(request.url).origin)return json({error:'Cross-origin API access is not supported.'},403);}catch{return json({error:'Invalid request origin.'},403);}}
 const token=(request.headers.get('X-WarEra-Token')||'').trim();
 if(!/^wae_[a-zA-Z0-9_-]{20,200}$/.test(token))return json({error:'A valid WarEra API token is required.'},401);
 if(Number(request.headers.get('content-length'))>4096)return json({error:'Request is too large.'},413);
 let payload;
 try{const body=await request.text();if(body.length>4096)return json({error:'Request is too large.'},413);payload=JSON.parse(body);}catch{return json({error:'Invalid request.'},400);}
 let query;
 try{query=validateQuery(payload?.method,payload?.input??{});}catch{return json({error:'Only the supported production-data queries are permitted.'},400);}
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
 const key=Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,'0')).join('');
 const now=Date.now();
 for(const [hash,w] of windows)if(now-w.start>=60000)windows.delete(hash);
 const rate=windows.get(key)||{start:now,count:0};
 if(rate.count>=150)return json({error:'Please wait before making more requests.',retryAfter:Math.ceil((60000-(now-rate.start))/1000)},429,{'Retry-After':'60'});
 rate.count++;windows.set(key,rate);
 try{
  const url=API_ORIGIN+query.method+'?input='+encodeURIComponent(JSON.stringify(query.input));
  const response=await fetch(url,{headers:{'X-API-Key':token,'Accept':'application/json'},method:'GET',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(25000)});
  if(!response.ok){const retry=Math.min(120,Math.max(2,Number(response.headers.get('retry-after'))||5));return json({error:'WarEra could not complete this read-only request.',...(response.status===429?{retryAfter:retry}:{})},[400,401,403,404,429].includes(response.status)?response.status:502);}
  const result=await response.json();
  if(result?.error||!result?.result||!('data' in result.result))return json({error:'WarEra returned an unsupported response.'},502);
  return json({data:result.result.data,observedAt:new Date().toISOString()});
 }catch{return json({error:'WarEra is unavailable or the request timed out.'},502);}
}

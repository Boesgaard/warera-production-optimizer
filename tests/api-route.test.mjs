import test from 'node:test';
import assert from 'node:assert/strict';
import * as route from '../app/api/warera/route.js';

const id='696d5777fe9d5e4fd70a652e';
const syntheticToken=label=>`wae_${label.padEnd(64,'a')}`;
const request=(payload={method:'user.getUserById',input:{userId:id}},options={})=>new Request('https://optimizer.test/api/warera',{
  method:'POST',
  headers:{'Content-Type':'application/json','X-WarEra-Token':syntheticToken('default'),...(options.headers||{})},
  body:options.body??JSON.stringify(payload),
});
const jsonResponse=(payload,status=200,headers={})=>new Response(JSON.stringify(payload),{status,headers});
async function mockedFetch(implementation,fn){
  const original=globalThis.fetch;
  globalThis.fetch=implementation;
  try{return await fn();}finally{globalThis.fetch=original;}
}
const assertSafeHeaders=response=>{
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(response.headers.get('x-content-type-options'),'nosniff');
};

test('route imports the policy and only exports a POST handler',()=>{
  assert.equal(typeof route.POST,'function');
  assert.equal(route.GET,undefined);
  assert.equal(route.PUT,undefined);
  assert.equal(route.dynamic,'force-dynamic');
});
test('missing/invalid credentials and cross-origin requests never reach WarEra',async()=>{
  await mockedFetch(()=>{throw new Error('Unexpected upstream request');},async()=>{
    for(const token of ['','bad','wae_bad','wae_'+ 'x'.repeat(201)]){
      const response=await route.POST(request(undefined,{headers:{'X-WarEra-Token':token}}));
      assert.equal(response.status,401);assertSafeHeaders(response);
    }
    for(const origin of ['https://evil.invalid','not-an-origin']){
      const response=await route.POST(request(undefined,{headers:{Origin:origin}}));
      assert.equal(response.status,403);assertSafeHeaders(response);
    }
  });
});
test('payload parsing, size checks and procedure policy fail closed',async()=>{
  await mockedFetch(()=>{throw new Error('Unexpected upstream request');},async()=>{
    for(const payload of [null,{method:'employee.fire',input:{employeeId:id}},{method:'company.getById',input:{companyId:id,url:'https://evil.invalid'}},{method:'company.getCompanies',input:{}}]){
      assert.equal((await route.POST(request(payload))).status,400);
    }
    assert.equal((await route.POST(request(undefined,{body:'{broken'}))).status,400);
    assert.equal((await route.POST(request(undefined,{body:' '.repeat(4097)}))).status,413);
    assert.equal((await route.POST(request(undefined,{headers:{'Content-Length':'4097'}}))).status,413);
  });
});
test('valid read is sent as GET to fixed official host with token in upstream header only',async()=>{
  const token=syntheticToken('success');let calls=0;
  await mockedFetch(async(url,options)=>{
    calls++;
    const upstream=new URL(url);
    assert.equal(upstream.origin,'https://api2.warera.io');
    assert.equal(upstream.pathname,'/trpc/user.getUserById');
    assert.deepEqual(JSON.parse(upstream.searchParams.get('input')),{userId:id});
    assert.equal(url.includes(token),false);
    assert.equal(options.headers['X-API-Key'],token);
    assert.equal(options.method,'GET');
    assert.equal(options.redirect,'manual');
    assert.equal(options.body,undefined);
    return jsonResponse({result:{data:{_id:id,username:'Player'}}});
  },async()=>{
    const response=await route.POST(request(undefined,{headers:{'X-WarEra-Token':token,Origin:'https://optimizer.test'}}));
    assert.equal(response.status,200);assertSafeHeaders(response);
    const payload=await response.json();
    assert.equal(payload.data._id,id);
    assert.ok(Number.isFinite(Date.parse(payload.observedAt)));
    assert.equal(JSON.stringify(payload).includes(token),false);
  });
  assert.equal(calls,1);
});
test('upstream failures and malformed envelopes are redacted',async()=>{
  const token=syntheticToken('redaction');
  for(const status of [301,302,307,400,401,403,404,429,500]){
    await mockedFetch(async()=>jsonResponse({error:`secret=${token}`},status,{'retry-after':'3'}),async()=>{
      const response=await route.POST(request(undefined,{headers:{'X-WarEra-Token':token}}));
      assert.equal(response.status,status>=500||status<400?502:status);assertSafeHeaders(response);
      const payload=await response.json();assert.equal(JSON.stringify(payload).includes(token),false);
      if(status===429)assert.equal(payload.retryAfter,3);
    });
  }
  for(const payload of [{error:token},{result:{}},{result:'unexpected'},null]){
    await mockedFetch(async()=>jsonResponse(payload),async()=>{
      const response=await route.POST(request(undefined,{headers:{'X-WarEra-Token':token}}));
      assert.equal(response.status,502);assert.equal((await response.text()).includes(token),false);
    });
  }
  await mockedFetch(async()=>{throw new Error(token);},async()=>{
    const response=await route.POST(request(undefined,{headers:{'X-WarEra-Token':token}}));
    assert.equal(response.status,502);assert.equal((await response.text()).includes(token),false);
  });
});
test('per-token in-process rate guard rejects request 151 and keeps tokens separate',async()=>{
  let upstreamCalls=0;
  await mockedFetch(async()=>{upstreamCalls++;return jsonResponse({result:{data:{}}});},async()=>{
    for(let i=0;i<150;i++)assert.equal((await route.POST(request(undefined,{headers:{'X-WarEra-Token':syntheticToken('rate')}}))).status,200);
    const response=await route.POST(request(undefined,{headers:{'X-WarEra-Token':syntheticToken('rate')}}));
    assert.equal(response.status,429);assertSafeHeaders(response);
    assert.ok((await response.json()).retryAfter>0);
    assert.equal((await route.POST(request(undefined,{headers:{'X-WarEra-Token':syntheticToken('different-rate')}}))).status,200);
  });
  assert.equal(upstreamCalls,151);
});

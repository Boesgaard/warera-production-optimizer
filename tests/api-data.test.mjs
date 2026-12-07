import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {READ_METHODS,validateQuery,parsePlayerId} from '../src/api-policy.mjs';
import {parseSearchUsers,createApiClient} from '../src/api.mjs';

const id='696d5777fe9d5e4fd70a652e';
const companyId='681d1f3d470bf2a14291a1f3';
const token=`wae_${'a'.repeat(64)}`; // Deliberately synthetic test value.
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../public/data');
const read=async p=>JSON.parse(await readFile(path.join(root,p),'utf8'));

test('query policy blocks mutations, unrelated reads and injection parameters',()=>{
  for(const method of ['company.move','employee.fire','employee.transfer','transaction.getPaginatedTransactions','https://evil.invalid','__proto__']) assert.throws(()=>validateQuery(method,{}));
  assert.throws(()=>validateQuery('company.getCompanies',{}));
  assert.throws(()=>validateQuery('company.getCompanies',{userId:id,regionId:id}));
  assert.throws(()=>validateQuery('company.getCompanies',{userId:id,perPage:101}));
  assert.throws(()=>validateQuery('employee.getCompanyRoster',{companyId:'abc'}));
  assert.equal(validateQuery('company.getCompanies',{userId:id,perPage:100}).method,'company.getCompanies');
  assert.equal(READ_METHODS.length,9);
});
test('player input accepts valid profiles but rejects arbitrary URLs',()=>{
  assert.equal(parsePlayerId(`@${id}`),id);
  assert.equal(parsePlayerId(`https://app.warera.io/user/${id}/companies`),id);
  assert.equal(parsePlayerId(`https://evil.invalid/user/${id}`),null);
  assert.equal(parsePlayerId('SirBaguette'),null);
});
test('global search only offers players, not same-named countries or units',()=>{
  const users=parseSearchUsers({users:[{_id:id,username:'Player'}],countries:[{_id:companyId,name:'Not a player'}],results:[{type:'user',data:{_id:companyId,name:'Second'}}]});
  assert.deepEqual(users.map(p=>p.name),['Player','Second']);
});
test('API calls carry token only in header and reject unsafe reads',async()=>{
  let captured;
  const client=createApiClient({token,fetchImpl:async(url,options)=>{captured={url,options};return new Response(JSON.stringify({data:{_id:id,username:'Player'},observedAt:'2026-10-28T12:00:00Z'}),{status:200});}});
  const users=await client.searchPlayers(id);
  assert.equal(users[0].id,id);
  assert.equal(captured.url,'/api/warera');
  assert.equal(captured.options.headers['X-WarEra-Token'],token);
  assert.equal(captured.options.body.includes(token),false);
  await assert.rejects(client.query('employee.fire',{employeeId:id}),/not permitted/);
  client.dispose();
  await assert.rejects(client.query('user.getUserById',{userId:id}),/closed/);
});
test('unsafe upstream errors cannot echo the API token',async()=>{
  const client=createApiClient({token,fetchImpl:async()=>new Response(JSON.stringify({error:token}),{status:403})});
  await assert.rejects(client.searchPlayers(id),error=>!error.message.includes(token)&&/did not accept/.test(error.message));
});
test('live name search hydrates the real API userIds response without other entity groups',async()=>{
  const calls=[];
  const client=createApiClient({token,fetchImpl:async(url,{body})=>{
    const q=JSON.parse(body);calls.push(q);
    const data=q.method==='search.searchAnything'?{userIds:[id,id],countryIds:[companyId],muIds:[],regionIds:[],partyIds:[],allianceIds:[],hasData:true}:{_id:id,username:'Hegav',country:companyId};
    return new Response(JSON.stringify({data}),{status:200});
  }});
  assert.deepEqual(await client.searchPlayers('Hegav'),[{id,name:'Hegav',countryId:companyId}]);
  assert.deepEqual(calls.map(q=>q.method),['search.searchAnything','user.getUserById']);
});
test('live import paginates and includes every company roster',async()=>{
  const calls=[];let page=0;
  const secondCompany='681d1f3d470bf2a14291a1f4';
  const client=createApiClient({token,fetchImpl:async(url,{body})=>{
    const {method,input}=JSON.parse(body);calls.push({method,input});
    let data;
    if(method==='user.getUserById')data={_id:id,username:'Player',country:id};
    if(method==='company.getCompanies')data=++page===1?{items:[companyId],nextCursor:'page-2'}:{items:[secondCompany]};
    if(method==='gameConfig.getGameConfig')data={items:{iron:{}}};
    if(method==='region.getRegionsObject')data={[id]:{_id:id}};
    if(method==='country.getAllCountries')data=[{_id:id}];
    if(method==='itemTrading.getPrices')data={iron:0.1};
    if(method==='company.getById')data={_id:input.companyId,user:id,name:'Company'};
    if(method==='employee.getCompanyRoster')data={employees:[],hourly:{production:0,wageCost:0,cap:1}};
    return new Response(JSON.stringify({data}),{status:200});
  }});
  const bundle=await client.loadPlayer(id);
  assert.equal(bundle.companies.length,2);
  assert.equal(bundle.coverage.completePlayerCompanies,true);
  assert.equal(calls.filter(c=>c.method==='employee.getCompanyRoster').length,2);
  assert.equal(calls.find(c=>c.input.cursor)?.input.cursor,'page-2');
  assert.equal(bundle.live,true);
});
test('saved census is complete per player and contains no credential or private profile fields',async()=>{
  const index=await read('index.json');
  assert.equal(index.players.length,124);
  assert.equal(index.companyCount,812);
  assert.equal(index.employeeCount,1032);
  const ids=new Set();let employees=0;let companies=0;
  for(const player of index.players){
    const raw=await read(`players/${player.id}.json`);
    assert.equal(raw.player._id,player.id);
    assert.equal(raw.companies.length,player.companyCount);
    assert.equal(raw.live,false);
    assert.equal(raw.player.preferences,undefined);
    assert.equal(raw.player.dates,undefined);
    assert.equal(JSON.stringify(raw).includes('wae_'),false);
    for(const company of raw.companies){
      assert.equal(company.user,player.id);companies++;
      for(const e of company.roster.employees){assert.equal(ids.has(e._id),false);ids.add(e._id);employees++;}
    }
  }
  assert.equal(employees,1032);assert.equal(companies,812);
  assert.equal((await readdir(path.join(root,'players'))).length,124);
});

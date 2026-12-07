import {validateQuery, parsePlayerId} from './api-policy.mjs';

const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new DOMException('Import cancelled.', 'AbortError'));
  const aborted = () => {clearTimeout(timer); reject(new DOMException('Import cancelled.', 'AbortError'));};
  const timer = setTimeout(() => {signal?.removeEventListener('abort', aborted); resolve();}, ms);
  signal?.addEventListener('abort', aborted, {once:true});
});

// Accept only objects explicitly identified as users, avoiding countries or MUs
// returned alongside players by the documented global-search procedure.
export function parseSearchUsers(data) {
  const found = new Map();
  const visit = (value, userContext = false) => {
    if (Array.isArray(value)) {value.forEach(item => visit(item, userContext)); return;}
    if (!value || typeof value !== 'object') return;
    const kind = String(value.type || value.entityType || value.entity || '').toLowerCase();
    const user = userContext || kind === 'user' || kind === 'users' || kind === 'player' || typeof value.username === 'string';
    const id = value._id || value.id || value.userId;
    const name = value.username || (user ? value.name || value.label : null);
    if (user && /^[a-f\d]{24}$/i.test(id || '') && typeof name === 'string') found.set(id, {id, name, countryId: typeof value.country === 'string' ? value.country : value.country?._id});
    for (const [key, child] of Object.entries(value)) {
      if (child && typeof child === 'object') visit(child, key === 'users' || key === 'players' || (user && ['items','results','data'].includes(key)));
    }
  };
  visit(data);
  return [...found.values()];
}

export function createApiClient({token, proxyBase = '/api/warera', onProgress = () => {}, signal, fetchImpl = fetch, minInterval = 410} = {}) {
  let secret = String(token || '').trim().replace(/\\_/g, '_');
  if (!/^wae_[a-zA-Z0-9_-]{20,200}$/.test(secret)) throw new Error('Enter a valid WarEra API token. It is used for this session only.');
  let queue = Promise.resolve();
  let lastStart = 0;
  let count = 0;
  let closed = false;
  const receipts = [];
  async function perform(method, input) {
    if (closed) throw new Error('The API session is closed.');
    validateQuery(method, input);
    for (let attempt = 0; attempt < 3; attempt++) {
      await wait(Math.max(0, Math.max(410, minInterval) - (Date.now() - lastStart)), signal);
      lastStart = Date.now();
      const response = await fetchImpl(proxyBase, {
        method:'POST', credentials:'same-origin', cache:'no-store', signal,
        headers:{'Content-Type':'application/json', 'X-WarEra-Token':secret},
        body:JSON.stringify({method,input}),
      });
      let payload;
      try {payload = await response.json();} catch {throw new Error('The API connection returned an unreadable response.');}
      if ((response.status === 429 || response.status >= 500) && attempt < 2) {
        const seconds = Math.min(120, Math.max(2, Number(payload.retryAfter || response.headers.get('Retry-After')) || (attempt + 1) * 5));
        onProgress({phase:'retry', message:`WarEra is busy. Retrying in ${seconds} seconds.`, requests:count});
        await wait(seconds * 1000, signal); continue;
      }
      if (!response.ok || payload.error) {
        // Do not render upstream errors: some services echo request headers.
        const message = response.status === 401 || response.status === 403 ? 'WarEra did not accept this API token. Check its access and try again.' : response.status === 404 ? 'WarEra could not find this player or company.' : response.status === 429 ? 'The API limit was reached. Please wait a minute and try again.' : 'The WarEra API request failed. Saved data remains available.';
        throw new Error(message);
      }
      count++;
      const observedAt = payload.observedAt || new Date().toISOString();
      receipts.push({method, observedAt});
      onProgress({phase:'loading',requests:count,method});
      return payload.data;
    }
  }
  function query(method, input = {}) {
    const result = queue.then(() => perform(method, input));
    queue = result.catch(() => {});
    return result;
  }
  async function searchPlayers(searchText) {
    const id = parsePlayerId(searchText);
    if (id) {
      const user = await query('user.getUserById', {userId:id});
      return [{id:user._id, name:user.username, countryId:user.country}];
    }
    const results = await query('search.searchAnything', {searchText:searchText.trim()});
    // The current endpoint returns ID groups, not populated player objects.
    // Hydrate only its userIds group; never mistake a country or MU for a player.
    if (Array.isArray(results?.userIds)) {
      const users = [];
      for (const userId of [...new Set(results.userIds)].slice(0, 20)) {
        if (!/^[a-f\d]{24}$/i.test(userId || '')) continue;
        const user = await query('user.getUserById', {userId});
        if (user?._id === userId && typeof user.username === 'string') users.push({id:userId,name:user.username,countryId:user.country});
      }
      return users;
    }
    return parseSearchUsers(results);
  }
  async function loadPlayer(userId) {
    const id = parsePlayerId(userId);
    if (!id) throw new Error('A valid player profile or ID is required.');
    const start = new Date().toISOString();
    onProgress({phase:'profile',message:'Loading player and company list…',requests:count});
    const player = await query('user.getUserById', {userId:id});
    if (!player || player._id !== id) throw new Error('The API returned a different player. Import stopped.');
    const companyIds = new Set();
    const cursors = new Set();
    let cursor;
    for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
      const page = await query('company.getCompanies', {userId:id,perPage:100,...(cursor ? {cursor} : {})});
      if (!Array.isArray(page?.items)) throw new Error('WarEra changed its company-list format. Import stopped to prevent an incomplete plan.');
      for (const company of page.items) {
        const companyId = typeof company === 'string' ? company : company?._id;
        if (!/^[a-f\d]{24}$/i.test(companyId || '')) throw new Error('A company ID was missing. Import stopped.');
        companyIds.add(companyId);
      }
      cursor = page.nextCursor;
      if (!cursor) break;
      if (cursors.has(cursor) || pageNumber === 99) throw new Error('Company pagination did not finish. No partial plan has been loaded.');
      cursors.add(cursor);
    }
    const [config, regions, countryData, prices] = await Promise.all([
      query('gameConfig.getGameConfig'), query('region.getRegionsObject'),
      query('country.getAllCountries'), query('itemTrading.getPrices'),
    ]);
    const countries = Array.isArray(countryData) ? countryData : countryData?.items;
    if (!config?.items || !regions || !Array.isArray(countries) || !prices || typeof prices !== 'object') throw new Error('The API reference data is incomplete. Import stopped.');
    const companies = [];
    const employeeIds = new Set();
    for (const companyId of companyIds) {
      onProgress({phase:'companies',message:`Loading workforce ${companies.length + 1} of ${companyIds.size}…`,completed:companies.length,total:companyIds.size,requests:count});
      const company = await query('company.getById', {companyId});
      const owner = typeof company?.user === 'string' ? company.user : company?.user?._id;
      if (company?._id !== companyId || owner !== id) throw new Error('Company ownership changed during import. Refresh before optimizing.');
      const roster = await query('employee.getCompanyRoster', {companyId});
      if (!Array.isArray(roster?.employees) || !roster.hourly) throw new Error('An employee roster is unavailable. No partial plan has been loaded.');
      for (const employee of roster.employees) {
        if (!employee._id || employeeIds.has(employee._id)) throw new Error('An employee moved during import. Refresh before optimizing.');
        employeeIds.add(employee._id);
      }
      companies.push({...company,roster});
    }
    const observedAt = new Date().toISOString();
    onProgress({phase:'complete',message:'Live workforce loaded.',requests:count});
    return {player,companies,config,regions,countries,prices,observedAt,observedFrom:start,source:'live-api',live:true,receipts:[...receipts],coverage:{completePlayerCompanies:true,companyCount:companies.length,employeeCount:employeeIds.size}};
  }
  return {query,searchPlayers,loadPlayer,dispose(){closed = true;secret = '';},get requestCount(){return count;}};
}

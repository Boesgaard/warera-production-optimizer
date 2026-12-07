// Only public, read-only WarEra procedures needed for a production plan.
export const API_ORIGIN = 'https://api2.warera.io/trpc/';
export const READ_METHODS = Object.freeze([
  'search.searchAnything', 'user.getUserById', 'company.getCompanies',
  'company.getById', 'employee.getCompanyRoster', 'gameConfig.getGameConfig',
  'region.getRegionsObject', 'country.getAllCountries', 'itemTrading.getPrices',
]);
const OBJECT_ID = /^[a-f\d]{24}$/i;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export function validateQuery(method, input = {}) {
  if (!READ_METHODS.includes(method)) throw new Error('This API operation is not permitted. Only production-data reads are supported.');
  if (!isObject(input)) throw new Error('API input must be an object.');
  const allowed = {
    'search.searchAnything': ['searchText'], 'user.getUserById': ['userId'],
    'company.getCompanies': ['userId', 'perPage', 'cursor'],
    'company.getById': ['companyId'], 'employee.getCompanyRoster': ['companyId'],
  }[method] || [];
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new Error('Unexpected API parameter.');
  if (method === 'search.searchAnything' && (typeof input.searchText !== 'string' || input.searchText.trim().length < 1 || input.searchText.length > 80)) throw new Error('Enter a player name of 1–80 characters.');
  if (['user.getUserById', 'company.getCompanies'].includes(method) && !OBJECT_ID.test(input.userId || '')) throw new Error('A valid player ID is required.');
  if (['company.getById', 'employee.getCompanyRoster'].includes(method) && !OBJECT_ID.test(input.companyId || '')) throw new Error('A valid company ID is required.');
  if (method === 'company.getCompanies') {
    if (input.perPage != null && (!Number.isInteger(input.perPage) || input.perPage < 1 || input.perPage > 100)) throw new Error('Invalid page size.');
    if (input.cursor != null && (typeof input.cursor !== 'string' || input.cursor.length > 1024)) throw new Error('Invalid pagination cursor.');
  }
  return {method, input: {...input}};
}

export function parsePlayerId(value) {
  const text = String(value || '').trim().replace(/^@/, '');
  if (OBJECT_ID.test(text)) return text.toLowerCase();
  try {
    const url = new URL(text);
    if (url.hostname !== 'app.warera.io') return null;
    const id = url.pathname.match(/^\/user\/([a-f\d]{24})(?:\/|$)/i)?.[1];
    return id ? id.toLowerCase() : null;
  } catch { return null; }
}

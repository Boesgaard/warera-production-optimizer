import {parsePlayerId} from './api-policy.mjs';

let indexPromise;
let referencesPromise;
export const savedRunPaths=Object.freeze({
  '6a0cb2f8d164a1cfbf44e567':'/data/runs/hegav-2026-12-03-2308.json',
});
async function readJson(path, signal) {
  const response = await fetch(path, {signal});
  if (!response.ok) throw new Error('The saved workforce data could not be loaded. Please try again.');
  return response.json();
}
export function getPlayerIndex() {
  if (!indexPromise) indexPromise = readJson('/data/index.json').catch(error => { indexPromise = null; throw error; });
  return indexPromise;
}
export async function searchSnapshotPlayers(query = '') {
  const data = await getPlayerIndex();
  const normalized = query.trim().toLocaleLowerCase();
  const id = parsePlayerId(query);
  return data.players.filter(player => !normalized || player.id === id || player.name.toLocaleLowerCase().includes(normalized));
}
export async function loadSnapshotPlayer(userId, {signal} = {}) {
  const id = parsePlayerId(userId);
  if (!id) throw new Error('Select a player from the saved workforce list.');
  if (savedRunPaths[id]) return readJson(savedRunPaths[id], signal);
  if (!referencesPromise) referencesPromise = readJson('/data/references.json').catch(error => {referencesPromise = null; throw error;});
  const [references, player] = await Promise.all([referencesPromise, readJson(`/data/players/${id}.json`, signal)]);
  return {...references, ...player, source: 'saved-api-snapshot', live: false};
}

export {parsePlayerId};

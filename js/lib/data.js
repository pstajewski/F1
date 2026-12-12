// Data layer: loads the JSON files written by the GitHub Action, with cache-busting
// keyed on meta.data_version so browsers pick up fresh data right after each deploy.

import { setTeamColors } from "./utils.js";

export const store = {
  config: null, meta: null, schedule: null, standings: null,
  drivers: {}, teams: {}, news: { items: [] },
};
const cache = new Map();
let version = String(Date.now());

async function fetchJSON(path, { optional = false, bust = version } = {}) {
  const url = `${path}${path.includes("?") ? "&" : "?"}v=${encodeURIComponent(bust)}`;
  try {
    const r = await fetch(url, { cache: "no-cache" });
    if (!r.ok) throw new Error(`${r.status} ${path}`);
    return await r.json();
  } catch (e) {
    if (optional) return null;
    throw e;
  }
}

export async function getJSON(path, opts = {}) {
  const key = `${path}@${version}`;
  if (!cache.has(key)) cache.set(key, fetchJSON(path, opts));
  return cache.get(key);
}

export async function loadAll() {
  store.meta = await fetchJSON("data/meta.json", { optional: true, bust: Date.now() });
  version = store.meta?.data_version || String(Date.now());
  const [config, schedule, standings, drivers, teams, news] = await Promise.all([
    getJSON("config.json", { optional: true }),
    getJSON("data/schedule.json", { optional: true }),
    getJSON("data/standings.json", { optional: true }),
    getJSON("data/drivers.json", { optional: true }),
    getJSON("data/teams.json", { optional: true }),
    getJSON("data/news.json", { optional: true }),
  ]);
  Object.assign(store, {
    config: config || {},
    schedule: schedule || { races: [], upcoming_season: [] },
    standings: standings || { drivers: [], constructors: [] },
    drivers: drivers?.drivers || {},
    teams: teams?.teams || {},
    news: news || { items: [] },
  });
  const colors = {};
  for (const [id, t] of Object.entries(store.teams)) if (t.color) colors[id] = t.color;
  setTeamColors(colors);
  return store;
}

/** Returns true if the deployed data changed since load (poll every few minutes). */
export async function checkForUpdate() {
  const m = await fetchJSON("data/meta.json", { optional: true, bust: Date.now() });
  return !!(m && m.data_version && m.data_version !== store.meta?.data_version);
}

export const getRace = (round) => getJSON(`data/races/${round}.json`, { optional: true });
export const getTrack = (circuitId) => getJSON(`data/tracks/${circuitId}.json`, { optional: true });

export function allRaces() {
  return [...(store.schedule.races || []), ...(store.schedule.upcoming_season || [])];
}
export function findRace(round, season) {
  return allRaces().find((r) => r.round === Number(round) && (!season || r.season === Number(season)));
}
export function nextRace() {
  const n = store.meta?.next_race;
  if (n) return findRace(n.round, n.season);
  return allRaces().find((r) => r.status !== "completed") || null;
}
export function lastCompleted() {
  return [...(store.schedule.races || [])].reverse().find((r) => r.status === "completed") || null;
}

/** Breaking = priority keyword in title AND published within the window (re-checked client-side). */
export function isBreaking(item) {
  const hrs = store.news.breaking_window_hours || store.config?.news?.breaking_window_hours || 3;
  return !!item.priority && Date.now() - new Date(item.published).getTime() <= hrs * 3600e3;
}

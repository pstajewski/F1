// Reusable UI pieces shared across views.
import { store, getTrack, isBreaking } from "./data.js";
import { esc, fmtDateTime, fmtDay, fmtTime, relTime, msToLap, num, countdownParts, pad, tzShort } from "./utils.js";

/* ───────── track outline ───────── */
export async function trackSVG(circuitId, { cls = "" } = {}) {
  const t = circuitId ? await getTrack(circuitId) : null;
  if (!t?.points?.length) return null;
  const [w, h] = t.viewBox;
  const p = 40;
  const d = "M" + t.points.map(([x, y]) => `${x},${y}`).join("L") + "Z";
  const [sx, sy] = t.points[0];
  return `<svg class="${cls}" viewBox="${-p} ${-p} ${w + 2 * p} ${h + 2 * p}" role="img" aria-label="Track layout">
    <path class="outline" d="${d}"/><path class="line" d="${d}"/><circle class="start" cx="${sx}" cy="${sy}" r="16"/></svg>`;
}
export async function fillTrack(el, circuitId) {
  if (!el) return;
  const svg = await trackSVG(circuitId);
  el.innerHTML = svg ? svg : `<div class="track-ph">Track outline appears once OpenF1 has location data for this circuit</div>`;
}

/* ───────── circuit stats ───────── */
export function circuitStats(race) {
  const c = race.circuit || {};
  const lr = c.lap_record;
  const dist = c.length_km && c.laps ? (c.length_km * c.laps).toFixed(3) : null;
  return `<dl class="stats">
    <div><dt>Length</dt><dd>${c.length_km ? `${c.length_km.toFixed(3)} km` : "—"}</dd></div>
    <div><dt>Laps</dt><dd>${c.laps ?? "—"}${dist ? `<small>${dist} km race distance</small>` : ""}</dd></div>
    <div><dt>Fastest race lap</dt><dd>${lr ? `<span class="num">${esc(lr.time)}</span><small>${esc(lr.driver)} · ${lr.season}</small>` : "—"}</dd></div>
    <div><dt>Active aero zones</dt><dd>${c.overtake_zones ?? "—"}${c.first_gp ? `<small>First GP ${c.first_gp}</small>` : ""}</dd></div>
  </dl>`;
}

/* ───────── weather ───────── */
const WMO = { 0: ["☀️", "Clear"], 1: ["🌤️", "Mostly clear"], 2: ["⛅", "Partly cloudy"], 3: ["☁️", "Overcast"], 45: ["🌫️", "Fog"], 48: ["🌫️", "Fog"],
  51: ["🌦️", "Drizzle"], 53: ["🌦️", "Drizzle"], 55: ["🌧️", "Drizzle"], 61: ["🌧️", "Light rain"], 63: ["🌧️", "Rain"], 65: ["🌧️", "Heavy rain"],
  80: ["🌦️", "Showers"], 81: ["🌧️", "Showers"], 82: ["⛈️", "Heavy showers"], 95: ["⛈️", "Thunderstorm"], 96: ["⛈️", "Storm"], 99: ["⛈️", "Storm"] };

/** Live forecast from Open-Meteo (free, CORS-enabled) when the weekend is within 15 days. */
export async function forecastHTML(race) {
  const c = race.circuit;
  if (!c?.lat || !race.first_session) return "";
  const start = new Date(race.first_session), end = new Date(race.race_start);
  const days = (start - Date.now()) / 864e5;
  if (days > 15 || end < Date.now() - 864e5) return "";
  const d = (x) => x.toISOString().slice(0, 10);
  const base = store.config?.apis?.open_meteo || "https://api.open-meteo.com/v1/forecast";
  const url = `${base}?latitude=${c.lat}&longitude=${c.lng}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max&timezone=auto&start_date=${d(new Date(Math.max(start, Date.now())))}&end_date=${d(end)}`;
  try {
    const r = await fetch(url);
    if (!r.ok) return "";
    const j = await r.json();
    const t = j.daily?.time || [];
    if (!t.length) return "";
    return `<div class="weather">${t.map((day, i) => {
      const [icon, label] = WMO[j.daily.weather_code[i]] || ["🌡️", ""];
      return `<div class="wx"><span class="muted small">${fmtDay(day + "T12:00:00")}</span><b>${icon} ${Math.round(j.daily.temperature_2m_max[i])}° / ${Math.round(j.daily.temperature_2m_min[i])}°</b>
        <span class="small muted">${label} · 💧${j.daily.precipitation_probability_max[i] ?? "–"}% · 💨${Math.round(j.daily.wind_speed_10m_max[i])} km/h</span></div>`;
    }).join("")}</div><p class="small dim" style="margin:6px 0 0">Forecast at the circuit · Open-Meteo</p>`;
  } catch { return ""; }
}

/** Recorded race-session weather from OpenF1 (written by the Action). */
export function recordedWeatherHTML(w) {
  if (!w) return "";
  const r = (a, u) => (a ? `${a[0]}–${a[1]}${u}` : "—");
  return `<div class="weather">
    <div class="wx"><span class="muted small">Air</span><b>${r(w.air_c, "°C")}</b></div>
    <div class="wx"><span class="muted small">Track</span><b>${r(w.track_c, "°C")}</b></div>
    <div class="wx"><span class="muted small">Humidity</span><b>${r(w.humidity, "%")}</b></div>
    <div class="wx"><span class="muted small">Conditions</span><b>${w.rain ? "🌧️ Rain fell" : "☀️ Dry"}</b></div>
  </div><p class="small dim" style="margin:6px 0 0">Recorded during the race · OpenF1</p>`;
}

/* ───────── sessions ───────── */
export function sessionState(s, now = Date.now()) {
  const st = new Date(s.start).getTime(), en = st + (s.minutes || 60) * 6e4;
  return now > en ? "done" : now >= st ? "live" : "upcoming";
}
export function nextSession(race, now = Date.now()) {
  return (race?.sessions || []).find((s) => sessionState(s, now) !== "done") || null;
}
export function sessionsHTML(race) {
  const nxt = nextSession(race);
  return `<ul class="sessions">${race.sessions.map((s) => {
    const st = sessionState(s);
    const cls = st === "done" ? "is-done" : s === nxt ? "is-next" : "";
    const badge = st === "live" ? `<span class="pill live">Live</span>` : st === "done" ? `<span class="pill done">Done</span>` : s === nxt ? `<span class="pill next">Next</span>` : `<span></span>`;
    return `<li class="${cls}"><b>${esc(s.name)}</b><span class="when">${fmtDay(s.start)} · ${fmtTime(s.start)}</span>${badge}</li>`;
  }).join("")}</ul><p class="small dim" style="margin:8px 0 0">Times in your time zone (${esc(tzShort())})</p>`;
}

/* ───────── countdown ───────── */
export function mountCountdown(el, targetISO, onZero) {
  if (!el) return () => {};
  const target = new Date(targetISO).getTime();
  const tick = () => {
    const { d, h, m, s } = countdownParts(target - Date.now());
    el.innerHTML = `<div><b>${pad(d)}</b><span>Days</span></div><div><b>${pad(h)}</b><span>Hrs</span></div><div><b>${pad(m)}</b><span>Min</span></div><div><b>${pad(s)}</b><span>Sec</span></div>`;
    if (target - Date.now() <= 0 && onZero) { clearInterval(id); onZero(); }
  };
  tick();
  const id = setInterval(tick, 1000);
  return () => clearInterval(id);
}

/* ───────── news ───────── */
export const NEWS_FILTERS = [
  ["all", "All news"], ["breaking", "Breaking"], ["technical", "Technical"], ["driver_market", "Driver market"],
];
export function filterNews(items, filter, query = "", source = "") {
  const q = query.trim().toLowerCase();
  return items.filter((it) => {
    if (filter === "breaking" && !isBreaking(it)) return false;
    if (filter !== "all" && filter !== "breaking" && !(it.categories || []).includes(filter)) return false;
    if (source && it.source !== source) return false;
    if (q && !`${it.title} ${it.summary}`.toLowerCase().includes(q)) return false;
    return true;
  });
}
const CAT_LABEL = { technical: "Technical", driver_market: "Driver market" };
export function newsListHTML(items, { compact = false, empty = "No stories match this filter yet." } = {}) {
  if (!items.length) return `<div class="empty">${esc(empty)}</div>`;
  return `<div class="news-list ${compact ? "compact" : ""}">${items.map((it) => {
    const br = isBreaking(it);
    const thumb = it.image ? `style="background-image:url('${esc(it.image)}')"` : "";
    return `<a class="news-item ${br ? "is-breaking" : ""}" href="${esc(it.link)}" target="_blank" rel="noopener">
      <div class="thumb" ${thumb}>${it.image ? "" : "F1"}</div>
      <div>
        <div class="news-meta">${br ? `<span class="pill breaking">Breaking</span>` : ""}<b>${esc(it.source)}</b><span>${relTime(it.published)}</span>
          ${(it.categories || []).map((c) => `<span class="pill cat">${CAT_LABEL[c] || esc(c)}</span>`).join("")}</div>
        <h4>${esc(it.title)}</h4>
        ${it.summary ? `<p>${esc(it.summary)}</p>` : ""}
      </div></a>`;
  }).join("")}</div>`;
}
export function newsFilterChips(active) {
  return `<div class="chips" role="group" aria-label="News filter">${NEWS_FILTERS.map(([k, l]) => `<button class="chip" data-filter="${k}" aria-pressed="${k === active}">${l}</button>`).join("")}</div>`;
}

/** News related to a driver or team (simple keyword match on title + summary). */
export function relatedNews(keywords, limit = 8) {
  const kws = keywords.filter(Boolean).map((k) => k.toLowerCase());
  if (!kws.length) return [];
  return (store.news.items || []).filter((it) => {
    const t = `${it.title} ${it.summary}`.toLowerCase();
    return kws.some((k) => new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(t));
  }).slice(0, limit);
}

export { msToLap, num, fmtDateTime };

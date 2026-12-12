// Race Center: circuit info + deep-dive analysis (classification, qualifying, sprint,
// tyre strategy / pit stops, lap-by-lap pace & position charts).
import { store, findRace, getRace } from "../lib/data.js";
import { esc, flag, fmtRange, tcStyle, teamColor, pts, driverCell, posClass, msToLap } from "../lib/utils.js";
import { sessionsHTML, circuitStats, fillTrack, forecastHTML, recordedWeatherHTML } from "../lib/components.js";
import { lapChart } from "../lib/charts.js";

const TABS = [["results", "Classification"], ["qualifying", "Qualifying"], ["sprint", "Sprint"], ["strategy", "Strategy & pits"], ["pace", "Pace & positions"]];

export async function render(root, { round, tab = "results", season }) {
  const race = findRace(round, season);
  if (!race) { root.innerHTML = `<div class="empty">Race not found. <a class="link" href="#/calendar">Back to calendar</a></div>`; return; }
  const rf = race.has_analysis ? await getRace(race.round) : null;
  const seasonQ = season ? `?s=${season}` : "";
  const tabs = TABS.filter(([k]) => k !== "sprint" || rf?.sprint?.length);
  if (!tabs.find(([k]) => k === tab)) tab = "results";

  root.innerHTML = `
    <div class="race-head" style="margin-bottom:18px">
      <div>
        <a class="link small" href="#/calendar">← Calendar</a>
        <div class="eyebrow" style="margin-top:8px">${race.season} · Round ${race.round} ${race.is_sprint ? `<span class="pill sprint">Sprint</span>` : ""}</div>
        <h1 style="margin:4px 0;font-size:clamp(1.8rem,4vw,2.8rem);font-weight:900;font-style:italic;text-transform:uppercase;line-height:1.05">${flag(race.circuit.country)} ${esc(race.name)}</h1>
        <div class="muted">${esc(race.circuit.name)} · ${esc(race.circuit.locality)}, ${esc(race.circuit.country)} · ${fmtRange(race.first_session, race.race_start)}</div>
      </div>
      <div>${race.status === "completed" ? `<span class="pill done">Completed</span>` : race.status === "live" ? `<span class="pill live">Live weekend</span>` : `<span class="pill next">Upcoming</span>`}</div>
    </div>

    <div class="grid cols-2">
      <section class="panel"><h3>Circuit</h3><div class="circuit-card"><div class="track-svg" id="r-track"></div>${circuitStats(race)}</div></section>
      <section class="panel"><h3>${rf ? "Race conditions" : "Weekend schedule"}</h3>${rf ? recordedWeatherHTML(rf.weather) || `<p class="muted">No weather data recorded.</p>` : sessionsHTML(race)}<div id="r-wx"></div></section>
    </div>

    <section style="margin-top:24px">
      ${rf ? `<nav class="tabs" aria-label="Race analysis">${tabs.map(([k, l]) => `<a href="#/race/${race.round}/${k}${seasonQ}" class="${k === tab ? "active" : ""}">${l}</a>`).join("")}</nav>
        <div id="tab"></div>`
      : `<div class="empty">${race.status === "completed" ? "Race analysis is being fetched — it will appear automatically after the next data update." : "Full classification, tyre strategy and pace charts appear here automatically after the race."}</div>`}
    </section>`;

  fillTrack(root.querySelector("#r-track"), race.circuit.id);
  if (!rf) forecastHTML(race).then((h) => { const el = root.querySelector("#r-wx"); if (el) el.innerHTML = h; });
  if (!rf) return;

  const el = root.querySelector("#tab");
  if (tab === "results") el.innerHTML = resultsHTML(rf);
  if (tab === "qualifying") el.innerHTML = qualiHTML(rf);
  if (tab === "sprint") el.innerHTML = classificationTable(rf.sprint, "Sprint classification");
  if (tab === "strategy") el.innerHTML = strategyHTML(rf);
  if (tab === "pace") return mountPace(el, rf);
}

/* ───────── classification ───────── */
function classificationTable(rows, title) {
  if (!rows?.length) return `<div class="empty">No data.</div>`;
  return `<section class="panel"><h3>${title}</h3><div class="table-wrap"><table>
    <thead><tr><th>Pos</th><th>Driver</th><th class="hide-sm">Team</th><th class="c">Grid</th><th class="c hide-sm">Laps</th><th>Time / status</th><th class="r">Pts</th></tr></thead>
    <tbody>${rows.map((r) => {
      const delta = r.grid && r.position ? r.grid - r.position : 0;
      const dHTML = !r.grid ? `<span class="dim">PL</span>` : delta > 0 ? `<span class="delta-up">▲${delta}</span>` : delta < 0 ? `<span class="delta-down">▼${-delta}</span>` : `<span class="dim">–</span>`;
      return `<tr><td class="pos ${posClass(r.position)}">${esc(r.positionText)}</td>
        <td>${driverCell(r)}${r.fastestLap?.rank === 1 ? `<span class="fl" title="Fastest lap">FL</span>` : ""}</td>
        <td class="hide-sm muted">${esc(r.team)}</td><td class="c num">${r.grid || "PL"} <small>${dHTML}</small></td>
        <td class="c num hide-sm">${r.laps}</td><td class="num">${esc(r.time || r.status)}</td><td class="r num">${pts(r.points)}</td></tr>`;
    }).join("")}</tbody></table></div></section>`;
}

function resultsHTML(rf) {
  const fl = rf.results.filter((r) => r.fastestLap?.ms).sort((a, b) => a.fastestLap.ms - b.fastestLap.ms).slice(0, 10);
  const best = fl[0]?.fastestLap.ms;
  return `<div class="grid" style="grid-template-columns:minmax(0,2fr) minmax(0,1fr)" id="res-grid">
    ${classificationTable(rf.results, "Race classification")}
    <section class="panel"><h3>Fastest laps</h3>${fl.length ? `<table><thead><tr><th>#</th><th>Driver</th><th class="r">Time</th><th class="r">Lap</th></tr></thead><tbody>
      ${fl.map((r, i) => `<tr><td class="pos">${i + 1}</td><td>${driverCell(r, { short: true })}</td><td class="r num">${esc(r.fastestLap.time)}${i ? `<div class="small dim">+${((r.fastestLap.ms - best) / 1000).toFixed(3)}</div>` : ""}</td><td class="r num">${r.fastestLap.lap ?? "—"}</td></tr>`).join("")}
    </tbody></table>` : `<div class="empty">No fastest-lap data.</div>`}</section>
  </div><style>@media(max-width:1000px){#res-grid{grid-template-columns:minmax(0,1fr)!important}}</style>`;
}

function qualiHTML(rf) {
  const q = rf.qualifying || [];
  if (!q.length) return `<div class="empty">No qualifying data.</div>`;
  const best = (k) => Math.min(...q.map((r) => ms(r[k])).filter(Boolean));
  const b = { q1: best("q1"), q2: best("q2"), q3: best("q3") };
  const cell = (r, k) => { const v = ms(r[k]); return v ? `<span class="num ${v === b[k] ? "p1" : ""}">${esc(r[k])}</span>` : `<span class="dim">—</span>`; };
  return `<section class="panel"><h3>Qualifying</h3><div class="table-wrap"><table>
    <thead><tr><th>Pos</th><th>Driver</th><th class="hide-sm">Team</th><th>Q1</th><th>Q2</th><th>Q3</th></tr></thead>
    <tbody>${q.map((r) => `<tr><td class="pos ${posClass(r.position)}">${r.position}</td><td>${driverCell(r)}</td><td class="hide-sm muted">${esc(r.team)}</td><td>${cell(r, "q1")}</td><td>${cell(r, "q2")}</td><td>${cell(r, "q3")}</td></tr>`).join("")}</tbody>
  </table></div></section>`;
}
function ms(t) {
  if (!t) return null;
  const p = String(t).split(":");
  return Math.round((p.length === 2 ? +p[0] * 60 + +p[1] : +p[0]) * 1000);
}

/* ───────── strategy ───────── */
const COMPOUNDS = [["SOFT", "Soft", "var(--soft)"], ["MEDIUM", "Medium", "var(--medium)"], ["HARD", "Hard", "var(--hard)"], ["INTERMEDIATE", "Inter", "var(--inter)"], ["WET", "Wet", "var(--wet)"], ["UNKNOWN", "Unknown", "var(--unknown)"]];

function strategyHTML(rf) {
  const total = Math.max(...rf.results.map((r) => r.laps), 1);
  const byDriver = {};
  for (const s of rf.stints || []) (byDriver[s.driverId] ||= []).push(s);
  const jolPits = {};
  for (const p of rf.pitstops || []) (jolPits[p.driverId] ||= []).push(p);
  const ofPits = {};
  for (const p of rf.openf1_pits || []) (ofPits[p.driverId] ||= []).push(p);
  const hasStints = Object.keys(byDriver).length > 0;

  const rows = rf.results.map((r) => {
    let stints = byDriver[r.driverId];
    if (!stints?.length) { // fallback: split at Jolpica pit laps, compound unknown
      const laps = (jolPits[r.driverId] || []).map((p) => p.lap).sort((a, b) => a - b);
      let start = 1;
      stints = [...laps, r.laps].filter((l) => l).map((end, i) => { const s = { stint: i + 1, compound: "UNKNOWN", lapStart: start, lapEnd: end, tyreAge: 0 }; start = end + 1; return s; });
    }
    const bars = stints.filter((s) => s.lapStart && s.lapEnd >= s.lapStart).map((s) => {
      const left = ((s.lapStart - 1) / total) * 100, width = ((s.lapEnd - s.lapStart + 1) / total) * 100;
      const len = s.lapEnd - s.lapStart + 1;
      return `<div class="stint ${esc(s.compound)}" style="left:${left}%;width:calc(${width}% - 2px)" title="${esc(s.compound)} · laps ${s.lapStart}–${s.lapEnd} (${len})${s.tyreAge ? ` · ${s.tyreAge} laps old at fitting` : ""}">${len >= 4 ? s.compound[0] + (s.tyreAge ? "*" : "") : ""}</div>`;
    }).join("");
    const pits = (ofPits[r.driverId]?.length ? ofPits[r.driverId].map((p) => `L${p.lap} ${p.stop_s ? p.stop_s.toFixed(1) + "s" : p.lane_s ? p.lane_s.toFixed(1) + "s*" : ""}`) : (jolPits[r.driverId] || []).map((p) => `L${p.lap} ${p.duration_s ? p.duration_s.toFixed(1) + "s*" : ""}`)).join(" · ");
    return `<div class="stint-row"><span class="drv" style="${tcStyle(r.constructorId)}"><b class="num">${esc(r.positionText)}</b>&nbsp;<b>${esc(r.code)}</b><span class="nm-full muted small">&nbsp;${esc(r.family)}</span></span>
      <div class="stint-bar">${bars}</div><span class="pits" title="${esc(pits)}">${pits || "—"}</span></div>`;
  }).join("");

  const ticks = [1, ...[0.25, 0.5, 0.75].map((f) => Math.round(total * f)), total];
  // fastest pit stops
  const stops = (rf.openf1_pits || []).filter((p) => p.stop_s || p.lane_s).map((p) => ({ ...p, v: p.stop_s || p.lane_s, kind: p.stop_s ? "stationary" : "pit lane" }));
  const list = stops.length ? stops : (rf.pitstops || []).filter((p) => p.duration_s).map((p) => ({ ...p, v: p.duration_s, kind: "pit lane" }));
  list.sort((a, b) => a.v - b.v);
  const res = Object.fromEntries(rf.results.map((r) => [r.driverId, r]));
  const teamAvg = {};
  for (const p of list) { const t = res[p.driverId]?.constructorId; if (t && p.v < 60) (teamAvg[t] ||= []).push(p.v); }
  const teamRows = Object.entries(teamAvg).map(([t, v]) => [t, v.reduce((a, b) => a + b, 0) / v.length, v.length]).sort((a, b) => a[1] - b[1]);

  return `<div class="grid" style="grid-template-columns:minmax(0,2.2fr) minmax(0,1fr)" id="strat-grid">
    <section class="panel">
      <div class="row between wrap-row"><h3>Tyre stints</h3><div class="legend">${COMPOUNDS.map(([, l, c]) => `<span><i style="background:${c}"></i>${l}</span>`).join("")}</div></div>
      ${hasStints ? "" : `<p class="small muted">OpenF1 tyre data isn't available for this race yet — stints are split at pit laps with unknown compounds.</p>`}
      <div class="strategy">${rows}</div>
      <div class="stint-axis" style="margin-top:6px"><span></span><div class="ticks">${ticks.map((t) => `<span>L${t}</span>`).join("")}</div><span></span></div>
      <p class="small dim" style="margin-top:10px">* = used tyre at fitting / pit-lane time rather than stationary time. Sources: OpenF1 (stints, stop times), Jolpica (pit laps).</p>
    </section>
    <div class="stack">
      <section class="panel"><h3>Fastest stops</h3>${list.length ? `<table><tbody>${list.slice(0, 10).map((p, i) => `<tr><td class="pos">${i + 1}</td><td>${res[p.driverId] ? driverCell(res[p.driverId], { short: true }) : esc(p.driverId)}</td><td class="r num">${p.v.toFixed(2)}s</td><td class="r small dim">L${p.lap}</td></tr>`).join("")}</tbody></table><p class="small dim">${list[0].kind} time</p>` : `<div class="empty">No pit data.</div>`}</section>
      <section class="panel"><h3>Team average</h3>${teamRows.length ? `<table><tbody>${teamRows.map(([t, v, n]) => `<tr><td><a class="drv" style="${tcStyle(t)}" href="#/team/${t}"><b>${esc(store.teams[t]?.meta?.short || store.teams[t]?.name || t)}</b></a></td><td class="r num">${v.toFixed(2)}s</td><td class="r small dim">${n} stops</td></tr>`).join("")}</tbody></table>` : `<div class="empty">No pit data.</div>`}</section>
    </div>
  </div><style>@media(max-width:1000px){#strat-grid{grid-template-columns:minmax(0,1fr)!important}}</style>`;
}

/* ───────── pace & positions ───────── */
function mountPace(el, rf) {
  const drivers = rf.results.filter((r) => rf.laps?.[r.driverId]?.length);
  if (!drivers.length) { el.innerHTML = `<div class="empty">Lap-by-lap data isn't available for this race yet.</div>`; return; }
  const selected = new Set(drivers.slice(0, 3).map((d) => d.driverId));
  let metric = "gap", clean = true, chart = null;

  el.innerHTML = `<section class="panel">
    <div class="row between wrap-row" style="margin-bottom:12px">
      <div class="chips" role="group" aria-label="Metric">
        <button class="chip" data-m="gap" aria-pressed="true">Gap to leader</button>
        <button class="chip" data-m="time" aria-pressed="false">Lap times</button>
        <button class="chip" data-m="position" aria-pressed="false">Positions</button>
      </div>
      <label class="small muted row" id="clean-wrap"><input type="checkbox" id="clean" checked> Hide pit / SC laps</label>
    </div>
    <div class="chart-box"><canvas id="pace"></canvas></div>
    <div class="row between wrap-row" style="margin:14px 0 8px"><b class="small upper muted">Compare drivers</b>
      <span class="row"><button class="btn" data-q="top3">Podium</button><button class="btn" data-q="top10">Top 10</button><button class="btn" data-q="none">Clear</button></span></div>
    <div class="chips" id="drv-chips">${drivers.map((d) => `<button class="chip" style="${tcStyle(d.constructorId)}" data-d="${d.driverId}" aria-pressed="${selected.has(d.driverId)}"><span class="sw"></span>${esc(d.code)}</button>`).join("")}</div>
  </section>`;

  // cumulative times for gap-to-leader
  const cum = {};
  for (const d of drivers) {
    let t = 0;
    cum[d.driverId] = {};
    for (const [lap, , ms] of rf.laps[d.driverId]) { if (ms == null) break; t += ms; cum[d.driverId][lap] = t; }
  }
  const leaderAt = {};
  for (const c of Object.values(cum)) for (const [lap, t] of Object.entries(c)) if (!(lap in leaderAt) || t < leaderAt[lap]) leaderAt[lap] = t;
  const allTimes = drivers.flatMap((d) => rf.laps[d.driverId].map((l) => l[2]).filter(Boolean)).sort((a, b) => a - b);
  const median = allTimes[Math.floor(allTimes.length / 2)] || 0;

  const teamSeen = {};
  const series = () => drivers.filter((d) => selected.has(d.driverId)).map((d) => {
    const laps = rf.laps[d.driverId];
    teamSeen[d.constructorId] = teamSeen[d.constructorId] || d.driverId;
    const dash = teamSeen[d.constructorId] !== d.driverId;
    let data;
    if (metric === "time") data = laps.filter((l) => l[2] && (!clean || l[2] < median * 1.08)).map((l) => ({ x: l[0], y: l[2] }));
    else if (metric === "gap") data = laps.filter((l) => cum[d.driverId][l[0]] != null).map((l) => ({ x: l[0], y: (cum[d.driverId][l[0]] - leaderAt[l[0]]) / 1000 }));
    else data = laps.map((l) => ({ x: l[0], y: l[1] }));
    return { label: d.code, color: teamColor(d.constructorId), data, dash };
  });

  const draw = async () => {
    Object.keys(teamSeen).forEach((k) => delete teamSeen[k]);
    chart?.destroy();
    el.querySelector("#clean-wrap").style.visibility = metric === "time" ? "visible" : "hidden";
    chart = await lapChart(el.querySelector("#pace"), series(), metric, { yMax: metric === "position" ? drivers.length : undefined, xMax: Math.max(...drivers.map((d) => d.laps)) });
  };
  el.querySelectorAll("[data-m]").forEach((b) => b.addEventListener("click", () => {
    metric = b.dataset.m;
    el.querySelectorAll("[data-m]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    draw();
  }));
  el.querySelector("#clean").addEventListener("change", (e) => { clean = e.target.checked; draw(); });
  const syncChips = () => el.querySelectorAll("[data-d]").forEach((c) => c.setAttribute("aria-pressed", String(selected.has(c.dataset.d))));
  el.querySelectorAll("[data-d]").forEach((c) => c.addEventListener("click", () => {
    selected.has(c.dataset.d) ? selected.delete(c.dataset.d) : selected.add(c.dataset.d);
    syncChips(); draw();
  }));
  el.querySelectorAll("[data-q]").forEach((b) => b.addEventListener("click", () => {
    selected.clear();
    const n = { top3: 3, top10: 10, none: 0 }[b.dataset.q];
    drivers.slice(0, n).forEach((d) => selected.add(d.driverId));
    syncChips(); draw();
  }));
  draw();
  return () => chart?.destroy();
}

export { msToLap };

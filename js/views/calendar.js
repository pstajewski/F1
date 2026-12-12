// Race calendar grid for the current season (+ next season once published).
import { store, nextRace, getTrack } from "../lib/data.js";
import { esc, flag, fmtRange, tcStyle } from "../lib/utils.js";

export function render(root) {
  const races = store.schedule.races || [];
  const upcoming = store.schedule.upcoming_season || [];
  const nxt = nextRace();
  const done = races.filter((r) => r.status === "completed").length;

  root.innerHTML = `
    <div class="page-head">
      <div><div class="eyebrow">${store.schedule.season || ""} season · ${done}/${races.length} complete</div><h1>Race calendar</h1></div>
      <div class="chips" role="group" aria-label="Filter races">
        <button class="chip" data-f="all" aria-pressed="true">All</button>
        <button class="chip" data-f="completed" aria-pressed="false">Completed</button>
        <button class="chip" data-f="upcoming" aria-pressed="false">Upcoming</button>
        <button class="chip" data-f="sprint" aria-pressed="false">Sprint weekends</button>
      </div>
    </div>
    ${races.length ? `<div class="cal-grid" id="cal">${races.map((r) => card(r, nxt)).join("")}</div>` : `<div class="empty">The calendar loads after the first data update runs.</div>`}
    ${upcoming.length ? `<h2 class="section" style="margin-top:36px">${upcoming[0].season} calendar</h2>
      <div class="cal-grid">${upcoming.map((r) => card(r, nxt, true)).join("")}</div>` : ""}`;

  root.querySelectorAll("[data-f]").forEach((b) => b.addEventListener("click", () => {
    root.querySelectorAll("[data-f]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    const f = b.dataset.f;
    root.querySelectorAll("#cal .race-card").forEach((c) => {
      const ok = f === "all" || (f === "completed" && c.dataset.status === "completed") || (f === "upcoming" && c.dataset.status !== "completed") || (f === "sprint" && c.dataset.sprint === "1");
      c.hidden = !ok;
    });
  }));

  // mini track outlines (lazy)
  root.querySelectorAll("[data-track]").forEach(async (el) => {
    const t = await getTrack(el.dataset.track);
    if (!t?.points) return;
    const [w, h] = t.viewBox;
    el.innerHTML = `<svg viewBox="-30 -30 ${w + 60} ${h + 60}"><path class="line" d="M${t.points.map((p) => p.join(",")).join("L")}Z"/></svg>`;
  });
}

function card(r, nxt, otherSeason = false) {
  const isNext = nxt && nxt.round === r.round && nxt.season === r.season;
  const status = r.status === "completed" ? `<span class="pill done">Completed</span>` : r.status === "live" ? `<span class="pill live">Live weekend</span>` : isNext ? `<span class="pill next">Next</span>` : `<span class="pill">Upcoming</span>`;
  const w = r.podium?.[0];
  const c = r.circuit;
  return `<a class="race-card ${isNext ? "is-next" : ""} ${r.status === "completed" ? "is-done" : ""}" data-status="${r.status}" data-sprint="${r.is_sprint ? 1 : 0}" href="#/race/${r.round}${otherSeason ? `?s=${r.season}` : ""}">
    ${c.has_track ? `<div class="mini-track" data-track="${esc(c.id)}"></div>` : ""}
    <div class="row between"><span class="rnd">R${String(r.round).padStart(2, "0")}</span><span class="row">${r.is_sprint ? `<span class="pill sprint">Sprint</span>` : ""}${status}</span></div>
    <div><h3>${flag(c.country)} ${esc(r.name.replace(" Grand Prix", " GP"))}</h3><div class="muted small">${esc(c.name)} · ${esc(c.locality)}</div></div>
    <div class="facts"><span>📅 ${fmtRange(r.first_session, r.race_start)}</span>${c.length_km ? `<span>📏 ${c.length_km.toFixed(3)} km</span>` : ""}${c.laps ? `<span>🔁 ${c.laps} laps</span>` : ""}${c.lap_record ? `<span>⏱️ ${esc(c.lap_record.time)}</span>` : ""}</div>
    ${w ? `<div class="winner"><span class="drv" style="${tcStyle(w.constructorId)}"><b>${esc(w.name)}</b></span><span class="muted small">${esc(w.team)}</span></div>` : ""}
  </a>`;
}

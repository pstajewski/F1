// Home / Paddock Hub: next-session countdown, circuit card, last podium, standings, news.
import { store, nextRace, lastCompleted } from "../lib/data.js";
import { esc, flag, fmtRange, tcStyle, pts, driverCell, posClass } from "../lib/utils.js";
import {
  sessionsHTML, nextSession, mountCountdown, circuitStats, fillTrack, forecastHTML,
  newsListHTML, filterNews, newsFilterChips,
} from "../lib/components.js";

export function render(root) {
  const cleanups = [];
  const nxt = nextRace();
  const last = lastCompleted();
  const st = store.standings;

  root.innerHTML = `
    <div class="grid hero-grid">
      ${nxt ? heroHTML(nxt) : offSeasonHTML()}
      ${nxt ? `<section class="panel">
        <div class="row between"><h3>Circuit</h3><a class="link small" href="#/race/${nxt.round}${nxt.season !== store.schedule.season ? `?s=${nxt.season}` : ""}">Race center →</a></div>
        <div class="circuit-card"><div class="track-svg" id="home-track"></div>${circuitStats(nxt)}</div>
        <div id="home-wx"></div>
      </section>` : lastRacePanel(last)}
    </div>

    <div class="grid ${nxt ? "cols-3" : "cols-2"}" style="margin-top:18px">
      ${nxt ? lastRacePanel(last) : ""}
      <section class="panel">
        <div class="row between"><h3>Drivers' championship</h3><a class="link small" href="#/drivers">All →</a></div>
        ${miniDrivers(st.drivers)}
      </section>
      <section class="panel">
        <div class="row between"><h3>Constructors'</h3><a class="link small" href="#/teams">All →</a></div>
        ${miniTeams(st.constructors)}
      </section>
    </div>

    <section style="margin-top:28px">
      <div class="page-head" style="margin-bottom:12px"><h2 class="section" style="margin:0">Latest news</h2>${newsFilterChips("all")}</div>
      <div id="home-news"></div>
      <p style="margin-top:14px"><a class="btn" href="#/news">All news & search →</a></p>
    </section>`;

  if (nxt) {
    const ns = nextSession(nxt);
    if (ns) cleanups.push(mountCountdown(root.querySelector("#cd"), ns.start, () => setTimeout(() => render(root), 1500)));
    fillTrack(root.querySelector("#home-track"), nxt.circuit.id);
    forecastHTML(nxt).then((h) => { const el = root.querySelector("#home-wx"); if (el) el.innerHTML = h; });
  }

  const newsEl = root.querySelector("#home-news");
  const showNews = (f) => { newsEl.innerHTML = newsListHTML(filterNews(store.news.items || [], f).slice(0, 8), { empty: f === "breaking" ? "No breaking news in the last few hours." : undefined }); };
  showNews("all");
  root.querySelectorAll("[data-filter]").forEach((b) => b.addEventListener("click", () => {
    root.querySelectorAll("[data-filter]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    showNews(b.dataset.filter);
  }));

  return () => cleanups.forEach((f) => f());
}

function heroHTML(r) {
  const ns = nextSession(r);
  return `<section class="panel hero">
    <div class="eyebrow">${r.season} · Round ${r.round} ${r.is_sprint ? `<span class="pill sprint" style="margin-left:6px">Sprint weekend</span>` : ""}</div>
    <h2>${flag(r.circuit.country)} ${esc(r.name)}</h2>
    <div class="muted">${esc(r.circuit.name)} · ${esc(r.circuit.locality)}, ${esc(r.circuit.country)} · ${fmtRange(r.first_session, r.race_start)}</div>
    ${ns ? `<div style="margin-top:16px" class="next-label">${new Date(ns.start) <= Date.now() ? "Live now" : "Next up"} · ${esc(ns.name)}</div>
      <div class="countdown" id="cd" aria-live="off"></div>` : ""}
    ${sessionsHTML(r)}
  </section>`;
}

function offSeasonHTML() {
  if (!store.schedule.races?.length) return `<section class="panel hero"><div class="eyebrow">Setting up</div><h2>Waiting for data</h2>
    <p class="muted">No data yet. Run the <b>Update F1 data &amp; deploy</b> workflow from the repo's Actions tab to fill the site.</p></section>`;
  const champ = store.standings.drivers?.[0];
  const team = store.standings.constructors?.[0];
  return `<section class="panel hero">
    <div class="eyebrow">${store.schedule.season || ""} season complete</div>
    <h2>Off-season</h2>
    <p class="muted">The next calendar will appear here automatically as soon as it's published.</p>
    ${champ ? `<div class="kpis" style="max-width:520px">
      <div style="${tcStyle(champ.constructorId)};border-left:3px solid var(--tc)"><span>Drivers' champion</span><b style="font-family:var(--font);font-size:1.2rem">${esc(champ.name)}</b><span>${pts(champ.points)} pts</span></div>
      ${team ? `<div style="${tcStyle(team.constructorId)};border-left:3px solid var(--tc)"><span>Constructors' champion</span><b style="font-family:var(--font);font-size:1.2rem">${esc(team.name)}</b><span>${pts(team.points)} pts</span></div>` : ""}
    </div>` : ""}
  </section>`;
}

function lastRacePanel(r) {
  if (!r) return `<section class="panel"><h3>Last race</h3><div class="empty">No races completed yet this season.</div></section>`;
  const p = r.podium || [];
  const order = [p[1], p[0], p[2]];
  return `<section class="panel">
    <div class="row between"><h3>Last race · ${esc(r.name.replace(" Grand Prix", " GP"))}</h3><a class="link small" href="#/race/${r.round}">Analysis →</a></div>
    ${p.length ? `<div class="podium">${order.map((d, i) => d ? `
      <a class="step ${i === 1 ? "p1s" : ""}" href="#/driver/${d.driverId}" style="${tcStyle(d.constructorId)};text-decoration:none">
        <div class="place ${posClass([2, 1, 3][i])}">P${[2, 1, 3][i]}</div><div class="nm">${esc(d.name.split(" ").slice(-1)[0])}</div><div class="tm">${esc(d.team)}</div>
      </a>` : "<div></div>").join("")}</div>` : `<div class="empty">Results will appear automatically once published.</div>`}
  </section>`;
}

function miniDrivers(list = []) {
  if (!list.length) return `<div class="empty">Standings appear after the first race.</div>`;
  return `<table><tbody>${list.slice(0, 6).map((d) => `<tr>
    <td class="pos ${posClass(d.position)}">${d.position}</td><td>${driverCell(d, { short: true })}</td><td class="r num">${pts(d.points)}</td></tr>`).join("")}</tbody></table>`;
}
function miniTeams(list = []) {
  if (!list.length) return `<div class="empty">Standings appear after the first race.</div>`;
  return `<table><tbody>${list.slice(0, 6).map((t) => `<tr>
    <td class="pos ${posClass(t.position)}">${t.position}</td>
    <td><a class="drv" style="${tcStyle(t.constructorId)}" href="#/team/${t.constructorId}"><b>${esc(store.teams[t.constructorId]?.meta?.short || t.name)}</b></a></td>
    <td class="r num">${pts(t.points)}</td></tr>`).join("")}</tbody></table>`;
}

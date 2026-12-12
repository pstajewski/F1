// Teams & Drivers directory + cross-filtered profile pages.
import { store } from "../lib/data.js";
import { esc, tcStyle, teamColor, pts, natFlag, formClass, posClass, num } from "../lib/utils.js";
import { newsListHTML, relatedNews } from "../lib/components.js";
import { roundsChart } from "../lib/charts.js";

const driversSorted = () => Object.values(store.drivers).sort((a, b) => (a.position ?? 99) - (b.position ?? 99) || (b.points ?? 0) - (a.points ?? 0));
const teamsSorted = () => Object.values(store.teams).sort((a, b) => (a.position ?? 99) - (b.position ?? 99));
const withAlpha = (c, a) => (/^#[0-9a-f]{6}$/i.test(c) ? c + Math.round(a * 255).toString(16).padStart(2, "0") : c);
const teamName = (id) => store.teams[id]?.meta?.short || store.teams[id]?.name || id || "TBC";

function formHTML(form = []) {
  return `<div class="form" aria-label="Last results">${form.map((f) => `<span class="${formClass(f)}">${esc(/^\d+$/.test(f) ? "P" + f : f)}</span>`).join("") || `<span>—</span>`}</div>`;
}

/* ───────── drivers grid ───────── */
export function renderDrivers(root, { team = "" } = {}) {
  const teams = teamsSorted();
  root.innerHTML = `
    <div class="page-head">
      <div><div class="eyebrow">${store.schedule.season || ""} season</div><h1>Drivers</h1></div>
      <select class="select" id="sort" aria-label="Sort drivers"><option value="pos">Championship</option><option value="num">Car number</option><option value="name">Surname</option></select>
    </div>
    <div class="chips" style="margin-bottom:18px" role="group" aria-label="Filter by team">
      <button class="chip" data-t="" aria-pressed="${!team}">All teams</button>
      ${teams.map((t) => `<button class="chip" style="${tcStyle(t.constructorId)}" data-t="${t.constructorId}" aria-pressed="${team === t.constructorId}"><span class="sw"></span>${esc(teamName(t.constructorId))}</button>`).join("")}
    </div>
    <div class="card-grid" id="grid"></div>`;
  let sort = "pos";
  const draw = () => {
    let list = driversSorted().filter((d) => !team || d.constructorId === team);
    if (sort === "num") list.sort((a, b) => (+a.number || 999) - (+b.number || 999));
    if (sort === "name") list.sort((a, b) => (a.family || "").localeCompare(b.family || ""));
    root.querySelector("#grid").innerHTML = list.length ? list.map(driverCard).join("") : `<div class="empty">Driver data appears after the first data update.</div>`;
  };
  root.querySelector("#sort").addEventListener("change", (e) => { sort = e.target.value; draw(); });
  root.querySelectorAll("[data-t]").forEach((b) => b.addEventListener("click", () => {
    team = b.dataset.t;
    root.querySelectorAll("[data-t]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    history.replaceState(null, "", team ? `#/drivers?team=${team}` : "#/drivers");
    draw();
  }));
  draw();
}

function driverCard(d) {
  return `<a class="d-card" style="${tcStyle(d.constructorId)}" href="#/driver/${encodeURIComponent(d.driverId)}">
    <span class="big-num">${esc(d.number || "")}</span>
    <div class="name"><small>${natFlag(d.nationality)} ${esc(d.given || "")}</small>${esc(d.family || d.name)}</div>
    <div class="muted small">${esc(teamName(d.constructorId))} · #${esc(d.number || "—")}</div>
    <div class="kv"><div><b>${d.position ?? "—"}</b><span>Pos</span></div><div><b>${pts(d.points)}</b><span>Pts</span></div><div><b>${d.podiums ?? 0}</b><span>Podiums</span></div></div>
    ${formHTML(d.form)}
  </a>`;
}

/* ───────── teams grid ───────── */
export function renderTeams(root) {
  const list = teamsSorted();
  root.innerHTML = `
    <div class="page-head"><div><div class="eyebrow">${store.schedule.season || ""} season</div><h1>Teams</h1></div></div>
    ${list.length ? `<div class="card-grid">${list.map((t) => {
      const m = t.meta || {};
      return `<a class="d-card" style="${tcStyle(t.constructorId)}" href="#/team/${t.constructorId}">
        <span class="big-num">${t.position ?? ""}</span>
        <div class="name">${esc(m.short || t.name)}<small>${esc(t.name)}</small></div>
        <div class="kv"><div><b>${pts(t.points)}</b><span>Pts</span></div><div><b>${t.wins ?? 0}</b><span>Wins</span></div><div><b>${t.podiums ?? 0}</b><span>Podiums</span></div></div>
        <div class="facts">
          <span>Chassis <b>${esc(m.chassis || "—")}</b></span>
          <span>Power unit <b>${esc(m.power_unit || "—")}</b></span>
          <span>Team principal <b>${esc(m.principal || "—")}</b></span>
          <span>Drivers <b>${(t.drivers || []).map((id) => esc(store.drivers[id]?.family || id)).join(" · ") || "—"}</b></span>
        </div>
      </a>`;
    }).join("")}</div>` : `<div class="empty">Team data appears after the first data update.</div>`}`;
}

/* ───────── driver profile ───────── */
export function renderDriver(root, { id }) {
  const d = store.drivers[id];
  if (!d) { root.innerHTML = `<div class="empty">Driver not found. <a class="link" href="#/drivers">All drivers</a></div>`; return; }
  const team = store.teams[d.constructorId] || {};
  const mate = (team.drivers || []).find((x) => x !== id);
  const md = mate ? store.drivers[mate] : null;
  const sprintPts = Object.fromEntries((d.sprints || []).map((s) => [s.round, s.points]));

  root.innerHTML = `
    <a class="link small" href="#/drivers?team=${d.constructorId}">← ${esc(teamName(d.constructorId))} drivers</a>
    <section class="profile-hero" style="${tcStyle(d.constructorId)};margin-top:10px">
      <span class="big-num">${esc(d.number || "")}</span>
      <div class="eyebrow" style="color:var(--text);opacity:.8">${natFlag(d.nationality)} ${esc(d.nationality || "")} · <a class="link" style="color:inherit" href="#/team/${d.constructorId}">${esc(teamName(d.constructorId))}</a></div>
      <h1>${esc(d.name)}</h1>
      <div class="kpis">
        <div><b>${d.position ?? "—"}</b><span>Championship</span></div>
        <div><b>${pts(d.points)}</b><span>Points</span></div>
        <div><b>${d.race_wins ?? d.wins ?? 0}</b><span>Wins</span></div>
        <div><b>${d.podiums ?? 0}</b><span>Podiums</span></div>
        <div><b>${num(d.avg_grid, 1)}</b><span>Avg grid</span></div>
        <div><b>${num(d.avg_finish, 1)}</b><span>Avg finish</span></div>
        <div><b>${d.dnfs ?? 0}</b><span>DNF / DSQ</span></div>
        <div><b>${d.pit_avg_s ? d.pit_avg_s.toFixed(2) + "s" : "—"}</b><span>Avg pit lane (${d.pit_count || 0})</span></div>
      </div>
    </section>

    <div class="grid cols-2" style="margin-top:18px">
      <section class="panel"><h3>Points progression ${md ? `vs ${esc(md.family)}` : ""}</h3><div class="chart-box sm"><canvas id="pp"></canvas></div></section>
      <section class="panel"><h3>Recent form</h3>${formHTML((d.results || []).slice(-10).map((r) => r.positionText))}
        <h3 style="margin-top:18px">Related news</h3>${newsListHTML(relatedNews([d.family]), { compact: true, empty: "No recent stories mention this driver." })}</section>
    </div>

    <section class="panel" style="margin-top:18px"><h3>Race by race</h3>
      ${(d.results || []).length ? `<div class="table-wrap"><table>
        <thead><tr><th>Rd</th><th>Grand Prix</th><th class="c">Grid</th><th class="c">Finish</th><th class="hide-sm">Status</th><th class="r">Sprint</th><th class="r">Pts</th></tr></thead>
        <tbody>${d.results.map((r) => `<tr><td class="num dim">${r.round}</td><td><a class="link" style="color:var(--text)" href="#/race/${r.round}">${esc(r.race.replace(" Grand Prix", " GP"))}</a>${r.fastestLapRank === 1 ? `<span class="fl">FL</span>` : ""}</td>
          <td class="c num">${r.grid || "PL"}</td><td class="c num ${posClass(r.position)}">${esc(r.positionText)}</td><td class="hide-sm muted">${esc(r.status)}</td>
          <td class="r num dim">${sprintPts[r.round] ? pts(sprintPts[r.round]) : ""}</td><td class="r num">${pts(r.points)}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">No races yet.</div>`}
    </section>`;

  const series = (drv) => { let t = 0; const sp = Object.fromEntries((drv.sprints || []).map((s) => [s.round, s.points])); return Object.fromEntries((drv.results || []).map((r) => [r.round, (t += r.points + (sp[r.round] || 0))])); };
  const rounds = [...new Set([...(d.results || []), ...(md?.results || [])].map((r) => r.round))].sort((a, b) => a - b);
  if (rounds.length) {
    const a = series(d), b = md ? series(md) : null;
    const fill = (m) => { let last = 0; return rounds.map((r) => (m[r] != null ? (last = m[r]) : last)); };
    const ds = [{ label: d.code || d.family, data: fill(a), borderColor: teamColor(d.constructorId), backgroundColor: teamColor(d.constructorId) }];
    if (b) ds.push({ label: md.code || md.family, data: fill(b), borderColor: teamColor(d.constructorId), backgroundColor: teamColor(d.constructorId), borderDash: [6, 4] });
    roundsChart(root.querySelector("#pp"), rounds.map((r) => `R${r}`), ds);
  } else root.querySelector("#pp").closest(".chart-box").innerHTML = `<div class="empty">No points yet.</div>`;
}

/* ───────── team profile ───────── */
export function renderTeam(root, { id }) {
  const t = store.teams[id];
  if (!t) { root.innerHTML = `<div class="empty">Team not found. <a class="link" href="#/teams">All teams</a></div>`; return; }
  const m = t.meta || {};
  const ds = (t.drivers || []).map((x) => store.drivers[x]).filter(Boolean);
  const rounds = Object.keys(t.rounds || {}).map(Number).sort((a, b) => a - b);

  root.innerHTML = `
    <a class="link small" href="#/teams">← All teams</a>
    <section class="profile-hero" style="${tcStyle(id)};margin-top:10px">
      <span class="big-num">P${t.position ?? "–"}</span>
      <div class="eyebrow" style="color:var(--text);opacity:.8">${esc(m.base || t.nationality || "")}</div>
      <h1>${esc(m.short || t.name)}</h1><div class="muted">${esc(t.name)}</div>
      <div class="kpis">
        <div><b>${pts(t.points)}</b><span>Points</span></div><div><b>${t.wins ?? 0}</b><span>Wins</span></div><div><b>${t.podiums ?? 0}</b><span>Podiums</span></div>
        <div><b style="font-family:var(--font);font-size:1.1rem">${esc(m.chassis || "—")}</b><span>Chassis</span></div>
        <div><b style="font-family:var(--font);font-size:1.1rem">${esc(m.power_unit || "—")}</b><span>Power unit</span></div>
        <div><b style="font-family:var(--font);font-size:1.1rem">${esc(m.principal || "—")}</b><span>Team principal</span></div>
        <div><b>${t.pit_avg_s ? t.pit_avg_s.toFixed(2) + "s" : "—"}</b><span>Avg pit lane (${t.pit_count || 0})</span></div>
        <div><b>${t.pit_best_s ? t.pit_best_s.toFixed(2) + "s" : "—"}</b><span>Best pit lane</span></div>
      </div>
    </section>

    <h2 class="section" style="margin-top:24px">Drivers</h2>
    <div class="card-grid">${ds.map(driverCard).join("") || `<div class="empty">Line-up not available yet.</div>`}</div>

    <div class="grid cols-2" style="margin-top:18px">
      <section class="panel"><h3>Points per round</h3><div class="chart-box sm"><canvas id="tp"></canvas></div></section>
      <section class="panel"><h3>Related news</h3>${newsListHTML(relatedNews(m.news_keywords || [m.short || t.name]), { compact: true, empty: "No recent stories mention this team." })}</section>
    </div>

    <section class="panel" style="margin-top:18px"><h3>Race by race</h3>
      ${rounds.length ? `<div class="table-wrap"><table><thead><tr><th>Rd</th><th>Grand Prix</th>${ds.map((d) => `<th class="c">${esc(d.code)}</th>`).join("")}<th class="r">Team pts</th></tr></thead>
        <tbody>${rounds.map((r) => {
          const tr = t.rounds[r];
          return `<tr><td class="num dim">${r}</td><td><a class="link" style="color:var(--text)" href="#/race/${r}">${esc(tr.race.replace(" Grand Prix", " GP"))}</a></td>
            ${ds.map((d) => { const x = (d.results || []).find((y) => y.round === r && y.constructorId === id); return `<td class="c num ${x ? posClass(x.position) : ""}">${x ? esc(x.positionText) : "–"}</td>`; }).join("")}
            <td class="r num">${pts(tr.points)}</td></tr>`;
        }).join("")}</tbody></table></div>` : `<div class="empty">No races yet.</div>`}
    </section>`;

  if (rounds.length) {
    const datasets = ds.map((d, i) => {
      const sp = Object.fromEntries((d.sprints || []).map((s) => [s.round, s.points]));
      return { label: d.code || d.family, data: rounds.map((r) => { const x = (d.results || []).find((y) => y.round === r && y.constructorId === id); return x ? x.points + (sp[r] || 0) : 0; }), backgroundColor: i ? withAlpha(teamColor(id), 0.55) : teamColor(id), borderWidth: 0 };
    });
    roundsChart(root.querySelector("#tp"), rounds.map((r) => `R${r}`), datasets, { stacked: true, type: "bar" });
  } else root.querySelector("#tp").closest(".chart-box").innerHTML = `<div class="empty">No points yet.</div>`;
}

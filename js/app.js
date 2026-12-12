// Paddock Hub — entry point: boot, hash router, breaking-news ticker, auto-refresh.
import { store, loadAll, checkForUpdate, isBreaking } from "./lib/data.js";
import { $, $$, esc, relTime, TZ, tzShort } from "./lib/utils.js";
import * as home from "./views/home.js";
import * as calendar from "./views/calendar.js";
import * as race from "./views/race.js";
import * as dir from "./views/directory.js";
import * as news from "./views/news.js";

const view = $("#view");
let cleanup = null;

const ROUTES = [
  [/^\/?$/, "home", () => home.render(view)],
  [/^\/calendar$/, "calendar", () => calendar.render(view)],
  [/^\/race\/(\d+)(?:\/(\w+))?$/, "calendar", (m, q) => race.render(view, { round: +m[1], tab: m[2], season: q.get("s") ? +q.get("s") : undefined })],
  [/^\/drivers$/, "drivers", (m, q) => dir.renderDrivers(view, { team: q.get("team") || "" })],
  [/^\/driver\/([\w-]+)$/, "drivers", (m) => dir.renderDriver(view, { id: decodeURIComponent(m[1]) })],
  [/^\/teams$/, "teams", () => dir.renderTeams(view)],
  [/^\/team\/([\w-]+)$/, "teams", (m) => dir.renderTeam(view, { id: m[1] })],
  [/^\/news(?:\/(\w+))?$/, "news", (m) => news.render(view, { filter: m[1] || "all" })],
];

async function route({ keepScroll = false } = {}) {
  const raw = location.hash.replace(/^#/, "") || "/";
  const [path, qs] = raw.split("?");
  const q = new URLSearchParams(qs || "");
  if (typeof cleanup === "function") cleanup();
  cleanup = null;
  for (const [re, nav, fn] of ROUTES) {
    const m = path.match(re);
    if (!m) continue;
    $$("[data-nav]").forEach((a) => a.classList.toggle("active", a.dataset.nav === nav));
    try {
      cleanup = await fn(m, q);
    } catch (e) {
      console.error(e);
      view.innerHTML = `<div class="empty">Something went wrong rendering this page.<br><span class="small dim">${esc(e.message)}</span></div>`;
    }
    if (!keepScroll) window.scrollTo({ top: 0 });
    document.title = `${titleFor(nav)} · ${store.config?.site?.title || "Paddock Hub"}`;
    return;
  }
  view.innerHTML = `<div class="empty">Page not found. <a class="link" href="#/">Go to the paddock</a></div>`;
}
const titleFor = (nav) => ({ home: "Paddock", calendar: "Race Center", drivers: "Drivers", teams: "Teams", news: "News" })[nav] || "Paddock";

function renderTicker() {
  const el = $("#ticker");
  const items = (store.news.items || []).filter(isBreaking).slice(0, 8);
  if (!items.length) { el.hidden = true; el.innerHTML = ""; return; }
  el.hidden = false;
  const html = items.map((i) => `<a href="${esc(i.link)}" target="_blank" rel="noopener">${esc(i.title)}<span class="src">${esc(i.source)} · ${relTime(i.published)}</span></a>`).join("");
  el.innerHTML = `<div class="ticker-label">Breaking</div><div class="ticker-track"><div class="ticker-items" style="--dur:${Math.max(25, items.length * 12)}s">${html}</div></div>`;
}

function renderUpdated() {
  const m = store.meta;
  $("#updated").innerHTML = m?.updated_at ? `<span class="dot"></span>Updated ${esc(relTime(m.updated_at))}` : `<span class="dim">Awaiting first data run</span>`;
  $("#updated").title = m?.updated_at ? new Date(m.updated_at).toString() : "";
}

async function boot() {
  try {
    await loadAll();
  } catch (e) {
    console.error(e);
  }
  if (store.config?.site?.title) $$("[data-site-title]").forEach((x) => (x.textContent = store.config.site.title));
  $$("[data-tz]").forEach((x) => (x.textContent = `${TZ} (${tzShort()})`));
  renderTicker();
  renderUpdated();
  await route();
  window.addEventListener("hashchange", () => route());

  // Auto-refresh: every 5 minutes check whether the Action deployed new data.
  setInterval(async () => {
    renderUpdated();
    renderTicker(); // re-evaluates the 3-hour breaking window client-side
    if (document.hidden) return;
    if (await checkForUpdate()) {
      await loadAll();
      renderTicker();
      renderUpdated();
      await route({ keepScroll: true });
    }
  }, 5 * 60 * 1000);
}

boot();

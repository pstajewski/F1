// Full news feed: category filter, source filter, search.
import { store } from "../lib/data.js";
import { esc, relTime, debounce } from "../lib/utils.js";
import { newsListHTML, filterNews, newsFilterChips } from "../lib/components.js";

export function render(root, { filter = "all" } = {}) {
  const items = store.news.items || [];
  const sources = [...new Set(items.map((i) => i.source))].sort();
  let f = filter, q = "", src = "";

  root.innerHTML = `
    <div class="page-head">
      <div><div class="eyebrow">Auto-collected from publisher RSS · updated ${esc(relTime(store.news.generated_at) || "—")}</div><h1>News</h1></div>
      <div class="row wrap-row">
        <input class="search" type="search" id="q" placeholder="Search headlines…" aria-label="Search news">
        <select class="select" id="src" aria-label="Source"><option value="">All sources</option>${sources.map((s) => `<option>${esc(s)}</option>`).join("")}</select>
      </div>
    </div>
    <div style="margin-bottom:16px">${newsFilterChips(f)}</div>
    <div id="list"></div>`;

  const draw = () => {
    const list = filterNews(items, f, q, src);
    root.querySelector("#list").innerHTML = `<p class="small muted">${list.length} stor${list.length === 1 ? "y" : "ies"}</p>` +
      newsListHTML(list, { empty: f === "breaking" ? "No breaking news right now — this lights up automatically when a high-priority story lands." : undefined });
  };
  root.querySelectorAll("[data-filter]").forEach((b) => b.addEventListener("click", () => {
    f = b.dataset.filter;
    root.querySelectorAll("[data-filter]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    history.replaceState(null, "", f === "all" ? "#/news" : `#/news/${f}`);
    draw();
  }));
  root.querySelector("#q").addEventListener("input", debounce((e) => { q = e.target.value; draw(); }, 150));
  root.querySelector("#src").addEventListener("change", (e) => { src = e.target.value; draw(); });
  draw();
}

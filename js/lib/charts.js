// Chart.js helpers (Chart.js is loaded from the jsDelivr CDN in index.html).
import { msToLap } from "./utils.js";

let themed = false;
function theme() {
  if (themed || !window.Chart) return;
  const C = window.Chart;
  C.defaults.color = "#8f97ab";
  C.defaults.borderColor = "rgba(255,255,255,0.06)";
  C.defaults.font.family = '"Titillium Web", system-ui, sans-serif';
  C.defaults.font.size = 12;
  C.defaults.plugins.legend.labels.usePointStyle = true;
  C.defaults.plugins.legend.labels.boxHeight = 8;
  C.defaults.plugins.tooltip.backgroundColor = "#1b1f2a";
  C.defaults.plugins.tooltip.borderColor = "#323848";
  C.defaults.plugins.tooltip.borderWidth = 1;
  C.defaults.plugins.tooltip.padding = 10;
  C.defaults.animation.duration = 300;
  themed = true;
}

export function chartReady() {
  return new Promise((res) => {
    if (window.Chart) return res(true);
    let n = 0;
    const id = setInterval(() => {
      if (window.Chart || ++n > 50) { clearInterval(id); res(!!window.Chart); }
    }, 100);
  });
}

/**
 * Multi-series line chart over laps.
 * series: [{label, color, data:[{x:lap, y:value}], dash?}]
 * kind: "time" (ms, lower is better), "gap" (seconds), "position" (inverted axis)
 */
export async function lapChart(canvas, series, kind, { yMax, xMax } = {}) {
  if (!(await chartReady())) { canvas.replaceWith(Object.assign(document.createElement("p"), { className: "muted", textContent: "Chart library failed to load." })); return null; }
  theme();
  const yTick = kind === "time" ? (v) => msToLap(v) : kind === "gap" ? (v) => `+${v.toFixed(1)}s` : (v) => `P${v}`;
  return new window.Chart(canvas, {
    type: "line",
    data: {
      datasets: series.map((s) => ({
        label: s.label, data: s.data, borderColor: s.color, backgroundColor: s.color,
        borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0.15, spanGaps: true,
        borderDash: s.dash ? [6, 4] : undefined, stepped: kind === "position" ? "middle" : false,
      })),
    },
    options: {
      responsive: true, maintainAspectRatio: false, parsing: false, normalized: true,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: { type: "linear", min: 1, max: xMax, title: { display: true, text: "Lap" }, ticks: { precision: 0 }, grid: { display: false } },
        y: {
          reverse: kind === "position" || kind === "gap",
          min: kind === "position" ? 1 : kind === "gap" ? 0 : undefined,
          max: yMax,
          ticks: { callback: yTick, precision: kind === "position" ? 0 : undefined, stepSize: kind === "position" ? 1 : undefined },
        },
      },
      plugins: {
        legend: { position: "bottom" },
        tooltip: { callbacks: { label: (ctx) => ` ${ctx.dataset.label}: ${yTick(ctx.parsed.y)}`, title: (items) => `Lap ${items[0]?.parsed.x}` } },
      },
    },
  });
}

/** Cumulative points / bar chart over rounds. */
export async function roundsChart(canvas, labels, datasets, { stacked = false, type = "line" } = {}) {
  if (!(await chartReady())) return null;
  theme();
  return new window.Chart(canvas, {
    type,
    data: { labels, datasets: datasets.map((d) => ({ borderWidth: 2, pointRadius: 2, tension: 0.2, ...d })) },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      scales: { x: { stacked, grid: { display: false } }, y: { stacked, beginAtZero: true } },
      plugins: { legend: { position: "bottom" } },
    },
  });
}

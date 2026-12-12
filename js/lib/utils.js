// Small shared helpers: escaping, formatting, time zones, colours.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

/** Visitor's IANA time zone, e.g. "Australia/Sydney". */
export const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "local time";

const fmtCache = new Map();
function fmt(opts) {
  const k = JSON.stringify(opts);
  if (!fmtCache.has(k)) fmtCache.set(k, new Intl.DateTimeFormat(undefined, opts));
  return fmtCache.get(k);
}
export const fmtDateTime = (iso) => (iso ? fmt({ weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "TBC");
export const fmtTime = (iso) => (iso ? fmt({ hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "TBC");
export const fmtDay = (iso) => (iso ? fmt({ weekday: "short", day: "numeric", month: "short" }).format(new Date(iso)) : "TBC");
export const fmtDate = (iso) => (iso ? fmt({ day: "numeric", month: "short", year: "numeric" }).format(new Date(iso)) : "TBC");
export function fmtRange(a, b) {
  if (!a || !b) return fmtDate(b || a);
  const da = new Date(a), db = new Date(b);
  const sameMonth = da.getMonth() === db.getMonth();
  const d1 = fmt({ day: "numeric", ...(sameMonth ? {} : { month: "short" }) }).format(da);
  return `${d1} – ${fmt({ day: "numeric", month: "short" }).format(db)}`;
}
export const tzShort = () => {
  try {
    return fmt({ timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value || TZ;
  } catch { return TZ; }
};

export function relTime(iso) {
  if (!iso) return "";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" });
  if (Math.abs(s) < 60) return "just now";
  if (Math.abs(s) < 3600) return rtf.format(-Math.round(s / 60), "minute");
  if (Math.abs(s) < 86400) return rtf.format(-Math.round(s / 3600), "hour");
  return rtf.format(-Math.round(s / 86400), "day");
}

export function countdownParts(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  return { d: Math.floor(t / 86400), h: Math.floor((t % 86400) / 3600), m: Math.floor((t % 3600) / 60), s: t % 60 };
}
export const pad = (n) => String(n).padStart(2, "0");

export const msToLap = (ms) => {
  if (ms == null) return "—";
  const m = Math.floor(ms / 60000), s = ((ms % 60000) / 1000).toFixed(3).padStart(6, "0");
  return m ? `${m}:${s}` : s;
};
export const num = (v, d = 0) => (v == null || Number.isNaN(v) ? "—" : Number(v).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: 0 }));
export const pts = (v) => (v == null ? "—" : Number.isInteger(v) ? String(v) : v.toFixed(1));

// Team colours: content/teams.json (via data/teams.json) first, then a stable hashed fallback.
let TEAM_COLORS = {};
export function setTeamColors(map) { TEAM_COLORS = map || {}; }
export function teamColor(cid) {
  if (TEAM_COLORS[cid]) return TEAM_COLORS[cid];
  let h = 0;
  for (const c of String(cid || "")) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 65% 55%)`;
}
export const tcStyle = (cid) => `--tc:${teamColor(cid)}`;

const FLAGS = {
  Australia: "🇦🇺", China: "🇨🇳", Japan: "🇯🇵", Bahrain: "🇧🇭", "Saudi Arabia": "🇸🇦", USA: "🇺🇸", "United States": "🇺🇸",
  Canada: "🇨🇦", Monaco: "🇲🇨", Spain: "🇪🇸", Austria: "🇦🇹", UK: "🇬🇧", "United Kingdom": "🇬🇧", Belgium: "🇧🇪",
  Hungary: "🇭🇺", Netherlands: "🇳🇱", Italy: "🇮🇹", Azerbaijan: "🇦🇿", Singapore: "🇸🇬", Mexico: "🇲🇽", Brazil: "🇧🇷",
  Qatar: "🇶🇦", UAE: "🇦🇪", "United Arab Emirates": "🇦🇪", Portugal: "🇵🇹", Turkey: "🇹🇷", France: "🇫🇷", Germany: "🇩🇪",
  Russia: "🇷🇺", Vietnam: "🇻🇳", Argentina: "🇦🇷", "South Africa": "🇿🇦", Korea: "🇰🇷", India: "🇮🇳", Malaysia: "🇲🇾", Thailand: "🇹🇭", Rwanda: "🇷🇼",
};
const NAT = {
  Dutch: "🇳🇱", British: "🇬🇧", Monegasque: "🇲🇨", Spanish: "🇪🇸", Mexican: "🇲🇽", Australian: "🇦🇺", Canadian: "🇨🇦",
  French: "🇫🇷", German: "🇩🇪", Finnish: "🇫🇮", Thai: "🇹🇭", Japanese: "🇯🇵", Chinese: "🇨🇳", Danish: "🇩🇰",
  American: "🇺🇸", Italian: "🇮🇹", "New Zealander": "🇳🇿", Brazilian: "🇧🇷", Argentine: "🇦🇷", Argentinian: "🇦🇷", Swiss: "🇨🇭",
  Austrian: "🇦🇹", Belgian: "🇧🇪", Polish: "🇵🇱", Russian: "🇷🇺", Swedish: "🇸🇪", Indian: "🇮🇳", Irish: "🇮🇪", Estonian: "🇪🇪",
};
export const flag = (country) => FLAGS[country] || "🏁";
export const natFlag = (nat) => NAT[nat] || "";

export function posClass(p) { return p === 1 ? "p1" : p === 2 ? "p2" : p === 3 ? "p3" : ""; }
export function formClass(t) {
  const n = parseInt(t, 10);
  if (Number.isNaN(n)) return "dnf";
  if (n === 1) return "w";
  if (n <= 3) return "pd";
  if (n <= 10) return "pts";
  return "";
}

/** Driver name cell with team colour bar, linking to profile. */
export function driverCell(d, { link = true, short = false } = {}) {
  const inner = `<b>${esc(short ? d.family || d.name : d.name)}</b> <span class="code">${esc(d.code || "")}</span>`;
  return link
    ? `<a class="drv" style="${tcStyle(d.constructorId)}" href="#/driver/${encodeURIComponent(d.driverId)}">${inner}</a>`
    : `<span class="drv" style="${tcStyle(d.constructorId)}">${inner}</span>`;
}

export function debounce(fn, ms = 200) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

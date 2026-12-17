#!/usr/bin/env python3
"""
fetch_f1_data.py — builds the static JSON files that power the Paddock Hub site.

Runs inside GitHub Actions (or locally). Reads ../config.json and ../content/*.json,
pulls from free public sources, and writes to ../data/:

  data/meta.json              run metadata, next race pointer, data version (cache-buster)
  data/schedule.json          season calendar, sessions (UTC), circuit info, winners/podiums
  data/standings.json         driver + constructor championship tables
  data/drivers.json           per-driver season aggregates (race-by-race, podiums, form, pit avg)
  data/teams.json             per-team season aggregates + hand-maintained facts
  data/races/<round>.json     deep-dive data: classification, quali, sprint, laps, pit stops, stints, weather
  data/tracks/<circuitId>.json  track outline (from OpenF1 car location data)
  data/news.json              unified RSS news with categories + BREAKING flags

Sources (no API keys): Jolpica F1 (Ergast successor), OpenF1, publisher RSS feeds.

Rate limiting / caching:
  * Every HTTP response is cached in .cache/http (persisted between runs by actions/cache)
    with a per-call TTL, so repeated runs mostly hit the disk.
  * Each API has a minimum interval between calls and a per-run call budget. When the
    budget runs out the script stops fetching that API and keeps what it already has;
    the next run continues (so an initial back-fill of a whole season spreads over a few runs).
  * Completed races are written once and re-fetched only until `refetch_completed_race_hours`
    after the race (to catch penalties / late data), then frozen ("final": true).

Usage:
  python scripts/fetch_f1_data.py                 # auto mode
  python scripts/fetch_f1_data.py --mode news     # news only (cheap)
  python scripts/fetch_f1_data.py --mode full     # ignore the fast-trigger shortcut
  python scripts/fetch_f1_data.py --fast          # as run by the 30-minute cron: news-only unless race weekend
"""
from __future__ import annotations

import argparse
import calendar
import datetime as dt
import hashlib
import html
import json
import os
import re
import statistics
import sys
import time
from pathlib import Path
from urllib.parse import quote, urlencode

import feedparser
import requests

ROOT = Path(__file__).resolve().parent.parent
CONFIG = json.loads((ROOT / "config.json").read_text("utf-8"))
DATA = ROOT / "data"
CONTENT = ROOT / "content"
CACHE_DIR = Path(os.environ.get("F1_CACHE_DIR", ROOT / ".cache" / "http"))
UTC = dt.timezone.utc
NOW = dt.datetime.now(UTC)
if os.environ.get("F1_FAKE_NOW"):  # testing hook
    NOW = dt.datetime.fromisoformat(os.environ["F1_FAKE_NOW"].replace("Z", "+00:00"))
USER_AGENT = "PaddockHub/1.0 (static fan site; GitHub Actions; +https://pages.github.com)"

CHANGED: list[str] = []


# ───────────────────────────── helpers ─────────────────────────────
def log(*args):
    print(*args, flush=True)


def iso(d: dt.datetime | None) -> str | None:
    return d.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ") if d else None


def parse_iso(s: str | None) -> dt.datetime | None:
    if not s:
        return None
    try:
        d = dt.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=UTC)


def jolpica_dt(date: str | None, time_: str | None) -> dt.datetime | None:
    if not date:
        return None
    return parse_iso(f"{date}T{time_ or '12:00:00Z'}")


def parse_laptime(s: str | None) -> int | None:
    """'1:23.456' / '83.456' / '23.4' -> milliseconds."""
    if not s:
        return None
    s = str(s).strip()
    try:
        parts = s.split(":")
        secs = 0.0
        for p in parts:
            secs = secs * 60 + float(p)
        return int(round(secs * 1000))
    except ValueError:
        return None


def to_int(v, default=None):
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def to_float(v, default=None):
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def load_json(path: Path, default=None):
    try:
        return json.loads(path.read_text("utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


VOLATILE_KEYS = {"generated_at", "fetched_at", "updated_at"}


def _strip_volatile(obj):
    if isinstance(obj, dict):
        return {k: _strip_volatile(v) for k, v in obj.items() if k not in VOLATILE_KEYS}
    if isinstance(obj, list):
        return [_strip_volatile(v) for v in obj]
    return obj


def write_json(path: Path, obj) -> bool:
    """Write only when the meaningful content changed (keeps git history quiet)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    old = load_json(path)
    if old is not None and _strip_volatile(old) == _strip_volatile(obj):
        return False
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), "utf-8")
    CHANGED.append(str(path.relative_to(ROOT)))
    return True


# ───────────────────────────── HTTP client ─────────────────────────────
class BudgetExceeded(Exception):
    pass


class Api:
    def __init__(self, name: str, base: str, min_interval: float, budget: int):
        self.name, self.base = name, base.rstrip("/")
        self.min_interval, self.budget = min_interval, budget
        self.calls = 0
        self._last = 0.0
        self.session = requests.Session()
        self.session.headers.update({"User-Agent": USER_AGENT, "Accept": "application/json"})

    def url(self, path: str, params: dict | None = None, raw_query: str | None = None) -> str:
        u = f"{self.base}/{path.lstrip('/')}"
        q = urlencode(params or {})
        if raw_query:
            q = f"{q}&{raw_query}" if q else raw_query
        return f"{u}?{q}" if q else u

    def get(self, path: str, params: dict | None = None, ttl: int = 3600, raw_query: str | None = None):
        url = self.url(path, params, raw_query)
        key = hashlib.sha1(url.encode()).hexdigest()
        cache_file = CACHE_DIR / f"{self.name}-{key}.json"
        if ttl > 0 and cache_file.exists() and time.time() - cache_file.stat().st_mtime < ttl:
            return json.loads(cache_file.read_text("utf-8"))
        if self.calls >= self.budget:
            raise BudgetExceeded(self.name)
        for attempt in range(4):
            wait = self.min_interval - (time.monotonic() - self._last)
            if wait > 0:
                time.sleep(wait)
            self._last = time.monotonic()
            self.calls += 1
            try:
                r = self.session.get(url, timeout=30)
            except requests.RequestException as e:
                log(f"  ! {self.name} network error ({e.__class__.__name__}) {url}")
                time.sleep(2 * (attempt + 1))
                continue
            if r.status_code == 429 or r.status_code >= 500:
                ra = r.headers.get("Retry-After", "")
                delay = float(ra) if ra.replace(".", "", 1).isdigit() else 5 * (attempt + 1)
                log(f"  ! {self.name} HTTP {r.status_code}, retrying in {delay:.0f}s")
                time.sleep(min(delay, 60))
                continue
            if r.status_code >= 400:
                log(f"  ! {self.name} HTTP {r.status_code} {url}")
                return None
            try:
                data = r.json()
            except ValueError:
                log(f"  ! {self.name} non-JSON response {url}")
                return None
            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            cache_file.write_text(json.dumps(data), "utf-8")
            return data
        if cache_file.exists():
            log(f"  ~ {self.name} using stale cache for {url}")
            return json.loads(cache_file.read_text("utf-8"))
        return None


RL = CONFIG["rate_limits"]
JOL = Api("jolpica", CONFIG["apis"]["jolpica"], RL["jolpica_min_interval_s"], RL["jolpica_budget_per_run"])
OF1 = Api("openf1", CONFIG["apis"]["openf1"], RL["openf1_min_interval_s"], RL["openf1_budget_per_run"])


def openf1(endpoint: str, params: dict, ttl: int, raw_query: str | None = None) -> list:
    d = OF1.get(endpoint, params, ttl=ttl, raw_query=raw_query)
    return d if isinstance(d, list) else []


# ───────────────────────────── Jolpica ─────────────────────────────
LIST_KEYS = ("Results", "QualifyingResults", "SprintResults", "PitStops")


def jolpica_pages(path: str, ttl: int) -> list[dict]:
    """Fetch all pages (Jolpica caps limit at 100)."""
    pages, offset = [], 0
    while True:
        d = JOL.get(f"{path}.json", {"limit": 100, "offset": offset}, ttl=ttl)
        if not d or "MRData" not in d:
            break
        mr = d["MRData"]
        pages.append(mr)
        total, limit = to_int(mr.get("total"), 0), to_int(mr.get("limit"), 100) or 100
        offset += limit
        if offset >= total:
            break
    return pages


def merge_races(pages: list[dict]) -> list[dict]:
    """Merge paginated RaceTable pages (a race's results can be split across pages)."""
    races: dict[tuple, dict] = {}
    order = []
    for mr in pages:
        for race in mr.get("RaceTable", {}).get("Races", []):
            k = (race.get("season"), race.get("round"))
            if k not in races:
                base = dict(race)
                for key in LIST_KEYS:
                    if key in base:
                        base[key] = list(base[key])
                if "Laps" in base:
                    base["Laps"] = [dict(l, Timings=list(l.get("Timings", []))) for l in base["Laps"]]
                races[k] = base
                order.append(k)
                continue
            base = races[k]
            for key in LIST_KEYS:
                if key in race:
                    base.setdefault(key, []).extend(race[key])
            if "Laps" in race:
                by_num = {l["number"]: l for l in base.setdefault("Laps", [])}
                for lap in race["Laps"]:
                    if lap["number"] in by_num:
                        by_num[lap["number"]]["Timings"].extend(lap.get("Timings", []))
                    else:
                        nl = dict(lap, Timings=list(lap.get("Timings", [])))
                        base["Laps"].append(nl)
                        by_num[lap["number"]] = nl
    return [races[k] for k in order]


def jolpica_races(path: str, ttl: int) -> list[dict]:
    return merge_races(jolpica_pages(path, ttl))


def norm_driver(d: dict) -> dict:
    return {
        "driverId": d.get("driverId"),
        "code": d.get("code") or (d.get("familyName", "")[:3].upper()),
        "number": d.get("permanentNumber"),
        "name": f"{d.get('givenName', '')} {d.get('familyName', '')}".strip(),
        "given": d.get("givenName"),
        "family": d.get("familyName"),
        "nationality": d.get("nationality"),
        "dob": d.get("dateOfBirth"),
    }


def norm_result(r: dict) -> dict:
    fl = r.get("FastestLap") or {}
    return {
        **norm_driver(r.get("Driver", {})),
        "carNumber": r.get("number"),
        "position": to_int(r.get("position")),
        "positionText": r.get("positionText"),
        "points": to_float(r.get("points"), 0.0),
        "grid": to_int(r.get("grid"), 0),
        "laps": to_int(r.get("laps"), 0),
        "status": r.get("status"),
        "time": (r.get("Time") or {}).get("time"),
        "millis": to_int((r.get("Time") or {}).get("millis")),
        "constructorId": (r.get("Constructor") or {}).get("constructorId"),
        "team": (r.get("Constructor") or {}).get("name"),
        "fastestLap": {
            "rank": to_int(fl.get("rank")),
            "lap": to_int(fl.get("lap")),
            "time": (fl.get("Time") or {}).get("time"),
            "ms": parse_laptime((fl.get("Time") or {}).get("time")),
        } if fl else None,
    }


# ───────────────────────────── content (hand-maintained) ─────────────────────────────
TEAM_CONTENT = load_json(CONTENT / "teams.json", {}).get("teams", {})
TEAM_ALIAS = {}
for tid, t in TEAM_CONTENT.items():
    TEAM_ALIAS[tid] = tid
    for a in t.get("aliases", []):
        TEAM_ALIAS[a] = tid
CIRCUIT_CONTENT = load_json(CONTENT / "circuits.json", {}).get("circuits", {})


def team_content(cid: str) -> dict:
    return TEAM_CONTENT.get(TEAM_ALIAS.get(cid, cid), {})


# ───────────────────────────── season + schedule ─────────────────────────────
SESSION_MAP = [
    ("FirstPractice", "fp1", "Practice 1", 60),
    ("SecondPractice", "fp2", "Practice 2", 60),
    ("ThirdPractice", "fp3", "Practice 3", 60),
    ("SprintQualifying", "sq", "Sprint Qualifying", 45),
    ("SprintShootout", "sq", "Sprint Shootout", 45),
    ("Sprint", "sprint", "Sprint", 45),
    ("Qualifying", "quali", "Qualifying", 60),
]
RACE_DURATION_MIN = 120


def build_race_entry(race: dict) -> dict:
    sessions = []
    for key, short, name, dur in SESSION_MAP:
        if key in race:
            start = jolpica_dt(race[key].get("date"), race[key].get("time"))
            sessions.append({"key": short, "name": name, "start": iso(start), "minutes": dur})
    race_start = jolpica_dt(race.get("date"), race.get("time"))
    sessions.append({"key": "race", "name": "Grand Prix", "start": iso(race_start), "minutes": RACE_DURATION_MIN})
    sessions.sort(key=lambda s: s["start"] or "")
    c = race.get("Circuit", {})
    loc = c.get("Location", {})
    cid = c.get("circuitId")
    cc = CIRCUIT_CONTENT.get(cid, {})
    first = parse_iso(sessions[0]["start"]) if sessions else race_start
    end = race_start + dt.timedelta(minutes=RACE_DURATION_MIN + 60) if race_start else None
    status = "upcoming"
    if end and NOW > end:
        status = "completed"
    elif first and race_start and first - dt.timedelta(hours=2) <= NOW <= (end or NOW):
        status = "live"
    return {
        "season": to_int(race.get("season")),
        "round": to_int(race.get("round")),
        "name": race.get("raceName"),
        "url": race.get("url"),
        "circuit": {
            "id": cid,
            "name": c.get("circuitName"),
            "locality": loc.get("locality"),
            "country": loc.get("country"),
            "lat": to_float(loc.get("lat")),
            "lng": to_float(loc.get("long")),
            "length_km": cc.get("length_km"),
            "laps": cc.get("laps"),
            "overtake_zones": cc.get("overtake_zones"),
            "first_gp": cc.get("first_gp"),
        },
        "sessions": sessions,
        "race_start": iso(race_start),
        "first_session": iso(first),
        "is_sprint": any(s["key"] == "sprint" for s in sessions),
        "status": status,
    }


def resolve_season() -> int:
    s = str(CONFIG.get("season", "auto")).lower()
    return NOW.year if s in ("auto", "current") else int(s)


def fetch_schedule(season: int) -> list[dict]:
    races = jolpica_races(f"{season}/races", ttl=6 * 3600)
    return [build_race_entry(r) for r in races]


def in_weekend(race: dict) -> bool:
    cfg = CONFIG["schedule"]
    first, rs = parse_iso(race.get("first_session")), parse_iso(race.get("race_start"))
    if not first or not rs:
        return False
    return first - dt.timedelta(days=cfg["weekend_days_before_first_session"]) <= NOW <= rs + dt.timedelta(days=cfg["weekend_days_after_race"])


def find_next(races: list[dict]) -> dict | None:
    for r in sorted(races, key=lambda r: (r["season"], r["round"])):
        if r["status"] != "completed":
            return r
    return None


# ───────────────────────────── OpenF1 session matching ─────────────────────────────
def openf1_sessions(year: int) -> list[dict]:
    ttl = 6 * 3600 if year >= NOW.year else 30 * 86400
    return [s for s in openf1("sessions", {"year": year}, ttl=ttl) if isinstance(s, dict)]


def match_session(sessions: list[dict], when: str | None, name: str) -> dict | None:
    """Find the OpenF1 session with this name starting within 1 day of `when`."""
    t = parse_iso(when)
    if not t:
        return None
    best = None
    for s in sessions:
        if s.get("session_name") != name:
            continue
        st = parse_iso(s.get("date_start"))
        if st and abs((st - t).total_seconds()) < 86400 and (best is None or abs((st - t).total_seconds()) < abs((parse_iso(best["date_start"]) - t).total_seconds())):
            best = s
    return best


# ───────────────────────────── per-race deep dive ─────────────────────────────
def build_round(season: int, race: dict, of1_sessions: list[dict]) -> dict | None:
    rnd = race["round"]
    log(f"  · round {rnd}: {race['name']}")
    res = jolpica_races(f"{season}/{rnd}/results", ttl=1800)
    if not res or not res[0].get("Results"):
        log("    results not published yet")
        return None
    results = [norm_result(r) for r in res[0]["Results"]]
    results.sort(key=lambda r: r["position"] or 99)

    q = jolpica_races(f"{season}/{rnd}/qualifying", ttl=6 * 3600)
    qualifying = []
    for r in (q[0].get("QualifyingResults", []) if q else []):
        qualifying.append({
            **norm_driver(r.get("Driver", {})),
            "position": to_int(r.get("position")),
            "constructorId": (r.get("Constructor") or {}).get("constructorId"),
            "team": (r.get("Constructor") or {}).get("name"),
            "q1": r.get("Q1"), "q2": r.get("Q2"), "q3": r.get("Q3"),
        })
    qualifying.sort(key=lambda r: r["position"] or 99)

    sprint = []
    if race.get("is_sprint"):
        sp = jolpica_races(f"{season}/{rnd}/sprint", ttl=6 * 3600)
        sprint = [norm_result(r) for r in (sp[0].get("SprintResults", []) if sp else [])]
        sprint.sort(key=lambda r: r["position"] or 99)

    ps = jolpica_races(f"{season}/{rnd}/pitstops", ttl=1800)
    pitstops = []
    for p in (ps[0].get("PitStops", []) if ps else []):
        pitstops.append({
            "driverId": p.get("driverId"),
            "lap": to_int(p.get("lap")),
            "stop": to_int(p.get("stop")),
            "time": p.get("time"),
            "duration_s": round(parse_laptime(p.get("duration")) / 1000, 3) if parse_laptime(p.get("duration")) else None,
        })

    laps_out: dict[str, list] = {}
    lp = jolpica_races(f"{season}/{rnd}/laps", ttl=1800)
    for lap in (lp[0].get("Laps", []) if lp else []):
        n = to_int(lap.get("number"))
        for t in lap.get("Timings", []):
            laps_out.setdefault(t["driverId"], []).append([n, to_int(t.get("position")), parse_laptime(t.get("time"))])
    for v in laps_out.values():
        v.sort(key=lambda x: x[0])

    out = {
        "season": season,
        "round": rnd,
        "name": race["name"],
        "circuitId": race["circuit"]["id"],
        "race_start": race["race_start"],
        "results": results,
        "qualifying": qualifying,
        "sprint": sprint,
        "pitstops": pitstops,
        "laps": laps_out,
        "stints": [],
        "openf1_pits": [],
        "weather": None,
        "team_colors": {},
        "openf1_session_key": None,
        "fetched_at": iso(NOW),
    }

    # OpenF1 enrichment (tyre stints, pit lane times, weather, official team colours)
    try:
        sess = match_session(of1_sessions, race["race_start"], "Race")
        if sess:
            sk = sess["session_key"]
            out["openf1_session_key"] = sk
            num_to_id = {str(r["carNumber"]): r["driverId"] for r in results}
            num_to_team = {str(r["carNumber"]): r["constructorId"] for r in results}
            ttl = 3600 if NOW - parse_iso(race["race_start"]) < dt.timedelta(days=3) else 30 * 86400
            for d in openf1("drivers", {"session_key": sk}, ttl=ttl):
                tc, num = d.get("team_colour"), str(d.get("driver_number"))
                if tc and num in num_to_team:
                    out["team_colors"][num_to_team[num]] = f"#{tc.lstrip('#')}"
            laps_by_driver = {r["driverId"]: r["laps"] for r in results}
            for s in openf1("stints", {"session_key": sk}, ttl=ttl):
                did = num_to_id.get(str(s.get("driver_number")))
                if not did:
                    continue
                out["stints"].append({
                    "driverId": did,
                    "stint": to_int(s.get("stint_number")),
                    "compound": (s.get("compound") or "UNKNOWN").upper(),
                    "lapStart": to_int(s.get("lap_start")),
                    "lapEnd": to_int(s.get("lap_end")) or laps_by_driver.get(did),
                    "tyreAge": to_int(s.get("tyre_age_at_start"), 0),
                })
            for p in openf1("pit", {"session_key": sk}, ttl=ttl):
                did = num_to_id.get(str(p.get("driver_number")))
                if not did:
                    continue
                out["openf1_pits"].append({
                    "driverId": did,
                    "lap": to_int(p.get("lap_number")),
                    "lane_s": to_float(p.get("lane_duration")) or to_float(p.get("pit_duration")),
                    "stop_s": to_float(p.get("stop_duration")),
                })
            w = openf1("weather", {"session_key": sk}, ttl=ttl)
            if w:
                def rng(k):
                    vals = [to_float(x.get(k)) for x in w if to_float(x.get(k))]  # 0 = sensor dropout
                    return [round(min(vals), 1), round(max(vals), 1)] if vals else None
                out["weather"] = {
                    "air_c": rng("air_temperature"),
                    "track_c": rng("track_temperature"),
                    "humidity": rng("humidity"),
                    "wind_ms": rng("wind_speed"),
                    "rain": any(to_float(x.get("rainfall"), 0) > 0 for x in w),
                }
        else:
            log("    no matching OpenF1 race session (yet)")
    except BudgetExceeded:
        log("    OpenF1 budget reached — enrichment will finish next run")
    out["stints"].sort(key=lambda s: (s["driverId"], s["stint"] or 0))
    rs = parse_iso(race["race_start"])
    # freeze after the re-fetch window (penalties settled, OpenF1 back-filled)
    out["final"] = bool(rs and NOW - rs > dt.timedelta(hours=CONFIG["schedule"]["refetch_completed_race_hours"]))
    return out


# ───────────────────────────── circuits: lap records + track outlines ─────────────────────────────
def lap_record(circuit_id: str) -> dict | None:
    races = jolpica_races(f"circuits/{circuit_id}/fastest/1/results", ttl=7 * 86400)
    best = None
    for race in races:
        for r in race.get("Results", []):
            fl = r.get("FastestLap") or {}
            ms = parse_laptime((fl.get("Time") or {}).get("time"))
            if ms and (best is None or ms < best["ms"]):
                d = r.get("Driver", {})
                best = {"time": fl["Time"]["time"], "ms": ms, "driver": f"{d.get('givenName', '')} {d.get('familyName', '')}".strip(), "season": to_int(race.get("season"))}
    return best


def build_track(circuit_id: str, candidates: list[dict]) -> dict | None:
    for sess in candidates[:2]:
        sk = sess["session_key"]
        laps = openf1("laps", {"session_key": sk, "lap_number": 5}, ttl=90 * 86400)
        lap = next((l for l in laps if l.get("date_start") and l.get("lap_duration") and not l.get("is_pit_out_lap")), None)
        if not lap:
            continue
        start = parse_iso(lap["date_start"])
        end = start + dt.timedelta(seconds=float(lap["lap_duration"]))
        fmt = lambda d: quote(d.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3], safe=":.-T")
        raw = f"date>={fmt(start)}&date<={fmt(end)}"
        loc = openf1("location", {"session_key": sk, "driver_number": lap["driver_number"]}, ttl=90 * 86400, raw_query=raw)
        pts = [(p["x"], p["y"]) for p in loc if p.get("x") is not None and not (p.get("x") == 0 and p.get("y") == 0)]
        if len(pts) < 40:
            continue
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
        span = max(maxx - minx, maxy - miny) or 1
        scale = 1000 / span
        step = max(1, len(pts) // 400)
        norm = [[round((x - minx) * scale, 1), round((maxy - y) * scale, 1)] for x, y in pts[::step]]
        return {
            "circuitId": circuit_id,
            "viewBox": [round((maxx - minx) * scale, 1), round((maxy - miny) * scale, 1)],
            "points": norm,
            "source": {"session_key": sk, "year": sess.get("year"), "location": sess.get("location")},
        }
    return None


def circuit_sessions_map(season: int, current_sched: list[dict]) -> dict[str, list[dict]]:
    """circuitId -> finished OpenF1 race sessions at that circuit (newest first), matched by date."""
    years = CONFIG["schedule"].get("track_history_years", 3)
    by_circuit_key: dict[int, list[dict]] = {}
    circuit_key_for: dict[str, int] = {}
    for year in range(season, season - years, -1):
        sched = current_sched if year == season else fetch_schedule(year)
        sessions = openf1_sessions(year)
        for s in sessions:
            if s.get("session_name") == "Race" and parse_iso(s.get("date_end")) and parse_iso(s["date_end"]) < NOW:
                by_circuit_key.setdefault(s.get("circuit_key"), []).append(s)
        for race in sched:
            m = match_session(sessions, race["race_start"], "Race")
            if m and race["circuit"]["id"] not in circuit_key_for:
                circuit_key_for[race["circuit"]["id"]] = m.get("circuit_key")
    out = {}
    for cid, ck in circuit_key_for.items():
        out[cid] = sorted(by_circuit_key.get(ck, []), key=lambda s: s.get("date_start", ""), reverse=True)
    return out


# ───────────────────────────── standings + aggregates ─────────────────────────────
def fetch_standings(season: int) -> dict | None:
    dpages = jolpica_pages(f"{season}/driverStandings", ttl=1800)
    cpages = jolpica_pages(f"{season}/constructorStandings", ttl=1800)
    if not dpages and not cpages:
        return None
    drivers, constructors, rnd = [], [], None
    for mr in dpages:
        for sl in mr.get("StandingsTable", {}).get("StandingsLists", []):
            rnd = to_int(sl.get("round"))
            for d in sl.get("DriverStandings", []):
                cons = (d.get("Constructors") or [{}])[-1]
                drivers.append({
                    **norm_driver(d.get("Driver", {})),
                    "position": to_int(d.get("position")),
                    "positionText": d.get("positionText"),
                    "points": to_float(d.get("points"), 0.0),
                    "wins": to_int(d.get("wins"), 0),
                    "constructorId": cons.get("constructorId"),
                    "team": cons.get("name"),
                })
    for mr in cpages:
        for sl in mr.get("StandingsTable", {}).get("StandingsLists", []):
            for c in sl.get("ConstructorStandings", []):
                con = c.get("Constructor", {})
                constructors.append({
                    "constructorId": con.get("constructorId"),
                    "name": con.get("name"),
                    "nationality": con.get("nationality"),
                    "position": to_int(c.get("position")),
                    "positionText": c.get("positionText"),
                    "points": to_float(c.get("points"), 0.0),
                    "wins": to_int(c.get("wins"), 0),
                })
    drivers.sort(key=lambda d: d["position"] or 99)
    constructors.sort(key=lambda d: d["position"] or 99)
    return {"season": season, "round": rnd, "drivers": drivers, "constructors": constructors, "generated_at": iso(NOW)}


def build_aggregates(season: int, standings: dict, season_drivers: list[dict], round_files: list[dict]) -> tuple[dict, dict]:
    drivers: dict[str, dict] = {}
    teams: dict[str, dict] = {}

    for d in season_drivers:
        drivers.setdefault(d["driverId"], {**d, "results": [], "sprints": []})
    for s in standings.get("drivers", []):
        e = drivers.setdefault(s["driverId"], {**{k: s[k] for k in ("driverId", "code", "number", "name", "given", "family", "nationality")}, "results": [], "sprints": []})
        e.update({"position": s["position"], "points": s["points"], "wins": s["wins"], "constructorId": s["constructorId"], "team": s["team"]})

    pit_by_driver: dict[str, list[float]] = {}
    pit_by_team: dict[str, list[float]] = {}
    team_colors: dict[str, str] = {}

    for rf in sorted(round_files, key=lambda r: r["round"]):
        team_colors.update(rf.get("team_colors") or {})
        driver_team = {}
        for r in rf["results"]:
            e = drivers.setdefault(r["driverId"], {k: r.get(k) for k in ("driverId", "code", "number", "name", "given", "family", "nationality")} | {"results": [], "sprints": []})
            e.setdefault("constructorId", r["constructorId"])
            e.setdefault("team", r["team"])
            driver_team[r["driverId"]] = r["constructorId"]
            e["results"].append({
                "round": rf["round"], "race": rf["name"], "grid": r["grid"], "position": r["position"],
                "positionText": r["positionText"], "points": r["points"], "status": r["status"],
                "constructorId": r["constructorId"], "fastestLapRank": (r.get("fastestLap") or {}).get("rank"),
            })
            t = teams.setdefault(r["constructorId"], {"constructorId": r["constructorId"], "name": r["team"], "rounds": {}, "podiums": 0, "drivers": []})
            t["rounds"].setdefault(str(rf["round"]), {"race": rf["name"], "points": 0.0, "best": None})
            tr = t["rounds"][str(rf["round"])]
            tr["points"] += r["points"]
            if r["position"] and (tr["best"] is None or r["position"] < tr["best"]):
                tr["best"] = r["position"]
            if r["position"] and r["position"] <= 3:
                t["podiums"] += 1
        for r in rf.get("sprint") or []:
            e = drivers.get(r["driverId"])
            if e:
                e["sprints"].append({"round": rf["round"], "position": r["position"], "positionText": r["positionText"], "points": r["points"]})
            t = teams.get(r["constructorId"])
            if t:
                t["rounds"].setdefault(str(rf["round"]), {"race": rf["name"], "points": 0.0, "best": None})["points"] += r["points"]
        for p in rf.get("pitstops") or []:
            if p.get("duration_s") and p["duration_s"] < 60:  # ignore red-flag / garage stops
                pit_by_driver.setdefault(p["driverId"], []).append(p["duration_s"])
                if p["driverId"] in driver_team:
                    pit_by_team.setdefault(driver_team[p["driverId"]], []).append(p["duration_s"])

    for did, e in drivers.items():
        res = e["results"]
        finishes = [r["position"] for r in res if r["position"] and (r["positionText"] or "").isdigit()]
        e["podiums"] = sum(1 for r in res if r["position"] and r["position"] <= 3 and (r["positionText"] or "").isdigit())
        e["race_wins"] = sum(1 for r in res if r["position"] == 1)
        e["dnfs"] = sum(1 for r in res if not (r["positionText"] or "").isdigit())
        e["avg_finish"] = round(statistics.mean(finishes), 1) if finishes else None
        grids = [r["grid"] for r in res if r["grid"]]
        e["avg_grid"] = round(statistics.mean(grids), 1) if grids else None
        e["form"] = [r["positionText"] for r in res[-5:]]
        p = pit_by_driver.get(did, [])
        e["pit_avg_s"] = round(statistics.mean(p), 2) if p else None
        e["pit_count"] = len(p)
        e.setdefault("points", 0.0)
        e.setdefault("position", None)
        e.setdefault("wins", 0)

    for c in standings.get("constructors", []):
        t = teams.setdefault(c["constructorId"], {"constructorId": c["constructorId"], "name": c["name"], "rounds": {}, "podiums": 0, "drivers": []})
        t.update({"position": c["position"], "points": c["points"], "wins": c["wins"], "nationality": c.get("nationality")})
    for tid, t in teams.items():
        meta = team_content(tid)
        t["meta"] = {k: meta.get(k) for k in ("short", "chassis", "power_unit", "principal", "base", "news_keywords")}
        t["color"] = meta.get("color") or team_colors.get(tid)
        # current line-up: drivers whose latest team is this one
        t["drivers"] = sorted(
            [d["driverId"] for d in drivers.values() if d.get("constructorId") == tid],
            key=lambda x: drivers[x].get("position") or 99,
        )
        p = pit_by_team.get(tid, [])
        t["pit_avg_s"] = round(statistics.mean(p), 2) if p else None
        t["pit_best_s"] = round(min(p), 2) if p else None
        t["pit_count"] = len(p)
        t.setdefault("points", 0.0)
        t.setdefault("position", None)
        t.setdefault("wins", 0)
    for d in drivers.values():
        d["color"] = teams.get(d.get("constructorId"), {}).get("color")
    return drivers, teams


# ───────────────────────────── news ─────────────────────────────
TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")


def clean_text(s: str | None) -> str:
    return WS_RE.sub(" ", html.unescape(TAG_RE.sub(" ", s or ""))).strip()


def kw_regex(words: list[str]) -> re.Pattern:
    return re.compile(r"\b(" + "|".join(re.escape(w) for w in words) + r")\b", re.I)


def entry_image(e) -> str | None:
    for key in ("media_content", "media_thumbnail"):
        for m in e.get(key, []) or []:
            if m.get("url"):
                return m["url"]
    for l in e.get("links", []) or []:
        if l.get("rel") == "enclosure" and str(l.get("type", "")).startswith("image") and l.get("href"):
            return l["href"]
    for enc in e.get("enclosures", []) or []:
        if str(enc.get("type", "")).startswith("image") and enc.get("href"):
            return enc["href"]
    html_bits = (e.get("summary", "") or "") + "".join(c.get("value", "") for c in (e.get("content") or []))
    m = re.search(r'<img[^>]+src="(https?://[^"]+)"', html_bits)
    return m.group(1) if m else None


OG_RE = re.compile(r'<meta[^>]+(?:property|name)=["\'](?:og:image|twitter:image)(?::src)?["\'][^>]*>', re.I)
CONTENT_RE = re.compile(r'content=["\']([^"\']+)["\']', re.I)


def page_image(session: requests.Session, url: str) -> str | None:
    """Fallback for feeds without images: the article's social preview image (og:image)."""
    try:
        r = session.get(url, timeout=10, headers={"Accept": "text/html"})
        if r.status_code >= 400:
            return None
        head = r.text[:200_000]
    except Exception:  # noqa: BLE001
        return None
    for tag in OG_RE.findall(head):
        m = CONTENT_RE.search(tag)
        if m and m.group(1).startswith("http"):
            return html.unescape(m.group(1))
    return None


def fetch_news() -> dict:
    cfg = CONFIG["news"]
    prev = load_json(DATA / "news.json", {}) or {}
    items: dict[str, dict] = {i["id"]: i for i in prev.get("items", [])}
    breaking_re = kw_regex(cfg["breaking_keywords"])
    cat_res = {k: kw_regex(v) for k, v in cfg["categories"].items()}
    feed_status = []
    session = requests.Session()
    session.headers.update({"User-Agent": USER_AGENT})
    for feed in cfg["feeds"]:
        try:
            r = session.get(feed["url"], timeout=20)
            r.raise_for_status()
            parsed = feedparser.parse(r.content)
        except Exception as e:  # noqa: BLE001 — one bad feed must not break the run
            log(f"  ! feed {feed['name']}: {e.__class__.__name__}")
            feed_status.append({"name": feed["name"], "ok": False})
            continue
        n = 0
        for e in parsed.entries[: cfg.get("items_per_feed", 40)]:
            title, link = clean_text(e.get("title")), e.get("link")
            if not title or not link:
                continue
            if feed.get("require_keywords") and not kw_regex(feed["require_keywords"]).search(title + " " + e.get("summary", "")):
                continue
            iid = hashlib.sha1(link.split("?")[0].rstrip("/").encode()).hexdigest()[:16]
            t = e.get("published_parsed") or e.get("updated_parsed")
            published = dt.datetime.fromtimestamp(calendar.timegm(t), UTC) if t else None
            if published and published > NOW + dt.timedelta(minutes=10):
                published = NOW
            old = items.get(iid)
            published_iso = iso(published) if published else (old or {}).get("published") or iso(NOW)
            summary = clean_text(e.get("summary") or e.get("description"))
            if len(summary) > 280:
                summary = summary[:277].rsplit(" ", 1)[0] + "…"
            items[iid] = {
                "id": iid,
                "title": title,
                "link": link,
                "source": feed["name"],
                "published": published_iso,
                "summary": summary,
                "image": entry_image(e) or (old or {}).get("image"),
                "image_checked": (old or {}).get("image_checked", False),
            }
            n += 1
        feed_status.append({"name": feed["name"], "ok": True, "items": n})
        log(f"  · {feed['name']}: {n} items")

    cutoff = NOW - dt.timedelta(days=cfg["max_age_days"])
    lookups = 0
    for it in sorted(items.values(), key=lambda i: i["published"], reverse=True):
        if it.get("image") or it.get("image_checked") or (parse_iso(it["published"]) or NOW) < cutoff:
            continue
        if lookups >= cfg.get("image_lookups_per_run", 40):
            break
        lookups += 1
        it["image"] = page_image(session, it["link"])
        it["image_checked"] = True
        time.sleep(0.3)
    if lookups:
        log(f"  · looked up {lookups} article preview images")
    seen_titles, out = set(), []
    for it in sorted(items.values(), key=lambda i: i["published"], reverse=True):
        pub = parse_iso(it["published"]) or NOW
        if pub < cutoff:
            continue
        tkey = re.sub(r"[^a-z0-9]", "", it["title"].lower())[:70]
        if tkey in seen_titles:
            continue
        seen_titles.add(tkey)
        text = f"{it['title']} {it.get('summary', '')}"
        cats = [k for k, rx in cat_res.items() if rx.search(text)]
        m = breaking_re.search(it["title"])
        it["categories"] = cats
        it["priority"] = bool(m)
        it["matched_keyword"] = m.group(1) if m else None
        it["breaking"] = bool(m) and (NOW - pub) <= dt.timedelta(hours=cfg["breaking_window_hours"])
        out.append(it)
        if len(out) >= cfg["max_items"]:
            break
    return {
        "generated_at": iso(NOW),
        "breaking_window_hours": cfg["breaking_window_hours"],
        "feeds": feed_status,
        "items": out,
    }


# ───────────────────────────── main ─────────────────────────────
def run_full(season: int, meta: dict) -> None:
    log(f"▶ Schedule {season}")
    races = fetch_schedule(season)
    if not races and str(CONFIG.get("season", "auto")).lower() in ("auto", "current"):
        log(f"  no {season} calendar yet — falling back to {season - 1}")
        season -= 1
        races = fetch_schedule(season)
    if not races:
        log("  ! schedule unavailable; keeping previous data")
        return
    meta["season"] = season

    upcoming_season = []
    if all(r["status"] == "completed" for r in races):
        try:
            upcoming_season = fetch_schedule(season + 1)
        except BudgetExceeded:
            pass

    # previously built per-round files
    races_dir = DATA / "races"
    existing = {}
    for f in races_dir.glob("*.json"):
        d = load_json(f)
        if d and d.get("season") == season:
            existing[d["round"]] = d
    for f in races_dir.glob("*.json"):  # clear rounds left over from a previous season
        d = load_json(f)
        if d and d.get("season") != season:
            f.unlink()
            CHANGED.append(str(f.relative_to(ROOT)))

    # OpenF1 session list for the season (one call, cached 6h)
    of1_sessions = []
    try:
        of1_sessions = openf1_sessions(season)
    except BudgetExceeded:
        pass

    log("▶ Standings")
    standings = fetch_standings(season) or load_json(DATA / "standings.json", {"drivers": [], "constructors": []})
    write_json(DATA / "standings.json", standings)
    season_drivers = []
    for mr in jolpica_pages(f"{season}/drivers", ttl=24 * 3600):
        season_drivers += [norm_driver(d) for d in mr.get("DriverTable", {}).get("Drivers", [])]

    log("▶ Race deep-dives")
    completed = [r for r in races if r["status"] == "completed"]
    todo = [r for r in sorted(completed, key=lambda r: r["round"], reverse=True) if not (existing.get(r["round"]) or {}).get("final")]
    for race in todo:
        if JOL.budget - JOL.calls < 25:  # keep headroom; the rest back-fills next run
            log("  call budget nearly used — remaining rounds next run")
            break
        try:
            rf = build_round(season, race, of1_sessions)
        except BudgetExceeded as e:
            log(f"  budget reached for {e} — remaining rounds next run")
            break
        if rf:
            existing[race["round"]] = rf
            write_json(races_dir / f"{race['round']}.json", rf)

    # winners / podiums / analysis flag into schedule
    for race in races:
        rf = existing.get(race["round"])
        race["has_analysis"] = bool(rf)
        if rf:
            race["podium"] = [{"driverId": r["driverId"], "code": r["code"], "name": r["name"], "constructorId": r["constructorId"], "team": r["team"], "time": r["time"] or r["status"]} for r in rf["results"][:3]]
            race["circuit"]["laps"] = race["circuit"]["laps"] or (rf["results"][0]["laps"] if rf["results"] else None)

    log("▶ Circuits")
    prev_sched = load_json(DATA / "schedule.json", {}) or {}
    prev_records = {r["circuit"]["id"]: r["circuit"].get("lap_record") for r in prev_sched.get("races", []) + prev_sched.get("upcoming_season", [])}
    tracks_dir = DATA / "tracks"
    try:
        for race in races + upcoming_season:
            cid = race["circuit"]["id"]
            race["circuit"]["lap_record"] = lap_record(cid) or prev_records.get(cid)
    except BudgetExceeded:
        for race in races + upcoming_season:
            race["circuit"].setdefault("lap_record", prev_records.get(race["circuit"]["id"]))
    missing_tracks = sorted({r["circuit"]["id"] for r in races + upcoming_season if not (tracks_dir / f"{r['circuit']['id']}.json").exists()})
    if missing_tracks:
        try:
            cmap = circuit_sessions_map(season, races)
            for cid in missing_tracks:
                t = build_track(cid, cmap.get(cid, []))
                if t:
                    write_json(tracks_dir / f"{cid}.json", t)
                    log(f"  · track outline {cid}")
        except BudgetExceeded:
            log("  budget reached — remaining track outlines next run")
    for race in races + upcoming_season:
        race["circuit"]["has_track"] = (tracks_dir / f"{race['circuit']['id']}.json").exists()

    nxt = find_next(races) or find_next(upcoming_season)
    meta["next_race"] = {"season": nxt["season"], "round": nxt["round"]} if nxt else None
    meta["is_race_weekend"] = any(in_weekend(r) for r in races + upcoming_season)
    meta["last_completed_round"] = max([r["round"] for r in completed], default=None)
    write_json(DATA / "schedule.json", {"season": season, "races": races, "upcoming_season": upcoming_season, "generated_at": iso(NOW)})

    log("▶ Aggregates")
    drivers, teams = build_aggregates(season, standings, season_drivers, list(existing.values()))
    write_json(DATA / "drivers.json", {"season": season, "drivers": drivers, "generated_at": iso(NOW)})
    write_json(DATA / "teams.json", {"season": season, "teams": teams, "generated_at": iso(NOW)})


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["auto", "full", "news"], default=os.environ.get("F1_MODE", "auto"))
    ap.add_argument("--fast", action="store_true", default=os.environ.get("F1_TRIGGER") == "fast",
                    help="Triggered by the 30-min cron: only news unless it is a race weekend")
    args = ap.parse_args()

    meta = load_json(DATA / "meta.json", {}) or {}
    season = resolve_season()
    mode = args.mode
    if mode == "auto" and args.fast:
        prev_sched = load_json(DATA / "schedule.json", {}) or {}
        weekend = any(in_weekend(r) for r in prev_sched.get("races", []) + prev_sched.get("upcoming_season", []))
        mode = "full" if weekend or not prev_sched else "news"
        log(f"Fast trigger — race weekend: {weekend} → {mode}")
    elif mode == "auto":
        mode = "full"

    log(f"Paddock Hub data update · {iso(NOW)} · season {season} · mode {mode}")
    if mode == "full":
        try:
            run_full(season, meta)
        except BudgetExceeded as e:
            log(f"budget reached ({e}); partial update kept")
        except Exception as e:  # keep news + meta flowing even if a source misbehaves
            log(f"! full update failed: {e!r}")
            import traceback; traceback.print_exc()

    log("▶ News")
    try:
        write_json(DATA / "news.json", fetch_news())
    except Exception as e:  # noqa: BLE001
        log(f"! news failed: {e!r}")

    meta.update({
        "generated_at": iso(NOW),
        "mode": mode,
        "api_calls": {"jolpica": JOL.calls, "openf1": OF1.calls},
    })
    meta.setdefault("season", season)
    if CHANGED or not meta.get("data_version"):
        meta["data_version"] = iso(NOW)
        meta["updated_at"] = iso(NOW)
    # meta is always rewritten only when something else changed, so pushes stay meaningful
    if CHANGED or not (DATA / "meta.json").exists():
        (DATA / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), "utf-8")
    log(f"Done · {len(CHANGED)} file(s) changed · API calls {meta['api_calls']}")
    for c in CHANGED:
        log(f"  ✎ {c}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

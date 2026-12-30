"""Fetch, clean and model GB grid data from free public sources.

Writes web/data/latest.json (and latest.js, so index.html also works from file://).
Raw responses are kept under data/raw/<run>/ so every number can be traced back.
Every cleaning rule that fires is counted in the output's `cleaning` log, which
the dashboard shows under "About the data".

Standard library only: python pipeline/build_data.py
"""
from __future__ import annotations

import csv
import socket
import io
import json
import math
import random
import re
import statistics
import sys
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

UTC = timezone.utc
socket.setdefaulttimeout(45)  # a stalled TLS read must not hang the run
LON = ZoneInfo("Europe/London")
ROOT = Path(__file__).resolve().parents[1]
CFG = json.loads((ROOT / "pipeline" / "config.json").read_text(encoding="utf-8"))
ELEXON = "https://data.elexon.co.uk/bmrs/api/v1"
NESO = "https://api.neso.energy/api/3/action"
LCCC = "https://dp.lowcarboncontracts.uk/api/3/action"
HH = timedelta(minutes=30)

NOW = datetime.now(UTC).replace(second=0, microsecond=0)
RUN_ID = NOW.strftime("%Y%m%dT%H%MZ")
RAW = ROOT / "data" / "raw" / RUN_ID
OUT = ROOT / "web" / "data"

CLEANING: list[dict] = []   # {source, rule, count}
STATUS: dict[str, dict] = {}  # source -> {ok, rows, error, as_of}


def note(source: str, rule: str, count: int = 1) -> None:
    """Record that a cleaning rule changed `count` rows."""
    if count:
        CLEANING.append({"source": source, "rule": rule, "count": int(count)})


def cval(key):
    v = CFG[key]
    return v["value"] if isinstance(v, dict) and "value" in v else v


# ---------------------------------------------------------------- time helpers
def iso(t: datetime) -> str:
    return t.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_t(s: str) -> datetime:
    s = s.strip().replace(" ", "T")
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    t = datetime.fromisoformat(s)
    return t if t.tzinfo else t.replace(tzinfo=UTC)


def local_day_bounds(d: date) -> tuple[datetime, datetime]:
    """UTC start/end of a Europe/London day (46, 48 or 50 half-hours)."""
    a = datetime(d.year, d.month, d.day, tzinfo=LON).astimezone(UTC)
    n = d + timedelta(days=1)
    b = datetime(n.year, n.month, n.day, tzinfo=LON).astimezone(UTC)
    return a, b


def floor_hh(t: datetime) -> datetime:
    return t.replace(minute=0 if t.minute < 30 else 30, second=0, microsecond=0)


def hh_index_local(t: datetime) -> int:
    """Half-hour-of-day 0..47 on the London wall clock (used for the price shape)."""
    lt = t.astimezone(LON)
    return lt.hour * 2 + (1 if lt.minute >= 30 else 0)


TODAY = NOW.astimezone(LON).date()


# ---------------------------------------------------------------- http
def get(url: str, params: dict | None = None, name: str | None = None, text: bool = False, tries: int = 3):
    if params:
        url = url + ("&" if "?" in url else "?") + urllib.parse.urlencode(params)
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": CFG["user_agent"], "Accept": "*/*"})
            with urllib.request.urlopen(req, timeout=60) as r:
                body = r.read().decode("utf-8", errors="replace")
            if name:
                RAW.mkdir(parents=True, exist_ok=True)
                (RAW / f"{name}.{'txt' if text else 'json'}").write_text(body, encoding="utf-8")
            return body if text else json.loads(body)
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:  # noqa: PERF203
            last = e
            time.sleep(1.5 * (i + 1))
    raise RuntimeError(f"GET failed after {tries} tries: {url} ({last})")


def elexon_rows(resp):
    return resp["data"] if isinstance(resp, dict) and "data" in resp else resp


def source(name: str):
    """Decorator: run a source, record OK/error, never let one source kill the run."""
    def wrap(fn):
        def inner(*a, **k):
            t0 = time.time()
            try:
                out = fn(*a, **k)
                STATUS[name] = {"ok": True, "secs": round(time.time() - t0, 1)}
                return out
            except Exception as e:  # noqa: BLE001
                STATUS[name] = {"ok": False, "error": f"{type(e).__name__}: {e}"[:300]}
                print(f"[warn] {name}: {e}", file=sys.stderr)
                traceback.print_exc(limit=1)
                return None
        return inner
    return wrap


def chunks(d0: date, d1: date, step: int = 7):
    d = d0
    while d <= d1:
        e = min(d + timedelta(days=step - 1), d1)
        yield d, e
        d = e + timedelta(days=1)


# ================================================================ SOURCES
@source("Elexon FUELINST (5-min generation by fuel)")
def fuelinst():
    """Transmission-metered output by fuel type, every 5 minutes, last 24 h.

    Cleaning:
      * the same 5-min interval can be published more than once: keep the latest publishTime
      * generation is metered: a generator fuel below zero is station load, clamp to 0
        (pumped storage `PS` and interconnectors `INT*` keep their sign: negative = pumping/export)
      * the newest interval is often published before every fuel has reported: drop
        intervals where fewer than 90% of the usual fuels are present
      * gaps of up to 2 intervals (10 min) per fuel are forward-filled; longer gaps stay empty
    """
    src = "Elexon FUELINST"
    frm = NOW - timedelta(hours=24, minutes=10)
    rows = elexon_rows(get(f"{ELEXON}/datasets/FUELINST/stream",
                           {"publishDateTimeFrom": iso(frm), "publishDateTimeTo": iso(NOW)}, "fuelinst"))
    latest: dict[tuple, dict] = {}
    dup = 0
    for r in rows:
        k = (r["startTime"], r["fuelType"])
        if k in latest:
            dup += 1
            if r["publishTime"] <= latest[k]["publishTime"]:
                continue
        latest[k] = r
    note(src, "duplicate (startTime, fuelType) rows: kept the latest publishTime", dup)

    by_t: dict[str, dict[str, float]] = defaultdict(dict)
    neg = 0
    for (t, f), r in latest.items():
        g = r.get("generation")
        if g is None:
            continue
        g = float(g)
        if g < 0 and not (f == "PS" or f.startswith("INT")):
            neg += 1
            g = 0.0
        by_t[t][f] = g
    note(src, "negative output on a generator fuel (station load) set to 0", neg)

    fuels = sorted({f for d in by_t.values() for f in d})
    times = sorted(by_t)
    usual = statistics.median(len(by_t[t]) for t in times) if times else 0
    partial = [t for t in times if len(by_t[t]) < 0.9 * usual]
    for t in partial:
        del by_t[t]
    note(src, "intervals with <90% of fuels reported (still publishing) dropped", len(partial))
    times = sorted(by_t)

    filled = 0
    for f in fuels:
        gap, last = 0, None
        for t in times:
            if f in by_t[t]:
                gap, last = 0, by_t[t][f]
            elif last is not None and gap < 2:
                by_t[t][f] = last
                gap += 1
                filled += 1
    note(src, "single-fuel gaps of <=10 min forward-filled", filled)
    STATUS.setdefault("_rows", {})[src] = len(times)
    return {"times": times, "by_t": by_t, "fuels": fuels}


@source("Sheffield Solar PV_Live (GB solar)")
def pvlive():
    """National (pes 0) solar outturn estimate, 30-min, last 24 h.

    PV_Live publishes an initial estimate and revises it next morning; the API returns the
    latest version. Cleaning: drop null rows, clamp negatives (night-time noise) to 0.
    """
    src = "PV_Live"
    a = NOW - timedelta(hours=24)
    d = get("https://api.pvlive.uk/pvlive/api/v4/pes/0",
            {"start": iso(a), "end": iso(NOW), "extra_fields": "capacity_mwp,installedcapacity_mwp"}, "pvlive")
    cols = d["meta"]
    out, nulls, neg = [], 0, 0
    for row in d["data"]:
        r = dict(zip(cols, row))
        if r["generation_mw"] is None:
            nulls += 1
            continue
        g = float(r["generation_mw"])
        if g < 0:
            neg += 1
            g = 0.0
        out.append({"t": iso(parse_t(r["datetime_gmt"])), "mw": g, "cap": r.get("capacity_mwp")})
    note(src, "null estimates dropped", nulls)
    note(src, "negative estimates set to 0", neg)
    out.sort(key=lambda x: x["t"])
    # PV_Live timestamps mark the END of the half-hour: shift to start so it lines up with Elexon
    for r in out:
        r["t"] = iso(parse_t(r["t"]) - HH)
    note(src, "timestamps shifted from period-end to period-start to align with Elexon", len(out))
    return out


@source("NESO embedded wind & solar forecast")
def embedded_forecast():
    """Embedded (distribution-connected) wind and solar: NESO's forecast. There is no
    published embedded-wind outturn, so 'Small wind farms' is the latest forecast for now."""
    rid = CFG["neso_resources"]["embedded_forecast"]
    d = get(f"{NESO}/datastore_search", {"resource_id": rid, "limit": 500, "sort": "_id asc"}, "neso_embedded")
    recs = d["result"]["records"]
    out = []
    for r in recs:
        dt_ = parse_t(r["DATE_GMT"][:10] + "T" + r["TIME_GMT"] + ":00Z")
        out.append({"t": iso(dt_), "wind": float(r["EMBEDDED_WIND_FORECAST"] or 0),
                    "wind_cap": float(r["EMBEDDED_WIND_CAPACITY"] or 0),
                    "solar": float(r["EMBEDDED_SOLAR_FORECAST"] or 0),
                    "solar_cap": float(r["EMBEDDED_SOLAR_CAPACITY"] or 0)})
    out.sort(key=lambda x: x["t"])
    return out


@source("Elexon FREQ (grid frequency)")
def frequency():
    """15-second system frequency, last hour. Cleaning: readings outside 47-52 Hz are
    telemetry glitches (the grid would have tripped) and are dropped."""
    rows = elexon_rows(get(f"{ELEXON}/system/frequency",
                           {"from": iso(NOW - timedelta(minutes=60)), "to": iso(NOW)}, "freq"))
    good = [r for r in rows if r.get("frequency") and 47 < float(r["frequency"]) < 52]
    note("Elexon FREQ", "readings outside 47-52 Hz dropped as glitches", len(rows) - len(good))
    good.sort(key=lambda r: r["measurementTime"])
    return [{"t": r["measurementTime"], "hz": round(float(r["frequency"]), 3)} for r in good]


@source("Elexon system prices (imbalance)")
def system_prices():
    """System buy/sell price and net imbalance volume (NIV) for yesterday and today.
    Since P305 (2015) GB has a single imbalance price (SBP == SSP). NIV < 0: system long."""
    out = []
    for d in (TODAY - timedelta(days=1), TODAY):
        rows = elexon_rows(get(f"{ELEXON}/balancing/settlement/system-prices/{d.isoformat()}",
                               name=f"sysprice_{d}"))
        for r in rows:
            out.append({"t": r["startTime"], "sp": r["settlementPeriod"], "date": r["settlementDate"],
                        "price": round(float(r["systemSellPrice"]), 2),
                        "niv": round(float(r["netImbalanceVolume"]), 1),
                        "created": r.get("createdDateTime")})
    seen, dedup = {}, 0
    for r in out:
        if r["t"] in seen:
            dedup += 1
            if (r["created"] or "") <= (seen[r["t"]]["created"] or ""):
                continue
        seen[r["t"]] = r
    note("Elexon system prices", "duplicate settlement periods: kept the latest calculation", dedup)
    return sorted(seen.values(), key=lambda r: r["t"])


@source("Elexon MID (market index price)")
def market_index(days: int):
    """APX/EPEX market index price per half-hour. Cleaning: a zero-volume half-hour carries a
    placeholder price of 0 and is dropped (the known MID quirk)."""
    rows = []
    for a, b in chunks(TODAY - timedelta(days=days), TODAY, 7):
        fa, _ = local_day_bounds(a)
        _, fb = local_day_bounds(b)
        rows += elexon_rows(get(f"{ELEXON}/balancing/pricing/market-index",
                                {"from": iso(fa), "to": iso(fb), "dataProviders": "APXMIDP"},
                                f"mid_{a}"))
    clean = {}
    zero = 0
    for r in rows:
        if not r.get("volume") or float(r["volume"]) <= 0:
            zero += 1
            continue
        clean[r["startTime"]] = round(float(r["price"]), 2)
    note("Elexon MID", "zero-volume half-hours (placeholder price 0) dropped", zero)
    return clean


@source("Elexon INDO (demand outturn) history")
def demand_history(days: int):
    out = {}
    for a, b in chunks(TODAY - timedelta(days=days), TODAY, 7):
        rows = elexon_rows(get(f"{ELEXON}/demand/outturn",
                               {"settlementDateFrom": a.isoformat(), "settlementDateTo": b.isoformat()},
                               f"indo_{a}"))
        for r in rows:
            prev = out.get(r["startTime"])
            if prev is None or r["publishTime"] > prev["pub"]:
                out[r["startTime"]] = {"pub": r["publishTime"], "nd": float(r["initialDemandOutturn"]),
                                       "tsd": float(r["initialTransmissionSystemDemandOutturn"])}
    return out


@source("Elexon FUELHH wind history")
def wind_history(days: int):
    out = {}
    for a, b in chunks(TODAY - timedelta(days=days), TODAY, 7):
        rows = elexon_rows(get(f"{ELEXON}/datasets/FUELHH",
                               {"settlementDateFrom": a.isoformat(), "settlementDateTo": b.isoformat(),
                                "fuelType": "WIND"}, f"fuelhh_wind_{a}"))
        for r in rows:
            out[r["startTime"]] = max(0.0, float(r["generation"]))
    return out


@source("Elexon NDF/NDFD (demand forecast)")
def demand_forecast():
    # /forecast/demand/day-ahead/latest returned nationalDemand = null for every row on 2026-12-30,
    # while the NDF dataset behind it was complete: read the dataset (its default is the latest forecast)
    hh = elexon_rows(get(f"{ELEXON}/datasets/NDF", name="ndf"))
    nd, nulls = {}, 0
    for r in hh:
        if r.get("boundary") not in (None, "N"):
            continue
        if r.get("demand") is None:
            nulls += 1
            continue
        prev = nd.get(r["startTime"])
        if prev is None or r["publishTime"] > prev[0]:
            nd[r["startTime"]] = (r["publishTime"], float(r["demand"]))
    daily = elexon_rows(get(f"{ELEXON}/forecast/demand/daily",
                            {"from": TODAY.isoformat(), "to": (TODAY + timedelta(days=14)).isoformat()}, "ndfd"))
    dd = {}
    for r in daily:
        if r.get("nationalDemand") is None:
            nulls += 1
            continue
        prev = dd.get(r["forecastDate"])
        if prev is None or r["publishTime"] > prev[0]:
            dd[r["forecastDate"]] = (r["publishTime"], float(r["nationalDemand"]))
    note("Elexon NDF/NDFD", "forecast rows with no demand value dropped", nulls)
    if not nd and not dd:
        raise RuntimeError("no demand forecast values published")
    return {"hh": {k: v[1] for k, v in nd.items()}, "daily_peak": {k: v[1] for k, v in dd.items()}}


@source("Elexon WINDFOR (wind forecast)")
def wind_forecast():
    rows = elexon_rows(get(f"{ELEXON}/forecast/generation/wind",
                           {"from": iso(NOW - timedelta(hours=3)), "to": iso(NOW + timedelta(days=4))}, "windfor"))
    best = {}
    for r in rows:
        prev = best.get(r["startTime"])
        if prev is None or r["publishTime"] > prev[0]:
            best[r["startTime"]] = (r["publishTime"], float(r["generation"]))
    pts = sorted((parse_t(k), v[1]) for k, v in best.items())
    return pts


@source("NESO Carbon Intensity API")
def carbon_intensity():
    now_ = get("https://api.carbonintensity.org.uk/intensity", name="ci_now")["data"][0]
    day = get(f"https://api.carbonintensity.org.uk/intensity/date/{TODAY.isoformat()}", name="ci_today")["data"]
    regional = get("https://api.carbonintensity.org.uk/regional", name="ci_regional")["data"][0]["regions"]
    series = []
    fallback = 0
    for r in day:
        v = r["intensity"]["actual"]
        if v is None:
            v = r["intensity"]["forecast"]
            fallback += 1
            kind = "forecast"
        else:
            kind = "actual"
        series.append({"t": iso(parse_t(r["from"])), "g": v, "kind": kind})
    note("Carbon Intensity API", "half-hours without an actual yet: used NESO's forecast", fallback)
    val = now_["intensity"]["actual"]
    if val is None:                      # 0 g is a real value, so test for null
        val = now_["intensity"]["forecast"]
    return {"now": val, "index": now_["intensity"]["index"], "t": iso(parse_t(now_["from"])),
            "series": series,
            "regions": [{"name": r["shortname"], "g": r["intensity"]["forecast"], "index": r["intensity"]["index"]}
                        for r in regional if r["regionid"] <= 14]}


@source("Open-Meteo (ECMWF weather)")
def weather():
    """Hourly ECMWF forecast for wind-farm clusters and demand centres. CC BY 4.0."""
    def fetch(points, params, name):
        lat = ",".join(str(p["lat"]) for p in points)
        lon = ",".join(str(p["lon"]) for p in points)
        d = get("https://api.open-meteo.com/v1/forecast",
                {"latitude": lat, "longitude": lon, "hourly": params, "wind_speed_unit": "ms",
                 "timezone": "GMT", "past_days": 1, "forecast_days": 5, "models": "ecmwf_ifs025"}, name)
        return d if isinstance(d, list) else [d]

    ws = CFG["wind_sites"]["sites"]
    pc = CFG["wind_sites"]["power_curve_ms"]
    wd = fetch(ws, "wind_speed_100m", "openmeteo_wind")
    pp = CFG["population_points"]["points"]
    pd_ = fetch(pp, "temperature_2m,shortwave_radiation", "openmeteo_pop")
    times = [iso(parse_t(t + ":00Z")) for t in wd[0]["hourly"]["time"]]
    tot_mw = sum(s["mw"] for s in ws)
    tot_w = sum(p["w"] for p in pp)
    nulls = 0

    def curve(v):
        if v is None or v < pc["cut_in"] or v >= pc["cut_out"]:
            return 0.0
        if v >= pc["rated"]:
            return 1.0
        return ((v - pc["cut_in"]) / (pc["rated"] - pc["cut_in"])) ** 3

    out = []
    for i, t in enumerate(times):
        speeds = [w["hourly"]["wind_speed_100m"][i] for w in wd]
        if any(s is None for s in speeds):
            nulls += 1
            continue
        wspd = sum(s * site["mw"] for s, site in zip(speeds, ws)) / tot_mw
        cf = sum(curve(s) * site["mw"] for s, site in zip(speeds, ws)) / tot_mw
        temps = [p["hourly"]["temperature_2m"][i] for p in pd_]
        rad = [p["hourly"]["shortwave_radiation"][i] for p in pd_]
        if any(x is None for x in temps + rad):
            nulls += 1
            continue
        out.append({"t": t, "wind_ms": round(wspd, 2), "wind_cf": round(cf, 4),
                    "temp": round(sum(x * p["w"] for x, p in zip(temps, pp)) / tot_w, 1),
                    "ghi": round(sum(x * p["w"] for x, p in zip(rad, pp)) / tot_w, 1),
                    "ghi_max": round(max(rad), 0),
                    "sites": [round(s, 1) for s in speeds]})
    note("Open-Meteo", "hours with a missing value at any point dropped", nulls)
    note("Open-Meteo", "farm-level wind speed weighted by installed MW; temperature by population", len(out))
    return {"hourly": out, "site_names": [s["name"] for s in ws]}


@source("Octopus Agile unit rates")
def agile():
    prod = CFG["agile_product"]
    a, _ = local_day_bounds(TODAY)
    _, b = local_day_bounds(TODAY + timedelta(days=1))
    out = {}
    for code, region in CFG["agile_regions"].items():
        tariff = f"E-1R-{prod}-{code}"
        d = get(f"https://api.octopus.energy/v1/products/{prod}/electricity-tariffs/{tariff}/standard-unit-rates/",
                {"period_from": iso(a), "period_to": iso(b), "page_size": 200}, f"agile_{code}")
        rates = sorted(({"t": iso(parse_t(r["valid_from"])), "p": round(r["value_inc_vat"], 2)} for r in d["results"]),
                       key=lambda r: r["t"])
        out[code] = {"region": region, "rates": rates}
    return out


@source("NESO daily balancing costs")
def balancing_costs():
    rid = CFG["neso_resources"]["balancing_costs"]
    sql = f'SELECT * FROM "{rid}" ORDER BY "SETT_DATE" DESC, "SETT_PERIOD" DESC LIMIT 1500'
    recs = get(f"{NESO}/datastore_search_sql", {"sql": sql}, "neso_balancing")["result"]["records"]
    cats = ["Energy Imbalance", "Frequency Control", "Positive Reserve", "Constraints", "Negative Reserve", "Other"]
    days = defaultdict(lambda: defaultdict(float))
    for r in recs:
        for c in cats:
            v = r.get(c)
            days[r["SETT_DATE"][:10]][c] += float(v) if v not in (None, "") else 0.0
    out = [{"date": d, **{c: round(v[c]) for c in cats}, "total": round(sum(v.values()))} for d, v in days.items()]
    out.sort(key=lambda r: r["date"])
    # the newest day is often still part-filled; keep only days with all their periods
    counts = defaultdict(int)
    for r in recs:
        counts[r["SETT_DATE"][:10]] += 1
    full = [r for r in out if counts[r["date"]] >= 46]
    note("NESO balancing costs", "part-published days (fewer than 46 settlement periods) left out", len(out) - len(full))
    return full[-14:]


@source("NESO constraint breakdown")
def constraint_costs():
    rid = CFG["neso_resources"]["constraint_breakdown"]
    sql = f'SELECT * FROM "{rid}" ORDER BY "Date" DESC LIMIT 21'
    recs = get(f"{NESO}/datastore_search_sql", {"sql": sql}, "neso_constraints")["result"]["records"]
    out = []
    for r in recs:
        f = lambda k: float(r.get(k) or 0)  # noqa: E731
        out.append({"date": r["Date"][:10],
                    "thermal": round(f("Thermal constraints cost")), "voltage": round(f("Voltage constraints cost")),
                    "inertia": round(f("Increasing system inertia cost")),
                    "largest_loss": round(f("Reducing largest loss cost")),
                    "thermal_mwh": round(f("Thermal constraints volume"))})
    return sorted(out, key=lambda r: r["date"])


@source("LCCC CfD actual generation & payments")
def cfd():
    """Contracts for Difference: daily payments per unit (published ~2 weeks after the day).
    Cleaning: the portal stores numbers as text, cast them; drop rows that do not parse."""
    rid = CFG["lccc_resources"]["cfd_actual"]
    since = (TODAY - timedelta(days=45)).isoformat()
    # the LCCC portal refuses datastore_search_sql (403): page through newest-first instead
    recs, offset = [], 0
    while offset < 20000:
        page = get(f"{LCCC}/datastore_search", {"resource_id": rid, "limit": 1000, "offset": offset,
                                                "sort": "Settlement_Date desc"}, f"lccc_cfd_{offset}")["result"]["records"]
        recs += page
        if len(page) < 1000 or page[-1]["Settlement_Date"][:10] < since:
            break
        offset += 1000
    recs = [r for r in recs if r["Settlement_Date"][:10] >= since]
    days = defaultdict(lambda: {"mwh": 0.0, "gbp": 0.0, "tco2": 0.0})
    bad = 0
    for r in recs:
        try:
            d = r["Settlement_Date"][:10]
            days[d]["mwh"] += float(r["CFD_Generation_MWh"] or 0)
            days[d]["gbp"] += float(r["CFD_Payments_GBP"] or 0)
            days[d]["tco2"] += float(r["Avoided_GHG_tonnes_CO2e"] or 0)
        except (TypeError, ValueError):
            bad += 1
    note("LCCC CfD", "text values that would not cast to numbers dropped", bad)
    note("LCCC CfD", "unit-level rows summed to one row per day", len(recs))
    return [{"date": d, **{k: round(v) for k, v in vals.items()}} for d, vals in sorted(days.items())]


@source("Elexon SYSWARN (system warnings)")
def warnings():
    rows = elexon_rows(get(f"{ELEXON}/datasets/SYSWARN",
                           {"from": iso(NOW - timedelta(hours=48)), "to": iso(NOW)}, "syswarn"))
    out = []
    for r in rows:
        txt = re.sub(r"\\r|\\n|\r|\n", " ", r.get("warningText") or "")
        txt = re.sub(r"\s+", " ", txt).strip()
        out.append({"t": r["publishTime"], "type": r.get("warningType"), "text": txt[:400]})
    out.sort(key=lambda r: r["t"], reverse=True)
    return out


@source("Elexon PN + BOALF (units, batteries, NESO actions)")
def unit_actions():
    """Physical notifications (what each unit plans) and bid-offer acceptances (what NESO
    told it to do instead) for the current half-hour.

    Cleaning:
      * BM units map to a fuel through Elexon's reference list; batteries have no fuel type there,
        so they are picked out by name (config battery_unit_regex) - a heuristic, stated on the page
      * PN and BOALF are piecewise-linear segments: each unit's level is read at the middle of the
        half-hour; an acceptance overrides the PN, and amended acceptances (later acceptanceNumber) win
    """
    ref = get(f"{ELEXON}/reference/bmunits/all", name="bmunits")
    rx = re.compile(CFG["battery_unit_regex"], re.I)
    fuel, cap = {}, {}
    for u in ref:
        ng = u.get("nationalGridBmUnit") or u.get("elexonBmUnit")
        f = u.get("fuelType")
        name = f"{u.get('elexonBmUnit') or ''} {u.get('bmUnitName') or ''} {ng}"
        if not f and rx.search(name):
            f = "BATTERY"
        fuel[ng] = f or "UNKNOWN"
        try:
            cap[ng] = float(u.get("generationCapacity") or 0)
        except ValueError:
            cap[ng] = 0.0
    sp_start = floor_hh(NOW)
    mid = sp_start + timedelta(minutes=15)
    pn = elexon_rows(get(f"{ELEXON}/datasets/PN/stream", {"from": iso(sp_start), "to": iso(sp_start + HH)}, "pn"))
    bo = elexon_rows(get(f"{ELEXON}/datasets/BOALF/stream",
                         {"from": iso(sp_start - timedelta(hours=2)), "to": iso(sp_start + HH)}, "boalf"))

    def level_at(seg, t):
        a, b = parse_t(seg["timeFrom"]), parse_t(seg["timeTo"])
        if not (a <= t <= b):
            return None
        if b == a:
            return float(seg["levelTo"])
        return float(seg["levelFrom"]) + (float(seg["levelTo"]) - float(seg["levelFrom"])) * (t - a) / (b - a)

    pn_lvl = {}
    for s in pn:
        v = level_at(s, mid)
        if v is not None:
            pn_lvl[s["nationalGridBmUnit"]] = v
    acc = {}
    for s in bo:
        v = level_at(s, mid)
        if v is None:
            continue
        u = s["nationalGridBmUnit"]
        if u not in acc or s["acceptanceNumber"] > acc[u][0]:
            acc[u] = (s["acceptanceNumber"], v)
    note("Elexon BOALF", "superseded acceptances (lower acceptanceNumber for same unit) ignored",
         max(0, len([1 for s in bo if level_at(s, mid) is not None]) - len(acc)))

    up, down = defaultdict(lambda: [0, 0.0]), defaultdict(lambda: [0, 0.0])
    for u, (_, lv) in acc.items():
        base = pn_lvl.get(u)
        if base is None:
            continue
        diff = lv - base
        f = fuel.get(u, "UNKNOWN")
        if diff > 1:
            up[f][0] += 1
            up[f][1] += diff
        elif diff < -1:
            down[f][0] += 1
            down[f][1] += -diff

    bat_units = [u for u, f in fuel.items() if f == "BATTERY"]
    bat_now = sum(acc[u][1] if u in acc else pn_lvl.get(u, 0.0) for u in bat_units)
    bat_dis = sum(max(0.0, acc[u][1] if u in acc else pn_lvl.get(u, 0.0)) for u in bat_units)
    bat_chg = sum(min(0.0, acc[u][1] if u in acc else pn_lvl.get(u, 0.0)) for u in bat_units)
    return {
        "sp_start": iso(sp_start),
        "turned_up": {f: {"units": v[0], "mw": round(v[1])} for f, v in up.items()},
        "turned_down": {f: {"units": v[0], "mw": round(v[1])} for f, v in down.items()},
        "batteries": {"units": len(bat_units), "registered_mw": round(sum(cap.get(u, 0) for u in bat_units)),
                      "net_mw": round(bat_now), "discharging_mw": round(bat_dis), "charging_mw": round(-bat_chg),
                      "units_by_neso": sum(1 for u in bat_units if u in acc)},
        "units_with_pn": len(pn_lvl),
    }


@source("National Gas (SAP gas price)")
def gas_price():
    """System Average Price of gas (p/kWh) from the National Gas data portal, last 10 gas days."""
    ids = CFG.get("national_gas", {}).get("sap_id")
    if not ids:
        raise RuntimeError("no National Gas SAP publication id configured")
    txt = get("https://data.nationalgas.com/api/find-gas-data-download",
              {"applicableFor": "Y", "dateFrom": (TODAY - timedelta(days=10)).isoformat(),
               "dateTo": TODAY.isoformat(), "dateType": "GASDAY", "latestFlag": "Y", "ids": ids, "type": "CSV"},
              "nationalgas_sap", text=True)
    rows = list(csv.DictReader(io.StringIO(txt)))
    pts = []
    for r in rows:
        try:
            d = datetime.strptime(r["Applicable For"], "%d/%m/%Y").date()
            pts.append((d.isoformat(), float(r["Value"])))
        except (KeyError, ValueError):
            continue
    if not pts:
        raise RuntimeError("SAP download returned no rows")
    pts.sort()
    return [{"date": d, "p_per_kwh": v} for d, v in pts]


@source("National Gas instantaneous flows (gas burned)")
def gas_burned():
    """Demand flows off the NTS every 2 minutes (mcm/d), by use.

    Cleaning:
      * keep the latest scheduleTime per (site, applicableAt)
      * rows flagged qualityIndicator 'E' (estimated) are kept but counted and shown as estimates
      * mcm/d -> GW: x gas_gwh_per_mcm / 24 ; CO2 t/h = GW x 1000 x 0.18293
      * 'Heating' = LDZ offtake (gas distribution networks: mostly space and water heating),
        'Power' = power station demand, 'Industry' = NTS-connected industrial demand.
        Storage injection and interconnector exports are not burned in GB and are left out.
    """
    d = get("https://api.nationalgas.com/operationaldata/v1/instantaneousflow/sites", name="nationalgas_flows")
    want = {"LDZ Offtake Flow": "Heating", "Power Station Demand Flow": "Power", "Industrial Demand Flow": "Industry"}
    k = cval("gas_gwh_per_mcm") / 24
    ef = cval("gas_emission_factor_t_per_mwh_th")
    series = defaultdict(dict)
    est = 0
    for grp in d["instantaneousFlow"]:
        for s in grp["sites"]:
            use = want.get(s["siteName"])
            if not use:
                continue
            best = {}
            for r in s["siteGasDetail"]:
                if r["applicableAt"] not in best or r["scheduleTime"] > best[r["applicableAt"]]["scheduleTime"]:
                    best[r["applicableAt"]] = r
            for t, r in best.items():
                if r.get("flowRate") is None:
                    continue
                est += r.get("qualityIndicator") == "E"
                series[iso(parse_t(t))][use] = round(float(r["flowRate"]) * k, 2)
    note("National Gas", "flows flagged 'E' (estimated) kept and labelled as estimates", est)
    times = [t for t in sorted(series) if len(series[t]) == 3]
    note("National Gas", "2-min points missing one of the three uses dropped", len(series) - len(times))
    if not times:
        raise RuntimeError("no complete gas flow points")
    # The API only returns the latest hour or so. Keep a rolling cache across runs so the
    # gas day (05:00 UK time onward) builds up; run the pipeline often to fill it.
    gd = d.get("currentGasDay") or TODAY.isoformat()
    gy, gm, gdd = map(int, gd.split("-"))
    day_start = datetime(gy, gm, gdd, 5, tzinfo=LON).astimezone(UTC)
    cache_f = ROOT / "data" / "gas_cache.json"
    cache = json.loads(cache_f.read_text(encoding="utf-8")) if cache_f.exists() else {}
    for t in times:
        cache[t] = series[t]
    cache = {t: v for t, v in cache.items() if parse_t(t) >= day_start - timedelta(hours=24)}
    cache_f.parent.mkdir(parents=True, exist_ok=True)
    cache_f.write_text(json.dumps(cache), encoding="utf-8")
    day_pts = sorted((t, v) for t, v in cache.items() if parse_t(t) >= day_start)
    last = series[times[-1]]
    total = sum(last.values())
    # CO2 since 05:00: trapezoid over measured points; uncovered stretches (no run then) are
    # filled with the nearest measured rate and flagged as estimated
    co2, covered = 0.0, 0.0
    prev_t, prev_v = day_start, sum(day_pts[0][1].values()) if day_pts else total
    est = bool(day_pts) and parse_t(day_pts[0][0]) - day_start > timedelta(minutes=10)
    for t, v in day_pts:
        tt, gv = parse_t(t), sum(v.values())
        hrs = (tt - prev_t).total_seconds() / 3600
        co2 += (prev_v + gv) / 2 * hrs * 1000 * ef
        if hrs <= 0.25:
            covered += hrs
        else:
            est = True
        prev_t, prev_v = tt, gv
    span_h = max(1e-6, (prev_t - day_start).total_seconds() / 3600)
    note("National Gas", "2-min points carried in the local cache for the gas day", len(day_pts))
    return {"t": times[-1], "gw": round(total, 1), "by_use": last,
            "co2_t_per_h": round(total * 1000 * ef), "gas_day": gd,
            "co2_since_start_t": round(co2), "co2_since_start_estimated": est,
            "coverage_pct": round(100 * min(1.0, covered / span_h)),
            "series": [{"t": t, **v} for t, v in day_pts]}


# ================================================================ DERIVED
def gen_category(f: str) -> str:
    return {"CCGT": "Gas", "OCGT": "Gas", "NUCLEAR": "Nuclear", "WIND": "Wind", "BIOMASS": "Biomass",
            "NPSHYD": "Hydro", "PS": "Pumped storage", "COAL": "Coal", "OIL": "Other", "OTHER": "Other"}.get(
        f, "Imports" if f.startswith("INT") else "Other")


def nearest(series: list[dict], t: str, key: str, tol_min: int = 45):
    if not series:
        return None
    tt = parse_t(t)
    best = min(series, key=lambda r: abs(parse_t(r["t"]) - tt))
    return best[key] if abs(parse_t(best["t"]) - tt) <= timedelta(minutes=tol_min) else None


def build_generation(fi, pv, emb):
    """Live mix. Demand = transmission generation (net of pumping and exports) + embedded
    solar + embedded wind - the same build-up grid.iamkate.com and NESO's 'national demand
    plus embedded' use."""
    if not fi or not fi["times"]:
        return None
    ics = CFG["interconnectors"]
    t_last = fi["times"][-1]
    snap = fi["by_t"][t_last]
    solar = nearest(pv or [], t_last, "mw") or 0.0
    ewind = nearest(emb or [], t_last, "wind") or 0.0
    cats = defaultdict(float)
    for f, g in snap.items():
        if f.startswith("INT"):
            if g > 0:
                cats["Imports"] += g
        elif f == "PS":
            if g > 0:
                cats["Pumped storage"] += g
        else:
            cats[gen_category(f)] += g
    cats["Small wind farms"] = ewind
    cats["Solar"] = solar
    exports = -sum(g for f, g in snap.items() if f.startswith("INT") and g < 0)
    pumping = -min(0.0, snap.get("PS", 0.0))
    supply = sum(cats.values())
    demand = supply - exports - pumping
    behind_meter = solar + ewind
    net_imports = sum(g for f, g in snap.items() if f.startswith("INT"))

    # own carbon intensity from the fuel mix (NESO factors), as a cross-check on the API
    ef = CFG["emission_factors_g_per_kwh"]
    co2 = 0.0
    for f, g in snap.items():
        if f.startswith("INT"):
            if g > 0:
                co2 += g * ef.get(ics.get(f, {}).get("country", ""), 300)
        elif g > 0:
            co2 += g * ef.get(f, 300)
    own_ci = co2 / supply if supply else None

    # per-interconnector, grouped by country
    by_country = defaultdict(float)
    links = []
    for f, g in snap.items():
        if f.startswith("INT"):
            meta = ics.get(f, {"name": f, "country": f})
            by_country[meta["country"]] += g
            links.append({"code": f, "name": meta["name"], "country": meta["country"], "mw": round(g),
                          "sem": bool(meta.get("sem"))})

    # 24 h stacked history, folded to six groups so colour carries identity safely
    hist = []
    for t in fi["times"]:
        s = fi["by_t"][t]
        row = {"t": t, "Gas": 0.0, "Wind": 0.0, "Nuclear": 0.0, "Solar": nearest(pv or [], t, "mw") or 0.0,
               "Imports": 0.0, "Other": 0.0}
        row["Wind"] += nearest(emb or [], t, "wind") or 0.0
        for f, g in s.items():
            c = gen_category(f)
            if f.startswith("INT"):
                row["Imports"] += max(0.0, g)
            elif c in ("Gas", "Wind", "Nuclear"):
                row[c] += max(0.0, g)
            else:
                row["Other"] += max(0.0, g)
        hist.append({k: (round(v) if isinstance(v, float) else v) for k, v in row.items()})
    hist = hist[::3]  # 15-min resolution is plenty for a 24 h chart

    order = ["Nuclear", "Wind", "Small wind farms", "Solar", "Biomass", "Hydro", "Gas", "Coal",
             "Pumped storage", "Other", "Imports"]
    mix = [{"fuel": k, "mw": round(cats.get(k, 0.0)), "pct": round(100 * cats.get(k, 0.0) / supply, 1)}
           for k in order if k in cats and (k != "Coal" or cats[k] > 0)]
    return {"t": t_last, "mix": mix, "supply_mw": round(supply), "demand_mw": round(demand),
            "transmission_mw": round(demand - behind_meter), "behind_meter_mw": round(behind_meter),
            "net_imports_mw": round(net_imports), "exports_mw": round(exports), "pumping_mw": round(pumping),
            "own_ci": round(own_ci) if own_ci else None,
            "interconnectors": sorted(({"country": c, "mw": round(v)} for c, v in by_country.items()),
                                      key=lambda r: -abs(r["mw"])),
            "links": sorted(links, key=lambda r: -abs(r["mw"])), "history": hist}


def build_inertia(fi, gen):
    """Estimate inertia (GVA.s) = sum over synchronous fuels of MW/0.85 * H + demand-side term.
    Wind, solar, batteries and HVDC interconnectors add none."""
    if not fi or not fi["times"]:
        return None
    H = CFG["inertia_h_constants_s"]
    snap = fi["by_t"][fi["times"][-1]]
    parts = defaultdict(float)
    for f, g in snap.items():
        if f in H and g > 0:
            grp = {"CCGT": "Gas", "OCGT": "Gas", "NUCLEAR": "Nuclear", "BIOMASS": "Biomass and coal",
                   "COAL": "Biomass and coal", "OIL": "Gas", "NPSHYD": "Hydro and pumped storage",
                   "PS": "Hydro and pumped storage", "OTHER": "Motors and small plant"}[f]
            parts[grp] += g / 0.85 * H[f] / 1000
    demand_gw = (gen or {}).get("demand_mw", 0) / 1000
    parts["Motors and small plant"] += demand_gw * cval("inertia_demand_side_gva_s_per_gw")
    total = sum(parts.values())
    mn = cval("nes_minimum_inertia_gva_s")
    level = "Very low" if total < mn else "Low" if total < mn * 1.4 else "Normal" if total < mn * 2.2 else "High"
    return {"gva_s": round(total), "level": level, "minimum": mn, "above_min": round(total - mn),
            "parts": [{"name": k, "gva_s": round(v)} for k, v in sorted(parts.items(), key=lambda kv: -kv[1])]}


def ols(xs, ys):
    mx, my = statistics.fmean(xs), statistics.fmean(ys)
    sxx = sum((x - mx) ** 2 for x in xs)
    b = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx if sxx else 0.0
    return my - b * mx, b


def build_price_model(mid, indo, windh, ndf, windfor, wx):
    """Transparent price forecast - NOT a trading model.

    Fit on the last N days of half-hours:  price = a + b * residual_load + shape[half-hour of day]
    where residual_load = national demand (INDO) - transmission wind (FUELHH).
    Forecast residual load from NESO's demand forecast (NDF half-hourly, NDFD daily peak beyond)
    and Elexon's wind forecast (WINDFOR); past WINDFOR's horizon, wind comes from the ECMWF
    100 m wind at the farm clusters through a power curve, scaled to match WINDFOR where both exist.
    The residual spread (sigma, AR(1) rho) drives the 'Chances' Monte Carlo.
    """
    src = "Price model"
    xs, ys, ts = [], [], []
    for t, p in mid.items():
        if t in indo and t in windh:
            xs.append(indo[t]["nd"] - windh[t])
            ys.append(p)
            ts.append(t)
    note(src, "half-hours with price, demand and wind all present used for the fit", len(xs))
    if len(xs) < 200:
        raise RuntimeError("not enough history to fit the price model")
    # winsorise price spikes so one scarcity half-hour does not tilt the fit
    lo, hi = sorted(ys)[int(0.01 * len(ys))], sorted(ys)[int(0.99 * len(ys)) - 1]
    clipped = sum(1 for y in ys if y < lo or y > hi)
    ysw = [min(hi, max(lo, y)) for y in ys]
    note(src, "prices outside the 1st-99th percentile winsorised before fitting", clipped)
    a, b = ols(xs, ysw)
    shape_acc = defaultdict(list)
    for x, y, t in zip(xs, ysw, ts):
        shape_acc[hh_index_local(parse_t(t))].append(y - (a + b * x))
    shape = {k: statistics.fmean(v) for k, v in shape_acc.items()}
    resid = [y - (a + b * x + shape.get(hh_index_local(parse_t(t)), 0)) for x, y, t in zip(xs, ysw, ts)]
    # weight recent days: bias-correct with the last 3 days' mean residual (gas price drift)
    order = sorted(range(len(ts)), key=lambda i: ts[i])
    recent = [resid[i] for i in order[-144:]]
    bias = statistics.fmean(recent)
    sigma = statistics.pstdev([r - bias for r in recent]) or statistics.pstdev(resid)
    rho = 0.0
    seq = [resid[i] for i in order]
    if len(seq) > 10:
        m = statistics.fmean(seq)
        num = sum((seq[i] - m) * (seq[i - 1] - m) for i in range(1, len(seq)))
        den = sum((v - m) ** 2 for v in seq)
        rho = max(0.0, min(0.98, num / den)) if den else 0.0
    r2 = 1 - sum(r * r for r in resid) / sum((y - statistics.fmean(ysw)) ** 2 for y in ysw)

    # ---------- forecast inputs
    wf = windfor or []
    def windfor_at(t):
        if not wf:
            return None
        if t < wf[0][0] or t > wf[-1][0] + timedelta(hours=1):
            return None
        for (t0, v0), (t1, v1) in zip(wf, wf[1:]):
            if t0 <= t <= t1:
                return v0 + (v1 - v0) * ((t - t0) / (t1 - t0) if t1 > t0 else 0)
        return wf[-1][1]

    wxh = {parse_t(h["t"]): h for h in (wx or {}).get("hourly", [])}
    def wx_cf(t):
        h = wxh.get(t.replace(minute=0))
        return h["wind_cf"] if h else None
    pairs = [(windfor_at(t), wx_cf(t)) for t, _ in wf]
    pairs = [(w, c) for w, c in pairs if w is not None and c]
    k = (sum(w for w, _ in pairs) / sum(c for _, c in pairs)) if pairs else 15000.0
    note(src, "ECMWF wind power curve scaled to Elexon WINDFOR over their overlap", len(pairs))

    nd_hh = {parse_t(k_): v for k_, v in (ndf or {}).get("hh", {}).items()}
    peaks = (ndf or {}).get("daily_peak", {})
    # demand shape from the last 7 days, used where NDF has no half-hourly value
    shape_d = defaultdict(list)
    for t, v in indo.items():
        tt = parse_t(t)
        if tt > NOW - timedelta(days=7):
            shape_d[hh_index_local(tt)].append(v["nd"])
    dshape = {k_: statistics.fmean(v) for k_, v in shape_d.items()}
    dpeak = max(dshape.values()) if dshape else 1.0

    days = [TODAY + timedelta(days=i) for i in range(4)]
    fc, src_counts = [], defaultdict(int)
    for d in days:
        a_, b_ = local_day_bounds(d)
        t = a_
        while t < b_:
            if t >= floor_hh(NOW):
                hi_ = hh_index_local(t)
                nd = nd_hh.get(t)
                if nd is None:
                    pk = peaks.get(t.astimezone(LON).date().isoformat())
                    base = dshape.get(hi_)
                    nd = base * (pk / dpeak) if (pk and base) else base
                    src_counts["demand from NDFD-scaled weekly shape"] += 1
                w = windfor_at(t)
                if w is None:
                    c = wx_cf(t)
                    w = c * k if c is not None else None
                    src_counts["wind from ECMWF power curve"] += 1
                if nd is not None and w is not None:
                    rl = nd - w
                    p = a + b * rl + shape.get(hi_, 0) + bias
                    fc.append({"t": iso(t), "p": round(p, 1), "nd": round(nd), "wind": round(w)})
            t += HH
    for kk, v in src_counts.items():
        note(src, f"forecast half-hours with {kk}", v)
    return {"a": round(a, 3), "b": round(b, 6), "bias": round(bias, 1), "sigma": round(sigma, 1), "rho": round(rho, 3),
            "r2": round(r2, 3), "n": len(xs), "forecast": fc}


def chances(day_series, sigma, rho, n=3000, seed=7):
    """Monte Carlo with AR(1) residuals on top of the central forecast."""
    rnd = random.Random(seed)
    out = {"negative": 0, "above_300": 0, "spread_150": 0}
    for _ in range(n):
        e, mx, mn, neg = 0.0, -1e9, 1e9, False
        for r in day_series:
            if r["kind"] == "measured":
                v = r["p"]
            else:
                e = rho * e + math.sqrt(1 - rho * rho) * rnd.gauss(0, sigma)
                v = r["p"] + e
            mx, mn = max(mx, v), min(mn, v)
            neg |= v < 0
        out["negative"] += neg
        out["above_300"] += mx > 300
        out["spread_150"] += (mx - mn) > 150
    return {k: round(100 * v / n) for k, v in out.items()}


def day_label(avg, hist_avgs):
    if not hist_avgs or avg is None:
        return None
    s = sorted(hist_avgs)
    q1, q2 = s[len(s) // 3], s[2 * len(s) // 3]
    return "Cheap" if avg < q1 else "Typical" if avg < q2 else "Dear"


def wind_label(gw):
    if gw is None:
        return None
    return "Very calm" if gw < 4 else "Calm" if gw < 8 else "Breezy" if gw < 13 else "Windy" if gw < 18 else "Very windy"


# ================================================================ MAIN
def prune_raw(keep_days: int = 2) -> None:
    """Raw responses are for tracing numbers back; keep only the last couple of days."""
    base = ROOT / "data" / "raw"
    if not base.exists():
        return
    import shutil
    for d in base.iterdir():
        try:
            if datetime.strptime(d.name, "%Y%m%dT%H%MZ").replace(tzinfo=UTC) < NOW - timedelta(days=keep_days):
                shutil.rmtree(d, ignore_errors=True)
        except ValueError:
            continue


def main():
    t0 = time.time()
    prune_raw()
    hist_days = CFG["history_days"]
    fi = fuelinst()
    pv = pvlive()
    emb = embedded_forecast()
    fq = frequency()
    sp = system_prices()
    mid = market_index(hist_days) or {}
    indo = demand_history(hist_days) or {}
    windh = wind_history(hist_days) or {}
    ndf = demand_forecast()
    wfor = wind_forecast()
    ci = carbon_intensity()
    wx = weather()
    ag = agile()
    bal = balancing_costs()
    con = constraint_costs()
    cf = cfd()
    warn = warnings()
    ua = unit_actions()
    gas = gas_price()
    gasb = gas_burned()

    gen = build_generation(fi, pv, emb)
    inertia = build_inertia(fi, gen)

    model = None
    try:
        model = build_price_model(mid, indo, windh, ndf, wfor, wx)
        STATUS["Price model"] = {"ok": True}
    except Exception as e:  # noqa: BLE001
        STATUS["Price model"] = {"ok": False, "error": str(e)}

    # ---------- price days: measured MID up to now, forecast after
    fc_map = {r["t"]: r for r in (model or {}).get("forecast", [])}
    days = []
    hist_daily = defaultdict(list)
    for t, p in mid.items():
        hist_daily[parse_t(t).astimezone(LON).date()].append(p)
    hist_avgs = [statistics.fmean(v) for d, v in hist_daily.items() if d < TODAY and len(v) >= 40]
    wx_hourly = (wx or {}).get("hourly", [])
    for i in range(4):
        d = TODAY + timedelta(days=i)
        a_, b_ = local_day_bounds(d)
        series, t = [], a_
        while t < b_:
            k_ = iso(t)
            if k_ in mid and t < floor_hh(NOW):
                series.append({"t": k_, "p": mid[k_], "kind": "measured"})
            elif k_ in fc_map:
                series.append({"t": k_, "p": fc_map[k_]["p"], "kind": "forecast"})
            t += HH
        avg = round(statistics.fmean(r["p"] for r in series)) if series else None
        wxd = [h for h in wx_hourly if a_ <= parse_t(h["t"]) < b_]
        fcd = [fc_map[r["t"]] for r in series if r["t"] in fc_map]
        solar_kwh = (sum(h["ghi"] for h in wxd) / 1000 * cval("solar_performance_ratio")) if wxd else None
        days.append({
            "date": d.isoformat(), "series": series, "avg": avg,
            "complete": len(series) >= int((b_ - a_) / HH) - 1,
            "label": day_label(avg, hist_avgs),
            "wind_gw": round(statistics.fmean(r["wind"] for r in fcd) / 1000, 1) if fcd else None,
            "demand_gw": round(statistics.fmean(r["nd"] for r in fcd) / 1000) if fcd else None,
            "solar_kwh_kwp": round(solar_kwh, 2) if solar_kwh is not None else None,
            "temp_c": round(statistics.fmean(h["temp"] for h in wxd)) if wxd else None,
            "chances": chances(series, model["sigma"], model["rho"]) if (model and series) else None,
        })
    for d in days:
        d["wind_label"] = wind_label(d["wind_gw"])

    # ---------- unit cost breakdown (Grid > Costs)
    gas_p_kwh = gas[-1]["p_per_kwh"] if gas else cval("gas_price_p_per_therm_fallback") / 29.3071
    eff = cval("gas_plant_efficiency")
    gas_fuel = gas_p_kwh * 10 / eff                           # p/kWh_th -> £/MWh_th -> £/MWh_e
    carbon = (cval("uka_price_gbp_per_t") + cval("carbon_price_support_gbp_per_t")) * \
        cval("gas_emission_factor_t_per_mwh_th") / eff
    today_avg = days[0]["avg"] if days else None
    cfd_last = cf[-1] if cf else None
    cfd_per_mwh = None
    if cfd_last:
        dd = cfd_last["date"]
        nd_day = [v["nd"] for t, v in indo.items() if parse_t(t).astimezone(LON).date().isoformat() == dd]
        if nd_day:
            cfd_per_mwh = cfd_last["gbp"] / (sum(nd_day) * 0.5)
    bal_last = bal[-1] if bal else None
    bal_per_mwh = None
    if bal_last:
        nd_day = [v["nd"] for t, v in indo.items()
                  if parse_t(t).astimezone(LON).date().isoformat() == bal_last["date"]]
        if nd_day:
            bal_per_mwh = bal_last["total"] / (sum(nd_day) * 0.5)
    costs = {
        "gas_price_p_kwh": round(gas_p_kwh, 3), "gas_price_source": "National Gas SAP" if gas else "config fallback",
        "gas_fuel": round(gas_fuel), "carbon": round(carbon),
        "wholesale": today_avg,
        "premium": round(today_avg - gas_fuel - carbon) if today_avg is not None else None,
        "ro": cval("ro_gbp_per_mwh"), "fit": cval("fit_gbp_per_mwh"),
        "cfd": round(cfd_per_mwh, 1) if cfd_per_mwh is not None else None, "cfd_date": cfd_last and cfd_last["date"],
        "balancing": round(bal_per_mwh, 1) if bal_per_mwh is not None else None,
        "balancing_date": bal_last and bal_last["date"],
    }
    costs["schemes"] = round(costs["ro"] + costs["fit"] + max(0.0, costs["cfd"] or 0.0))
    if today_avg is not None:
        costs["total"] = round(today_avg + costs["schemes"] + (costs["balancing"] or 0))
    # renewables avoided gas: wind + solar today x (gas fuel + carbon)
    if gen:
        ren_mwh = 0.0
        a_, _ = local_day_bounds(TODAY)
        for r in gen["history"]:
            if parse_t(r["t"]) >= a_:
                ren_mwh += (r["Wind"] + r["Solar"]) * 0.25  # 15-min points
        costs["avoided_gbp"] = round(ren_mwh * (gas_fuel + carbon))
        costs["avoided_mwh"] = round(ren_mwh)

    # ---------- imbalance + frequency summaries
    imb = None
    if sp:
        last = sp[-1]
        imb = {**last, "state": "long" if last["niv"] < 0 else "short",
               "today": [r for r in sp if r["date"] == TODAY.isoformat()]}
    fqs = None
    if fq:
        hz = fq[-1]["hz"]
        dv = hz - 50
        state = "steady" if abs(dv) < 0.05 else ("a little low" if dv < 0 else "a little high") if abs(dv) < 0.15 \
            else ("low" if dv < 0 else "high")
        fqs = {"hz": hz, "t": fq[-1]["t"], "state": state, "series": fq[::2]}

    # ---------- yesterday review (auto-written text, replaces videos/articles)
    y = TODAY - timedelta(days=1)
    y_prices = hist_daily.get(y, [])
    review = {"date": y.isoformat(), "avg_price": round(statistics.fmean(y_prices)) if y_prices else None,
              "max_price": round(max(y_prices)) if y_prices else None,
              "min_price": round(min(y_prices)) if y_prices else None,
              "balancing_day": bal_last, "constraints_day": con[-1] if con else None,
              "label": day_label(statistics.fmean(y_prices), hist_avgs) if y_prices else None}

    # last 14 full days for the 'Recent days' card
    wind_by_day = defaultdict(list)
    for t, v in windh.items():
        wind_by_day[parse_t(t).astimezone(LON).date()].append(v)
    daily_history = []
    for d in sorted(hist_daily):
        if d >= TODAY or len(hist_daily[d]) < 40:
            continue
        ps = hist_daily[d]
        daily_history.append({"date": d.isoformat(), "avg": round(statistics.fmean(ps)), "min": round(min(ps)),
                              "max": round(max(ps)), "label": day_label(statistics.fmean(ps), hist_avgs),
                              "wind_gw": round(statistics.fmean(wind_by_day[d]) / 1000, 1) if wind_by_day.get(d) else None})
    for r in daily_history:
        r["wind_label"] = wind_label(r["wind_gw"])
    daily_history = daily_history[-14:]

    out = {
        "generated": iso(NOW), "daily_history": daily_history, "run_id": RUN_ID, "today": TODAY.isoformat(),
        "generation": gen, "inertia": inertia, "frequency": fqs, "imbalance": imb,
        "carbon": ci, "weather": wx, "agile": ag, "days": days,
        "model": {k: v for k, v in (model or {}).items() if k != "forecast"} if model else None,
        "costs": costs, "balancing_costs": bal, "constraints": con, "cfd": cf,
        "warnings": warn, "units": ua, "gas": gas, "gas_burned": gasb, "review": review,
        "cleaning": CLEANING, "status": STATUS,
        "config_used": {k: CFG[k] for k in ("gas_plant_efficiency", "uka_price_gbp_per_t", "carbon_price_support_gbp_per_t",
                                            "ro_gbp_per_mwh", "fit_gbp_per_mwh", "nes_minimum_inertia_gva_s",
                                            "interconnectors", "emission_factors_g_per_kwh", "inertia_h_constants_s", "inertia_demand_side_gva_s_per_gw")},
        "build_secs": round(time.time() - t0, 1),
    }
    OUT.mkdir(parents=True, exist_ok=True)
    body = json.dumps(out, separators=(",", ":"), default=str)
    (OUT / "latest.json").write_text(body, encoding="utf-8")
    (OUT / "latest.js").write_text("window.GRID_DATA=" + body + ";", encoding="utf-8")
    ok = sum(1 for k, v in STATUS.items() if isinstance(v, dict) and v.get("ok"))
    bad = [k for k, v in STATUS.items() if isinstance(v, dict) and "ok" in v and not v["ok"]]
    print(f"built {OUT / 'latest.json'} in {out['build_secs']} s; sources ok {ok}, failed {len(bad)}: {bad}")


if __name__ == "__main__":
    main()

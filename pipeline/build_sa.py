"""South Africa: fetch, clean and shape free public grid data for the dashboard's SA market.

Writes web/data/sa_latest.json and sa_latest.js. Standard library only:
    python pipeline/build_sa.py

South Africa has no traded wholesale market yet, so there is no half-hourly price. The
"price" the planners use is Eskom's published Homeflex time-of-use energy rate, with the
forecast system demand used to break ties (cheapest AND least stressed hours first).
"""
from __future__ import annotations

import csv
import shutil
import socket
import io
import json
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
ROOT = Path(__file__).resolve().parents[1]
CFG = json.loads((ROOT / "pipeline" / "config_sa.json").read_text(encoding="utf-8"))
SAST = ZoneInfo(CFG["timezone"])          # UTC+2 all year, no daylight saving
NOW = datetime.now(UTC).replace(second=0, microsecond=0)
NOW_L = NOW.astimezone(SAST)
TODAY = NOW_L.date()
RUN_ID = NOW.strftime("%Y%m%dT%H%MZ")
RAW = ROOT / "data" / "raw_sa" / RUN_ID
OUT = ROOT / "web" / "data"
CLEANING: list[dict] = []
STATUS: dict[str, dict] = {}


def note(src, rule, n=1):
    if n:
        CLEANING.append({"source": src, "rule": rule, "count": int(n)})


def get(url, name=None, text=True, tries=3):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": CFG["user_agent"]})
            with urllib.request.urlopen(req, timeout=60) as r:
                body = r.read().decode("utf-8-sig", errors="replace")
            if name:
                RAW.mkdir(parents=True, exist_ok=True)
                (RAW / name).write_text(body, encoding="utf-8")
            return body if text else json.loads(body)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                raise
            last = e
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
            last = e
        time.sleep(1.5 * (i + 1))
    raise RuntimeError(f"GET failed: {url} ({last})")


def source(name):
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


def local_iso(dt_: datetime) -> str:
    return dt_.astimezone(SAST).strftime("%Y-%m-%dT%H:%M:%S+02:00")


def parse_local(s: str) -> datetime:
    return datetime.fromisoformat(s.strip()).replace(tzinfo=SAST)


def num(v):
    if v is None:
        return None
    v = str(v).strip()
    if v == "":
        return None
    try:
        return float(v)
    except ValueError:
        return None


def eskom_csv(key: str):
    """The portal publishes each CSV under wp-content/uploads/<year>/<month>/ of its last
    upload. The page links can point at an older month, so try this month then go back."""
    fname = CFG["eskom_files"][key]
    d = TODAY.replace(day=1)
    for _ in range(4):
        url = f"{CFG['eskom_portal_uploads']}/{d.year}/{d.month:02d}/{fname}"
        try:
            txt = get(url, name=fname)
            if txt.lstrip().startswith("<"):
                raise urllib.error.HTTPError(url, 404, "html instead of csv", None, None)
            return {"url": url, "rows": list(csv.DictReader(io.StringIO(txt)))}
        except urllib.error.HTTPError:
            d = (d - timedelta(days=1)).replace(day=1)
    raise RuntimeError(f"{fname} not found in the last 4 monthly upload folders")


def hourly(rows, tcol, src, keep_all_blank=False):
    """Common Eskom cleaning: parse SAST hour-beginning timestamps, cast numbers (the files
    carry float noise like 4.0000000000000001E-3), drop the future placeholder rows that are
    entirely blank, and de-duplicate timestamps (keep the last row seen)."""
    out, blank, bad = {}, 0, 0
    for r in rows:
        try:
            t = parse_local(r[tcol])
        except (KeyError, ValueError):
            bad += 1
            continue
        vals = {k: num(v) for k, v in r.items() if k not in (tcol, "DateTimeKey", "Date Time Hour Beginning")}
        if not keep_all_blank and all(v is None for v in vals.values()):
            blank += 1
            continue
        if local_iso(t) in out:
            note(src, "duplicate timestamps: kept the last row", 1)
        out[local_iso(t)] = {k: (round(v, 1) if v is not None else None) for k, v in vals.items()}
    note(src, "future placeholder rows with every value blank dropped", blank)
    note(src, "rows with an unreadable timestamp dropped", bad)
    note(src, "floats rounded to 0.1 MW (files carry binary noise such as 4.0000000000000001E-3)", len(out))
    return dict(sorted(out.items()))


@source("Eskom station build-up (hourly generation by type)")
def station_build_up():
    f = eskom_csv("station_build_up")
    rows = hourly(f["rows"], "Date_Time_Hour_Beginning", "Eskom station build-up")
    # a row is usable only once the main fuels have reported; trailing part-filled hours dropped
    usable = {t: r for t, r in rows.items() if r.get("Thermal_Generation") is not None and r.get("Wind") is not None}
    note("Eskom station build-up", "hours missing coal or wind (still being filled) dropped", len(rows) - len(usable))
    out = []
    for t, r in usable.items():
        g = lambda k: r.get(k) or 0.0  # noqa: E731
        pumping = -sum(min(0.0, g(k)) for k in ("Eskom_OCGT_SCO_Pumping", "Eskom_Gas_SCO_Pumping",
                                               "Hydro_Water_SCO_Pumping", "Pumped_Water_SCO_Pumping"))
        row = {
            "t": t,
            "Coal": g("Thermal_Generation"),
            "Nuclear": g("Nuclear_Generation"),
            "Imports": g("International_Imports"),
            "Diesel OCGT": g("Eskom_OCGT_Generation") + g("Dispatchable_IPP_OCGT"),
            "Gas": g("Eskom_Gas_Generation"),
            "Hydro": g("Hydro_Water_Generation"),
            "Pumped storage": g("Pumped_Water_Generation"),
            "Wind": g("Wind"), "Solar PV": g("PV"), "CSP": g("CSP"), "Other RE": g("Other_RE"),
            "pumping": round(pumping, 1),
            "ios": g("IOS_Excl_ILS_and_MLR"), "ils": g("ILS_Usage"), "mlr": g("Manual_Load_Reduction_MLR"),
            "eskom_ocgt": g("Eskom_OCGT_Generation"), "ipp_ocgt": g("Dispatchable_IPP_OCGT"),
        }
        out.append({k: (round(v, 1) if isinstance(v, float) else v) for k, v in row.items()})
    neg = sum(1 for r in out for k in ("Coal", "Nuclear", "Wind", "Solar PV", "CSP") if r[k] < 0)
    for r in out:
        for k in ("Coal", "Nuclear", "Wind", "Solar PV", "CSP", "Other RE", "Hydro", "Pumped storage", "Diesel OCGT", "Gas", "Imports"):
            r[k] = max(0.0, r[k])
    note("Eskom station build-up", "negative generation on a generator type (station load) set to 0", neg)
    note("Eskom station build-up", "pumping and synchronous-condenser load (*_SCO_Pumping, negative) summed into one 'pumping' column", len(out))
    return {"url": f["url"], "rows": out}


@source("Eskom hourly demand (actual and forecast)")
def demand():
    f = eskom_csv("demand")
    rows = hourly(f["rows"], "DateTimeKey", "Eskom demand")
    actual = [{"t": t, "residual": r.get("Residual Demand"), "contracted": r.get("RSA Contracted Demand")}
              for t, r in rows.items() if r.get("RSA Contracted Demand") is not None]
    fc = [{"t": t, "residual": r.get("Residual Forecast"), "contracted": r.get("RSA Contracted Forecast")}
          for t, r in rows.items() if r.get("RSA Contracted Forecast") is not None]
    note("Eskom demand", "actual and forecast sit in separate columns of one file, rows out of order: split and re-sorted", len(rows))
    return {"url": f["url"], "actual": actual, "forecast": fc}


@source("Eskom hourly breakdowns (UCLF + OCLF)")
def breakdowns():
    f = eskom_csv("breakdowns")
    rows = hourly(f["rows"], "Date Time Hour Beginning", "Eskom breakdowns")
    return {"url": f["url"], "rows": [{"t": t, "mw": r.get("Hourly UCLF+OCLF")} for t, r in rows.items()
                                      if r.get("Hourly UCLF+OCLF") is not None]}


@source("Eskom weekly plant availability (EAF, PCLF, UCLF)")
def weekly_eaf():
    f = eskom_csv("weekly_eaf")
    out = []
    for r in f["rows"]:
        try:
            out.append({"week": r["Week Start Date"][:10], "eaf": round(float(r["Weekly EAF"]), 1),
                        "pclf": round(float(r["Weekly PCLF"]), 1), "uclf": round(float(r["Weekly UCLF"]), 1),
                        "oclf": round(float(r["Weekly OCLF"]), 2)})
        except (KeyError, ValueError):
            continue
    return {"url": f["url"], "rows": sorted(out, key=lambda r: r["week"])}


@source("Eskom renewables, month to date")
def renewables_month(last_real: str | None):
    """Hourly_Generation.csv covers the whole month, with zero rows for hours not yet
    reported. Zeros after the last hour the station build-up has are placeholders, not calm."""
    f = eskom_csv("renewables_month")
    rows = hourly(f["rows"], "Date Time Hour Beginning", "Eskom renewables")
    keep = {t: r for t, r in rows.items() if last_real is None or t <= last_real}
    note("Eskom renewables", "zero-filled placeholder hours after the latest reported hour dropped", len(rows) - len(keep))
    days = defaultdict(lambda: defaultdict(float))
    for t, r in keep.items():
        for k in ("Wind", "PV", "CSP", "Other RE"):
            days[t[:10]][k] += (r.get(k) or 0.0) / 1000  # MWh -> GWh
    return [{"date": d, **{k: round(v, 1) for k, v in vals.items()}} for d, vals in sorted(days.items())]


@source("Eskom load-shedding status")
def loadshedding():
    """GetStatus returns stage + 1 (1 = not load shedding). Negative or unreadable = unknown."""
    txt = get(CFG["loadshedding_status_url"], name="loadshedding_status.txt").strip()
    v = int(float(txt))
    if v < 1:
        raise RuntimeError(f"unexpected status {txt}")
    return {"stage": v - 1, "checked": local_iso(NOW)}


@source("Open-Meteo (ECMWF weather, South Africa)")
def weather():
    def fetch(points, params, name):
        q = urllib.parse.urlencode({
            "latitude": ",".join(str(p["lat"]) for p in points), "longitude": ",".join(str(p["lon"]) for p in points),
            "hourly": params, "wind_speed_unit": "ms", "timezone": CFG["timezone"], "past_days": 1,
            "forecast_days": 5, "models": "ecmwf_ifs025"})
        d = get(f"https://api.open-meteo.com/v1/forecast?{q}", name=name, text=False)
        return d if isinstance(d, list) else [d]
    ws = CFG["wind_sites"]["sites"]
    wd = fetch(ws, "wind_speed_100m", "om_wind.json")
    sd = fetch(CFG["solar_sites"]["points"], "shortwave_radiation", "om_solar.json")
    pp = CFG["population_points"]["points"]
    pd_ = fetch(pp, "temperature_2m", "om_pop.json")
    times = wd[0]["hourly"]["time"]
    tot_mw, tot_w = sum(s["mw"] for s in ws), sum(p["w"] for p in pp)
    out, nulls = [], 0
    for i, t in enumerate(times):
        sp = [w["hourly"]["wind_speed_100m"][i] for w in wd]
        rad = [s["hourly"]["shortwave_radiation"][i] for s in sd]
        tmp = [p["hourly"]["temperature_2m"][i] for p in pd_]
        if any(v is None for v in sp + rad + tmp):
            nulls += 1
            continue
        out.append({"t": t + ":00+02:00", "wind_ms": round(sum(a * s["mw"] for a, s in zip(sp, ws)) / tot_mw, 2),
                    "ghi": round(statistics.fmean(rad), 1), "temp": round(sum(a * p["w"] for a, p in zip(tmp, pp)) / tot_w, 1),
                    "sites": [round(a, 1) for a in sp]})
    note("Open-Meteo SA", "hours with a missing value at any point dropped", nulls)
    note("Open-Meteo SA", "Open-Meteo asked for SAST directly (timezone=Africa/Johannesburg), so no shift needed", len(out))
    return {"hourly": out, "site_names": [s["name"] for s in ws]}


# ------------------------------------------------------------------ tariff calendar
def band_for(dt_local: datetime) -> str:
    tou = CFG["tou"]
    season = "high" if dt_local.month in tou["high_season_months"] else "low"
    wd = dt_local.weekday()
    kind = "saturday" if wd == 5 else "sunday" if wd == 6 else "weekday"
    h = dt_local.hour
    if h in tou[season][kind]["peak"]:
        return "peak"
    if h in tou[season][kind]["standard"]:
        return "standard"
    return "offpeak"


def tariff_hours(demand_fc):
    """Homeflex energy rate for every SAST hour from today to +3 days. Public holidays are not
    modelled (Homeflex treats them as their actual weekday anyway, per the schedule)."""
    hf = CFG["homeflex"]
    other = sum(hf["other_c_per_kwh"].values())
    fc = {r["t"]: r["contracted"] for r in (demand_fc or [])}
    days = []
    for i in range(4):
        d = TODAY + timedelta(days=i)
        hours = []
        for h in range(24):
            t = datetime(d.year, d.month, d.day, h, tzinfo=SAST)
            season = "high" if t.month in CFG["tou"]["high_season_months"] else "low"
            b = band_for(t)
            hours.append({"t": local_iso(t), "band": b, "c": hf[season][b], "all_in": round(hf[season][b] + other, 2),
                          "demand_fc": fc.get(local_iso(t))})
        dem = [x["demand_fc"] for x in hours if x["demand_fc"] is not None]
        days.append({"date": d.isoformat(), "season": "high" if d.month in CFG["tou"]["high_season_months"] else "low",
                     "weekday": d.strftime("%a"), "hours": hours, "avg_c": round(statistics.fmean(x["c"] for x in hours), 1),
                     "peak_demand_mw": round(max(dem)) if dem else None, "avg_demand_mw": round(statistics.fmean(dem)) if dem else None})
    return days


def main():
    t0 = time.time()
    for d in (ROOT / "data" / "raw_sa").glob("*"):
        if d.is_dir() and time.time() - d.stat().st_mtime > 2 * 86400:
            shutil.rmtree(d)
    sbu = station_build_up()
    dem = demand()
    brk = breakdowns()
    eaf = weekly_eaf()
    # An Eskom file can vanish for hours. Keep the last good version of that part and say so.
    old = OUT / "sa_latest.json"
    prev = json.loads(old.read_text(encoding="utf-8")) if old.exists() else {}
    def keep(new, name, value):
        if new is None and value:
            STATUS[name]["error"] = "Not available this run. Showing the last good data."
            return value
        return new
    files = prev.get("files", {})
    rows = lambda k, f: {"url": files.get(f), "rows": prev[k]} if prev.get(k) else None
    sbu = keep(sbu, "Eskom station build-up (hourly generation by type)", rows("build_up", "station_build_up"))
    dem = keep(dem, "Eskom hourly demand (actual and forecast)", prev.get("demand"))
    brk = keep(brk, "Eskom hourly breakdowns (UCLF + OCLF)", rows("breakdowns", "breakdowns"))
    eaf = keep(eaf, "Eskom weekly plant availability (EAF, PCLF, UCLF)", rows("weekly_eaf", "weekly_eaf"))
    last_real = sbu["rows"][-1]["t"] if sbu and sbu["rows"] else None
    ren = renewables_month(last_real)
    ren = keep(ren, "Eskom renewables, month to date", prev.get("renewables_daily"))
    ls = loadshedding()
    wx = weather()
    days = tariff_hours((dem or {}).get("forecast"))

    ef = CFG["emission_factors_t_per_mwh"]
    latest = mix = None
    if sbu and sbu["rows"]:
        latest = sbu["rows"][-1]
        keys = ["Coal", "Nuclear", "Wind", "Solar PV", "CSP", "Other RE", "Hydro", "Pumped storage", "Diesel OCGT", "Gas", "Imports"]
        tot = sum(latest[k] for k in keys)
        co2 = latest["Coal"] * ef["coal"] + latest["Diesel OCGT"] * ef["ocgt_diesel"] + latest["Gas"] * ef["gas"]
        mix = {"t": latest["t"], "total_mw": round(tot), "g_per_kwh": round(1000 * co2 / tot) if tot else None,
               "mix": [{"fuel": k, "mw": round(latest[k]), "pct": round(100 * latest[k] / tot, 1)} for k in keys if latest[k] > 0 or k in ("Coal", "Wind", "Solar PV")],
               "pumping_mw": round(latest["pumping"]), "mlr_mw": round(latest["mlr"]), "ils_mw": round(latest["ils"]), "ios_mw": round(latest["ios"])}
        note("CO2 estimate", "intensity computed from the mix with config factors (no official live SA feed)", 1)

    # daily summary of the last 7 days from the station build-up
    daily = []
    if sbu:
        by = defaultdict(list)
        for r in sbu["rows"]:
            by[r["t"][:10]].append(r)
        for d, rs in sorted(by.items()):
            if len(rs) < 20:
                continue
            gen = lambda k: sum(r[k] for r in rs) / 1000  # noqa: E731
            total = sum(gen(k) for k in ("Coal", "Nuclear", "Wind", "Solar PV", "CSP", "Other RE", "Hydro", "Pumped storage", "Diesel OCGT", "Gas", "Imports"))
            re_ = gen("Wind") + gen("Solar PV") + gen("CSP") + gen("Other RE")
            brk_d = [b["mw"] for b in (brk or {}).get("rows", []) if b["t"][:10] == d]
            daily.append({"date": d, "hours": len(rs), "gwh": round(total, 1), "re_pct": round(100 * re_ / total, 1) if total else None,
                          "coal_pct": round(100 * gen("Coal") / total, 1) if total else None,
                          "ocgt_gwh": round(gen("Diesel OCGT"), 1), "mlr_hours": sum(1 for r in rs if r["mlr"] > 0),
                          "mlr_gwh": round(gen("mlr"), 1), "breakdowns_avg_mw": round(statistics.fmean(brk_d)) if brk_d else None,
                          "peak_mw": round(max(sum(r[k] for k in ("Coal", "Nuclear", "Wind", "Solar PV", "CSP", "Other RE", "Hydro", "Pumped storage", "Diesel OCGT", "Gas", "Imports")) for r in rs))})

    out = {
        "market": "SA", "generated": local_iso(NOW), "run_id": RUN_ID, "today": TODAY.isoformat(),
        "loadshedding": ls, "latest": mix,
        "build_up": (sbu or {}).get("rows", []), "demand": dem, "breakdowns": (brk or {}).get("rows", []),
        "weekly_eaf": (eaf or {}).get("rows", []), "renewables_daily": ren or [], "daily": daily,
        "weather": wx, "days": days, "tariff": CFG["homeflex"], "tou": CFG["tou"],
        "thresholds": CFG["breakdown_thresholds_mw"], "emission_factors": ef,
        "files": {k: (v or {}).get("url") for k, v in {"station_build_up": sbu, "demand": dem, "breakdowns": brk, "weekly_eaf": eaf}.items()},
        "cleaning": CLEANING, "status": STATUS, "build_secs": round(time.time() - t0, 1),
    }
    OUT.mkdir(parents=True, exist_ok=True)
    body = json.dumps(out, separators=(",", ":"), default=str)
    (OUT / "sa_latest.json").write_text(body, encoding="utf-8")
    (OUT / "sa_latest.js").write_text("window.SA_DATA=" + body + ";", encoding="utf-8")
    bad = [k for k, v in STATUS.items() if not v.get("ok")]
    print(f"built {OUT / 'sa_latest.json'} in {out['build_secs']} s; sources ok {len(STATUS) - len(bad)}, failed {len(bad)}: {bad}")


if __name__ == "__main__":
    main()

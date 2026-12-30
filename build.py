"""Build the whole site into _site/. Standard library only.

    python build.py                      build with local state
    python build.py https://me.github.io/grid-watch/    first fetch the last good state from the live site

The published site carries its own last good data in state/, so nothing is committed on each run. A source that fails keeps its last good version.
"""
import json, os, shutil, subprocess, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STATE, SITE, WORK = ROOT / "state", ROOT / "_site", ROOT / "web" / "data"
FILES = ["latest.json", "sa_latest.json", "gas_cache.json", "news.js"]

def restore(base):
    """Bring back the state the live site published last time. Newer than the copies in the repository."""
    for f in FILES:
        try:
            with urllib.request.urlopen(f"{base.rstrip('/')}/state/{f}", timeout=30) as r:
                body = r.read().decode("utf-8")
            json.loads(body if f.endswith(".json") else body[body.index("{"):body.rindex(";")])
            (STATE / f).write_text(body, encoding="utf-8")
        except Exception as e:
            print(f"state: could not restore {f}, using the copy in the repository ({type(e).__name__})")

def run(script):
    try:
        r = subprocess.run([sys.executable, str(ROOT / "pipeline" / script)], capture_output=True, text=True, timeout=420)
        return r.returncode == 0, (r.stdout.strip() or (r.stderr.strip().splitlines() or ["failed"])[-1])
    except subprocess.TimeoutExpired:
        return False, "timed out"

def check_gb(d):
    p = [k for k in ("generation", "days", "carbon", "frequency") if not d.get(k)]
    if d.get("generation") and not 15000 < d["generation"]["demand_mw"] < 65000: p.append("demand out of range")
    if len(d.get("days") or []) < 4 or any(x["avg"] is None for x in (d.get("days") or [])[:2]): p.append("price days incomplete")
    return p

def check_sa(d):
    p = [k for k in ("days", "build_up", "weather") if not d.get(k)]
    if d.get("latest") and not 10000 < d["latest"]["total_mw"] < 45000: p.append("generation out of range")
    return p

def main():
    if len(sys.argv) > 1 and sys.argv[1]: restore(sys.argv[1])
    WORK.mkdir(parents=True, exist_ok=True); (ROOT / "data").mkdir(exist_ok=True)
    for f in ("latest.json", "sa_latest.json"): shutil.copy2(STATE / f, WORK / f)
    shutil.copy2(STATE / "gas_cache.json", ROOT / "data" / "gas_cache.json")
    with ThreadPoolExecutor(3) as ex:
        gb, sa, news = ex.map(run, ("build_data.py", "build_sa.py", "news.py"))
    log = []
    for (ok, out), f, check, name in ((gb, "latest.json", check_gb, "Britain"), (sa, "sa_latest.json", check_sa, "South Africa")):
        new = json.loads((WORK / f).read_text(encoding="utf-8")) if ok else {}
        bad = check(new) if ok else [out]
        if bad: log.append(f"- **{name}: kept the last good data.** {'; '.join(bad)}")
        else:
            shutil.copy2(WORK / f, STATE / f)
            down = [k for k, v in new["status"].items() if isinstance(v, dict) and v.get("ok") is False]
            log.append(f"- {name}: updated." + (f" Sources down: {', '.join(down)}" if down else ""))
    shutil.copy2(ROOT / "data" / "gas_cache.json", STATE / "gas_cache.json")
    log.append("- " + news[1])
    shutil.rmtree(SITE, ignore_errors=True); (SITE / "state").mkdir(parents=True)
    for f in ("index.html", "styles.css", "app.js", "sa.js", "live.js"): shutil.copy2(ROOT / f, SITE / f)
    for f in FILES: shutil.copy2(STATE / f, SITE / "state" / f)
    shutil.copy2(STATE / "news.js", SITE / "news.js")
    gbj, saj = ((STATE / f).read_text(encoding="utf-8").replace("<", "\\u003c") for f in ("latest.json", "sa_latest.json"))
    (SITE / "data.js").write_text(f"window.GRID_DATA={gbj};\nwindow.SA_DATA={saj};\n", encoding="utf-8")
    (SITE / "built.json").write_text(json.dumps({"gb": json.loads(gbj)["generated"], "sa": json.loads(saj)["generated"]}))
    print("\n".join(log))
    if os.environ.get("GITHUB_STEP_SUMMARY"): Path(os.environ["GITHUB_STEP_SUMMARY"]).write_text("### Build\n" + "\n".join(log) + "\n")
    if not gb[0] and not sa[0]: sys.exit("Both markets failed.")

if __name__ == "__main__":
    main()

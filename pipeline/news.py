"""Latest energy podcast episodes from EnergyPod's public API (https://energypod.io/api). Titles, shows, dates and links only.

Runs at most every 6 hours, because anonymous use has a small hourly quota. Standard library only.
"""
import json, sys, time, urllib.error, urllib.parse, urllib.request
from datetime import datetime, timezone
from pathlib import Path

BASE = "https://energypod.io"
OUT = Path(__file__).resolve().parents[1] / "state" / "news.js"
TOPICS = {"power-markets": "Power markets", "oil": "Oil", "gas": "Gas", "wind": "Wind", "solar": "Solar", "transmission": "Grid", "grid-reliability": "Grid"}

def load():
    t = OUT.read_text(encoding="utf-8")
    return json.loads(t[t.index("{"):t.rindex(";")])

def collect(rows):
    seen = {}
    for topic, h in rows:
        if not h["url"].startswith("/e/"): continue
        e = seen.setdefault(h["title"].strip().lower(), {"title": h["title"], "show": h["subtitle"], "url": BASE + h["url"],
                            "date": datetime.strptime(h["date"], "%b %d, %Y").strftime("%Y-%m-%d"), "topics": []})
        if topic not in e["topics"]: e["topics"].append(topic)
    return sorted(seen.values(), key=lambda e: e["date"], reverse=True)[:40]

def main():
    now = datetime.now(timezone.utc)
    if OUT.exists() and (now - datetime.fromisoformat(load()["fetched"])).total_seconds() < 6 * 3600:
        return print("news: less than 6 hours old, kept")
    rows = []
    for slug, label in TOPICS.items():
        q = urllib.parse.urlencode({"q": "energy", "type": "episode", "period": "month", "topic": slug})
        req = urllib.request.Request(f"{BASE}/api/v1/search?{q}", headers={"User-Agent": "grid-watch/1.0 (open-data dashboard)"})
        with urllib.request.urlopen(req, timeout=30) as r:
            rows += [(label, h) for h in json.loads(r.read())["results"]]
        time.sleep(0.5)
    items = collect(rows)
    if len(items) < 5: sys.exit("news: too few episodes, kept the old list")
    out = json.dumps({"fetched": now.isoformat(timespec="seconds"), "items": items}, ensure_ascii=False).replace("<", "\\u003c")
    OUT.write_text("const NEWS=" + out + ";\n", encoding="utf-8"); print("news:", len(items), "episodes")

if __name__ == "__main__":
    main()

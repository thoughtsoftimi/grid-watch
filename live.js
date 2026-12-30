/* Live updates in the browser, for the British sources that allow it (Elexon and the Carbon Intensity API).
   Frequency every minute; generation, inertia, imbalance, prices and carbon every five.
   Everything else comes from the scheduled build, and the page reloads itself when a newer build is out. */
(function () {
  "use strict";
  const G = window.GridWatch; if (!G || !location.protocol.startsWith("http")) return;
  const { D, S } = G, C = D.config_used || {}, E = "https://data.elexon.co.uk/bmrs/api/v1", CI = "https://api.carbonintensity.org.uk";
  const iso = (t) => new Date(t).toISOString().slice(0, 19) + "Z", MIN = 6e4;
  const londonDay = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date(t));
  async function get(url) {
    const c = new AbortController(), id = setTimeout(() => c.abort(), 20000);
    try { const r = await fetch(url, { signal: c.signal }); if (!r.ok) throw new Error(r.status); const j = await r.json(); return Array.isArray(j) ? j : j.data; } finally { clearTimeout(id); }
  }
  const sum = (a) => a.reduce((x, y) => x + y, 0);

  async function frequency() {
    const now = Date.now(), rows = (await get(`${E}/system/frequency?from=${iso(now - 60 * MIN)}&to=${iso(now)}`))
      .filter((r) => r.frequency > 47 && r.frequency < 52).sort((a, b) => (a.measurementTime < b.measurementTime ? -1 : 1));
    if (!rows.length) return;
    const last = rows[rows.length - 1], hz = last.frequency, d = hz - 50, a = Math.abs(d);
    D.frequency = { hz, t: last.measurementTime, state: a < .05 ? "steady" : a < .15 ? (d < 0 ? "a little low" : "a little high") : d < 0 ? "low" : "high",
      series: rows.filter((_, i) => i % 2 === 0).map((r) => ({ t: r.measurementTime, hz: r.frequency })) };
  }

  const CAT = { CCGT: "Gas", OCGT: "Gas", NUCLEAR: "Nuclear", WIND: "Wind", BIOMASS: "Biomass", NPSHYD: "Hydro", PS: "Pumped storage", COAL: "Coal", OIL: "Other", OTHER: "Other" };
  const ORDER = ["Nuclear", "Wind", "Small wind farms", "Solar", "Biomass", "Hydro", "Gas", "Coal", "Pumped storage", "Other", "Imports"];
  /** The same sums as build_generation() in pipeline/build_data.py. snap = {fuel: MW}. */
  function mixFrom(snap, t, solar, small) {
    const ics = C.interconnectors || {}, ef = C.emission_factors_g_per_kwh || {}, cats = {}, add = (k, v) => (cats[k] = (cats[k] || 0) + v);
    let exports = 0, net = 0, co2 = 0; const links = [], country = {};
    for (const [f, raw] of Object.entries(snap)) {
      const link = f.startsWith("INT"), g = raw < 0 && !link && f !== "PS" ? 0 : raw;
      if (link) {
        const m = ics[f] || { name: f, country: f }; net += g; if (g > 0) add("Imports", g); else exports -= g;
        country[m.country] = (country[m.country] || 0) + g; links.push({ code: f, name: m.name, country: m.country, mw: Math.round(g), sem: !!m.sem });
        if (g > 0) co2 += g * (ef[m.country] ?? 300);
      } else { if (f === "PS") { if (g > 0) add("Pumped storage", g); } else add(CAT[f] || "Other", g); if (g > 0) co2 += g * (ef[f] ?? 300); }
    }
    cats["Small wind farms"] = small; cats.Solar = solar;
    const supply = sum(Object.values(cats)), pumping = Math.max(0, -(snap.PS || 0)), demand = supply - exports - pumping, r = Math.round;
    return { t, mix: ORDER.filter((k) => k in cats && (k !== "Coal" || cats[k] > 0)).map((k) => ({ fuel: k, mw: r(cats[k]), pct: r(1000 * cats[k] / supply) / 10 })),
      supply_mw: r(supply), demand_mw: r(demand), transmission_mw: r(demand - solar - small), behind_meter_mw: r(solar + small), net_imports_mw: r(net), exports_mw: r(exports), pumping_mw: r(pumping),
      own_ci: r(co2 / supply), interconnectors: Object.entries(country).map(([c, mw]) => ({ country: c, mw: r(mw) })).sort((a, b) => Math.abs(b.mw) - Math.abs(a.mw)),
      links: links.sort((a, b) => Math.abs(b.mw) - Math.abs(a.mw)) };
  }
  function inertiaFrom(snap, demand) {
    const H = C.inertia_h_constants_s, GRP = { CCGT: "Gas", OCGT: "Gas", OIL: "Gas", NUCLEAR: "Nuclear", BIOMASS: "Biomass and coal", COAL: "Biomass and coal", NPSHYD: "Hydro and pumped storage", PS: "Hydro and pumped storage", OTHER: "Motors and small plant" };
    const p = {}; for (const [f, g] of Object.entries(snap)) if (H[f] && GRP[f] && g > 0) p[GRP[f]] = (p[GRP[f]] || 0) + g / .85 * H[f] / 1000;
    p["Motors and small plant"] = (p["Motors and small plant"] || 0) + demand / 1000 * C.inertia_demand_side_gva_s_per_gw.value;
    const tot = sum(Object.values(p)), mn = C.nes_minimum_inertia_gva_s.value;
    return { gva_s: Math.round(tot), level: tot < mn ? "Very low" : tot < mn * 1.4 ? "Low" : tot < mn * 2.2 ? "Normal" : "High", minimum: mn, above_min: Math.round(tot - mn),
      parts: Object.entries(p).sort((a, b) => b[1] - a[1]).map(([name, v]) => ({ name, gva_s: Math.round(v) })) };
  }
  async function generation() {
    if (!D.generation || !C.interconnectors) return;
    const now = Date.now(), rows = await get(`${E}/datasets/FUELINST/stream?publishDateTimeFrom=${iso(now - 45 * MIN)}&publishDateTimeTo=${iso(now)}`);
    const by = {}; for (const r of rows.sort((a, b) => (a.publishTime < b.publishTime ? -1 : 1))) (by[r.startTime] = by[r.startTime] || {})[r.fuelType] = r.generation;
    const times = Object.keys(by).sort(), full = Math.max(...times.map((t) => Object.keys(by[t]).length), 0);
    const ok = times.filter((t) => Object.keys(by[t]).length >= .9 * full); if (!ok.length) return;
    const t = ok[ok.length - 1]; if (t <= D.generation.t) return;
    const was = (f) => (D.generation.mix.find((m) => m.fuel === f) || {}).mw || 0;     // solar and small wind come from the last build
    const hist = D.generation.history, lastH = +new Date(hist[hist.length - 1].t);
    for (const u of ok) if (+new Date(u) - +new Date(hist[hist.length - 1].t) >= 15 * MIN) {
      const m = mixFrom(by[u], u, was("Solar"), was("Small wind farms")).mix, v = (k) => (m.find((x) => x.fuel === k) || {}).mw || 0;
      hist.push({ t: u, Gas: v("Gas"), Wind: v("Wind") + v("Small wind farms"), Nuclear: v("Nuclear"), Solar: v("Solar"), Imports: v("Imports"), Other: v("Biomass") + v("Hydro") + v("Coal") + v("Pumped storage") + v("Other") });
      if (+new Date(u) - +new Date(hist[0].t) > 1440 * MIN) hist.shift();
    }
    D.generation = { ...mixFrom(by[t], t, was("Solar"), was("Small wind farms")), history: hist };
    D.inertia = inertiaFrom(by[t], D.generation.demand_mw);
  }

  async function imbalance() {
    const today = londonDay(Date.now()), rows = (await get(`${E}/balancing/settlement/system-prices/${today}?format=json`)).sort((a, b) => (a.startTime < b.startTime ? -1 : 1));
    if (!rows.length) return;
    const list = rows.map((r) => ({ t: r.startTime, sp: r.settlementPeriod, date: r.settlementDate, price: +r.systemSellPrice.toFixed(2), niv: +r.netImbalanceVolume.toFixed(1), created: r.createdDateTime })), x = list[list.length - 1];
    D.imbalance = { ...x, state: x.niv < 0 ? "long" : "short", today: list };
  }

  async function prices() {   // half hours that have passed move from forecast to measured
    const d = (D.days || [])[0]; if (!d || d.date !== londonDay(Date.now())) return;
    const rows = await get(`${E}/balancing/pricing/market-index?from=${d.series[0].t}&to=${iso(Date.now())}&dataProviders=APXMIDP`), m = {};
    for (const r of rows) if (r.volume > 0) m[r.startTime] = r.price;
    const cut = Math.floor(Date.now() / (30 * MIN)) * 30 * MIN;
    for (const r of d.series) if (m[r.t] != null && +new Date(r.t) < cut) { r.p = m[r.t]; r.kind = "measured"; }
    d.avg = Math.round(sum(d.series.map((r) => r.p)) / d.series.length);
  }

  async function carbon() {
    if (!D.carbon) return;
    const n = (await get(`${CI}/intensity`))[0], day = await get(`${CI}/intensity/date/${londonDay(Date.now())}`), full = (s) => s.replace("Z", ":00Z");
    D.carbon = { ...D.carbon, now: n.intensity.actual ?? n.intensity.forecast, index: n.intensity.index, t: full(n.from),
      series: day.map((r) => ({ t: full(r.from), g: r.intensity.actual ?? r.intensity.forecast, kind: r.intensity.actual == null ? "forecast" : "actual" })) };
  }

  function redraw() {
    if (S.market !== "gb") return;
    G.header();
    const a = document.activeElement; if (a && /INPUT|SELECT|TEXTAREA/.test(a.tagName)) return;   // never redraw under someone's typing
    if (!["home", "live"].includes(S.page)) return;
    const open = [...document.querySelectorAll(".card.open")].map((c) => c.id), det = [...document.querySelectorAll(".card details[open]")].map((x) => x.closest(".card").id), y = scrollY;
    G.render();
    open.forEach((id) => document.getElementById(id)?.classList.add("open")); det.forEach((id) => document.querySelector(`#${id} details`)?.setAttribute("open", ""));
    scrollTo(0, y);
  }

  let ticks = 0, busy = false;
  async function tick() {
    if (document.hidden || busy) return; busy = true;
    const jobs = [frequency()]; if (ticks % 5 === 0) jobs.push(generation(), imbalance(), prices(), carbon());
    const res = await Promise.allSettled(jobs); window.GridWatch.lastErrors = res.filter((r) => r.status === "rejected").map((r) => String(r.reason));
    if (res[0].status === "fulfilled") { D.liveAt = iso(Date.now()); redraw(); } else if (D.liveAt && Date.now() - new Date(D.liveAt) > 15 * MIN) { D.liveAt = null; redraw(); }
    if (ticks % 5 === 4) try {
      const b = await (await fetch("built.json", { cache: "no-store" })).json(), typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || "");
      if (!typing && (b.gb > D.generated || b.sa > window.SA_DATA.generated)) return location.reload();
    } catch { /* try again next time */ }
    ticks++; busy = false;
  }
  window.GridWatch.mixFrom = mixFrom; window.GridWatch.inertiaFrom = inertiaFrom; window.GridWatch.tick = tick;
  tick(); setInterval(tick, MIN); document.addEventListener("visibilitychange", () => { if (!document.hidden) { ticks = Math.ceil(ticks / 5) * 5; tick(); } });
})();

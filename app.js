/* GB Grid Watch - renders web/data/latest.json (built by pipeline/build_data.py). No libraries. */
(function () {
  "use strict";
  const D = window.GRID_DATA;
  // the page may be read hours after it was built: planners must never offer a time that has passed
  const nowMs = () => Math.max(+new Date(D.generated), Date.now());
  const main = document.getElementById("main");
  if (!D) { main.innerHTML = '<p class="err">No data yet. Run <code>python pipeline/build_data.py</code> first.</p>'; return; }

  // ------------------------------------------------------------ formatting
  let TZ, fTime, fDay, fWk, fDate;
  function setTZ(tz) {
    if (tz === TZ) return;
    TZ = tz;
    fTime = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
    fDay = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" });
    fWk = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short" });
    fDate = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "numeric", month: "short" });
  }
  setTZ("Europe/London");
  const T = (iso) => fTime.format(new Date(iso));
  const dayName = (ymd) => fDay.format(new Date(ymd + "T12:00:00Z"));
  const wk = (ymd) => fWk.format(new Date(ymd + "T12:00:00Z"));
  const dm = (ymd) => fDate.format(new Date(ymd + "T12:00:00Z"));
  const n0 = (x) => x == null ? "–" : Math.round(x).toLocaleString("en-GB");
  const n1 = (x) => x == null ? "–" : (Math.round(x * 10) / 10).toLocaleString("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const gbp = (x) => x == null ? "–" : (x < 0 ? "−£" : "£") + n0(Math.abs(x));
  const gw = (mw) => mw == null ? "–" : n1(mw / 1000) + " GW";
  const mwgw = (mw) => mw == null ? "–" : Math.abs(mw) >= 1000 ? n1(mw / 1000) + " GW" : n0(mw) + " MW";
  const money = (x) => { if (x == null) return "–"; const a = Math.abs(x); const s = x < 0 ? "−" : "";
    return a >= 1e6 ? `${s}£${(a / 1e6).toFixed(1)}m` : a >= 1e3 ? `${s}£${Math.round(a / 1e3)}k` : `${s}£${Math.round(a)}`; };
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const ago = (iso) => { const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const avg = (a) => a.length ? sum(a) / a.length : null;

  // ------------------------------------------------------------ state
  const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem("ggw." + k)) ?? d; } catch { return d; } },
                  set: (k, v) => { try { localStorage.setItem("ggw." + k, JSON.stringify(v)); } catch {} } };
  const S = { page: "home", view: null, day: 0, market: store.get("market", "gb") };
  const days = D.days || [];

  // ------------------------------------------------------------ charts (inline SVG)
  const charts = {};
  let chartSeq = 0;
  const W = 600;

  function scaleY(min, max, h, pt, pb) {
    if (min === max) { min -= 1; max += 1; }
    const span = max - min, step = niceStep(span / 4);
    const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
    const ticks = []; for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(+v.toFixed(6));
    return { lo, hi, ticks, y: (v) => pt + (h - pt - pb) * (1 - (v - lo) / (hi - lo)) };
  }
  function niceStep(raw) { const p = Math.pow(10, Math.floor(Math.log10(raw || 1))); const m = raw / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p; }

  /** Time-series line chart. opts: {series:[{pts:[{t,v}],color,dash,name,width}], bands:[{from,to,fill}],
   *  h, yfmt, nowLine, x0, x1, zero} */
  function lineChart(opts) {
    const id = "c" + (++chartSeq), h = opts.h || 180, pl = 40, pr = 8, pt = 8, pb = 20;
    const all = opts.series.flatMap((s) => s.pts);
    if (!all.length) return '<p class="muted">No data.</p>';
    const xs = all.map((p) => +new Date(p.t));
    const x0 = opts.x0 ? +new Date(opts.x0) : Math.min(...xs), x1 = opts.x1 ? +new Date(opts.x1) : Math.max(...xs);
    const vals = all.map((p) => p.v).concat(opts.zero ? [0] : []);
    const sy = scaleY(Math.min(...vals), Math.max(...vals), h, pt, pb);
    const x = (t) => pl + (W - pl - pr) * ((+new Date(t)) - x0) / Math.max(1, x1 - x0);
    let g = `<g class="grid">${sy.ticks.map((v) => `<line x1="${pl}" x2="${W - pr}" y1="${sy.y(v)}" y2="${sy.y(v)}"/>`).join("")}</g>`;
    g += `<g class="axis">${sy.ticks.map((v) => `<text x="${pl - 6}" y="${sy.y(v) + 3}" text-anchor="end">${(opts.yfmt || n0)(v)}</text>`).join("")}`;
    const hours = (x1 - x0) / 3.6e6, every = hours > 60 ? 24 : hours > 30 ? 12 : hours > 8 ? 6 : hours > 2 ? 1 : 0.25;
    for (let t = Math.ceil(x0 / (every * 3.6e6)) * every * 3.6e6; t <= x1; t += every * 3.6e6) {
      const lab = every >= 24 ? wk(new Date(t).toISOString().slice(0, 10)) : T(new Date(t).toISOString());
      g += `<text x="${x(new Date(t).toISOString())}" y="${h - 4}" text-anchor="middle">${lab}</text>`;
    }
    g += "</g>";
    for (const b of opts.bands || []) g += `<rect x="${x(b.from)}" y="${pt}" width="${Math.max(0, x(b.to) - x(b.from))}" height="${h - pt - pb}" fill="${b.fill}"/>`;
    if (opts.zero && sy.lo < 0) g += `<line x1="${pl}" x2="${W - pr}" y1="${sy.y(0)}" y2="${sy.y(0)}" stroke="var(--text-3)"/>`;
    for (const s of opts.series) {
      if (!s.pts.length) continue;
      const d = s.pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${sy.y(p.v).toFixed(1)}`).join("");
      if (s.area) g += `<path d="${d}L${x(s.pts[s.pts.length - 1].t)},${sy.y(Math.max(sy.lo, 0))}L${x(s.pts[0].t)},${sy.y(Math.max(sy.lo, 0))}Z" fill="${s.color}" opacity=".12"/>`;
      g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2}" stroke-linejoin="round" stroke-linecap="round" ${s.dash ? 'stroke-dasharray="5 4"' : ""}/>`;
    }
    if (opts.nowLine) { const nx = x(opts.nowLine); if (nx >= pl && nx <= W - pr)
      g += `<line x1="${nx}" x2="${nx}" y1="${pt}" y2="${h - pb}" stroke="var(--text-3)" stroke-dasharray="2 3"/><text x="${nx + 3}" y="${pt + 9}" class="tiny" fill="var(--text-3)" font-size="10">now</text>`; }
    g += `<line class="xh" x1="0" x2="0" y1="${pt}" y2="${h - pb}" stroke="var(--text-2)" opacity="0"/>`;
    charts[id] = { x, opts, pl, pr, h, sy };
    return `<div class="chart" data-chart="${id}"><svg viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(opts.label || "chart")}">${g}</svg><div class="tip"></div></div>`;
  }

  /** Vertical bars on a category axis (supports negatives). bars: [{label, v, color, tip}] */
  function barChart(bars, opts = {}) {
    const id = "c" + (++chartSeq), h = opts.h || 160, pl = 44, pr = 6, pt = 8, pb = 20;
    if (!bars.length) return '<p class="muted">No data.</p>';
    const sy = scaleY(Math.min(0, ...bars.map((b) => b.v)), Math.max(0, ...bars.map((b) => b.v)), h, pt, pb);
    const bw = (W - pl - pr) / bars.length, gap = Math.min(4, bw * 0.25);
    let g = `<g class="grid">${sy.ticks.map((v) => `<line x1="${pl}" x2="${W - pr}" y1="${sy.y(v)}" y2="${sy.y(v)}"/>`).join("")}</g>`;
    g += `<g class="axis">${sy.ticks.map((v) => `<text x="${pl - 6}" y="${sy.y(v) + 3}" text-anchor="end">${(opts.yfmt || n0)(v)}</text>`).join("")}`;
    const every = Math.ceil(bars.length / (opts.maxLabels || 10));
    bars.forEach((b, i) => { if (i % every === 0) g += `<text x="${pl + bw * i + bw / 2}" y="${h - 4}" text-anchor="middle">${esc(b.label)}</text>`; });
    g += "</g>";
    bars.forEach((b, i) => {
      const y0 = sy.y(0), y1 = sy.y(b.v), top = Math.min(y0, y1), ht = Math.max(1, Math.abs(y1 - y0));
      const r = Math.min(4, (bw - gap) / 2);
      g += `<rect data-i="${i}" x="${pl + bw * i + gap / 2}" y="${top}" width="${Math.max(1, bw - gap)}" height="${ht}" rx="${ht > 2 * r ? r : 1}" fill="${b.color || "var(--s1)"}"/>`;
    });
    g += `<line x1="${pl}" x2="${W - pr}" y1="${sy.y(0)}" y2="${sy.y(0)}" stroke="var(--text-3)"/>`;
    charts[id] = { bars, bw, pl };
    return `<div class="chart" data-chart="${id}"><svg viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(opts.label || "bar chart")}">${g}</svg><div class="tip"></div></div>`;
  }

  /** Stacked area over time. rows: [{t, key: value...}], keys in stacking order, colors parallel. */
  function stackChart(rows, keys, colors, opts = {}) {
    const id = "c" + (++chartSeq), h = opts.h || 190, pl = 40, pr = 8, pt = 8, pb = 20;
    if (!rows.length) return '<p class="muted">No data.</p>';
    const x0 = +new Date(rows[0].t), x1 = +new Date(rows[rows.length - 1].t);
    const tot = rows.map((r) => sum(keys.map((k) => r[k] || 0)));
    const sy = scaleY(0, Math.max(...tot), h, pt, pb);
    const x = (t) => pl + (W - pl - pr) * ((+new Date(t)) - x0) / Math.max(1, x1 - x0);
    let g = `<g class="grid">${sy.ticks.map((v) => `<line x1="${pl}" x2="${W - pr}" y1="${sy.y(v)}" y2="${sy.y(v)}"/>`).join("")}</g>`;
    g += `<g class="axis">${sy.ticks.map((v) => `<text x="${pl - 6}" y="${sy.y(v) + 3}" text-anchor="end">${(opts.yfmt || n0)(v)}</text>`).join("")}`;
    for (let t = Math.ceil(x0 / 2.16e7) * 2.16e7; t <= x1; t += 2.16e7) g += `<text x="${x(new Date(t).toISOString())}" y="${h - 4}" text-anchor="middle">${T(new Date(t).toISOString())}</text>`;
    g += "</g>";
    const base = rows.map(() => 0);
    keys.forEach((k, ki) => {
      const top = rows.map((r, i) => base[i] + (r[k] || 0));
      const up = rows.map((r, i) => `${i ? "L" : "M"}${x(r.t).toFixed(1)},${sy.y(top[i]).toFixed(1)}`).join("");
      const down = rows.map((r, i) => `L${x(r.t).toFixed(1)},${sy.y(base[i]).toFixed(1)}`).reverse().join("");
      g += `<path d="${up}${down}Z" fill="${colors[ki]}" stroke="var(--surface)" stroke-width="1"/>`;
      top.forEach((v, i) => (base[i] = v));
    });
    g += `<line class="xh" x1="0" x2="0" y1="${pt}" y2="${h - pb}" stroke="var(--text)" opacity="0"/>`;
    charts[id] = { stack: true, rows, keys, x, pl, pr, x0, x1, fmt: opts.tipfmt || n0 };
    return `<div class="chart" data-chart="${id}"><svg viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(opts.label || "stacked chart")}">${g}</svg><div class="tip"></div></div>`;
  }

  function legend(items) {
    return `<div class="legend">${items.map((i) => `<span><i class="${i.kind || ""}" style="background:${i.color}"></i>${esc(i.name)}</span>`).join("")}</div>`;
  }

  // hover layer (one delegated handler for every chart)
  document.addEventListener("mousemove", (e) => {
    const el = e.target.closest && e.target.closest(".chart");
    document.querySelectorAll(".tip.on").forEach((t) => { if (!el || !el.contains(t)) t.classList.remove("on"); });
    if (!el) return;
    const c = charts[el.dataset.chart]; if (!c) return;
    const svg = el.querySelector("svg"), tip = el.querySelector(".tip"), rect = svg.getBoundingClientRect();
    const px = (e.clientX - rect.left) * (W / rect.width);
    if (c.bars) {
      const i = Math.floor((px - c.pl) / c.bw); const b = c.bars[i];
      if (!b) { tip.classList.remove("on"); return; }
      tip.innerHTML = b.tip || `${esc(b.label)}: ${n0(b.v)}`;
    } else if (c.stack) {
      const t = c.x0 + (px - c.pl) / (W - c.pl - c.pr) * (c.x1 - c.x0);
      let best = c.rows[0]; for (const r of c.rows) if (Math.abs(+new Date(r.t) - t) < Math.abs(+new Date(best.t) - t)) best = r;
      tip.innerHTML = `<b>${T(best.t)}</b> · ` + c.keys.slice().reverse().map((k) => `${k} ${c.fmt(best[k])}`).join(" · ");
      const xh = svg.querySelector(".xh"); xh.setAttribute("x1", c.x(best.t)); xh.setAttribute("x2", c.x(best.t)); xh.setAttribute("opacity", ".5");
    } else {
      let best = null, bd = 1e9;
      for (const s of c.opts.series) for (const p of s.pts) { const d = Math.abs(c.x(p.t) - px); if (d < bd) { bd = d; best = p; } }
      if (!best) return;
      const lines = c.opts.series.map((s) => { const p = s.pts.find((q) => q.t === best.t); return p ? `${esc(s.name || "")} ${(c.opts.tipfmt || c.opts.yfmt || n0)(p.v)}` : null; }).filter(Boolean);
      tip.innerHTML = `<b>${T(best.t)}</b> · ${lines.join(" · ")}`;
      const xh = svg.querySelector(".xh"); xh.setAttribute("x1", c.x(best.t)); xh.setAttribute("x2", c.x(best.t)); xh.setAttribute("opacity", ".4");
    }
    tip.style.left = Math.min(rect.width - 60, Math.max(60, e.clientX - rect.left)) + "px";
    tip.style.top = (e.clientY - rect.top) + "px";
    tip.classList.add("on");
  });

  function hbars(rows, opts = {}) {
    const max = opts.max || Math.max(1, ...rows.map((r) => Math.abs(r.v)));
    return `<div class="hbars ${opts.diverging ? "dbars" : ""}">` + rows.map((r) => {
      let fill;
      if (opts.diverging) {
        const w = 50 * Math.abs(r.v) / max;
        fill = `<div class="zero"></div><div class="fill ${r.v < 0 ? "neg" : ""}" style="left:${r.v < 0 ? 50 - w : 50}%;width:${w}%;background:${r.v < 0 ? "var(--s2)" : "var(--s1)"}"></div>`;
      } else fill = `<div class="fill" style="width:${100 * Math.max(0, r.v) / max}%;background:${r.color || "var(--accent)"}"></div>`;
      return `<span>${esc(r.label)}</span><div class="track">${fill}</div><span class="num">${r.text ?? n0(r.v)}</span>`;
    }).join("") + "</div>";
  }

  // ------------------------------------------------------------ card shell
  function card(id, title, sub, body, about) {
    return `<section class="card" id="${id}"><div class="head"><div class="grow"><h2>${title}</h2>${sub ? `<div class="sub">${sub}</div>` : ""}</div>` +
      (about ? `<button class="info" aria-label="About this card" data-about>i</button>` : "") + `</div>` +
      (about ? `<div class="about">${about}</div>` : "") + body + `</section>`;
  }
  document.addEventListener("click", (e) => { const b = e.target.closest("[data-about]"); if (b) b.closest(".card").classList.toggle("open"); });

  // ------------------------------------------------------------ price helpers
  const dayObj = (i) => days[i] || null;
  const isToday = (i) => i === 0;
  function windows(series, slots) {   // rolling windows of `slots` half-hours
    const out = [];
    for (let i = 0; i + slots <= series.length; i++) {
      const s = series.slice(i, i + slots);
      out.push({ from: s[0].t, to: new Date(+new Date(s[slots - 1].t) + 1.8e6).toISOString(), avg: avg(s.map((r) => r.p)), i });
    }
    return out;
  }
  function cheapDear(series, slots = 4) {
    const w = windows(series, slots); if (!w.length) return {};
    return { cheap: w.reduce((a, b) => (b.avg < a.avg ? b : a)), dear: w.reduce((a, b) => (b.avg > a.avg ? b : a)) };
  }
  // for today, cheapest/dearest windows only look at what is still ahead (from the current half-hour)
  const ahead = (d) => d.date !== D.today ? d.series : d.series.filter((r) => +new Date(r.t) > nowMs() - 1.8e6);
  const span = (w) => `${T(w.from)}–${T(w.to).replace(/^00:00$/, "00:00")}`;

  function priceChart(d, h = 190) {
    const meas = d.series.filter((r) => r.kind === "measured").map((r) => ({ t: r.t, v: r.p }));
    const fc = d.series.filter((r) => r.kind === "forecast").map((r) => ({ t: r.t, v: r.p }));
    if (meas.length && fc.length) fc.unshift(meas[meas.length - 1]);
    const { cheap, dear } = cheapDear(ahead(d));
    const bands = []; if (cheap) bands.push({ from: cheap.from, to: cheap.to, fill: "var(--cheap)" }); if (dear) bands.push({ from: dear.from, to: dear.to, fill: "var(--dear)" });
    const [a, b] = dayBounds(d.date);
    return lineChart({ series: [{ pts: meas, color: "var(--measured)", name: "measured £" }, { pts: fc, color: "var(--forecast)", dash: true, name: "forecast £" }],
      bands, h, yfmt: (v) => "£" + n0(v), tipfmt: (v) => "£" + n0(v) + "/MWh", nowLine: d.date === D.today ? D.generated : null, x0: a, x1: b, label: "Wholesale price by half-hour" }) +
      legend([{ name: "Measured (Elexon MID)", color: "var(--measured)", kind: "line" }, { name: "Forecast", color: "var(--forecast)", kind: "dash" },
        { name: "Cheapest 2 h", color: "var(--cheap)" }, { name: "Dearest 2 h", color: "var(--dear)" }]);
  }
  function dayBounds(ymd) {     // UTC ISO strings of a London day, from the series itself
    const d = days.find((x) => x.date === ymd);
    if (d && d.series.length) return [d.series[0].t, new Date(+new Date(d.series[d.series.length - 1].t) + 1.8e6).toISOString()];
    return [ymd + "T00:00:00Z", ymd + "T23:59:00Z"];
  }

  // ------------------------------------------------------------ header
  function header() {
    const chips = [];
    if (D.frequency) chips.push(`<a class="chip" href="#/live?card=frequency" title="Grid frequency, Elexon"><span class="num">${D.frequency.hz.toFixed(2)} Hz</span><small>${T(D.frequency.t)}</small></a>`);
    if (D.imbalance) chips.push(`<a class="chip" href="#/live?card=imbalance" title="Imbalance price, Elexon"><span class="num">${gbp(D.imbalance.price)}</span><small>${T(D.imbalance.t)}</small></a>`);
    if (D.carbon) chips.push(`<a class="chip" href="#/live?card=co2" title="Carbon intensity, NESO"><span class="num">${D.carbon.now} g/kWh</span><small>${T(D.carbon.t)}</small></a>`);
    document.getElementById("chips").innerHTML = chips.join("");
    document.getElementById("updated").textContent = D.liveAt ? "Live · checked " + T(D.liveAt) : "Updated " + dayName(D.generated.slice(0, 10)) + " " + T(D.generated);
    document.querySelectorAll("#tabs a").forEach((a) => { if (a.dataset.page === S.page) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    const dd = document.getElementById("days");
    if (["home", "plan", "grid"].includes(S.page) && days.length) {
      const d = dayObj(S.day);
      dd.style.display = "";
      dd.innerHTML = `<button class="arrow" data-dayshift="-1" aria-label="Previous day">‹</button>` +
        `<div class="now"><b>${S.day === 0 ? "Today" : S.day === 1 ? "Tomorrow" : wk(d.date)} · ${dayName(d.date)}</b><span>${gbp(d.avg)}/MWh day average</span></div>` +
        days.map((x, i) => `<button class="daybtn" data-day="${i}" aria-pressed="${i === S.day}"><b>${i === 0 ? "Today" : i === 1 ? "Tomorrow" : dayName(x.date)}</b><span class="num">${gbp(x.avg)}</span></button>`).join("") +
        `<button class="arrow" data-dayshift="1" aria-label="Next day">›</button>`;
    } else dd.style.display = "none";
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-day],[data-dayshift]"); if (!b) return;
    S.day = b.dataset.day != null ? +b.dataset.day : Math.max(0, Math.min(days.length - 1, S.day + +b.dataset.dayshift));
    render();
  });

  function cardnav(items) { return `<div class="cardnav">${items.map(([id, name]) => `<a href="#/${S.page}?card=${id}" data-card="${id}">${name}</a>`).join("")}</div>`; }
  document.addEventListener("click", (e) => { const a = e.target.closest("[data-card]"); if (!a) return; e.preventDefault(); const el = document.getElementById(a.dataset.card); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); });

  // ================================================================ HOME
  function cardLive() {
    const g = D.generation, gb = D.gas_burned;
    const pct = (f) => (g?.mix.find((m) => m.fuel === f) || {}).pct;
    const co2since = gb ? gb.co2_since_start_t : null;
    const body = `<div class="row"><span class="big num">${D.frequency ? D.frequency.hz.toFixed(3) + " Hz" : "–"}</span><span class="muted">updated ${D.frequency ? ago(D.frequency.t) : "–"}</span></div>
      <div class="mid" style="margin:8px 0 2px">Gas ${n0(pct("Gas"))}% · Wind ${n0((pct("Wind") || 0) + (pct("Small wind farms") || 0))}%</div>
      ${D.units ? `<div class="tiny">${T(D.units.sp_start)} · NESO turned down ${n0(sum(Object.values(D.units.turned_down).map((x) => x.units)))} units and turned up ${n0(sum(Object.values(D.units.turned_up).map((x) => x.units)))} this half-hour</div>` : ""}
      ${gb ? `<div class="pills"><div class="pill"><b class="num">${n1(gb.gw)} GW</b>Gas burned now</div><div class="pill"><b class="num">${n1(co2since / 1000)} kt</b>CO₂ since 05:00</div></div>
      ${hbars(["Heating", "Power", "Industry"].map((k) => ({ label: k, v: gb.by_use[k], text: Math.round(100 * gb.by_use[k] / gb.gw) + "%" })))}` : ""}
      <p class="tiny"><a href="#/live">All live cards ›</a></p>`;
    return card("live", "Live", "", body, "Frequency every 15 s from Elexon. Mix from Elexon FUELINST plus PV_Live solar and NESO's embedded wind. Gas burned is National Gas's 2-minute NTS demand flow converted at 11 GWh per million m³; CO₂ at 0.183 t per MWh of gas.");
  }

  function cardTariff() {
    if (!D.agile) return "";
    const region = store.get("region", "C");
    const r = D.agile[region] || Object.values(D.agile)[0];
    const d = dayObj(S.day);
    const [a, b] = d ? dayBounds(d.date) : [null, null];
    const rates = r.rates.filter((x) => (!a || (x.t >= a && x.t < b)));
    const opts = Object.entries(D.agile).map(([k, v]) => `<option value="${k}" ${k === region ? "selected" : ""}>${esc(v.region)} (${k})</option>`).join("");
    let body = `<label class="f">Agile Octopus region<select id="region">${opts}</select></label>`;
    if (rates.length) {
      const cd = cheapDear(rates.map((x) => ({ t: x.t, p: x.p })));
      body += `<div class="pills"><div class="pill"><b class="num">${n1(avg(rates.map((x) => x.p)))}p</b>day average</div>
        ${cd.cheap ? `<div class="pill cheap"><b class="num">${span(cd.cheap)}</b>${n1(cd.cheap.avg)}p cheapest 2 h</div>` : ""}
        ${cd.dear ? `<div class="pill dear"><b class="num">${span(cd.dear)}</b>${n1(cd.dear.avg)}p dearest 2 h</div>` : ""}</div>` +
        lineChart({ series: [{ pts: rates.map((x) => ({ t: x.t, v: x.p })), color: "var(--s1)", name: "p/kWh" }], h: 150, yfmt: (v) => n0(v) + "p", tipfmt: (v) => n1(v) + "p/kWh", zero: true, nowLine: S.day === 0 ? D.generated : null, label: "Agile unit rate" });
    } else body += `<p class="muted">Octopus publishes the next day's Agile rates at about 16:00. Not out yet for ${d ? dayName(d.date) : "this day"}.</p>`;
    return card("tariff", "Your tariff in p/kWh", "Agile Octopus, published rates incl. VAT", body,
      "Rates straight from Octopus's public API (no key). Agile follows the GB day-ahead auction: roughly 2.0–2.4 × the wholesale price plus a 11–14p adder from 16:00 to 19:00, capped at 100p. Your choice of region is kept in this browser only.");
  }
  document.addEventListener("change", (e) => { if (e.target.id === "region") { store.set("region", e.target.value); render(); } });

  function cardPrice() {
    const d = dayObj(S.day); if (!d) return "";
    const cd = cheapDear(ahead(d));
    const m = D.model;
    const meas = d.series.filter((r) => r.kind === "measured");
    const body = `<div class="pills"><div class="pill"><b class="num">${gbp(d.avg)}/MWh</b>day avg</div>
      ${cd.cheap ? `<div class="pill cheap"><b class="num">${span(cd.cheap)}</b>${gbp(cd.cheap.avg)} cheapest 2 h</div>` : ""}
      ${cd.dear ? `<div class="pill dear"><b class="num">${span(cd.dear)}</b>${gbp(cd.dear.avg)} dearest 2 h</div>` : ""}</div>` + priceChart(d) +
      (m ? `<details style="margin-top:8px"><summary>Range and model fit</summary><p class="tiny">80% range on each half-hour: ±${gbp(1.69 * m.sigma)}/MWh. The textbook width (1.28σ) caught only about 68% of prices in a two-year test, so this one is widened to catch 80%. Fit on ${n0(m.n)} half-hours, R² ${m.r2}. ${meas.length ? `Measured to ${T(new Date(+new Date(meas[meas.length - 1].t) + 1.8e6).toISOString())}.` : ""}</p></details>` : "");
    return card("price", `Price · ${S.day === 0 ? "Today" : dayName(d.date)}`, `Forecast made ${T(D.generated)}`, body,
      "Measured half-hours are Elexon's Market Index Price (APX). The rest is our forecast: price = a + b × (national demand − wind) + a time-of-day shape, fitted on the last 28 days, with demand from NESO's forecast and wind from Elexon's WINDFOR (ECMWF wind past its horizon). It is a simple open model, not the day-ahead auction result.");
  }

  function cardChances() {
    const d = dayObj(S.day); if (!d || !d.chances) return "";
    const c = d.chances;
    const rows = [["Any negative half-hour", c.negative], ["A half-hour above £300/MWh", c.above_300], ["Max − min spread over £150", c.spread_150]];
    const body = `<table class="t"><tbody>${rows.map(([k, v]) => `<tr><td>${k}</td><td><b class="num">${v}%</b></td></tr>`).join("")}</tbody></table>`;
    return card("chances", `Chances · ${S.day === 0 ? "Today" : dayName(d.date)}`, "The chance of extreme prices", body,
      "3,000 simulated days: the central forecast plus errors that follow the model's recent error size and persistence (AR(1)). Measured half-hours are fixed.");
  }

  function cardWindSolar() {
    const d = dayObj(S.day); if (!d) return "";
    const [a, b] = dayBounds(d.date);
    const hrs = (D.weather?.hourly || []).filter((h) => h.t >= a && h.t < b);
    const body = `<div class="pills"><div class="pill"><b class="num">${n1(d.wind_gw)} GW</b>wind, day average ${d.wind_label ? `· ${d.wind_label}` : ""}</div>
      <div class="pill"><b class="num">${d.solar_kwh_kwp ?? "–"} kWh/kWp</b>solar yield</div><div class="pill"><b class="num">${d.temp_c ?? "–"}°C</b>mean, where people live</div></div>` +
      lineChart({ series: [{ pts: hrs.map((h) => ({ t: h.t, v: h.wind_ms })), color: "var(--s1)", name: "wind m/s", area: true }], h: 120, yfmt: (v) => n0(v), tipfmt: (v) => n1(v) + " m/s", label: "Wind speed at farms" }) +
      `<div class="tiny">Wind at 100 m at the main farm clusters, m/s</div>` +
      lineChart({ series: [{ pts: hrs.map((h) => ({ t: h.t, v: h.ghi })), color: "var(--s4)", name: "sun W/m²", area: true }], h: 100, yfmt: (v) => n0(v), tipfmt: (v) => n0(v) + " W/m²", label: "Sunshine" }) +
      `<div class="tiny">Sunshine, W/m² · ECMWF via <a href="https://open-meteo.com/">Open-Meteo</a>, CC BY 4.0</div>`;
    return card("windsolar", `Wind and solar · ${S.day === 0 ? "Today" : dayName(d.date)}`, "", body,
      "Wind GW is the transmission wind forecast (Elexon WINDFOR) used in the price model. Solar yield = sunshine summed over the day × 0.8 performance ratio.");
  }

  function cardNextDays() {
    const rows = days.slice(1).map((d) => `<tr><td>${dayName(d.date)}</td><td>${n0(d.avg)}</td><td>${n0(d.wind_gw)}</td><td>${d.solar_kwh_kwp ?? "–"}</td><td>${d.temp_c ?? "–"}</td><td>${n0(d.demand_gw)}</td></tr>`).join("");
    return card("nextdays", "Next days", "", `<table class="t"><thead><tr><th></th><th>Price £/MWh</th><th>Wind GW</th><th>Solar kWh/kWp</th><th>Temp °C</th><th>Demand GW</th></tr></thead><tbody>${rows}</tbody></table>`,
      "Day averages of our half-hourly forecast. Demand is NESO's national demand forecast (excludes embedded solar and wind).");
  }

  function cardRecent() {
    const r = D.review, hist = (D.daily_history || []).slice().reverse();
    let body = "";
    if (r && r.avg_price != null) {
      const b = r.balancing_day, c = r.constraints_day;
      body += `<p><b>Yesterday on the GB grid</b> · ${dayName(r.date)}: a <span class="tag ${r.label}">${r.label || ""}</span> day, wholesale ${gbp(r.avg_price)}/MWh on average (${gbp(r.min_price)}–${gbp(r.max_price)}).
        ${b ? `NESO's latest full balancing day is ${dayName(b.date)}: ${money(b.total)}, of which constraints ${money(b.Constraints)}.` : ""}</p>`;
    }
    body += `<table class="t"><thead><tr><th>Day</th><th>Avg £/MWh</th><th>Range</th><th>Wind</th></tr></thead><tbody>` +
      hist.slice(0, 10).map((h) => `<tr><td>${dayName(h.date)} <span class="tag ${h.label}">${h.label || ""}</span></td><td>${n0(h.avg)}</td><td>${n0(h.min)}–${n0(h.max)}</td><td>${n1(h.wind_gw)} GW ${h.wind_label ? `<span class="tiny">${h.wind_label}</span>` : ""}</td></tr>`).join("") + "</tbody></table>";
    return card("recent", "Recent days", "Measured, from Elexon", body, "Dear / Typical / Cheap compare each day's average with the last 28 days (thirds). Wind labels: under 4 GW very calm, 8 calm, 13 breezy, 18 windy.");
  }

  function cardNews(card, esc, dm) {
    if (typeof NEWS === "undefined" || !NEWS.items.length) return "";
    const rows = NEWS.items.filter((e) => /^https:\/\//.test(e.url)).slice(0, 8).map((e) => `<tr><td><a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.title)}</a><div class="tiny">${esc(e.show)} · ${dm(e.date)} · ${e.topics.map(esc).join(", ")}</div></td></tr>`).join("");
    return card("news", "Latest in energy", `Podcast episodes, collected ${dm(NEWS.fetched.slice(0, 10))}`, `<table class="t"><tbody>${rows}</tbody></table><p class="tiny"><a href="https://energypod.io/feed" target="_blank" rel="noopener">Open the live feed ›</a></p>`,
      "Titles and links from EnergyPod's public API. Each link opens its page there.");
  }
  function pageHome() {
    return cardnav([["tariff", "Your tariff"], ["nextdays", "Next days"], ["price", "Price"], ["chances", "Chances"], ["windsolar", "Wind and solar"], ["recent", "Recent days"], ["news", "Latest in energy"], ["live", "Live"]]) +
      `<div class="grid">${cardLive()}${cardTariff()}${cardPrice()}${cardChances()}${cardWindSolar()}${cardNextDays()}${cardRecent()}${cardNews(card, esc, dm)}</div>`;
  }

  // ================================================================ PLAN
  const P = Object.assign({ kwh: 30, kw: 7.4, eff: 90, ready: "07:00", avoidPeak: true, bmw: 1, bh: 2, beff: 88 }, store.get("plan", {}));
  function futureSeries() {   // measured+forecast from the current half-hour onward, all days
    const now = nowMs() - 1.8e6;
    return days.flatMap((d) => d.series).filter((r) => +new Date(r.t) > now);
  }
  function localHM(iso) { return T(iso); }
  function inPeak(iso) { const h = +localHM(iso).slice(0, 2); return h >= 16 && h < 19; }

  function cardDaysAhead() {
    const cheapest = days.slice(1).reduce((a, b) => (b.avg != null && (a == null || b.avg < a.avg) ? b : a), null);
    const body = `<div class="pills">${days.map((d, i) => `<button class="daybtn" data-day="${i}" aria-pressed="${i === S.day}"><b>${wk(d.date)} ${dm(d.date).split(" ")[0]}</b><span class="num">${n0(d.avg)}</span>${cheapest && d.date === cheapest.date ? ' <span class="tag Cheap">cheapest</span>' : ""}</button>`).join("")}</div>` +
      (cheapest ? `<p class="tiny">Cheapest of the ${days.length - 1} days after today: ${dayName(cheapest.date)}, ${gbp(cheapest.avg)}/MWh on average.</p>` : "");
    return card("week", "Days ahead", "Daily average wholesale price, tap a day to show it", body);
  }

  function cardGridDay() {
    const d = dayObj(S.day); if (!d) return "";
    const warn = (D.warnings || []).filter((w) => /margin|capacity market|demand control|high risk/i.test(w.type + " " + w.text));
    const body = `<div class="mid">${d.label || "–"}${d.wind_label ? `, ${d.wind_label.toLowerCase()}` : ""}</div>
      <p class="muted">${d.label === "Dear" ? "Prices sit in the top third of the last four weeks." : d.label === "Cheap" ? "Prices sit in the bottom third of the last four weeks." : "Prices are in the middle of the last four weeks."}
      ${d.wind_gw != null ? ` Wind averages ${n1(d.wind_gw)} GW.` : ""}</p>` +
      (S.day === 0 && warn.length ? warn.slice(0, 2).map((w) => `<div class="warn"><b>${esc(w.type)} · ${T(w.t)}</b>${esc(w.text.slice(0, 200))}</div>`).join("") : "");
    return card("gridday", `Grid day · ${S.day === 0 ? "Today" : dayName(d.date)}`, "", body);
  }

  function cardWindows() {
    const d = dayObj(S.day); if (!d) return "";
    const blocks = [];
    const ser = ahead(d);
    for (let i = 0; i + 4 <= ser.length; i++) {
      const hm = localHM(ser[i].t);
      if (hm.endsWith(":00") && (+hm.slice(0, 2)) % 2 === 0) { const s = ser.slice(i, i + 4); blocks.push({ from: s[0].t, to: new Date(+new Date(s[3].t) + 1.8e6).toISOString(), avg: avg(s.map((r) => r.p)) }); }
    }
    blocks.sort((a, b) => a.avg - b.avg);
    const { dear } = cheapDear(ahead(d));
    const body = `<table class="t"><tbody>${blocks.slice(0, 3).map((b, i) => `<tr><td>${i + 1} · ${span(b)}</td><td class="num">~${gbp(b.avg)}/MWh</td></tr>`).join("")}
      ${dear ? `<tr><td><span class="tag Dear">Avoid</span> ${span(dear)}</td><td class="num">~${gbp(dear.avg)}/MWh</td></tr>` : ""}</tbody></table><p class="tiny">Forecast made ${T(D.generated)}</p>`;
    return card("windows", `Best 2 h windows · ${S.day === 0 ? "Today" : dayName(d.date)}`, "Fixed 2 h guide", body,
      "Ranks the twelve fixed two-hour blocks (00:00, 02:00 …) by average price. Avoid is the dearest rolling two hours.");
  }

  function planCharge(settings, series) {
    const need = settings.kwh / (settings.kw * settings.eff / 100);             // hours plugged in
    const slots = Math.ceil(need * 2);
    // deadline: next occurrence of `ready` after now
    let deadline = null;
    for (const r of series) { if (localHM(r.t) === settings.ready && +new Date(r.t) > nowMs()) { deadline = r.t; break; } }
    const pool = series.filter((r) => (!deadline || r.t < deadline) && !(settings.avoidPeak && inPeak(r.t)));
    if (pool.length < slots) return { error: "Not enough half-hours before your ready time." };
    const pick = pool.slice().sort((a, b) => a.p - b.p).slice(0, slots).sort((a, b) => (a.t < b.t ? -1 : 1));
    return { pick, avg: avg(pick.map((r) => r.p)), deadline, hours: need };
  }

  function cardCharge() {
    const res = planCharge(P, futureSeries());
    const form = `<div class="form">
      <label class="f">Energy (kWh)<input type="number" min="1" max="200" data-p="kwh" value="${P.kwh}"></label>
      <label class="f">Charger (kW)<select data-p="kw">${[3.7, 7.4, 11, 22].map((v) => `<option ${v == P.kw ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      <label class="f">Charger efficiency (%)<input type="number" min="50" max="100" data-p="eff" value="${P.eff}"></label>
      <label class="f">Ready by<select data-p="ready">${["07:00", "08:00", "17:00"].map((v) => `<option ${v === P.ready ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      <label class="f"><span><input type="checkbox" data-p="avoidPeak" ${P.avoidPeak ? "checked" : ""}> Avoid 16:00–19:00 peak</span></label></div>`;
    let out = "";
    if (res.error) out = `<p class="err">${res.error}</p>`;
    else {
      const groups = []; let g = null;
      for (const r of res.pick) { if (g && +new Date(r.t) - +new Date(g.last) === 1.8e6) { g.last = r.t; g.ps.push(r.p); } else { g = { first: r.t, last: r.t, ps: [r.p] }; groups.push(g); } }
      out = `<p>Charge for ${n1(res.hours)} h, at ${gbp(res.avg)}/MWh wholesale on average:</p><table class="t"><tbody>` +
        groups.map((g) => `<tr><td>${dayName(new Date(g.first).toISOString().slice(0, 10)).split(" ")[0]} ${T(g.first)}–${T(new Date(+new Date(g.last) + 1.8e6).toISOString())}</td><td class="num">${gbp(avg(g.ps))}</td></tr>`).join("") + "</tbody></table>";
    }
    return card("charge", "Charge planner · From now", "When to charge, across the days ahead, for the least", form + out,
      "Picks the cheapest half-hours between now and your ready time from the measured + forecast price, skipping the evening peak if you ask. Settings are kept in this browser.");
  }

  function planBattery(series, mw, hrs, eff) {
    const k = Math.round(hrs * 2); let best = null;
    for (let split = k; split <= series.length - k; split++) {
      const before = series.slice(0, split).slice().sort((a, b) => a.p - b.p).slice(0, k);
      const after = series.slice(split).slice().sort((a, b) => b.p - a.p).slice(0, k);
      const val = mw * 0.5 * (sum(after.map((r) => r.p)) * eff - sum(before.map((r) => r.p)));
      if (!best || val > best.val) best = { val, charge: before, discharge: after };
    }
    return best;
  }
  function cardBattery() {
    const d = dayObj(S.day); if (!d) return "";
    const b = planBattery(ahead(d), +P.bmw, +P.bh, P.beff / 100);
    const form = `<div class="form"><label class="f">Power (MW)<input type="number" min="0.1" step="0.1" data-p="bmw" value="${P.bmw}"></label>
      <label class="f">Duration (h)<select data-p="bh">${[1, 2, 4].map((v) => `<option ${v == P.bh ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      <label class="f">Round-trip efficiency (%)<input type="number" min="50" max="100" data-p="beff" value="${P.beff}"></label></div>`;
    if (!b) return card("battery", "Battery planner", "", form + '<p class="muted">Not enough half-hours.</p>');
    if (b.val <= 0) return card("battery", `Battery planner · ${S.day === 0 ? "Today" : dayName(d.date)}`, "", form + '<p class="muted">No cycle makes money in the half-hours left. Pick another day.</p>');
    const ch = new Set(b.charge.map((r) => r.t)), dis = new Set(b.discharge.map((r) => r.t));
    const bars = d.series.map((r) => ({ label: T(r.t), v: r.p, color: ch.has(r.t) ? "var(--good)" : dis.has(r.t) ? "var(--critical)" : "var(--line)",
      tip: `${T(r.t)} · ${gbp(r.p)}/MWh ${ch.has(r.t) ? "· charge" : dis.has(r.t) ? "· discharge" : ""}` }));
    const body = form + `<div class="pills"><div class="pill"><b class="num">${money(b.val)}</b>one cycle, wholesale</div>
      <div class="pill cheap"><b class="num">${gbp(avg(b.charge.map((r) => r.p)))}</b>charge avg</div><div class="pill dear"><b class="num">${gbp(avg(b.discharge.map((r) => r.p)))}</b>discharge avg</div></div>` +
      barChart(bars, { h: 140, yfmt: (v) => "£" + n0(v), maxLabels: 8, label: "Charge and discharge half-hours" }) +
      legend([{ name: "Charge", color: "var(--good)" }, { name: "Discharge", color: "var(--critical)" }]);
    return card("battery", `Battery planner · ${S.day === 0 ? "Today" : dayName(d.date)}`, "When a battery should charge and discharge, and what that could earn", body,
      "One full cycle a day: the cheapest half-hours before a split point and the dearest after it, choosing the split that earns most. Wholesale arbitrage only: no network charges, ancillary services or degradation.");
  }

  function cardWeekCharge() {
    const rows = days.map((d) => { const r = planCharge(Object.assign({}, P, { ready: "23:30" }), d.series.filter((x) => +new Date(x.t) > nowMs() - 1.8e6)); return { d, r }; });
    const body = `<table class="t"><thead><tr><th>Day</th><th>Cheapest ${n1(P.kwh / (P.kw * P.eff / 100))} h</th><th>£/MWh</th></tr></thead><tbody>` +
      rows.map(({ d, r }) => `<tr><td>${dayName(d.date)}</td><td>${r.pick ? `${T(r.pick[0].t)}…` : "–"}</td><td class="num">${r.avg != null ? n0(r.avg) : "–"}</td></tr>`).join("") + "</tbody></table>";
    const bd = days.map((d) => { const b = planBattery(ahead(d), +P.bmw, +P.bh, P.beff / 100); return `<tr><td>${dayName(d.date)}</td><td class="num">${b && b.val > 0 ? money(b.val) : "–"}</td></tr>`; }).join("");
    return card("weekcharge", "Charging this week", "Your car settings, cheapest window each day", body) +
      card("batterydays", "Battery days", "What one battery cycle could earn on each day", `<table class="t"><tbody>${bd}</tbody></table>`);
  }

  document.addEventListener("change", (e) => { const k = e.target.dataset && e.target.dataset.p; if (!k) return;
    P[k] = e.target.type === "checkbox" ? e.target.checked : (e.target.tagName === "SELECT" && k !== "ready" ? +e.target.value : e.target.type === "number" ? +e.target.value : e.target.value);
    store.set("plan", P); render(); });

  function pagePlan() {
    const d = dayObj(0); const cd = d ? cheapDear(ahead(d)) : {};
    return cardnav([["week", "Days ahead"], ["gridday", "Grid day"], ["weekcharge", "Charging this week"], ["batterydays", "Battery days"], ["battery", "Battery planner"], ["windows", "Best 2 h windows"], ["charge", "Charge planner"]]) +
      (cd.cheap ? `<p><b>Today:</b> Best 2 h ${span(cd.cheap)} · avoid ${span(cd.dear)}</p>` : "") +
      `<div class="grid">${cardDaysAhead()}${cardGridDay()}${cardWindows()}${cardCharge()}${cardBattery()}${cardWeekCharge()}</div>`;
  }

  // ================================================================ GRID
  function level(v, lo, hi) { return v == null ? "" : v < lo ? "low" : v > hi ? "high" : "typical"; }
  function cardUnitPrice() {
    const c = D.costs; if (!c) return "";
    const d = dayObj(S.day);
    const wholesale = S.day === 0 ? c.wholesale : d?.avg;
    const premium = wholesale != null ? wholesale - c.gas_fuel - c.carbon : null;
    const total = wholesale != null ? wholesale + c.schemes + (c.balancing || 0) : null;
    const parts = [["Gas fuel", c.gas_fuel, "var(--s2)"], ["Carbon", c.carbon, "var(--s5)"], ["Market premium", premium, "var(--s1)"], ["Scheme payments", c.schemes, "var(--s3)"], ["Balancing", c.balancing, "var(--s4)"]];
    const pos = parts.filter((p) => p[1] > 0), tot = sum(pos.map((p) => p[1]));
    const stack = `<div style="display:flex;height:18px;border-radius:5px;overflow:hidden;gap:2px;margin:10px 0">${pos.map((p) => `<div title="${p[0]} £${n0(p[1])}/MWh" style="flex:${p[1] / tot};background:${p[2]}"></div>`).join("")}</div>`;
    const rows = `<table class="t"><tbody>
      <tr><td><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:var(--s2)"></i> Gas fuel <span class="tiny">SAP ${n1(c.gas_price_p_kwh)}p/kWh ÷ ${D.config_used.gas_plant_efficiency.value}</span></td><td>${gbp(c.gas_fuel)}/MWh</td></tr>
      <tr><td><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:var(--s5)"></i> Carbon <span class="tiny">UKA £${D.config_used.uka_price_gbp_per_t.value} + CPS £${D.config_used.carbon_price_support_gbp_per_t.value}/t</span></td><td>${gbp(c.carbon)}/MWh</td></tr>
      <tr><td><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:var(--s1)"></i> Market premium <span class="tag">${level(premium, -10, 40)}</span></td><td>${gbp(premium)}/MWh</td></tr>
      <tr><td>= wholesale</td><td><b>${gbp(wholesale)}/MWh</b></td></tr>
      <tr><td><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:var(--s3)"></i> + Scheme payments (CfD, RO, FiT)</td><td>${gbp(c.schemes)}/MWh</td></tr>
      <tr><td><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:var(--s4)"></i> + Balancing <span class="tiny">${c.balancing_date ? dm(c.balancing_date) : ""}</span></td><td>${gbp(c.balancing)}/MWh</td></tr>
      <tr><td><b>Total</b> <span class="tiny">not your bill</span></td><td><b class="mid">${gbp(total)}/MWh</b></td></tr></tbody></table>`;
    return card("unitprice", `Price of a unit · ${S.day === 0 ? "Today" : dayName(d.date)}`, "Today · so far + forecast", stack + rows,
      "Cost of power per MWh used, before network charges, supplier margin and VAT. Gas fuel and carbon are for a typical gas plant at 50% efficiency, the plant that usually sets the price. Market premium = wholesale − gas − carbon. CfD from LCCC (about 2 weeks behind), RO and FiT from Ofgem's annual levels, balancing from NESO's daily costs (about 2 weeks behind) ÷ demand.");
  }

  function cardSchemes() {
    const c = D.costs, cf = (D.cfd || []).slice(-30);
    const bars = cf.map((r) => ({ label: dm(r.date), v: r.gbp / 1e6, color: r.gbp < 0 ? "var(--s3)" : "var(--s2)", tip: `${dayName(r.date)} · ${r.gbp < 0 ? "paid back" : "paid out"} ${money(Math.abs(r.gbp))} · ${n0(r.mwh)} MWh` }));
    const body = `<table class="t"><tbody>
      <tr><td>Renewables Obligation</td><td>${gbp(c.ro)}/MWh on bills</td></tr>
      <tr><td>Feed-in Tariffs <span class="tiny">estimate</span></td><td>${gbp(c.fit)}/MWh on bills</td></tr>
      <tr><td>Contracts for Difference <span class="tiny">${c.cfd_date ? dm(c.cfd_date) : ""}</span></td><td>${c.cfd != null ? (c.cfd < 0 ? `${gbp(-c.cfd)}/MWh paid back` : `${gbp(c.cfd)}/MWh`) : "–"}</td></tr>
      <tr><td>Gas and carbon avoided <span class="tiny">estimate, today so far</span></td><td>${money(c.avoided_gbp)}</td></tr></tbody></table>
      <div class="tiny" style="margin-top:10px">CfD payments per day, £m (negative = generators paid back)</div>` +
      barChart(bars, { h: 140, yfmt: (v) => n1(v), maxLabels: 6, label: "CfD daily payments" }) +
      legend([{ name: "Paid out", color: "var(--s2)" }, { name: "Paid back", color: "var(--s3)" }]);
    return card("schemes", "Scheme payments", "CfD measured, RO and FiT from annual levels", body,
      "CfD: LCCC's 'Actual CfD Generation and avoided GHG emissions', unit rows summed per day. When the market price is above the strike price, generators pay back. Gas and carbon avoided = today's wind and solar MWh × (gas fuel + carbon) at a typical gas plant.");
  }

  function cardGridLimits() {
    const w = D.warnings || [];
    const margin = w.filter((x) => /margin|capacity market|demand control|high risk/i.test(x.type + " " + x.text));
    const con = D.constraints || [];
    const bars = con.map((r) => ({ label: dm(r.date), v: (r.thermal + r.voltage + r.inertia + r.largest_loss) / 1e6, color: "var(--s1)",
      tip: `${dayName(r.date)} · thermal ${money(r.thermal)} · voltage ${money(r.voltage)} · inertia ${money(r.inertia)}` }));
    const body = `<div class="row"><span class="status ${margin.length ? "warning" : "good"}">${margin.length ? "Margin notice in the last 48 h" : "No margin notices in the last 48 h"}</span></div>` +
      margin.slice(0, 3).map((x) => `<div class="warn"><b>${esc(x.type)} · ${dayName(x.t.slice(0, 10))} ${T(x.t)}</b>${esc(x.text.slice(0, 220))}</div>`).join("") +
      `<div class="tiny" style="margin-top:10px">Constraint costs by day, £m (NESO, about 2 weeks behind)</div>` +
      barChart(bars, { h: 140, yfmt: (v) => n1(v), maxLabels: 7, label: "Constraint costs" }) +
      (con.length ? `<p class="tiny">Latest ${dayName(con[con.length - 1].date)}: thermal ${money(con[con.length - 1].thermal)}, ${n0(Math.abs(con[con.length - 1].thermal_mwh))} MWh turned down.</p>` : "") +
      `<details><summary>All system warnings (${w.length})</summary>${w.slice(0, 12).map((x) => `<div class="warn"><b>${esc(x.type)} · ${T(x.t)}</b>${esc(x.text)}</div>`).join("")}</details>`;
    return card("limits", "Grid limits", "Margin and network constraints", body,
      "Warnings from Elexon's SYSWARN feed (NESO notices). Constraint costs from NESO's Constraint Breakdown: what NESO paid to keep flows inside network limits (thermal), hold voltage, add inertia or reduce the largest loss.");
  }

  function cardBalancing() {
    const b = D.balancing_costs || []; if (!b.length) return "";
    const last = b[b.length - 1];
    const keys = ["Constraints", "Energy Imbalance", "Positive Reserve", "Negative Reserve", "Frequency Control", "Other"];
    const body = hbars(keys.map((k) => ({ label: k, v: Math.max(0, last[k]), text: money(last[k]) }))) +
      `<div class="tiny" style="margin-top:10px">Total per day, £m</div>` +
      barChart(b.map((r) => ({ label: dm(r.date), v: r.total / 1e6, color: "var(--s1)", tip: `${dayName(r.date)} · ${money(r.total)}` })), { h: 130, yfmt: (v) => n1(v), maxLabels: 7 });
    return card("balancing", `NESO balancing costs · ${dayName(last.date)}`, `Total ${money(last.total)}`, body,
      "NESO's 'Daily Balancing Costs (BSUoS)', half-hourly costs summed per day. Days that are still part-published are left out.");
  }

  function pageGrid() {
    const view = S.view === "network" ? "network" : "costs";
    const tabs = `<div class="subtabs"><a href="#/grid?view=costs" aria-current="${view === "costs"}">Costs</a><a href="#/grid?view=network" aria-current="${view === "network"}">Network</a></div>`;
    if (view === "costs") return tabs + `<div class="grid">${cardUnitPrice()}${cardSchemes()}${cardBalancing()}</div>`;
    return tabs + `<div class="grid">${cardGridLimits()}${cardBalancing()}</div>`;
  }

  // ================================================================ LIVE
  const MIXCOL = { Wind: "var(--s1)", Gas: "var(--s2)", Imports: "var(--s3)", Solar: "var(--s4)", Nuclear: "var(--s5)", Other: "var(--s6)" };
  function cardGeneration() {
    const g = D.generation; if (!g) return card("mix", "Generation now", "", '<p class="err">FUELINST unavailable this run.</p>');
    const body = `<div class="row"><span class="big num">${D.carbon ? D.carbon.now : g.own_ci} g</span><span class="muted">CO₂ per kWh</span><span class="tiny">(ours from the mix: ${g.own_ci} g)</span></div>
      <table class="t" style="margin:8px 0"><tbody><tr><td>Demand</td><td><b>${gw(g.demand_mw)}</b></td></tr><tr><td class="muted">transmission system</td><td>${gw(g.transmission_mw)}</td></tr>
      <tr><td class="muted">behind local meters</td><td>${gw(g.behind_meter_mw)}</td></tr><tr><td class="muted">net imports</td><td>${gw(g.net_imports_mw)}</td></tr></tbody></table>` +
      hbars(g.mix.map((m) => ({ label: m.fuel, v: m.mw, text: `${m.pct < 1 ? "under 1" : n0(m.pct)}% · ${gw(m.mw)}` }))) +
      (D.units ? `<p class="tiny">Batteries charging ${mwgw(D.units.batteries.charging_mw)}, discharging ${mwgw(D.units.batteries.discharging_mw)}</p>` : "") +
      `<div class="tiny" style="margin-top:10px">Last 24 hours, GW</div>` +
      stackChart(g.history, ["Wind", "Gas", "Imports", "Solar", "Nuclear", "Other"], ["Wind", "Gas", "Imports", "Solar", "Nuclear", "Other"].map((k) => MIXCOL[k]),
        { h: 180, yfmt: (v) => n0(v / 1000), tipfmt: (v) => n1(v / 1000), label: "Generation mix, last 24 hours" }) +
      legend(["Wind", "Gas", "Imports", "Solar", "Nuclear", "Other"].map((k) => ({ name: k, color: MIXCOL[k] }))) +
      `<p class="tiny">as of ${T(g.t)} · metered by Elexon every 5 min · solar from PV_Live · small wind from NESO's forecast</p>`;
    return card("mix", "Generation now", `as of ${T(g.t)}`, body,
      "Demand is built up the way grid.iamkate.com and Electric Insights do it: transmission-metered output (net of pumping and exports) plus the solar and small wind that never reach the transmission meters. Wind in the 24 h chart includes small wind farms.");
  }

  function cardInterconnectors() {
    const g = D.generation; if (!g) return "";
    const max = Math.max(...g.links.map((l) => Math.abs(l.mw)), 1);
    const body = `<div class="tiny">← out of GB · into GB →</div>` + hbars(g.links.map((l) => ({ label: `${l.name} · ${l.country}${l.sem ? " (SEM)" : ""}`, v: l.mw, text: (l.mw > 0 ? "+" : "") + mwgw(l.mw) })), { diverging: true, max }) +
      `<p class="tiny">Net ${g.net_imports_mw >= 0 ? "importing" : "exporting"} ${gw(Math.abs(g.net_imports_mw))}. By country: ${g.interconnectors.map((c) => `${c.country} ${(c.mw > 0 ? "+" : "") + n1(c.mw / 1000)}`).join(", ")} GW.</p>`;
    return card("interconnectors", "Interconnectors", "per link, now", body, "Interconnector flows are FUELINST fuel types INT*: positive is into GB, negative is out. SEM = the all-island Irish market.");
  }

  function cardMarket() {
    const g = D.generation, u = D.units; if (!g || !u) return "";
    const gas = g.mix.find((m) => m.fuel === "Gas");
    const gasUp = (u.turned_up.CCGT?.units || 0) + (u.turned_up.OCGT?.units || 0), gasDown = (u.turned_down.CCGT?.units || 0) + (u.turned_down.OCGT?.units || 0);
    const b = u.batteries;
    const body = `<table class="t"><tbody>
      <tr><td><b>Gas</b></td><td>${gw(gas?.mw)}</td></tr><tr><td class="muted">kept on or up by NESO</td><td>${gasUp} units</td></tr><tr><td class="muted">turned down by NESO</td><td>${gasDown} units</td></tr>
      <tr><td><b>Batteries</b> <span class="tiny">${b.units} BM units, ${gw(b.registered_mw)} registered</span></td><td>${b.net_mw >= 0 ? "▲ discharging" : "▼ charging"} ${mwgw(Math.abs(b.net_mw))}</td></tr>
      <tr><td><b>Interconnectors</b></td><td>${g.net_imports_mw >= 0 ? "importing" : "exporting"} ${gw(Math.abs(g.net_imports_mw))}</td></tr></tbody></table>`;
    return card("market", "Market now", `half-hour from ${T(u.sp_start)}`, body,
      "From each unit's physical notification (its plan) and NESO's bid-offer acceptances for the half-hour. Batteries are recognised by name in Elexon's unit list, so the count is approximate.");
  }

  function cardFrequency() {
    const f = D.frequency; if (!f) return "";
    const body = `<div class="row"><span class="big num">${f.hz.toFixed(3)} Hz</span><span class="status ${f.state === "steady" ? "good" : /little/.test(f.state) ? "warning" : "critical"}">${f.state}</span></div>` +
      lineChart({ series: [{ pts: f.series.map((r) => ({ t: r.t, v: r.hz })), color: "var(--s1)", name: "Hz", width: 1.5 }], h: 140, yfmt: (v) => v.toFixed(2), tipfmt: (v) => v.toFixed(3) + " Hz", label: "Grid frequency, last hour" }) +
      `<p class="tiny">Elexon, every 15 s · last reading ${ago(f.t)} · operational limits 49.8–50.2 Hz, statutory 49.5–50.5 Hz</p>`;
    return card("frequency", "Grid frequency", "", body, "Steady within ±0.05 Hz of 50, a little low/high to ±0.15, low/high beyond. Readings outside 47–52 Hz are dropped as glitches.");
  }

  function cardInertia() {
    const i = D.inertia; if (!i) return "";
    const body = `<div class="row"><span class="big">${i.level}</span><span class="mid num">${i.gva_s} GVA.s</span></div><p class="muted">${i.above_min >= 0 ? i.above_min + " above" : -i.above_min + " below"} the ${i.minimum} GVA.s minimum</p>` +
      hbars(i.parts.map((p) => ({ label: p.name, v: p.gva_s })));
    return card("inertia", "Grid inertia", "Our estimate", body,
      "Σ (MW ÷ 0.85 × H) over spinning plant, with H of 4–6 s by fuel, plus a demand-side term for motors. Wind, solar, batteries and DC links add none. NESO also publishes its own outturn inertia on its data portal.");
  }

  function cardImbalance() {
    const m = D.imbalance; if (!m) return "";
    const today = m.today || [];
    const body = `<div class="row"><span class="big">System ${m.state}</span><span class="mid num">${n0(Math.abs(m.niv))} MW</span></div><div class="mid num">${gbp(m.price)}/MWh</div>
      <p class="tiny">half-hour ${T(m.t)}–${T(new Date(+new Date(m.t) + 1.8e6).toISOString())} · calculated ${ago(m.created)}</p>` +
      lineChart({ series: [{ pts: today.map((r) => ({ t: r.t, v: r.price })), color: "var(--s1)", name: "£" }], h: 130, yfmt: (v) => "£" + n0(v), tipfmt: (v) => "£" + n0(v) + "/MWh", zero: true, label: "Imbalance price today" }) +
      `<div class="tiny">Net imbalance volume, MW (below zero = system long)</div>` +
      barChart(today.map((r) => ({ label: T(r.t), v: r.niv, color: r.niv < 0 ? "var(--s1)" : "var(--s2)", tip: `${T(r.t)} · ${r.niv < 0 ? "long" : "short"} ${n0(Math.abs(r.niv))} MW · £${n0(r.price)}` })), { h: 110, maxLabels: 8 });
    return card("imbalance", "Imbalance", "Elexon system price", body, "Single imbalance price (SBP = SSP since 2015). Long = more power than demand, NESO bought less; short = the reverse.");
  }

  function cardGas() {
    const g = D.gas_burned; if (!g) return "";
    const since = g.co2_since_start_t;
    const body = `<div class="row"><span class="big num">${n1(g.gw)} GW</span><span class="muted">of gas burned now</span></div>
      <div class="pills"><div class="pill"><b class="num">${n1(since / 1000)} kt</b>CO₂ since 05:00${g.co2_since_start_estimated ? " (part estimate)" : ""}</div><div class="pill"><b class="num">${n1(g.co2_t_per_h / 1000)} kt</b>CO₂ an hour now</div></div>` +
      hbars(["Heating", "Power", "Industry"].map((x) => ({ label: x, v: g.by_use[x], text: n1(g.by_use[x]) + " GW" }))) +
      `<div class="tiny" style="margin-top:10px">Gas day so far, GW</div>` +
      stackChart(g.series.filter((_, i) => i % 3 === 0), ["Power", "Heating", "Industry"], ["var(--s2)", "var(--s1)", "var(--s3)"], { h: 140, yfmt: (v) => n0(v), tipfmt: (v) => n1(v) }) +
      legend([{ name: "Power", color: "var(--s2)" }, { name: "Heating", color: "var(--s1)" }, { name: "Industry", color: "var(--s3)" }]) +
      `<p class="tiny">National Gas, measured every 2 minutes, to ${T(g.t)} · ${g.coverage_pct}% of the gas day so far measured by this dashboard's runs</p>`;
    return card("gas", "Gas burned and its CO₂", "", body,
      "National Gas instantaneous flows (mcm/d) × 11 GWh/mcm ÷ 24 = GW. Heating = LDZ offtake (distribution networks), Power = power stations, Industry = NTS-connected industry. Storage injection and exports are not burned and are left out. Points flagged 'E' by National Gas are estimates.");
  }

  function cardWeather() {
    const w = D.weather; if (!w || !w.hourly.length) return "";
    const nowH = w.hourly.reduce((a, b) => (Math.abs(new Date(b.t) - new Date(D.generated)) < Math.abs(new Date(a.t) - new Date(D.generated)) ? b : a));
    const body = `<div class="pills"><div class="pill"><b class="num">${n1(nowH.wind_ms)} m/s</b>wind at wind farms, 100 m</div><div class="pill"><b class="num">${n0(nowH.ghi_max)} W/m²</b>sunniest point</div></div>` +
      hbars(w.site_names.map((n, i) => ({ label: n, v: nowH.sites[i], text: n1(nowH.sites[i]) + " m/s" })), { max: 25 }) +
      `<div class="tiny" style="margin-top:10px">Wind at farms, m/s, past day and 5 days ahead</div>` +
      lineChart({ series: [{ pts: w.hourly.map((h) => ({ t: h.t, v: h.wind_ms })), color: "var(--s1)", name: "m/s", area: true }], h: 130, nowLine: D.generated, tipfmt: (v) => n1(v) + " m/s" }) +
      `<p class="tiny">ECMWF IFS 0.25° forecast. Weather data by <a href="https://open-meteo.com/">Open-Meteo.com</a>, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>; averaged by us.</p>`;
    return card("weather", "Weather", "", body, "Wind is weighted by the installed MW of each cluster; sunshine and temperature by population.");
  }

  function cardBids() {
    const u = D.units; if (!u) return "";
    const fuels = Array.from(new Set(Object.keys(u.turned_up).concat(Object.keys(u.turned_down))));
    const name = (f) => ({ CCGT: "Gas (CCGT)", OCGT: "Gas (OCGT)", WIND: "Wind", NPSHYD: "Hydro", PS: "Pumped storage", BATTERY: "Batteries", NUCLEAR: "Nuclear", BIOMASS: "Biomass", OTHER: "Other", UNKNOWN: "Not classed" }[f] || f);
    const rows = fuels.map((f) => ({ f, up: u.turned_up[f]?.mw || 0, dn: u.turned_down[f]?.mw || 0, uu: u.turned_up[f]?.units || 0, du: u.turned_down[f]?.units || 0 }))
      .sort((a, b) => (b.up + b.dn) - (a.up + a.dn));
    const body = `<table class="t"><thead><tr><th>Technology</th><th>Turned up</th><th>Turned down</th></tr></thead><tbody>` +
      rows.map((r) => `<tr><td>${name(r.f)}</td><td>${r.uu ? `${mwgw(r.up)} · ${r.uu}` : "–"}</td><td>${r.du ? `${mwgw(r.dn)} · ${r.du}` : "–"}</td></tr>`).join("") + `</tbody></table>`;
    return card("bids", "Bids and offers", `NESO's accepted actions, half-hour from ${T(u.sp_start)}`, body,
      "For every unit with an acceptance covering the middle of the half-hour: accepted level minus its physical notification. Above = offer taken (turned up), below = bid taken (turned down). Units shown as MW · count.");
  }

  function cardBatteries() {
    const b = D.units?.batteries; if (!b) return "";
    const body = `<div class="row"><span class="big num">${b.net_mw >= 0 ? "▲" : "▼"} ${mwgw(Math.abs(b.net_mw))}</span><span class="muted">${b.net_mw >= 0 ? "net discharging" : "net charging"}</span></div>
      <table class="t"><tbody><tr><td>Discharging</td><td>${mwgw(b.discharging_mw)}</td></tr><tr><td>Charging</td><td>${mwgw(b.charging_mw)}</td></tr>
      <tr><td>Instructed by NESO this half-hour</td><td>${b.units_by_neso} units</td></tr><tr><td>BM batteries found</td><td>${b.units} · ${gw(b.registered_mw)}</td></tr></tbody></table>`;
    return card("batteries", "Batteries", "Balancing Mechanism units only", body,
      "No free source publishes battery state of charge, so this card shows what BM-registered batteries plan (PN) or were told (BOALF) for the current half-hour. Batteries are picked out by unit name; smaller batteries outside the BM are not seen.");
  }

  function cardCO2Map() {
    const c = D.carbon; if (!c) return "";
    const rows = c.regions.slice().sort((a, b) => b.g - a.g);
    const body = hbars(rows.map((r) => ({ label: r.name, v: r.g, text: `${r.g} g` }))) +
      `<div class="tiny" style="margin-top:10px">National carbon intensity today, g/kWh</div>` +
      lineChart({ series: [{ pts: c.series.filter((r) => r.kind === "actual").map((r) => ({ t: r.t, v: r.g })), color: "var(--measured)", name: "actual" },
        { pts: c.series.filter((r) => r.kind === "forecast").map((r) => ({ t: r.t, v: r.g })), color: "var(--forecast)", dash: true, name: "forecast" }], h: 120, tipfmt: (v) => n0(v) + " g" });
    return card("co2", "CO₂ by region", "NESO Carbon Intensity API, this half-hour", body, "Regional intensity is NESO's forecast for each DNO region; national uses the actual where published, else NESO's forecast.");
  }

  function pageLive() {
    const view = S.view === "balancing" ? "balancing" : "now";
    const tabs = `<div class="subtabs"><a href="#/live?view=now" aria-current="${view === "now"}">Now</a><a href="#/live?view=balancing" aria-current="${view === "balancing"}">Balancing</a></div>`;
    if (view === "balancing") return tabs + `<div class="grid">${cardImbalance()}${cardBids()}${cardBalancing()}${cardGridLimits()}</div>`;
    return tabs + cardnav([["market", "Market now"], ["mix", "Generation"], ["imbalance", "Imbalance"], ["batteries", "Batteries"], ["limits", "Grid limits"], ["gas", "Gas burned"], ["co2", "CO₂ map"], ["frequency", "Frequency"], ["inertia", "Inertia"], ["weather", "Weather"], ["bids", "Bids and offers"]]) +
      `<p class="tiny">${D.liveAt ? `Frequency, generation, inertia, imbalance and national carbon refresh in your browser. The other cards were built ${ago(D.generated)}.` : `updated ${ago(D.generated)}`} · every card uses free public data</p>` +
      `<div class="grid">${cardMarket()}${cardInterconnectors()}${cardFrequency()}${cardInertia()}${cardImbalance()}${cardGeneration()}${cardGas()}${cardCO2Map()}${cardWeather()}${cardBids()}${cardBatteries()}${cardGridLimits()}</div>`;
  }

  // ================================================================ DATA
  const SOURCES = [
    ["Elexon Insights (BMRS)", "FUELINST, FUELHH, FREQ, MID, system prices, INDO, NDF/NDFD, WINDFOR, PN, BOALF, SYSWARN, BM unit list", "5 s to 30 min", "BSC open data licence", "https://developer.data.elexon.co.uk/"],
    ["Sheffield Solar PV_Live", "GB solar outturn estimate (national)", "30 min, revised next day", "free API, attribution", "https://www.solar.sheffield.ac.uk/pvlive/"],
    ["NESO Data Portal", "Embedded wind & solar forecast, daily balancing costs, constraint breakdown", "hourly / daily (2-week lag)", "NESO Open Data Licence", "https://www.neso.energy/data-portal"],
    ["NESO Carbon Intensity API", "National + regional g/kWh", "30 min", "CC BY 4.0", "https://carbonintensity.org.uk/"],
    ["National Gas", "Instantaneous NTS demand flows; System Average Price (PUBOB603)", "2 min / daily", "open, attribution", "https://data.nationalgas.com/"],
    ["LCCC", "Actual CfD generation and payments", "daily (about 12-day lag)", "open, attribution", "https://dp.lowcarboncontracts.uk/"],
    ["Open-Meteo (ECMWF IFS)", "Wind at 100 m, sunshine, temperature", "hourly, 4 runs a day", "CC BY 4.0", "https://open-meteo.com/"],
    ["Octopus Energy API", "Agile unit rates by region", "daily at ~16:00", "public API, no key", "https://developer.octopus.energy/"],
  ];
  function pageData() {
    const st = Object.entries(D.status).filter(([k]) => !k.startsWith("_"));
    const cl = D.cleaning || [];
    const m = D.model;
    return `<div class="grid">` +
      card("sources", "Sources", "All free, none needs a key", `<table class="t"><thead><tr><th>Source</th><th>Used for</th><th>Cadence</th></tr></thead><tbody>${SOURCES.map((s) => `<tr><td><a href="${s[4]}">${s[0]}</a><div class="tiny">${s[3]}</div></td><td style="text-align:left">${s[1]}</td><td>${s[2]}</td></tr>`).join("")}</tbody></table>`) +
      card("run", "This run", `${D.run_id} · built in ${D.build_secs} s`, `<table class="t"><tbody>${st.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.ok ? '<span class="status good">ok</span>' : `<span class="status critical">failed</span><div class="err">${esc(v.error)}</div>`}</td></tr>`).join("")}</tbody></table>`) +
      card("cleaning", "Cleaning applied this run", "Every rule that changed a row, and how many", `<table class="t"><thead><tr><th>Source</th><th>Rule</th><th>Rows</th></tr></thead><tbody>${cl.map((c) => `<tr><td>${esc(c.source)}</td><td style="text-align:left">${esc(c.rule)}</td><td>${n0(c.count)}</td></tr>`).join("")}</tbody></table>`) +
      card("method", "Method", "", `<ul class="tiny" style="padding-left:16px;margin:0">
        <li>All times are stored in UTC and keyed on each period's <i>start</i> time; settlement date + period is a label only, so the 46- and 50-period clock-change days need no special case. Shown in UK time.</li>
        <li>Forecast feeds (NDF, WINDFOR, NESO embedded) publish many versions per period: we keep the latest publish time.</li>
        <li>Interconnector and pumped-storage values keep their sign (export / pumping); generator negatives are station load and become 0.</li>
        <li>Short gaps (≤10 min) are forward-filled; longer gaps stay empty, never invented.</li>
        <li>Demand = transmission output net of exports and pumping + PV_Live solar + NESO embedded wind (as grid.iamkate.com and Electric Insights).</li>
        <li>Carbon: NESO's figure, with our own from the fuel mix and NESO's emission factors as a cross-check.</li>
        <li>Price forecast: OLS of half-hourly MID on residual load (demand − wind) over ${D.config_used ? "28" : ""} days, plus a time-of-day shape and a 3-day bias correction. ${m ? `a = ${m.a}, b = ${m.b} £/MWh per MW, R² = ${m.r2}, σ = £${m.sigma}, ρ = ${m.rho}.` : ""}</li>
        <li>Hand-set constants (carbon price, RO, FiT, plant efficiency, inertia constants) are in <code>pipeline/config.json</code>, each with its source.</li></ul>
        <p class="tiny">Write-ups we followed: Kate Morley's <a href="https://github.com/KateMorley/grid">National Grid: Live</a> source code, <a href="https://reports.electricinsights.co.uk/">Electric Insights</a> methodology, the <a href="https://carbon-intensity.github.io/api-definitions/">Carbon Intensity API</a> docs, the <a href="https://api.solar.sheffield.ac.uk/pvlive/gdocs">PV_Live guide</a> and the <a href="https://developer.data.elexon.co.uk/">Elexon developer portal</a>. Details in DATA_SOURCES.md.</p>`) +
      `</div>`;
  }

  // ================================================================ router
  let pending = null;
  document.addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest('a[href^="#/"]'); if (!a || a.dataset.card || e.defaultPrevented) return;
    e.preventDefault(); pending = a.getAttribute("href").slice(2);
    const [p, q] = pending.split("?"), v = new URLSearchParams(q || "").get("view"), name = "#" + p + (v ? "-" + v : "");
    if (location.hash === name) render(); else location.hash = name;
    if (!/card=/.test(pending || "")) window.scrollTo(0, 0);
  });
  function readHash() {
    const h = pending || location.hash.replace(/^#\/?/, "").replace(/^(grid|live)-(\w+)$/, "$1?view=$2") || "home";
    pending = null;
    const [p, q] = h.split("?");
    const qs = new URLSearchParams(q || "");
    S.page = ["home", "plan", "grid", "live", "data"].includes(p) ? p : "home";
    S.view = qs.get("view");
    return qs.get("card");
  }
  function marketSwitch() {
    const el = document.getElementById("market"); if (!el) return;
    el.innerHTML = [["gb", "GB"], ["sa", "South Africa"]].map(([k, n]) => `<button data-market="${k}" aria-pressed="${S.market === k}">${n}</button>`).join("");
  }
  document.addEventListener("click", (e) => { const b = e.target.closest("[data-market]"); if (!b) return;
    S.market = b.dataset.market; store.set("market", S.market); S.day = 0; render(); });

  function staleNote(built) {   // say plainly when "live" cards are not live any more
    const el = document.getElementById("stale"), h = (Date.now() - new Date(built)) / 3.6e6;
    el.innerHTML = h < 1 ? "" : `<div class="warn"><b>This is a snapshot from ${dayName(built.slice(0, 10))}, ${T(built)}.</b>Live cards show that moment, not now. Planners skip hours that have already passed.</div>`;
  }
  function render() {
    for (const k in charts) delete charts[k];
    const target = readHash();
    marketSwitch();
    document.querySelector(".brand").textContent = S.market === "sa" ? "SA Grid Watch" : "GB Grid Watch";
    document.querySelectorAll("#tabs a").forEach((a) => { if (a.dataset.page === S.page) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    if (S.market === "sa") {
      setTZ("Africa/Johannesburg");
      document.title = "Grid Watch · South Africa";
      if (!window.SA_DATA || !window.renderSA) { main.innerHTML = '<p class="err">No South Africa data yet. Run <code>python pipeline/build_sa.py</code>.</p>'; return; }
      staleNote(window.SA_DATA.generated);
      window.renderSA({ S, store, main, render, lineChart, barChart, stackChart, hbars, legend, card, cardnav, esc, n0, n1, T, dayName, wk, dm, ago, sum, avg, money, target, cardNews });
      return;
    }
    setTZ("Europe/London");
    document.title = "GB Grid Watch";
    header();
    staleNote(D.liveAt || D.generated);
    main.innerHTML = { home: pageHome, plan: pagePlan, grid: pageGrid, live: pageLive, data: pageData }[S.page]();
    document.getElementById("footer").innerHTML = `Built ${T(D.generated)} UK time from free public data · <a href="#/data">About the data</a> · not for trading or financial decisions.`;
    if (target) { const el = document.getElementById(target); if (el) setTimeout(() => el.scrollIntoView({ block: "start" }), 0); }
  }
  window.GridWatch = { D, S, render, header, staleNote };   // live.js updates D in the browser and redraws
  window.addEventListener("hashchange", () => { render(); });
  render();
})();

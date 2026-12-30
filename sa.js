/* Grid Watch - South Africa market. Renders web/data/sa_latest.json (pipeline/build_sa.py).
   Uses the chart and card helpers that app.js passes in, so both markets look and behave alike. */
(function () {
  "use strict";

  window.renderSA = function (H) {
    const A = window.SA_DATA;
    const { S, store, main, lineChart, barChart, stackChart, hbars, legend, card, cardnav, esc, n0, n1, T, dayName, wk, dm, sum, avg } = H;
    const days = A.days || [];
    if (S.day >= days.length) S.day = 0;
    const day = days[S.day];
    const gw = (mw) => mw == null ? "–" : n1(mw / 1000) + " GW";
    const c = (x) => x == null ? "–" : n0(x) + "c";
    const rand = (x) => x == null ? "–" : (x < 0 ? "−R" : "R") + (Math.abs(x) >= 1000 ? n0(Math.abs(x)) : Math.abs(x).toFixed(2));
    const BAND = { peak: "var(--critical)", standard: "var(--s4)", offpeak: "var(--good)" };
    const BANDNAME = { peak: "Peak", standard: "Standard", offpeak: "Off-peak" };
    const dayLabel = (i) => (i === 0 ? "Today" : i === 1 ? "Tomorrow" : dayName(days[i].date));
    const nowIso = A.generated;
    const nowMs = Math.max(+new Date(nowIso), Date.now());
    const lag = A.latest ? Math.round((new Date(nowIso) - new Date(A.latest.t)) / 3.6e6) : null;
    const thr = A.thresholds;
    const brkLast = A.breakdowns.length ? A.breakdowns[A.breakdowns.length - 1] : null;
    const brkState = (mw) => mw == null ? "" : mw < thr.comfortable ? "good" : mw < thr.watch ? "warning" : "critical";

    // ---------------------------------------------------------------- header
    const ls = A.loadshedding;
    document.getElementById("chips").innerHTML = [
      ls ? `<a class="chip" href="#/live?card=status"><span class="dot" style="background:${ls.stage ? "var(--critical)" : "var(--good)"}"></span>${ls.stage ? "Stage " + ls.stage : "No load shedding"}<small>${T(ls.checked)}</small></a>` : "",
      brkLast ? `<a class="chip" href="#/grid?view=network"><span class="num">${gw(brkLast.mw)}</span><small>breakdowns</small></a>` : "",
      A.latest ? `<a class="chip" href="#/live?card=mix"><span class="num">${A.latest.g_per_kwh} g/kWh</span><small>est.</small></a>` : "",
    ].join("");
    document.getElementById("updated").textContent = "Updated " + dayName(nowIso.slice(0, 10)) + " " + T(nowIso) + " SAST" + (A.latest ? ` · Eskom data to ${dayName(A.latest.t.slice(0, 10))} ${T(A.latest.t)}` : "");
    const dd = document.getElementById("days");
    if (["home", "plan", "grid"].includes(S.page) && days.length) {
      dd.style.display = "";
      dd.innerHTML = `<button class="arrow" data-dayshift="-1" aria-label="Previous day">‹</button>` +
        `<div class="now"><b>${dayLabel(S.day)} · ${dayName(day.date)}</b><span>Homeflex ${n0(day.avg_c)}c/kWh avg · ${day.season} season</span></div>` +
        days.map((x, i) => `<button class="daybtn" data-day="${i}" aria-pressed="${i === S.day}"><b>${dayLabel(i)}</b><span class="num">${x.peak_demand_mw ? gw(x.peak_demand_mw) : "–"}</span></button>`).join("") +
        `<button class="arrow" data-dayshift="1" aria-label="Next day">›</button>`;
    } else dd.style.display = "none";

    // ---------------------------------------------------------------- shared
    // planning series: hourly Homeflex rate, with forecast demand as tie-breaker (cheapest and least stressed first)
    const series = (d) => d.hours.map((h) => ({ t: h.t, p: h.c, band: h.band, dem: h.demand_fc }));
    const ahead = (d) => d.date !== A.today ? series(d) : series(d).filter((r) => +new Date(r.t) > nowMs - 3.6e6);
    const key = (r) => r.p * 1e6 + (r.dem || 0);
    function windows(ser, n) {
      const out = [];
      for (let i = 0; i + n <= ser.length; i++) { const s = ser.slice(i, i + n); out.push({ from: s[0].t, to: new Date(+new Date(s[n - 1].t) + 3.6e6).toISOString(), avg: avg(s.map((r) => r.p)), dem: avg(s.map((r) => r.dem || 0)) }); }
      return out;
    }
    function cheapDear(ser, n = 2) {
      const w = windows(ser, n); if (!w.length) return {};
      const k = (x) => x.avg * 1e6 + x.dem;
      return { cheap: w.reduce((a, b) => (k(b) < k(a) ? b : a)), dear: w.reduce((a, b) => (k(b) > k(a) ? b : a)) };
    }
    const span = (w) => `${T(w.from)}–${T(w.to)}`;

    function tariffChart(d, h = 150) {
      const bars = d.hours.map((x) => ({ label: T(x.t), v: x.c, color: BAND[x.band], tip: `${T(x.t)} · ${BANDNAME[x.band]} ${n1(x.c)}c/kWh${x.demand_fc ? ` · demand ${gw(x.demand_fc)}` : ""}` }));
      return barChart(bars, { h, yfmt: (v) => n0(v) + "c", maxLabels: 8, label: "Homeflex energy rate by hour" }) +
        legend([{ name: "Peak", color: BAND.peak }, { name: "Standard", color: BAND.standard }, { name: "Off-peak", color: BAND.offpeak }]);
    }

    // ================================================================ HOME
    function cardStatus() {
      const L = A.latest; if (!L) return card("status", "Live", "", '<p class="err">Eskom station build-up unavailable this run.</p>');
      const pct = (f) => (L.mix.find((m) => m.fuel === f) || {}).pct || 0;
      const re = pct("Wind") + pct("Solar PV") + pct("CSP") + pct("Other RE");
      const body = `<div class="row"><span class="big">${ls ? (ls.stage ? "Stage " + ls.stage : "No load shedding") : "–"}</span><span class="muted">Eskom status, checked ${ls ? T(ls.checked) : "–"}</span></div>
        <div class="mid" style="margin:8px 0 2px">Coal ${n0(pct("Coal"))}% · Renewables ${n0(re)}%</div>
        <div class="tiny">latest Eskom hour ${dayName(L.t.slice(0, 10))} ${T(L.t)} (${lag < 48 ? lag + " h" : Math.round(lag / 24) + " days"} ago: the Eskom portal publishes with a lag of two days or more)</div>
        <div class="pills"><div class="pill"><b class="num">${gw(L.total_mw)}</b>generation</div>
        <div class="pill"><b class="num">${brkLast ? gw(brkLast.mw) : "–"}</b><span class="status ${brkState(brkLast && brkLast.mw)}">breakdowns</span></div>
        <div class="pill"><b class="num">${L.g_per_kwh} g</b>CO₂/kWh, est.</div></div>
        <p class="tiny"><a href="#/live">All live cards ›</a></p>`;
      return card("status", "Live", "", body, "Load-shedding stage from Eskom's public status endpoint (stage + 1; 1 = none). Mix from the Eskom Data Portal station build-up. Breakdowns = unplanned plus other capability loss (UCLF + OCLF).");
    }

    function cardTariff() {
      const s = ahead(day); const cd = cheapDear(s);
      const hf = A.tariff, other = sum(Object.values(hf.other_c_per_kwh));
      const body = `<div class="pills"><div class="pill"><b class="num">${n1(day.avg_c)}c</b>day average</div>
          ${cd.cheap ? `<div class="pill cheap"><b class="num">${span(cd.cheap)}</b>${n0(cd.cheap.avg)}c cheapest 2 h</div>` : ""}
          ${cd.dear ? `<div class="pill dear"><b class="num">${span(cd.dear)}</b>${n0(cd.dear.avg)}c dearest 2 h</div>` : ""}</div>` +
        tariffChart(day) +
        `<p class="tiny">Energy charge only, VAT incl. Add ${n1(other)}c/kWh of legacy, network demand and ancillary charges, plus fixed daily charges. ${day.season === "high" ? "High-demand season (Jun–Aug)" : "Low-demand season (Sep–May)"}.</p>`;
      return card("tariff", `Your tariff in c/kWh · ${dayLabel(S.day)}`, "Eskom Homeflex, published time-of-use rates", body,
        "Homeflex is Eskom's residential time-of-use tariff (mandatory with grid-tied solar). Rates from Eskom's Schedule of Standard Prices from 1 April 2026; hours from its time-of-use figure. Municipal tariffs differ. Ties between equal rates are broken by lower forecast demand.");
    }

    function cardDemand() {
      const pts = day.hours.filter((h) => h.demand_fc != null).map((h) => ({ t: h.t, v: h.demand_fc / 1000 }));
      const body = `<div class="pills"><div class="pill"><b class="num">${gw(day.peak_demand_mw)}</b>forecast peak</div><div class="pill"><b class="num">${gw(day.avg_demand_mw)}</b>average</div></div>` +
        (pts.length ? lineChart({ series: [{ pts, color: "var(--forecast)", dash: true, name: "GW" }], h: 160, yfmt: (v) => n0(v), tipfmt: (v) => n1(v) + " GW", nowLine: S.day === 0 ? nowIso : null, label: "Forecast demand" })
          : '<p class="muted">Eskom has no forecast for this day yet.</p>');
      return card("demand", `Demand · ${dayLabel(S.day)}`, "Eskom forecast, RSA contracted demand", body,
        "RSA contracted demand is what Eskom must supply, including exports and interruptible load. Residual demand (in Live) excludes the renewables Eskom does not dispatch.");
    }

    function cardWindSolar() {
      const a = day.hours[0].t, b = new Date(+new Date(day.hours[23].t) + 3.6e6).toISOString();
      const hrs = (A.weather?.hourly || []).filter((h) => +new Date(h.t) >= +new Date(a) && +new Date(h.t) < +new Date(b));
      const kwh = hrs.length ? sum(hrs.map((h) => h.ghi)) / 1000 * 0.8 : null;
      const body = `<div class="pills"><div class="pill"><b class="num">${n1(avg(hrs.map((h) => h.wind_ms)))} m/s</b>wind at farms, day average</div>
          <div class="pill"><b class="num">${kwh != null ? kwh.toFixed(1) : "–"} kWh/kWp</b>Northern Cape solar</div><div class="pill"><b class="num">${n0(avg(hrs.map((h) => h.temp)))}°C</b>metros</div></div>` +
        lineChart({ series: [{ pts: hrs.map((h) => ({ t: h.t, v: h.wind_ms })), color: "var(--s1)", name: "m/s", area: true }], h: 110, tipfmt: (v) => n1(v) + " m/s", label: "Wind" }) +
        `<div class="tiny">Wind at 100 m, capacity-weighted across the Cape wind clusters</div>` +
        lineChart({ series: [{ pts: hrs.map((h) => ({ t: h.t, v: h.ghi })), color: "var(--s4)", name: "W/m²", area: true }], h: 100, tipfmt: (v) => n0(v) + " W/m²", label: "Sunshine" }) +
        `<div class="tiny">Sunshine at the Northern Cape solar parks · ECMWF via <a href="https://open-meteo.com/">Open-Meteo</a>, CC BY 4.0</div>`;
      return card("windsolar", `Wind and solar · ${dayLabel(S.day)}`, "", body);
    }

    function cardNextDays() {
      const wx = A.weather?.hourly || [];
      const rows = days.map((d, i) => {
        const hrs = wx.filter((h) => h.t.slice(0, 10) === d.date);
        return `<tr><td>${dayLabel(i)}</td><td>${n0(d.avg_c)}</td><td>${gw(d.peak_demand_mw)}</td><td>${n1(avg(hrs.map((h) => h.wind_ms)))}</td><td>${hrs.length ? (sum(hrs.map((h) => h.ghi)) / 1000 * 0.8).toFixed(1) : "–"}</td><td>${n0(avg(hrs.map((h) => h.temp)))}</td></tr>`;
      }).join("");
      return card("nextdays", "Next days", "", `<table class="t"><thead><tr><th></th><th>Homeflex c/kWh</th><th>Peak demand</th><th>Wind m/s</th><th>Sun kWh/kWp</th><th>Temp °C</th></tr></thead><tbody>${rows}</tbody></table>`,
        "Weekends are cheaper on Homeflex because they have no peak hours.");
    }

    function cardRecent() {
      const rows = A.daily.slice().reverse().map((r) => `<tr><td>${dayName(r.date)}</td><td>${n0(r.gwh)}</td><td>${n1(r.re_pct)}%</td><td>${n1(r.coal_pct)}%</td><td>${n1(r.ocgt_gwh)}</td><td>${r.mlr_hours ? `<span class="tag Dear">${r.mlr_hours} h</span>` : "0"}</td><td>${gw(r.breakdowns_avg_mw)}</td></tr>`).join("");
      return card("recent", "Recent days", `Eskom Data Portal, ${A.daily.length} full days`, `<table class="t"><thead><tr><th>Day</th><th>GWh</th><th>RE</th><th>Coal</th><th>Diesel GWh</th><th>Load reduced</th><th>Breakdowns</th></tr></thead><tbody>${rows}</tbody></table>`,
        "Diesel = Eskom and IPP open-cycle gas turbines, the expensive last resort. Load reduced = hours with manual load reduction (MLR), the portal's record of load shedding.");
    }

    function pageHome() {
      return cardnav([["status", "Live"], ["tariff", "Your tariff"], ["demand", "Demand"], ["nextdays", "Next days"], ["windsolar", "Wind and solar"], ["recent", "Recent days"], ["news", "Latest in energy"]]) +
        `<div class="grid">${cardStatus()}${cardTariff()}${cardDemand()}${cardWindSolar()}${cardNextDays()}${cardRecent()}${H.cardNews(card, esc, dm)}</div>`;
    }

    // ================================================================ PLAN
    const P = Object.assign({ kwh: 30, kw: 7.4, eff: 90, ready: "07:00", bkwh: 10, bkw: 5, beff: 90 }, store.get("sa.plan", {}));
    function planCharge(set, ser) {
      const hours = set.kwh / (set.kw * set.eff / 100), slots = Math.ceil(hours);
      let deadline = null;
      for (const r of ser) if (T(r.t) === set.ready && +new Date(r.t) > nowMs) { deadline = r.t; break; }
      const pool = ser.filter((r) => !deadline || r.t < deadline);
      if (pool.length < slots) return { error: "Not enough hours before your ready time." };
      const pick = pool.slice().sort((a, b) => key(a) - key(b)).slice(0, slots).sort((a, b) => (a.t < b.t ? -1 : 1));
      const kwhPer = set.kw;   // kWh drawn per hour at full power
      const cost = sum(pick.map((r, i) => r.p * Math.min(kwhPer, set.kwh / (set.eff / 100) - kwhPer * i))) / 100;
      return { pick, avg: avg(pick.map((r) => r.p)), hours, cost };
    }
    function cardCharge() {
      const ser = days.flatMap((d) => series(d)).filter((r) => +new Date(r.t) > nowMs - 3.6e6);
      const res = planCharge(P, ser);
      const form = `<div class="form">
        <label class="f">Energy (kWh)<input type="number" min="1" max="200" data-sp="kwh" value="${P.kwh}"></label>
        <label class="f">Charger (kW)<select data-sp="kw">${[3.7, 7.4, 11, 22].map((v) => `<option ${v == P.kw ? "selected" : ""}>${v}</option>`).join("")}</select></label>
        <label class="f">Charger efficiency (%)<input type="number" min="50" max="100" data-sp="eff" value="${P.eff}"></label>
        <label class="f">Ready by<select data-sp="ready">${["06:00", "07:00", "08:00", "17:00"].map((v) => `<option ${v === P.ready ? "selected" : ""}>${v}</option>`).join("")}</select></label></div>`;
      let out = "";
      if (res.error) out = `<p class="err">${res.error}</p>`;
      else {
        const groups = []; let g = null;
        for (const r of res.pick) { if (g && +new Date(r.t) - +new Date(g.last) === 3.6e6) { g.last = r.t; g.ps.push(r); } else { g = { first: r.t, last: r.t, ps: [r] }; groups.push(g); } }
        out = `<p>Charge for ${n1(res.hours)} h at ${n0(res.avg)}c/kWh on average, about <b>R${res.cost.toFixed(0)}</b> in energy charges:</p><table class="t"><tbody>` +
          groups.map((g) => `<tr><td>${wk(g.first.slice(0, 10))} ${T(g.first)}–${T(new Date(+new Date(g.last) + 3.6e6).toISOString())}</td><td><span class="tag ${g.ps[0].band === "offpeak" ? "Cheap" : g.ps[0].band === "peak" ? "Dear" : ""}">${BANDNAME[g.ps[0].band]}</span></td></tr>`).join("") + "</tbody></table>";
      }
      return card("charge", "Charge planner · From now", "Cheapest Homeflex hours before your ready time", form + out,
        "Picks the cheapest hours before your ready time. Off-peak hours all cost the same, so it prefers the ones with the lowest forecast national demand: cheaper for you and easier on the grid.");
    }

    function planBattery(ser, kwh, kw, eff) {
      // home battery: charge in the cheapest hours, discharge to cover the house in the dearest, one cycle
      const n = Math.ceil(kwh / kw); let best = null;
      for (let split = n; split <= ser.length - n; split++) {
        const ch = ser.slice(0, split).slice().sort((a, b) => key(a) - key(b)).slice(0, n);
        const dis = ser.slice(split).slice().sort((a, b) => key(b) - key(a)).slice(0, n);
        const val = (kwh * eff * avg(dis.map((r) => r.p)) - kwh * avg(ch.map((r) => r.p))) / 100;
        if (!best || val > best.val) best = { val, ch, dis };
      }
      return best;
    }
    function cardBattery() {
      const b = planBattery(ahead(day), +P.bkwh, +P.bkw, P.beff / 100);
      const form = `<div class="form"><label class="f">Battery (kWh)<input type="number" min="1" data-sp="bkwh" value="${P.bkwh}"></label>
        <label class="f">Inverter (kW)<input type="number" min="1" data-sp="bkw" value="${P.bkw}"></label>
        <label class="f">Round-trip efficiency (%)<input type="number" min="50" max="100" data-sp="beff" value="${P.beff}"></label></div>`;
      if (!b) return card("battery", "Battery planner", "", form + '<p class="muted">Not enough hours left today.</p>');
      if (b.val <= 0) return card("battery", `Battery planner · ${dayLabel(S.day)}`, "Home battery on Homeflex", form + '<p class="muted">No cycle saves money in the hours left. Pick another day.</p>');
      const ch = new Set(b.ch.map((r) => r.t)), dis = new Set(b.dis.map((r) => r.t));
      const bars = series(day).map((r) => ({ label: T(r.t), v: r.p, color: ch.has(r.t) ? "var(--good)" : dis.has(r.t) ? "var(--critical)" : "var(--line)", tip: `${T(r.t)} · ${n1(r.p)}c ${ch.has(r.t) ? "· charge" : dis.has(r.t) ? "· use battery" : ""}` }));
      const body = form + `<div class="pills"><div class="pill"><b class="num">R${b.val.toFixed(2)}</b>saved, one cycle</div><div class="pill cheap"><b class="num">${n0(avg(b.ch.map((r) => r.p)))}c</b>charge</div><div class="pill dear"><b class="num">${n0(avg(b.dis.map((r) => r.p)))}c</b>use battery</div></div>` +
        barChart(bars, { h: 130, yfmt: (v) => n0(v) + "c", maxLabels: 8 }) + legend([{ name: "Charge", color: "var(--good)" }, { name: "Use battery", color: "var(--critical)" }]);
      return card("battery", `Battery planner · ${dayLabel(S.day)}`, "Home battery on Homeflex: charge cheap, use it in the dear hours", body,
        "One full cycle: charge in the cheapest hours before a split point, cover the house from the battery in the dearest hours after it. Saving = energy charge avoided minus energy charge paid, after round-trip losses. On low-season weekends there is no peak, so the saving is small.");
    }

    function cardWindows() {
      const ser = ahead(day), blocks = [];
      for (let i = 0; i + 2 <= ser.length; i++) { const hh = +T(ser[i].t).slice(0, 2); if (hh % 2 === 0) { const s = ser.slice(i, i + 2); blocks.push({ from: s[0].t, to: new Date(+new Date(s[1].t) + 3.6e6).toISOString(), avg: avg(s.map((r) => r.p)), dem: avg(s.map((r) => r.dem || 0)) }); } }
      blocks.sort((a, b) => a.avg * 1e6 + a.dem - (b.avg * 1e6 + b.dem));
      const { dear } = cheapDear(ser);
      const body = `<table class="t"><tbody>${blocks.slice(0, 3).map((b, i) => `<tr><td>${i + 1} · ${span(b)}</td><td>${n0(b.avg)}c/kWh · ${gw(b.dem)}</td></tr>`).join("")}
        ${dear ? `<tr><td><span class="tag Dear">Avoid</span> ${span(dear)}</td><td>${n0(dear.avg)}c/kWh</td></tr>` : ""}</tbody></table>`;
      return card("windows", `Best 2 h windows · ${dayLabel(S.day)}`, "Fixed 2 h guide, cheapest then lowest demand", body);
    }

    function cardWeek() {
      const rows = days.map((d, i) => {
        const r = planCharge(Object.assign({}, P, { ready: "23:00" }), ahead(d));
        const b = planBattery(ahead(d), +P.bkwh, +P.bkw, P.beff / 100);
        return `<tr><td>${dayLabel(i)}</td><td>${r.pick ? T(r.pick[0].t) + "…" : "–"}</td><td>${r.avg != null ? n0(r.avg) + "c" : "–"}</td><td>${b && b.val > 0 ? "R" + b.val.toFixed(2) : "–"}</td></tr>`;
      }).join("");
      return card("week", "Charging and battery this week", "Your settings, each day", `<table class="t"><thead><tr><th>Day</th><th>Charge from</th><th>Avg</th><th>Battery saving</th></tr></thead><tbody>${rows}</tbody></table>`);
    }

    function cardDays() {
      const cheapest = days.reduce((a, b) => (b.avg_c < a.avg_c ? b : a));
      const body = `<div class="pills">${days.map((d, i) => `<button class="daybtn" data-day="${i}" aria-pressed="${i === S.day}"><b>${wk(d.date)} ${dm(d.date).split(" ")[0]}</b><span class="num">${n0(d.avg_c)}c</span>${d.date === cheapest.date ? ' <span class="tag Cheap">cheapest</span>' : ""}</button>`).join("")}</div>
        <p class="tiny">Average Homeflex energy rate for each day. Weekends have no peak hours.</p>`;
      return card("daysahead", "Days ahead", "Tap a day to show it", body);
    }

    if (!window.__saPlanHook) {
      window.__saPlanHook = true;
      document.addEventListener("change", (e) => { const k = e.target.dataset && e.target.dataset.sp; if (!k) return;
        const cur = Object.assign({}, store.get("sa.plan", {}));
        cur[k] = k === "ready" ? e.target.value : +e.target.value; store.set("sa.plan", cur); H.render(); });
    }

    function pagePlan() {
      const cd = cheapDear(ahead(days[0]));
      return cardnav([["daysahead", "Days ahead"], ["week", "This week"], ["battery", "Battery planner"], ["windows", "Best 2 h windows"], ["charge", "Charge planner"]]) +
        (cd.cheap ? `<p><b>Today:</b> Best 2 h ${span(cd.cheap)} · avoid ${span(cd.dear)}</p>` : "") +
        `<div class="grid">${cardDays()}${cardWindows()}${cardCharge()}${cardBattery()}${cardWeek()}</div>`;
    }

    // ================================================================ GRID
    function cardRates() {
      const hf = A.tariff, o = hf.other_c_per_kwh, f = hf.fixed_r_per_day;
      const body = `<table class="t"><thead><tr><th>c/kWh, VAT incl</th><th>Peak</th><th>Standard</th><th>Off-peak</th></tr></thead><tbody>
        <tr><td>High demand (Jun–Aug)</td><td>${n1(hf.high.peak)}</td><td>${n1(hf.high.standard)}</td><td>${n1(hf.high.offpeak)}</td></tr>
        <tr><td>Low demand (Sep–May)</td><td>${n1(hf.low.peak)}</td><td>${n1(hf.low.standard)}</td><td>${n1(hf.low.offpeak)}</td></tr></tbody></table>
        <table class="t" style="margin-top:10px"><tbody>
        <tr><td>+ Legacy charge</td><td>${n1(o.legacy)}c/kWh</td></tr><tr><td>+ Network demand charge</td><td>${n1(o.network_demand)}c/kWh</td></tr><tr><td>+ Ancillary service charge</td><td>${n1(o.ancillary)}c/kWh</td></tr>
        <tr><td>Service and admin</td><td>${rand(f.service_admin)}/day</td></tr><tr><td>Network capacity (Homeflex 1)</td><td>${rand(f.network_capacity_homeflex1)}/day</td></tr><tr><td>Generation capacity (Homeflex 1)</td><td>${rand(f.generation_capacity_homeflex1)}/day</td></tr></tbody></table>
        <p class="tiny">Peak costs ${n1(hf.high.peak / hf.high.offpeak)}× off-peak in winter and ${n1(hf.low.peak / hf.low.offpeak)}× in summer. <a href="${esc(hf.url)}">Eskom schedule of standard prices</a></p>`;
      return card("rates", "Price of a unit", "Eskom Homeflex 2026/27, non-local authority", body,
        "South Africa has no traded wholesale price yet. The regulated tariff is the price signal households and firms actually face; Megaflex (large users) has the same time-of-use shape.");
    }

    function cardCO2() {
      const L = A.latest; if (!L) return "";
      const ef = A.emission_factors;
      const body = `<div class="row"><span class="big num">${L.g_per_kwh} g</span><span class="muted">CO₂ per kWh, ${T(L.t)} ${dayName(L.t.slice(0, 10))}</span></div>
        <table class="t"><tbody><tr><td>Coal</td><td>${ef.coal} t/MWh</td></tr><tr><td>Diesel OCGT</td><td>${ef.ocgt_diesel} t/MWh</td></tr><tr><td>Gas</td><td>${ef.gas} t/MWh</td></tr><tr><td>Nuclear, hydro, wind, solar, imports</td><td>0</td></tr></tbody></table>` +
        lineChart({ series: [{ pts: A.build_up.map((r) => { const tot = ["Coal", "Nuclear", "Wind", "Solar PV", "CSP", "Other RE", "Hydro", "Pumped storage", "Diesel OCGT", "Gas", "Imports"].reduce((s, k) => s + r[k], 0); return { t: r.t, v: tot ? 1000 * (r.Coal * ef.coal + r["Diesel OCGT"] * ef.ocgt_diesel + r.Gas * ef.gas) / tot : 0 }; }), color: "var(--measured)", name: "g/kWh" }], h: 130, tipfmt: (v) => n0(v) + " g", label: "Carbon intensity, last 7 days" });
      return card("co2", "Carbon intensity", "Our estimate from the Eskom mix", body, "No official live carbon feed exists for South Africa. Factors are in config_sa.json with their sources. Midday solar pulls intensity down; nights are almost all coal.");
    }

    function cardBreakdowns() {
      const rows = A.breakdowns.slice(-24 * 14);
      const body = `<div class="row"><span class="big num">${brkLast ? gw(brkLast.mw) : "–"}</span><span class="status ${brkState(brkLast && brkLast.mw)}">${brkLast ? (brkLast.mw < thr.comfortable ? "comfortable" : brkLast.mw < thr.watch ? "watch" : brkLast.mw < thr.high_risk ? "load-shedding risk" : "high risk") : ""}</span></div>` +
        lineChart({ series: [{ pts: rows.map((r) => ({ t: r.t, v: r.mw / 1000 })), color: "var(--s2)", name: "GW" },
          { pts: rows.length ? [{ t: rows[0].t, v: thr.watch / 1000 }, { t: rows[rows.length - 1].t, v: thr.watch / 1000 }] : [], color: "var(--critical)", dash: true, name: "risk line", width: 1 }],
          h: 160, yfmt: (v) => n0(v), tipfmt: (v) => n1(v) + " GW", label: "Breakdowns, last 14 days" }) +
        legend([{ name: "Breakdowns (UCLF + OCLF)", color: "var(--s2)", kind: "line" }, { name: `${thr.watch / 1000} GW risk line`, color: "var(--critical)", kind: "line" }]);
      return card("breakdowns", "Breakdowns", "Eskom plant out of service unplanned, hourly", body,
        `Eskom's outlooks plan around ${thr.comfortable / 1000}, ${thr.watch / 1000} and ${thr.high_risk / 1000} GW of unplanned outages; above ~${thr.watch / 1000} GW the risk of load shedding rises.`);
    }

    function cardEAF() {
      const w = A.weekly_eaf.slice(-26);
      const body = barChart(w.map((r) => ({ label: dm(r.week), v: r.eaf, color: "var(--s1)", tip: `week of ${dayName(r.week)} · EAF ${n1(r.eaf)}% · planned ${n1(r.pclf)}% · unplanned ${n1(r.uclf)}%` })), { h: 150, yfmt: (v) => n0(v) + "%", maxLabels: 6, label: "Weekly energy availability factor" }) +
        (w.length ? `<p class="tiny">Latest week ${dayName(w[w.length - 1].week)}: available ${n1(w[w.length - 1].eaf)}%, planned maintenance ${n1(w[w.length - 1].pclf)}%, unplanned ${n1(w[w.length - 1].uclf)}%.</p>` : "");
      return card("eaf", "Plant availability", "Eskom weekly energy availability factor (EAF)", body, "EAF + planned (PCLF) + unplanned (UCLF) + other (OCLF) losses = 100% of Eskom's installed capacity.");
    }

    function cardLastResort() {
      const d = A.daily;
      const body = barChart(d.map((r) => ({ label: wk(r.date), v: r.ocgt_gwh, color: "var(--s2)", tip: `${dayName(r.date)} · diesel ${n1(r.ocgt_gwh)} GWh · load reduced ${r.mlr_hours} h (${n1(r.mlr_gwh)} GWh)` })), { h: 130, yfmt: (v) => n0(v), label: "Diesel OCGT use per day" }) +
        `<div class="tiny">Diesel turbines, GWh per day (Eskom + IPP). Hover for load reductions.</div>`;
      return card("lastresort", "Last-resort measures", "Diesel and load reduction", body, "Open-cycle gas turbines burn diesel at several rand per kWh; their daily use is a direct read of how tight the system is. Manual load reduction (MLR) and interruptible load (ILS) are what load shedding looks like in the data.");
    }

    function pageGrid() {
      const view = S.view === "network" ? "network" : "costs";
      const tabs = `<div class="subtabs"><a href="#/grid?view=costs" aria-current="${view === "costs"}">Costs</a><a href="#/grid?view=network" aria-current="${view === "network"}">Network</a></div>`;
      if (view === "costs") return tabs + `<div class="grid">${cardRates()}${cardCO2()}</div>`;
      return tabs + `<div class="grid">${cardBreakdowns()}${cardEAF()}${cardLastResort()}</div>`;
    }

    // ================================================================ LIVE
    const MIX = ["Coal", "Nuclear", "Wind", "Solar", "Imports", "Other"];
    const MIXC = { Wind: "var(--s1)", Coal: "var(--s2)", Imports: "var(--s3)", Solar: "var(--s4)", Nuclear: "var(--s5)", Other: "var(--s6)" };
    function cardMix() {
      const L = A.latest; if (!L) return "";
      const hist = A.build_up.map((r) => ({ t: r.t, Coal: r.Coal, Nuclear: r.Nuclear, Wind: r.Wind, Solar: r["Solar PV"] + r.CSP, Imports: r.Imports,
        Other: r.Hydro + r["Pumped storage"] + r["Diesel OCGT"] + r.Gas + r["Other RE"] }));
      const order = ["Wind", "Coal", "Imports", "Solar", "Nuclear", "Other"];
      const body = `<div class="row"><span class="big num">${gw(L.total_mw)}</span><span class="muted">generating, ${dayName(L.t.slice(0, 10))} ${T(L.t)}</span></div>` +
        hbars(L.mix.map((m) => ({ label: m.fuel, v: m.mw, text: `${m.pct < 1 ? "under 1" : n0(m.pct)}% · ${gw(m.mw)}` }))) +
        `<p class="tiny">Pumping ${gw(L.pumping_mw)} · interruptible ${gw(L.ils_mw)} · manual load reduction ${gw(L.mlr_mw)}</p>` +
        `<div class="tiny" style="margin-top:10px">Last 7 days, GW</div>` +
        stackChart(hist, order, order.map((k) => MIXC[k]), { h: 190, yfmt: (v) => n0(v / 1000), tipfmt: (v) => n1(v / 1000), label: "Generation mix, last 7 days" }) +
        legend(order.map((k) => ({ name: k, color: MIXC[k] })));
      return card("mix", "Generation", `latest Eskom hour, ${lag < 48 ? lag + " h" : Math.round(lag / 24) + " days"} ago`, body,
        "Eskom station build-up: hourly output by type, including the renewable IPPs Eskom buys from. Other = hydro, pumped storage, diesel OCGT, gas and other renewables. Rooftop solar is not metered, so it shows up as lower demand.");
    }

    function cardDemandLive() {
      const act = A.demand?.actual || [], fc = A.demand?.forecast || [];
      const body = lineChart({ series: [{ pts: act.map((r) => ({ t: r.t, v: r.contracted / 1000 })), color: "var(--measured)", name: "actual" },
        { pts: fc.map((r) => ({ t: r.t, v: r.contracted / 1000 })), color: "var(--forecast)", dash: true, name: "forecast" },
        { pts: act.map((r) => ({ t: r.t, v: r.residual / 1000 })), color: "var(--s2)", name: "residual", width: 1.5 }], h: 180, yfmt: (v) => n0(v), tipfmt: (v) => n1(v) + " GW", nowLine: nowIso, label: "Demand, actual and forecast" }) +
        legend([{ name: "Contracted demand, actual", color: "var(--measured)", kind: "line" }, { name: "Forecast", color: "var(--forecast)", kind: "dash" }, { name: "Residual (net of IPP renewables)", color: "var(--s2)", kind: "line" }]);
      return card("demandlive", "Demand", "Eskom hourly, actual then forecast", body, "Eskom's demand file mixes actual and forecast columns and runs out of order; the pipeline splits and re-sorts it.");
    }

    function cardStatusLive() {
      return card("status", "Load shedding", "", `<div class="row"><span class="big">${ls ? (ls.stage ? "Stage " + ls.stage : "None") : "–"}</span><span class="muted">checked ${ls ? T(ls.checked) : "–"} SAST</span></div>
        <p class="tiny">From Eskom's public status endpoint. For area schedules use your municipality or the EskomSePush app.</p>`);
    }

    function cardWeather() {
      const w = A.weather; if (!w || !w.hourly.length) return "";
      const now = w.hourly.reduce((a, b) => (Math.abs(new Date(b.t) - new Date(nowIso)) < Math.abs(new Date(a.t) - new Date(nowIso)) ? b : a));
      const body = `<div class="pills"><div class="pill"><b class="num">${n1(now.wind_ms)} m/s</b>wind at farms</div><div class="pill"><b class="num">${n0(now.ghi)} W/m²</b>Northern Cape sun</div><div class="pill"><b class="num">${n0(now.temp)}°C</b>metros</div></div>` +
        hbars(w.site_names.map((n, i) => ({ label: n, v: now.sites[i], text: n1(now.sites[i]) + " m/s" })), { max: 20 }) +
        lineChart({ series: [{ pts: w.hourly.map((h) => ({ t: h.t, v: h.wind_ms })), color: "var(--s1)", name: "m/s", area: true }], h: 120, nowLine: nowIso, tipfmt: (v) => n1(v) + " m/s" }) +
        `<p class="tiny">ECMWF IFS. Weather data by <a href="https://open-meteo.com/">Open-Meteo.com</a>, CC BY 4.0.</p>`;
      return card("weather", "Weather", "", body);
    }

    function pageLive() {
      return cardnav([["status", "Load shedding"], ["mix", "Generation"], ["demandlive", "Demand"], ["breakdowns", "Breakdowns"], ["lastresort", "Diesel and load reduction"], ["co2", "CO₂"], ["weather", "Weather"]]) +
        `<p class="tiny">Eskom publishes hourly data with a lag of two days or more (latest hour here: ${A.latest ? dayName(A.latest.t.slice(0, 10)) + " " + T(A.latest.t) : "–"}); the load-shedding status and weather are current.</p>` +
        `<div class="grid">${cardStatusLive()}${cardMix()}${cardDemandLive()}${cardBreakdowns()}${cardLastResort()}${cardCO2()}${cardWeather()}</div>`;
    }

    // ================================================================ DATA
    function pageData() {
      const src = [
        ["Eskom Data Portal", "Hourly station build-up, demand (actual + forecast), breakdowns, renewables; weekly availability", "daily, ~2 days behind", "https://www.eskom.co.za/dataportal/"],
        ["Eskom load-shedding status", "Current national stage", "on demand", "https://loadshedding.eskom.co.za/"],
        ["Eskom Schedule of Standard Prices 2026/27", "Homeflex rates and time-of-use hours (hand-entered)", "yearly, 1 April", A.tariff.url],
        ["Open-Meteo (ECMWF IFS)", "Wind at 100 m, sunshine, temperature", "hourly", "https://open-meteo.com/"],
      ];
      const st = Object.entries(A.status);
      return `<div class="grid">` +
        card("sources", "Sources", "South Africa · all free, no key", `<table class="t"><thead><tr><th>Source</th><th>Used for</th><th>Cadence</th></tr></thead><tbody>${src.map((s) => `<tr><td><a href="${esc(s[3])}">${s[0]}</a></td><td style="text-align:left">${s[1]}</td><td>${s[2]}</td></tr>`).join("")}</tbody></table>
          <p class="tiny">Not available free: a wholesale price (the market is not trading yet), live carbon intensity, rooftop-solar output, and battery data.</p>`) +
        card("run", "This run", `${A.run_id} · built in ${A.build_secs} s`, `<table class="t"><tbody>${st.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.ok ? '<span class="status good">ok</span>' : `<span class="status critical">failed</span><div class="err">${esc(v.error)}</div>`}</td></tr>`).join("")}</tbody></table>
          <p class="tiny">${Object.entries(A.files).map(([k, u]) => u ? `<a href="${esc(u)}">${k}</a>` : "").join(" · ")}</p>`) +
        card("cleaning", "Cleaning applied this run", "", `<table class="t"><thead><tr><th>Source</th><th>Rule</th><th>Rows</th></tr></thead><tbody>${A.cleaning.map((c) => `<tr><td>${esc(c.source)}</td><td style="text-align:left">${esc(c.rule)}</td><td>${n0(c.count)}</td></tr>`).join("")}</tbody></table>`) +
        card("method", "Method", "", `<ul class="tiny" style="padding-left:16px;margin:0">
          <li>Eskom timestamps are SAST hour-beginning; SAST has no daylight saving, so there are always 24 hours a day.</li>
          <li>The portal re-uploads each CSV into the current month's folder; the pipeline tries this month, then earlier months.</li>
          <li>Future hours appear as blank or zero rows; they are dropped rather than read as zero output.</li>
          <li>The planners use the Homeflex energy rate as the price. Equal rates are ranked by lower forecast demand.</li>
          <li>Carbon intensity is our estimate from the mix and the factors in <code>pipeline/config_sa.json</code>.</li></ul>`) +
        `</div>`;
    }

    // ================================================================ render
    main.innerHTML = ({ home: pageHome, plan: pagePlan, grid: pageGrid, live: pageLive, data: pageData }[S.page] || pageHome)();
    document.getElementById("footer").innerHTML = `Built ${T(nowIso)} SAST from free public data · <a href="#/data">About the data</a> · not for trading or financial decisions.`;
    if (H.target) { const el = document.getElementById(H.target); if (el) setTimeout(() => el.scrollIntoView({ block: "start" }), 0); }
  };
})();

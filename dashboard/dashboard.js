// Pavatee dashboard. Talks only to the `dashboard` edge function; no
// third-party script. Shows counts and times only, never receipt contents.
// All text is set with textContent - nothing from the server becomes HTML.
"use strict";

(function () {
  // On localhost (a developer's own machine) a local mock answers instead.
  var API = location.hostname === "localhost"
    ? "/mock-dashboard"
    : "https://zsrkkgdoyodsmbqywoev.supabase.co/functions/v1/dashboard";
  var TOKEN_KEY = "pavatee-dashboard-pass";
  var ROLE_KEY = "pavatee-dashboard-role";   // only chooses what to show; the server decides what it answers
  var MIN_FOR_RATES = 20;

  var state = { period: "7d", store: "", device: "", includeTest: false, data: null, loading: 0 };

  // ---- tiny DOM helpers ----
  function $(id) { return document.getElementById(id); }
  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === "text") n.textContent = attrs[k];
      else if (k === "class") n.className = attrs[k];
      else if (k === "style") n.style.cssText = attrs[k];   // CSSOM: allowed by the page's CSP
      else n.setAttribute(k, attrs[k]);
    }
    (children || []).forEach(function (c) { if (c != null) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }
  function fmt(n) { return Number(n || 0).toLocaleString("en-CA"); }
  // Percentages are always shown; under MIN_FOR_RATES they are marked as a small sample.
  function pct(part, whole) {
    if (!whole) return null;
    return Math.round((part / whole) * 1000) / 10;
  }
  function pctText(part, whole) {
    var p = pct(part, whole);
    return p == null ? "—" : p + "%";
  }
  function small(whole) { return whole && whole < MIN_FOR_RATES ? " · small sample" : ""; }
  function tz() { return (state.data && state.data.period.time_zone) || "America/Halifax"; }
  function dateTime(iso) {
    if (!iso) return "—";
    return new Date(iso).toLocaleString("en-CA", { timeZone: tz(), dateStyle: "medium", timeStyle: "short" });
  }
  function dayLabel(d) {
    var p = d.split("-");
    return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).toLocaleDateString("en-CA", { timeZone: "UTC", month: "short", day: "numeric" });
  }
  function table(headers, rows, numCols) {
    numCols = numCols || [];
    var thead = el("tr", null, headers.map(function (h, i) { return el("th", { text: h, class: numCols.indexOf(i) >= 0 ? "num" : "" }); }));
    var body = rows.map(function (r) {
      return el("tr", null, r.map(function (c, i) {
        var td = el("td", { class: numCols.indexOf(i) >= 0 ? "num" : "" });
        if (c instanceof Node) td.appendChild(c); else td.textContent = c == null ? "—" : String(c);
        return td;
      }));
    });
    return el("table", { class: "data" }, [el("thead", null, [thead]), el("tbody", null, body)]);
  }

  // ---- talking to the server ----
  function token() { try { return sessionStorage.getItem(TOKEN_KEY); } catch (_) { return null; } }
  function setToken(t) { try { t ? sessionStorage.setItem(TOKEN_KEY, t) : sessionStorage.removeItem(TOKEN_KEY); } catch (_) {} }
  function role() { try { return sessionStorage.getItem(ROLE_KEY) || "admin"; } catch (_) { return "admin"; } }
  function setRole(r) { try { r ? sessionStorage.setItem(ROLE_KEY, r) : sessionStorage.removeItem(ROLE_KEY); } catch (_) {} }
  function isStore() { return role() === "store"; }

  function call(body, withToken) {
    var headers = { "Content-Type": "application/json" };
    if (withToken) headers.Authorization = "Bearer " + token();
    return fetch(API, { method: "POST", headers: headers, body: JSON.stringify(body), cache: "no-store", referrerPolicy: "no-referrer" })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (j) { return { status: res.status, body: j }; });
      });
  }

  function showLogin(message) {
    setToken(null);
    setRole(null);
    document.body.classList.remove("is-store");
    $("app").hidden = true;
    $("signout").hidden = true;
    $("login").hidden = false;
    $("login-error").textContent = message || "";
    $("password").value = "";
    $("password").focus();
  }

  function showApp() {
    document.body.classList.toggle("is-store", isStore());
    $("store-view").hidden = !isStore();
    $("login").hidden = true;
    $("app").hidden = false;
    $("signout").hidden = false;
    load();
  }

  function load() {
    var mine = ++state.loading;
    $("status").textContent = "Loading…";
    if (isStore()) {
      document.querySelectorAll(".periods button").forEach(function (b) {
        b.setAttribute("aria-pressed", String(b.getAttribute("data-period") === state.period));
      });
      loadVisits($("store-visits"), true, mine);
      return;
    }
    loadVisits($("visits"), false, null);
    loadLogins();
    call({
      action: "data", period: state.period,
      store: state.store || null, device: state.device || null, include_test: state.includeTest,
    }, true).then(function (r) {
      if (mine !== state.loading) return;
      if (r.status === 401) return showLogin("Your sign-in has ended. Please sign in again.");
      if (r.status !== 200) { $("status").textContent = "The dashboard is unavailable right now. Try again in a minute."; return; }
      state.data = r.body;
      render();
    }).catch(function () {
      if (mine === state.loading) $("status").textContent = "Couldn't reach the server. Check the internet connection.";
    });
    loadStorage();
  }

  // Storage gauge (receipt-device D49): asked separately, so a failure here
  // never hides the totals. Sizes only.
  function loadStorage() {
    var box = $("storage");
    call({ action: "storage" }, true).then(function (r) {
      if (r.status !== 200) { clear(box).appendChild(el("p", { class: "muted", text: "Storage size unavailable right now." })); return; }
      renderStorage(r.body);
    }).catch(function () {
      clear(box).appendChild(el("p", { class: "muted", text: "Storage size unavailable right now." }));
    });
  }

  function size(bytes) {
    var mb = Number(bytes || 0) / (1024 * 1024);
    return mb >= 1024 ? (mb / 1024).toFixed(2) + " GB" : mb.toFixed(mb < 10 ? 1 : 0) + " MB";
  }

  function gaugeEl(title, g, extra) {
    var shown = Math.min(100, Math.max(0, Number(g.percent) || 0));
    var fill = el("span", { class: "fill" });
    fill.style.width = shown + "%";
    return el("div", { class: "gauge" + (g.warn ? " warn" : "") }, [
      el("div", { class: "label" }, [
        el("span", { text: title }),
        el("strong", { text: size(g.bytes) + " of " + size(g.limit_bytes) + " (" + g.percent + " %)" + (g.warn ? " - nearly full" : "") }),
      ]),
      el("div", { class: "bar", role: "img", "aria-label": title + " " + g.percent + " percent full" }, [fill]),
      extra ? el("div", { class: "muted", text: extra }) : null,
    ]);
  }

  function renderStorage(s) {
    var box = clear($("storage"));
    box.appendChild(el("div", { class: "gauges" }, [
      gaugeEl("Database", s.database),
      gaugeEl("Receipt files (PDFs)", s.files, fmt(s.files.count) + " files"),
    ]));
    box.appendChild(el("p", { class: "muted", text: "Measured " + dateTime(s.measured_at) }));
  }

  // ---- Returning customers (receipt-device D52, D53) ----
  // The server counts "new" and "returning" taps from the claim page; a new
  // phone or cleared cookies count as new, so the share is a minimum.
  function loadVisits(box, forStore, mine) {
    call({
      action: "visits", period: state.period,
      store: state.store || null, device: state.device || null, include_test: state.includeTest,
    }, true).then(function (r) {
      if (mine != null && mine !== state.loading) return;
      if (r.status === 401) return showLogin("Your sign-in has ended. Please sign in again.");
      if (r.status !== 200) { clear(box).appendChild(el("p", { class: "muted", text: "Returning customers unavailable right now." })); return; }
      renderVisits(box, r.body, forStore);
      if (forStore) {
        var own = (r.body.by_store || [])[0];
        if (own && own.store) $("h-store").textContent = "Your customers - " + own.store;
        var p = r.body.period;
        $("status").textContent = "Period: " + dayLabel(p.from) + " – " + dayLabel(p.to) + " (" + p.time_zone + "). Counts refresh every 15 minutes.";
      }
    }).catch(function () {
      clear(box).appendChild(el("p", { class: "muted", text: "Couldn't reach the server." }));
      if (forStore) $("status").textContent = "Couldn't reach the server. Check the internet connection.";
    });
  }

  function sumRows(rows) {
    return rows.reduce(function (a, d) {
      a.receipts += d.receipts || 0; a.tapped += d.tapped || 0;
      a.new_taps += d.new_taps || 0; a.returning_taps += d.returning_taps || 0;
      return a;
    }, { receipts: 0, tapped: 0, new_taps: 0, returning_taps: 0 });
  }

  function shareText(ret, nw) { return pctText(ret, ret + nw); }

  function renderVisits(box, v, forStore) {
    clear(box);
    var t = sumRows(v.by_day || []);
    var counted = t.new_taps + t.returning_taps;
    var kp = el("div", { class: "kpis" });
    if (forStore) {
      kp.appendChild(kpi("Receipts", fmt(t.receipts)));
      kp.appendChild(kpi("Tapped", fmt(t.tapped), pctText(t.tapped, t.receipts) + " of receipts"));
    }
    kp.appendChild(kpi("Returning customers", fmt(t.returning_taps), "taps from a phone that tapped here on an earlier day"));
    var share = kpi("Returning share", shareText(t.returning_taps, t.new_taps),
      "of shoppers who tapped" + small(counted) + " · a minimum");
    share.className += " win";
    kp.appendChild(share);
    box.appendChild(kp);
    box.appendChild(el("p", { class: "muted small", text: "A new phone or cleared cookies count as new, so the real share is at least this. " +
      "Nobody is identified: only \"new\" or \"returning\" is counted for each tap." }));

    var weekRows = (v.by_week || []).map(function (w) {
      return [dayLabel(w.week), fmt(w.receipts), fmt(w.tapped), fmt(w.returning_taps), shareText(w.returning_taps, w.new_taps)];
    });
    box.appendChild(el("h3", { text: "By week" }));
    box.appendChild(el("div", { class: "scroll-x" }, [table(["Week of", "Receipts", "Tapped", "Returning", "Share"], weekRows, [1, 2, 3, 4])]));
    if (forStore) {
      var dayRows = (v.by_day || []).slice().reverse().map(function (d) {
        return [dayLabel(d.day), fmt(d.receipts), fmt(d.tapped), fmt(d.returning_taps), shareText(d.returning_taps, d.new_taps)];
      });
      box.appendChild(el("h3", { text: "By day" }));
      box.appendChild(el("div", { class: "scroll-x" }, [table(["Day", "Receipts", "Tapped", "Returning", "Share"], dayRows, [1, 2, 3, 4])]));
    } else if ((v.by_store || []).length) {
      var storeRows = v.by_store.map(function (s) {
        return [s.store, fmt(s.new_taps + s.returning_taps), fmt(s.returning_taps), shareText(s.returning_taps, s.new_taps)];
      });
      box.appendChild(el("h3", { text: "By store" }));
      box.appendChild(el("div", { class: "scroll-x" }, [table(["Store", "Taps counted", "Returning", "Share"], storeRows, [1, 2, 3])]));
    }
  }

  // ---- Store logins (admin only; receipt-device D53) ----
  function loadLogins() {
    var box = $("logins");
    call({ action: "store_logins" }, true).then(function (r) {
      if (r.status !== 200) { clear(box).appendChild(el("p", { class: "muted", text: "Store logins unavailable right now." })); return; }
      var rows = (r.body.logins || []).map(function (l) {
        var btn = el("button", { class: "btn-small", type: "button", text: l.enabled ? "Switch off" : "Switch on" });
        btn.addEventListener("click", function () {
          btn.disabled = true;
          call({ action: "enable_store_login", username: l.username, enabled: !l.enabled }, true).then(loadLogins, loadLogins);
        });
        return [l.username, l.store || "—", el("span", { class: "pill " + (l.enabled ? "ok" : "bad"), text: l.enabled ? "on" : "off" }), btn];
      });
      clear(box).appendChild(rows.length ? table(["Username", "Store", "Status", ""], rows)
        : el("p", { class: "muted", text: "No store logins yet." }));
    }).catch(function () { clear(box).appendChild(el("p", { class: "muted", text: "Couldn't reach the server." })); });
  }

  function fillLoginStores(d) {
    var s = $("ls-store"), keep = s.value;
    clear(s);
    d.stores.forEach(function (x) { s.appendChild(el("option", { value: x.id, text: x.name + (x.city ? " (" + x.city + ")" : "") })); });
    if (keep) s.value = keep;
  }

  function saveLogin(ev) {
    ev.preventDefault();
    var msg = $("ls-msg");
    msg.textContent = "Saving…";
    call({ action: "set_store_login", username: $("ls-user").value.trim().toLowerCase(), store_id: $("ls-store").value,
      password: $("ls-pw").value }, true).then(function (r) {
      $("ls-pw").value = "";   // never kept in the page
      var e = r.body && r.body.error;
      msg.textContent = r.status === 200 ? "Saved. Give the store its username and password in person."
        : e === "weak_password" ? "The password needs at least 12 characters."
        : e === "bad_username" ? "Username: 3-40 lower-case letters, digits, . _ or - (not admin)."
        : e === "no_store" ? "That store no longer exists." : "Couldn't save right now.";
      loadLogins();
    }).catch(function () { $("ls-pw").value = ""; msg.textContent = "Couldn't reach the server."; });
  }

  // ---- rendering ----
  function render() {
    var d = state.data;
    var p = d.period;
    $("status").textContent = "Period: " + dayLabel(p.from) + " – " + dayLabel(p.to) + " (" + p.time_zone +
      "). Totals refresh every 15 minutes. Updated " + dateTime(p.generated_at);
    fillFilters(d);
    fillLoginStores(d);
    renderOverview(d);
    renderTrend(d);
    renderBusy(d);
    renderTapping(d);
    renderErrors(d);
    renderDevices(d);
  }

  function fillFilters(d) {
    var s = $("f-store"), v = $("f-device");
    clear(s).appendChild(el("option", { value: "", text: "All stores" }));
    d.stores.forEach(function (x) { s.appendChild(el("option", { value: x.id, text: x.name + (x.city ? " (" + x.city + ")" : "") })); });
    s.value = state.store;
    clear(v).appendChild(el("option", { value: "", text: "All devices" }));
    d.all_devices.forEach(function (x) {
      if (state.store && x.store_id !== state.store) return;
      if (!state.includeTest && x.is_test) return;
      v.appendChild(el("option", { value: x.device_id, text: (x.label || x.device_id) + (x.is_test ? " (test)" : "") }));
    });
    v.value = state.device;
    document.querySelectorAll(".periods button").forEach(function (b) {
      b.setAttribute("aria-pressed", String(b.getAttribute("data-period") === state.period));
    });
  }

  function paper(d, receipts, printed) {
    var st = d.settings;
    var notPrinted = Math.max(0, receipts - printed);
    var inches = notPrinted * (st.receipt_length_in || 15);
    var metres = inches * 0.0254;
    var grams = metres * ((st.paper_width_mm || 80) / 1000) * (st.paper_gsm || 55);
    var trees = grams / 1000 / (st.paper_kg_per_tree || 37.5);
    return { metres: metres, grams: grams, trees: trees };
  }

  function kpi(label, value, sub, change) {
    var children = [el("div", { class: "label", text: label }), el("div", { class: "value", text: value })];
    if (sub) children.push(el("div", { class: "sub", text: sub }));
    if (change) children.push(change);
    return el("div", { class: "kpi" }, children);
  }

  // lowerIsBetter: for paper, an increase is shown in red
  function change(cur, prev, label, lowerIsBetter) {
    if (state.period === "pilot") return null;
    if (!prev) return el("div", { class: "sub", text: cur ? "new this period" : "no change" });
    var diff = Math.round(((cur - prev) / prev) * 100);
    var good = lowerIsBetter ? diff <= 0 : diff >= 0;
    return el("div", { class: "sub " + (good ? "up" : "down"), text: (diff >= 0 ? "▲ " : "▼ ") + Math.abs(diff) + "% vs " + label });
  }

  function renderOverview(d) {
    var t = d.totals, pr = d.previous;
    var prevLabel = state.period === "today" ? "yesterday" : "previous period";
    var pp = paper(d, t.receipts, t.printed);
    var box = clear($("kpis"));
    // The win: every receipt that never reached paper (tapped, or not taken at all).
    var noPaper = Math.max(0, t.receipts - t.printed), prevNoPaper = Math.max(0, pr.receipts - pr.printed);
    box.appendChild(kpi("Receipts", fmt(t.receipts), null, change(t.receipts, pr.receipts, prevLabel)));
    var win = kpi("No paper", pctText(noPaper, t.receipts),
      fmt(noPaper) + " of " + fmt(t.receipts) + " receipts never printed (tapped or not taken)" + small(t.receipts),
      change(noPaper, prevNoPaper, prevLabel));
    win.className += " win";
    box.appendChild(win);
    box.appendChild(kpi("Tapped", fmt(t.tapped), "tap rate " + pctText(t.tapped, t.receipts) + small(t.receipts), change(t.tapped, pr.tapped, prevLabel)));
    box.appendChild(kpi("Printed", fmt(t.printed), "print rate " + pctText(t.printed, t.receipts) + small(t.receipts), change(t.printed, pr.printed, prevLabel, true)));
    box.appendChild(kpi("Paper saved (estimate)", pp.metres.toFixed(1) + " m",
      fmt(t.receipts - t.printed) + " receipts never printed · " + (pp.trees < 0.01 ? pp.trees.toFixed(4) : pp.trees.toFixed(2)) + " trees"));
    // Tap success counts real tries: found a receipt, or nothing was waiting. A link
    // already used (the phone reading the tag twice, or an old link reopened) and an
    // invalid link are listed but are not counted as failed tries.
    var tries = (t.tap_ok || 0) + (t.tap_none || 0);
    var tapParts = [fmt(t.tap_ok) + " found a receipt", fmt(t.tap_none) + " no receipt waiting (too late or no sale)"];
    if (t.tap_used) tapParts.push(fmt(t.tap_used) + " link already used (double read)");
    if (t.tap_bad) tapParts.push(fmt(t.tap_bad) + " invalid link");
    box.appendChild(kpi("Tap success", pctText(t.tap_ok, tries), tapParts.join(" · ") + small(tries)));
    box.appendChild(kpi("Uploads", pctText(t.uploaded, t.receipts), fmt(t.receipts - t.uploaded) + " receipts not uploaded"));

    var g = clear($("groups"));
    var parts = [
      ["Tapped only", t.tapped_only, "g-tapped"], ["Tapped and printed", t.tapped_and_printed, "g-both"],
      ["Printed only", t.printed_only, "g-printed"], ["Not taken (no paper)", t.not_taken, "g-none"],
    ];
    var bar = el("div", { class: "bar", role: "img", "aria-label": "How receipts were taken" });
    parts.forEach(function (x) {
      if (t.receipts && x[1]) bar.appendChild(el("span", { class: x[2], style: "width:" + (100 * x[1] / t.receipts) + "%", title: x[0] + ": " + x[1] }));
    });
    g.appendChild(bar);
    g.appendChild(el("div", { class: "legend" }, parts.map(function (x) {
      return el("span", null, [el("i", { class: x[2] }), x[0] + " " + fmt(x[1]) + (t.receipts ? " (" + pct(x[1], t.receipts) + "%)" : "")]);
    })));
  }

  function renderTrend(d) {
    var box = clear($("trend"));
    var days = d.trend;
    var max = Math.max.apply(null, days.map(function (x) { return x.receipts; }).concat([1]));
    var chart = el("div", { class: "trend-chart", role: "img", "aria-label": "Receipts per day" });
    days.forEach(function (x) {
      var col = el("div", { class: "day", title: dayLabel(x.day) + ": " + x.receipts + " receipts, " + x.tapped + " tapped, " + x.printed + " printed" });
      [["g-tapped", x.tapped_only], ["g-both", x.tapped_and_printed], ["g-printed", x.printed_only], ["g-none", x.not_taken]].forEach(function (s) {
        if (s[1]) col.appendChild(el("span", { class: s[0], style: "height:" + (100 * s[1] / max) + "%" }));
      });
      chart.appendChild(col);
    });
    box.appendChild(chart);
    if (days.length) box.appendChild(el("div", { class: "trend-axis" }, [
      el("span", { text: dayLabel(days[0].day) }), el("span", { text: "most in a day: " + fmt(max) }), el("span", { text: dayLabel(days[days.length - 1].day) }),
    ]));

    // weekly tap rate, weeks starting Monday
    var weeks = {};
    days.forEach(function (x) {
      var p = x.day.split("-"), dt = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
      dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 6) % 7));
      var k = dt.toISOString().slice(0, 10);
      weeks[k] = weeks[k] || { receipts: 0, tapped: 0 };
      weeks[k].receipts += x.receipts; weeks[k].tapped += x.tapped;
    });
    var rows = Object.keys(weeks).sort().map(function (k) {
      return ["Week of " + dayLabel(k), fmt(weeks[k].receipts), fmt(weeks[k].tapped), pctText(weeks[k].tapped, weeks[k].receipts)];
    });
    clear($("weekly")).appendChild(table(["Week", "Receipts", "Tapped", "Tap rate"], rows, [1, 2, 3]));
  }

  function renderBusy(d) {
    var box = clear($("busy"));
    if (!d.busy.length) { box.appendChild(el("p", { class: "muted", text: "No sales in this period." })); return; }
    var cells = {}, max = 1;
    d.busy.forEach(function (c) { cells[c.dow + "-" + c.hour] = c; max = Math.max(max, c.receipts); });
    var hours = []; for (var h = 0; h < 24; h++) hours.push(h);
    var names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    var head = el("tr", null, [el("th")].concat(hours.map(function (h) { return el("th", { text: h % 3 === 0 ? String(h) : "" }); })));
    var rows = names.map(function (n, i) {
      return el("tr", null, [el("th", { text: n })].concat(hours.map(function (h) {
        var c = cells[(i + 1) + "-" + h];
        if (!c) return el("td", { style: "background:#f5f5f7" });
        var a = 0.15 + 0.85 * (c.receipts / max);
        return el("td", {
          style: "background:rgba(15,102,86," + a.toFixed(2) + ")",
          title: n + " " + h + ":00 – " + c.receipts + " receipts, tap rate " + pctText(c.tapped, c.receipts),
          text: c.receipts > 99 ? "99+" : String(c.receipts),
        });
      })));
    });
    box.appendChild(el("table", { class: "heat" }, [el("thead", null, [head]), el("tbody", null, rows)]));
    box.appendChild(el("p", { class: "muted small", text: "Busy times use the detailed records, kept for 13 months (since " + dayLabel(d.period.detail_since) + ")." }));
  }

  function renderTapping(d) {
    var t = d.tapping, box = clear($("tapping"));
    var res = t.results || {};
    var total = Object.keys(res).reduce(function (s, k) { return s + res[k]; }, 0);
    var names = { ok: "Found the receipt", none: "No receipt waiting", used: "Old link reused", bad: "Broken link", unknown: "Unknown tag" };
    var left = el("div", null, [
      el("h3", { text: "Tap results" }),
      table(["Result", "Taps", "Share"], ["ok", "none", "used", "bad", "unknown"].filter(function (k) { return res[k]; }).map(function (k) {
        return [names[k], fmt(res[k]), pctText(res[k], total)];
      }).concat(t.unmatched ? [["Not matched to a device", fmt(t.unmatched), "—"]] : []), [1, 2]),
    ]);
    var ok = t.ok_seconds || {};
    var buckets = [["under 10 s", ok.b0_10], ["10–20 s", ok.b10_20], ["20–30 s", ok.b20_30], ["30–45 s", ok.b30_45], ["45–60 s", ok.b45_60]].concat(ok.b60_90 != null ? [["60–90 s", ok.b60_90]] : []);
    var bmax = Math.max.apply(null, buckets.map(function (b) { return b[1] || 0; }).concat([1]));
    var hist = el("div", { class: "hist" });
    buckets.forEach(function (b) {
      hist.appendChild(el("span", { text: b[0] }));
      hist.appendChild(el("div", { class: "track" }, [el("div", { class: "fill", style: "width:" + (100 * (b[1] || 0) / bmax) + "%" })]));
      hist.appendChild(el("span", { class: "num", text: fmt(b[1]) }));
    });
    var right = el("div", null, [
      el("h3", { text: "Time from sale to tap" }),
      el("p", { class: "muted small", text: ok.median != null ? "Half of the customers tapped within " + Number(ok.median).toFixed(1) + " s." : "No successful taps yet." }),
      hist,
    ]);
    var n = t.none_after_sale || {};
    var none = el("div", null, [
      el("h3", { text: "Taps that found nothing" }),
      table(["When", "Taps"], [
        // tap window 90 s (D39); n.within_60 is what the database sent before that change
        ["Within " + (n.within_window != null ? "90" : "60") + " s of a sale (already printed or taken)", fmt(n.within_window != null ? n.within_window : n.within_60)],
        ["Just after the " + (n.within_window != null ? "90 s window (90–180 s)" : "60 s window (60–120 s)"), fmt(n.just_after)],
        ["Long after a sale, or no sale at all", fmt(n.later_or_no_sale)],
      ], [1]),
    ]);
    box.appendChild(el("div", { class: "two" }, [left, right]));
    box.appendChild(none);
  }

  function renderErrors(d) {
    var e = d.errors, t = d.totals, box = clear($("errors"));
    var names = {
      upload_failed: "Upload failed", close_failed: "Couldn't close a ticket", print_failed: "Print failed",
      printer_unreachable: "Printer unreachable", printer_back: "Printer back", service_restart: "Device restarted",
      learning_mode_start: "Learning mode started", learning_mode_done: "Learning mode done",
      network_down: "Internet down", network_back: "Internet back",
    };
    var byType = {};
    e.by_type_day.forEach(function (x) { byType[x.type] = (byType[x.type] || 0) + Number(x.count); });
    var summary = [
      "Upload success: " + pctText(t.uploaded, t.receipts) + " (" + fmt(t.upload_failed) + " failed uploads)",
      e.worst_device ? "Most problems: " + e.worst_device.device_id + " (" + fmt(e.worst_device.count) + ")" : "No problems recorded.",
    ];
    box.appendChild(el("p", null, [summary.join(" · ")]));
    box.appendChild(el("div", { class: "two" }, [
      el("div", null, [el("h3", { text: "By type" }), table(["Event", "Count"], Object.keys(byType).sort().map(function (k) { return [names[k] || k, fmt(byType[k])]; }), [1])]),
      el("div", null, [el("h3", { text: "By day" }), table(["Day", "Event", "Count"], e.by_type_day.slice().reverse().map(function (x) {
        return [dayLabel(x.day), names[x.type] || x.type, fmt(x.count)];
      }), [2])]),
    ]));
    box.appendChild(el("h3", { text: "Latest 50" }));
    box.appendChild(el("div", { class: "scroll-x" }, [table(["When", "Device", "Event", "Count"], e.latest.map(function (x) {
      return [dateTime(x.at), x.device_id, names[x.type] || x.type, fmt(x.count)];
    }), [3])]));
  }

  // The device sends "<commit> <date>" of its deployed code (tools/pi_sync.sh);
  // settings.device_version is the device code each device should run: one
  // version, or several separated by commas while v1 and v2 devices both run
  // (for example "37c6f91 2026-12-21, e0c1cc4 2026-12-21").
  function versionCell(version, expected) {
    if (!version) return "—";
    var current = expected.length > 0 && expected.indexOf(version) >= 0;
    var note = current ? "latest" : !expected.length ? "" : / changed$/.test(version) ? "edited on device" : "not the latest code";
    return el("span", null, [version + " ", note ? el("span", { class: "pill " + (current ? "ok" : "bad"), text: note }) : null]);
  }

  function renderDevices(d) {
    var expected = d.settings && typeof d.settings.device_version === "string"
      ? d.settings.device_version.split(",").map(function (v) { return v.trim(); }).filter(Boolean) : [];
    var rows = d.devices.map(function (x) {
      var status = el("span", { class: "pill " + (x.online ? "ok" : "bad"), text: x.online ? "online" : "offline" });
      var name = el("span", null, [(x.label || x.device_id) + " ", x.is_test ? el("span", { class: "pill test", text: "test" }) : null]);
      return [name, x.store || "—", status, dateTime(x.last_seen_at), dateTime(x.last_sale_at),
        x.printer_reachable == null ? "—" : x.printer_reachable ? "reachable" : "not reachable", versionCell(x.version, expected)];
    });
    clear($("devices")).appendChild(table(["Device", "Store", "Status", "Last seen", "Last sale", "Printer", "Version"], rows));
    $("devices").appendChild(el("p", { class: "muted small", text: "Offline = no heartbeat for 15 minutes." + (expected.length ? " Latest device code: " + expected.join(" or ") + "." : "") }));
  }

  // ---- CSV export of daily totals ----
  function exportCsv() {
    if (!state.data) return;
    var cols = ["day", "store", "device_id", "is_test", "receipts", "tapped", "printed", "tapped_only", "printed_only",
      "tapped_and_printed", "not_taken", "tap_attempts", "tap_ok", "tap_none", "upload_failed", "error_events"];
    var esc = function (v) {
      var s = v == null ? "" : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;            // no formulas when opened in a spreadsheet
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    var lines = [cols.join(",")].concat(state.data.daily.map(function (r) { return cols.map(function (c) { return esc(r[c]); }).join(","); }));
    var blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv" });
    var a = el("a", { href: URL.createObjectURL(blob), download: "pavatee-daily-" + state.data.period.from + "-to-" + state.data.period.to + ".csv" });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  // ---- printable store report ----
  function showReport() {
    var d = state.data;
    if (!d) return;
    var t = d.totals, pp = paper(d, t.receipts, t.printed);
    var store = d.stores.filter(function (s) { return s.id === state.store; })[0];
    var title = store ? store.name : "All stores";
    var r = clear($("store-report"));
    r.appendChild(el("h1", { text: title + " — Pavatee report" }));
    r.appendChild(el("p", { class: "muted", text: dayLabel(d.period.from) + " – " + dayLabel(d.period.to) + ", " + d.period.time_zone }));
    var tapRate = pct(t.tapped, t.receipts);
    r.appendChild(el("p", { text:
      "There were " + fmt(t.receipts) + " receipts. " + fmt(t.tapped) + " customers took their receipt on their phone" +
      (tapRate != null ? " (" + tapRate + "%)" : "") + ", and " + fmt(t.printed) + " receipts were printed on paper. " +
      fmt(t.not_taken) + " receipts were neither tapped nor printed, so they used no paper either." }));
    r.appendChild(el("p", { text:
      "That saved about " + pp.metres.toFixed(1) + " metres of receipt paper (an estimate, " + (d.settings.receipt_length_in || 15) +
      " inches per receipt)." }));
    var busiest = d.busy.slice().sort(function (a, b) { return b.receipts - a.receipts; })[0];
    var names = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    var items = [];
    if (busiest) items.push("Busiest time: " + names[busiest.dow] + " around " + busiest.hour + ":00.");
    if (d.tapping.ok_seconds && d.tapping.ok_seconds.median != null) items.push("Customers who tapped usually did so within " + Math.round(d.tapping.ok_seconds.median) + " seconds of paying.");
    if (t.receipts < MIN_FOR_RATES) items.push("Fewer than " + MIN_FOR_RATES + " receipts so far, so the percentages can still change a lot.");
    if (items.length) r.appendChild(el("ul", null, items.map(function (s) { return el("li", { text: s }); })));
    var actions = el("p", { class: "no-print" }, [
      el("button", { class: "btn-small", type: "button", id: "print-report", text: "Print" }), " ",
      el("button", { class: "btn-small", type: "button", id: "close-report", text: "Back to the dashboard" }),
    ]);
    r.appendChild(actions);
    $("sections").hidden = true;
    r.hidden = false;
    $("print-report").addEventListener("click", function () { window.print(); });
    $("close-report").addEventListener("click", function () { r.hidden = true; $("sections").hidden = false; });
  }

  // ---- wiring ----
  document.addEventListener("DOMContentLoaded", function () {
    $("login-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var btn = ev.target.querySelector("button");
      btn.disabled = true;
      $("login-error").textContent = "";
      call({ action: "login", username: $("username").value, password: $("password").value }, false).then(function (r) {
        btn.disabled = false;
        if (r.status === 200 && r.body.token) {
          setToken(r.body.token);
          setRole(r.body.role === "store" ? "store" : "admin");
          if (r.body.role === "store") $("h-store").textContent = "Your customers" + (r.body.store_name ? " - " + r.body.store_name : "");
          $("password").value = "";
          showApp();
        }
        else if (r.status === 401) showLogin("Wrong username or password.");
        else showLogin("Sign-in is unavailable right now.");
      }).catch(function () { btn.disabled = false; showLogin("Couldn't reach the server."); });
    });
    $("signout").addEventListener("click", function () { state.data = null; showLogin(""); });
    document.querySelectorAll(".periods button").forEach(function (b) {
      b.addEventListener("click", function () { state.period = b.getAttribute("data-period"); load(); });
    });
    $("f-store").addEventListener("change", function (e) { state.store = e.target.value; state.device = ""; load(); });
    $("f-device").addEventListener("change", function (e) { state.device = e.target.value; load(); });
    $("f-test").addEventListener("change", function (e) { state.includeTest = e.target.checked; state.device = ""; load(); });
    $("csv").addEventListener("click", exportCsv);
    $("report").addEventListener("click", showReport);
    $("login-set").addEventListener("submit", saveLogin);

    if (token()) showApp(); else showLogin("");
  });
})();

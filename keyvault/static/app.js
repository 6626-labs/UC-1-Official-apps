// Key Vault page. The server sends item details without secret values; a
// value comes over a POST only when the person reveals or copies it.
(function () {
  "use strict";
  var KV = window.KV;
  var app = document.getElementById("app");
  if (!app || !KV) return;

  var isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || "");
  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var HIDE_AFTER = 30000;
  var ENVS = [["", "None"], ["development", "Development"], ["staging", "Staging"], ["production", "Production"]];
  var ENV_NAME = { "": "No environment", development: "Development", staging: "Staging", production: "Production" };

  // ---- small helpers -----------------------------------------------------

  // keyLabel turns "mod+shift+L" into ⌘⇧L on a Mac and Ctrl+Shift+L elsewhere.
  function keyLabel(spec) {
    var parts = spec.split("+");
    if (isMac) {
      return parts.map(function (p) { return { mod: "⌘", shift: "⇧", alt: "⌥" }[p] || p; }).join("");
    }
    return parts.map(function (p) { return { mod: "Ctrl", shift: "Shift", alt: "Alt" }[p] || p; }).join("+");
  }

  // h builds an element: h("div.a.b", {attrs}, children...). Text is always
  // set as text, never parsed as HTML.
  function h(sel, attrs) {
    var m = sel.split(/(?=[.#])/);
    var el = document.createElement(m[0] || "div");
    for (var i = 1; i < m.length; i++) {
      if (m[i][0] === ".") el.classList.add(m[i].slice(1));
      else el.id = m[i].slice(1);
    }
    if (attrs) {
      for (var k in attrs) {
        var v = attrs[k];
        if (v === undefined || v === null || v === false) continue;
        if (k === "text") el.textContent = v;
        else if (k === "on") { for (var ev in v) el.addEventListener(ev, v[ev]); }
        else if (k === "style") el.setAttribute("style", v);
        else if (k === "value" || k === "checked" || k === "disabled" || k === "hidden" || k === "selected") el[k] = v;
        else el.setAttribute(k, v === true ? "" : v);
      }
    }
    for (var j = 2; j < arguments.length; j++) add(el, arguments[j]);
    return el;
  }
  function add(el, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(el, x); }); return; }
    el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  var SVGNS = "http://www.w3.org/2000/svg";
  function icon(name) {
    var s = document.createElementNS(SVGNS, "svg");
    s.setAttribute("class", "i");
    s.setAttribute("aria-hidden", "true");
    var u = document.createElementNS(SVGNS, "use");
    u.setAttribute("href", "#i-" + name);
    s.appendChild(u);
    return s;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function $(s, r) { return (r || document).querySelector(s); }
  function typing(t) {
    return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  }
  function fmtDate(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return "";
    return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }
  function fmtTime(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return "";
    return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : (many || one + "s")); }
  function slug(s) { return KV.envName(s).toLowerCase(); }
  function keyFile(it) {
    var n = "id_" + it.ssh.type, s = slug(it.name);
    return s && s !== "secret" ? n + "_" + s : n;
  }
  function authLine(it) { return it.ssh.public + (it.ssh.comment ? " " + it.ssh.comment : ""); }

  // ---- server --------------------------------------------------------------

  function api(method, path, body) {
    var opt = { method: method, credentials: "same-origin", cache: "no-store", headers: {} };
    if (body !== undefined) {
      opt.headers["Content-Type"] = "application/json";
      opt.body = JSON.stringify(body);
    }
    return fetch(path, opt).then(function (r) {
      if (r.status === 401) { location.replace("./"); throw new Error("The vault is locked."); }
      if (r.status === 204) return null;
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) {
          var e = new Error(d.error || "The UC-1 did not answer. Check that it is still plugged in.");
          e.data = d;
          throw e;
        }
        return d;
      });
    }, function () {
      throw new Error("The UC-1 did not answer. Check that it is still plugged in.");
    });
  }

  // ---- state ---------------------------------------------------------------

  var S = {
    items: [],
    settings: { autoLockMinutes: 10 },
    view: "all",
    query: "",
    sel: null,
    editing: false,
    revealed: {},
    snippet: {},
    tab: "authorized"
  };
  try { var saved = sessionStorage.getItem("kv-view"); if (saved) S.view = saved; } catch (e) { /* no storage */ }

  function byId(id) {
    for (var i = 0; i < S.items.length; i++) if (S.items[i].id === id) return S.items[i];
    return null;
  }
  function putItem(it) {
    var i = S.items.findIndex(function (x) { return x.id === it.id; });
    if (i >= 0) S.items[i] = it; else S.items.push(it);
    S.items.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0; });
  }
  function expiry(it) {
    var d = KV.daysUntil(it.expires);
    if (d === null) return null;
    return { days: d, state: d < 0 ? "expired" : d <= 30 ? "soon" : "ok" };
  }
  function expiryText(x) {
    if (x.days < 0) return x.days === -1 ? "Expired yesterday" : "Expired " + -x.days + " days ago";
    if (x.days === 0) return "Expires today";
    if (x.days === 1) return "Expires tomorrow";
    return "Expires in " + x.days + " days";
  }
  function providerOf(it) {
    return KV.provider(it.provider);
  }
  function subtitle(it) {
    if (it.kind === "ssh") {
      return (it.ssh.type === "ed25519" ? "Ed25519" : it.ssh.type === "ecdsa" ? "ECDSA P-" + it.ssh.bits : "RSA " + it.ssh.bits) + (it.ssh.comment ? " · " + it.ssh.comment : "");
    }
    var p = providerOf(it), env = it.fields.map(function (f) { return f.envVar; }).filter(Boolean);
    var parts = [];
    if (p && p.name !== it.name) parts.push(p.name);
    if (env.length) parts.push(env[0] + (env.length > 1 ? " +" + (env.length - 1) : ""));
    if (!parts.length) parts.push(plural(it.fields.length, "value"));
    return parts.join(" · ");
  }
  function tile(it, big) {
    var t = h("span.tile" + (big ? ".big" : ""), { "aria-hidden": "true" });
    if (it.kind === "ssh") {
      t.classList.add("ssh");
      t.appendChild(icon("terminal"));
      return t;
    }
    var p = providerOf(it) || KV.provider("generic");
    t.textContent = p.mono;
    t.style.setProperty("--h", p.hue);
    t.style.setProperty("--s", (p.sat === undefined ? 52 : p.sat) + "%");
    return t;
  }
  function providerTile(p) {
    var t = h("span.tile", { "aria-hidden": "true", text: p.mono });
    t.style.setProperty("--h", p.hue);
    t.style.setProperty("--s", (p.sat === undefined ? 52 : p.sat) + "%");
    return t;
  }

  function projects() {
    var m = {};
    S.items.forEach(function (it) { if (it.project) m[it.project] = (m[it.project] || 0) + 1; });
    return Object.keys(m).sort(function (a, b) { return a.localeCompare(b); }).map(function (k) { return [k, m[k]]; });
  }
  function tags() {
    var m = {};
    S.items.forEach(function (it) { it.tags.forEach(function (t) { m[t] = (m[t] || 0) + 1; }); });
    return Object.keys(m).sort().map(function (k) { return [k, m[k]]; });
  }

  function inView(it, view) {
    switch (view) {
      case "all": return true;
      case "ssh": return it.kind === "ssh";
      case "secret": return it.kind === "secret";
      case "favourites": return it.favourite;
      case "expiring": var x = expiry(it); return !!x && x.state !== "ok";
    }
    if (view.indexOf("p:") === 0) return it.project === view.slice(2);
    if (view.indexOf("t:") === 0) return it.tags.indexOf(view.slice(2)) >= 0;
    return false;
  }
  function matches(it, q) {
    if (!q) return true;
    var p = providerOf(it);
    var hay = [it.name, p ? p.name : "", it.project, it.environment, it.notes, it.tags.join(" ")];
    it.fields.forEach(function (f) { hay.push(f.label, f.envVar, f.secret ? "" : f.value); });
    if (it.ssh) hay.push(it.ssh.comment, it.ssh.fingerprint, it.ssh.type);
    hay = hay.join(" ").toLowerCase();
    return q.toLowerCase().split(/\s+/).every(function (w) { return hay.indexOf(w) >= 0; });
  }
  function visible() {
    return S.items.filter(function (it) { return inView(it, S.view) && matches(it, S.query); });
  }
  function viewTitle(v) {
    var t = { all: "All items", ssh: "SSH keys", secret: "API keys", expiring: "Expiring soon", favourites: "Favourites", activity: "Activity", settings: "Settings" }[v];
    if (t) return t;
    if (v.indexOf("p:") === 0) return v.slice(2);
    if (v.indexOf("t:") === 0) return "#" + v.slice(2);
    return "";
  }

  // ---- toast, tooltip, menu -------------------------------------------------

  var toastEl = $("#toast"), toastTimer;
  function toast(msg, bad) {
    toastEl.textContent = msg;
    toastEl.classList.toggle("bad", !!bad);
    toastEl.classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove("on"); }, bad ? 5000 : 2400);
  }

  var tipEl = $("#tip"), tipTimer, tipFor = null;
  function showTip(el) {
    var text = el.getAttribute("data-tip");
    if (!text) return;
    var k = el.getAttribute("data-key");
    clear(tipEl);
    tipEl.appendChild(document.createTextNode(text));
    if (k) tipEl.appendChild(h("kbd", { text: keyLabel(k) }));
    tipEl.hidden = false;
    var r = el.getBoundingClientRect(), tw = tipEl.offsetWidth;
    var x = Math.min(Math.max(8, r.left + r.width / 2 - tw / 2), window.innerWidth - tw - 8);
    var y = r.bottom + 6;
    if (y + 30 > window.innerHeight) y = r.top - 30;
    tipEl.style.left = x + "px";
    tipEl.style.top = y + "px";
  }
  function hideTip() { clearTimeout(tipTimer); tipFor = null; tipEl.hidden = true; }
  document.addEventListener("mouseover", function (e) {
    var el = e.target.closest && e.target.closest("[data-tip]");
    if (el === tipFor) return;
    hideTip();
    if (!el) return;
    tipFor = el;
    tipTimer = setTimeout(function () { showTip(el); }, 550);
  });
  document.addEventListener("focusin", function (e) {
    hideTip();
    var el = e.target.closest && e.target.closest("[data-tip]");
    if (el && el.matches(":focus-visible")) { tipFor = el; tipTimer = setTimeout(function () { showTip(el); }, 400); }
  });
  document.addEventListener("pointerdown", hideTip, true);

  var menuEl = $("#menu"), menuReturn = null;
  // openMenu shows a menu at a point or under an element. Entries are
  // {label, icon, key, run, danger} or "-" for a separator.
  function openMenu(at, entries) {
    hideTip();
    clear(menuEl);
    entries.forEach(function (e) {
      if (e === "-") { menuEl.appendChild(h("div.sep", { role: "separator" })); return; }
      if (!e) return;
      menuEl.appendChild(h("button.mi" + (e.danger ? ".danger" : ""), {
        type: "button", role: "menuitem", tabindex: "-1",
        on: { click: function () { closeMenu(); e.run(); } }
      }, e.icon ? icon(e.icon) : h("span.i"), h("span", { text: e.label }), e.key ? h("kbd", { text: keyLabel(e.key) }) : null));
    });
    menuEl.hidden = false;
    var x, y;
    if (at.nodeType) {
      var r = at.getBoundingClientRect();
      menuReturn = at;
      at.setAttribute("aria-expanded", "true");
      x = r.right - menuEl.offsetWidth; y = r.bottom + 6;
      if (x < 8) x = r.left;
    } else {
      menuReturn = document.activeElement;
      x = at.x; y = at.y;
    }
    x = Math.max(8, Math.min(x, window.innerWidth - menuEl.offsetWidth - 8));
    if (y + menuEl.offsetHeight > window.innerHeight - 8) y = Math.max(8, y - menuEl.offsetHeight - (at.nodeType ? 40 : 0));
    menuEl.style.left = x + "px";
    menuEl.style.top = y + "px";
    var first = menuEl.querySelector(".mi");
    if (first) first.focus();
  }
  function closeMenu() {
    if (menuEl.hidden) return;
    menuEl.hidden = true;
    if (menuReturn) {
      if (menuReturn.getAttribute && menuReturn.hasAttribute("aria-expanded")) menuReturn.setAttribute("aria-expanded", "false");
      if (menuReturn.focus) menuReturn.focus();
    }
    menuReturn = null;
  }
  menuEl.addEventListener("keydown", function (e) {
    var items = Array.prototype.slice.call(menuEl.querySelectorAll(".mi"));
    var i = items.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    else if (e.key === "Home") { e.preventDefault(); items[0].focus(); }
    else if (e.key === "End") { e.preventDefault(); items[items.length - 1].focus(); }
    else if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); closeMenu(); }
  });
  document.addEventListener("pointerdown", function (e) {
    if (!menuEl.hidden && !menuEl.contains(e.target)) {
      menuReturn = null;
      $("#new").setAttribute("aria-expanded", "false");
      menuEl.hidden = true;
    }
  });
  window.addEventListener("resize", function () { closeMenu(); hideTip(); });

  // ---- sheets ----------------------------------------------------------------

  var sheet = $("#sheet"), sheetForm = $("#sheet-form"), sheetState = null;
  // openSheet shows a modal sheet. opts: title, body (nodes), ok (label),
  // danger, onOk (returns a promise; rejecting shows its message), wide.
  function openSheet(opts) {
    hideTip();
    closeMenu();
    clear(sheetForm);
    var err = h("p.sheet-err", { role: "alert", hidden: true });
    var okBtn = h("button" + (opts.danger ? ".danger" : ""), { type: "submit", value: "ok", text: opts.ok || "Done" });
    var cancel = h("button.quiet", { type: "button", text: opts.cancel || "Cancel", on: { click: function () { closeSheet(); } } });
    sheetForm.appendChild(h("h2#sheet-title", { text: opts.title }));
    if (opts.lead) sheetForm.appendChild(h("p.muted.lead", { text: opts.lead }));
    add(sheetForm, h("div.sheet-body", null, opts.body));
    sheetForm.appendChild(err);
    sheetForm.appendChild(h("div.sheet-actions", null, opts.extra || null, h("span.grow"), opts.noCancel ? null : cancel, opts.onOk ? okBtn : null));
    sheet.classList.toggle("wide", !!opts.wide);
    sheetState = { opts: opts, err: err, ok: okBtn, busy: false };
    sheet.returnTo = document.activeElement;
    sheet.showModal();
    var f = sheetForm.querySelector("[autofocus]") || sheetForm.querySelector("input:not([type=hidden]):not([type=radio]), textarea, select") || okBtn;
    if (f) f.focus();
    return sheetState;
  }
  function closeSheet() {
    if (!sheet.open) return;
    sheet.close();
  }
  sheet.addEventListener("close", function () {
    var st = sheetState;
    sheetState = null;
    clear(sheetForm);
    if (st && st.opts.onClose) st.opts.onClose();
    if (sheet.returnTo && document.contains(sheet.returnTo)) sheet.returnTo.focus();
  });
  sheet.addEventListener("cancel", function (e) {
    if (sheetState && sheetState.busy) e.preventDefault();
  });
  sheetForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var st = sheetState;
    if (!st || st.busy || !st.opts.onOk) return;
    sheetError("");
    st.busy = true;
    st.ok.disabled = true;
    st.ok.classList.add("busy");
    Promise.resolve().then(st.opts.onOk).then(function (keep) {
      if (sheetState !== st) return;
      st.busy = false;
      st.ok.disabled = false;
      st.ok.classList.remove("busy");
      if (keep !== true) closeSheet();
    }, function (err) {
      if (sheetState !== st) return;
      st.busy = false;
      st.ok.disabled = false;
      st.ok.classList.remove("busy");
      sheetError(err && err.message ? err.message : String(err));
    });
  });
  function sheetError(msg) {
    if (!sheetState) return;
    sheetState.err.textContent = msg;
    sheetState.err.hidden = !msg;
  }

  // Form parts.
  function field(label, input, hint) {
    var id = input.id || ("f" + Math.random().toString(36).slice(2, 8));
    input.id = id;
    return h("div.field", null, h("label", { for: id, text: label }), input, hint ? h("p.hint", { text: hint }) : null);
  }
  // segmented builds a radio group drawn as a segmented control.
  function segmented(name, options, value, onChange) {
    var g = h("div.seg", { role: "radiogroup" });
    options.forEach(function (o) {
      var id = name + "-" + (o[0] || "none");
      var inp = h("input", { type: "radio", name: name, id: id, value: o[0], checked: o[0] === value });
      if (onChange) inp.addEventListener("change", function () { onChange(o[0]); });
      g.appendChild(inp);
      g.appendChild(h("label", { for: id, text: o[1] }));
    });
    g.value = function () { var c = g.querySelector("input:checked"); return c ? c.value : ""; };
    return g;
  }

  // ---- clipboard and downloads ------------------------------------------------

  function copyText(text) {
    function fallback() {
      var ta = h("textarea.offscreen", { "aria-hidden": "true", readonly: true });
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      ta.value = "";
      ta.remove();
      return ok ? Promise.resolve() : Promise.reject(new Error("The browser did not allow copying. Reveal the value and copy it by hand."));
    }
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).catch(fallback);
    }
    return fallback();
  }
  function download(name, content, type) {
    var url = URL.createObjectURL(new Blob([content], { type: type || "application/octet-stream" }));
    var a = h("a", { href: url, download: name, hidden: true });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  // ---- secret values ------------------------------------------------------------

  function revealKey(id, i) { return id + ":" + i; }
  function reveal(it, i) {
    var k = revealKey(it.id, i);
    if (S.revealed[k]) { hideValue(k); return; }
    api("POST", "api/items/" + encodeURIComponent(it.id) + "/value", { field: i, purpose: "reveal" }).then(function (d) {
      S.revealed[k] = { value: d.value, timer: setTimeout(function () { hideValue(k); }, HIDE_AFTER) };
      renderDetail();
    }, function (e) { toast(e.message, true); });
  }
  function hideValue(k) {
    var r = S.revealed[k];
    if (!r) return;
    clearTimeout(r.timer);
    delete S.revealed[k];
    renderDetail();
  }
  function hideAll() {
    Object.keys(S.revealed).forEach(function (k) { clearTimeout(S.revealed[k].timer); });
    S.revealed = {};
  }
  function copyValue(it, i) {
    var f = it.fields[i];
    var p = f.secret ? api("POST", "api/items/" + encodeURIComponent(it.id) + "/value", { field: i, purpose: "copy" }).then(function (d) { return d.value; }) : Promise.resolve(f.value);
    return p.then(copyText).then(function () {
      toast("Copied " + f.label.toLowerCase() + (f.secret ? ". Paste it, then clear your clipboard." : "."));
    }, function (e) { toast(e.message, true); });
  }
  function copyPrimary(it) {
    if (!it) return;
    if (it.kind === "ssh") {
      copyText(authLine(it)).then(function () { toast("Copied the public key."); }, function (e) { toast(e.message, true); });
      return;
    }
    var i = it.fields.findIndex(function (f) { return f.secret; });
    copyValue(it, i < 0 ? 0 : i);
  }

  // ---- sidebar -------------------------------------------------------------------

  function renderNav() {
    var counts = { all: S.items.length, ssh: 0, secret: 0, expiring: 0, favourites: 0 };
    S.items.forEach(function (it) {
      counts[it.kind]++;
      if (it.favourite) counts.favourites++;
      var x = expiry(it);
      if (x && x.state !== "ok") counts.expiring++;
    });
    document.querySelectorAll("[data-count]").forEach(function (el) {
      var n = counts[el.getAttribute("data-count")];
      el.textContent = n ? String(n) : "";
      el.classList.toggle("alert", el.getAttribute("data-count") === "expiring" && n > 0);
    });
    var pj = clear($("#projects"));
    var list = projects();
    if (!list.length) pj.appendChild(h("p.side-empty", { text: "Give items a project to group them." }));
    list.forEach(function (p) {
      pj.appendChild(h("button.src", { type: "button", "data-view": "p:" + p[0] }, icon("folder"), h("span", { text: p[0] }), h("span.count", { text: String(p[1]) })));
    });
    var tg = clear($("#tags"));
    var tl = tags();
    if (!tl.length) tg.appendChild(h("p.side-empty", { text: "No tags yet." }));
    tl.forEach(function (t) {
      tg.appendChild(h("button.src", { type: "button", "data-view": "t:" + t[0] }, icon("tag"), h("span", { text: t[0] }), h("span.count", { text: String(t[1]) })));
    });
    document.querySelectorAll(".src[data-view]").forEach(function (b) {
      var on = b.getAttribute("data-view") === S.view;
      b.classList.toggle("on", on);
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
  }

  $("#sidebar").addEventListener("click", function (e) {
    var b = e.target.closest(".src[data-view]");
    if (!b) return;
    setView(b.getAttribute("data-view"));
    app.classList.remove("show-side");
  });

  function setView(v) {
    if (S.editing && !confirmLeave()) return;
    S.editing = false;
    S.view = v;
    try { sessionStorage.setItem("kv-view", v); } catch (e) { /* no storage */ }
    if (v === "activity" || v === "settings") {
      app.classList.add("wide");
      app.classList.remove("show-detail");
      renderNav();
      if (v === "activity") renderActivity(); else renderSettings();
      return;
    }
    app.classList.remove("wide");
    var vis = visible();
    if (!S.sel || !vis.some(function (it) { return it.id === S.sel; })) S.sel = vis.length ? vis[0].id : null;
    if (window.innerWidth < 800) app.classList.remove("show-detail");
    renderAll();
  }

  // ---- list ------------------------------------------------------------------------

  function renderAll() {
    renderNav();
    if (S.view === "activity" || S.view === "settings") { setView(S.view); return; }
    renderList();
    renderDetail();
  }

  function renderSummary() {
    var box = clear($("#summary"));
    var expired = 0, soon = 0;
    S.items.forEach(function (it) {
      var x = expiry(it);
      if (!x) return;
      if (x.state === "expired") expired++;
      else if (x.state === "soon") soon++;
    });
    if (!expired && !soon) return;
    var parts = [];
    if (expired) parts.push(plural(expired, "item has expired", "items have expired"));
    if (soon) parts.push(plural(soon, "item expires", "items expire") + " within 30 days");
    var b = h("button.summary" + (expired ? ".bad" : ""), { type: "button", on: { click: function () { setView("expiring"); } } },
      icon("warn"), h("span", { text: parts.join(" · ") + "." }), S.view !== "expiring" ? h("span.link", { text: "Review" }) : null);
    box.appendChild(b);
  }

  function row(it) {
    var x = expiry(it);
    var badges = h("span.badges");
    if (it.mode === "live") badges.appendChild(h("span.badge.live", { text: "Live" }));
    if (it.mode === "test") badges.appendChild(h("span.badge.test", { text: "Test" }));
    if (x && x.state !== "ok") badges.appendChild(h("span.badge." + x.state, { text: x.state === "expired" ? "Expired" : x.days + " d", title: expiryText(x) }));
    if (it.favourite) badges.appendChild(h("span.fav", { title: "Favourite" }, icon("star")));
    return h("div.row", {
      role: "option", id: "row-" + it.id, "data-id": it.id, "aria-selected": it.id === S.sel ? "true" : "false"
    }, tile(it), h("span.row-main", null, h("span.row-name", { text: it.name }), h("span.row-sub", { text: subtitle(it) })), badges);
  }

  function renderList() {
    var list = clear($("#list"));
    $("#view-title").textContent = viewTitle(S.view);
    var sub = clear($("#view-sub"));
    renderSummary();
    var vis = visible();
    var isProject = S.view.indexOf("p:") === 0;
    if (isProject) {
      var pname = S.view.slice(2);
      sub.appendChild(h("button.chip", { type: "button", on: { click: function () { importEnvSheet(pname); } } }, icon("upload"), "Import .env"));
      sub.appendChild(h("button.chip", { type: "button", on: { click: function () { exportSheet(pname, "*"); } } }, icon("download"), "Export"));
    } else {
      sub.textContent = vis.length === S.items.length || !S.items.length ? "" : plural(vis.length, "item");
    }
    if (!vis.length) {
      list.appendChild(emptyList());
      return;
    }
    if (isProject) {
      ["production", "staging", "development", ""].forEach(function (env) {
        var group = vis.filter(function (it) { return it.environment === env; });
        if (!group.length) return;
        var hasSecrets = group.some(function (it) { return it.kind === "secret"; });
        list.appendChild(h("div.group", { role: "presentation" },
          h("span.env-dot." + (env || "none")), h("span", { text: ENV_NAME[env] }), h("span.count", { text: String(group.length) }),
          hasSecrets ? h("button.icon-btn.sm", { type: "button", "aria-label": "Export " + ENV_NAME[env], "data-tip": "Export " + ENV_NAME[env].toLowerCase(), on: { click: function () { exportSheet(S.view.slice(2), env); } } }, icon("download")) : null));
        group.forEach(function (it) { list.appendChild(row(it)); });
      });
    } else {
      var frag = document.createDocumentFragment();
      vis.forEach(function (it) { frag.appendChild(row(it)); });
      list.appendChild(frag);
    }
    list.setAttribute("aria-activedescendant", S.sel ? "row-" + S.sel : "");
  }

  function emptyList() {
    if (S.query) return h("div.empty", null, h("p", { text: "No items match “" + S.query + "”." }), h("p.muted.small", { text: "Search looks at names, providers, projects, tags, variable names and notes." }));
    if (!S.items.length) {
      return h("div.empty", null, icon("shield"), h("p.strong", { text: "Your keys, in your pocket" }),
        h("p.muted.small", { text: "Add API keys and SSH keys. They are encrypted on this UC-1 and only reach this computer when you copy or export them." }),
        h("div.empty-actions", null,
          h("button", { type: "button", on: { click: function () { newSecretSheet(); } } }, "New secret"),
          h("button.quiet", { type: "button", on: { click: function () { newKeySheet(); } } }, "New SSH key")));
    }
    var msg = { ssh: "No SSH keys yet.", secret: "No API keys yet.", favourites: "No favourites. Star an item to keep it here.", expiring: "Nothing expires in the next 30 days." }[S.view] || "Nothing here.";
    return h("div.empty", null, h("p.muted", { text: msg }));
  }

  var listEl = $("#list");
  listEl.addEventListener("click", function (e) {
    var r = e.target.closest(".row");
    if (!r) return;
    select(r.getAttribute("data-id"), true);
  });
  listEl.addEventListener("contextmenu", function (e) {
    var r = e.target.closest(".row");
    if (!r) return;
    e.preventDefault();
    select(r.getAttribute("data-id"), false);
    itemMenu(byId(r.getAttribute("data-id")), { x: e.clientX, y: e.clientY });
  });
  listEl.addEventListener("keydown", function (e) {
    var vis = visible();
    if (!vis.length) return;
    var i = vis.findIndex(function (it) { return it.id === S.sel; });
    var it = byId(S.sel);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      // In a project the rows are grouped by environment: follow the
      // order on screen.
      var order = Array.prototype.map.call(listEl.querySelectorAll(".row"), function (r) { return r.getAttribute("data-id"); });
      var j = order.indexOf(S.sel) + (e.key === "ArrowDown" ? 1 : -1);
      if (j < 0) j = 0;
      if (j >= order.length) j = order.length - 1;
      select(order[j], false);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      var rows = listEl.querySelectorAll(".row");
      select(rows[e.key === "Home" ? 0 : rows.length - 1].getAttribute("data-id"), false);
    } else if (e.key === "Enter" && it) {
      e.preventDefault();
      app.classList.add("show-detail");
      var f = $("#detail button, #detail [tabindex]");
      if (f) f.focus();
    } else if ((e.key === "Delete" || e.key === "Backspace") && it) {
      e.preventDefault();
      deleteSheet(it);
    } else if (e.key === "e" && it && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      edit(it);
    } else if (e.key === "c" && it && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      copyPrimary(it);
    } else if ((e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) && it) {
      e.preventDefault();
      var r = $("#row-" + CSS.escape(it.id)).getBoundingClientRect();
      itemMenu(it, { x: r.left + 40, y: r.bottom });
    }
    if (i < 0 && vis.length && !S.sel) select(vis[0].id, false);
  });

  function select(id, show) {
    if (id === S.sel && !S.editing) {
      if (show) app.classList.add("show-detail");
      return;
    }
    if (S.editing && !confirmLeave()) return;
    S.editing = false;
    hideAll();
    S.sel = id;
    listEl.querySelectorAll(".row").forEach(function (r) {
      r.setAttribute("aria-selected", r.getAttribute("data-id") === id ? "true" : "false");
    });
    listEl.setAttribute("aria-activedescendant", id ? "row-" + id : "");
    var el = id && $("#row-" + CSS.escape(id));
    if (el) el.scrollIntoView({ block: "nearest" });
    if (show) app.classList.add("show-detail");
    renderDetail();
  }

  function itemMenu(it, at) {
    if (!it) return;
    var entries = [];
    if (it.kind === "ssh") {
      entries.push({ label: "Copy public key", icon: "copy", key: "C", run: function () { copyPrimary(it); } });
      entries.push({ label: "Download public key", icon: "download", run: function () { download(keyFile(it) + ".pub", authLine(it) + "\n", "text/plain"); } });
      entries.push({ label: "Export private key…", icon: "key", run: function () { privateSheet(it); } });
    } else {
      it.fields.forEach(function (f, i) {
        if (f.secret) entries.push({ label: "Copy " + f.label.toLowerCase(), icon: "copy", key: i === it.fields.findIndex(function (x) { return x.secret; }) ? "C" : "", run: function () { copyValue(it, i); } });
      });
      entries.push({ label: "Export as .env…", icon: "download", run: function () { exportItemsSheet([it]); } });
    }
    entries.push("-");
    entries.push({ label: it.favourite ? "Remove from favourites" : "Add to favourites", icon: "star", run: function () { toggleFav(it); } });
    entries.push({ label: "Edit", icon: "edit", key: "E", run: function () { edit(it); } });
    entries.push("-");
    entries.push({ label: "Delete…", icon: "trash", danger: true, key: "Delete", run: function () { deleteSheet(it); } });
    openMenu(at, entries);
  }

  // ---- detail ------------------------------------------------------------------------

  var detailEl = $("#detail");

  function renderDetail() {
    if (S.view === "activity" || S.view === "settings") return;
    if (S.editing) return;
    clear(detailEl);
    var it = byId(S.sel);
    if (!it) {
      detailEl.appendChild(h("div.detail-empty", null, icon("key"), h("p", { text: S.items.length ? "Select an item to see it." : "Nothing selected." })));
      return;
    }
    var x = expiry(it);
    var p = providerOf(it);
    var head = h("div.d-head", null,
      h("button.icon-btn.only-narrow.back", { type: "button", "aria-label": "Back to the list", on: { click: function () { app.classList.remove("show-detail"); listEl.focus(); } } }, icon("back")),
      tile(it, true),
      h("div.d-title", null, h("h2", { text: it.name }), h("p.muted.small", { text: it.kind === "ssh" ? "SSH key" : (p ? p.name : "Secret") })),
      h("div.d-tools", null,
        h("button.icon-btn" + (it.favourite ? ".on" : ""), { type: "button", "aria-pressed": it.favourite ? "true" : "false", "aria-label": "Favourite", "data-tip": it.favourite ? "Remove from favourites" : "Add to favourites", on: { click: function () { toggleFav(it); } } }, icon("star")),
        h("button.quiet.pill", { type: "button", "data-tip": "Edit", "data-key": "E", on: { click: function () { edit(it); } } }, "Edit"),
        h("button.icon-btn", { type: "button", "aria-label": "More", "aria-haspopup": "menu", "data-tip": "More", on: { click: function (e) { itemMenu(it, e.currentTarget); } } }, icon("more"))));
    detailEl.appendChild(head);

    var badges = h("div.d-badges");
    if (it.mode === "live") badges.appendChild(h("span.badge.live", { text: "Live key" }));
    if (it.mode === "test") badges.appendChild(h("span.badge.test", { text: "Test key" }));
    if (it.environment) badges.appendChild(h("span.badge.env." + it.environment, { text: ENV_NAME[it.environment] }));
    if (x && x.state !== "ok") badges.appendChild(h("span.badge." + x.state, { text: expiryText(x) }));
    if (badges.firstChild) detailEl.appendChild(badges);

    if (it.kind === "ssh") renderKey(it); else renderSecret(it);

    var info = h("dl.info");
    function pair(k, v) { if (v) { info.appendChild(h("dt", { text: k })); info.appendChild(h("dd", null, v)); } }
    pair("Project", it.project ? h("button.linkish", { type: "button", text: it.project, on: { click: function () { setView("p:" + it.project); } } }) : null);
    pair("Environment", it.environment ? ENV_NAME[it.environment] : "");
    pair("Expires", it.expires ? fmtDate(it.expires + "T12:00:00") + (x ? " · " + expiryText(x).replace(/^Expires /, "").replace(/^Expired /, "expired ") : "") : "");
    if (it.tags.length) pair("Tags", h("span.tags", null, it.tags.map(function (t) { return h("button.tag", { type: "button", text: t, on: { click: function () { setView("t:" + t); } } }); })));
    pair("Created", fmtTime(it.created));
    pair("Changed", fmtTime(it.updated));
    detailEl.appendChild(h("section.card.d-card", null, h("h3", { text: "Details" }), info));
    if (it.notes) detailEl.appendChild(h("section.card.d-card", null, h("h3", { text: "Notes" }), h("p.notes", { text: it.notes })));
  }

  function renderSecret(it) {
    var box = h("section.card.d-card.values");
    it.fields.forEach(function (f, i) {
      var k = revealKey(it.id, i), shown = S.revealed[k];
      var val;
      if (!f.secret) val = h("span.val.plain", { text: f.value || "—" });
      else if (shown) val = h("span.val.shown", { text: shown.value, "aria-live": "polite" });
      else val = h("span.val.masked", { "aria-label": "Hidden value, " + f.length + " characters", text: "•".repeat(Math.min(Math.max(f.length, 8), 24)) });
      box.appendChild(h("div.vrow", null,
        h("div.vlabel", null, h("span", { text: f.label }), f.envVar ? h("code.env", { text: f.envVar }) : null),
        h("div.vline", null, val,
          h("span.vbtns", null,
            f.secret ? h("button.icon-btn.sm", { type: "button", "aria-label": (shown ? "Hide " : "Reveal ") + f.label, "data-tip": shown ? "Hide" : "Reveal for 30 seconds", "aria-pressed": shown ? "true" : "false", on: { click: function () { reveal(it, i); } } }, icon(shown ? "eyeoff" : "eye")) : null,
            f.value || f.secret ? h("button.icon-btn.sm", { type: "button", "aria-label": "Copy " + f.label, "data-tip": "Copy", "data-key": i === it.fields.findIndex(function (x) { return x.secret; }) ? "C" : null, on: { click: function () { copyValue(it, i); } } }, icon("copy")) : null))));
    });
    detailEl.appendChild(box);
  }

  function renderKey(it) {
    var k = it.ssh;
    var pub = h("section.card.d-card", null,
      h("div.card-head", null, h("h3", { text: "Public key" }),
        h("span.grow"),
        h("button.quiet.pill.sm", { type: "button", on: { click: function () { download(keyFile(it) + ".pub", authLine(it) + "\n", "text/plain"); } } }, icon("download"), ".pub file"),
        h("button.pill.sm", { type: "button", "data-tip": "Copy public key", "data-key": "C", on: { click: function () { copyPrimary(it); } } }, icon("copy"), "Copy")),
      h("pre.pubkey", { tabindex: "0", text: authLine(it) }),
      h("dl.info", null,
        h("dt", { text: "Fingerprint" }), h("dd", null, h("code.fp", { text: k.fingerprint })),
        h("dt", { text: "Type" }), h("dd", { text: k.type === "ed25519" ? "Ed25519 (256 bits)" : k.type === "ecdsa" ? "ECDSA P-" + k.bits : "RSA, " + k.bits + " bits" }),
        h("dt", { text: "Comment" }), h("dd", { text: k.comment || "None" })));
    detailEl.appendChild(pub);
    detailEl.appendChild(snippets(it));
    detailEl.appendChild(h("section.card.d-card", null,
      h("div.card-head", null, h("h3", { text: "Private key" })),
      h("p.muted.small", { text: "The private key stays on this UC-1. Export it only for a computer you trust: you type the vault passphrase again, and the file is encrypted with a passphrase you choose unless you turn that off." }),
      h("div.actions", null, h("button.quiet", { type: "button", on: { click: function () { privateSheet(it); } } }, icon("key"), "Export private key…"))));
  }

  function snippets(it) {
    var st = S.snippet[it.id] || (S.snippet[it.id] = { alias: slug(it.name).replace(/_/g, "-") || "server", host: "", user: "", port: "22", file: "~/.ssh/" + keyFile(it), email: "" });
    var out = h("pre.snippet", { tabindex: "0" });
    var inputs = h("div.snip-inputs");
    var tab = S.tab;
    function text() {
      var line = authLine(it);
      if (tab === "authorized") return line;
      if (tab === "config") {
        return "Host " + (st.alias || "server") + "\n" +
          "  HostName " + (st.host || "example.com") + "\n" +
          (st.user ? "  User " + st.user + "\n" : "") +
          (st.port && st.port !== "22" ? "  Port " + st.port + "\n" : "") +
          "  IdentityFile " + (st.file || "~/.ssh/" + keyFile(it)) + "\n" +
          "  IdentitiesOnly yes";
      }
      if (tab === "signers") return (st.email || "you@example.com") + ' namespaces="git" ' + line;
      var pubPath = (st.file || "~/.ssh/" + keyFile(it)) + ".pub";
      return "git config --global gpg.format ssh\n" +
        "git config --global user.signingkey " + pubPath + "\n" +
        "git config --global commit.gpgsign true\n" +
        "git config --global gpg.ssh.allowedSignersFile ~/.ssh/allowed_signers";
    }
    function input(label, key, ph, type) {
      var inp = h("input", { type: type || "text", value: st[key], placeholder: ph, spellcheck: "false", autocomplete: "off", on: { input: function () { st[key] = inp.value.trim(); out.textContent = text(); } } });
      return field(label, inp);
    }
    function paint() {
      clear(inputs);
      if (tab === "config") {
        inputs.appendChild(input("Host alias", "alias", "server"));
        inputs.appendChild(input("Host name", "host", "example.com"));
        inputs.appendChild(input("User", "user", "git"));
        inputs.appendChild(input("Port", "port", "22", "number"));
        inputs.appendChild(input("Key file on this computer", "file", "~/.ssh/" + keyFile(it)));
      } else if (tab === "git") {
        inputs.appendChild(input("Key file on this computer", "file", "~/.ssh/" + keyFile(it)));
      } else if (tab === "signers") {
        inputs.appendChild(input("Your Git email", "email", "you@example.com", "email"));
      }
      out.textContent = text();
      hint.textContent = {
        authorized: "Add this line to ~/.ssh/authorized_keys on a server to let this key in.",
        config: "Add this block to ~/.ssh/config, then connect with: ssh " + (st.alias || "server"),
        git: "Signs commits with this key. Export the private key to the file named here first.",
        signers: "Add this line to ~/.ssh/allowed_signers so git log --show-signature can verify your commits."
      }[tab];
    }
    var hint = h("p.hint");
    var seg = segmented("snip-" + it.id, [["authorized", "authorized_keys"], ["config", "SSH config"], ["git", "Git signing"], ["signers", "Signers file"]], tab, function (v) { tab = S.tab = v; paint(); });
    paint();
    return h("section.card.d-card", null,
      h("div.card-head", null, h("h3", { text: "Use it" }), h("span.grow"),
        h("button.quiet.pill.sm", { type: "button", on: { click: function () { copyText(out.textContent).then(function () { toast("Copied."); }, function (e) { toast(e.message, true); }); } } }, icon("copy"), "Copy")),
      seg, inputs, out, hint);
  }

  function toggleFav(it) {
    api("POST", "api/items/" + encodeURIComponent(it.id) + "/favourite", { favourite: !it.favourite }).then(function (d) {
      putItem(d.item);
      renderNav();
      renderList();
      renderDetail();
    }, function (e) { toast(e.message, true); });
  }

  // ---- editor --------------------------------------------------------------------------

  function confirmLeave() {
    var form = $(".editor", detailEl);
    if (!form || !form.dirty) return true;
    return window.confirm("Discard your changes to this item?");
  }

  // editorForm builds the fields of an item. It returns {node, read(), ...}.
  // For a stored item, secret values are not in the page: an empty value
  // keeps the stored one.
  function editorForm(it, opts) {
    opts = opts || {};
    var isKey = it.kind === "ssh";
    var node = h("div.edit-grid");
    var name = h("input", { value: it.name || "", maxlength: "200", required: true, autocomplete: "off", placeholder: isKey ? "Work laptop" : "Production OpenAI key" });
    node.appendChild(field("Name", name));
    var provSel = null, rows = null, comment = null;
    if (isKey) {
      comment = h("input", { value: it.ssh ? it.ssh.comment : "", maxlength: "200", autocomplete: "off", spellcheck: "false", placeholder: "you@laptop" });
      node.appendChild(field("Comment", comment, "Shown at the end of the public key."));
    } else {
      provSel = h("select");
      KV.providers.forEach(function (p) { provSel.appendChild(h("option", { value: p.id, text: p.name, selected: p.id === (it.provider || "generic") })); });
      node.appendChild(field("Provider", provSel));
      rows = h("div.vedit");
      var vals = h("fieldset.values-edit", null, h("legend", { text: "Values" }), rows,
        h("button.quiet.pill.sm.addval", { type: "button", on: { click: function () { addRow({ label: "", envVar: "", secret: true }, -1); dirty(); } } }, icon("plus"), "Add value"));
      node.appendChild(vals);
      (it.fields || []).forEach(function (f, i) { addRow(f, it.id ? i : -1, f.initial); });
      provSel.addEventListener("change", function () {
        var p = KV.provider(provSel.value);
        // Swap in the preset's fields while nothing has been typed yet.
        var typed = Array.prototype.some.call(rows.querySelectorAll(".v-value"), function (v) { return v.value.trim() !== ""; });
        if (p && !it.id && !typed) {
          clear(rows);
          p.fields.forEach(function (f) { addRow({ label: f.label, envVar: f.env, secret: f.secret, multiline: f.multiline, placeholder: f.placeholder, optional: f.optional }, -1); });
        }
        if (!name.value.trim() || name.dataset.auto === "1") { name.value = p ? p.name : ""; name.dataset.auto = "1"; }
      });
    }
    function addRow(f, keep, initial) {
      var multiline = f.multiline || (initial && initial.indexOf("\n") >= 0);
      var label = h("input.v-label", { value: f.label || "", placeholder: "Label", "aria-label": "Label", maxlength: "60", autocomplete: "off" });
      var value;
      if (multiline) value = h("textarea.v-value.mono", { rows: "4", spellcheck: "false", "aria-label": "Value", placeholder: keep >= 0 && f.secret ? "Unchanged. Paste a new value to replace it." : (f.placeholder || "Paste the value") });
      else value = h("input.v-value.mono", { type: f.secret ? "password" : "text", spellcheck: "false", autocomplete: "off", "aria-label": "Value", placeholder: keep >= 0 && f.secret ? "Unchanged. Type to replace." : (f.placeholder || (f.optional ? "Optional" : "Paste the value")) });
      if (keep >= 0 && !f.secret) value.value = f.value || "";
      if (initial !== undefined) value.value = initial;
      var env = h("input.v-env.mono", { value: f.envVar || "", placeholder: "ENV_VAR", "aria-label": "Environment variable", maxlength: "128", spellcheck: "false", autocomplete: "off" });
      var sec = h("input", { type: "checkbox", checked: f.secret !== false, "aria-label": "Hide this value" });
      var secLabel = h("label.v-secret", { "data-tip": "Hidden until you reveal it" }, sec, h("span", { text: "Secret" }));
      var peek = value.tagName === "INPUT" ? h("button.icon-btn.sm", { type: "button", "aria-label": "Show what you typed", "data-tip": "Show what you typed", hidden: !sec.checked, on: { click: function () { value.type = value.type === "password" ? "text" : "password"; } } }, icon("eye")) : null;
      sec.addEventListener("change", function () {
        if (value.tagName === "INPUT") value.type = sec.checked ? "password" : "text";
        if (peek) peek.hidden = !sec.checked;
      });
      var r = h("div.vedit-row", null, label, h("div.v-valwrap", null, value, peek), env, secLabel,
        h("button.icon-btn.sm", { type: "button", "aria-label": "Remove this value", "data-tip": "Remove", on: { click: function () { r.remove(); dirty(); } } }, icon("close")));
      r.keep = keep;
      r.read = function () {
        var v = value.value;
        var out = { label: label.value, envVar: env.value.trim(), secret: sec.checked, keep: r.keep };
        if (r.keep < 0 || v !== "" || !sec.checked) out.value = v;
        return out;
      };
      value.addEventListener("paste", function () {
        setTimeout(function () {
          var d = KV.detect(value.value);
          if (!d || !d.provider || !provSel) return;
          if (!env.value) env.value = d.env;
          if (d.mode) toast(d.mode === "live" ? "This is a live key." : "This is a test key.");
        }, 0);
      });
      rows.appendChild(r);
      return r;
    }
    var project = h("input", { value: it.project || "", list: "dl-projects", maxlength: "100", autocomplete: "off", placeholder: "None" });
    var dlp = h("datalist#dl-projects", null, projects().map(function (p) { return h("option", { value: p[0] }); }));
    var envSeg = segmented("env-" + (opts.prefix || "e"), ENVS, it.environment || "");
    var tagsIn = h("input", { value: (it.tags || []).join(", "), autocomplete: "off", placeholder: "work, ci", spellcheck: "false" });
    var expires = h("input", { type: "date", value: it.expires || "" });
    var notes = h("textarea", { rows: "3", maxlength: "16000", text: it.notes || "" });
    node.appendChild(h("div.two", null, field("Project", project), field("Expires", expires)));
    node.appendChild(dlp);
    node.appendChild(h("div.field", null, h("span.label", { text: "Environment" }), envSeg));
    node.appendChild(field("Tags", tagsIn, "Separate tags with commas."));
    node.appendChild(field("Notes", notes));
    function dirty() { if (opts.onDirty) opts.onDirty(); }
    node.addEventListener("input", dirty);
    node.addEventListener("change", dirty);
    name.addEventListener("input", function () { name.dataset.auto = ""; });
    return {
      node: node, name: name, provSel: provSel, rows: rows, addRow: addRow,
      read: function () {
        var out = {
          name: name.value, project: project.value.trim(), environment: envSeg.value(),
          tags: tagsIn.value.split(",").map(function (t) { return t.trim(); }).filter(Boolean),
          expires: expires.value, notes: notes.value, favourite: !!it.favourite
        };
        if (isKey) out.comment = comment.value;
        else {
          out.provider = provSel.value;
          out.fields = Array.prototype.map.call(rows.querySelectorAll(".vedit-row"), function (r) { return r.read(); });
        }
        return out;
      }
    };
  }

  function edit(it) {
    if (!it) return;
    if (S.editing && S.sel === it.id) return;
    if (S.sel !== it.id) select(it.id, true);
    hideAll();
    S.editing = true;
    app.classList.add("show-detail");
    clear(detailEl);
    var form = h("form.editor", { novalidate: true });
    var err = h("p.sheet-err", { role: "alert", hidden: true });
    var ed = editorForm(it, { prefix: "edit", onDirty: function () { form.dirty = true; } });
    var save = h("button", { type: "submit", text: "Save", "data-tip": "Save", "data-key": "mod+S" });
    form.appendChild(h("div.d-head", null, tile(it, true), h("div.d-title", null, h("h2", { text: "Edit " + it.name }), h("p.muted.small", { text: "Saved on this UC-1, encrypted." }))));
    form.appendChild(ed.node);
    form.appendChild(err);
    form.appendChild(h("div.actions.sticky", null, save, h("button.quiet", { type: "button", text: "Cancel", on: { click: function () { cancelEdit(); } } })));
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      save.disabled = true;
      api("PUT", "api/items/" + encodeURIComponent(it.id), ed.read()).then(function (d) {
        S.editing = false;
        putItem(d.item);
        renderAll();
        toast("Saved.");
        listEl.focus();
      }, function (e2) {
        save.disabled = false;
        err.textContent = e2.message;
        err.hidden = false;
      });
    });
    form.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { e.preventDefault(); cancelEdit(); }
    });
    detailEl.appendChild(form);
    ed.name.focus();
  }
  function cancelEdit() {
    if (!confirmLeave()) return;
    S.editing = false;
    renderDetail();
    listEl.focus();
  }

  // ---- new items -------------------------------------------------------------------------

  function newMenu() {
    var b = $("#new");
    openMenu(b, [
      { label: "New secret", icon: "key", key: "N", run: function () { newSecretSheet(); } },
      { label: "New SSH key", icon: "terminal", key: "K", run: function () { newKeySheet(); } },
      "-",
      { label: "Import SSH key…", icon: "upload", run: function () { importKeySheet(); } },
      { label: "Import .env file…", icon: "upload", run: function () { importEnvSheet(S.view.indexOf("p:") === 0 ? S.view.slice(2) : ""); } }
    ]);
  }
  $("#new").addEventListener("click", function () {
    if (!menuEl.hidden) { closeMenu(); return; }
    newMenu();
  });

  function defaults() {
    var d = { project: "", tags: [] };
    if (S.view.indexOf("p:") === 0) d.project = S.view.slice(2);
    if (S.view.indexOf("t:") === 0) d.tags = [S.view.slice(2)];
    if (S.view === "favourites") d.favourite = true;
    return d;
  }

  function created(item, msg) {
    putItem(item);
    if (!inView(item, S.view)) S.view = "all";
    S.query = "";
    $("#search").value = "";
    S.sel = item.id;
    renderAll();
    var r = $("#row-" + CSS.escape(item.id));
    if (r) r.scrollIntoView({ block: "nearest" });
    toast(msg);
  }

  // newSecretSheet first offers a paste box and the provider presets, then
  // the item's form.
  function newSecretSheet(preset) {
    var body = h("div");
    var st = openSheet({ title: "New secret", body: body, ok: "Add", wide: true, onOk: function () { return st.submit ? st.submit() : Promise.reject(new Error("Pick a provider or paste a key first.")); } });
    st.ok.hidden = true;
    function pick(pid, value, det) {
      var p = KV.provider(pid);
      var d = defaults();
      var it = { kind: "secret", provider: pid, name: det && det.name ? det.name : p.name, project: d.project, tags: d.tags, favourite: d.favourite, environment: "", fields: [] };
      p.fields.forEach(function (f, i) {
        var fv = { label: f.label, envVar: f.env, secret: f.secret, multiline: f.multiline, placeholder: f.placeholder, optional: f.optional };
        if (det && i === det.field) { fv.initial = value; if (det.env) fv.envVar = det.env; }
        it.fields.push(fv);
      });
      if (det && det.mode === "test") it.environment = "development";
      if (det && det.mode === "live") it.environment = "production";
      if (det && det.mode) it.tags = it.tags.concat([det.mode]);
      clear(body);
      $("#sheet-title").textContent = "New " + p.name + (pid === "generic" ? "" : " secret");
      var ed = editorForm(it, { prefix: "new" });
      ed.name.dataset.auto = "1";
      if (det && (det.note || det.mode)) {
        body.appendChild(h("p.notice" + (det.mode === "live" ? ".live" : ""), null, icon(det.mode === "live" ? "warn" : "check"),
          h("span", { text: (det.guess ? "Looks like " : "Recognised: ") + p.name + (det.mode ? (det.mode === "live" ? ", a live key." : ", a test key.") : ".") + (det.note ? " " + det.note : "") })));
      }
      body.appendChild(ed.node);
      st.ok.hidden = false;
      st.submit = function () {
        return api("POST", "api/items", ed.read()).then(function (d2) { created(d2.item, "Added " + d2.item.name + "."); });
      };
      var first = det ? ed.name : ed.rows.querySelector(".v-value");
      if (first) first.focus();
    }
    var paste = h("textarea.mono.paste", { rows: "2", spellcheck: "false", autocomplete: "off", placeholder: "Paste a key or token here to recognise it", "aria-label": "Paste a key" });
    var hint = h("p.hint", { text: "Key Vault recognises keys from OpenAI, Anthropic, AWS, GitHub, Stripe, Slack and more by their prefix. Nothing is sent anywhere until you choose Add." });
    function tryDetect() {
      var v = paste.value.trim();
      if (!v) return;
      var d = KV.detect(v);
      if (d && d.ssh) {
        closeSheet();
        importKeySheet(v);
        return;
      }
      if (d && d.provider) { pick(d.provider, v, d); return; }
      pick("generic", v, { field: 0, env: "", note: d && d.jwt ? d.note : "Not recognised: saved as a generic key. Pick the provider in the form if you know it." });
    }
    paste.addEventListener("paste", function () { setTimeout(tryDetect, 0); });
    paste.addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); tryDetect(); } });
    var grid = h("div.pgrid", { role: "list" });
    KV.providers.forEach(function (p) {
      grid.appendChild(h("button.pcell", { type: "button", role: "listitem", on: { click: function () { pick(p.id); } } }, providerTile(p), h("span", { text: p.name })));
    });
    body.appendChild(paste);
    body.appendChild(hint);
    body.appendChild(h("h3.sub", { text: "Or choose a provider" }));
    body.appendChild(grid);
    grid.addEventListener("keydown", function (e) {
      var cells = Array.prototype.slice.call(grid.querySelectorAll(".pcell"));
      var i = cells.indexOf(document.activeElement);
      if (i < 0) return;
      var cols = Math.round(grid.offsetWidth / cells[0].offsetWidth) || 1;
      var j = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + cols, ArrowUp: i - cols }[e.key];
      if (j === undefined) return;
      e.preventDefault();
      if (cells[j]) cells[j].focus();
    });
    if (preset) pick(preset);
    else paste.focus();
  }

  function suggestComment() {
    var user = document.body.getAttribute("data-user") || "me";
    return user + "@uc1";
  }

  function newKeySheet() {
    var d = defaults();
    var name = h("input", { value: "", required: true, maxlength: "200", placeholder: "GitHub, work laptop", autocomplete: "off", autofocus: true });
    var type = segmented("ktype", [["ed25519", "Ed25519"], ["ecdsa", "ECDSA P-256"], ["rsa3072", "RSA 3072"], ["rsa4096", "RSA 4096"]], "ed25519", function (v) {
      hint.textContent = v === "ed25519" ? "Recommended: small, fast and accepted by GitHub, GitLab and current OpenSSH." :
        v === "ecdsa" ? "For systems that need NIST curves." :
          "For older systems that only accept RSA. " + (v === "rsa4096" ? "Takes up to half a minute on the UC-1." : "Takes a few seconds on the UC-1.");
    });
    var hint = h("p.hint", { text: "Recommended: small, fast and accepted by GitHub, GitLab and current OpenSSH." });
    var comment = h("input", { value: suggestComment(), maxlength: "200", spellcheck: "false", autocomplete: "off" });
    var project = h("input", { value: d.project, list: "dl-projects2", maxlength: "100", autocomplete: "off", placeholder: "None" });
    var tagsIn = h("input", { value: d.tags.join(", "), autocomplete: "off", placeholder: "github, work" });
    openSheet({
      title: "New SSH key", ok: "Generate",
      lead: "The key is made on this UC-1 and its private half stays here.",
      body: [field("Name", name), h("div.field", null, h("span.label", { text: "Type" }), type, hint), field("Comment", comment, "Usually you@computer. It ends the public key line."),
        h("div.two", null, field("Project", project), field("Tags", tagsIn)), h("datalist#dl-projects2", null, projects().map(function (p) { return h("option", { value: p[0] }); }))],
      onOk: function () {
        return api("POST", "api/ssh/generate", {
          name: name.value, type: type.value(), comment: comment.value, project: project.value.trim(),
          tags: tagsIn.value.split(",").map(function (t) { return t.trim(); }).filter(Boolean), favourite: !!d.favourite
        }).then(function (r) { created(r.item, "Generated " + r.item.name + "."); });
      }
    });
  }

  function importKeySheet(text) {
    var d = defaults();
    var name = h("input", { required: true, maxlength: "200", placeholder: "Work laptop", autocomplete: "off" });
    var pem = h("textarea.mono", { rows: "7", spellcheck: "false", autocomplete: "off", placeholder: "-----BEGIN OPENSSH PRIVATE KEY-----", "aria-label": "Private key" });
    if (text) pem.value = text;
    var file = h("input", { type: "file", "aria-label": "Key file" });
    file.addEventListener("change", function () {
      var fl = file.files[0];
      if (!fl) return;
      if (fl.size > 32768) { sheetError("That file is too large to be a private key."); return; }
      var r = new FileReader();
      r.onload = function () {
        pem.value = String(r.result);
        if (!name.value) name.value = fl.name.replace(/^id_/, "").replace(/\.(pem|key)$/, "");
      };
      r.readAsText(fl);
    });
    var comment = h("input", { maxlength: "200", spellcheck: "false", autocomplete: "off", placeholder: "Read from the key when it has one" });
    var pass = h("input", { type: "password", autocomplete: "off" });
    var passField = field("Key passphrase", pass, "Asked once. The key is then kept decrypted inside the encrypted vault.");
    passField.hidden = true;
    var st = openSheet({
      title: "Import SSH key", ok: "Import",
      lead: "Ed25519, ECDSA and RSA private keys in OpenSSH or PEM format.",
      body: [field("Name", name), field("Private key", pem), field("Or choose the key file", file), passField, field("Comment", comment)],
      onOk: function () {
        return api("POST", "api/ssh/import", { name: name.value, pem: pem.value, passphrase: pass.value, comment: comment.value, project: d.project, tags: d.tags, favourite: !!d.favourite })
          .then(function (r) {
            pem.value = ""; pass.value = "";
            created(r.item, "Imported " + r.item.name + ".");
          }, function (e) {
            if (e.data && e.data.needPassphrase) {
              passField.hidden = false;
              pass.value = "";
              pass.focus();
            }
            throw e;
          });
      }
    });
    if (text) name.focus();
    return st;
  }

  // ---- delete ----------------------------------------------------------------------------

  function deleteSheet(it) {
    openSheet({
      title: "Delete “" + it.name + "”?", ok: "Delete", danger: true,
      lead: it.kind === "ssh" ? "The private key is erased from this UC-1. Servers that trust it keep trusting it until you remove its public key there." : "The values are erased from this UC-1. The key itself still works until you revoke it with " + ((providerOf(it) || {}).name || "its provider") + ".",
      body: [],
      onOk: function () {
        return api("DELETE", "api/items/" + encodeURIComponent(it.id)).then(function () {
          var vis = visible(), i = vis.findIndex(function (x) { return x.id === it.id; });
          S.items = S.items.filter(function (x) { return x.id !== it.id; });
          var next = vis[i + 1] || vis[i - 1];
          S.sel = next ? next.id : null;
          renderAll();
          toast("Deleted " + it.name + ".");
          listEl.focus();
        });
      }
    });
  }

  // ---- private key export ----------------------------------------------------------------

  function privateSheet(it) {
    var vp = h("input", { type: "password", autocomplete: "current-password", required: true, autofocus: true });
    var p1 = h("input", { type: "password", autocomplete: "new-password", minlength: "8" });
    var p2 = h("input", { type: "password", autocomplete: "new-password", minlength: "8" });
    var enc = h("div", null, h("div.two", null, field("File passphrase", p1), field("Repeat it", p2)), h("p.hint", { text: "ssh asks for this passphrase when it uses the key. ssh-agent can remember it for a session." }));
    var warn = h("p.notice.live", { hidden: true }, icon("warn"), h("span", { text: "The file will hold your private key in plain text. Anyone who gets a copy can use the key. Delete it when you no longer need it." }));
    var mode = segmented("pmode", [["enc", "Encrypted (recommended)"], ["plain", "Unencrypted"]], "enc", function (v) {
      enc.hidden = v !== "enc";
      warn.hidden = v === "enc";
    });
    openSheet({
      title: "Export private key", ok: "Export",
      lead: "“" + it.name + "” leaves the UC-1 as an OpenSSH key file. Type the vault passphrase to continue.",
      body: [field("Vault passphrase", vp), h("div.field", null, h("span.label", { text: "File" }), mode), enc, warn],
      onOk: function () {
        var plain = mode.value() === "plain";
        if (!plain && p1.value !== p2.value) return Promise.reject(new Error("The two file passphrases do not match."));
        return api("POST", "api/items/" + encodeURIComponent(it.id) + "/private", { vaultPassphrase: vp.value, passphrase: plain ? "" : p1.value, plain: plain }).then(function (d) {
          vp.value = p1.value = p2.value = "";
          download(d.filename, d.content, "application/octet-stream");
          toast("Exported " + d.filename + ". On macOS and Linux run: chmod 600 " + d.filename);
        });
      }
    });
  }

  // ---- export and import of .env ------------------------------------------------------------

  function exportPreview(items) {
    var names = [];
    items.forEach(function (it) {
      if (it.kind !== "secret") return;
      it.fields.forEach(function (f) { names.push(f.envVar || KV.envName(it.name) + (it.fields.length > 1 ? "_" + KV.envName(f.label) : "")); });
    });
    return names;
  }

  function exportDialog(title, items, req) {
    var names = exportPreview(items);
    if (!names.length) { toast("There are no secrets to export here.", true); return; }
    var fmt = segmented("efmt", [["env", ".env file"], ["shell", "Shell exports"], ["json", "JSON"]], "env", function () { paint(); });
    var sample = h("pre.snippet.small");
    function paint() {
      var v = fmt.value();
      sample.textContent = names.slice(0, 8).map(function (n) {
        return v === "json" ? '  "' + n + '": "…"' : v === "shell" ? "export " + n + "='…'" : n + '="…"';
      }).join("\n") + (names.length > 8 ? "\n…" : "");
      if (v === "json") sample.textContent = "{\n" + sample.textContent + "\n}";
    }
    paint();
    openSheet({
      title: title, ok: "Export",
      body: [h("div.field", null, h("span.label", { text: "Format" }), fmt), sample,
        h("p.notice.live", null, icon("warn"), h("span", { text: "The file holds " + plural(names.length, "secret") + " in plain text. Keep it out of Git and delete it when you are done." }))],
      onOk: function () {
        req.format = fmt.value();
        return api("POST", "api/export", req).then(function (d) {
          download(d.filename, d.content, "text/plain");
          toast("Exported " + d.filename + ".");
        });
      }
    });
  }
  function exportSheet(project, env) {
    var items = S.items.filter(function (it) { return it.project === project && (env === "*" || it.environment === env); });
    exportDialog("Export " + project + (env === "*" ? "" : " · " + ENV_NAME[env]), items, { project: project, environment: env });
  }
  function exportItemsSheet(items) {
    exportDialog("Export " + (items.length === 1 ? items[0].name : plural(items.length, "item")), items, { ids: items.map(function (it) { return it.id; }) });
  }

  function importEnvSheet(project) {
    var proj = h("input", { value: project || "", list: "dl-projects3", maxlength: "100", autocomplete: "off", placeholder: "my-app" });
    var envSeg = segmented("ienv", ENVS, "development");
    var file = h("input", { type: "file", accept: ".env,text/plain", "aria-label": ".env file" });
    var text = h("textarea.mono", { rows: "5", spellcheck: "false", autocomplete: "off", placeholder: "OPENAI_API_KEY=sk-…\nDATABASE_URL=postgres://…", "aria-label": ".env contents" });
    var preview = h("div.preview");
    var groups = [];
    function parse() {
      var res = KV.parseDotenv(text.value);
      groups = KV.groupDotenv(res.entries);
      clear(preview);
      if (!res.entries.length) {
        if (text.value.trim()) preview.appendChild(h("p.muted.small", { text: "No KEY=value lines found." }));
        return;
      }
      var tbl = h("div.ptable", { role: "list" });
      groups.forEach(function (g, i) {
        var p = KV.provider(g.provider) || KV.provider("generic");
        var cb = h("input", { type: "checkbox", checked: true, "aria-label": "Import " + g.name });
        cb.addEventListener("change", function () { g.skip = !cb.checked; count(); });
        tbl.appendChild(h("label.prow", { role: "listitem" }, cb, providerTile(p),
          h("span.pmain", null, h("span.row-name", { text: g.name }), h("span.row-sub.mono", { text: g.fields.map(function (f) { return f.envVar; }).join(", ") })),
          g.mode ? h("span.badge." + g.mode, { text: g.mode === "live" ? "Live" : "Test" }) : null,
          h("span.muted.small", { text: g.fields.some(function (f) { return f.secret; }) ? "secret" : "plain" })));
        g.i = i;
      });
      preview.appendChild(h("p.small.muted", { text: plural(res.entries.length, "variable") + " → " + plural(groups.length, "item") + (res.skipped.length ? ". Skipped line " + res.skipped.join(", ") + " (not KEY=value)." : ".") }));
      preview.appendChild(tbl);
      count();
    }
    var st;
    function count() {
      var n = groups.filter(function (g) { return !g.skip; }).length;
      if (st) st.ok.textContent = n ? "Import " + plural(n, "item") : "Import";
    }
    file.addEventListener("change", function () {
      var fl = file.files[0];
      if (!fl) return;
      if (fl.size > 512 * 1024) { sheetError("That file is larger than 512 KB. A .env file is usually a few KB."); return; }
      var r = new FileReader();
      r.onload = function () { text.value = String(r.result); parse(); };
      r.readAsText(fl);
    });
    var t;
    text.addEventListener("input", function () { clearTimeout(t); t = setTimeout(parse, 200); });
    st = openSheet({
      title: "Import a .env file", ok: "Import", wide: true,
      lead: "Each variable becomes a secret in the project. Known groups, such as the AWS or Stripe variables, become one item.",
      body: [h("div.two", null, field("Project", proj), field(".env file", file)), h("datalist#dl-projects3", null, projects().map(function (p) { return h("option", { value: p[0] }); })),
        h("div.field", null, h("span.label", { text: "Environment" }), envSeg), field("Or paste its contents", text), preview],
      onOk: function () {
        var picked = groups.filter(function (g) { return !g.skip; });
        if (!picked.length) return Promise.reject(new Error("Choose a .env file or paste its contents first."));
        var pj = proj.value.trim();
        return api("POST", "api/import", {
          project: pj, environment: envSeg.value(),
          items: picked.map(function (g) {
            return { name: g.name, provider: g.provider, tags: g.mode ? [g.mode] : [], fields: g.fields.map(function (f) { return { label: f.label, value: f.value, envVar: f.envVar, secret: f.secret, keep: -1 }; }) };
          })
        }).then(function (d) {
          text.value = "";
          return load().then(function () {
            setView(pj ? "p:" + pj : "all");
            toast("Imported " + plural(d.added, "item") + ".");
          });
        });
      }
    });
  }

  // ---- activity and settings ---------------------------------------------------------------

  var ACTION = { copied: "Copied", revealed: "Revealed", exported: "Exported", created: "Created", generated: "Generated", imported: "Imported", updated: "Changed", deleted: "Deleted", "created vault": "Created the vault", "changed passphrase": "Changed the passphrase", "backed up": "Downloaded a backup", "restored backup": "Restored a backup", "cleared activity": "Cleared the activity log" };

  function renderActivity() {
    clear(detailEl);
    var wrap = h("div.panel");
    wrap.appendChild(h("div.panel-head", null,
      h("button.icon-btn.only-narrow", { type: "button", "aria-label": "Show sidebar", on: { click: function () { app.classList.add("show-side"); } } }, icon("sidebar")),
      h("div", null, h("h1", { text: "Activity" }), h("p.muted.small", { text: "What was copied, revealed, exported and changed. Kept encrypted in the vault, newest first." })),
      h("span.grow"),
      h("button.quiet", { type: "button", on: { click: function () {
        openSheet({ title: "Clear the activity log?", ok: "Clear", danger: true, lead: "Every entry is removed. Your items are not changed.", body: [], onOk: function () { return api("POST", "api/activity/clear", {}).then(renderActivity); } });
      } } }, "Clear…")));
    var box = h("section.card.activity", null, h("p.muted", { text: "Loading…" }));
    wrap.appendChild(box);
    detailEl.appendChild(wrap);
    api("GET", "api/activity").then(function (d) {
      clear(box);
      if (!d.entries.length) { box.appendChild(h("p.muted", { text: "Nothing yet." })); return; }
      var tbl = h("table", null, h("thead", null, h("tr", null, h("th", { text: "When" }), h("th", { text: "What" }), h("th", { text: "Item" }), h("th", { text: "Details" }))));
      var tb = h("tbody");
      d.entries.slice(0, 500).forEach(function (e) {
        var it = e.itemId && byId(e.itemId);
        tb.appendChild(h("tr", null,
          h("td.nowrap", { text: fmtTime(e.time) }),
          h("td", null, h("span.act." + e.action.replace(/\s+/g, "-"), { text: ACTION[e.action] || e.action })),
          h("td", null, it ? h("button.linkish", { type: "button", text: e.name, on: { click: function () { S.view = "all"; S.sel = it.id; app.classList.remove("wide"); renderAll(); app.classList.add("show-detail"); } } }) : (e.name || "")),
          h("td.muted", { text: e.detail || "" })));
      });
      tbl.appendChild(tb);
      box.appendChild(h("div.table-scroll", null, tbl));
    }, function (e) { clear(box).appendChild(h("p.err", { text: e.message })); });
  }

  function renderSettings() {
    clear(detailEl);
    var wrap = h("div.panel");
    wrap.appendChild(h("div.panel-head", null,
      h("button.icon-btn.only-narrow", { type: "button", "aria-label": "Show sidebar", on: { click: function () { app.classList.add("show-side"); } } }, icon("sidebar")),
      h("div", null, h("h1", { text: "Settings" }), h("p.muted.small", { text: "Everything here is saved on this UC-1, inside the encrypted vault." }))));

    var mins = h("input", { type: "number", min: "1", max: "240", value: String(S.settings.autoLockMinutes), "aria-label": "Minutes", style: "width:6em" });
    var lockForm = h("form.inline-form", { on: { submit: function (e) {
      e.preventDefault();
      api("PUT", "api/settings", { autoLockMinutes: parseInt(mins.value, 10) || 0 }).then(function (d) {
        S.settings.autoLockMinutes = d.autoLockMinutes;
        toast("Key Vault now locks after " + plural(d.autoLockMinutes, "minute") + " without use.");
      }, function (e2) { toast(e2.message, true); });
    } } }, h("label.inline", null, "Lock after", mins, "minutes without use"), h("button.quiet", { type: "submit", text: "Save" }));
    wrap.appendChild(h("section.card", null, h("h2", { text: "Auto-lock" }),
      h("p.muted.small", { text: "The vault locks on its own after this time, and whenever the UC-1 restarts or is unplugged. Lock it any time with " + keyLabel("mod+shift+L") + "." }), lockForm));

    wrap.appendChild(h("section.card", null, h("h2", { text: "Passphrase" }),
      h("p.muted.small", { text: "Changing it re-encrypts the vault. Backups made before keep the old passphrase." }),
      h("div.actions", null, h("button.quiet", { type: "button", text: "Change passphrase…", on: { click: passphraseSheet } }))));

    wrap.appendChild(h("section.card", null, h("h2", { text: "Backup" }),
      h("p.muted.small", { text: "A backup is the whole vault, still encrypted with your passphrase. Keep it on another disk; it is useless without the passphrase." }),
      h("div.actions", null,
        h("button.quiet", { type: "button", on: { click: function () {
          api("POST", "api/backup", {}).then(function (d) { download(d.filename, d.content, "application/octet-stream"); toast("Downloaded " + d.filename + "."); }, function (e) { toast(e.message, true); });
        } } }, icon("download"), "Download encrypted backup"),
        h("button.quiet", { type: "button", on: { click: restoreSheet } }, icon("upload"), "Restore a backup…"))));

    wrap.appendChild(h("section.card", null, h("h2", { text: "Erase" }),
      h("p.muted.small", { text: "Deletes the vault and every key in it from this UC-1. It cannot be undone." }),
      h("div.actions", null, h("button.danger", { type: "button", text: "Erase vault…", on: { click: eraseSheet } }))));

    wrap.appendChild(h("section.card", null, h("h2", { text: "Keyboard" }),
      h("dl.keys", null, [["mod+F", "Search"], ["N", "New secret"], ["K", "New SSH key"], ["C", "Copy the selected item's secret or public key"], ["E", "Edit the selected item"], ["Delete", "Delete the selected item"], ["↑ ↓", "Move through the list"], ["mod+S", "Save while editing"], ["mod+shift+L", "Lock"]].map(function (k) {
        return [h("dt", null, h("kbd", { text: keyLabel(k[0]) })), h("dd", { text: k[1] })];
      }))));
    wrap.appendChild(h("p.muted.small.about", { text: "Key Vault 0.1.0. No network: keys reach this computer only when you copy or export them. An SSH agent that signs from the UC-1 is planned." }));
    detailEl.appendChild(wrap);
  }

  function passphraseSheet() {
    var cur = h("input", { type: "password", autocomplete: "current-password", autofocus: true });
    var n1 = h("input", { type: "password", autocomplete: "new-password", minlength: "8" });
    var n2 = h("input", { type: "password", autocomplete: "new-password", minlength: "8" });
    openSheet({
      title: "Change passphrase", ok: "Change",
      body: [field("Current passphrase", cur), field("New passphrase", n1, "At least 8 characters."), field("Repeat the new passphrase", n2)],
      onOk: function () {
        return api("POST", "api/passphrase", { current: cur.value, new: n1.value, confirm: n2.value }).then(function () {
          cur.value = n1.value = n2.value = "";
          toast("Passphrase changed. Other browsers were locked.");
        });
      }
    });
  }

  function restoreSheet() {
    var file = h("input", { type: "file", accept: ".ukv,application/json", "aria-label": "Backup file" });
    var pass = h("input", { type: "password", autocomplete: "off" });
    var content = "";
    file.addEventListener("change", function () {
      var fl = file.files[0];
      content = "";
      if (!fl) return;
      if (fl.size > 7 * 1024 * 1024) { sheetError("That file is too large to be a Key Vault backup."); return; }
      var r = new FileReader();
      r.onload = function () { content = String(r.result); sheetError(""); };
      r.readAsText(fl);
    });
    openSheet({
      title: "Restore a backup", ok: "Replace and restore", danger: true,
      lead: "Everything in the vault now is replaced by the backup. Download a backup of the current vault first if you may need it.",
      body: [field("Backup file (.ukv)", file), field("The backup's passphrase", pass, "The passphrase the vault had when the backup was made. It becomes the vault passphrase.")],
      onOk: function () {
        if (!content) return Promise.reject(new Error("Choose a backup file first."));
        return api("POST", "api/restore", { backup: content, passphrase: pass.value }).then(function (d) {
          content = ""; pass.value = "";
          return load().then(function () { setView("all"); toast("Restored " + plural(d.items, "item") + "."); });
        });
      }
    });
  }

  function eraseSheet() {
    var c = h("input", { autocomplete: "off", spellcheck: "false", autofocus: true, placeholder: "ERASE" });
    openSheet({
      title: "Erase the vault?", ok: "Erase vault", danger: true,
      lead: "Every SSH key and secret is deleted from this UC-1 and cannot be recovered. Keys you shared keep working until you revoke them.",
      body: [field("Type ERASE to confirm", c)],
      onOk: function () {
        return api("POST", "api/erase", { confirm: c.value }).then(function () { location.replace("./?m=erased"); return true; });
      }
    });
  }

  // ---- search, keyboard, lock -------------------------------------------------------------------

  var search = $("#search");
  var searchTimer;
  search.addEventListener("input", function () {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      S.query = search.value.trim();
      if (S.view === "activity" || S.view === "settings") { S.view = "all"; app.classList.remove("wide"); }
      var vis = visible();
      if (!vis.some(function (it) { return it.id === S.sel; })) S.sel = vis.length ? vis[0].id : null;
      renderNav();
      renderList();
      if (!S.editing) renderDetail();
    }, 80);
  });
  search.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && search.value) { e.preventDefault(); search.value = ""; search.dispatchEvent(new Event("input")); }
    else if (e.key === "ArrowDown" || e.key === "Enter") { e.preventDefault(); listEl.focus(); }
  });
  var kbd = $(".kbd[data-mod]");
  if (kbd) kbd.textContent = keyLabel("mod+" + kbd.getAttribute("data-mod"));

  $("#toggle-side").addEventListener("click", function () { app.classList.toggle("show-side"); });
  app.addEventListener("click", function (e) {
    if (app.classList.contains("show-side") && !e.target.closest("#sidebar") && !e.target.closest("#toggle-side")) app.classList.remove("show-side");
  });

  function lock() {
    hideAll();
    api("POST", "api/lock", {}).catch(function () { /* locks anyway */ }).then(function () { location.replace("./?m=locked"); });
  }
  $("#lock").addEventListener("click", lock);

  document.addEventListener("keydown", function (e) {
    if (sheet.open || !menuEl.hidden) return;
    var mod = isMac ? e.metaKey : e.ctrlKey;
    var k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (mod && e.shiftKey && k === "l") { e.preventDefault(); lock(); return; }
    if (mod && !e.shiftKey && k === "f") { e.preventDefault(); search.focus(); search.select(); return; }
    if (mod && !e.shiftKey && k === "n") { e.preventDefault(); newSecretSheet(); return; }
    if (mod && k === "s" && S.editing) { e.preventDefault(); var f = $(".editor", detailEl); if (f) f.requestSubmit(); return; }
    if (typing(e.target) || mod || e.altKey) return;
    if (k === "/") { e.preventDefault(); search.focus(); }
    else if (k === "n" && !S.editing) { e.preventDefault(); newSecretSheet(); }
    else if (k === "k" && !S.editing) { e.preventDefault(); newKeySheet(); }
    else if (k === "Escape" && app.classList.contains("show-side")) { app.classList.remove("show-side"); }
    else if (k === "Escape" && app.classList.contains("show-detail") && !S.editing) { app.classList.remove("show-detail"); listEl.focus(); }
    else if ((k === "ArrowDown" || k === "ArrowUp") && e.target === document.body) { listEl.focus(); listEl.dispatchEvent(new KeyboardEvent("keydown", { key: k })); }
  });

  // Auto-lock: the server locks after the idle time without requests; the
  // page tells it about use (at most once a minute) and locks itself when
  // nobody touches it. Nothing runs on the UC-1 meanwhile.
  var lastUse = Date.now(), lastPing = Date.now();
  function used() {
    lastUse = Date.now();
    if (lastUse - lastPing > 60000) {
      lastPing = lastUse;
      api("POST", "api/ping", {}).catch(function () { /* next request will tell */ });
    }
  }
  ["keydown", "pointerdown", "wheel"].forEach(function (ev) { document.addEventListener(ev, used, { passive: true, capture: true }); });
  function checkIdle() {
    if (Date.now() - lastUse > S.settings.autoLockMinutes * 60000) lock();
  }
  setInterval(checkIdle, 15000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) checkIdle(); });
  window.addEventListener("pagehide", hideAll);

  // ---- start -------------------------------------------------------------------------------------

  function load() {
    return api("GET", "api/state").then(function (d) {
      S.items = d.items;
      S.settings = d.settings;
      if (S.view.indexOf("p:") === 0 && !projects().some(function (p) { return "p:" + p[0] === S.view; })) S.view = "all";
      if (S.view.indexOf("t:") === 0 && !tags().some(function (t) { return "t:" + t[0] === S.view; })) S.view = "all";
    });
  }
  load().then(function () {
    var vis = visible();
    S.sel = vis.length ? vis[0].id : null;
    setView(S.view);
    if (!reduceMotion) app.classList.add("ready");
    listEl.focus({ preventScroll: true });
  }, function (e) {
    clear(detailEl).appendChild(h("p.err", { role: "alert", text: e.message }));
  });
})();

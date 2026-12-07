// The message list: a virtual list of one folder, newest first, loaded in
// pages of 50 as you scroll.

import { h, icon, clear, iconButton, toast } from "./dom.js";
import { S, emit, on, acctById, folderName, rowKey, isLocal, folderRole } from "./state.js";
import { formatDate, visibleRange } from "./logic.js";
import * as api from "./api.js";

const ROW = 76;
let root, scroller, spacer, rowsEl, titleEl, subEl, searchInput, scopeEl, statusEl, gen = 0;

export function mountList(el) {
  root = el;
  titleEl = h("h1.list-title", "Mail");
  subEl = h("div.list-sub");
  searchInput = h("input.search", {
    type: "search", placeholder: "Search", "aria-label": "Search this account on the server",
    on: { keydown: (e) => { if (e.key === "Enter") runSearch(); if (e.key === "Escape") { searchInput.value = ""; runSearch(); searchInput.blur(); } }, search: () => { if (!searchInput.value) runSearch(); } },
  });
  scopeEl = h("div.seg.small", { role: "radiogroup", "aria-label": "Search in" },
    h("button.on", { type: "button", role: "radio", "aria-checked": "true", "data-scope": "folder", on: { click: setScope } }, "This folder"),
    h("button", { type: "button", role: "radio", "aria-checked": "false", "data-scope": "account", on: { click: setScope } }, "Whole account"));
  statusEl = h("div.list-status", { role: "status", "aria-live": "polite" });
  spacer = h("div.spacer");
  rowsEl = h("div.rows", { role: "listbox", "aria-label": "Messages", "aria-multiselectable": "true", tabindex: "0", on: { keydown: listKeys, focus: () => ensureFocusRow() } });
  scroller = h("div.scroller", { on: { scroll: () => requestAnimationFrame(draw) } }, spacer, rowsEl);
  clear(root,
    h("div.list-head",
      h("button.tool.back", { type: "button", "aria-label": "Mailboxes", title: "Mailboxes", on: { click: () => emit("view", "sidebar") } }, icon("chevronLeft")),
      h("div.list-titles", titleEl, subEl),
      h("span.grow"),
      iconButton("refresh", "Refresh", () => reload(), "Shift+R"),
      iconButton("compose", "New message", () => emit("compose", { mode: "new" }), "N")),
    h("div.search-row", h("label.search-box", icon("search"), searchInput), scopeEl),
    statusEl,
    scroller);
  new ResizeObserver(() => draw()).observe(scroller);
  on("open-folder", openFolder);
  on("row-update", draw);
}

function setScope(e) {
  for (const b of scopeEl.children) {
    const on = b === e.currentTarget;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", String(on));
  }
  if (searchInput.value.trim()) runSearch();
}

const scope = () => scopeEl.querySelector(".on").dataset.scope;

export function openFolder({ acct, folder, keepSearch }) {
  S.sel = { acct, folder };
  S.selected = new Set();
  S.focusKey = null;
  if (!keepSearch) searchInput.value = "";
  scopeEl.hidden = isLocal(folder) && folder !== "local:saved";
  emit("select");
  emit("view", "list");
  emit("show-message", null);
  load({ fresh: true });
}

function head() {
  const a = acctById(S.sel.acct);
  const l = S.list;
  titleEl.textContent = S.sel.folder ? (l?.query ? "Search results" : folderName(S.sel.acct, S.sel.folder)) : "Mail";
  let sub = a ? a.label || a.email : "";
  if (l && !l.loading && l.total != null) {
    const unread = l.items.filter((i) => !i.seen && !i.id).length;
    sub += " · " + (l.total === 1 ? "1 message" : l.total + " messages") + (unread && !l.query ? " · " + unread + " unread shown" : "");
  }
  subEl.textContent = sub;
  document.title = (titleEl.textContent || "Mail") + (a ? " — " + (a.label || a.email) : "") + " — Mail";
}

// load fetches the first page (fresh) or the next one.
async function load({ fresh = false, quiet = false } = {}) {
  const { acct, folder } = S.sel;
  if (!acct || !folder) return;
  const my = fresh ? ++gen : gen;
  const q = searchInput.value.trim();
  if (fresh) {
    S.list = { items: [], total: null, loading: true, done: false, query: q, scope: scope() };
    if (!quiet) scroller.scrollTop = 0;
    head();
    draw();
    // Show the small on-device cache at once while the server answers.
    if (!q && !isLocal(folder)) {
      api.get("api/messages", { acct, folder, cache: 1 }).then((c) => {
        if (my === gen && S.list.loading && c.items && !S.list.items.length) {
          S.list.items = c.items;
          S.list.total = c.total;
          S.list.cached = true;
          draw();
        }
      }).catch(() => {});
    }
  }
  const l = S.list;
  if (l.done || (l.fetching && !fresh)) return;
  l.fetching = true;
  statusEl.textContent = "";
  try {
    let res;
    if (folder === "local:outbox") {
      const items = await api.get("api/outbox", { acct });
      res = { total: items.length, items: items.map((o) => ({ id: o.id, uid: 0, from: { a: o.from }, to: (o.to || []).map((t) => ({ a: t })), subject: o.subject, preview: o.error ? "Not sent: " + o.error : "Waiting to be sent", date: o.created, seen: true, error: o.error, size: o.size })) };
      l.done = true;
    } else if (folder === "local:saved") {
      const items = await api.get("api/saved", { acct, q });
      res = { total: items.length, items: items.map((m) => ({ id: m.id, uid: 0, from: m.from, to: m.to, subject: m.subject, preview: m.preview, date: m.date, seen: true, attach: m.hasAttach, savedAt: m.savedAt })) };
      l.done = true;
    } else if (q) {
      res = await api.get("api/search", { acct, folder: l.scope === "account" ? "*" : folder, q, offset: fresh ? 0 : l.items.length });
    } else {
      res = await api.get("api/messages", { acct, folder, offset: fresh ? 0 : l.items.length });
    }
    if (my !== gen) return;
    if (fresh) {
      l.items = [];
      l.cached = false;
    }
    const seen = new Set(l.items.map(rowKey));
    for (const it of res.items) if (!seen.has(rowKey(it))) l.items.push(it);
    l.total = res.total;
    l.uidValidity = res.uidValidity;
    if (l.items.length >= l.total || !res.items.length) l.done = true;
    l.error = "";
  } catch (e) {
    if (my !== gen) return;
    l.error = e.message;
    statusEl.textContent = "";
    if (!l.items.length) l.done = true;
  } finally {
    if (my === gen) {
      l.fetching = false;
      l.loading = false;
      head();
      draw();
    }
  }
}

export function reload(quiet) {
  if (S.sel.folder) load({ fresh: true, quiet });
}

function runSearch() {
  if (!S.sel.folder) return;
  if (S.sel.folder === "local:outbox" && searchInput.value) return;
  load({ fresh: true });
}

export function focusSearch() {
  searchInput.focus();
  searchInput.select();
}

function draw() {
  const l = S.list;
  if (!l) {
    clear(rowsEl, h("div.empty-list", S.accounts.length ? "Choose a folder." : "Add an account in Settings to read your mail."));
    spacer.style.height = "0px";
    return;
  }
  const n = l.items.length;
  spacer.style.height = n * ROW + (l.done ? 0 : ROW) + "px";
  const [first, last] = visibleRange(scroller.scrollTop, scroller.clientHeight || 600, ROW, n);
  const out = [];
  for (let i = first; i < last; i++) out.push(row(l.items[i], i));
  if (!l.done && !l.error) out.push(h("div.row.more", { style: { top: n * ROW + "px" } }, h("span.spin"), l.loading && !n ? "Loading messages…" : "Loading more…"));
  if (l.error) out.push(h("div.list-error", { style: { top: n * ROW + "px" } }, icon("warn"), h("p", l.error), h("button.quiet", { type: "button", on: { click: () => (n ? (l.done = false, load()) : reload()) } }, "Try again")));
  else if (l.done && !n) out.push(h("div.empty-list", l.query ? "No messages match “" + l.query + "”." : S.sel.folder === "local:saved" ? "Nothing saved yet. Use Save on a message to keep a copy on this UC-1, readable offline." : S.sel.folder === "local:outbox" ? "The Outbox is empty. Messages that could not be sent wait here." : "No messages."));
  clear(rowsEl, out);
  rowsEl.setAttribute("aria-busy", String(!!l.loading));
  // Pull the next page when the end comes into view.
  if (!l.done && !l.fetching && !l.error && last >= n - 4 && !l.loading) load();
}

function row(it, i) {
  const key = rowKey(it);
  const sel = S.selected.has(key);
  const sent = ["sent", "drafts"].includes(folderRole(S.sel.acct, S.sel.folder)) || S.sel.folder === "local:outbox";
  const who = sent ? (it.to || []).map((t) => t.n || t.a).join(", ") || "No recipients" : it.from?.n || it.from?.a || "Unknown sender";
  return h("div.row" + (sel ? ".sel" : "") + (it.seen ? "" : ".unread") + (S.focusKey === key ? ".cur" : ""), {
    role: "option", "aria-selected": String(sel), id: "row-" + i, "data-i": i, style: { top: i * ROW + "px" },
    on: { click: (e) => clickRow(e, it, i), contextmenu: (e) => rowMenu(e, it, i), dblclick: () => { if (S.selected.size <= 1 && it.id && S.sel.folder === "local:outbox") emit("compose", { mode: "edit", src: "outbox", id: it.id }); else if (folderRole(S.sel.acct, S.sel.folder) === "drafts") emit("compose", { mode: "edit", folder: S.sel.folder, uid: it.uid }); } },
  },
  h("div.row-marks", it.seen ? null : h("span.dot", { title: "Unread" }), it.flagged ? icon("flagFill", "flagged") : null, it.answered ? icon("reply", "answered") : null),
  h("div.row-main",
    h("div.row-top", h("span.who", who), it.attach ? icon("clip", "clip") : null, h("span.date", formatDate(it.date))),
    h("div.subject", it.subject || "(No subject)"),
    h("div.preview" + (it.error ? ".err" : ""), it.folder && S.list?.scope === "account" ? h("span.where", folderName(S.sel.acct, it.folder) + " · ") : null, it.preview || "")));
}

function clickRow(e, it, i) {
  const key = rowKey(it);
  const items = S.list.items;
  if (e.shiftKey && S.focusKey) {
    const a = items.findIndex((x) => rowKey(x) === S.focusKey);
    const [lo, hi] = a < i ? [a, i] : [i, a];
    S.selected = new Set(items.slice(lo, hi + 1).map(rowKey));
  } else if (e.metaKey || e.ctrlKey) {
    if (S.selected.has(key)) S.selected.delete(key);
    else S.selected.add(key);
  } else {
    S.selected = new Set([key]);
    open(it);
  }
  draw();
  rowsEl.setAttribute("aria-activedescendant", "row-" + i);
  rowsEl.focus({ preventScroll: true });
}

function open(it) {
  S.focusKey = rowKey(it);
  emit("show-message", it);
  emit("view", "reader");
}

function ensureFocusRow() {
  if (!S.focusKey && S.list?.items.length) {
    /* nothing selected yet: arrow keys pick the first row */
  }
}

function move(delta, extend) {
  const items = S.list?.items || [];
  if (!items.length) return;
  let i = items.findIndex((x) => rowKey(x) === S.focusKey);
  i = i < 0 ? 0 : Math.max(0, Math.min(items.length - 1, i + delta));
  const it = items[i];
  if (extend) S.selected.add(rowKey(it));
  else S.selected = new Set([rowKey(it)]);
  open(it);
  const top = i * ROW;
  if (top < scroller.scrollTop) scroller.scrollTop = top;
  else if (top + ROW > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = top + ROW - scroller.clientHeight;
  draw();
  rowsEl.setAttribute("aria-activedescendant", "row-" + i);
}

export function next() { move(1); }
export function prev() { move(-1); }

function listKeys(e) {
  if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); move(1, e.shiftKey); }
  else if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); move(-1, e.shiftKey); }
  else if ((e.key === "a" || e.key === "A") && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    S.selected = new Set(S.list.items.map(rowKey));
    draw();
  } else if (e.key === "Enter" && S.focusKey) {
    emit("focus-reader");
  }
}

// selection returns the selected rows (or the open one).
export function selection() {
  const items = S.list?.items || [];
  let sel = items.filter((x) => S.selected.has(rowKey(x)));
  if (!sel.length && S.focusKey) sel = items.filter((x) => rowKey(x) === S.focusKey);
  return sel;
}

// removeRows drops rows after a move or delete and opens the next one.
export function removeRows(keys) {
  const l = S.list;
  if (!l) return;
  const idx = l.items.findIndex((x) => keys.has(rowKey(x)));
  l.items = l.items.filter((x) => !keys.has(rowKey(x)));
  l.total = Math.max(0, (l.total || 0) - keys.size);
  S.selected = new Set();
  if (keys.has(S.focusKey)) {
    const nextIt = l.items[Math.min(idx, l.items.length - 1)];
    if (nextIt && idx >= 0) {
      S.selected.add(rowKey(nextIt));
      open(nextIt);
    } else {
      S.focusKey = null;
      emit("show-message", null);
    }
  }
  head();
  draw();
}

export function updateRows(keys, patch) {
  for (const it of S.list?.items || []) if (keys.has(rowKey(it))) Object.assign(it, patch);
  head();
  draw();
}

// merge adds new mail found by a refresh at the top.
export async function refreshTop() {
  if (!S.sel.folder || isLocal(S.sel.folder) || searchInput.value.trim()) return reload(true);
  const { acct, folder } = S.sel;
  try {
    const res = await api.get("api/messages", { acct, folder, offset: 0 });
    if (S.sel.acct !== acct || S.sel.folder !== folder || !S.list) return;
    const known = new Map(S.list.items.map((x) => [rowKey(x), x]));
    const fresh = [];
    for (const it of res.items) {
      const old = known.get(rowKey(it));
      if (old) Object.assign(old, it);
      else fresh.push(it);
    }
    const firstKnown = res.items.findIndex((it) => known.has(rowKey(it)));
    if (firstKnown < 0 && S.list.items.length) return reload(true);
    S.list.items = fresh.filter((it) => it.uid > (S.list.items[0]?.uid || 0)).concat(S.list.items);
    S.list.total = res.total;
    if (fresh.length) toast(fresh.length === 1 ? "1 new message" : fresh.length + " new messages");
    head();
    draw();
  } catch {
    /* the next refresh tries again */
  }
}

function rowMenu(e, it, i) {
  e.preventDefault();
  if (!S.selected.has(rowKey(it))) {
    S.selected = new Set([rowKey(it)]);
    draw();
  }
  emit("row-menu", { x: e.clientX, y: e.clientY, it });
}

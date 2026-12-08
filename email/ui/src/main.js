// Mail for the UC-1: three panes like Apple Mail. Accounts and folders on
// the left, the message list in the middle, the message on the right.

import { h, icon, clear, closeLayer, isMod, toast } from "./dom.js";
import { S, on, emit, applyState, pref, isLocal, rolePath } from "./state.js";
import { mountSidebar, loadFolders, setUnread } from "./sidebar.js";
import { mountList, reload, refreshTop, next, prev, focusSearch } from "./list.js";
import { mountReader, compose, archive, del, flag, toggleRead, junk, moveMenu, savePopover, markAllRead } from "./reader.js";
import { openCompose } from "./compose.js";
import { openSettings, openAddAccount } from "./accounts.js";
import * as api from "./api.js";

const REFRESH_MS = 60000;

function boot() {
  try {
    applyState(JSON.parse(document.body.dataset.boot));
  } catch {
    toast("Mail could not start. Reload the page.", { error: true });
    return;
  }
  const app = document.getElementById("app");
  const side = h("nav.pane.sidebar", { "aria-label": "Mailboxes" });
  const list = h("section.pane.list", { "aria-label": "Message list" });
  const reader = h("section.pane.reader", { "aria-label": "Message" });
  const grip1 = h("div.grip", { role: "separator", "aria-orientation": "vertical", "aria-label": "Resize the sidebar", tabindex: "0" });
  const grip2 = h("div.grip", { role: "separator", "aria-orientation": "vertical", "aria-label": "Resize the message list", tabindex: "0" });
  // With no account yet there is nothing to list: a toolbar and an empty
  // screen take the place of the message panes.
  const addBtn = () => h("button", { type: "button", on: { click: () => emit("add-account") } }, "Add account");
  const first = h("section.pane.first", { "aria-label": "No accounts" },
    h("div.first-bar",
      h("button.quiet", { type: "button", on: { click: () => emit("settings") } }, icon("gear"), "Settings"),
      h("button", { type: "button", on: { click: () => emit("add-account") } }, icon("plus"), "Add account")),
    h("div.first-blank", icon("envelope"), h("p", "No mail accounts here yet."), addBtn()));
  const fresh = () => app.classList.toggle("fresh", !S.accounts.length);
  clear(app, side, grip1, list, grip2, reader, first);
  fresh();
  on("accounts", fresh);
  app.removeAttribute("aria-busy");
  const widths = pref("widths") || {};
  if (widths.side) app.style.setProperty("--side-w", widths.side + "px");
  if (widths.list) app.style.setProperty("--list-w", widths.list + "px");
  resizer(grip1, "--side-w", "side", 180, 360);
  resizer(grip2, "--list-w", "list", 260, 640);

  mountSidebar(side);
  mountList(list);
  mountReader(reader);

  on("view", (v) => {
    S.view = v;
    app.dataset.view = v;
  });
  app.dataset.view = "list";
  on("compose", (o) => openCompose(o || {}));
  on("settings", (o) => openSettings(o || {}));
  on("add-account", () => openAddAccount());
  on("mark-all-read", markAllRead);
  on("sent", ({ acct }) => {
    if (S.sel.acct === acct && (S.sel.folder === "local:outbox" || S.sel.folder === rolePath(acct, "sent"))) reload(true);
  });
  on("folders", (acct) => {
    // The first folder load of the first account opens its Inbox.
    if (!S.sel.folder && acct === S.accounts[0]?.id) {
      const inbox = rolePath(acct, "inbox");
      if (inbox) emit("open-folder", { acct, folder: inbox });
    }
  });

  for (const a of S.accounts) if (!S.collapsed.has(a.id)) loadFolders(a.id);
  document.addEventListener("keydown", keys);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(); });
  schedule();
}

function resizer(grip, prop, key, min, max) {
  const app = grip.parentElement;
  const set = (w) => {
    w = Math.max(min, Math.min(max, w));
    app.style.setProperty(prop, w + "px");
    const widths = pref("widths") || {};
    widths[key] = w;
    pref("widths", widths);
  };
  grip.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const pane = grip.previousElementSibling;
    const start = e.clientX, w0 = pane.getBoundingClientRect().width;
    grip.setPointerCapture(e.pointerId);
    const move = (ev) => set(w0 + ev.clientX - start);
    const up = () => { grip.removeEventListener("pointermove", move); grip.removeEventListener("pointerup", up); };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
  });
  grip.addEventListener("keydown", (e) => {
    const w = grip.previousElementSibling.getBoundingClientRect().width;
    if (e.key === "ArrowLeft") set(w - 16);
    if (e.key === "ArrowRight") set(w + 16);
  });
}

// Refresh: while the page is visible, ask about the open folder and the
// inbox about once a minute. Nothing runs while the page is hidden.
let timer = null, last = {};
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    if (document.visibilityState === "visible") await refresh();
    schedule();
  }, REFRESH_MS);
}

async function refresh() {
  const acct = S.sel.acct;
  if (!acct) return;
  const inbox = rolePath(acct, "inbox");
  const paths = [...new Set([inbox, isLocal(S.sel.folder) ? "" : S.sel.folder].filter(Boolean))];
  if (!paths.length) return;
  try {
    const res = await api.get("api/status", { acct, path: paths });
    for (const f of res.folders) {
      setUnread(acct, f.path, f.unread, f.total);
      const k = acct + "\u0000" + f.path;
      if (f.path === S.sel.folder && last[k] && last[k] !== f.uidNext + ":" + f.total) refreshTop();
      last[k] = f.uidNext + ":" + f.total;
    }
    const fo = S.folders[acct];
    if (fo && fo.outbox !== res.outbox) { fo.outbox = res.outbox; emit("folders", acct); }
  } catch {
    /* offline: try again next time */
  }
}

function typing(e) {
  const t = e.target;
  return t.closest?.("input, textarea, select, [contenteditable=true], dialog");
}

function keys(e) {
  if (e.key === "Escape") closeLayer();
  if (isMod(e) && e.key === ",") { e.preventDefault(); openSettings(); return; }
  if (typing(e) || e.altKey || isMod(e)) return;
  const k = e.key;
  const act = {
    n: () => openCompose({ mode: "new" }),
    c: () => openCompose({ mode: "new" }),
    r: () => compose("reply"),
    R: () => reload(),
    a: () => compose("replyall"),
    f: () => compose("forward"),
    e: archive,
    j: junk,
    Delete: del,
    Backspace: del,
    "#": del,
    s: () => flag(),
    S: () => savePopover(document.querySelector(".reader-bar .save")),
    u: () => toggleRead(),
    m: () => moveMenu(document.querySelector('.reader-bar [aria-label="Move to"]')),
    "/": focusSearch,
    ArrowDown: next,
    ArrowUp: prev,
  }[k];
  if (act) {
    e.preventDefault();
    act();
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
else boot();

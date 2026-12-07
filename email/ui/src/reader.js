// The reading pane and the actions on messages.

import { h, icon, clear, iconButton, popover, menu, toast, confirmSheet, sheet, closeLayer } from "./dom.js";
import { S, emit, on, acctById, rowKey, isLocal, folderRole, rolePath } from "./state.js";
import { formatSize, initials, colorFor, flattenFolders } from "./logic.js";
import { selection, removeRows, updateRows } from "./list.js";
import { bumpUnread, loadFolders } from "./sidebar.js";
import * as api from "./api.js";

let root, toolbar, content, cur = null, gen = 0;
// Messages whose remote images the person allowed in this session.
const allowImages = new Set();

export function mountReader(el) {
  root = el;
  toolbar = h("div.reader-bar", { role: "toolbar", "aria-label": "Message actions" });
  content = h("div.reader-content");
  clear(root, toolbar, content);
  on("show-message", show);
  on("row-menu", rowMenu);
  on("focus-reader", () => content.querySelector("iframe")?.focus());
  show(null);
}

function bar() {
  const it = cur?.item;
  const local = isLocal(S.sel.folder);
  const outbox = S.sel.folder === "local:outbox";
  const saved = S.sel.folder === "local:saved";
  const v = cur?.view;
  const group = (...b) => h("div.tool-group", b);
  const items = [
    h("button.tool.back", { type: "button", "aria-label": "Back to the list", title: "Back", on: { click: () => emit("view", "list") } }, icon("chevronLeft")),
  ];
  if (it && outbox) {
    items.push(group(
      h("button.quiet.small", { type: "button", on: { click: () => retry(it) } }, icon("refresh"), "Send again"),
      h("button.quiet.small", { type: "button", on: { click: () => emit("compose", { mode: "edit", src: "outbox", id: it.id }) } }, icon("compose"), "Edit"),
      iconButton("trash", "Delete from the Outbox", () => deleteOutbox(it), "Delete")));
  } else if (it) {
    items.push(group(
      iconButton("reply", "Reply", () => compose("reply"), "R"),
      iconButton("replyAll", "Reply all", () => compose("replyall"), "A"),
      iconButton("forward", "Forward", () => compose("forward"), "F")));
    if (!local) {
      items.push(group(
        iconButton("archive", "Archive", () => archive(), "E"),
        iconButton("trash", "Move to Trash", () => del(), "Delete"),
        iconButton("junk", folderRole(S.sel.acct, S.sel.folder) === "junk" ? "Not junk" : "Junk", () => junk(), "J")),
      group(
        h("button.tool", { type: "button", title: "Move to… (M)", "aria-label": "Move to", on: { click: (e) => moveMenu(e.currentTarget) } }, icon("move")),
        iconButton(v?.flagged ? "flagFill" : "flag", v?.flagged ? "Unflag" : "Flag", () => flag(), "S"),
        iconButton(v && !v.seen ? "envelopeOpen" : "unread", v && !v.seen ? "Mark as read" : "Mark as unread", () => toggleRead(), "U")),
      group(h("button.tool.save", { type: "button", title: "Save on this UC-1 (Shift+S)", "aria-label": "Save on this UC-1", on: { click: (e) => savePopover(e.currentTarget) } }, icon("save"), h("span.tool-label", "Save"))));
    } else if (saved) {
      items.push(group(iconButton("trash", "Delete saved copy", () => deleteSaved(it), "Delete")));
    }
    items.push(h("span.grow"), h("button.tool", { type: "button", title: "More", "aria-label": "More actions", on: { click: (e) => moreMenu(e.currentTarget) } }, icon("more")));
  }
  clear(toolbar, items);
}

async function show(it) {
  const my = ++gen;
  cur = it ? { item: it, view: null } : null;
  bar();
  if (!it) {
    clear(content, h("div.reader-empty", icon("envelope"), h("p", S.list?.items?.length ? "Choose a message to read it." : "No message selected.")));
    return;
  }
  clear(content, h("div.reader-loading", h("span.spin"), "Opening…"));
  const params = srcParams(it);
  try {
    const res = await api.get("api/message", params);
    if (my !== gen) return;
    cur.view = res.message;
    cur.saved = res.saved;
    if (!it.seen && res.message.seen && !isLocal(S.sel.folder)) {
      it.seen = true;
      updateRows(new Set([rowKey(it)]), { seen: true });
      bumpUnread(S.sel.acct, it.folder || S.sel.folder, -1);
    }
    render();
  } catch (e) {
    if (my !== gen) return;
    clear(content, h("div.reader-empty.err", icon("warn"), h("p", e.message), h("button.quiet", { type: "button", on: { click: () => show(it) } }, "Try again")));
  }
}

function srcParams(it, extra = {}) {
  if (S.sel.folder === "local:outbox") return { acct: S.sel.acct, src: "outbox", id: it.id, ...extra };
  if (S.sel.folder === "local:saved") return { acct: S.sel.acct, src: "saved", id: it.id, ...extra };
  return { acct: S.sel.acct, folder: it.folder || S.sel.folder, uid: it.uid, ...extra };
}

function addrList(list) {
  return (list || []).map((a, i) => [i ? ", " : "", h("span.addr", { title: a.a }, a.n || a.a)]);
}

function render(opts = {}) {
  const v = cur.view;
  const it = cur.item;
  bar();
  const from = v.from?.[0] || {};
  const key = rowKey(it);
  const images = allowImages.has(key) || S.settings.remoteImages;
  const plain = opts.plain ?? cur.plain ?? false;
  cur.plain = plain;
  const showHeaders = cur.headers;
  const date = v.date ? new Date(v.date) : null;
  const head = h("div.msg-head",
    h("div.avatar", { style: { background: colorFor(from.a) }, "aria-hidden": "true" }, initials(from.n, from.a)),
    h("div.msg-meta",
      h("div.msg-from", h("strong", from.n || from.a || "Unknown sender"), from.n ? h("span.muted", " <" + from.a + ">") : null),
      h("div.msg-subject", v.subject || "(No subject)"),
      v.to?.length ? h("div.msg-line", h("span.muted", "To: "), addrList(v.to)) : null,
      v.cc?.length ? h("div.msg-line", h("span.muted", "Cc: "), addrList(v.cc)) : null,
      v.bcc?.length ? h("div.msg-line", h("span.muted", "Bcc: "), addrList(v.bcc)) : null,
      v.replyTo?.length && v.replyTo[0].a !== from.a ? h("div.msg-line", h("span.muted", "Reply to: "), addrList(v.replyTo)) : null),
    h("div.msg-date", date ? date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "",
      v.flagged ? h("div", icon("flagFill", "flagged")) : null));
  const notes = [];
  if (S.sel.folder === "local:saved" && cur.saved) {
    const m = cur.saved;
    notes.push(h("div.banner.info", icon("saved"), h("span", "Saved on this UC-1 " + new Date(m.savedAt).toLocaleDateString(undefined, { dateStyle: "medium" }) + (m.attachments ? ", with attachments" : ", without attachments") + (m.media ? " and pictures" : "") + ". Readable offline.")));
  }
  if (S.sel.folder === "local:outbox" && it.error) {
    notes.push(h("div.banner.warn", icon("warn"), h("span", "Not sent: " + it.error), h("button.quiet.small", { type: "button", on: { click: () => retry(it) } }, "Send again")));
  }
  if (v.remote && !images && !plain && S.sel.folder !== "local:saved") {
    notes.push(h("div.banner", icon("image"), h("span", "Remote pictures are blocked so the sender cannot see when and where you read this."),
      h("button.quiet.small", { type: "button", on: { click: () => { allowImages.add(key); render(); } } }, "Load images")));
  }
  if (v.truncated) notes.push(h("div.banner.warn", icon("info"), h("span", "This message is very long; only its beginning is shown. Download it to read all of it.")));
  if (v.hasHtml && v.hasText) {
    notes.push(h("div.view-toggle", h("div.seg.small", { role: "radiogroup", "aria-label": "Show as" },
      h("button" + (!plain ? ".on" : ""), { type: "button", role: "radio", "aria-checked": String(!plain), on: { click: () => render({ plain: false }) } }, "Formatted"),
      h("button" + (plain ? ".on" : ""), { type: "button", role: "radio", "aria-checked": String(plain), on: { click: () => render({ plain: true }) } }, "Plain text"))));
  }
  const atts = (v.attachments || []).filter((a) => !a.inline);
  const attEl = atts.length ? h("div.atts", { "aria-label": "Attachments" }, atts.map((a) =>
    h("a.att", { href: api.url("api/part", srcParams(it, { part: a.part })), download: a.name, title: "Download " + a.name },
      icon(a.type.startsWith("image/") ? "image" : "clip"), h("span.att-name", a.name), h("span.att-size", formatSize(a.size)), icon("download", "dl")))) : null;
  const hdrBox = showHeaders ? h("pre.raw-headers", { tabindex: "0", "aria-label": "All headers" }, cur.rawHeaders || "Loading…") : null;
  // The frame never runs scripts (no allow-scripts here, and the body's own
  // CSP has "sandbox" without allow-same-origin and no script-src), so the
  // mail document always gets an opaque origin from its response headers.
  const frame = h("iframe.msg-body", {
    title: "Message text", sandbox: "allow-same-origin allow-popups allow-popups-to-escape-sandbox", referrerpolicy: "no-referrer",
    src: api.url("api/body", srcParams(it, { images: images ? 1 : "", plain: plain ? 1 : "" })),
  });
  clear(content, h("article.msg", head, notes, attEl, hdrBox), frame);
}

// ---- actions ------------------------------------------------------------------

function targets() {
  const sel = selection();
  return { items: sel, keys: new Set(sel.map(rowKey)), uids: sel.map((x) => x.uid).filter(Boolean) };
}

// byFolder groups rows (account-wide search spans folders).
function byFolder(items) {
  const m = new Map();
  for (const it of items) {
    const f = it.folder || S.sel.folder;
    if (!m.has(f)) m.set(f, []);
    m.get(f).push(it.uid);
  }
  return m;
}

async function each(items, fn) {
  for (const [folder, uids] of byFolder(items)) await fn(folder, uids);
}

export function compose(mode) {
  const it = cur?.item || selection()[0];
  if (!it) return;
  if (S.sel.folder === "local:outbox") return;
  const src = S.sel.folder === "local:saved" ? { src: "saved", id: it.id } : { folder: it.folder || S.sel.folder, uid: it.uid };
  emit("compose", { mode, ...src });
}

export async function flag(force) {
  const { items, keys } = targets();
  if (!items.length || isLocal(S.sel.folder)) return;
  const on = force ?? !items.every((x) => x.flagged);
  try {
    await each(items, (folder, uids) => api.post("api/flags", { acct: S.sel.acct, folder, uids, [on ? "add" : "remove"]: ["flagged"] }));
    updateRows(keys, { flagged: on });
    if (cur?.view && keys.has(rowKey(cur.item))) { cur.view.flagged = on; bar(); }
  } catch (e) { toast(e.message, { error: true }); }
}

export async function toggleRead(force) {
  const { items, keys } = targets();
  if (!items.length || isLocal(S.sel.folder)) return;
  const seen = force ?? !items.every((x) => x.seen);
  try {
    await each(items, (folder, uids) => api.post("api/flags", { acct: S.sel.acct, folder, uids, [seen ? "add" : "remove"]: ["seen"] }));
    const changed = items.filter((x) => x.seen !== seen).length;
    updateRows(keys, { seen });
    bumpUnread(S.sel.acct, S.sel.folder, seen ? -changed : changed);
    if (cur?.view && keys.has(rowKey(cur.item))) { cur.view.seen = seen; bar(); }
  } catch (e) { toast(e.message, { error: true }); }
}

async function moveTo(body, label) {
  const { items, keys } = targets();
  if (!items.length || isLocal(S.sel.folder)) return;
  try {
    let note = "", to = "";
    await each(items, async (folder, uids) => {
      const res = await api.post("api/move", { acct: S.sel.acct, folder, uids, ...body });
      note = res.note || note;
      to = res.to;
    });
    const unread = items.filter((x) => !x.seen).length;
    if (unread) bumpUnread(S.sel.acct, S.sel.folder, -unread);
    removeRows(keys);
    toast((items.length === 1 ? "Moved to " : items.length + " messages moved to ") + (label || to) + "." + (note ? " " + note : ""));
    if (note) loadFolders(S.sel.acct, true);
  } catch (e) { toast(e.message, { error: true }); }
}

export const archive = () => moveTo({ role: "archive" }, "Archive");

export function junk() {
  if (folderRole(S.sel.acct, S.sel.folder) === "junk") return moveTo({ role: "inbox" }, "Inbox");
  return moveTo({ role: "junk" }, "Junk");
}

export async function del() {
  const { items, keys } = targets();
  if (!items.length) return;
  if (S.sel.folder === "local:outbox") return deleteOutbox(items[0]);
  if (S.sel.folder === "local:saved") return deleteSaved(items[0]);
  try {
    let permanent = false;
    const run = async (perm) => {
      await each(items, (folder, uids) => api.post("api/delete", { acct: S.sel.acct, folder, uids, permanent: perm }));
    };
    try {
      await run(false);
    } catch (e) {
      if (!e.data?.confirm) throw e;
      const n = items.length;
      const ok = await confirmSheet(n === 1 ? "Delete this message for good?" : `Delete ${n} messages for good?`,
        "They are already in Trash (or this account has no Trash folder). Deleting them again removes them from the server; this cannot be undone.", "Delete", { danger: true });
      if (!ok) return;
      await run(true);
      permanent = true;
    }
    const unread = items.filter((x) => !x.seen).length;
    if (unread) bumpUnread(S.sel.acct, S.sel.folder, -unread);
    removeRows(keys);
    toast(permanent ? "Deleted for good." : items.length === 1 ? "Moved to Trash." : items.length + " messages moved to Trash.");
  } catch (e) { toast(e.message, { error: true }); }
}

export function moveMenu(anchor) {
  if (isLocal(S.sel.folder) || !selection().length) return;
  const folders = flattenFolders(S.folders[S.sel.acct]?.tree).filter((f) => !f.noselect && f.path !== S.sel.folder);
  const filter = h("input", { type: "search", placeholder: "Find a folder", "aria-label": "Find a folder" });
  const list = h("div.pick-list", { role: "listbox" });
  const draw = () => {
    const q = filter.value.toLowerCase();
    clear(list, folders.filter((f) => !q || f.path.toLowerCase().includes(q)).map((f) =>
      h("button.pick", { type: "button", role: "option", style: { paddingLeft: 10 + (q ? 0 : f.depth * 14) + "px" }, on: { click: () => { closeLayer(); moveTo({ to: f.path }, f.name); } } },
        icon(({ inbox: "inbox", drafts: "drafts", sent: "sent", archive: "archive", junk: "junk", trash: "trash" })[f.role] || "folder"), q ? f.path : f.name)));
  };
  filter.addEventListener("input", draw);
  filter.addEventListener("keydown", (e) => { if (e.key === "Enter") list.querySelector("button")?.click(); });
  draw();
  popover(anchor, [h("div.pop-title", "Move to"), filter, list], { cls: "move-pop" });
}

export function savePopover(anchor) {
  const it = cur?.item || selection()[0];
  if (!it || isLocal(S.sel.folder)) return;
  const att = h("input", { type: "checkbox", id: "save-att", checked: true });
  const media = h("input", { type: "checkbox", id: "save-media" });
  const btn = h("button", { type: "submit" }, "Save");
  const form = h("form.save-form", {
    on: {
      submit: async (e) => {
        e.preventDefault();
        btn.disabled = true;
        btn.textContent = "Saving…";
        try {
          await api.post("api/save", { acct: S.sel.acct, folder: it.folder || S.sel.folder, uid: it.uid, attachments: att.checked, media: media.checked });
          closeLayer();
          const f = S.folders[S.sel.acct];
          if (f) { f.saved = (f.saved || 0) + 1; emit("folders", S.sel.acct); }
          toast("Saved on this UC-1. Find it under Saved.");
        } catch (err) {
          btn.disabled = false;
          btn.textContent = "Save";
          toast(err.message, { error: true });
        }
      },
    },
  },
  h("div.pop-title", "Save on this UC-1"),
  h("p.small.muted", "Keeps a copy you can read offline, even after it is deleted from the server."),
  h("label.check", att, h("span", "Also save attachments")),
  h("label.check", media, h("span", "Also save images and media"), h("span.hint", "Inline pictures, and remote pictures downloaded once.")),
  h("div.pop-actions", h("button.quiet", { type: "button", on: { click: closeLayer } }, "Cancel"), btn));
  popover(anchor, form, { align: "end" });
}

function moreMenu(anchor) {
  const it = cur?.item;
  if (!it) return;
  menu([
    { label: cur.headers ? "Hide all headers" : "Show all headers", icon: "headers", action: toggleHeaders },
    cur.view?.hasHtml && cur.view?.hasText ? { label: cur.plain ? "Show formatted" : "Show plain text", icon: "text", action: () => render({ plain: !cur.plain }) } : null,
    { label: "Download as .eml", icon: "download", action: () => { location.href = api.url("api/raw", srcParams(it)); } },
    !isLocal(S.sel.folder) ? { label: "Move to…", icon: "move", key: "M", action: () => moveMenu(anchor) } : null,
    !isLocal(S.sel.folder) ? { label: "Save on this UC-1…", icon: "save", action: () => savePopover(anchor) } : null,
  ], anchor);
}

async function toggleHeaders() {
  cur.headers = !cur.headers;
  if (cur.headers && !cur.rawHeaders) {
    render();
    try {
      cur.rawHeaders = (await api.get("api/headers", srcParams(cur.item))).headers;
    } catch (e) {
      cur.rawHeaders = e.message;
    }
  }
  render();
}

async function retry(it) {
  toast("Sending…", { ms: 1500 });
  try {
    const res = await api.post("api/outbox/retry", { acct: S.sel.acct, id: it.id });
    if (res.status === "sent") {
      removeRows(new Set([rowKey(it)]));
      toast("Sent." + (res.warning ? " " + res.warning : ""));
      const f = S.folders[S.sel.acct];
      if (f) { f.outbox = Math.max(0, f.outbox - 1); emit("folders", S.sel.acct); }
    } else {
      it.error = res.error;
      it.preview = "Not sent: " + res.error;
      show(it);
      toast("Still not sent: " + res.error, { error: true });
    }
  } catch (e) { toast(e.message, { error: true }); }
}

async function deleteOutbox(it) {
  if (!(await confirmSheet("Delete this unsent message?", "It is removed from the Outbox on this UC-1 and will not be sent.", "Delete", { danger: true }))) return;
  try {
    await api.post("api/outbox/delete", { acct: S.sel.acct, id: it.id });
    removeRows(new Set([rowKey(it)]));
    const f = S.folders[S.sel.acct];
    if (f) { f.outbox = Math.max(0, f.outbox - 1); emit("folders", S.sel.acct); }
  } catch (e) { toast(e.message, { error: true }); }
}

async function deleteSaved(it) {
  if (!(await confirmSheet("Delete this saved copy?", "The copy on this UC-1 is removed. The message on the server, if it is still there, is not touched.", "Delete", { danger: true }))) return;
  try {
    await api.post("api/saved/delete", { acct: S.sel.acct, id: it.id });
    removeRows(new Set([rowKey(it)]));
    const f = S.folders[S.sel.acct];
    if (f) { f.saved = Math.max(0, f.saved - 1); emit("folders", S.sel.acct); }
  } catch (e) { toast(e.message, { error: true }); }
}

function rowMenu({ x, y, it }) {
  const local = isLocal(S.sel.folder);
  const sel = selection();
  const many = sel.length > 1;
  if (S.sel.folder === "local:outbox") {
    return menu([
      { label: "Send again", icon: "refresh", action: () => retry(it) },
      { label: "Edit", icon: "compose", action: () => emit("compose", { mode: "edit", src: "outbox", id: it.id }) },
      "-",
      { label: "Delete", icon: "trash", danger: true, action: () => deleteOutbox(it) },
    ], { x, y });
  }
  const anchor = document.querySelector(".reader-bar .save") || document.querySelector(".reader-bar");
  menu([
    !many ? { label: "Reply", icon: "reply", key: "R", action: () => { open1(it); compose("reply"); } } : null,
    !many ? { label: "Reply all", icon: "replyAll", key: "A", action: () => { open1(it); compose("replyall"); } } : null,
    !many ? { label: "Forward", icon: "forward", key: "F", action: () => { open1(it); compose("forward"); } } : null,
    !local ? "-" : null,
    !local ? { label: sel.every((s) => s.seen) ? "Mark as unread" : "Mark as read", icon: "envelopeOpen", key: "U", action: () => toggleRead() } : null,
    !local ? { label: sel.every((s) => s.flagged) ? "Unflag" : "Flag", icon: "flag", key: "S", action: () => flag() } : null,
    !local ? { label: "Move to…", icon: "move", key: "M", action: () => moveMenu(anchor) } : null,
    !local ? { label: "Archive", icon: "archive", key: "E", action: archive } : null,
    !local ? { label: folderRole(S.sel.acct, S.sel.folder) === "junk" ? "Not junk" : "Mark as junk", icon: "junk", key: "J", action: junk } : null,
    !local && !many ? { label: "Save on this UC-1…", icon: "save", action: () => { open1(it); setTimeout(() => savePopover(document.querySelector(".reader-bar .save") || anchor), 50); } } : null,
    "-",
    { label: local ? "Delete saved copy" : "Delete", icon: "trash", danger: true, key: "Delete", action: del },
  ], { x, y });
}

function open1(it) {
  if (rowKey(it) !== S.focusKey) {
    S.focusKey = rowKey(it);
    show(it);
  }
}

export async function markAllRead({ acct, folder }) {
  try {
    await api.post("api/flags", { acct, folder, all: true, uids: [], add: ["seen"] });
    if (S.sel.acct === acct && S.sel.folder === folder && S.list) updateRows(new Set(S.list.items.map(rowKey)), { seen: true });
    loadFolders(acct, true);
  } catch (e) { toast(e.message, { error: true }); }
}

export function current() {
  return cur;
}

export { rolePath, acctById, sheet };

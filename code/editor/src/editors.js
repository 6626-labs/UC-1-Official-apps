// The editor group: tabs, the editor area, breadcrumbs, saving and the
// per-project session (which files were open).
import { EditorView } from "@codemirror/view";
import { h, icon, iconButton, basename, dirname, debounce } from "./dom.js";
import { api, ApiError, q, rawURL, downloadURL } from "./api.js";
import { app, emit, rel } from "./state.js";
import { settings, store, onSettings } from "./settings.js";
import { createEditor, detectIndent, comps, indentExt, applySetting, openFind, viewerExtensions } from "./editor.js";
import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { languageFor, languageExt, IMAGE_RE } from "./langs.js";
import { fileIconSVG } from "./icons.js";
import { contextMenu, menuFrom, dialog, toast } from "./ui.js";
import { run } from "./commands.js";

export const ed = { tabs: [], active: null };
let ui = {};
let welcome = () => h("div");
let pages = {};

// fileIconEl is the icon shown before a file name.
export function fileIconEl(name) {
  return h("span", { class: "fic" }, fileIconSVG(name));
}

export function initEditors(area, { welcomePage, settingsPage, shortcutsPage }) {
  welcome = welcomePage;
  pages = { settings: settingsPage, shortcuts: shortcutsPage };
  ui.tabs = h("div", { class: "tabs", role: "tablist", ondragover: tabDragOver, ondrop: tabDrop, ondragleave: () => ui.tabs.classList.remove("dropend") });
  ui.actions = h("div", { class: "tabacts" },
    iconButton("more", "More Actions…", (e) => menuFrom(e.currentTarget, [
      { label: "Close All", key: "Alt+Shift+w", run: () => closeTabs(ed.tabs) },
      { label: "Close Saved", run: () => closeTabs(ed.tabs.filter((t) => !t.dirty)) },
      "-",
      { label: (settings.wordWrap ? "✓ " : "") + "Word Wrap", key: "Alt+z", run: () => run("editor.wrap") },
    ])));
  ui.tabrow = h("div", { class: "tabrow" }, ui.tabs, ui.actions);
  ui.crumbs = h("div", { class: "crumbs" });
  ui.host = h("div", { class: "host" });
  area.replaceChildren(ui.tabrow, ui.crumbs, ui.host);
  onSettings((key, value) => {
    applySetting(textViews(), key, value);
    if (key === "fontSize") document.documentElement.style.setProperty("--ed-font-size", value + "px");
    if (key === "tabSize" || key === "insertSpaces" || key === "detectIndentation") {
      for (const t of ed.tabs) if (t.kind === "text" && !t.indentSet) setIndent(t, initialIndent(t.view.state.doc.toString()), true);
    }
  });
  document.documentElement.style.setProperty("--ed-font-size", settings.fontSize + "px");
  render();
}

const textViews = () => ed.tabs.filter((t) => t.kind === "text").map((t) => t.view);
export const activeText = () => (ed.active && ed.active.kind === "text" ? ed.active : null);
export const activeView = () => activeText()?.view || null;

function initialIndent(doc) {
  const d = settings.detectIndentation ? detectIndent(doc) : null;
  return d || { spaces: settings.insertSpaces, size: settings.tabSize };
}

// ---- opening ------------------------------------------------------------------------

// openFile opens path in a tab. preview tabs (single click) are replaced by
// the next preview; editing or double-clicking keeps them.
export async function openFile(path, { preview = false, focus = true, line, col, re } = {}) {
  let tab = ed.tabs.find((t) => t.path === path);
  if (tab) {
    if (!preview) tab.preview = false;
  } else {
    tab = await loadTab(path);
    if (!tab) return null;
    tab.preview = preview;
    const old = ed.tabs.find((t) => t.preview && !t.dirty && t !== tab);
    if (preview && old) {
      ed.tabs.splice(ed.tabs.indexOf(old), 1, tab);
      destroy(old);
    } else {
      const i = ed.active ? ed.tabs.indexOf(ed.active) + 1 : ed.tabs.length;
      ed.tabs.splice(i, 0, tab);
    }
    remember(path);
  }
  activate(tab, { focus });
  if (tab.kind === "text" && line) goTo(tab.view, line, col, re);
  saveSession();
  return tab;
}

async function loadTab(path) {
  const base = { id: Math.random().toString(36).slice(2), path };
  if (IMAGE_RE.test(path)) return { ...base, kind: "image" };
  let file;
  try {
    file = await api("GET", "file?" + q({ path }));
  } catch (e) {
    if (e.status === 415) return { ...base, kind: "binary" };
    if (e.status === 413) return { ...base, kind: "large" };
    toast(`Unable to open '${basename(path)}': ${e.message}`, "error");
    return null;
  }
  const eol = /\r\n/.test(file.content.slice(0, 100000)) ? "\r\n" : "\n";
  const lang = languageFor(path);
  const tab = { ...base, kind: "text", version: file.mtime, eol, savedEol: eol, lang, dirty: false };
  tab.indent = initialIndent(file.content);
  tab.view = createEditor({ doc: file.content, lang, indent: tab.indent, onUpdate: (u) => onUpdate(tab, u) });
  tab.savedDoc = tab.view.state.doc;
  tab.view.contentDOM.addEventListener("blur", () => { if (settings.autoSave === "onFocusChange" && tab.dirty) save(tab); });
  return tab;
}

const autoSave = new Map();
function onUpdate(tab, u) {
  if (u.docChanged) {
    const wasDirty = tab.dirty;
    tab.dirty = !u.state.doc.eq(tab.savedDoc) || tab.eol !== tab.savedEol;
    if (tab.preview && u.transactions.some((tr) => tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("undo"))) {
      tab.preview = false;
      renderTabs();
    }
    if (wasDirty !== tab.dirty) { renderTabs(); emit("tabs"); }
    if (settings.autoSave === "afterDelay" && tab.dirty) {
      clearTimeout(autoSave.get(tab));
      autoSave.set(tab, setTimeout(() => { if (tab.dirty) save(tab); }, 1000));
    }
  }
  if ((u.docChanged || u.selectionSet || u.focusChanged) && tab === ed.active) emit("status");
}

export function goTo(view, line, col, re) {
  const doc = view.state.doc;
  const l = doc.line(Math.max(1, Math.min(line, doc.lines)));
  let anchor = l.from + Math.max(0, Math.min((col || 1) - 1, l.length)), head = anchor;
  if (re) {
    re.lastIndex = 0;
    const m = re.exec(l.text);
    if (m) { anchor = l.from + m.index; head = anchor + m[0].length; }
  }
  view.dispatch({ selection: { anchor, head }, effects: EditorView.scrollIntoView(head, { y: "center" }) });
  view.focus();
}

// ---- activating & rendering ---------------------------------------------------------

export function activate(tab, { focus = true } = {}) {
  const prev = ed.active;
  if (prev && prev.kind === "text" && prev !== tab) {
    prev.scroll = prev.view.scrollDOM.scrollTop;
    if (settings.autoSave === "onFocusChange" && prev.dirty) save(prev);
  }
  ed.active = tab || null;
  render();
  if (tab && tab.kind === "text") {
    const v = tab.view;
    requestAnimationFrame(() => {
      if (tab.scroll !== undefined) v.scrollDOM.scrollTop = tab.scroll;
      v.requestMeasure();
      if (focus) v.focus();
    });
  }
  emit("active", tab);
  emit("status");
  saveSession();
}

function render() {
  renderTabs();
  renderCrumbs();
  const t = ed.active;
  let el;
  if (!t) el = welcome();
  else if (t.kind === "text") el = t.view.dom;
  else if (t.kind === "image") el = imagePane(t);
  else if (t.kind === "binary" || t.kind === "large") el = noticePane(t);
  else if (t.kind === "diff") el = diffPane(t);
  else el = t.el || (t.el = pages[t.kind]());
  if (ui.host.firstChild !== el) ui.host.replaceChildren(el);
  ui.tabrow.hidden = !ed.tabs.length;
  ui.crumbs.hidden = !t;
}

function imagePane(t) {
  if (t.el) return t.el;
  const info = h("div", { class: "imginfo" });
  const img = h("img", { src: rawURL(t.path) + "&v=" + Date.now(), alt: basename(t.path) });
  img.addEventListener("load", () => {
    info.textContent = `${img.naturalWidth} × ${img.naturalHeight}`;
    // An SVG with only a viewBox has no size of its own.
    if (!img.getBoundingClientRect().width) img.style.width = Math.max(img.naturalWidth, 256) + "px";
  });
  img.addEventListener("error", () => { info.textContent = "The image could not be shown."; });
  t.el = h("div", { class: "imgpane" }, h("div", { class: "imgwrap" }, img), info);
  return t.el;
}

function noticePane(t) {
  if (t.el) return t.el;
  const msg = t.kind === "large"
    ? "The file is not displayed in the editor because it is larger than 2 MB."
    : "The file is not displayed in the editor because it is either binary or uses an unsupported text encoding.";
  t.el = h("div", { class: "notice" }, h("p", {}, msg),
    h("button", { class: "btn primary", type: "button", onclick: () => download(t.path) }, "Download File"));
  return t.el;
}

export function download(path) {
  const a = h("a", { href: downloadURL(path), download: "" });
  document.body.append(a);
  a.click();
  a.remove();
}

function tabLabel(t) {
  if (t.kind === "diff") return t.label;
  if (t.kind === "settings") return "Settings";
  if (t.kind === "shortcuts") return "Keyboard Shortcuts";
  return basename(t.path);
}

function renderTabs() {
  const names = new Map();
  for (const t of ed.tabs) names.set(tabLabel(t), (names.get(tabLabel(t)) || 0) + 1);
  ui.tabs.replaceChildren(...ed.tabs.map((t) => {
    const label = tabLabel(t);
    const hint = t.path && names.get(label) > 1 ? basename(dirname(t.path)) || app.project : "";
    const el = h("div", {
      class: "tab" + (t === ed.active ? " on" : "") + (t.preview ? " preview" : "") + (t.dirty ? " dirty" : ""),
      role: "tab", "aria-selected": t === ed.active ? "true" : "false", title: t.path ? rel(t.path) + (t.dirty ? " • Unsaved" : "") : label,
      draggable: "true", tabindex: t === ed.active ? "0" : "-1",
      onmousedown: (e) => { if (e.button === 0) activate(t); },
      ondblclick: () => { if (t.preview) { t.preview = false; renderTabs(); } },
      onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); closeTab(t); } },
      oncontextmenu: (e) => { e.preventDefault(); tabMenu(t, e.clientX, e.clientY); },
      ondragstart: (e) => { e.dataTransfer.setData("application/x-uc1-tab", t.id); e.dataTransfer.effectAllowed = "move"; },
      onkeydown: (e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          const n = ed.tabs[(ed.tabs.indexOf(t) + (e.key === "ArrowRight" ? 1 : -1) + ed.tabs.length) % ed.tabs.length];
          activate(n, { focus: false });
          ui.tabs.querySelector(".tab.on")?.focus();
        }
      },
    },
    t.path ? fileIconEl(basename(t.path)) : h("span", { class: "fic plain" }, icon(t.kind === "settings" ? "gear" : "keyboard")),
    h("span", { class: "tl" }, label),
    hint ? h("span", { class: "td" }, hint) : null,
    h("button", { class: "tx", type: "button", title: "Close (Alt+W)", "aria-label": "Close", tabindex: "-1",
      onmousedown: (e) => e.stopPropagation(),
      onclick: (e) => { e.stopPropagation(); closeTab(t); } }, icon("dot", "d"), icon("close", "x")));
    el.dataset.id = t.id;
    return el;
  }));
  ui.tabs.querySelector(".tab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function tabDragOver(e) {
  if (!e.dataTransfer.types.includes("application/x-uc1-tab")) return;
  e.preventDefault();
  for (const el of ui.tabs.children) el.classList.remove("dropl");
  const over = e.target.closest(".tab");
  ui.tabs.classList.toggle("dropend", !over);
  if (over) over.classList.add("dropl");
}
function tabDrop(e) {
  const id = e.dataTransfer.getData("application/x-uc1-tab");
  ui.tabs.classList.remove("dropend");
  for (const el of ui.tabs.children) el.classList.remove("dropl");
  if (!id) return;
  e.preventDefault();
  const t = ed.tabs.find((x) => x.id === id);
  if (!t) return;
  const over = e.target.closest(".tab");
  ed.tabs.splice(ed.tabs.indexOf(t), 1);
  const i = over ? ed.tabs.findIndex((x) => x.id === over.dataset.id) : ed.tabs.length;
  ed.tabs.splice(i < 0 ? ed.tabs.length : i, 0, t);
  renderTabs();
  saveSession();
}

function tabMenu(t, x, y) {
  const i = ed.tabs.indexOf(t);
  contextMenu(x, y, [
    { label: "Close", key: "Alt+w", run: () => closeTab(t) },
    { label: "Close Others", run: () => closeTabs(ed.tabs.filter((o) => o !== t)), disabled: ed.tabs.length < 2 },
    { label: "Close to the Right", run: () => closeTabs(ed.tabs.slice(i + 1)), disabled: i === ed.tabs.length - 1 },
    { label: "Close Saved", run: () => closeTabs(ed.tabs.filter((o) => !o.dirty)) },
    { label: "Close All", key: "Alt+Shift+w", run: () => closeTabs(ed.tabs) },
    "-",
    { label: "Copy Path", run: () => copy(t.path), disabled: !t.path },
    { label: "Copy Relative Path", run: () => copy(rel(t.path)), disabled: !t.path },
    { label: "Reveal in Explorer View", run: () => run("explorer.reveal", t.path), disabled: !t.path },
    "-",
    { label: "Keep Open", run: () => { t.preview = false; renderTabs(); }, disabled: !t.preview },
  ]);
}

export function copy(text) {
  navigator.clipboard?.writeText(text).then(() => toast("Copied " + text), () => toast("The browser did not allow copying.", "error"));
}

function renderCrumbs() {
  const t = ed.active;
  if (!t) { ui.crumbs.replaceChildren(); return; }
  if (!t.path) { ui.crumbs.replaceChildren(h("span", { class: "cr" }, tabLabel(t))); return; }
  const parts = t.path.split("/");
  const items = [];
  parts.forEach((p, i) => {
    const full = parts.slice(0, i + 1).join("/");
    const last = i === parts.length - 1;
    if (i) items.push(icon("right", "crsep"));
    items.push(h("button", { class: "cr", type: "button", title: full, onclick: () => run("explorer.reveal", full) },
      last ? fileIconEl(p) : null, i === 0 ? icon("project", "crp") : null, p));
  });
  ui.crumbs.replaceChildren(...items);
}

// ---- closing --------------------------------------------------------------------------

function destroy(t) {
  if (t.kind === "text") t.view.destroy();
  if (t.kind === "diff") t.merge?.destroy();
  clearTimeout(autoSave.get(t));
}

// closeTab asks about unsaved changes. It returns false when cancelled.
export async function closeTab(t, { ask = true } = {}) {
  if (ask && t.dirty) {
    const choice = await dialog({
      kind: "warning",
      message: `Do you want to save the changes you made to ${basename(t.path)}?`,
      detail: "Your changes will be lost if you don't save them.",
      buttons: [{ label: "Save", value: "save", primary: true }, { label: "Don't Save", value: "discard" }, { label: "Cancel", value: null }],
    });
    if (!choice) return false;
    if (choice === "save" && !(await save(t))) return false;
  }
  const i = ed.tabs.indexOf(t);
  if (i < 0) return true;
  ed.tabs.splice(i, 1);
  destroy(t);
  if (ed.active === t) activate(ed.tabs[Math.min(i, ed.tabs.length - 1)] || null);
  else { renderTabs(); saveSession(); }
  emit("tabs");
  return true;
}

export async function closeTabs(list) {
  const dirty = list.filter((t) => t.dirty);
  if (dirty.length > 1) {
    const choice = await dialog({
      kind: "warning",
      message: `Do you want to save the changes to the following ${dirty.length} files?`,
      detail: dirty.map((t) => basename(t.path)).join("\n") + "\n\nYour changes will be lost if you don't save them.",
      buttons: [{ label: "Save All", value: "save", primary: true }, { label: "Don't Save", value: "discard" }, { label: "Cancel", value: null }],
    });
    if (!choice) return false;
    if (choice === "save") for (const t of dirty) if (!(await save(t))) return false;
    for (const t of [...list]) await closeTab(t, { ask: false });
    return true;
  }
  for (const t of [...list]) if (!(await closeTab(t))) return false;
  return true;
}

// ---- saving -------------------------------------------------------------------------------

function trimOnSave(view) {
  const doc = view.state.doc, changes = [];
  if (settings.trimTrailingWhitespace) {
    for (let i = 1; i <= doc.lines; i++) {
      const l = doc.line(i), m = /[ \t]+$/.exec(l.text);
      if (m) changes.push({ from: l.from + m.index, to: l.to });
    }
  }
  if (settings.insertFinalNewline && doc.length && doc.sliceString(doc.length - 1) !== "\n") changes.push({ from: doc.length, insert: "\n" });
  if (changes.length) view.dispatch({ changes, userEvent: "format" });
}

// save writes a tab to the UC-1. It resolves true when saved.
export async function save(t = activeText()) {
  if (!t || t.kind !== "text") return true;
  while (t.saving) await t.saving;
  trimOnSave(t.view);
  if (!t.dirty && !t.force) return true;
  for (;;) {
    const doc = t.view.state.doc, eol = t.eol;
    let res, err;
    t.saving = api("PUT", "file?" + q({ path: t.path }), { content: doc.sliceString(0, doc.length, eol), base: t.force ? "" : t.version })
      .then((r) => { res = r; }, (e) => { err = e; });
    await t.saving;
    t.saving = null;
    t.force = false;
    if (!err) {
      t.version = res.mtime;
      t.savedDoc = doc;
      t.savedEol = eol;
      t.dirty = !t.view.state.doc.eq(doc) || t.eol !== eol;
      renderTabs();
      emit("tabs");
      emit("saved", t.path);
      return true;
    }
    if (err instanceof ApiError && err.status === 409) {
      const choice = await dialog({
        kind: "warning",
        message: `Failed to save '${basename(t.path)}': The content of the file on the UC-1 is newer.`,
        detail: "It changed since you opened it, maybe in another window. Overwrite it with your version, or discard your changes and load the newer one.",
        buttons: [{ label: "Overwrite", value: "over", primary: true }, { label: "Discard My Changes", value: "revert" }, { label: "Cancel", value: null }],
      });
      if (choice === "over") { t.force = true; continue; }
      if (choice === "revert") { await revert(t); return true; }
      return false;
    }
    toast(`Failed to save '${basename(t.path)}': ${err.message}`, "error", [{ label: "Retry", run: () => save(t) }]);
    return false;
  }
}

export async function saveAll() {
  for (const t of ed.tabs) if (t.dirty) await save(t);
}

// revert reloads a tab from the UC-1, dropping unsaved changes.
export async function revert(t = activeText()) {
  if (!t || t.kind !== "text") return;
  let file;
  try { file = await api("GET", "file?" + q({ path: t.path })); }
  catch (e) { toast(`Unable to reload '${basename(t.path)}': ${e.message}`, "error"); return; }
  replaceDoc(t, file);
}

function replaceDoc(t, file) {
  const v = t.view;
  const sel = v.state.selection.main;
  const content = file.content;
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: content },
    selection: { anchor: Math.min(sel.anchor, content.length), head: Math.min(sel.head, content.length) },
  });
  t.version = file.mtime;
  t.eol = t.savedEol = /\r\n/.test(content.slice(0, 100000)) ? "\r\n" : "\n";
  t.savedDoc = v.state.doc;
  t.dirty = false;
  renderTabs();
  emit("tabs");
  emit("status");
}

// checkExternal reloads clean tabs whose file changed on the UC-1 (in
// another window, or by Replace All).
export async function checkExternal(paths) {
  for (const t of ed.tabs) {
    if (t.kind !== "text" || t.saving || (paths && !paths.includes(t.path))) continue;
    let st;
    try { st = await api("GET", "stat?" + q({ path: t.path })); } catch { continue; }
    if (!st.mtime || st.mtime === t.version) continue;
    if (t.dirty) continue; // the next save sees the conflict and asks
    try { replaceDoc(t, await api("GET", "file?" + q({ path: t.path }))); } catch { /* keep ours */ }
  }
}

// ---- language, indentation, line endings ---------------------------------------------------

export function setLanguage(t, id) {
  t.lang = id;
  t.view.dispatch({ effects: comps.lang.reconfigure(languageExt(id)) });
  emit("status");
}

export function setIndent(t, indent, auto) {
  t.indent = indent;
  if (!auto) t.indentSet = true;
  t.view.dispatch({ effects: comps.indent.reconfigure(indentExt(indent)) });
  emit("status");
}

export function setEol(t, eol) {
  t.eol = eol;
  t.dirty = !t.view.state.doc.eq(t.savedDoc) || t.eol !== t.savedEol;
  renderTabs();
  emit("status");
}

// ---- workspace changes (rename, delete) -------------------------------------------------------

export function retarget(from, to) {
  for (const t of ed.tabs) {
    if (t.path && (t.path === from || t.path.startsWith(from + "/"))) {
      t.path = to + t.path.slice(from.length);
      if (t.kind === "text") {
        const lang = languageFor(t.path);
        if (lang !== t.lang) setLanguage(t, lang);
      }
    }
  }
  render();
  saveSession();
}

export function closeDeleted(path) {
  for (const t of [...ed.tabs]) if (t.path && (t.path === path || t.path.startsWith(path + "/"))) closeTab(t, { ask: false });
}

// ---- diffs ---------------------------------------------------------------------------------------

// openDiff shows what changed in a file: the working tree against the
// staged copy, or the staged copy against the last commit (staged).
export async function openDiff(path, { staged = false, code = "M" } = {}) {
  const id = (staged ? "diff:index:" : "diff:wt:") + path;
  let t = ed.tabs.find((x) => x.id === id);
  if (!t) {
    const project = path.split("/")[0], relPath = path.slice(project.length + 1);
    const show = (ref) => api("GET", "git/show?" + q({ project, path: relPath, ref })).then((r) => r.content);
    let original, modified;
    try {
      if (staged) {
        original = await show("HEAD");
        modified = code === "D" ? "" : await show("INDEX");
      } else {
        original = code === "?" ? "" : await show("INDEX");
        modified = code === "D" ? "" : (await api("GET", "file?" + q({ path }))).content;
      }
    } catch (e) {
      if (e.status === 415 || e.status === 413) { openFile(path); return; }
      toast(`Unable to compare '${basename(path)}': ${e.message}`, "error");
      return;
    }
    t = { id, kind: "diff", path, staged, code, original, modified, preview: true,
      label: `${basename(path)} (${staged ? "Index" : code === "?" ? "Untracked" : "Working Tree"})` };
    const old = ed.tabs.find((x) => x.preview && !x.dirty);
    if (old) { ed.tabs.splice(ed.tabs.indexOf(old), 1, t); destroy(old); }
    else ed.tabs.splice(ed.active ? ed.tabs.indexOf(ed.active) + 1 : ed.tabs.length, 0, t);
  }
  activate(t);
}

function diffPane(t) {
  if (t.el) return t.el;
  const lang = languageFor(t.path);
  const host = h("div", { class: "diffhost" });
  const left = t.staged ? "HEAD" : "Index";
  const right = t.staged ? "Index" : "Working Tree";
  const bar = h("div", { class: "diffbar" },
    h("span", {}, `${left} ↔ ${right}`),
    h("span", { class: "grow" }),
    t.code === "D" ? null : h("button", { class: "btn", type: "button", onclick: () => openFile(t.path) }, "Open File"));
  if (t.original === t.modified) host.append(h("p", { class: "notice" }, "No changes in this file."));
  else if (host && innerWidth > 800) {
    t.merge = new MergeView({
      a: { doc: t.original, extensions: viewerExtensions(lang) },
      b: { doc: t.modified, extensions: viewerExtensions(lang) },
      parent: host, gutter: true, highlightChanges: true, collapseUnchanged: { margin: 3, minSize: 6 },
    });
  } else {
    // Narrow screens: one column with deletions shown inline.
    const view = new EditorView({ parent: host, state: EditorState.create({ doc: t.modified,
      extensions: [viewerExtensions(lang), unifiedMergeView({ original: t.original, mergeControls: false, collapseUnchanged: { margin: 3, minSize: 6 } })] }) });
    t.merge = view;
  }
  t.el = h("div", { class: "diffpane" }, bar, host);
  return t.el;
}

// ---- special pages ---------------------------------------------------------------------------

export function openPage(kind) {
  let t = ed.tabs.find((x) => x.kind === kind);
  if (!t) {
    t = { id: kind, kind };
    ed.tabs.splice(ed.active ? ed.tabs.indexOf(ed.active) + 1 : ed.tabs.length, 0, t);
  }
  activate(t);
}

// ---- session ----------------------------------------------------------------------------------

function remember(path) {
  const key = "recent:" + app.project;
  const list = store.get(key, []).filter((p) => p !== path);
  list.unshift(path);
  store.set(key, list.slice(0, 40));
}
export const recent = () => store.get("recent:" + app.project, []);

const saveSession = debounce(() => {
  if (!app.project) return;
  store.set("session:" + app.project, {
    open: ed.tabs.filter((t) => t.path && !t.preview && t.kind !== "diff").map((t) => t.path),
    active: ed.active?.kind === "diff" ? null : ed.active?.path || null,
  });
}, 300);

// switchProject closes every editor (asking about unsaved ones) and opens
// what was open in the new project last time.
export async function closeAllForSwitch() {
  saveSession.cancel();
  if (app.project) {
    store.set("session:" + app.project, {
      open: ed.tabs.filter((t) => t.path && !t.preview).map((t) => t.path),
      active: ed.active?.path || null,
    });
  }
  return closeTabs([...ed.tabs]);
}

export async function restoreSession() {
  const s = store.get("session:" + app.project, null);
  if (!s) { render(); emit("active", null); return; }
  for (const p of s.open || []) {
    const t = await loadTab(p);
    if (t) ed.tabs.push(t);
  }
  const act = ed.tabs.find((t) => t.path === s.active) || ed.tabs[ed.tabs.length - 1] || null;
  activate(act, { focus: false });
}

export function refreshWelcome() { if (!ed.active) render(); }

window.addEventListener("beforeunload", (e) => {
  if (ed.tabs.some((t) => t.dirty)) { e.preventDefault(); e.returnValue = ""; }
});
window.addEventListener("blur", () => {
  if (settings.autoSave === "onFocusChange") for (const t of ed.tabs) if (t.dirty) save(t);
});

export { openFind };

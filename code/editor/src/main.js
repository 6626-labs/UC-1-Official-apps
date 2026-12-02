// UC-1 Code: a small browser editor over files kept on the device.
// CodeMirror 6 does the editing; the UC-1 only stores and serves files.
import { EditorState, Compartment } from "@codemirror/state";
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
  drawSelection, dropCursor, rectangularSelection, crosshairCursor, highlightSpecialChars,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  indentOnInput, bracketMatching, foldGutter, foldKeymap, syntaxHighlighting,
  defaultHighlightStyle, StreamLanguage, indentUnit,
} from "@codemirror/language";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { oneDark } from "@codemirror/theme-one-dark";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { go } from "@codemirror/lang-go";
import { rust } from "@codemirror/lang-rust";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { yaml } from "@codemirror/lang-yaml";
import { cpp } from "@codemirror/lang-cpp";
import { java } from "@codemirror/lang-java";
import { sql } from "@codemirror/lang-sql";
import { xml } from "@codemirror/lang-xml";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { lua } from "@codemirror/legacy-modes/mode/lua";
import { ruby } from "@codemirror/legacy-modes/mode/ruby";
import { properties } from "@codemirror/legacy-modes/mode/properties";
import { diff } from "@codemirror/legacy-modes/mode/diff";

const $ = (sel, el = document) => el.querySelector(sel);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid);
  return el;
};

// ---- languages -----------------------------------------------------------

const legacy = (mode) => () => StreamLanguage.define(mode);
const LANGS = [
  [/\.(m?js|cjs)$/i, "JavaScript", () => javascript()],
  [/\.jsx$/i, "JSX", () => javascript({ jsx: true })],
  [/\.(ts|mts|cts)$/i, "TypeScript", () => javascript({ typescript: true })],
  [/\.tsx$/i, "TSX", () => javascript({ typescript: true, jsx: true })],
  [/\.(py|pyw)$/i, "Python", () => python()],
  [/\.go$/i, "Go", () => go()],
  [/\.rs$/i, "Rust", () => rust()],
  [/\.(html?|vue|svelte)$/i, "HTML", () => html()],
  [/\.(css|scss|less)$/i, "CSS", () => css()],
  [/\.(json|jsonc|webmanifest)$/i, "JSON", () => json()],
  [/\.(md|markdown|mdx)$/i, "Markdown", () => markdown()],
  [/\.(ya?ml)$/i, "YAML", () => yaml()],
  [/\.(c|h|cc|cpp|cxx|hpp|hh|ino)$/i, "C/C++", () => cpp()],
  [/\.(java|kt|kts)$/i, "Java", () => java()],
  [/\.sql$/i, "SQL", () => sql()],
  [/\.(xml|svg|plist|xsd)$/i, "XML", () => xml()],
  [/(\.(sh|bash|zsh)|^\.?(bash|zsh)rc|\.profile)$/i, "Shell", legacy(shell)],
  [/\.toml$/i, "TOML", legacy(toml)],
  [/(^|\/)(Dockerfile|Containerfile)(\..*)?$/i, "Dockerfile", legacy(dockerFile)],
  [/\.lua$/i, "Lua", legacy(lua)],
  [/\.rb$/i, "Ruby", legacy(ruby)],
  [/\.(ini|conf|cfg|env|properties)$|(^|\/)\.env(\..*)?$/i, "Config", legacy(properties)],
  [/\.(diff|patch)$/i, "Diff", legacy(diff)],
];
function languageFor(path) {
  for (const [re, name, make] of LANGS) if (re.test(path)) return { name, ext: make() };
  return { name: "Plain text", ext: [] };
}

// ---- API -------------------------------------------------------------------

async function api(method, path, body) {
  const opts = { method, credentials: "same-origin", cache: "no-store", headers: {} };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) {
    opts.body = JSON.stringify(body);
    opts.headers["Content-Type"] = "application/json";
  }
  const res = await fetch("api/" + path, opts);
  const type = res.headers.get("Content-Type") || "";
  const data = type.includes("json") ? await res.json() : await res.text();
  if (!res.ok) {
    const err = new Error((data && data.error) || (typeof data === "string" && data) || res.statusText);
    err.status = res.status;
    throw err;
  }
  return data;
}
const q = (params) => new URLSearchParams(params).toString();

// ---- state -----------------------------------------------------------------

const dark = window.matchMedia("(prefers-color-scheme: dark)");
const themeConf = new Compartment();
const langConf = new Compartment();
const state = {
  project: localStorage.getItem("uc1-code-project") || "",
  tabs: [], // {path, view, mtime, saved (doc string at last save), lang}
  active: null,
  selected: null, // {path, dir}
  expanded: new Set(),
};
const ui = {};

function status(msg, bad) {
  ui.msg.textContent = msg || "";
  ui.msg.classList.toggle("bad", !!bad);
  if (msg && !bad) setTimeout(() => { if (ui.msg.textContent === msg) ui.msg.textContent = ""; }, 4000);
}

function baseExtensions() {
  return [
    lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter(),
    drawSelection(), dropCursor(), EditorState.allowMultipleSelections.of(true), indentOnInput(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }), bracketMatching(), closeBrackets(),
    autocompletion({ activateOnTyping: true }), rectangularSelection(), crosshairCursor(),
    highlightActiveLine(), highlightSelectionMatches(), indentUnit.of("  "),
    keymap.of([
      { key: "Mod-s", preventDefault: true, run: () => { save(); return true; } },
      ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap,
      ...foldKeymap, ...completionKeymap, indentWithTab,
    ]),
    themeConf.of(dark.matches ? oneDark : []),
    EditorView.updateListener.of((u) => {
      if (u.docChanged || u.selectionSet) refreshStatus();
      if (u.docChanged) renderTabs();
    }),
  ];
}
dark.addEventListener("change", () => {
  for (const t of state.tabs) t.view.dispatch({ effects: themeConf.reconfigure(dark.matches ? oneDark : []) });
});

// ---- projects & tree ----------------------------------------------------------

async function loadProjects() {
  const projects = await api("GET", "projects");
  ui.project.replaceChildren(
    ...projects.map((p) => h("option", { value: p, selected: p === state.project }, p)),
    h("option", { value: "+" }, "New project…"),
  );
  if (!projects.includes(state.project)) state.project = projects[0] || "";
  ui.project.value = state.project || "+";
  ui.empty.hidden = projects.length > 0;
  await renderTree();
}

async function createProject() {
  const name = prompt("Name of the new project:");
  if (!name) { ui.project.value = state.project; return; }
  try {
    await api("POST", "projects", { name });
    state.project = name;
    localStorage.setItem("uc1-code-project", name);
    await loadProjects();
  } catch (e) { status(e.message, true); ui.project.value = state.project; }
}

async function renderTree() {
  ui.tree.replaceChildren();
  if (!state.project) return;
  ui.tree.append(await branch(state.project, 0));
}

async function branch(dir, depth) {
  const list = h("ul", { role: depth ? "group" : "tree" });
  let entries;
  try { entries = await api("GET", "list?" + q({ path: dir })); }
  catch (e) { status(e.message, true); return list; }
  for (const e of entries) {
    const path = dir + "/" + e.name;
    const open = e.dir && state.expanded.has(path);
    const row = h("div", {
      class: "node" + (state.selected && state.selected.path === path ? " sel" : "") + (state.active && state.active.path === path ? " open" : ""),
      style: `padding-left:${8 + depth * 14}px`, title: path, "data-path": path,
      onclick: async () => {
        state.selected = { path, dir: e.dir };
        if (e.dir) {
          if (state.expanded.has(path)) state.expanded.delete(path); else state.expanded.add(path);
          await renderTree();
        } else {
          await openFile(path);
        }
      },
    }, h("span", { class: "tw" }, e.dir ? (open ? "▾" : "▸") : ""), e.name);
    const li = h("li", { role: "treeitem" }, row);
    if (open) li.append(await branch(path, depth + 1));
    list.append(li);
  }
  return list;
}

// Directory new items go into: the selected folder, the selected file's
// folder, or the project root.
function targetDir() {
  const s = state.selected;
  if (!s) return state.project;
  if (s.dir) return s.path;
  return s.path.slice(0, s.path.lastIndexOf("/"));
}

// ---- files & tabs -------------------------------------------------------------

async function openFile(path, line) {
  let tab = state.tabs.find((t) => t.path === path);
  if (!tab) {
    let file;
    try { file = await api("GET", "file?" + q({ path })); }
    catch (e) {
      if (e.status === 415) {
        if (confirm(path + " is not a text file. Download it instead?")) location.href = "api/download?" + q({ path });
      } else status(e.message, true);
      return;
    }
    const lang = languageFor(path);
    const view = new EditorView({
      state: EditorState.create({ doc: file.content, extensions: [baseExtensions(), langConf.of(lang.ext)] }),
    });
    tab = { path, view, mtime: file.mtime, saved: file.content, lang: lang.name };
    state.tabs.push(tab);
  }
  activate(tab);
  if (line) {
    const l = tab.view.state.doc.line(Math.min(line, tab.view.state.doc.lines));
    tab.view.dispatch({ selection: { anchor: l.from }, scrollIntoView: true });
  }
  tab.view.focus();
}

function activate(tab) {
  state.active = tab;
  ui.editor.replaceChildren(tab ? tab.view.dom : ui.welcome);
  renderTabs();
  refreshStatus();
  for (const n of ui.tree.querySelectorAll(".node")) n.classList.toggle("open", !!tab && n.dataset.path === tab.path);
}

const dirty = (t) => t.view.state.doc.toString() !== t.saved;

function renderTabs() {
  ui.tabs.replaceChildren(...state.tabs.map((t) => h("div", {
    class: "tab" + (t === state.active ? " on" : ""), title: t.path,
    onclick: () => activate(t),
    onauxclick: (e) => { if (e.button === 1) closeTab(t); },
  }, h("span", {}, t.path.split("/").pop()), dirty(t) ? h("b", { class: "dot", title: "Unsaved" }, "●") : null,
    h("button", { class: "x", title: "Close", onclick: (e) => { e.stopPropagation(); closeTab(t); } }, "×"))));
}

function closeTab(t) {
  if (dirty(t) && !confirm(t.path + " has unsaved changes. Close it anyway?")) return;
  const i = state.tabs.indexOf(t);
  state.tabs.splice(i, 1);
  t.view.destroy();
  if (state.active === t) activate(state.tabs[Math.min(i, state.tabs.length - 1)] || null);
  else renderTabs();
}

async function save(force) {
  const t = state.active;
  if (!t) return;
  const content = t.view.state.doc.toString();
  try {
    const res = await api("PUT", "file?" + q({ path: t.path }), { content, base: force ? "" : t.mtime });
    t.mtime = res.mtime;
    t.saved = content;
    renderTabs();
    status("Saved " + t.path);
  } catch (e) {
    if (e.status === 409) {
      if (confirm(t.path + " changed on the UC-1 since you opened it. Overwrite it with your version?")) return save(true);
      return;
    }
    status("Not saved: " + e.message, true);
  }
}

function refreshStatus() {
  const t = state.active;
  if (!t) { ui.pos.textContent = ""; ui.lang.textContent = ""; return; }
  const sel = t.view.state.selection.main;
  const line = t.view.state.doc.lineAt(sel.head);
  ui.pos.textContent = `Ln ${line.number}, Col ${sel.head - line.from + 1}`;
  ui.lang.textContent = t.lang;
}

// Keep open tabs pointing at the right file after a rename or delete.
function retarget(from, to) {
  for (const t of [...state.tabs]) {
    if (t.path === from || t.path.startsWith(from + "/")) {
      if (to === null) { t.saved = t.view.state.doc.toString(); closeTab(t); }
      else t.path = to + t.path.slice(from.length);
    }
  }
  renderTabs();
}

// ---- actions --------------------------------------------------------------------

const actions = {
  async newFile() {
    const name = prompt("New file in " + targetDir() + "/");
    if (!name) return;
    const path = targetDir() + "/" + name;
    try { await api("POST", "new", { path }); await renderTree(); await openFile(path); }
    catch (e) { status(e.message, true); }
  },
  async newFolder() {
    const name = prompt("New folder in " + targetDir() + "/");
    if (!name) return;
    const path = targetDir() + "/" + name;
    try { await api("POST", "mkdir", { path }); state.expanded.add(path); await renderTree(); }
    catch (e) { status(e.message, true); }
  },
  async rename() {
    const s = state.selected;
    if (!s) return status("Select a file or folder first.", true);
    const parent = s.path.slice(0, s.path.lastIndexOf("/"));
    const name = prompt("Rename to:", s.path.slice(parent.length + 1));
    if (!name) return;
    const to = parent + "/" + name;
    try { await api("POST", "rename", { from: s.path, to }); retarget(s.path, to); state.selected = { path: to, dir: s.dir }; await renderTree(); }
    catch (e) { status(e.message, true); }
  },
  async remove() {
    const s = state.selected;
    if (!s) return status("Select a file or folder first.", true);
    if (!confirm(`Delete ${s.path}${s.dir ? " and everything in it" : ""}? This cannot be undone.`)) return;
    try { await api("POST", "delete", { path: s.path }); retarget(s.path, null); state.selected = null; await renderTree(); }
    catch (e) { status(e.message, true); }
  },
  upload() { ui.file.click(); },
  download() {
    const path = state.selected ? state.selected.path : state.project;
    if (path) location.href = "api/download?" + q({ path });
  },
  async deleteProject() {
    if (!state.project) return;
    const typed = prompt(`Delete the project "${state.project}" and all its files? Type its name to confirm.`);
    if (typed !== state.project) return;
    try {
      await api("POST", "delete", { path: state.project });
      retarget(state.project, null);
      state.project = "";
      await loadProjects();
    } catch (e) { status(e.message, true); }
  },
};

async function uploadFiles(files) {
  if (!files.length) return;
  const fd = new FormData();
  for (const f of files) fd.append("file", f, f.name);
  try {
    const res = await api("POST", "upload?" + q({ dir: targetDir() }), fd);
    status(`Uploaded ${res.count} file(s).`);
    await renderTree();
  } catch (e) { status(e.message, true); }
}

// ---- search & quick open ---------------------------------------------------------

async function runSearch(ev) {
  ev.preventDefault();
  const text = ui.query.value;
  if (!text || !state.project) return;
  ui.results.replaceChildren(h("li", { class: "muted" }, "Searching…"));
  try {
    const res = await api("GET", "search?" + q({ path: state.project, q: text, case: ui.matchCase.checked ? "1" : "0" }));
    ui.results.replaceChildren(...res.matches.map((m) => h("li", {
      onclick: () => openFile(m.path, m.line),
    }, h("div", { class: "rp" }, m.path.slice(state.project.length + 1) + ":" + m.line), h("code", {}, m.text))));
    if (!res.matches.length) ui.results.append(h("li", { class: "muted" }, "No matches."));
    if (res.truncated) ui.results.append(h("li", { class: "muted" }, "More matches were cut off. Narrow the search."));
  } catch (e) { ui.results.replaceChildren(h("li", { class: "bad" }, e.message)); }
}

let allFiles = [];
async function quickOpen() {
  if (!state.project) return;
  ui.qo.hidden = false;
  ui.qoInput.value = "";
  ui.qoInput.focus();
  try { allFiles = (await api("GET", "files?" + q({ path: state.project }))).files; } catch { allFiles = []; }
  filterQuick();
}
function filterQuick() {
  const needle = ui.qoInput.value.toLowerCase();
  const score = (p) => {
    const s = p.toLowerCase();
    let i = 0;
    for (const c of needle) { i = s.indexOf(c, i); if (i < 0) return -1; i++; }
    return s.endsWith(needle) ? 0 : s.length;
  };
  const hits = allFiles.map((p) => [score(p), p]).filter(([s]) => s >= 0).sort((a, b) => a[0] - b[0]).slice(0, 30);
  ui.qoList.replaceChildren(...hits.map(([, p], i) => h("li", {
    class: i === 0 ? "on" : "", onclick: () => { ui.qo.hidden = true; openFile(p); },
  }, p.slice(state.project.length + 1))));
}

// ---- layout -------------------------------------------------------------------------

function build() {
  const root = $("#app");
  ui.project = h("select", { "aria-label": "Project", onchange: () => {
    if (ui.project.value === "+") return createProject();
    state.project = ui.project.value;
    localStorage.setItem("uc1-code-project", state.project);
    state.selected = null;
    renderTree();
  } });
  ui.tree = h("div", { class: "tree" });
  ui.file = h("input", { type: "file", multiple: true, hidden: true, onchange: () => { uploadFiles([...ui.file.files]); ui.file.value = ""; } });
  ui.tabs = h("div", { class: "tabs" });
  ui.welcome = h("div", { class: "welcome" },
    h("h2", {}, "Code"),
    h("p", {}, "Files live on the UC-1. Pick a file on the left, or press Ctrl+P to find one."),
    h("p", { class: "muted" }, "Ctrl+S saves · Ctrl+F finds in the file · Ctrl+Shift+F searches the project"));
  ui.empty = h("div", { class: "muted pad", hidden: true }, "No projects yet. Choose “New project…” above.");
  ui.editor = h("div", { class: "editor" }, ui.welcome);
  ui.msg = h("span", { class: "msg" });
  ui.pos = h("span");
  ui.lang = h("span");
  ui.query = h("input", { placeholder: "Search in project", "aria-label": "Search in project" });
  ui.matchCase = h("input", { type: "checkbox", title: "Match case" });
  ui.results = h("ul", { class: "results" });
  ui.qoInput = h("input", { placeholder: "Go to file…", oninput: filterQuick, onkeydown: (e) => {
    if (e.key === "Escape") ui.qo.hidden = true;
    if (e.key === "Enter") { const first = ui.qoList.querySelector("li"); if (first) first.click(); }
  } });
  ui.qoList = h("ul");
  ui.qo = h("div", { class: "qo", hidden: true, onclick: (e) => { if (e.target === ui.qo) ui.qo.hidden = true; } },
    h("div", { class: "qo-box" }, ui.qoInput, ui.qoList));
  ui.searchPane = h("div", { class: "search", hidden: true },
    h("form", { onsubmit: runSearch }, ui.query, h("label", { class: "case" }, ui.matchCase, "Aa")), ui.results);

  const tool = (label, title, fn) => h("button", { class: "tool", title, onclick: fn }, label);
  root.replaceChildren(
    h("aside", { class: "side" },
      h("div", { class: "head" }, h("a", { href: "/", class: "home", title: "Dashboard" }, "⌂"), ui.project),
      h("div", { class: "tools" },
        tool("+ File", "New file", actions.newFile), tool("+ Folder", "New folder", actions.newFolder),
        tool("Upload", "Upload files", actions.upload), tool("Rename", "Rename selected", actions.rename),
        tool("Delete", "Delete selected", actions.remove), tool("Download", "Download selected (folders as ZIP)", actions.download),
        tool("Search", "Search in project (Ctrl+Shift+F)", toggleSearch)),
      ui.searchPane, ui.empty, ui.tree,
      h("div", { class: "foot" }, h("button", { class: "link", onclick: actions.deleteProject }, "Delete project"))),
    h("main", {}, ui.tabs, ui.editor, h("footer", { class: "status" }, ui.msg, h("span", { class: "grow" }), ui.pos, ui.lang)),
    ui.file, ui.qo,
  );

  // Drop files on the tree to upload them.
  ui.tree.addEventListener("dragover", (e) => { e.preventDefault(); ui.tree.classList.add("drop"); });
  ui.tree.addEventListener("dragleave", () => ui.tree.classList.remove("drop"));
  ui.tree.addEventListener("drop", (e) => { e.preventDefault(); ui.tree.classList.remove("drop"); uploadFiles([...e.dataTransfer.files]); });
}

function toggleSearch() {
  ui.searchPane.hidden = !ui.searchPane.hidden;
  if (!ui.searchPane.hidden) ui.query.focus();
}

document.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "p" && !e.shiftKey) { e.preventDefault(); quickOpen(); }
  else if (mod && e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); ui.searchPane.hidden = false; ui.query.focus(); }
  else if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); save(); }
});
window.addEventListener("beforeunload", (e) => {
  if (state.tabs.some(dirty)) { e.preventDefault(); e.returnValue = ""; }
});

build();
loadProjects().catch((e) => status(e.message, true));

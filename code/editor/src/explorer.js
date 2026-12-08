// The Explorer view: the project's file tree, with inline create and rename,
// context menus, keyboard navigation, drag to move and drop to upload.
import { h, icon, iconButton, basename, dirname } from "./dom.js";
import { api, q } from "./api.js";
import { app, on, emit, rel, nameProblem } from "./state.js";
import { store } from "./settings.js";
import { contextMenu, menuFrom, dialog, toast } from "./ui.js";
import { ed, openFile, retarget, closeDeleted, download, fileIconEl, copy } from "./editors.js";
import { run } from "./commands.js";
import { fileIconSVG, folderIconSVG } from "./icons.js";
import { statusMap } from "./scm.js";

// Git decorations: path → {kind, letter}, refreshed with the git status.
let git = new Map();
function gitOf(path, dir) {
  if (!dir) return git.get(path);
  for (const [p, d] of git) if (p.startsWith(path + "/")) return { kind: d.kind === "del" ? "mod" : d.kind, letter: "" };
  return null;
}

const ex = {
  cache: new Map(), // dir → entries
  loading: new Map(), // dir → promise
  expanded: new Set(),
  sel: null,
  editing: null, // {mode: "file"|"folder"|"rename", parent, path, dir}
  rootOpen: true,
};
let ui = {};

export function initExplorer(view) {
  ui.title = h("span", { class: "sect" });
  ui.secActs = h("div", { class: "acts" },
    iconButton("newFile", "New File… (Alt+N)", (e) => { e.stopPropagation(); newItem("file"); }),
    iconButton("newFolder", "New Folder…", (e) => { e.stopPropagation(); newItem("folder"); }),
    iconButton("refresh", "Refresh Explorer", (e) => { e.stopPropagation(); refresh(); }),
    iconButton("collapse", "Collapse Folders in Explorer", (e) => { e.stopPropagation(); collapseAll(); }));
  ui.chev = h("span", { class: "tw" }, icon("down"));
  ui.sec = h("div", { class: "sech", role: "button", tabindex: "0", onclick: toggleRoot,
    onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleRoot(); } },
    oncontextmenu: (e) => { e.preventDefault(); emptyMenu(e.clientX, e.clientY); } }, ui.chev, ui.title, ui.secActs);
  ui.tree = h("div", { class: "tree", role: "tree", tabindex: "0", "aria-label": "Files" });
  ui.empty = h("div", { class: "viewmsg xempty", hidden: true });
  ui.upload = h("input", { type: "file", multiple: true, hidden: true, onchange: () => { uploadPicked(ui.upload); } });
  ui.uploadDir = h("input", { type: "file", multiple: true, webkitdirectory: true, hidden: true, onchange: () => { uploadPicked(ui.uploadDir); } });
  view.replaceChildren(
    h("div", { class: "vh" }, h("span", { class: "vt" }, "Explorer"),
      h("div", { class: "acts show" },
        iconButton("project", "Switch Project…", () => run("project.switch")),
        iconButton("more", "More Actions…", (e) => menuFrom(e.currentTarget, projectMenu())))),
    ui.sec, ui.tree, ui.empty, ui.upload, ui.uploadDir);

  ui.tree.addEventListener("keydown", treeKey);
  ui.tree.addEventListener("contextmenu", (e) => {
    if (e.target.closest(".node")) return;
    e.preventDefault();
    emptyMenu(e.clientX, e.clientY);
  });
  ui.tree.addEventListener("click", (e) => { if (e.target === ui.tree) { ex.sel = null; render(); } });
  for (const el of [ui.tree, ui.empty]) {
    el.addEventListener("dragover", dragOver);
    el.addEventListener("dragleave", (e) => { if (!el.contains(e.relatedTarget)) clearDrop(); });
    el.addEventListener("drop", drop);
  }
  on("active", (t) => { if (t && t.path) reveal(t.path, false); else render(); });
  on("git", () => { git = statusMap(); render(); });
}

function projectMenu() {
  const has = !!app.project;
  return [
    { label: "New Project…", run: () => run("project.new") },
    { label: "Switch Project…", run: () => run("project.switch") },
    "-",
    { label: "Upload Files…", run: () => pickUpload(app.project), disabled: !has },
    { label: "Upload Folder…", run: () => pickUpload(app.project, true), disabled: !has },
    { label: "Download Project as ZIP", run: () => download(app.project), disabled: !has },
    "-",
    { label: "Delete Project…", run: () => run("project.delete"), disabled: !has, danger: true },
  ];
}

// ---- loading -----------------------------------------------------------------------

async function load(dir, force) {
  if (!force && ex.cache.has(dir)) return ex.cache.get(dir);
  if (ex.loading.has(dir)) return ex.loading.get(dir);
  const p = api("GET", "list?" + q({ path: dir })).then((list) => {
    ex.cache.set(dir, list);
    return list;
  }, (e) => {
    ex.cache.delete(dir);
    if (e.status === 404) ex.expanded.delete(dir);
    else toast(e.message, "error");
    return [];
  }).finally(() => ex.loading.delete(dir));
  ex.loading.set(dir, p);
  return p;
}

// projectChanged resets the tree for the newly opened project.
export async function projectChanged() {
  ex.cache.clear();
  ex.sel = null;
  ex.editing = null;
  ex.rootOpen = true;
  ex.expanded = new Set(store.get("expanded:" + app.project, []));
  ui.title.textContent = app.project || "No project";
  ui.sec.hidden = !app.project;
  if (app.project) {
    await load(app.project);
    await Promise.all([...ex.expanded].map((d) => load(d)));
  }
  render();
}

// refresh reloads every loaded folder (or one).
export async function refresh(dir) {
  const dirs = dir ? [dir] : [...ex.cache.keys()];
  await Promise.all(dirs.map((d) => load(d, true)));
  render();
}

function saveExpanded() { store.set("expanded:" + app.project, [...ex.expanded]); }

export function collapseAll() {
  ex.expanded.clear();
  saveExpanded();
  render();
}

function toggleRoot() {
  ex.rootOpen = !ex.rootOpen;
  render();
}

async function toggle(path, open = !ex.expanded.has(path)) {
  if (open) { ex.expanded.add(path); await load(path); }
  else ex.expanded.delete(path);
  saveExpanded();
  render();
}

// reveal expands the folders above path and selects it.
export async function reveal(path, scroll = true) {
  if (!app.project || !path.startsWith(app.project)) return;
  const parts = path.split("/");
  for (let i = 1; i < parts.length; i++) {
    const d = parts.slice(0, i).join("/");
    if (i > 1) ex.expanded.add(d);
    await load(d);
  }
  if (path !== app.project) ex.sel = path;
  ex.rootOpen = true;
  saveExpanded();
  render();
  if (scroll) {
    const row = ui.tree.querySelector(`.node[data-path="${CSS.escape(path)}"]`);
    row?.scrollIntoView({ block: "nearest" });
    run("view.explorer", true);
  } else {
    ui.tree.querySelector(".node.sel")?.scrollIntoView({ block: "nearest" });
  }
}

// ---- rendering -----------------------------------------------------------------------

function visible() {
  const rows = [];
  const walk = (dir, depth) => {
    const ed0 = ex.editing;
    if (ed0 && ed0.mode !== "rename" && ed0.parent === dir) rows.push({ edit: true, depth, dir: ed0.mode === "folder", parent: dir });
    for (const e of ex.cache.get(dir) || []) {
      const path = dir + "/" + e.name;
      if (ed0 && ed0.mode === "rename" && ed0.path === path) rows.push({ edit: true, depth, dir: e.dir, path, name: e.name, parent: dir });
      else rows.push({ path, name: e.name, dir: e.dir, depth });
      if (e.dir && ex.expanded.has(path)) {
        if (ex.cache.has(path)) walk(path, depth + 1);
        else { load(path).then(render); }
      }
    }
  };
  if (app.project && ex.rootOpen) walk(app.project, 0);
  return rows;
}

export function render() {
  if (!ui.tree) return;
  ui.chev.replaceChildren(icon(ex.rootOpen ? "down" : "right"));
  const rows = visible();
  const active = ed.active?.path;
  const focused = document.activeElement === ui.tree;
  const typing = ex.editing?.el && ex.editing.el.contains(document.activeElement);
  // Show or hide the tree first: an input inside a hidden tree can't take
  // focus (a new file in an empty project).
  const list = app.project ? ex.cache.get(app.project) : null;
  ui.empty.hidden = !!(app.project && ex.rootOpen && (!list || list.length || ex.editing));
  ui.tree.hidden = !ui.empty.hidden && !ex.editing;
  ex.rendering = true;
  ui.tree.replaceChildren(...rows.map((r) => (r.edit ? (ex.editing.el ||= editRow(r)) : row(r, active))));
  ex.rendering = false;
  const fresh = ex.editing?.el?.init;
  if (fresh) { delete ex.editing.el.init; fresh(); }
  else if (typing) ex.editing.el.querySelector("input")?.focus({ preventScroll: true });
  else if (focused) ui.tree.focus({ preventScroll: true });
  if (!app.project) {
    ui.empty.hidden = false;
    ui.empty.replaceChildren(h("p", {}, "You have no project open."),
      h("button", { class: "btn primary wide", type: "button", onclick: () => run("project.new") }, "New Project"),
      ...(app.projects.length ? [h("button", { class: "btn wide", type: "button", onclick: () => run("project.switch") }, "Open Project…")] : []));
  } else if (!ui.empty.hidden) {
    ui.empty.replaceChildren(h("p", {}, "This project is empty."),
      h("button", { class: "btn primary wide", type: "button", onclick: () => newItem("file") }, "New File"),
      h("button", { class: "btn wide", type: "button", onclick: () => pickUpload(app.project) }, "Upload Files"));
  }
}

function guides(depth) {
  const g = [];
  for (let i = 0; i < depth; i++) g.push(h("span", { class: "ig", style: { left: 16 + i * 12 + "px" } }));
  return g;
}

function row(r, active) {
  const open = r.dir && ex.expanded.has(r.path);
  const g = gitOf(r.path, r.dir);
  const el = h("div", {
    class: "node" + (r.dir ? " dir" : "") + (ex.sel === r.path ? " sel" : "") + (active === r.path ? " active" : "") + (g ? " g-" + g.kind : ""),
    role: "treeitem", "aria-level": r.depth + 1, "aria-expanded": r.dir ? String(open) : null, "aria-selected": ex.sel === r.path ? "true" : "false",
    title: rel(r.path), draggable: "true", style: { paddingLeft: 8 + r.depth * 12 + "px" },
    onclick: (e) => click(r, e),
    ondblclick: () => { if (!r.dir) openFile(r.path, { preview: false }); },
    oncontextmenu: (e) => { e.preventDefault(); ex.sel = r.path; render(); rowMenu(r, e.clientX, e.clientY); },
    ondragstart: (e) => { e.dataTransfer.setData("application/x-uc1-path", r.path); e.dataTransfer.effectAllowed = "move"; },
  },
  guides(r.depth),
  h("span", { class: "tw" }, r.dir ? icon(open ? "down" : "right") : null),
  r.dir ? h("span", { class: "fic" }, folderIconSVG(r.name, open)) : fileIconEl(r.name),
  h("span", { class: "nm" }, r.name),
  g ? h("span", { class: "gl" }, g.letter || "•") : null);
  el.dataset.path = r.path;
  el.dataset.dir = r.dir ? "1" : "";
  return el;
}

function click(r, e) {
  ex.sel = r.path;
  ui.tree.focus({ preventScroll: true });
  if (r.dir) toggle(r.path);
  else { render(); openFile(r.path, { preview: !e.detail || e.detail < 2, focus: false }); }
}

// ---- inline create / rename ---------------------------------------------------------------

function editRow(r) {
  const input = h("input", { class: "rin", spellcheck: "false", value: r.name || "", "aria-label": r.path ? "Rename" : r.dir ? "Folder name" : "File name" });
  const msg = h("div", { class: "rmsg", hidden: true });
  const wrap = h("div", { class: "node editing", style: { paddingLeft: 8 + r.depth * 12 + "px" } },
    guides(r.depth),
    h("span", { class: "tw" }, r.dir ? icon("right") : null),
    h("span", { class: "fic" }, r.dir ? folderIconSVG("", false) : fileIconSVG(r.name || "")),
    h("div", { class: "rbox" }, input, msg));
  let done = false;
  const problem = () => {
    const v = input.value;
    const p = nameProblem(v);
    if (p) return p;
    if (r.path && v.includes("/")) return "A name can't contain a slash when renaming.";
    if (r.path && v === r.name) return "";
    const first = v.split("/")[0];
    if ((ex.cache.get(r.parent) || []).some((e) => e.name === first) && (!v.includes("/") || !(ex.cache.get(r.parent) || []).find((e) => e.name === first)?.dir)) {
      return `A file or folder ${first} already exists at this location. Please choose a different name.`;
    }
    return "";
  };
  const check = () => {
    const p = input.value ? problem() : "";
    msg.hidden = !p;
    msg.textContent = p;
    wrap.classList.toggle("bad", !!p);
  };
  const finish = async (commit) => {
    if (done) return;
    done = true;
    const v = input.value;
    const e0 = ex.editing;
    ex.editing = null;
    if (!commit || !v || problem() || (r.path && v === r.name)) { render(); ui.tree.focus(); return; }
    try {
      if (e0.mode === "rename") await doRename(r.path, r.parent + "/" + v);
      else if (e0.mode === "folder") {
        const path = r.parent + "/" + v;
        await api("POST", "mkdir", { path });
        await expandChain(r.parent, v, true);
        ex.sel = path;
        render();
      } else {
        const path = r.parent + "/" + v;
        await api("POST", "new", { path });
        await expandChain(r.parent, v, false);
        ex.sel = path;
        render();
        openFile(path);
      }
    } catch (err) {
      toast(err.message, "error");
      render();
    }
  };
  input.addEventListener("input", check);
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); if (!problem()) finish(true); }
    else if (e.key === "Escape") { e.preventDefault(); finish(false); }
  });
  input.addEventListener("blur", () => { if (!ex.rendering && document.contains(input)) finish(true); });
  // render() calls this once the row is in the page, so typing goes
  // straight into the box.
  wrap.init = () => {
    input.focus();
    if (r.name && !r.dir) {
      const dot = r.name.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 ? dot : r.name.length);
    } else input.select();
    wrap.scrollIntoView({ block: "nearest" });
  };
  return wrap;
}

// expandChain refreshes parent and opens folders created by "a/b/c".
async function expandChain(parent, name, lastIsDir) {
  const parts = name.split("/");
  await load(parent, true);
  let d = parent;
  for (let i = 0; i < parts.length - (lastIsDir ? 0 : 1); i++) {
    d += "/" + parts[i];
    ex.expanded.add(d);
    await load(d, true);
  }
  saveExpanded();
}

async function doRename(from, to) {
  await api("POST", "rename", { from, to });
  retarget(from, to);
  for (const d of [...ex.expanded]) {
    if (d === from || d.startsWith(from + "/")) { ex.expanded.delete(d); ex.expanded.add(to + d.slice(from.length)); }
  }
  for (const k of [...ex.cache.keys()]) if (k === from || k.startsWith(from + "/")) ex.cache.delete(k);
  saveExpanded();
  await Promise.all([load(dirname(from), true), dirname(to) !== dirname(from) ? load(dirname(to), true) : null]);
  ex.sel = to;
  render();
}

// targetDir is where new items go: the selected folder, the selected
// file's folder, or the project root.
function targetDir() {
  if (!ex.sel) return app.project;
  const r = ui.tree.querySelector(`.node[data-path="${CSS.escape(ex.sel)}"]`);
  return r && r.dataset.dir ? ex.sel : dirname(ex.sel) || app.project;
}

export async function newItem(mode, parent = targetDir()) {
  if (!app.project) { run("project.new"); return; }
  run("view.explorer", true);
  ex.rootOpen = true;
  if (parent !== app.project) { ex.expanded.add(parent); saveExpanded(); }
  await load(parent);
  ex.editing = { mode, parent };
  render();
}

export function renameSelected(path = ex.sel) {
  if (!path) return;
  ex.editing = { mode: "rename", path };
  render();
}

export async function deleteItem(path = ex.sel) {
  if (!path) return;
  const isDir = !!(ex.cache.get(dirname(path)) || []).find((e) => e.name === basename(path))?.dir;
  const ok = await dialog({
    kind: "warning",
    message: `Are you sure you want to delete '${basename(path)}'${isDir ? " and its contents" : ""}?`,
    detail: "It is removed from the UC-1. This can't be undone.",
    buttons: [{ label: "Delete", value: true, primary: true, danger: true }, { label: "Cancel", value: false }],
    cancel: false,
  });
  if (!ok) return;
  try {
    await api("POST", "delete", { path });
    closeDeleted(path);
    if (ex.sel === path) ex.sel = null;
    for (const d of [...ex.expanded]) if (d === path || d.startsWith(path + "/")) ex.expanded.delete(d);
    saveExpanded();
    await load(dirname(path), true);
    render();
  } catch (e) { toast(e.message, "error"); }
}

// ---- menus ------------------------------------------------------------------------------

function rowMenu(r, x, y) {
  const folder = r.dir ? r.path : dirname(r.path);
  contextMenu(x, y, [
    ...(r.dir ? [] : [{ label: "Open", run: () => openFile(r.path) }, "-"]),
    { label: "New File…", run: () => newItem("file", folder) },
    { label: "New Folder…", run: () => newItem("folder", folder) },
    { label: "Upload Files…", run: () => pickUpload(folder) },
    "-",
    { label: r.dir ? "Download as ZIP" : "Download", run: () => download(r.path) },
    { label: "Copy Path", run: () => copy(r.path) },
    { label: "Copy Relative Path", run: () => copy(rel(r.path)) },
    "-",
    { label: "Rename…", key: "F2", run: () => renameSelected(r.path) },
    { label: "Delete", key: "Delete", run: () => deleteItem(r.path), danger: true },
  ]);
}

function emptyMenu(x, y) {
  if (!app.project) return;
  contextMenu(x, y, [
    { label: "New File…", run: () => newItem("file", app.project) },
    { label: "New Folder…", run: () => newItem("folder", app.project) },
    { label: "Upload Files…", run: () => pickUpload(app.project) },
    { label: "Upload Folder…", run: () => pickUpload(app.project, true) },
    "-",
    { label: "Refresh", run: () => refresh() },
    { label: "Collapse Folders", run: collapseAll },
  ]);
}

// ---- keyboard -------------------------------------------------------------------------------

function treeKey(e) {
  if (e.target !== ui.tree) return;
  const rows = [...ui.tree.querySelectorAll(".node:not(.editing)")];
  let i = rows.findIndex((r) => r.dataset.path === ex.sel);
  const cur = rows[i];
  const select = (r) => { if (!r) return; ex.sel = r.dataset.path; render(); ui.tree.querySelector(".node.sel")?.scrollIntoView({ block: "nearest" }); };
  switch (e.key) {
    case "ArrowDown": e.preventDefault(); select(rows[Math.min(rows.length - 1, i + 1)] || rows[0]); break;
    case "ArrowUp": e.preventDefault(); select(rows[Math.max(0, i - 1)] || rows[0]); break;
    case "Home": e.preventDefault(); select(rows[0]); break;
    case "End": e.preventDefault(); select(rows[rows.length - 1]); break;
    case "ArrowRight":
      e.preventDefault();
      if (cur?.dataset.dir) { if (!ex.expanded.has(ex.sel)) toggle(ex.sel, true); else select(rows[i + 1]); }
      break;
    case "ArrowLeft":
      e.preventDefault();
      if (cur?.dataset.dir && ex.expanded.has(ex.sel)) toggle(ex.sel, false);
      else if (ex.sel && dirname(ex.sel) !== app.project) select(rows.find((r) => r.dataset.path === dirname(ex.sel)));
      break;
    case "Enter":
      e.preventDefault();
      if (cur?.dataset.dir) toggle(ex.sel); else if (cur) openFile(ex.sel, { preview: false });
      break;
    case " ":
      e.preventDefault();
      if (cur && !cur.dataset.dir) openFile(ex.sel, { preview: true, focus: false });
      break;
    case "F2": e.preventDefault(); renameSelected(); break;
    case "Delete": e.preventDefault(); deleteItem(); break;
    default: return;
  }
}

export function focusTree() { ui.tree.focus(); }

// ---- drag and drop ------------------------------------------------------------------------

function dropTarget(e) {
  const r = e.target.closest?.(".node:not(.editing)");
  if (!r) return app.project;
  return r.dataset.dir ? r.dataset.path : dirname(r.dataset.path);
}

function clearDrop() {
  ui.tree.classList.remove("droproot");
  for (const r of ui.tree.querySelectorAll(".drop")) r.classList.remove("drop");
}

function dragOver(e) {
  if (!app.project) return;
  const types = e.dataTransfer.types;
  if (!types.includes("Files") && !types.includes("application/x-uc1-path")) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = types.includes("Files") ? "copy" : "move";
  const t = dropTarget(e);
  clearDrop();
  if (t === app.project) ui.tree.classList.add("droproot");
  else for (const r of ui.tree.querySelectorAll(".node")) if (r.dataset.path === t || r.dataset.path?.startsWith(t + "/")) r.classList.add("drop");
}

async function drop(e) {
  if (!app.project) return;
  e.preventDefault();
  clearDrop();
  const target = dropTarget(e);
  const src = e.dataTransfer.getData("application/x-uc1-path");
  if (src) {
    if (src === target || dirname(src) === target || target.startsWith(src + "/")) return;
    const to = target + "/" + basename(src);
    if ((ex.cache.get(target) || []).some((x) => x.name === basename(src))) {
      toast(`A file or folder '${basename(src)}' already exists in '${basename(target)}'.`, "error");
      return;
    }
    try { await doRename(src, to); if (target !== app.project) { ex.expanded.add(target); saveExpanded(); render(); } }
    catch (err) { toast(err.message, "error"); }
    return;
  }
  const items = [...(e.dataTransfer.items || [])];
  const entries = items.map((it) => it.webkitGetAsEntry?.()).filter(Boolean);
  let files;
  if (entries.length) files = (await Promise.all(entries.map((en) => collect(en, "")))).flat();
  else files = [...e.dataTransfer.files].map((f) => ({ rel: f.name, file: f }));
  upload(target, files);
}

// collect walks a dropped folder into {rel, file} pairs.
async function collect(entry, prefix) {
  if (entry.isFile) {
    const file = await new Promise((res, rej) => entry.file(res, rej)).catch(() => null);
    return file ? [{ rel: prefix + entry.name, file }] : [];
  }
  if (!entry.isDirectory) return [];
  const reader = entry.createReader();
  const all = [];
  for (;;) {
    const batch = await new Promise((res) => reader.readEntries(res, () => res([])));
    if (!batch.length) break;
    all.push(...batch);
  }
  const out = [{ rel: prefix + entry.name, dir: true }];
  for (const c of all) out.push(...(await collect(c, prefix + entry.name + "/")));
  return out;
}

let uploadDir = "";
export function pickUpload(dir = targetDir(), folder = false) {
  if (!app.project) return;
  uploadDir = dir;
  (folder ? ui.uploadDir : ui.upload).click();
}
function uploadPicked(input) {
  const files = [...input.files].map((f) => ({ rel: f.webkitRelativePath || f.name, file: f }));
  input.value = "";
  upload(uploadDir, files);
}

const BATCH = 7 << 20;

// upload sends files (with paths relative to dir) in batches under the
// proxy's 8 MB request limit, creating folders first.
export async function upload(dir, list) {
  const files = list.filter((x) => x.file);
  const dirs = new Set(list.filter((x) => x.dir).map((x) => dir + "/" + x.rel));
  for (const f of files) if (f.rel.includes("/")) {
    const parts = f.rel.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(dir + "/" + parts.slice(0, i).join("/"));
  }
  if (!files.length && !dirs.size) return;
  const tooBig = files.filter((f) => f.file.size > BATCH);
  let done = 0;
  try {
    for (const d of [...dirs].sort((a, b) => a.length - b.length)) {
      try { await api("POST", "mkdir", { path: d }); } catch (e) { if (e.status !== 409) throw e; }
    }
    const byDir = new Map();
    for (const f of files) {
      if (f.file.size > BATCH) continue;
      const d = f.rel.includes("/") ? dir + "/" + dirname(f.rel) : dir;
      if (!byDir.has(d)) byDir.set(d, []);
      byDir.get(d).push(f.file);
    }
    for (const [d, fs] of byDir) {
      let fd = new FormData(), size = 0;
      const flush = async () => {
        if (!size && ![...fd.keys()].length) return;
        const res = await api("POST", "upload?" + q({ dir: d }), fd);
        done += res.count;
        fd = new FormData();
        size = 0;
      };
      for (const f of fs) {
        if (size + f.size > BATCH) await flush();
        fd.append("file", f, f.name);
        size += f.size;
      }
      await flush();
    }
  } catch (e) {
    toast("Upload failed: " + e.message, "error");
  }
  if (dir !== app.project) ex.expanded.add(dir);
  saveExpanded();
  await refresh();
  if (done) toast(`Uploaded ${done} file${done === 1 ? "" : "s"} to ${basename(dir)}.`);
  if (tooBig.length) toast(`${tooBig.map((f) => f.file.name).join(", ")} ${tooBig.length === 1 ? "is" : "are"} larger than 7 MB and ${tooBig.length === 1 ? "was" : "were"} not uploaded.`, "error");
  emit("tree");
}

export const selected = () => ex.sel;
export const cachedDirs = () => ex.cache;

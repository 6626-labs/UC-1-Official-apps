// The workbench: activity bar, sidebar (Explorer, Search), editor group and
// status bar, plus projects and the command list.
import { h, icon, keyLabel } from "./dom.js";
import { api, ApiError } from "./api.js";
import { app, on, emit } from "./state.js";
import { settings, setSetting, store } from "./settings.js";
import { command, installKeys, run, keyOf } from "./commands.js";
import { contextMenu, dialog, toast, inputBox } from "./ui.js";
import * as E from "./editors.js";
import * as X from "./explorer.js";
import { initSearch, focusSearch } from "./search.js";
import * as G from "./scm.js";
import { quickOpen, commandPalette, goToLine, pickLanguage, pickIndent, pickEol, pickProject, invalidateFiles } from "./palette.js";
import { welcomePage, settingsPage, shortcutsPage } from "./pages.js";
import { languageName } from "./langs.js";
import { openFind } from "./editor.js";
import { foldAll, unfoldAll } from "@codemirror/language";
import { toggleComment } from "@codemirror/commands";

const ui = {};
const views = {};
let current = "explorer";
let sidebarOpen = store.get("sidebar", true);

export async function boot() {
  layout();
  registerCommands();
  installKeys();
  on("status", status);
  on("active", status);
  on("tabs", status);
  on("tree", invalidateFiles);
  on("git", () => { status(); markChanges(); });
  window.addEventListener("focus", () => E.checkExternal());
  document.addEventListener("visibilitychange", () => { if (!document.hidden) E.checkExternal(); });
  await loadProjects(store.get("project", ""));
}

// ---- layout ------------------------------------------------------------------------

function layout() {
  const root = document.getElementById("app");
  const act = (id, iconName, title) => h("button", {
    class: "ab", type: "button", title, "aria-label": title, dataset: { view: id },
    onclick: () => (current === id && sidebarOpen ? toggleSidebar(false) : showView(id)),
  }, icon(iconName));
  ui.activity = h("nav", { class: "activity", "aria-label": "Views" },
    act("explorer", "files", `Explorer (${keyLabel("Mod+Shift+e")})`),
    act("search", "search", `Search (${keyLabel("Mod+Shift+f")})`),
    act("scm", "branch", `Source Control (${keyLabel("Mod+Shift+g")})`),
    h("div", { class: "grow" }),
    h("button", { class: "ab", type: "button", title: "Manage", "aria-label": "Manage", onclick: (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      contextMenu(r.right + 4, r.bottom - 8, [
        { label: "Command Palette…", key: keyOf("cmd.palette"), run: commandPalette },
        "-",
        { label: "Settings", key: keyOf("settings.open"), run: () => E.openPage("settings") },
        { label: "Keyboard Shortcuts", run: () => E.openPage("shortcuts") },
        "-",
        { label: "Third-Party Licenses", run: () => window.open("LICENSES.txt", "_blank", "noopener") },
      ]);
    } }, icon("gear")));
  views.explorer = h("div", { class: "view", dataset: { view: "explorer" } });
  views.search = h("div", { class: "view", dataset: { view: "search" }, hidden: true });
  views.scm = h("div", { class: "view", dataset: { view: "scm" }, hidden: true });
  ui.sash = h("div", { class: "sash", role: "separator", "aria-orientation": "vertical", "aria-label": "Resize sidebar" });
  ui.sidebar = h("aside", { class: "sidebar" }, views.explorer, views.search, views.scm, ui.sash);
  ui.area = h("section", { class: "area" });
  ui.status = h("footer", { class: "statusbar" });
  root.replaceChildren(ui.activity, ui.sidebar, ui.area, ui.status);

  X.initExplorer(views.explorer);
  initSearch(views.search);
  G.initScm(views.scm);
  E.initEditors(ui.area, { welcomePage, settingsPage, shortcutsPage });

  const w = store.get("sidebarWidth", 260);
  root.style.setProperty("--sb-w", w + "px");
  ui.sash.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    ui.sash.setPointerCapture(e.pointerId);
    const start = e.clientX, from = ui.sidebar.getBoundingClientRect().width;
    root.classList.add("resizing");
    const move = (ev) => root.style.setProperty("--sb-w", Math.max(170, Math.min(innerWidth * 0.6, from + ev.clientX - start)) + "px");
    const up = () => {
      root.classList.remove("resizing");
      ui.sash.removeEventListener("pointermove", move);
      store.set("sidebarWidth", Math.round(ui.sidebar.getBoundingClientRect().width));
    };
    ui.sash.addEventListener("pointermove", move);
    ui.sash.addEventListener("pointerup", up, { once: true });
  });
  ui.sash.addEventListener("dblclick", () => { root.style.setProperty("--sb-w", "260px"); store.set("sidebarWidth", 260); });
  toggleSidebar(sidebarOpen && innerWidth > 720, true);
  markActivity();
}

function markActivity() {
  for (const b of ui.activity.querySelectorAll(".ab[data-view]")) b.classList.toggle("on", sidebarOpen && b.dataset.view === current);
  G.setVisible(sidebarOpen && current === "scm");
}

// The Source Control button shows how many files changed.
function markChanges() {
  const b = ui.activity.querySelector('.ab[data-view="scm"]');
  const n = G.changeCount();
  b.querySelector(".abadge")?.remove();
  if (n) b.append(h("span", { class: "abadge" }, n > 99 ? "99+" : String(n)));
}

function showView(id, keepFocus) {
  current = id;
  for (const [k, v] of Object.entries(views)) v.hidden = k !== id;
  toggleSidebar(true, true);
  markActivity();
  if (keepFocus) return;
  if (id === "search") focusSearch();
  else if (id === "explorer") X.focusTree();
}

function toggleSidebar(open = !sidebarOpen, quiet) {
  sidebarOpen = open;
  document.getElementById("app").classList.toggle("nosb", !open);
  if (!quiet || innerWidth > 720) store.set("sidebar", open);
  markActivity();
  if (!open && !quiet) E.activeView()?.focus();
}

// On narrow screens the sidebar covers the editor; close it once a file opens.
on("active", (t) => { if (t && innerWidth <= 720 && sidebarOpen) toggleSidebar(false, true); });

// ---- status bar -----------------------------------------------------------------------

function item(text, title, onclick, cls = "") {
  return h(onclick ? "button" : "span", { class: "si-item " + cls, type: onclick ? "button" : null, title, onclick }, text);
}

function status() {
  const t = E.ed.active;
  const left = [item([icon("project"), app.project || "No project"], "Switch Project…", () => run("project.switch"), "proj")];
  const gs = G.scm.status;
  if (gs?.repo) {
    const star = gs.files.length ? "*" : "";
    left.push(item([icon("branch"), (gs.branch || gs.head || "no branch") + star], "Checkout Branch…", () => G.pickBranch()));
    if (gs.remote && gs.link) {
      const txt = [gs.behind ? `${gs.behind}↓` : "", gs.ahead ? `${gs.ahead}↑` : ""].filter(Boolean).join(" ");
      left.push(item([icon("sync"), txt], gs.upstream ? `Synchronize Changes with “${gs.remote}” in the Git app` : "Publish Branch", () => G.sync()));
    }
  }
  if (G.scm.busy) left.push(item([h("span", { class: "spin" }), G.scm.busy], ""));
  const dirty = E.ed.tabs.filter((x) => x.dirty).length;
  if (dirty) left.push(item([icon("dot"), `${dirty} unsaved`], "Save All (" + keyLabel(keyOf("file.saveAll")) + ")", () => E.saveAll()));
  const right = [];
  if (t && t.kind === "text") {
    const st = t.view.state, sel = st.selection.main, line = st.doc.lineAt(sel.head);
    let col = 1;
    for (let i = line.from; i < sel.head; i++) col += st.sliceDoc(i, i + 1) === "\t" ? t.indent.size - ((col - 1) % t.indent.size) : 1;
    const selected = st.selection.ranges.reduce((n, r) => n + r.to - r.from, 0);
    const cursors = st.selection.ranges.length;
    right.push(item(`Ln ${line.number}, Col ${col}` + (cursors > 1 ? ` (${cursors} selections)` : selected ? ` (${selected} selected)` : ""), "Go to Line/Column", goToLine));
    right.push(item(`${t.indent.spaces ? "Spaces" : "Tab Size"}: ${t.indent.size}`, "Select Indentation", pickIndent));
    right.push(item("UTF-8", "Encoding"));
    right.push(item(t.eol === "\n" ? "LF" : "CRLF", "Select End of Line Sequence", pickEol));
    right.push(item(languageName(t.lang), "Select Language Mode", pickLanguage));
  } else if (t && t.kind === "image") {
    right.push(item("Image Preview", ""));
  }
  ui.status.replaceChildren(h("div", { class: "sl" }, left), h("div", { class: "sr" }, right));
}

// ---- projects ----------------------------------------------------------------------------

async function loadProjects(prefer) {
  try {
    app.projects = await api("GET", "projects");
  } catch (e) {
    app.projects = [];
    toast(e.message, "error");
  }
  const name = app.projects.includes(prefer) ? prefer : app.projects.includes(app.project) ? app.project : app.projects[0] || "";
  await setProject(name);
}

async function setProject(name) {
  app.project = name;
  store.set("project", name);
  invalidateFiles();
  await X.projectChanged();
  emit("project", name);
  await E.restoreSession();
  status();
  E.refreshWelcome();
  document.title = name ? `${name} — Code` : "Code";
}

async function openProject(name) {
  if (!(await E.closeAllForSwitch())) return;
  await setProject(name);
}

const projectProblem = (v) => {
  if (!v.trim()) return "Please enter a name.";
  if (/[/\\\0]/.test(v)) return "A project name can't contain slashes.";
  if (v.startsWith(".")) return "A project name can't start with a dot.";
  if (v !== v.trim()) return "Leading or trailing whitespace detected in the name.";
  if (app.projects.includes(v)) return `A project named ${v} already exists.`;
  return "";
};

async function newProject() {
  const name = await inputBox({ title: "New Project", placeholder: "Project name", validate: projectProblem });
  if (!name) return;
  try {
    await api("POST", "projects", { name });
  } catch (e) { toast(e.message, "error"); return; }
  if (!(await E.closeAllForSwitch())) { app.projects = await api("GET", "projects"); return; }
  await loadProjects(name);
}

async function deleteProject() {
  if (!app.project) return;
  const name = app.project;
  const ok = await dialog({
    kind: "warning",
    message: `Delete the project '${name}' and all of its files?`,
    detail: "Everything in it is removed from the UC-1. This can't be undone. Download it as a ZIP first if you want a copy.",
    buttons: [{ label: "Delete Project", value: true, primary: true, danger: true }, { label: "Cancel", value: false }],
    cancel: false,
  });
  if (!ok) return;
  for (const t of [...E.ed.tabs]) await E.closeTab(t, { ask: false });
  try {
    await api("POST", "delete", { path: name });
    store.set("session:" + name, null);
    toast(`Deleted the project ${name}.`);
  } catch (e) { toast(e.message, "error"); }
  await loadProjects("");
}

// ---- commands -----------------------------------------------------------------------------

function inEditor(fn) {
  return () => {
    const v = E.activeView();
    if (v) fn(v);
  };
}

function registerCommands() {
  command("quickOpen", "Go to File…", () => quickOpen(), { key: "Mod+p|Mod+e" });
  command("cmd.palette", "Show All Commands", commandPalette, { key: "Mod+Shift+p|F1" });
  command("editor.goToLine", "Go to Line/Column…", goToLine, { key: "Mod+g", category: "Go" });
  command("file.save", "Save", () => E.save(), { key: "Mod+s", category: "File" });
  command("file.saveAll", "Save All", () => E.saveAll(), { key: "Mod+Alt+s", category: "File" });
  command("file.revert", "Revert File", () => E.revert(), { category: "File" });
  command("file.new", "New File…", () => X.newItem("file"), { key: "Alt+n", category: "File", inInput: false });
  command("folder.new", "New Folder…", () => X.newItem("folder"), { category: "File" });
  command("file.upload", "Upload Files…", () => X.pickUpload(), { category: "File" });
  command("file.uploadFolder", "Upload Folder…", () => X.pickUpload(undefined, true), { category: "File" });
  command("file.download", "Download Active File", () => { const t = E.ed.active; if (t?.path) E.download(t.path); }, { category: "File" });
  command("file.copyPath", "Copy Path of Active File", () => { const t = E.ed.active; if (t?.path) E.copy(t.path); }, { category: "File" });
  command("editor.close", "Close Editor", () => { if (E.ed.active) E.closeTab(E.ed.active); }, { key: "Alt+w", category: "View", inInput: false });
  command("editor.closeAll", "Close All Editors", () => E.closeTabs(E.ed.tabs), { key: "Alt+Shift+w", category: "View", inInput: false });
  command("editor.closeSaved", "Close Saved Editors", () => E.closeTabs(E.ed.tabs.filter((t) => !t.dirty)), { category: "View" });
  command("editor.next", "Open Next Editor", () => cycle(1), { key: "Alt+PageDown|Mod+Alt+ArrowRight", category: "View" });
  command("editor.prev", "Open Previous Editor", () => cycle(-1), { key: "Alt+PageUp|Mod+Alt+ArrowLeft", category: "View" });
  command("view.sidebar", "Toggle Primary Side Bar Visibility", () => toggleSidebar(), { key: "Mod+b", category: "View" });
  command("view.explorer", "Show Explorer", (keep) => showView("explorer", keep === true), { key: "Mod+Shift+e", category: "View" });
  command("view.search", "Search: Find in Files", () => { showView("search", true); focusSearch(); }, { key: "Mod+Shift+f", category: "Search" });
  command("view.replace", "Search: Replace in Files", () => { showView("search", true); focusSearch({ replace: true }); }, { key: "Mod+Shift+h", category: "Search" });
  command("explorer.reveal", "Reveal Active File in Explorer View", (p) => {
    const path = typeof p === "string" ? p : E.ed.active?.path;
    if (path) X.reveal(path);
  }, { category: "File" });
  command("explorer.refresh", "Refresh Explorer", () => X.refresh(), { category: "File" });
  command("explorer.collapse", "Collapse Folders in Explorer", () => X.collapseAll(), { category: "View" });
  command("editor.find", "Find", inEditor((v) => openFind(v, false)), { key: "Mod+f", category: "Edit", hidden: true, inInput: false });
  command("editor.replace", "Replace", inEditor((v) => openFind(v, true)), { key: "Mod+h", category: "Edit", inInput: false });
  command("editor.comment", "Toggle Line Comment", inEditor((v) => toggleComment(v)), { category: "Edit" });
  command("editor.foldAll", "Fold All", inEditor((v) => foldAll(v)), { category: "View" });
  command("editor.unfoldAll", "Unfold All", inEditor((v) => unfoldAll(v)), { category: "View" });
  command("editor.wrap", "Toggle Word Wrap", () => setSetting("wordWrap", !settings.wordWrap), { key: "Alt+z", category: "View", inInput: false });
  command("editor.language", "Change Language Mode", pickLanguage, { category: "View" });
  command("editor.indent", "Change Indentation", pickIndent, { category: "View" });
  command("editor.eol", "Change End of Line Sequence", pickEol, { category: "View" });
  command("editor.zoomIn", "Increase Editor Font Size", () => setSetting("fontSize", settings.fontSize + 1), { category: "View" });
  command("editor.zoomOut", "Decrease Editor Font Size", () => setSetting("fontSize", settings.fontSize - 1), { category: "View" });
  command("editor.zoomReset", "Reset Editor Font Size", () => setSetting("fontSize", 13), { category: "View" });
  command("editor.whitespace", "Toggle Render Whitespace", () => setSetting("renderWhitespace", !settings.renderWhitespace), { category: "View" });
  command("settings.open", "Open Settings", () => E.openPage("settings"), { key: "Mod+,", category: "Preferences" });
  command("settings.keys", "Open Keyboard Shortcuts", () => E.openPage("shortcuts"), { category: "Preferences" });
  command("settings.autoSave", "Toggle Auto Save", () => setSetting("autoSave", settings.autoSave === "off" ? "afterDelay" : "off"), { category: "File" });
  command("scm.view", "Show Source Control", () => showView("scm"), { key: "Mod+Shift+g", category: "View" });
  command("git.commit", "Commit", () => G.commit(), { category: "Git" });
  command("git.commitAll", "Commit All", () => G.commit(true), { category: "Git" });
  command("git.pull", "Pull", () => G.pull(), { category: "Git" });
  command("git.push", "Push", () => G.push(), { category: "Git" });
  command("git.sync", "Sync", () => G.sync(), { category: "Git" });
  command("git.clone", "Clone from Git App…", () => G.cloneRepo(), { category: "Git" });
  command("git.init", "Initialize Repository", () => G.init(), { category: "Git" });
  command("git.publish", "Publish to Git App…", () => G.publish(), { category: "Git" });
  command("git.checkout", "Checkout to…", () => G.pickBranch(), { category: "Git" });
  command("git.history", "View History", () => G.history(), { category: "Git" });
  command("project.open", "Open Project", async (name) => {
    if (typeof name !== "string" || !(await E.closeAllForSwitch())) return;
    await loadProjects(name);
  }, { hidden: true });
  command("project.new", "New Project…", newProject, { category: "Project" });
  command("project.switch", "Switch Project…", () => pickProject(openProject, newProject), { category: "Project" });
  command("project.download", "Download Project as ZIP", () => { if (app.project) E.download(app.project); }, { category: "Project" });
  command("project.delete", "Delete Project…", deleteProject, { category: "Project" });
}

function cycle(d) {
  const tabs = E.ed.tabs;
  if (tabs.length < 2) return;
  E.activate(tabs[(tabs.indexOf(E.ed.active) + d + tabs.length) % tabs.length]);
}

export { ApiError };

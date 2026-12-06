// The Source Control view: changes, staging, commits, branches, and — when
// the Git app is installed — clone, pull, push and publish. The UC-1 runs
// git (go-git in the Code app); this view only asks it.
import { h, icon, iconButton, basename, dirname, debounce, keyLabel } from "./dom.js";
import { api, q } from "./api.js";
import { app, on, emit } from "./state.js";
import { settings, store } from "./settings.js";
import { menuFrom, dialog, toast, quickPick, inputBox } from "./ui.js";
import { openFile, openDiff, ed, fileIconEl, checkExternal, closeTab } from "./editors.js";
import { run } from "./commands.js";

export const scm = { status: null, busy: "", visible: false };
let ui = {};

const LETTER = { M: "M", A: "A", D: "D", R: "R", C: "C", U: "!", "?": "U" };
const TITLE = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", C: "Copied", U: "Conflict", "?": "Untracked" };
const KIND = { M: "mod", A: "add", "?": "add", D: "del", R: "mod", C: "add", U: "conf" };

export function initScm(view) {
  ui.view = view;
  ui.msg = h("textarea", { class: "scm-msg", rows: 1, spellcheck: "true", "aria-label": "Commit message" });
  ui.commit = h("button", { class: "btn primary wide scm-commit", type: "button", onclick: () => primary() });
  ui.body = h("div", { class: "scm-body" });
  ui.head = h("div", { class: "vh" }, h("span", { class: "vt" }, "Source Control"),
    h("div", { class: "acts show" },
      iconButton("check", "Commit (Ctrl+Enter)", () => commit()),
      iconButton("refresh", "Refresh", () => refresh()),
      iconButton("more", "More Actions…", (e) => menuFrom(e.currentTarget, moreMenu()))));
  view.replaceChildren(ui.head, ui.body);
  ui.msg.addEventListener("input", () => {
    fit();
    store.set("commitMsg:" + app.project, ui.msg.value);
  });
  ui.msg.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(); }
  });
  on("project", () => { scm.status = null; ui.msg.value = store.get("commitMsg:" + app.project, ""); refresh(); });
  on("saved", () => refreshSoon());
  on("tree", () => refreshSoon());
  window.addEventListener("focus", () => refreshSoon());
  // Keep the badge and decorations fresh: often while the view is open.
  const tick = () => {
    if (!document.hidden && app.project) refresh();
    setTimeout(tick, scm.visible ? 5000 : 15000);
  };
  setTimeout(tick, 5000);
}

function fit() {
  ui.msg.style.height = "auto";
  ui.msg.style.height = Math.max(26, Math.min(ui.msg.scrollHeight, 160)) + "px";
}

export const refreshSoon = debounce(() => refresh(), 400);

export async function refresh() {
  if (!app.project) { scm.status = null; render(); return; }
  try {
    scm.status = await api("GET", "git/status?" + q({ project: app.project }));
  } catch {
    scm.status = null;
  }
  render();
  emit("git", scm.status);
  // A diff of a file that no longer has changes is stale: close it.
  const changed = new Set((scm.status?.files || []).map((f) => app.project + "/" + f.path));
  for (const t of [...ed.tabs]) if (t.kind === "diff" && !changed.has(t.path)) closeTab(t, { ask: false });
}

export function setVisible(v) {
  scm.visible = v;
  if (v) { refresh(); setTimeout(() => ui.msg.focus(), 0); }
}

// statusMap is path → "mod" | "add" | "del" | "conf" for the explorer.
export function statusMap() {
  const m = new Map();
  const st = scm.status;
  if (!st || !st.repo) return m;
  for (const f of st.files) {
    const code = f.worktree !== " " ? f.worktree : f.staging;
    m.set(app.project + "/" + f.path, { kind: KIND[code] || "mod", letter: LETTER[code] || code });
  }
  return m;
}

export const changeCount = () => (scm.status?.repo ? scm.status.files.length : 0);

// ---- actions -------------------------------------------------------------------------

async function call(label, method, path, body) {
  scm.busy = label;
  render();
  emit("git", scm.status);
  try {
    return await api(method, "git/" + path, { project: app.project, ...body });
  } catch (e) {
    toast(e.message, "error");
    return null;
  } finally {
    scm.busy = "";
    await refresh();
  }
}

const who = () => ({ name: settings.gitName || "", email: settings.gitEmail || "" });

export async function commit(all) {
  const st = scm.status;
  if (!st?.repo) return;
  const message = ui.msg.value.trim();
  if (!message) { toast("Type a commit message first."); ui.msg.focus(); return; }
  const staged = st.files.some((f) => f.staging !== " " && f.staging !== "?");
  if (!staged && !all) {
    if (!st.files.length) { toast("There are no changes to commit."); return; }
    const ok = await dialog({
      message: "There are no staged changes to commit.",
      detail: "Would you like to stage all your changes and commit them directly?",
      buttons: [{ label: "Yes", value: true, primary: true }, { label: "Cancel", value: false }],
      cancel: false,
    });
    if (!ok) return;
  }
  await saveDirtyFirst();
  const res = await call("Committing…", "POST", "commit", { message, all: !staged, ...who() });
  if (res) {
    ui.msg.value = "";
    store.set("commitMsg:" + app.project, "");
    fit();
    toast(`Committed ${res.hash}.`);
  }
}

async function saveDirtyFirst() {
  const dirty = ed.tabs.filter((t) => t.dirty && t.path?.startsWith(app.project + "/"));
  if (!dirty.length) return;
  const ok = await dialog({
    message: `Save ${dirty.length} unsaved file${dirty.length === 1 ? "" : "s"} first?`,
    detail: "Git only sees what is saved on the UC-1.",
    buttons: [{ label: "Save All", value: true, primary: true }, { label: "Continue Without Saving", value: false }],
    cancel: false,
  });
  if (ok) await run("file.saveAll");
}

async function stage(paths) { await call("Staging…", "POST", "stage", paths ? { paths } : { all: true }); }
async function unstage(paths) { await call("Unstaging…", "POST", "unstage", paths ? { paths } : { all: true }); }

async function discard(files) {
  const untracked = files.filter((f) => f.worktree === "?").length;
  const ok = await dialog({
    kind: "warning",
    message: files.length === 1
      ? `Are you sure you want to discard changes in '${basename(files[0].path)}'?`
      : `Are you sure you want to discard ALL changes in ${files.length} files?`,
    detail: (untracked ? `${untracked === files.length && files.length === 1 ? "This new file" : untracked + " new file(s)"} will be DELETED. ` : "") + "This can't be undone.",
    buttons: [{ label: untracked === files.length ? "Delete" : "Discard", value: true, primary: true, danger: true }, { label: "Cancel", value: false }],
    cancel: false,
  });
  if (!ok) return;
  const res = await call("Discarding…", "POST", "discard", { paths: files.map((f) => f.path) });
  if (res) { checkExternal(files.map((f) => app.project + "/" + f.path)); emit("tree"); }
}

export async function pull() {
  await saveDirtyFirst();
  const res = await call("Pulling…", "POST", "pull", {});
  if (res) { toast("Pulled from the Git app."); checkExternal(); emit("tree"); }
}
export async function push() {
  const res = await call("Pushing…", "POST", "push", {});
  if (res) toast("Pushed to the Git app.");
}
export async function sync() {
  const st = scm.status;
  if (st?.behind || st?.upstream) await pull();
  if (scm.status?.ahead || !scm.status?.upstream) await push();
}

export async function init() {
  if (!app.project) return;
  if (await call("Initializing…", "POST", "init", {})) toast(`${app.project} is now a Git repository.`);
}

export async function publish() {
  const st = scm.status;
  if (!st?.repo) return;
  if (!st.link) { toast("Install and start the Git app to publish this project.", "error"); return; }
  const repo = await inputBox({ title: "Publish to the Git App", placeholder: "Repository name", value: app.project,
    validate: (v) => (/^[A-Za-z0-9._-]+$/.test(v) && !v.startsWith(".") ? "" : "Use letters, digits, '.', '_' or '-'.") });
  if (!repo) return;
  if (await call("Publishing…", "POST", "publish", { repo })) toast(`Published to the Git app as ${repo}.`);
}

// cloneRepo lists the Git app's repositories and clones one into a new project.
export async function cloneRepo() {
  let repos;
  try {
    repos = await api("GET", "git/repos");
  } catch (e) {
    toast(e.status === 503 ? "Install and start the Git app to clone its repositories." : e.message, "error");
    return;
  }
  quickPick({
    placeholder: "Clone a repository from the Git app into a new project",
    source: (v) => ({
      items: repos.filter((r) => r.name.toLowerCase().includes(v.toLowerCase())).map((r) => ({
        repo: r.name, label: r.name, description: r.empty ? "empty" : r.description || "", icon: icon("project"),
        disabled: app.projects.includes(r.name),
      })),
      message: repos.length ? "" : "The Git app has no repositories yet.",
    }),
    accept: async (it) => {
      if (!it) return;
      let project = it.repo;
      if (app.projects.includes(project)) {
        project = await inputBox({ title: `A project named ${it.repo} exists`, placeholder: "Project name", value: it.repo + "-2",
          validate: (v) => (app.projects.includes(v) ? "That project exists too." : /^[^/\\.][^/\\]*$/.test(v) ? "" : "Not a valid name.") });
        if (!project) return;
      }
      scm.busy = "Cloning…";
      render();
      try {
        await api("POST", "git/clone", { repo: it.repo, project });
        toast(`Cloned ${it.repo}.`);
        run("project.open", project);
      } catch (e) {
        toast(e.message, "error");
      } finally {
        scm.busy = "";
        render();
      }
    },
  });
}

export async function pickBranch() {
  if (!scm.status?.repo) return;
  let b;
  try { b = await api("GET", "git/branches?" + q({ project: app.project })); } catch (e) { toast(e.message, "error"); return; }
  quickPick({
    placeholder: "Select a branch to check out",
    source: (v) => {
      const f = v.toLowerCase();
      const items = [];
      if (v && !b.local.includes(v)) items.push({ create: v, label: `Create new branch '${v}'`, icon: icon("newFile") });
      else items.push({ create: "", label: "Create new branch…", icon: icon("newFile") });
      b.local.filter((n) => n.toLowerCase().includes(f)).forEach((n, i) => items.push({ branch: n, label: n, description: n === b.current ? "current" : "", group: i === 0 ? "branches" : "", separator: i === 0 }));
      b.remote.filter((n) => n.toLowerCase().includes(f)).forEach((n, i) => items.push({ branch: n, label: "origin/" + n, description: "Git app", group: i === 0 ? "remote branches" : "", separator: i === 0 }));
      return { items };
    },
    accept: async (it, v) => {
      if (!it) return;
      if ("create" in it) {
        const name = it.create || (await inputBox({ title: "Create Branch", placeholder: "Branch name" }));
        if (name) await call("Creating branch…", "POST", "checkout", { branch: name, create: true });
      } else if (it.branch !== b.current) {
        await call("Switching branch…", "POST", "checkout", { branch: it.branch });
        checkExternal();
        emit("tree");
      }
    },
  });
}

export async function history() {
  let log;
  try { log = await api("GET", "git/log?" + q({ project: app.project })); } catch (e) { toast(e.message, "error"); return; }
  quickPick({
    placeholder: log.length ? `History of ${scm.status?.branch || "HEAD"}` : "No commits yet",
    source: (v) => ({
      items: log.filter((c) => (c.message + c.hash + c.author).toLowerCase().includes(v.toLowerCase()))
        .map((c) => ({ label: c.message.split("\n")[0], description: `${c.hash} · ${c.author} · ${new Date(c.when).toLocaleString()}` })),
    }),
    accept: () => false,
  });
}

function moreMenu() {
  const st = scm.status;
  const repo = !!st?.repo, link = !!st?.link, remote = !!st?.remote;
  return [
    { label: "Pull", run: pull, disabled: !repo || !remote || !link },
    { label: "Push", run: push, disabled: !repo || !remote || !link },
    { label: "Clone from Git App…", run: cloneRepo, disabled: !link },
    { label: "Publish to Git App…", run: publish, disabled: !repo || remote || !link },
    "-",
    { label: "Commit All", run: () => commit(true), disabled: !repo },
    { label: "Stage All Changes", run: () => stage(null), disabled: !repo },
    { label: "Unstage All Changes", run: () => unstage(null), disabled: !repo },
    "-",
    { label: "Checkout to…", run: pickBranch, disabled: !repo },
    { label: "View History", run: history, disabled: !repo },
    "-",
    { label: "Initialize Repository", run: init, disabled: repo || !app.project },
  ];
}

// The big button does the obvious next thing, like VS Code's.
function primaryAction() {
  const st = scm.status;
  if (!st?.repo) return null;
  const changes = st.files.length;
  if (changes || !st.link) return { label: "Commit", run: () => commit(), icon: "check" };
  if (!st.remote) return { label: "Publish to Git App", run: publish, icon: "upload" };
  if (st.ahead || st.behind || !st.upstream) {
    const parts = [st.behind ? `${st.behind}↓` : "", st.ahead ? `${st.ahead}↑` : ""].filter(Boolean).join(" ");
    return { label: st.upstream ? `Sync Changes ${parts}` : "Publish Branch", run: sync, icon: "sync" };
  }
  return { label: "Commit", run: () => commit(), icon: "check", disabled: true };
}
function primary() { const a = primaryAction(); if (a && !a.disabled) a.run(); }

// ---- rendering ---------------------------------------------------------------------------

export function render() {
  if (!ui.body) return;
  const st = scm.status;
  const kids = [];
  if (scm.busy) kids.push(h("div", { class: "scm-busy" }, h("span", { class: "spin" }), scm.busy));
  if (!app.project) {
    kids.push(h("div", { class: "viewmsg" }, h("p", {}, "Open a project to use source control.")));
  } else if (!st) {
    kids.push(h("div", { class: "viewmsg" }, h("p", {}, "Loading…")));
  } else if (!st.repo) {
    kids.push(h("div", { class: "viewmsg" },
      h("p", {}, "The project isn't a Git repository yet. You can initialize it to track changes and commit."),
      h("button", { class: "btn primary wide", type: "button", onclick: init }, "Initialize Repository"),
      st.link
        ? [h("p", {}, "Or clone a repository kept in the Git app into a new project."),
          h("button", { class: "btn wide", type: "button", onclick: cloneRepo }, "Clone from Git App…")]
        : h("p", { class: "dim" }, "Install and start the Git app to clone, pull and push repositories kept on this UC-1.")));
  } else {
    const a = primaryAction();
    ui.msg.placeholder = `Message (${keyLabel("Mod+Enter")} to commit${st.branch ? ` on "${st.branch}"` : ""})`;
    ui.commit.replaceChildren(icon(a.icon), h("span", {}, a.label));
    ui.commit.disabled = !!a.disabled || !!scm.busy;
    kids.push(h("div", { class: "scm-top" }, ui.msg, ui.commit));
    if (!st.link && st.remote) kids.push(h("p", { class: "scm-note" }, "The Git app isn't running: pull and push are unavailable."));
    const staged = st.files.filter((f) => f.staging !== " " && f.staging !== "?");
    const changes = st.files.filter((f) => f.worktree !== " ");
    if (staged.length) {
      kids.push(group("Staged Changes", staged, true, [
        iconButton("minus", "Unstage All Changes", (e) => { e.stopPropagation(); unstage(null); })]));
    }
    kids.push(group("Changes", changes, false, [
      iconButton("discard", "Discard All Changes", (e) => { e.stopPropagation(); discard(changes); }, { disabled: !changes.length }),
      iconButton("plus", "Stage All Changes", (e) => { e.stopPropagation(); stage(null); }, { disabled: !changes.length })]));
    if (!st.files.length) kids.push(h("p", { class: "scm-note" }, "No changes. " + (st.remote ? `Connected to “${st.remote}” in the Git app.` : "")));
  }
  ui.body.replaceChildren(...kids.flat(Infinity).filter(Boolean));
  if (document.activeElement !== ui.msg) fit();
}

const collapsed = new Set();
function group(title, files, staged, actions) {
  const open = !collapsed.has(title);
  const head = h("div", { class: "scm-group", role: "button", tabindex: "0", onclick: () => { if (open) collapsed.add(title); else collapsed.delete(title); render(); } },
    h("span", { class: "tw" }, icon(open ? "down" : "right")),
    h("span", { class: "nm" }, title),
    h("span", { class: "grow" }),
    h("span", { class: "acts" }, actions),
    h("span", { class: "badge" }, String(files.length)));
  return [head, open ? files.map((f) => fileRow(f, staged)) : null];
}

function fileRow(f, staged) {
  const code = staged ? f.staging : f.worktree;
  const full = app.project + "/" + f.path;
  const deleted = code === "D";
  return h("div", { class: "scm-file " + (KIND[code] || "mod"), title: `${f.path} • ${TITLE[code] || code}${staged ? " (staged)" : ""}`,
    onclick: () => openDiff(full, { staged, code }) },
  fileIconEl(basename(f.path)),
  h("span", { class: "nm" + (deleted ? " strike" : "") }, basename(f.path)),
  h("span", { class: "sdir" }, dirname(f.path)),
  h("span", { class: "grow" }),
  h("span", { class: "acts" },
    deleted ? null : iconButton("file", "Open File", (e) => { e.stopPropagation(); openFile(full); }),
    staged
      ? iconButton("minus", "Unstage Changes", (e) => { e.stopPropagation(); unstage([f.path]); })
      : [iconButton("discard", "Discard Changes", (e) => { e.stopPropagation(); discard([f]); }),
        iconButton("plus", "Stage Changes", (e) => { e.stopPropagation(); stage([f.path]); })]),
  h("span", { class: "scm-letter" }, LETTER[code] || code));
}

// The library, and opening a project in the workspace.
import * as api from "./api.js";
import { el, button, glyph, toast, pickFiles } from "./ui.js";
import { workspace, starter } from "./workspace.js";
import { scriptFromMat } from "./matread.js";

const app = document.getElementById("app");
let leave = null;
let showTrash = false;

const guard = async (fn) => {
  try { await fn(); } catch (e) { toast(e.message, true); }
};

async function newProject() {
  const p = await api.create("Untitled project");
  const c = starter();
  await api.update(p.id, { content: JSON.stringify(c), revision: p.revision, blobs: [] });
  location.hash = p.id;
}

const scriptName = (n) => {
  let base = n.replace(/\.m$/i, "").replace(/[^A-Za-z0-9_]/g, "_");
  if (!/^[A-Za-z_]/.test(base)) base = "s" + base;
  return base + ".m";
};

// Makes a project from files: .m files become scripts, the rest data files.
async function importFiles(files) {
  files = [...files].filter(Boolean);
  if (!files.length) return;
  const first = files[0].name.replace(/\.[^.]*$/, "") || "Imported";
  const p = await api.create(first);
  const content = { v: 1, files: [], data: [], open: [], active: "" };
  const blobs = [];
  for (const f of files) {
    if (f.size > 8 * 1024 * 1024) { toast(`${f.name} is larger than 8 MB and was skipped`, true); continue; }
    if (/\.m$/i.test(f.name)) content.files.push({ name: scriptName(f.name), text: await f.text() });
    else {
      const parts = await api.putBlob(p.id, f);
      blobs.push(...parts);
      content.data.push({ name: f.name.replace(/[^A-Za-z0-9_.-]/g, "_"), size: f.size, blobs: parts });
      const mat = await scriptFromMat(f).catch(() => null);
      if (mat) content.files.push({ name: mat.name, text: mat.text });
    }
  }
  if (!content.files.length && !content.data.length) { await api.update(p.id, { trashed: true }); return; }
  content.active = content.files[0]?.name || content.data[0].name;
  content.open = [content.active];
  await api.update(p.id, { content: JSON.stringify(content), revision: p.revision, blobs });
  location.hash = p.id;
}

const importPicked = async () => importFiles(await pickFiles(".m,.csv,.txt,.dat,.tsv,.json,.mat,text/*"));

async function library() {
  const docs = await api.list();
  const search = el("input", { type: "search", placeholder: "Search projects", ariaLabel: "Search projects" });
  const grid = el("div", { className: "md-grid" });
  const tabs = el("nav", { className: "tabs", ariaLabel: "Projects" });
  const act = (fn) => guard(fn).then(route);

  const draw = () => {
    const q = search.value.toLowerCase();
    const live = docs.filter((d) => !d.trashed), gone = docs.filter((d) => d.trashed);
    const tab = (label, count, on, value) => el("a", { className: on ? "on" : "", tabIndex: 0, textContent: `${label} ${count}`, onclick: () => { showTrash = value; draw(); }, onkeydown: (e) => e.key === "Enter" && (showTrash = value, draw()) });
    tabs.replaceChildren(...(docs.length ? [tab("Projects", live.length, !showTrash, false), tab("Recently deleted", gone.length, showTrash, true)] : []));
    tabs.hidden = !docs.length;
    const shown = (showTrash ? gone : live).filter((d) => d.name.toLowerCase().includes(q));
    grid.replaceChildren(...shown.map((d) => {
      const thumb = el("div", { className: "thumb" });
      if (d.thumb) thumb.append(el("img", { src: d.thumb, alt: "" }));
      else thumb.append(glyph("box"));
      const info = [el("div", { className: "thumb" }), el("strong", { textContent: d.name }), el("small", { textContent: [d.summary, new Date(d.updated).toLocaleDateString()].filter(Boolean).join(" · ") })];
      info[0] = thumb;
      let armed = false;
      const forever = button("Delete forever", () => {
        if (!armed) { armed = true; forever.textContent = "Click again to delete"; return; }
        act(() => api.remove(d.id));
      }, "danger");
      const open = el("button", { type: "button", className: "open", ariaLabel: "Open " + d.name, onclick: () => !showTrash && (location.hash = d.id) }, ...info);
      return el("article", { className: "card" }, open, el("div", { className: "row" }, ...(showTrash
        ? [button("Restore", () => act(() => api.update(d.id, { trashed: false })), "quiet"), forever]
        : [button("Delete", () => act(() => api.update(d.id, { trashed: true })), "quiet")])));
    }));
    if (!shown.length) {
      if (showTrash || q) grid.append(el("p", { className: "md-line", textContent: showTrash && !q ? "Nothing deleted." : "No project matches." }));
      else grid.append(el("div", { className: "uc-blank", style: "grid-column:1/-1" }, glyph("box"), el("p", { textContent: "No projects here yet." }),
        el("div", { className: "actions" }, button("New project", () => guard(newProject)), button("Import", () => guard(importPicked), "quiet")),
        el("p", { className: "small", textContent: "You can drop .m scripts and .csv files here." })));
    }
  };
  search.oninput = draw;
  const tool = el("div", { className: "uc-tool" }, search, el("div", { className: "r" },
    button("Import", () => guard(importPicked), "quiet", "import"), button("New project", () => guard(newProject), "", "new")));
  app.replaceChildren(el("div", { className: "md-lib" }, tool, tabs, grid));
  draw();
}

async function route() {
  if (leave) {
    const close = leave;
    leave = null;
    await close();
  }
  const id = location.hash.slice(1);
  document.body.classList.toggle("editing", !!id);
  try {
    if (id) leave = await workspace(app, id);
    else await library();
  } catch (e) {
    toast(e.message, true);
    console.error(e);
    if (id) location.hash = "";
  }
}

addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => {
  e.preventDefault();
  if (location.hash.length <= 1) guard(() => importFiles(e.dataTransfer.files));
});
addEventListener("hashchange", route);
route();

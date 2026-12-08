// The document library: a source-list sidebar (all documents, folders,
// recently deleted), a grid or list of document cards, search, sort,
// templates for new documents, import and per-document actions.
import { h, tool, tip, menu, sheet, toast, confirmSheet, promptSheet, relTime, segmented, esc } from "./ui.js";
import { icon } from "./icons.js";
import { api } from "./api.js";
import { TEMPLATES, previewOf } from "./templates.js";
import { PAGE_SIZES } from "./model.js";

const ACCEPT = ".docx,.odt,.md,.markdown,.html,.htm,.txt,.rtf";

function lget(k, d) { try { return localStorage.getItem(k) || d; } catch { return d; } }
function lset(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } }

// thumb draws a miniature page from preview lines.
export function thumb(preview, pageKey) {
  const [size, orient] = String(pageKey || "letter-portrait").split("-");
  const ps = PAGE_SIZES[size] || PAGE_SIZES.letter;
  const ratio = orient === "landscape" ? ps.w / ps.h : ps.h / ps.w;
  const page = h("div.thumb", { style: `aspect-ratio: 1 / ${ratio.toFixed(3)}` });
  const inner = h("div.thumb-in");
  let n = 0;
  for (const l of preview || []) {
    if (l.s === "table") { inner.append(h("div.th-table", h("i"), h("i"), h("i"))); continue; }
    if (l.s === "hr") { inner.append(h("div.th-hr")); continue; }
    const line = h("div.th-line.th-" + (l.s || "body") + (l.l ? ".th-list" : ""), { style: l.a ? `text-align:${l.a}` : null }, l.t || " ");
    inner.append(line);
    if (++n > 16) break;
  }
  page.append(inner);
  return page;
}

function boxIcon() {
  const s = h("span.lib-box");
  s.innerHTML = icon("doc");
  return s;
}

export class Library {
  constructor(root, hooks) {
    this.root = root;
    this.hooks = hooks;
    this.data = { folders: [], docs: [], deleted: [] };
    this.place = lget("docs.place", "all");
    this.sort = lget("docs.sort", "date");
    this.view = lget("docs.view", "grid");
    this.query = "";
    this.build();
    this.load();
  }

  build() {
    this.root.replaceChildren();
    document.title = "Docs";
    this.side = h("nav.lib-side", { "aria-label": "Library" });
    this.head = h("div.lib-head");
    this.grid = h("div.lib-grid", { role: "list" });
    this.main = h("main.lib-main", this.grid);
    this.el = h("div.library", this.head, h("div.lib-body", this.side, this.main));
    this.root.append(this.el);
    // Drop files anywhere to import them.
    this.el.addEventListener("dragover", (e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); this.el.classList.add("drop"); } });
    this.el.addEventListener("dragleave", (e) => { if (e.target === this.el || !this.el.contains(e.relatedTarget)) this.el.classList.remove("drop"); });
    this.el.addEventListener("drop", (e) => {
      this.el.classList.remove("drop");
      if (e.dataTransfer.files.length) { e.preventDefault(); this.importFiles(e.dataTransfer.files); }
    });
    this.onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && this.search) { e.preventDefault(); this.search.focus(); }
      if ((e.metaKey || e.ctrlKey) && e.altKey && e.key.toLowerCase() === "n") { e.preventDefault(); this.newDoc(); }
    };
    document.addEventListener("keydown", this.onKey);
  }

  destroy() { document.removeEventListener("keydown", this.onKey); }

  async load() {
    try {
      this.data = await api.library();
    } catch (err) {
      this.grid.replaceChildren(h("p.lib-empty.err", err.message));
      return;
    }
    if (this.place.startsWith("f:") && !this.data.folders.some((f) => "f:" + f.id === this.place)) this.place = "all";
    this.render();
  }

  setPlace(p) {
    this.place = p;
    lset("docs.place", p);
    this.query = "";
    this.render();
  }

  renderSide() {
    const item = (place, ic, label, count, extra = {}) => {
      const b = h("button.src-item" + (this.place === place ? ".on" : ""), { type: "button", onclick: () => this.setPlace(place), ...extra });
      b.innerHTML = icon(ic) + `<span class="src-l">${esc(label)}</span>` + (count != null ? `<span class="src-n">${count}</span>` : "");
      return b;
    };
    const d = this.data;
    const folders = d.folders.map((f) => {
      const b = item("f:" + f.id, "folder", f.name, d.docs.filter((x) => x.folder === f.id).length);
      b.addEventListener("contextmenu", (e) => { e.preventDefault(); this.folderMenu(f, { x: e.clientX, y: e.clientY }); });
      b.addEventListener("dragover", (e) => { if (e.dataTransfer.types.includes("text/x-doc")) { e.preventDefault(); b.classList.add("drop"); } });
      b.addEventListener("dragleave", () => b.classList.remove("drop"));
      b.addEventListener("drop", (e) => { b.classList.remove("drop"); const id = e.dataTransfer.getData("text/x-doc"); if (id) { e.preventDefault(); this.move(id, f.id); } });
      return b;
    });
    const all = item("all", "doc", "All documents", d.docs.length);
    all.addEventListener("dragover", (e) => { if (e.dataTransfer.types.includes("text/x-doc")) e.preventDefault(); });
    all.addEventListener("drop", (e) => { const id = e.dataTransfer.getData("text/x-doc"); if (id) { e.preventDefault(); this.move(id, ""); } });
    const addFolder = h("button.src-add", { type: "button", onclick: () => this.newFolder() });
    addFolder.innerHTML = icon("plus") + "<span>New folder</span>";
    this.side.replaceChildren(
      all,
      item("recent", "clock", "Recents"),
      h("div.src-h", "Folders"),
      ...folders,
      addFolder,
      h("div.src-sp"),
      item("trash", "trash", "Recently deleted", d.deleted.length || null));
  }

  current() {
    const d = this.data;
    let list;
    if (this.place === "trash") list = d.deleted;
    else if (this.place === "recent") list = d.docs.slice(0, 12);
    else if (this.place.startsWith("f:")) list = d.docs.filter((x) => x.folder === this.place.slice(2));
    else list = d.docs;
    list = [...list];
    if (this.place !== "recent") {
      if (this.sort === "name") list.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" }));
      else if (this.sort === "created") list.sort((a, b) => new Date(b.created) - new Date(a.created));
      else list.sort((a, b) => new Date(b.updated) - new Date(a.updated));
    }
    return list;
  }

  placeName() {
    if (this.place === "trash") return "Recently deleted";
    if (this.place === "recent") return "Recents";
    if (this.place.startsWith("f:")) { const f = this.data.folders.find((x) => "f:" + x.id === this.place); return f ? f.name : "Folder"; }
    return "All documents";
  }

  renderHead() {
    const search = h("input.lib-search", { type: "search", placeholder: "Search titles and text", "aria-label": "Search documents", value: this.query });
    let timer;
    search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => this.runSearch(search.value), 200); });
    this.search = search;
    const sort = h("button.tb.pick", { type: "button", onclick: () => menu(sort, [
      { label: "Date edited", checked: this.sort === "date", run: () => { this.sort = "date"; lset("docs.sort", "date"); this.render(); } },
      { label: "Date created", checked: this.sort === "created", run: () => { this.sort = "created"; lset("docs.sort", "created"); this.render(); } },
      { label: "Name", checked: this.sort === "name", run: () => { this.sort = "name"; lset("docs.sort", "name"); this.render(); } },
    ]) }, "Sort: " + { date: "Date edited", created: "Date created", name: "Name" }[this.sort]);
    sort.append(document.createRange().createContextualFragment(icon("chevronDown", "caret")));
    const viewSeg = segmented([{ value: "grid", label: "Icons", icon: "grid" }, { value: "list", label: "List", icon: "list" }], this.view, (v) => { this.view = v; lset("docs.view", v); this.renderGrid(); }, "View");
    const sideBtn = tool("sidebar", "Show folders", () => this.el.classList.toggle("side-shown"));
    sideBtn.classList.add("lib-side-btn");
    const importBtn = h("button.quiet", { type: "button", onclick: () => this.pickImport() });
    importBtn.innerHTML = icon("upload") + "<span>Import</span>";
    tip(importBtn, "Import Word, OpenDocument, Markdown, HTML, RTF or text files");
    const newBtn = h("button", { type: "button", onclick: () => this.newDoc() });
    newBtn.innerHTML = icon("plus") + "<span>New document</span>";
    const actions = this.place === "trash"
      ? [h("button.danger", { type: "button", disabled: !this.data.deleted.length, onclick: () => this.emptyTrash() }, "Empty")]
      : [importBtn, newBtn];
    this.head.replaceChildren(
      h("div.lib-bar", sideBtn, search, h("span.lib-spacer"), sort, viewSeg, ...actions),
      ...(this.place === "trash" ? [h("p.lib-note", "Documents here are removed for good after 30 days.")] : []));
  }

  async runSearch(q) {
    this.query = q;
    if (!q.trim()) { this.hits = null; this.renderGrid(); return; }
    try {
      const res = await api.search(q);
      if (this.query !== q) return;
      this.hits = res.hits;
      this.renderGrid();
    } catch (err) { toast(err.message, { bad: true }); }
  }

  render() {
    this.hits = null;
    this.renderSide();
    this.renderHead();
    this.renderGrid();
  }

  renderGrid() {
    const trash = this.place === "trash";
    const list = this.hits || this.current();
    this.grid.className = "lib-grid " + (this.view === "list" ? "as-list" : "as-grid");
    if (!list.length) {
      const empty = this.hits ? h("p.lib-empty", "No documents match.") :
        trash ? h("p.lib-empty", "Nothing here. Deleted documents stay for 30 days.") :
          h("div.lib-empty", boxIcon(), h("p", "No documents here yet."), h("div.lib-actions", h("button", { type: "button", onclick: () => this.newDoc() }, "New document"), h("button.quiet", { type: "button", onclick: () => this.pickImport() }, "Import a file")), h("p.small.muted", "Or drop .docx, .odt, .md, .html, .rtf or .txt files here."));
      this.grid.replaceChildren(empty);
      return;
    }
    const items = list.map((m) => this.card(m, trash));
    if (this.view === "list") {
      this.grid.replaceChildren(h("div.list-head", h("span", "Name"), h("span", "Edited"), h("span", "Words")), ...items);
    } else this.grid.replaceChildren(...items);
  }

  card(m, trash) {
    const open = () => (trash ? this.trashMenu(m, card) : this.hooks.open(m.id));
    const card = h("div.doc-card", { role: "listitem", tabindex: "0", "data-id": m.id, draggable: !trash });
    const title = h("div.dc-title", m.title);
    const sub = h("div.dc-sub", m.snippet ? m.snippet : (trash ? "Deleted " + relTime(m.deleted) : relTime(m.updated)));
    if (this.view === "list") {
      card.classList.add("row");
      const ic = h("span.dc-ic");
      ic.innerHTML = icon("doc");
      card.append(h("div.dc-name", ic, h("div", title, m.snippet ? sub : null)), h("div.dc-date", trash ? relTime(m.deleted) : relTime(m.updated)), h("div.dc-words", (m.words || 0).toLocaleString()));
    } else {
      card.append(h("div.dc-thumb", thumb(m.preview, m.page)), title, sub);
    }
    card.addEventListener("click", (e) => { if (!e.target.closest(".dc-more")) open(); });
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter") open();
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); if (!trash) this.trash(m); }
      if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); trash ? this.trashMenu(m, card) : this.docMenu(m, card); }
    });
    card.addEventListener("contextmenu", (e) => { e.preventDefault(); trash ? this.trashMenu(m, { x: e.clientX, y: e.clientY }) : this.docMenu(m, { x: e.clientX, y: e.clientY }); });
    card.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/x-doc", m.id); e.dataTransfer.effectAllowed = "move"; });
    const more = h("button.dc-more", { type: "button", "aria-label": "More actions", onclick: (e) => { e.stopPropagation(); trash ? this.trashMenu(m, more) : this.docMenu(m, more); } });
    more.innerHTML = icon("more");
    card.append(more);
    return card;
  }

  docMenu(m, at) {
    const folders = this.data.folders;
    menu(at, [
      { label: "Open", icon: "doc", run: () => this.hooks.open(m.id) },
      { label: "Rename…", icon: "rename", run: () => this.rename(m) },
      { label: "Duplicate", icon: "duplicate", run: () => this.duplicate(m) },
      { label: "Move to", icon: "move", sub: [
        { label: "All documents (no folder)", checked: !m.folder, run: () => this.move(m.id, "") },
        ...folders.map((f) => ({ label: f.name, checked: m.folder === f.id, run: () => this.move(m.id, f.id) })),
        "-",
        { label: "New folder…", run: async () => { const f = await this.newFolder(); if (f) this.move(m.id, f.id); } },
      ] },
      { label: "Download as", icon: "download", sub: [
        { label: "Word document (.docx)", run: () => this.download(m, "docx") },
        { label: "Markdown (.md)", run: () => this.download(m, "md") },
        { label: "Web page (.html)", run: () => this.download(m, "html") },
        { label: "Plain text (.txt)", run: () => this.download(m, "txt") },
      ] },
      "-",
      { label: "Delete", icon: "trash", danger: true, run: () => this.trash(m) },
    ]);
  }

  trashMenu(m, at) {
    menu(at, [
      { label: "Restore", icon: "restore", run: () => this.restore(m) },
      { label: "Delete now…", icon: "trash", danger: true, run: () => this.purge(m) },
    ]);
  }

  folderMenu(f, at) {
    menu(at, [
      { label: "Rename…", icon: "rename", run: async () => { const n = await promptSheet("Rename folder", "Name", f.name, "Rename"); if (n) { try { await api.renameFolder(f.id, n); this.load(); } catch (err) { toast(err.message, { bad: true }); } } } },
      { label: "Delete folder…", icon: "trash", danger: true, run: async () => {
        if (!(await confirmSheet(`Delete “${f.name}”?`, "The documents in it are kept and move to All documents.", "Delete folder", { danger: true }))) return;
        try { await api.deleteFolder(f.id); if (this.place === "f:" + f.id) this.place = "all"; this.load(); } catch (err) { toast(err.message, { bad: true }); }
      } },
    ]);
  }

  async newFolder() {
    const name = await promptSheet("New folder", "Name", "New folder", "Create");
    if (!name) return null;
    try {
      const f = await api.addFolder(name);
      await this.load();
      return f;
    } catch (err) { toast(err.message, { bad: true }); return null; }
  }

  async rename(m) {
    const n = await promptSheet("Rename document", "Name", m.title, "Rename");
    if (!n) return;
    try { await api.rename(m.id, n); this.load(); } catch (err) { toast(err.message, { bad: true }); }
  }

  async duplicate(m) {
    try { await api.duplicate(m.id); toast("Duplicated."); this.load(); } catch (err) { toast(err.message, { bad: true }); }
  }

  async move(id, folder) {
    try { await api.move(id, folder); this.load(); } catch (err) { toast(err.message, { bad: true }); }
  }

  async trash(m) {
    try {
      await api.trash(m.id);
      toast(`“${m.title}” moved to Recently deleted.`, { action: { label: "Undo", run: async () => { await api.restore(m.id); this.load(); } } });
      this.load();
    } catch (err) { toast(err.message, { bad: true }); }
  }

  async restore(m) {
    try { await api.restore(m.id); toast("Restored."); this.load(); } catch (err) { toast(err.message, { bad: true }); }
  }

  async purge(m) {
    if (!(await confirmSheet(`Delete “${m.title}” now?`, "It is removed from this UC-1 with its pictures and versions. This cannot be undone.", "Delete", { danger: true }))) return;
    try { await api.purge(m.id); this.load(); } catch (err) { toast(err.message, { bad: true }); }
  }

  async emptyTrash() {
    const n = this.data.deleted.length;
    if (!(await confirmSheet("Empty Recently deleted?", `${n} ${n === 1 ? "document is" : "documents are"} removed from this UC-1 for good. This cannot be undone.`, "Empty", { danger: true }))) return;
    try { await api.emptyTrash(); this.load(); } catch (err) { toast(err.message, { bad: true }); }
  }

  async download(m, fmt) {
    try {
      const res = await api.read(m.id);
      const io = await import("./io/export.js");
      await io.downloadEnvelope(res.doc, m.id, m.title, fmt);
    } catch (err) { toast(err.message || "Export failed.", { bad: true }); }
  }

  folderForNew() { return this.place.startsWith("f:") ? this.place.slice(2) : ""; }

  newDoc() {
    const grid = h("div.tpl-grid", { role: "list" });
    let s;
    for (const tpl of TEMPLATES) {
      const env = tpl.build();
      const b = h("button.tpl", { type: "button", role: "listitem", onclick: async () => { s.close(); await this.createFrom(env, tpl.id === "blank" ? "Untitled" : tpl.name, tpl.id === "blank"); } },
        thumb(previewOf(env), `${env.page.size}-${env.page.orientation}`), h("span", tpl.name));
      grid.append(b);
    }
    s = sheet("Choose a template", grid, [{ label: "Cancel", quiet: true }], { wide: true });
  }

  async createFrom(env, title, auto) {
    env.settings.autoTitle = !!auto;
    try {
      const m = await api.create({ title, folder: this.folderForNew(), doc: env, preview: previewOf(env), page: `${env.page.size}-${env.page.orientation}`, words: 0, text: "" });
      this.hooks.open(m.id);
    } catch (err) { toast(err.message, { bad: true }); }
  }

  pickImport() {
    const input = h("input", { type: "file", accept: ACCEPT, multiple: true, style: "display:none" });
    input.onchange = () => { this.importFiles(input.files); input.remove(); };
    document.body.append(input);
    input.click();
  }

  async importFiles(files) {
    files = [...files];
    if (!files.length) return;
    const io = await import("./io/import.js");
    let last = null;
    for (const f of files) {
      try {
        toast(`Importing ${f.name}…`);
        last = await io.importToDevice(f, this.folderForNew());
      } catch (err) {
        toast(`${f.name}: ${err.message || "could not be imported."}`, { bad: true, time: 6000 });
      }
    }
    await this.load();
    if (last && files.length === 1) this.hooks.open(last.id);
  }
}

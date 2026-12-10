// Books: the library. Everything from the device is shown with textContent,
// never as HTML, so a title or an author name cannot run script.

const PART = 4 << 20;

const S = {
  books: [],
  folders: [],
  prefs: { view: "grid", sort: "title", fontSize: 18, width: "narrow" },
  sel: new Set(),
  scope: { kind: "all" },
  query: "",
  busy: false,
};

const $ = (sel, root = document) => root.querySelector(sel);
const mainEl = $("#main");
const sideEl = $("#side");
const selbarEl = $("#selbar");
const dialogEl = $("#dialog");
const msgEl = $("#msg");

// --- helpers ---------------------------------------------------------------

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "value") n.value = v;
    else if (k === "checked") n.checked = !!v;
    else if (k === "disabled") n.disabled = !!v;
    else n.setAttribute(k, v === true ? "" : String(v));
  }
  for (const k of kids.flat()) {
    if (k == null || k === false) continue;
    n.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return n;
}

// Icons are fixed markup written here, never taken from the server.
const ICONS = {
  book: '<rect x="3" y="2.5" width="10" height="11" rx="1.5"/><path d="M6 2.5v11M9 5.5h2.5"/>',
  heart: '<path d="M8 13s-5-3.1-5-6.8C3 4.4 4.6 3 6.3 3 7.2 3 8 3.5 8 3.5S8.8 3 9.7 3C11.4 3 13 4.4 13 6.2 13 9.9 8 13 8 13z"/>',
  trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5"/>',
  restore: '<path d="M4 8a4 4 0 1 0 1.2-2.8M4 3v2.5h2.5"/>',
  folder: '<path d="M2.5 4.5a1 1 0 0 1 1-1h2.5l1.5 1.5h5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/>',
  tag: '<path d="M2.5 8.2V3.5a1 1 0 0 1 1-1h4.7l5.3 5.3-5.7 5.7z"/><circle cx="5.5" cy="5.5" r="0.9"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  up: '<path d="M8 13.5V4M4.5 7.5 8 4l3.5 3.5M3 2.5h10"/>',
  check: '<path d="M3.5 8.5 6.5 11.5 12.5 4.5"/>',
  box: '<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M2.5 6.5h11M6.5 6.5v7"/>',
};

function icon(name, cls = "uc-i") {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("class", cls);
  s.setAttribute("viewBox", "0 0 16 16");
  s.setAttribute("aria-hidden", "true");
  // The markup is one of the fixed paths above.
  s.innerHTML = ICONS[name] || "";
  return s;
}

function bytes(n) {
  if (n < 1 << 20) return Math.max(1, Math.round(n / 1024)) + " KB";
  if (n < 1 << 30) return (n / (1 << 20)).toFixed(1) + " MB";
  return (n / (1 << 30)).toFixed(2) + " GB";
}

function dateText(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function toast(text, kind = "ok") {
  const p = el("p", { class: kind, role: kind === "err" ? "alert" : "status", text });
  msgEl.replaceChildren(p);
  clearTimeout(toast.t);
  if (kind !== "err") toast.t = setTimeout(() => { if (msgEl.contains(p)) msgEl.replaceChildren(); }, 6000);
}

async function call(method, path, body) {
  const init = { method, credentials: "same-origin", headers: {} };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return finish(await fetch(path, init));
}

async function finish(res) {
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new Error((data && data.error) || `Something went wrong (${res.status}).`);
  return data;
}

// --- data ------------------------------------------------------------------

async function load() {
  const data = await call("GET", "api/shelf");
  S.books = data.books;
  S.folders = data.folders;
  S.prefs = { ...S.prefs, ...data.prefs };
  S.sel = new Set([...S.sel].filter((id) => S.books.some((b) => b.id === id)));
  render();
}

function folderName(id) {
  const f = S.folders.find((x) => x.id === id);
  return f ? f.name : "";
}

function tagCounts() {
  const m = new Map();
  for (const b of S.books) if (!b.trashed) for (const t of b.tags) m.set(t, (m.get(t) || 0) + 1);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function inScope(b) {
  if (S.scope.kind === "trash") return b.trashed;
  if (b.trashed) return false;
  switch (S.scope.kind) {
    case "fav": return b.favorite;
    case "reading": return b.progress > 0 && !b.finished;
    case "finished": return b.finished;
    case "folder": return b.folder === S.scope.id;
    case "tag": return b.tags.includes(S.scope.name);
    default: return true;
  }
}

function visibleBooks() {
  const q = S.query.trim().toLowerCase();
  const list = S.books.filter((b) => inScope(b) && (!q
    || b.title.toLowerCase().includes(q)
    || b.author.toLowerCase().includes(q)
    || b.tags.some((t) => t.includes(q))));
  const cmp = {
    title: (a, b) => a.title.localeCompare(b.title),
    author: (a, b) => (a.author || "￿").localeCompare(b.author || "￿") || a.title.localeCompare(b.title),
    added: (a, b) => (b.added || "").localeCompare(a.added || ""),
    read: (a, b) => (b.opened || "").localeCompare(a.opened || "") || a.title.localeCompare(b.title),
  }[S.prefs.sort] || ((a, b) => a.title.localeCompare(b.title));
  return list.sort(cmp);
}

// --- rendering -------------------------------------------------------------

function render() {
  renderToolbar();
  renderSide();
  renderSelBar();
  renderMain();
}

function renderToolbar() {
  const trash = S.scope.kind === "trash";
  $("#add").hidden = trash;
  $("#export").hidden = trash;
  $("#trash-empty").hidden = !trash;
  $("#view-grid").setAttribute("aria-pressed", String(S.prefs.view === "grid"));
  $("#view-list").setAttribute("aria-pressed", String(S.prefs.view === "list"));
  $("#sort").value = S.prefs.sort;
  $("#q").placeholder = trash ? "Search Recently deleted" : "Search books";
}

function sideLink(label, count, active, onclick, cls = "") {
  const a = el("a", { href: "#", class: [active ? "on" : "", cls].join(" ").trim(), onclick: (e) => { e.preventDefault(); onclick(); } },
    el("span", { class: "name", text: label }),
    count != null ? el("span", { class: "count", text: String(count) }) : null);
  return a;
}

function renderSide() {
  const live = S.books.filter((b) => !b.trashed);
  const k = S.scope.kind;
  const go = (scope) => () => { S.scope = scope; S.sel.clear(); render(); };
  const groups = [];

  groups.push(el("h2", { text: "Library" }));
  groups.push(sideLink("All books", live.length, k === "all", go({ kind: "all" })));
  groups.push(sideLink("Favourites", live.filter((b) => b.favorite).length, k === "fav", go({ kind: "fav" })));
  groups.push(sideLink("In progress", live.filter((b) => b.progress > 0 && !b.finished).length, k === "reading", go({ kind: "reading" })));
  groups.push(sideLink("Finished", live.filter((b) => b.finished).length, k === "finished", go({ kind: "finished" })));

  const fhead = el("div", { class: "group-head" },
    el("h2", { text: "Folders" }),
    el("button", { type: "button", onclick: () => folderDialog(null) }, "New folder"));
  groups.push(fhead);
  for (const f of S.folders) {
    groups.push(sideLink(f.name, live.filter((b) => b.folder === f.id).length, k === "folder" && S.scope.id === f.id,
      go({ kind: "folder", id: f.id })));
  }
  if (S.folders.length === 0) groups.push(el("p", { class: "muted small", style: "margin:4px 10px", text: "No folders yet." }));

  const tags = tagCounts();
  const thead = el("div", { class: "group-head" },
    el("h2", { text: "Tags" }),
    tags.length ? el("button", { type: "button", onclick: () => tagsDialog() }, "Manage") : null);
  groups.push(thead);
  for (const [name, n] of tags) {
    groups.push(sideLink(name, n, k === "tag" && S.scope.name === name, go({ kind: "tag", name })));
  }
  if (tags.length === 0) groups.push(el("p", { class: "muted small", style: "margin:4px 10px", text: "Add tags in a book's details." }));

  const trashed = S.books.filter((b) => b.trashed).length;
  const bytesAll = S.books.reduce((s, b) => s + b.size, 0);
  const end = el("div", { class: "end" },
    sideLink("Recently deleted", trashed || null, k === "trash", go({ kind: "trash" })),
    el("div", { class: "store" },
      el("p", { text: `${live.length} ${live.length === 1 ? "book" : "books"} · ${bytes(bytesAll)}` })));

  sideEl.replaceChildren(...groups, end);
}

function renderSelBar() {
  const n = S.sel.size;
  selbarEl.hidden = n === 0;
  if (n === 0) { selbarEl.replaceChildren(); return; }
  const trash = S.scope.kind === "trash";
  const ids = [...S.sel];
  const picked = S.books.filter((b) => S.sel.has(b.id));
  const allFav = picked.every((b) => b.favorite);
  const allDone = picked.every((b) => b.finished);
  const folderSel = el("select", { "aria-label": "Move to folder", onchange: (e) => {
    if (e.target.value === "") return;
    act({ action: "folder", folder: e.target.value === "none" ? "" : e.target.value }, `Moved ${n} to folder.`);
  } },
    el("option", { value: "", text: "Move to folder" }),
    el("option", { value: "none", text: "No folder" }),
    ...S.folders.map((f) => el("option", { value: f.id, text: f.name })));
  const children = [el("span", { text: `${n} selected` })];
  if (trash) {
    children.push(
      el("button", { type: "button", class: "quiet", onclick: () => act({ action: "restore" }, "Restored.") }, "Restore"),
      el("button", { type: "button", class: "danger", onclick: () => confirmDelete(ids) }, "Delete for good"));
  } else {
    children.push(
      el("button", { type: "button", class: "quiet", onclick: () => act({ action: "favorite", value: !allFav }, allFav ? "Removed from favourites." : "Added to favourites.") },
        allFav ? "Unfavourite" : "Favourite"),
      el("button", { type: "button", class: "quiet", onclick: () => act({ action: "finished", value: !allDone }, allDone ? "Marked as not finished." : "Marked as finished.") },
        allDone ? "Mark not finished" : "Mark finished"),
      folderSel,
      el("button", { type: "button", class: "quiet", onclick: () => tagPrompt(ids) }, "Add tag"),
      el("button", { type: "button", class: "danger", onclick: () => act({ action: "trash" }, `Moved ${n} to Recently deleted.`) }, "Delete"));
  }
  children.push(el("button", { type: "button", class: "quiet", onclick: () => { S.sel.clear(); render(); } }, "Clear"));
  selbarEl.replaceChildren(...children);
}

async function act(body, done) {
  const ids = [...S.sel];
  if (ids.length === 0) return;
  try {
    await call("POST", "api/books/batch", { ids, ...body });
    S.sel.clear();
    await load();
    if (done) toast(done);
  } catch (err) {
    toast(err.message, "err");
  }
}

function renderMain() {
  const list = visibleBooks();
  const trash = S.scope.kind === "trash";
  if (list.length === 0) {
    mainEl.replaceChildren(emptyScreen(trash));
    return;
  }
  mainEl.replaceChildren(S.prefs.view === "list" ? bookTable(list) : bookGrid(list));
}

function emptyScreen(trash) {
  if (S.query.trim()) {
    return el("div", { class: "uc-blank" }, icon("box"), el("p", { text: "No books match your search." }));
  }
  if (trash) {
    return el("div", { class: "uc-blank" }, icon("box"), el("p", { text: "Nothing in Recently deleted." }));
  }
  const kind = { all: "books", fav: "favourites", reading: "books in progress", finished: "finished books", folder: "books in this folder", tag: "books with this tag" }[S.scope.kind] || "books";
  const actions = el("div", { class: "actions" }, el("button", { type: "button", onclick: () => $("#files").click() }, "Add books"));
  if (S.scope.kind !== "all") {
    return el("div", { class: "uc-blank" }, icon("box"), el("p", { text: `No ${kind} here yet.` }));
  }
  return el("div", { class: "uc-blank" }, icon("box"), el("p", { text: "No books here yet." }),
    el("p", { class: "small", text: "Add EPUB books from this computer or drop them here." }), actions);
}

function coverEl(b, cls) {
  if (b.hasCover) {
    return el("img", { class: cls, src: `api/books/${b.id}/cover`, alt: "", loading: "lazy" });
  }
  return el("div", { class: "placeholder" }, el("span", { text: b.title }));
}

function openReader(id) {
  location.href = `read?b=${encodeURIComponent(id)}`;
}

function progressMeter(b) {
  if (b.finished) return el("div", { class: "small finished-mark", text: "Finished" });
  if (!(b.progress > 0)) return el("div", { class: "tile-meta", text: b.author || "" });
  return el("div", { class: "meter", title: `${Math.round(b.progress * 100)}% read` },
    el("div", { class: "meter-in", style: `width:${Math.round(b.progress * 100)}%` }));
}

function bookGrid(list) {
  const grid = el("div", { class: "grid", role: "list" });
  for (const b of list) {
    const checked = S.sel.has(b.id);
    grid.append(el("div", { class: `tile${checked ? " sel" : ""}`, role: "listitem" },
      el("label", { class: "tick", title: "Select" },
        el("input", { type: "checkbox", checked, "aria-label": `Select ${b.title}`, onchange: (e) => {
          e.target.checked ? S.sel.add(b.id) : S.sel.delete(b.id); renderSelBar(); renderMain();
        } })),
      el("div", { class: "tile-art" },
        el("a", { href: `read?b=${encodeURIComponent(b.id)}`, "aria-label": `Read ${b.title}` }, coverEl(b, "")),
        el("button", { type: "button", class: `heart${b.favorite ? " on" : ""}`, title: b.favorite ? "Remove from favourites" : "Add to favourites",
          "aria-label": b.favorite ? "Remove from favourites" : "Add to favourites",
          onclick: () => toggleFavorite(b) }, icon("heart"))),
      el("button", { type: "button", class: "tile-title", title: b.title, onclick: () => detailsDialog(b.id) }, b.title),
      progressMeter(b)));
  }
  return grid;
}

function bookTable(list) {
  const trash = S.scope.kind === "trash";
  const rows = list.map((b) => {
    const checked = S.sel.has(b.id);
    return el("tr", { class: checked ? "sel" : "" },
      el("td", { class: "check" }, el("input", { type: "checkbox", checked, "aria-label": `Select ${b.title}`, onchange: (e) => {
        e.target.checked ? S.sel.add(b.id) : S.sel.delete(b.id); renderSelBar(); renderMain();
      } })),
      el("td", null, el("div", { class: "title-cell" },
        b.hasCover ? el("img", { class: "mini", src: `api/books/${b.id}/cover`, alt: "", loading: "lazy" }) : el("span", { class: "mini" }),
        el("button", { type: "button", onclick: () => trash ? null : detailsDialog(b.id) }, b.title))),
      el("td", { class: "ell muted" }, b.author),
      el("td", { class: "hide-narrow muted ell" }, folderName(b.folder)),
      el("td", { class: "hide-narrow muted ell" }, b.tags.join(", ")),
      el("td", { class: "num muted" }, b.finished ? "Finished" : b.progress > 0 ? `${Math.round(b.progress * 100)}%` : ""),
      el("td", { class: "hide-narrow num muted" }, dateText(trash ? b.deleted : b.added)),
      el("td", null, trash ? el("button", { type: "button", class: "quiet", onclick: () => act({ action: "restore" }, "Restored.") }, "Restore")
        : el("span", null,
          el("button", { type: "button", class: `heart-inline${b.favorite ? " on" : ""}`, title: b.favorite ? "Remove from favourites" : "Add to favourites",
            "aria-label": b.favorite ? "Remove from favourites" : "Add to favourites", onclick: () => toggleFavorite(b) }, icon("heart")),
          el("a", { href: `read?b=${encodeURIComponent(b.id)}`, class: "small", style: "margin-left:10px" }, "Read"))));
  });
  return el("div", { class: "table-wrap" },
    el("table", { class: "books" },
      el("thead", null, el("tr", null,
        el("th", { class: "check", scope: "col", "aria-label": "Select" }),
        el("th", { scope: "col" }, "Title"),
        el("th", { scope: "col" }, "Author"),
        el("th", { scope: "col", class: "hide-narrow" }, "Folder"),
        el("th", { scope: "col", class: "hide-narrow" }, "Tags"),
        el("th", { scope: "col", class: "num" }, "Progress"),
        el("th", { scope: "col", class: "hide-narrow num" }, trash ? "Deleted" : "Added"),
        el("th", { scope: "col" }, ""))),
      el("tbody", null, ...rows)));
}

async function toggleFavorite(b) {
  try {
    await call("POST", "api/books/batch", { ids: [b.id], action: "favorite", value: !b.favorite });
    await load();
  } catch (err) { toast(err.message, "err"); }
}

// --- dialogs ---------------------------------------------------------------

function openDialog(card) {
  dialogEl.replaceChildren(card);
  dialogEl.hidden = false;
  const first = card.querySelector("input, select, button");
  if (first) first.focus();
}

function closeDialog() {
  dialogEl.hidden = true;
  dialogEl.replaceChildren();
}

dialogEl.addEventListener("click", (e) => { if (e.target === dialogEl) closeDialog(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !dialogEl.hidden) closeDialog(); });

function dialogCard(title, ...kids) {
  return el("section", { class: "card dialog", role: "dialog", "aria-modal": "true", "aria-label": title },
    el("h2", { text: title }), ...kids);
}

function errLine(id) {
  return el("p", { class: "err", role: "alert", id, hidden: true });
}

function showErr(node, text) {
  node.textContent = text;
  node.hidden = false;
}

function detailsDialog(id) {
  const b = S.books.find((x) => x.id === id);
  if (!b) return;
  const err = errLine("d-err");
  if (b.trashed) {
    // A book in Recently deleted can only be restored or removed for good.
    openDialog(dialogCard(b.title,
      el("p", { text: b.author || "No author given." }),
      err,
      el("div", { class: "actions foot" },
        el("button", { type: "button", onclick: async () => {
          try {
            await call("POST", "api/books/batch", { ids: [id], action: "restore" });
            closeDialog(); await load(); toast("Restored.");
          } catch (e) { showErr(err, e.message); }
        } }, "Restore"),
        el("button", { type: "button", class: "danger", onclick: () => confirmDelete([id]) }, "Delete for good"),
        el("button", { type: "button", class: "quiet", onclick: closeDialog }, "Cancel"))));
    return;
  }
  const title = el("input", { id: "d-title", value: b.title, maxlength: 300 });
  const author = el("input", { id: "d-author", value: b.author, maxlength: 300 });
  const folder = el("select", { id: "d-folder" },
    el("option", { value: "", text: "No folder" }),
    ...S.folders.map((f) => el("option", { value: f.id, text: f.name })));
  folder.value = b.folder || "";
  const tags = el("input", { id: "d-tags", value: b.tags.join(", "), placeholder: "fiction, to read" });
  const fav = el("input", { type: "checkbox", id: "d-fav", checked: b.favorite });
  const done = el("input", { type: "checkbox", id: "d-done", checked: b.finished });
  const save = el("button", { type: "button", onclick: async () => {
    try {
      await call("PATCH", `api/books/${id}`, {
        title: title.value,
        author: author.value,
        folder: folder.value,
        tags: tags.value.split(",").map((t) => t.trim()).filter(Boolean),
        favorite: fav.checked,
        finished: done.checked,
      });
      closeDialog();
      await load();
      toast("Saved.");
    } catch (e) { showErr(err, e.message); }
  } }, "Save");
  openDialog(dialogCard("Book details",
    el("label", { for: "d-title" }, "Title"), title,
    el("label", { for: "d-author" }, "Author"), author,
    el("div", { class: "fields" },
      el("div", null, el("label", { for: "d-folder" }, "Folder"), folder),
      el("div", null, el("label", { for: "d-tags" }, "Tags (separated by commas)"), tags)),
    el("label", { class: "check-row" }, fav, "Favourite"),
    el("label", { class: "check-row" }, done, "Finished reading"),
    el("dl", { class: "info" },
      el("dt", null, "File"), el("dd", null, `${bytes(b.size)} · ${b.chapters} ${b.chapters === 1 ? "chapter" : "chapters"}`),
      el("dt", null, "Added"), el("dd", null, dateText(b.added)),
      el("dt", null, "Notes"), el("dd", null, `${b.bookmarks} bookmarks, ${b.notes} highlights`)),
    err,
    el("div", { class: "actions foot" },
      save,
      el("a", { class: "button quiet", href: `read?b=${encodeURIComponent(id)}` }, "Read"),
      el("a", { class: "button quiet", href: `api/books/${id}/file`, download: "" }, "Download EPUB"),
      el("button", { type: "button", class: "quiet", onclick: async () => {
        try {
          await call("POST", "api/books/batch", { ids: [id], action: "trash" });
          closeDialog(); await load(); toast("Moved to Recently deleted.");
        } catch (e) { showErr(err, e.message); }
      } }, "Move to Recently deleted"))));
}

function folderDialog(f) {
  const name = el("input", { id: "f-name", value: f ? f.name : "", maxlength: 60, placeholder: "Folder name" });
  const err = errLine("f-err");
  const save = el("button", { type: "button", onclick: async () => {
    try {
      if (f) await call("PATCH", `api/folders/${f.id}`, { name: name.value });
      else await call("POST", "api/folders", { name: name.value });
      closeDialog(); await load(); toast(f ? "Folder renamed." : "Folder created.");
    } catch (e) { showErr(err, e.message); }
  } }, f ? "Save name" : "Create folder");
  const actions = [save, el("button", { type: "button", class: "quiet", onclick: closeDialog }, "Cancel")];
  if (f) {
    actions.push(el("button", { type: "button", class: "danger", onclick: async () => {
      try {
        await call("DELETE", `api/folders/${f.id}`);
        closeDialog(); await load(); toast("Folder deleted. Its books are still on the shelf.");
        if (S.scope.kind === "folder" && S.scope.id === f.id) { S.scope = { kind: "all" }; render(); }
      } catch (e) { showErr(err, e.message); }
    } }, "Delete folder"));
  }
  openDialog(dialogCard(f ? "Rename folder" : "New folder",
    el("label", { for: "f-name" }, "Name"), name, err,
    el("div", { class: "actions foot" }, ...actions)));
}

function tagsDialog() {
  const err = errLine("t-err");
  const rows = tagCounts().map(([name, n]) => {
    const input = el("input", { value: name, maxlength: 40, "aria-label": `Rename tag ${name}` });
    return el("div", { class: "row" }, input,
      el("span", { class: "muted small", text: String(n) }),
      el("button", { type: "button", class: "quiet", onclick: async () => {
        try {
          await call("PATCH", "api/tags", { from: name, to: input.value });
          await load(); tagsDialog(); toast("Tag renamed.");
        } catch (e) { showErr(err, e.message); }
      } }, "Rename"),
      el("button", { type: "button", class: "danger", onclick: async () => {
        try {
          await call("DELETE", `api/tags/${encodeURIComponent(name)}`);
          await load(); tagsDialog(); toast("Tag removed from books.");
        } catch (e) { showErr(err, e.message); }
      } }, "Delete"));
  });
  openDialog(dialogCard("Tags",
    el("p", { class: "muted small", text: "Renaming a tag to an existing one joins the books together. Deleting a tag keeps the books." }),
    el("div", { class: "rows" }, ...(rows.length ? rows : [el("p", { class: "muted", text: "No tags yet." })])),
    err,
    el("div", { class: "actions foot" }, el("button", { type: "button", class: "quiet", onclick: closeDialog }, "Close"))));
}

function tagPrompt(ids) {
  const input = el("input", { id: "tag-in", maxlength: 40, placeholder: "Tag name" });
  const err = errLine("tag-err");
  const add = el("button", { type: "button", onclick: async () => {
    const tag = input.value.trim();
    if (!tag) { showErr(err, "Type a tag name first."); return; }
    try {
      await call("POST", "api/books/batch", { ids, action: "addTag", tag });
      closeDialog(); S.sel.clear(); await load(); toast("Tag added.");
    } catch (e) { showErr(err, e.message); }
  } }, "Add tag");
  openDialog(dialogCard(`Add a tag to ${ids.length} ${ids.length === 1 ? "book" : "books"}`,
    el("label", { for: "tag-in" }, "Tag"), input, err,
    el("div", { class: "actions foot" }, add, el("button", { type: "button", class: "quiet", onclick: closeDialog }, "Cancel"))));
}

function confirmDelete(ids) {
  const n = ids.length;
  const err = errLine("c-err");
  openDialog(dialogCard(`Delete ${n} ${n === 1 ? "book" : "books"} for good?`,
    el("p", { text: "The book files and their bookmarks and highlights are removed from this device. This cannot be undone." }),
    err,
    el("div", { class: "actions foot" },
      el("button", { type: "button", class: "danger", onclick: async () => {
        try {
          await call("POST", "api/books/batch", { ids, action: "delete" });
          closeDialog(); S.sel.clear(); await load(); toast("Deleted for good.");
        } catch (e) { showErr(err, e.message); }
      } }, "Delete for good"),
      el("button", { type: "button", class: "quiet", onclick: closeDialog }, "Cancel"))));
}

function confirmEmpty() {
  const n = S.books.filter((b) => b.trashed).length;
  const err = errLine("e-err");
  openDialog(dialogCard("Empty Recently deleted?",
    el("p", { text: `${n} ${n === 1 ? "book" : "books"} will be removed from this device. This cannot be undone.` }),
    err,
    el("div", { class: "actions foot" },
      el("button", { type: "button", class: "danger", onclick: async () => {
        try {
          await call("POST", "api/trash/empty");
          closeDialog(); await load(); toast("Recently deleted is empty.");
        } catch (e) { showErr(err, e.message); }
      } }, "Empty trash"),
      el("button", { type: "button", class: "quiet", onclick: closeDialog }, "Cancel"))));
}

// --- import ----------------------------------------------------------------

async function importFiles(files) {
  const list = [...files].filter((f) => f.name.toLowerCase().endsWith(".epub") || f.type === "application/epub+zip");
  if (list.length === 0) {
    toast("Only EPUB books can be added here.", "err");
    return;
  }
  if (S.busy) return;
  S.busy = true;
  const summary = { added: 0, duplicates: 0, failed: [] };
  try {
    for (let i = 0; i < list.length; i++) {
      const file = list[i];
      toast(`Adding ${i + 1} of ${list.length}: ${file.name}`);
      try {
        await importOne(file, (pct) => toast(`Adding ${i + 1} of ${list.length} · ${pct}%`));
        summary.added++;
      } catch (err) {
        if (/already on the shelf/.test(err.message)) summary.duplicates++;
        else summary.failed.push(`${file.name}: ${err.message}`);
      }
    }
  } finally {
    S.busy = false;
  }
  await load();
  const parts = [];
  if (summary.added) parts.push(`Added ${summary.added} ${summary.added === 1 ? "book" : "books"}.`);
  if (summary.duplicates) parts.push(`${summary.duplicates} already on the shelf.`);
  if (summary.failed.length) {
    toast(`${parts.join(" ")} Could not add: ${summary.failed.join("; ")}`, "err");
  } else {
    toast(parts.join(" ") || "Nothing was added.");
  }
}

async function importOne(file, progress) {
  if (file.size > 200 << 20) throw new Error("This book is too large to add. Books up to 200 MB work.");
  const up = await call("POST", "api/uploads", { name: file.name, size: file.size });
  let off = 0;
  while (off < file.size) {
    const body = file.slice(off, off + PART);
    const res = await fetch(`api/uploads/${up.id}?offset=${off}`, { method: "PUT", credentials: "same-origin", body });
    const data = await finish(res);
    off = data.received;
    progress(Math.floor((off / file.size) * 100));
  }
  return finish(await fetch(`api/uploads/${up.id}/finish`, { method: "POST", credentials: "same-origin" }));
}

// --- wiring ----------------------------------------------------------------

$("#add").addEventListener("click", () => $("#files").click());
$("#files").addEventListener("change", (e) => { const f = e.target.files; importFiles(f); e.target.value = ""; });
$("#q").addEventListener("input", (e) => { S.query = e.target.value; renderMain(); });
$("#sort").addEventListener("change", (e) => savePrefs({ sort: e.target.value }));
$("#view-grid").addEventListener("click", () => savePrefs({ view: "grid" }));
$("#view-list").addEventListener("click", () => savePrefs({ view: "list" }));
$("#trash-empty").addEventListener("click", confirmEmpty);

async function savePrefs(p) {
  S.prefs = { ...S.prefs, ...p };
  render();
  try {
    await call("PUT", "api/prefs", S.prefs);
  } catch (err) { toast(err.message, "err"); }
}

// Dropping EPUB files anywhere on the page adds them.
document.addEventListener("dragover", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) e.preventDefault(); });
document.addEventListener("drop", (e) => {
  if (!e.dataTransfer || !e.dataTransfer.files.length) return;
  e.preventDefault();
  importFiles(e.dataTransfer.files);
});

load().catch((err) => toast(err.message, "err"));

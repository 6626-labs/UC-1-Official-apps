// Books: the reader. Chapters arrive already sanitised by the device, and are
// shown as markup. Highlights and bookmarks are stored as character offsets
// into a chapter's text, so they stay put across reloads.

const ID = new URLSearchParams(location.search).get("b") || "";
const COLOURS = ["yellow", "green", "blue", "red"];
const BLOCKS = "p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, dt, dd, td, th, figcaption";

const S = {
  book: null,
  chapter: 0,
  ratio: 0,
  contents: [],
  highlights: [],
  bookmarks: [],
  prefs: { fontSize: 18, width: "narrow" },
  tab: "contents",
  active: "",
  pending: null,
  saveTimer: 0,
  loading: false,
};

const $ = (sel) => document.querySelector(sel);
const article = $("#text");
const panelBody = $("#panel-body");
const statusEl = $("#status");
const msgEl = $("#msg");
const dialogEl = $("#dialog");
const selpop = $("#selpop");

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

function toast(text, kind = "ok") {
  const p = el("p", { class: kind, role: kind === "err" ? "alert" : "status", text });
  msgEl.replaceChildren(p);
  if (kind !== "err") setTimeout(() => { if (msgEl.contains(p)) msgEl.replaceChildren(); }, 6000);
}

async function call(method, path, body, opts = {}) {
  const init = { method, credentials: "same-origin", headers: {}, keepalive: !!opts.keepalive };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new Error((data && data.error) || `Something went wrong (${res.status}).`);
  return data;
}

const api = (p) => `api/books/${encodeURIComponent(ID)}${p}`;

// --- start -----------------------------------------------------------------

async function start() {
  if (!ID) {
    article.replaceChildren(el("p", { class: "muted", text: "No book is open. Choose one from the library." }));
    return;
  }
  try {
    const [book, prefs] = await Promise.all([call("GET", api("?open=1")), call("GET", "api/prefs")]);
    S.book = book;
    S.contents = book.contents || [];
    S.highlights = book.highlights || [];
    S.bookmarks = book.bookmarks || [];
    S.prefs = { ...S.prefs, ...prefs };
    document.title = `${book.title} · Books`;
    $("#title").value = book.title;
    $("#export").href = api("/notes.md");
    $("#m-download").href = api("/file");
    applyPrefs();
    renderMenus();
    const pos = book.position && book.position.updated ? book.position : { chapter: 0, ratio: 0 };
    await loadChapter(Math.min(pos.chapter, Math.max(0, book.chapters - 1)), { ratio: pos.chapter < book.chapters ? pos.ratio : 0 });
  } catch (err) {
    article.replaceChildren(el("p", { class: "err", role: "alert", text: err.message }));
  }
}

// --- chapters --------------------------------------------------------------

async function loadChapter(n, opts = {}) {
  if (!S.book || n < 0 || n >= S.book.chapters) return;
  S.loading = true;
  article.replaceChildren(el("p", { class: "muted", text: "Loading…" }));
  try {
    const res = await fetch(api(`/chapters/${n}`), { credentials: "same-origin" });
    if (!res.ok) {
      let data = null;
      try { data = await res.json(); } catch { /* not JSON */ }
      throw new Error((data && data.error) || "This chapter could not be opened.");
    }
    const html = await res.text();
    S.chapter = n;
    // The markup was sanitised on the device; scripts cannot run here anyway.
    article.innerHTML = html;
    applyMarks();
    S.loading = false;
    if (opts.y != null) window.scrollTo(0, opts.y);
    else if (opts.frag) scrollToId(opts.frag);
    else if (opts.offset != null) scrollToOffset(opts.offset);
    else if (opts.ratio) scrollToRatio(opts.ratio);
    else window.scrollTo(0, 0);
    update();
    schedulePosition();
  } catch (err) {
    S.loading = false;
    article.replaceChildren(el("p", { class: "err", role: "alert", text: err.message }));
  }
}

// scrollToRatio moves to a place in the chapter, as a share of its length.
function scrollToRatio(r) {
  const rect = article.getBoundingClientRect();
  const top = rect.top + window.scrollY;
  const total = article.offsetHeight - innerHeight;
  window.scrollTo(0, top + Math.max(0, total) * Math.min(Math.max(r, 0), 1));
}

function scrollToId(id) {
  const t = document.getElementById(id);
  if (t) t.scrollIntoView({ block: "start" });
  else window.scrollTo(0, 0);
}

function currentRatio() {
  const rect = article.getBoundingClientRect();
  const total = article.offsetHeight - innerHeight;
  if (total <= 0) return 0;
  return Math.min(Math.max(-rect.top / total, 0), 1);
}

// offsetOf returns the character offset of a point in the chapter's text.
function offsetOf(node, offset) {
  const r = document.createRange();
  r.selectNodeContents(article);
  r.setEnd(node, offset);
  return r.toString().length;
}

// textNodes walks the chapter's text, calling visit with each node and the
// offset where it starts. Returning true stops the walk.
function walkText(visit) {
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  let pos = 0;
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (visit(n, pos)) return;
    pos += n.data.length;
  }
}

function scrollToOffset(off) {
  let target = null;
  walkText((n, start) => {
    if (start + n.data.length > off) { target = n; return true; }
    return false;
  });
  if (target && target.parentElement) target.parentElement.scrollIntoView({ block: "center" });
}

// --- marks -----------------------------------------------------------------

function applyMarks() {
  for (const h of S.highlights) {
    if (h.chapter === S.chapter) wrapRange(h.start, h.end, `hl hl-${h.color}`, h.id);
  }
}

// wrapRange wraps the text from start to end (character offsets) in marks.
// Text nodes are split at the edges; the text itself never changes.
function wrapRange(start, end, cls, id) {
  const parts = [];
  walkText((n, pos) => {
    const len = n.data.length;
    if (pos + len > start && pos < end) {
      parts.push({ n, s: Math.max(0, start - pos), e: Math.min(len, end - pos) });
    }
    return pos + len >= end;
  });
  for (const p of parts) {
    let node = p.n;
    if (p.e < node.data.length) node.splitText(p.e);
    if (p.s > 0) node = node.splitText(p.s);
    const m = document.createElement("mark");
    m.className = cls;
    m.dataset.id = id;
    node.parentNode.insertBefore(m, node);
    m.appendChild(node);
  }
}

// --- position --------------------------------------------------------------

function schedulePosition() {
  if (!S.book) return;
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(savePosition, 4000);
}

async function savePosition(keepalive = false) {
  clearTimeout(S.saveTimer);
  if (!S.book || S.loading) return;
  const body = { chapter: S.chapter, ratio: currentRatio() };
  try {
    setSaveState("Saving…");
    await call("PUT", api("/position"), body, { keepalive });
    setSaveState("Saved");
  } catch (err) {
    setSaveState("Not saved");
    toast(err.message, "err");
  }
}

function setSaveState(text) {
  $("#save-state").textContent = text;
}

// --- chrome ----------------------------------------------------------------

function update() {
  if (!S.book) return;
  const total = S.book.chapters;
  const progress = total ? Math.min(1, (S.chapter + currentRatio()) / total) : 0;
  const hl = S.highlights.length;
  const bm = S.bookmarks.length;
  statusEl.replaceChildren(
    el("span", { text: `Chapter ${S.chapter + 1} of ${total} · ${Math.round(progress * 100)}% read` }),
    el("span", { text: `${hl} ${hl === 1 ? "highlight" : "highlights"} · ${bm} ${bm === 1 ? "bookmark" : "bookmarks"}` }));
  $("#prev").disabled = S.chapter <= 0;
  $("#next").disabled = S.chapter >= total - 1;
  renderPanel();
}

function applyPrefs() {
  document.documentElement.style.setProperty("--reader-size", `${S.prefs.fontSize}px`);
  article.style.setProperty("--reader-size", `${S.prefs.fontSize}px`);
  article.classList.toggle("wide", S.prefs.width === "wide");
  $("#size-now").textContent = `${S.prefs.fontSize} px`;
  $("#w-narrow").setAttribute("aria-pressed", String(S.prefs.width !== "wide"));
  $("#w-wide").setAttribute("aria-pressed", String(S.prefs.width === "wide"));
}

async function setPrefs(p) {
  S.prefs = { ...S.prefs, ...p };
  applyPrefs();
  try {
    S.prefs = { ...S.prefs, ...(await call("PUT", "api/prefs", S.prefs)) };
  } catch (err) { toast(err.message, "err"); }
}

function renderMenus() {
  const b = S.book;
  $("#m-fav").textContent = b.favorite ? "Remove from favourites" : "Add to favourites";
  $("#m-done").textContent = b.finished ? "Mark not finished" : "Mark finished";
}

async function patchBook(body) {
  try {
    S.book = { ...S.book, ...(await call("PATCH", api(""), body)) };
    S.book.contents = S.book.contents || S.contents;
    renderMenus();
    toast("Saved.");
  } catch (err) { toast(err.message, "err"); }
}

// --- right panel -----------------------------------------------------------

function renderPanel() {
  for (const a of document.querySelectorAll("#tabs a")) {
    a.classList.toggle("on", a.dataset.tab === S.tab);
  }
  panelBody.replaceChildren(
    S.tab === "contents" ? contentsList()
      : S.tab === "bookmarks" ? bookmarksList()
        : highlightsList());
}

function contentsList() {
  if (S.contents.length === 0) return el("p", { class: "none", text: "This book has no contents list." });
  return el("div", { class: "list" }, ...S.contents.map((c) => el("button", {
    type: "button",
    class: `item${c.chapter === S.chapter ? " on" : ""}`,
    style: `padding-left:${10 + Math.min(c.depth, 4) * 12}px`,
    onclick: () => goTo(c.chapter, { frag: c.frag }),
  }, c.label)));
}

function goTo(chapter, opts) {
  if (chapter === S.chapter && opts.frag) scrollToId(opts.frag);
  else loadChapter(chapter, opts);
}

function bookmarksList() {
  const addBtn = el("button", { type: "button", class: "quiet", onclick: addBookmark, style: "margin:0 0 8px" }, "Bookmark this place");
  if (S.bookmarks.length === 0) return el("div", null, addBtn, el("p", { class: "none", text: "No bookmarks yet." }));
  const items = [...S.bookmarks].sort((a, b) => a.chapter - b.chapter || a.offset - b.offset).map((bm) => {
    const pct = S.book.chapters ? Math.round(((bm.chapter) / S.book.chapters) * 100) : 0;
    return el("div", { class: "row-line" },
      el("button", { type: "button", class: `item${bm.chapter === S.chapter ? " on" : ""}`, onclick: () => goTo(bm.chapter, { offset: bm.offset }) },
        bm.label || `Chapter ${bm.chapter + 1}`,
        el("span", { class: "sub", text: `Chapter ${bm.chapter + 1} of ${S.book.chapters}` })),
      el("button", { type: "button", class: "small-btn", "aria-label": "Remove bookmark", onclick: () => removeBookmark(bm.id) }, "Remove"));
  });
  return el("div", null, addBtn, el("div", { class: "list" }, ...items));
}

function highlightsList() {
  if (S.highlights.length === 0) {
    return el("p", { class: "none", text: "Select text in the book to highlight it." });
  }
  // One card per selection: segments share a group.
  const seen = new Set();
  const cards = [];
  for (const h of [...S.highlights].sort((a, b) => a.chapter - b.chapter || a.start - b.start)) {
    if (seen.has(h.group)) continue;
    seen.add(h.group);
    const group = S.highlights.filter((x) => x.group === h.group);
    const text = group.map((x) => x.text).join(" ");
    const note = el("textarea", { "aria-label": "Note", maxlength: 1000, placeholder: "Add a note" });
    note.value = h.note || "";
    note.addEventListener("change", () => editHighlight(h.id, { note: note.value }));
    const swatches = COLOURS.map((c) => el("button", {
      type: "button", class: `swatch ${c}`, "aria-label": `${c} highlight`, "aria-pressed": String(c === h.color),
      onclick: () => editHighlight(h.id, { color: c }),
    }));
    cards.push(el("article", { class: `hl-card${S.active === h.id ? " active" : ""}`, id: `hl-${h.id}` },
      el("p", { class: `quote ${h.color}`, text: text.length > 400 ? text.slice(0, 400) + "…" : text }),
      el("div", { class: "muted small", text: `Chapter ${h.chapter + 1}` }),
      note,
      el("div", { class: "row" }, ...swatches,
        el("span", { class: "uc-spacer" }),
        el("button", { type: "button", class: "quiet", onclick: () => goTo(h.chapter, { offset: h.start }) }, "Go"),
        el("button", { type: "button", class: "quiet", onclick: () => removeHighlight(h.id) }, "Remove"))));
  }
  return el("div", null, ...cards);
}

async function addBookmark() {
  const here = currentBlock();
  const offset = here ? offsetOf(here, 0) : 0;
  const label = here ? here.textContent.replace(/\s+/g, " ").trim().slice(0, 60) : "";
  try {
    const bm = await call("POST", api("/bookmarks"), { chapter: S.chapter, offset, label });
    S.bookmarks.push(bm);
    S.tab = "bookmarks";
    update();
    toast("Bookmark added.");
  } catch (err) { toast(err.message, "err"); }
}

// currentBlock is the first paragraph or heading that starts below the top bar.
function currentBlock() {
  for (const node of article.querySelectorAll(BLOCKS)) {
    if (node.getBoundingClientRect().bottom > 90) return node;
  }
  return null;
}

async function removeBookmark(id) {
  try {
    await call("DELETE", api(`/bookmarks/${encodeURIComponent(id)}`));
    S.bookmarks = S.bookmarks.filter((b) => b.id !== id);
    update();
  } catch (err) { toast(err.message, "err"); }
}

async function editHighlight(id, body) {
  try {
    await call("PATCH", api(`/highlights/${encodeURIComponent(id)}`), body);
    const group = (S.highlights.find((h) => h.id === id) || {}).group;
    S.highlights = S.highlights.map((h) => h.group === group ? { ...h, ...body } : h);
    await loadChapter(S.chapter, { y: window.scrollY });
  } catch (err) { toast(err.message, "err"); }
}

async function removeHighlight(id) {
  try {
    await call("DELETE", api(`/highlights/${encodeURIComponent(id)}`));
    const group = (S.highlights.find((h) => h.id === id) || {}).group;
    S.highlights = S.highlights.filter((h) => h.group !== group);
    await loadChapter(S.chapter, { y: window.scrollY });
  } catch (err) { toast(err.message, "err"); }
}

function showHighlight(id) {
  S.tab = "highlights";
  S.active = id;
  renderPanel();
  const card = document.getElementById(`hl-${id}`);
  if (card) card.scrollIntoView({ block: "center" });
}

// --- selection and highlights ----------------------------------------------

function selectionChanged() {
  setTimeout(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) { hidePop(); return; }
    const range = sel.getRangeAt(0);
    if (!article.contains(range.commonAncestorContainer) || range.toString().trim() === "") { hidePop(); return; }
    const start = offsetOf(range.startContainer, range.startOffset);
    const end = offsetOf(range.endContainer, range.endOffset);
    S.pending = { start, end, text: range.toString().trim() };
    const rect = range.getBoundingClientRect();
    selpop.hidden = false;
    const w = selpop.offsetWidth || 200;
    selpop.style.left = `${Math.max(8, rect.left + rect.width / 2 - w / 2 + scrollX)}px`;
    selpop.style.top = `${Math.max(8, rect.top + scrollY - 52)}px`;
  }, 0);
}

function hidePop() {
  selpop.hidden = true;
  S.pending = null;
}

async function createHighlight(colour) {
  const p = S.pending;
  if (!p || !S.book) return;
  try {
    const created = await call("POST", api("/highlights"), {
      segments: [{ chapter: S.chapter, start: p.start, end: p.end, text: p.text }],
      color: colour,
      note: "",
    });
    S.highlights.push(...created);
    hidePop();
    window.getSelection().removeAllRanges();
    await loadChapter(S.chapter, { y: window.scrollY });
    toast("Highlight saved.");
  } catch (err) { toast(err.message, "err"); }
}

// --- menus and commands ----------------------------------------------------

function commands() {
  const b = S.book;
  const close = () => closeDialog();
  return [
    { label: "Back to library", run: () => { location.href = "./"; } },
    { label: "Bookmark this place", run: addBookmark },
    { label: "Next chapter", run: () => loadChapter(S.chapter + 1) },
    { label: "Previous chapter", run: () => loadChapter(S.chapter - 1) },
    { label: "Show contents", run: () => { S.tab = "contents"; renderPanel(); } },
    { label: "Show bookmarks", run: () => { S.tab = "bookmarks"; renderPanel(); } },
    { label: "Show highlights", run: () => { S.tab = "highlights"; renderPanel(); } },
    { label: "Larger text", run: () => setPrefs({ fontSize: Math.min(26, S.prefs.fontSize + 2) }) },
    { label: "Smaller text", run: () => setPrefs({ fontSize: Math.max(14, S.prefs.fontSize - 2) }) },
    { label: "Narrow column", run: () => setPrefs({ width: "narrow" }) },
    { label: "Wide column", run: () => setPrefs({ width: "wide" }) },
    { label: b.favorite ? "Remove from favourites" : "Add to favourites", run: () => patchBook({ favorite: !b.favorite }) },
    { label: b.finished ? "Mark not finished" : "Mark finished", run: () => patchBook({ finished: !b.finished }) },
    { label: "Export notes as Markdown", run: () => { location.href = api("/notes.md"); close(); } },
    { label: "Download EPUB", run: () => { location.href = api("/file"); } },
  ];
}

function openCommands() {
  const input = el("input", { type: "search", placeholder: "Search commands", "aria-label": "Search commands" });
  const list = el("div", { class: "list" });
  const all = commands();
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const shown = all.filter((c) => c.label.toLowerCase().includes(q));
    list.replaceChildren(...shown.map((c) => el("button", { type: "button", class: "item", onclick: () => { closeDialog(); c.run(); } }, c.label)));
    if (shown.length === 0) list.append(el("p", { class: "none", text: "No command matches." }));
  };
  input.addEventListener("input", draw);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const first = list.querySelector("button.item");
      if (first) { e.preventDefault(); first.click(); }
    }
  });
  draw();
  openDialog(el("section", { class: "card dialog commands", role: "dialog", "aria-modal": "true", "aria-label": "Search commands" }, input, list));
}

function openDialog(card) {
  dialogEl.replaceChildren(card);
  dialogEl.hidden = false;
  const first = card.querySelector("input, button");
  if (first) first.focus();
}

function closeDialog() {
  dialogEl.hidden = true;
  dialogEl.replaceChildren();
}

// --- wiring ----------------------------------------------------------------

article.addEventListener("click", (e) => {
  const link = e.target.closest("a[data-ch]");
  if (link) {
    e.preventDefault();
    goTo(Number(link.dataset.ch), { frag: link.dataset.frag || "" });
    return;
  }
  const mark = e.target.closest("mark.hl");
  if (mark && window.getSelection().isCollapsed) showHighlight(mark.dataset.id);
});
article.addEventListener("mouseup", selectionChanged);
article.addEventListener("keyup", selectionChanged);
document.addEventListener("mousedown", (e) => {
  if (!selpop.contains(e.target) && !article.contains(e.target)) hidePop();
});
selpop.addEventListener("click", (e) => {
  const b = e.target.closest("button.swatch");
  if (b) createHighlight(COLOURS.find((c) => b.classList.contains(c)));
});
for (const c of COLOURS) {
  selpop.append(el("button", { type: "button", class: `swatch ${c}`, "aria-label": `${c} highlight` }));
}

$("#prev").addEventListener("click", () => loadChapter(S.chapter - 1));
$("#next").addEventListener("click", () => loadChapter(S.chapter + 1));
$("#tabs").addEventListener("click", (e) => {
  const a = e.target.closest("a[data-tab]");
  if (!a) return;
  e.preventDefault();
  S.tab = a.dataset.tab;
  renderPanel();
});
$("#m-bookmark").addEventListener("click", addBookmark);
$("#m-details").addEventListener("click", () => openDetails());
$("#m-fav").addEventListener("click", () => patchBook({ favorite: !S.book.favorite }));
$("#m-done").addEventListener("click", () => patchBook({ finished: !S.book.finished }));
$("#size-up").addEventListener("click", () => setPrefs({ fontSize: Math.min(26, S.prefs.fontSize + 2) }));
$("#size-down").addEventListener("click", () => setPrefs({ fontSize: Math.max(14, S.prefs.fontSize - 2) }));
$("#w-narrow").addEventListener("click", () => setPrefs({ width: "narrow" }));
$("#w-wide").addEventListener("click", () => setPrefs({ width: "wide" }));
$("#search-commands").addEventListener("click", openCommands);
dialogEl.addEventListener("click", (e) => { if (e.target === dialogEl) closeDialog(); });
// A menu closes once one of its commands is chosen.
document.addEventListener("click", (e) => {
  const menu = e.target.closest("details.menu");
  if (menu && e.target.closest(".menu-pop button, .menu-pop a")) menu.removeAttribute("open");
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !dialogEl.hidden) closeDialog();
  if (e.key === "Escape") hidePop();
});

function openDetails() {
  const b = S.book;
  const fav = el("input", { type: "checkbox", checked: b.favorite });
  const done = el("input", { type: "checkbox", checked: b.finished });
  const card = el("section", { class: "card dialog", role: "dialog", "aria-modal": "true", "aria-label": "Book details" },
    el("h2", { text: b.title }),
    el("p", { class: "muted", text: b.author || "No author given." }),
    el("label", { class: "check-row" }, fav, "Favourite"),
    el("label", { class: "check-row" }, done, "Finished reading"),
    el("dl", { class: "info" },
      el("dt", null, "Chapters"), el("dd", null, String(b.chapters)),
      el("dt", null, "Language"), el("dd", null, b.language || "Not given"),
      el("dt", null, "Publisher"), el("dd", null, b.publisher || "Not given")),
    b.description ? el("p", { class: "desc", text: b.description }) : null,
    el("div", { class: "actions foot" },
      el("button", { type: "button", onclick: async () => { await patchBook({ favorite: fav.checked, finished: done.checked }); closeDialog(); } }, "Save"),
      el("button", { type: "button", class: "quiet", onclick: closeDialog }, "Close")));
  openDialog(card);
}

// Save the place when the reader is left, even if the timer has not run.
addEventListener("pagehide", () => { if (S.book) savePosition(true); });
document.addEventListener("visibilitychange", () => { if (document.hidden && S.book) savePosition(true); });
addEventListener("scroll", () => { if (S.book && !S.loading) { schedulePosition(); update(); } }, { passive: true });

start();

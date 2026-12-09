// Music: the page. Everything from the server is shown with textContent, never
// as HTML, so a title or file name cannot run script.
import { readTags, redrawCover } from "./tags.js";
import { Player } from "./player.js";
import { shuffle } from "./shuffle.js";

const PART = 4 << 20;
const RESERVE = 1 << 30;
const POPOUT = location.pathname.endsWith("/player");
const CHANNEL = "uc1-music-player";

const S = {
  tracks: [],
  byId: new Map(),
  albums: new Map(),
  artists: new Map(),
  playlists: [],
  status: null,
  uploads: [],
  sel: new Set(),
  sort: "artist",
  query: "",
  artistFilter: "",
  playerRev: 0,
  remote: false,
  remoteSnap: null,
  busy: false,
  stop: false,
  view: "songs",
  arg: "",
};

const $ = (sel, root = document) => root.querySelector(sel);
const app = $("#app");
const toastEl = $("#toast");
const dialogEl = $("#dialog");
const playerEl = $("#player");

// --- small DOM helpers -----------------------------------------------------

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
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

const ICONS = {
  play: '<path d="M5 3.5v9l7-4.5z"/>',
  pause: '<path d="M5 3.5v9M11 3.5v9"/>',
  prev: '<path d="M4 3v10M12.5 3.5 6.5 8l6 4.5z"/>',
  next: '<path d="M12 3v10M3.5 3.5 9.5 8l-6 4.5z"/>',
  shuffle: '<path d="M2 4h2.5c2 0 2.5 1 3.5 3l1 2c1 2 1.5 3 3.5 3H14M2 12h2.5c1.3 0 2-.6 2.8-1.8M14 4h-2.5c-1.3 0-2 .6-2.8 1.8M12 2l2 2-2 2M12 10l2 2-2 2"/>',
  repeat: '<path d="M3 7V5.5A1.5 1.5 0 0 1 4.5 4H13l-2-2M13 9v1.5A1.5 1.5 0 0 1 11.5 12H3l2 2"/>',
  note: '<path d="M6 12V3.5l7-1.5v8.5"/><circle cx="4.5" cy="12" r="1.5"/><circle cx="11.5" cy="11" r="1.5"/>',
  queue: '<path d="M2 4h9M2 8h9M2 12h5M13 10v5M10.5 12.5h5"/>',
  popout: '<path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M11 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h3"/>',
  volume: '<path d="M2.5 6v4h2.5L8.5 13V3L5 6z"/><path d="M11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.8a6 6 0 0 1 0 8.4"/>',
  more: '<circle cx="3.5" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/>',
  download: '<path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10"/>',
  trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>',
  restore: '<path d="M3.5 8a4.5 4.5 0 1 0 1.3-3.2M3.5 2.5v3h3"/>',
  box: '<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M2.5 6.5h11M6.5 6.5v7"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  new: '<path d="M8 3v10M3 8h10"/>',
  import: '<path d="M8 2v8M4.5 7 8 10.5 11.5 7M3 13.5h10"/>',
};

function icon(name, cls = "uc-i") {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("class", cls);
  s.setAttribute("viewBox", "0 0 16 16");
  s.setAttribute("aria-hidden", "true");
  const holder = document.createElement("template");
  holder.innerHTML = `<svg>${ICONS[name] || ""}</svg>`;
  for (const n of holder.content.querySelector("svg").childNodes) s.append(n.cloneNode(true));
  return s;
}

function btn(label, { main = false, quiet = false, danger = false, ico, onClick, title, disabled } = {}) {
  const cls = main ? "" : danger ? "danger" : "quiet";
  return el("button", { type: "button", class: cls || null, title, disabled, onclick: onClick },
    ico ? icon(ico) : null, label);
}

function toast(msg) {
  toastEl.textContent = msg;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { toastEl.textContent = ""; }, 4500);
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

function fmtSize(n) {
  if (n < 1000) return `${n} bytes`;
  if (n < 1e6) return `${(n / 1e3).toFixed(1)} kB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(1)} MB`;
  return `${(n / 1e9).toFixed(1)} GB`;
}

// --- server calls ------------------------------------------------------------

class ApiError extends Error {
  constructor(status, message, data) {
    super(message);
    this.status = status;
    this.data = data || {};
  }
}

async function call(method, path, body) {
  const init = { method, credentials: "same-origin", headers: {} };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, "The UC-1 did not answer. Check that it is still plugged in.");
  }
  return finish(res);
}

async function raw(method, path, body, headers = {}) {
  let res;
  try {
    res = await fetch(path, { method, credentials: "same-origin", headers, body });
  } catch {
    throw new ApiError(0, "The UC-1 did not answer. Check that it is still plugged in.");
  }
  return finish(res);
}

async function finish(res) {
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
  if (res.status === 401) {
    signedOut();
    throw new ApiError(401, "Your session has ended. Sign in again.", data);
  }
  if (!res.ok) throw new ApiError(res.status, data.error || text.trim() || `Error ${res.status}`, data);
  return data;
}

function signedOut() {
  if (S.signedOut) return;
  S.signedOut = true;
  player.pause();
  player.audio.removeAttribute("src");
  S.tracks = [];
  S.byId = new Map();
  render();
  openDialog(el("div", { class: "card uc-gate" },
    el("p", { text: "Your session has ended. Sign in again to see your music." }),
    el("div", { class: "actions" }, btn("Sign in", { main: true, onClick: () => location.reload() }))));
}

// --- library state -----------------------------------------------------------

function albumOf(t) { return t.albumKey; }
function artistKey(t) { return (t.albumArtist || t.artist || "Unknown artist").toLowerCase(); }

function indexLibrary(list) {
  S.tracks = list.filter((t) => !t.deleted);
  S.trashed = list.filter((t) => t.deleted);
  S.byId = new Map(list.map((t) => [t.id, t]));
  S.albums = new Map();
  S.artists = new Map();
  for (const t of S.tracks) {
    if (t.albumKey) {
      if (!S.albums.has(t.albumKey)) {
        S.albums.set(t.albumKey, { key: t.albumKey, title: t.album, artist: t.albumArtist || t.artist, year: t.year, cover: "", tracks: [] });
      }
      const a = S.albums.get(t.albumKey);
      a.tracks.push(t);
      if (!a.cover && t.cover) a.cover = t.cover;
      if (!a.year && t.year) a.year = t.year;
    }
    const k = artistKey(t);
    if (!S.artists.has(k)) S.artists.set(k, { key: k, name: t.albumArtist || t.artist || "Unknown artist", tracks: [] });
    S.artists.get(k).tracks.push(t);
  }
}

async function loadLibrary() {
  const list = await call("GET", "api/library");
  indexLibrary(list);
}

async function loadStatus() {
  S.status = await call("GET", "api/status");
}

async function loadPlaylists() {
  S.playlists = (await call("GET", "api/playlists")).sort((a, b) => a.name.localeCompare(b.name));
}

async function loadUploads() {
  const data = await call("GET", "api/uploads");
  S.uploads = data.uploads || [];
}

async function refresh() {
  await Promise.all([loadLibrary(), loadStatus(), loadPlaylists()]);
  render();
}

// canPlay asks this browser, once per type. Some types it cannot play at all
// (AIFF, ALAC); those are kept and shown as "cannot play on this computer".
const probe = new Audio();
const canCache = new Map();
function canPlayType(mime, codec) {
  const key = `${mime}|${codec || ""}`;
  if (!canCache.has(key)) {
    const type = codec === "alac" ? 'audio/mp4; codecs="alac"' : mime;
    canCache.set(key, probe.canPlayType(type) !== "");
  }
  return canCache.get(key);
}
function playable(t) {
  return canPlayType(t.mime, t.codec);
}

// --- player wiring -----------------------------------------------------------

const player = new Player({
  resolve: (id) => S.byId.get(id),
  canPlay: (t) => playable(t),
  save: (state) => saveState(state),
});

// Saves run one after another, so two saves cannot race on the revision.
let saveChain = Promise.resolve();
function saveState(state) {
  saveChain = saveChain.then(async () => {
    try {
      const next = await call("PUT", "api/player", { ...state, rev: S.playerRev });
      S.playerRev = next.rev;
    } catch (e) {
      if (e.status === 409) {
        // Another window saved first; take its revision for the next save.
        const cur = await call("GET", "api/player").catch(() => null);
        if (cur) S.playerRev = cur.rev;
      }
    }
  });
  return saveChain;
}

player.addEventListener("change", () => { renderPlayerBar(); renderList(); updateMediaSession(); });
player.addEventListener("state", () => { renderPlayerBar(); broadcast(); });
player.addEventListener("time", () => { renderTime(); });
player.addEventListener("end", () => { renderPlayerBar(); toast("The queue has finished."); });
player.addEventListener("blocked", () => toast("Press Play to start the music."));
player.addEventListener("unplayable", async (e) => {
  // A song that will not start may be a session that ended, not a bad file.
  // Asking for the status shows which: a 401 ends the session here.
  try {
    await call("GET", "api/status");
  } catch (err) {
    if (err.status === 401) return;
  }
  toast(`${e.detail.title} cannot be played on this computer. Download it to keep it.`);
  renderList();
});

// --- media keys --------------------------------------------------------------

function mediaKeysOn() {
  try { return localStorage.getItem("music.mediaKeys") !== "off"; } catch { return true; }
}

function updateMediaSession() {
  if (!("mediaSession" in navigator) || !mediaKeysOn()) return;
  const t = player.current;
  try {
    navigator.mediaSession.metadata = t ? new MediaMetadata({ title: t.title, artist: t.artist, album: t.album || "" }) : null;
    navigator.mediaSession.setActionHandler("play", () => player.play());
    navigator.mediaSession.setActionHandler("pause", () => player.pause());
    navigator.mediaSession.setActionHandler("previoustrack", () => player.prev());
    navigator.mediaSession.setActionHandler("nexttrack", () => player.next());
  } catch {
    // Some browsers lack a handler; the page still works.
  }
}

// --- rendering: sidebar, toolbar, content ------------------------------------

function render() {
  if (S.signedOut) return;
  app.replaceChildren(sidebar(), main());
  renderPlayerBar();
}

function sidebar() {
  const count = (n) => el("span", { class: "muted small" }, String(n));
  const link = (label, hash, n, on) =>
    el("a", { href: hash, class: on ? "on" : null, "aria-current": on ? "page" : null }, label, n != null ? count(n) : null);
  const lists = S.playlists.map((p) =>
    link(p.name, `#playlist/${p.id}`, p.items.length, S.view === "playlist" && S.arg === p.id));
  const side = el("aside", { class: "uc-side", "aria-label": "Library" },
    el("h2", { text: "Library" }),
    el("a", { href: "#songs", class: S.view === "songs" && !S.artistFilter ? "on" : null, onclick: () => { S.artistFilter = ""; } }, "Songs", count(S.tracks.length)),
    link("Albums", "#albums", S.albums.size, S.view === "albums" || S.view === "album"),
    link("Artists", "#artists", S.artists.size, S.view === "artists" || (S.view === "songs" && !!S.artistFilter)),
    link("Recently added", "#recent", null, S.view === "recent"),
    el("h2", { text: "Playlists" }),
    lists,
    el("a", { href: "#newplaylist", class: "accent-link", onclick: (e) => { e.preventDefault(); newPlaylistDialog(); } }, "New playlist"),
    el("div", { class: "end" },
      link("Recently deleted", "#trash", (S.trashed || []).length, S.view === "trash"),
      meter()));
  return side;
}

function meter() {
  const st = S.status;
  if (!st) return el("div");
  const total = st.used + st.free;
  const pct = total ? Math.min(100, (st.used / total) * 100) : 0;
  const bar = el("div", { class: "meter", role: "img", "aria-label": `${fmtSize(st.used)} used` });
  bar.append(el("div", { class: "meter-in" }));
  bar.firstChild.style.setProperty("width", `${pct.toFixed(1)}%`);
  return el("div", { class: "store" }, bar,
    el("p", { class: "muted small" }, `${st.songs} songs · ${fmtSize(st.used)} used · ${fmtSize(st.free)} free`));
}

function main() {
  const wrap = el("div", { class: "uc-main" });
  wrap.append(...[
    S.uploads.length && !S.importing ? unfinishedCard() : null,
    S.importing ? progressCard() : null,
    toolbar(),
    S.sel.size && isListView() ? selectionBar() : null,
    el("div", { class: "wrap", id: "content" }),
  ].filter(Boolean));
  queueMicrotask(renderList);
  return wrap;
}

function isListView() {
  return ["songs", "recent", "album", "artist", "playlist", "trash"].includes(S.view);
}

function toolbar() {
  const bits = [];
  const search = el("input", {
    type: "search", placeholder: S.view === "albums" ? "Search albums" : "Search music",
    "aria-label": "Search music", value: S.query,
    oninput: (e) => { S.query = e.target.value; renderList(); },
    onkeydown: (e) => { if (e.key === "Escape") { S.query = ""; e.target.value = ""; renderList(); } },
  });
  const searchBox = el("div", { class: "uc-tool-search" }, search);
  bits.push(searchBox);
  const r = el("div", { class: "r" });
  if (S.view === "songs" || S.view === "recent" || S.view === "album" || S.view === "artist") {
    const sort = el("select", { "aria-label": "Sort", onchange: (e) => { S.sort = e.target.value; renderList(); } },
      ...[["artist", "Sort: Artist"], ["title", "Sort: Title"], ["album", "Sort: Album"], ["added", "Sort: Recently added"], ["length", "Sort: Length"]]
        .map(([v, l]) => el("option", { value: v, selected: S.sort === v || null }, l)));
    r.append(sort);
  }
  if (S.view === "songs" || S.view === "recent" || S.view === "album") {
    r.append(btn("Shuffle all", { ico: "shuffle", onClick: shuffleAll, disabled: S.tracks.length === 0 }));
  }
  if (S.view === "playlist") {
    const pl = S.playlists.find((p) => p.id === S.arg);
    r.append(btn("Play", { ico: "play", onClick: () => playPlaylist(false), disabled: !pl?.items.length }));
    r.append(btn("Shuffle", { ico: "shuffle", onClick: () => playPlaylist(true), disabled: !pl?.items.length }));
    r.append(exportMenu(pl));
    r.append(btn("Rename", { quiet: true, onClick: () => renamePlaylist(pl) }));
    r.append(btn("Delete playlist", { danger: true, onClick: () => deletePlaylist(pl) }));
  }
  if (S.view === "trash") {
    r.append(btn("Empty now", { quiet: true, onClick: emptyTrash, disabled: !(S.trashed || []).length }));
  }
  if (S.view !== "trash" && S.view !== "playlist") {
    r.append(addMenu());
  }
  bits.push(r);
  return el("div", { class: "uc-tool" }, ...bits);
}

function addMenu() {
  const pop = el("details", { class: "uc-pop" },
    el("summary", { class: "button", role: "button" }, icon("new"), "Add music"),
    el("div", {},
      el("p", { class: "muted small", text: "Songs are stored on this UC-1. Files you add are never changed." }),
      el("div", { class: "actions" },
        btn("Choose files", { ico: "import", quiet: true, onClick: () => { pop.open = false; $("#files").click(); } }),
        btn("Choose folder", { ico: "import", quiet: true, onClick: () => { pop.open = false; $("#folder").click(); } }))));
  return pop;
}

function exportMenu(pl) {
  return el("details", { class: "uc-pop" },
    el("summary", { class: "button quiet", role: "button", disabled: !pl?.items.length || null }, icon("download"), "Export"),
    el("div", {},
      el("div", { class: "actions" },
        el("a", { class: "button quiet", href: `api/playlists/${pl?.id}/m3u`, download: "" }, "Playlist file (M3U8)"),
        el("a", { class: "button quiet", href: `api/zip?playlist=${pl?.id}`, download: "" }, "ZIP of songs"))));
}

function selectionBar() {
  const ids = [...S.sel];
  const bar = el("div", { class: "selbar" },
    el("span", { class: "small", text: `${ids.length} selected` }),
    btn("Play", { ico: "play", onClick: () => playIds(ids, 0, false) }),
    btn("Add to queue", { quiet: true, onClick: () => { ids.forEach((id) => player.queue.push(id)); toast(`Added ${ids.length} to the queue.`); player.emit("change"); } }),
    btn("Add to playlist…", { quiet: true, onClick: () => addToPlaylistDialog(ids) }),
    ids.length === 1 ? btn("Details…", { quiet: true, onClick: () => detailsDialog(ids) }) : btn("Edit details…", { quiet: true, onClick: () => detailsDialog(ids) }),
    S.view === "trash"
      ? btn("Restore", { quiet: true, ico: "restore", onClick: () => restoreIds(ids) })
      : btn("Delete", { danger: true, ico: "trash", onClick: () => deleteIds(ids) }),
    btn("Clear", { quiet: true, onClick: () => { S.sel.clear(); render(); } }));
  return bar;
}

function unfinishedCard() {
  const bytes = S.uploads.reduce((n, u) => n + (u.offset || 0), 0);
  return el("section", { class: "card unfinished" },
    el("p", { text: `${S.uploads.length} ${S.uploads.length === 1 ? "song was" : "songs were"} not finished (${fmtSize(bytes)} stored). Choose them again to continue, or discard them.` }),
    el("div", { class: "actions" },
      btn("Choose songs again", { quiet: true, onClick: () => $("#files").click() }),
      btn("Discard", { quiet: true, onClick: discardUploads })));
}

function progressCard() {
  const p = S.progress || { done: 0, total: 0, name: "", bytes: 0, size: 1 };
  const pct = p.size ? Math.min(100, (p.bytes / p.size) * 100) : 0;
  const bar = el("div", { class: "meter", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": Math.round(pct) });
  bar.append(el("div", { class: "meter-in" }));
  bar.firstChild.style.setProperty("width", `${pct.toFixed(1)}%`);
  return el("section", { class: "card progress" },
    el("p", { text: `Adding ${Math.min(p.done + 1, p.total)} of ${p.total}: ${p.name}` }),
    bar,
    el("p", { class: "muted small", text: "Keep this page open until it finishes. Stopping keeps the parts already sent, so the same songs can be added again later." }),
    el("div", { class: "actions" }, btn("Stop", { quiet: true, onClick: () => { S.stop = true; } })));
}

// --- content lists -------------------------------------------------------------

function visibleTracks() {
  let list;
  if (S.view === "trash") list = S.trashed || [];
  else if (S.view === "album") list = (S.albums.get(S.arg)?.tracks || []).slice().sort(albumOrder);
  else if (S.view === "artist") list = S.artists.get(S.arg)?.tracks || [];
  else if (S.view === "recent") list = [...S.tracks].sort((a, b) => (b.added || "").localeCompare(a.added || ""));
  else if (S.view === "playlist") {
    const p = S.playlists.find((x) => x.id === S.arg);
    list = (p?.items || []).map((id) => S.byId.get(id)).filter((t) => t && !t.deleted);
  } else list = S.artistFilter ? (S.artists.get(S.artistFilter)?.tracks || []) : S.tracks;
  if (S.query) {
    const q = S.query.toLowerCase();
    list = list.filter((t) => [t.title, t.artist, t.albumArtist, t.album, t.name].some((x) => (x || "").toLowerCase().includes(q)));
  }
  if (!["playlist", "album"].includes(S.view)) list = sortTracks(list, S.sort);
  return list;
}

function albumOrder(a, b) {
  return (a.disc || 1) - (b.disc || 1) || (a.track || 0) - (b.track || 0) || a.title.localeCompare(b.title);
}

function sortTracks(list, by) {
  const out = [...list];
  const cmp = {
    title: (a, b) => a.title.localeCompare(b.title),
    artist: (a, b) => (a.artist || "").localeCompare(b.artist || "") || (a.album || "").localeCompare(b.album || "") || albumOrder(a, b),
    album: (a, b) => (a.album || "").localeCompare(b.album || "") || albumOrder(a, b),
    added: (a, b) => (b.added || "").localeCompare(a.added || ""),
    length: (a, b) => (a.duration || 0) - (b.duration || 0),
  }[by];
  if (cmp) out.sort(cmp);
  return out;
}

function renderList() {
  const box = $("#content");
  if (!box || S.signedOut) return;
  box.replaceChildren();
  if (S.view === "albums") return box.append(albumGrid());
  if (S.view === "artists") return box.append(artistList());
  if (S.view === "album") box.append(albumHeader());
  const list = visibleTracks();
  if (!list.length) return box.append(emptyState());
  box.append(trackTable(list));
}

function emptyState() {
  if (S.view === "trash") return el("p", { class: "uc-blank muted", text: "Recently deleted is empty." });
  if (S.query) return el("p", { class: "muted uc-blank", text: `No songs match "${S.query}".` });
  const actions = [];
  let line = "No songs here yet.";
  if (S.view === "playlist") {
    line = "No songs here yet.";
    actions.push(btn("Choose songs", { main: true, onClick: () => { location.hash = "#songs"; } }));
  } else if (S.view === "albums" || S.view === "artists" || S.view === "recent" || S.view === "album") {
    line = S.view === "albums" ? "No albums here yet." : S.view === "artists" ? "No artists here yet." : "No songs here yet.";
    actions.push(btn("Add music", { main: true, ico: "import", onClick: () => $("#files").click() }));
  } else {
    actions.push(btn("Add music", { main: true, ico: "import", onClick: () => $("#files").click() }));
    actions.push(btn("Choose folder", { quiet: true, onClick: () => $("#folder").click() }));
  }
  return el("div", { class: "uc-blank" }, icon("box"), el("p", { text: line }),
    el("div", { class: "actions" }, actions),
    S.view === "songs" ? el("p", { class: "muted small", text: "Drop songs here to add them. MP3, AAC, FLAC, WAV, Ogg and Opus play in most browsers." }) : null);
}

function trackTable(list) {
  const tbody = el("tbody");
  list.forEach((t, i) => tbody.append(trackRow(t, i, list)));
  const table = el("table", { class: "songs", "aria-label": "Songs" },
    el("thead", {}, el("tr", {},
      el("th", { text: "Title" }), el("th", { class: "hide-narrow", text: "Artist" }), el("th", { class: "hide-narrow", text: "Album" }),
      el("th", { class: "num", text: "Length" }), el("th", { "aria-label": "Actions" }))),
    tbody);
  return el("div", { class: "table-wrap" }, table);
}

function trackRow(t, i, list) {
  const isNow = player.current?.id === t.id;
  const ok = playable(t);
  const sel = S.sel.has(t.id);
  const title = el("div", { class: "title-cell" },
    artwork(t, 40),
    el("div", { class: "title-text" },
      el("span", { class: isNow ? "now" : null, text: t.title || t.name }),
      ok ? null : el("span", { class: "warn small", text: "Cannot play on this computer" })));
  const menuBtn = el("button", { type: "button", class: "icon-btn", "aria-label": `Actions for ${t.title}`, title: "Actions", onclick: (e) => { e.stopPropagation(); rowMenu(e.currentTarget, t, i, list); } }, icon("more"));
  const row = el("tr", {
    class: [sel ? "sel" : "", isNow ? "playing" : ""].join(" ").trim(),
    tabindex: 0,
    "data-id": t.id,
    onclick: (e) => selectRow(e, t, list, i),
    onkeydown: (e) => { if (e.key === "Enter") playIds(list.map((x) => x.id), i, false); },
  },
  el("td", {}, title),
  el("td", { class: "muted hide-narrow", text: t.artist || "" }),
  el("td", { class: "muted hide-narrow", text: t.album || "" }),
  el("td", { class: "num muted", text: t.duration ? fmtTime(t.duration) : "" }),
  el("td", { class: "end-cell" }, menuBtn));
  return row;
}

function selectRow(e, t, list, i) {
  if (e.target.closest("button")) return;
  // The selection bar can push the rows down between the two clicks, so the
  // second click may land on a neighbour. Play the row the first click chose.
  if (e.detail === 2) {
    const ids = list.map((x) => x.id);
    const at = ids.indexOf(S.lastSel);
    playIds(ids, at >= 0 ? at : i, false);
    return;
  }
  if (e.shiftKey && S.lastSel) {
    const ids = list.map((x) => x.id);
    const a = ids.indexOf(S.lastSel), b = ids.indexOf(t.id);
    const [lo, hi] = a < b ? [a, b] : [b, a];
    for (let k = lo; k <= hi; k++) S.sel.add(ids[k]);
  } else if (e.ctrlKey || e.metaKey) {
    S.sel.has(t.id) ? S.sel.delete(t.id) : S.sel.add(t.id);
  } else {
    S.sel.clear();
    S.sel.add(t.id);
  }
  S.lastSel = t.id;
  render();
}

function artwork(t, size) {
  if (t.cover) return el("img", { class: "art", src: `covers/${t.cover}`, alt: "", width: size, height: size, loading: "lazy" });
  return el("span", { class: "art placeholder", style: `width:${size}px;height:${size}px` }, icon("note"));
}

// rowMenu opens the actions for one song.
function rowMenu(anchor, t, i, list) {
  closeMenu();
  const items = [
    ["Play", () => playIds(list.map((x) => x.id), i, false)],
    ["Play next", () => playNext([t.id])],
    ["Add to queue", () => { player.queue.push(t.id); toast("Added to the queue."); player.emit("change"); }],
    ["Add to playlist…", () => addToPlaylistDialog([t.id])],
    ["Details…", () => detailsDialog([t.id])],
    ["Download", () => { location.href = `download/${t.id}`; }],
  ];
  if (S.view === "playlist") {
    const pl = S.playlists.find((p) => p.id === S.arg);
    items.push(["Move up", () => moveInPlaylist(pl, i, -1)], ["Move down", () => moveInPlaylist(pl, i, 1)], ["Remove from playlist", () => removeFromPlaylist(pl, t.id)]);
  }
  if (S.view === "trash") items.push(["Restore", () => restoreIds([t.id])], ["Delete forever", () => purgeIds([t.id])]);
  else items.push(["Delete", () => deleteIds([t.id])]);
  const menu = el("div", { class: "menu", role: "menu" },
    ...items.map(([label, fn]) => el("button", { type: "button", role: "menuitem", class: label.startsWith("Delete") || label.startsWith("Remove") ? "menu-danger" : null, onclick: () => { closeMenu(); fn(); } }, label)));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.setProperty("top", `${r.bottom + window.scrollY + 4}px`);
  menu.style.setProperty("left", `${Math.max(8, r.right - 200 + window.scrollX)}px`);
  menu.firstChild?.focus();
  setTimeout(() => document.addEventListener("click", closeMenuOnce, { once: true }), 0);
  rowMenu.current = menu;
}
function closeMenuOnce() { closeMenu(); }
function closeMenu() {
  rowMenu.current?.remove();
  rowMenu.current = null;
}

function albumGrid() {
  const list = [...S.albums.values()].filter((a) => !S.query || `${a.title} ${a.artist}`.toLowerCase().includes(S.query.toLowerCase()))
    .sort((a, b) => a.title.localeCompare(b.title));
  if (!list.length) return emptyState();
  return el("div", { class: "grid" }, ...list.map((a) =>
    el("a", { class: "tile", href: `#album/${a.key}` },
      el("div", { class: "tile-art" }, a.cover ? el("img", { src: `covers/${a.cover}`, alt: "", loading: "lazy" }) : el("span", { class: "art placeholder big" }, icon("note"))),
      el("div", { class: "tile-title", text: a.title }),
      el("div", { class: "muted small", text: `${a.artist} · ${a.tracks.length} songs` }))));
}

function artistList() {
  const list = [...S.artists.values()].filter((a) => !S.query || a.name.toLowerCase().includes(S.query.toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!list.length) return emptyState();
  const openArtist = (key) => { S.artistFilter = key; location.hash = "#songs"; routeFromHash(); };
  return el("table", { class: "songs", "aria-label": "Artists" },
    el("tbody", {}, ...list.map((a) => el("tr", { tabindex: 0, onclick: () => openArtist(a.key), onkeydown: (e) => { if (e.key === "Enter") openArtist(a.key); } },
      el("td", { text: a.name }), el("td", { class: "num muted", text: `${a.tracks.length} songs` })))));
}

function albumHeader() {
  const a = S.albums.get(S.arg);
  if (!a) return el("p", { class: "muted", text: "This album is no longer in the library." });
  const total = a.tracks.reduce((n, t) => n + (t.duration || 0), 0);
  const ids = a.tracks.slice().sort(albumOrder).map((t) => t.id);
  return el("header", { class: "album-head" },
    el("div", { class: "album-art" }, a.cover ? el("img", { src: `covers/${a.cover}`, alt: "" }) : el("span", { class: "art placeholder big" }, icon("note"))),
    el("div", {},
      el("h2", { class: "album-title", text: a.title }),
      el("p", { class: "muted", text: `${a.artist}${a.year ? ` · ${a.year}` : ""} · ${a.tracks.length} songs${total ? ` · ${fmtTime(total)}` : ""}` }),
      el("div", { class: "actions left" },
        btn("Play", { ico: "play", quiet: true, onClick: () => playIds(ids, 0, false) }),
        btn("Shuffle", { ico: "shuffle", quiet: true, onClick: () => playIds(ids, 0, true) }),
        el("a", { class: "button quiet", href: `api/zip?album=${a.key}`, download: "" }, icon("download"), "Download album (ZIP)"))));
}

function selectionIds(list) { return list.map((t) => t.id); }

// --- playback commands ---------------------------------------------------------

function playIds(ids, start, shuffleOn) {
  if (S.remote) return remoteCmd("play", { ids, start, shuffle: shuffleOn });
  const ok = player.load(ids, start, { shuffle: shuffleOn });
  if (!ok) toast("None of these songs can be played on this computer.");
  else player.play();
}

function playPlaylist(shuffleOn) {
  const pl = S.playlists.find((p) => p.id === S.arg);
  const ids = (pl?.items || []).filter((id) => S.byId.get(id) && !S.byId.get(id).deleted);
  if (!ids.length) return;
  playIds(ids, 0, shuffleOn);
}

// shuffleAll plays the whole library in random order. The first song is
// picked at random; the rest follows the shuffled order.
function shuffleAll() {
  const ids = S.tracks.filter((t) => playable(t)).map((t) => t.id);
  if (!ids.length) return toast("None of these songs can be played on this computer.");
  const first = shuffle(ids)[0];
  playIds(ids, ids.indexOf(first), true);
}

function playNext(ids) {
  if (S.remote) return remoteCmd("next", { ids });
  if (!player.queue.length) return playIds(ids, 0, false);
  const at = player.index + 1;
  player.queue.splice(at, 0, ...ids);
  player.emit("change");
  toast("Will play next.");
}

// --- player bar ----------------------------------------------------------------

function renderPlayerBar() {
  if (S.signedOut) return;
  const snap = S.remote ? S.remoteSnap : player.snapshot();
  const cur = snap && (snap.id ? snap : null);
  const title = cur ? cur.title : "Nothing playing";
  const artist = cur ? [cur.artist, cur.album].filter(Boolean).join(" · ") : "Choose songs to play";
  const playing = cur && cur.playing;
  const cover = cur?.cover || (cur?.albumKey && S.albums.get(cur.albumKey)?.cover) || (S.byId.get(cur?.id || "")?.cover) || "";
  const artEl = cover ? el("img", { class: "art", src: `covers/${cover}`, alt: "", width: 44, height: 44 }) : el("span", { class: "art placeholder", style: "width:44px;height:44px" }, icon("note"));
  const shuffleOn = cur ? cur.shuffle : player.shuffleOn;
  const repeat = cur ? cur.repeat : player.repeat;
  const remoteNote = S.remote ? el("p", { class: "remote-note small", text: "Playing in the player window" }) : null;
  const controls = el("div", { class: "transport" },
    iconBtn("shuffle", "Shuffle", shuffleOn, () => S.remote ? remoteCmd("shuffle") : player.toggleShuffle()),
    iconBtn("prev", "Previous (P)", false, () => S.remote ? remoteCmd("prev") : player.prev()),
    el("button", { type: "button", class: "play-btn", "aria-label": playing ? "Pause" : "Play", title: playing ? "Pause (Space)" : "Play (Space)", onclick: () => S.remote ? remoteCmd("toggle") : player.toggle() }, icon(playing ? "pause" : "play")),
    iconBtn("next", "Next (N)", false, () => S.remote ? remoteCmd("next") : player.next()),
    iconBtn("repeat", `Repeat: ${repeat === "one" ? "one song" : repeat === "all" ? "all" : "off"}`, repeat !== "off", () => S.remote ? remoteCmd("repeat") : player.cycleRepeat()));
  const dur = cur ? cur.duration || 0 : 0;
  const pos = cur ? cur.position || 0 : 0;
  const seek = el("input", { type: "range", class: "seek", min: 0, max: Math.max(1, Math.floor(dur)), step: 1, value: Math.floor(pos), "aria-label": "Position", onchange: (e) => { const v = Number(e.target.value); S.remote ? remoteCmd("seek", { v }) : player.seek(v); } });
  const progress = el("div", { class: "progress-row" }, el("span", { class: "small muted", id: "t-now", text: fmtTime(pos) }), seek, el("span", { class: "small muted", id: "t-end", text: fmtTime(dur) }));
  const right = el("div", { class: "bar-right" },
    S.remote ? null : el("label", { class: "vol" }, icon("volume"), el("input", { type: "range", min: 0, max: 1, step: 0.05, value: player.audio.volume, "aria-label": "Volume", oninput: (e) => { player.audio.volume = Number(e.target.value); } })),
    S.remote || POPOUT ? null : iconBtn("queue", "Show the queue", false, showQueue),
    POPOUT ? null : el("button", { type: "button", class: "quiet", title: "Open the player in its own window so the music keeps playing while you use other apps", onclick: popOut }, icon("popout"), "Pop out"));
  playerEl.replaceChildren(
    el("div", { class: "bar-now" }, artEl, el("div", { class: "now-text" }, el("div", { class: "now-title", text: title }), el("div", { class: "muted small", text: artist }), remoteNote)),
    el("div", { class: "bar-mid" }, controls, progress),
    right);
  playerEl.hidden = false;
  document.body.classList.add("has-player");
}

function iconBtn(name, label, on, fn) {
  return el("button", { type: "button", class: `icon-btn${on ? " on" : ""}`, "aria-label": label, title: label, "aria-pressed": on ? "true" : null, onclick: fn }, icon(name));
}

function renderTime() {
  const now = $("#t-now"), end = $("#t-end"), seek = $(".seek");
  if (!now || S.remote) return;
  const pos = player.audio.currentTime || 0;
  const dur = player.audio.duration || player.current?.duration || 0;
  now.textContent = fmtTime(pos);
  if (end) end.textContent = fmtTime(dur);
  if (seek && document.activeElement !== seek) { seek.max = Math.max(1, Math.floor(dur)); seek.value = Math.floor(pos); }
}

function showQueue() {
  const list = player.queue.map((id) => S.byId.get(id)).filter(Boolean);
  const body = el("div", { class: "queue" },
    el("p", { class: "muted small", text: list.length ? `${list.length} songs in the queue` : "The queue is empty." }),
    el("div", { class: "queue-list" }, ...list.map((t, i) => el("div", { class: `queue-row${i === player.index ? " now" : ""}` }, el("span", { text: t.title }), el("span", { class: "muted small", text: t.artist })))),
    el("div", { class: "actions" }, btn("Close", { quiet: true, onClick: closeDialog })));
  openDialog(el("div", { class: "card dialog" }, el("h2", { text: "Queue" }), body));
}

// --- pop-out player and hand-over ------------------------------------------------

const bc = "BroadcastChannel" in window ? new BroadcastChannel(CHANNEL) : null;

function broadcast() {
  // The page's own state reaches the pop-out window through its status
  // messages; nothing else to send here.
}

// popOut saves the queue and place first, so the new window starts from
// them, then opens the window and waits for it to take over.
async function popOut() {
  await player.save();
  const win = window.open("./player", "uc1-music-player", "popup,width=460,height=240");
  if (!win) {
    toast("The pop-out window was blocked. Allow pop-ups for this page to keep listening in its own window.");
  }
}

function handleChannel(msg) {
  if (!msg || typeof msg !== "object") return;
  if (!POPOUT) {
    if (msg.t === "owner") {
      player.pause();
      S.remote = true;
      S.remoteSnap = null;
      render();
    }
    if (msg.t === "status" && S.remote) {
      S.remoteSnap = msg.s;
      renderPlayerBar();
    }
    if (msg.t === "bye" && S.remote) {
      S.remote = false;
      S.remoteSnap = null;
      restorePlayer().then(() => render());
    }
  } else {
    if (msg.t === "cmd") popoutCommand(msg);
  }
}

function remoteCmd(c, extra = {}) {
  bc?.postMessage({ t: "cmd", c, ...extra });
}

function popoutCommand(msg) {
  switch (msg.c) {
    case "toggle": player.toggle(); break;
    case "next": player.next(); break;
    case "prev": player.prev(); break;
    case "seek": player.seek(msg.v); break;
    case "shuffle": player.toggleShuffle(); break;
    case "repeat": player.cycleRepeat(); break;
    case "play": {
      const ok = player.load(msg.ids, msg.start, { shuffle: msg.shuffle });
      if (ok) player.play();
      break;
    }
  }
  popoutStatus();
}

function popoutStatus() {
  bc?.postMessage({ t: "status", s: player.snapshot() });
}

async function restorePlayer() {
  try {
    const st = await call("GET", "api/player");
    S.playerRev = st.rev;
    player.restore(st);
  } catch {
    // Nothing saved yet.
  }
}

// --- dialogs -----------------------------------------------------------------------

function openDialog(node) {
  dialogEl.replaceChildren(node);
  dialogEl.hidden = false;
  document.body.classList.add("dialog-open");
  const first = node.querySelector("input, button");
  first?.focus();
}

function closeDialog() {
  dialogEl.hidden = true;
  dialogEl.replaceChildren();
  document.body.classList.remove("dialog-open");
}

function confirmDialog(title, text, okLabel, onOk, { danger = false } = {}) {
  openDialog(el("div", { class: "card dialog", role: "dialog", "aria-modal": "true", "aria-label": title },
    el("h2", { text: title }),
    el("p", { text }),
    el("div", { class: "actions" },
      btn(okLabel, { main: !danger, danger, onClick: () => { closeDialog(); onOk(); } }),
      btn("Cancel", { quiet: true, onClick: closeDialog }))));
}

function newPlaylistDialog(ids = [], onDone) {
  const input = el("input", { type: "text", maxlength: 100, placeholder: "Name", "aria-label": "Playlist name" });
  const note = el("p", { class: "muted small", role: "status" });
  const submit = async () => {
    const name = input.value.trim();
    if (!name) { note.textContent = "Give the playlist a name."; return; }
    try {
      const p = await call("POST", "api/playlists", { name, items: ids });
      closeDialog();
      await loadPlaylists();
      render();
      toast(`Created “${p.name}”.`);
      onDone?.(p);
    } catch (e) {
      if (e.status === 409 && e.data.suggest) {
        input.value = e.data.suggest;
        note.textContent = `A playlist with that name exists. Use “${e.data.suggest}”?`;
      } else note.textContent = e.message;
    }
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
  openDialog(el("div", { class: "card dialog", role: "dialog", "aria-modal": "true", "aria-label": "New playlist" },
    el("h2", { text: "New playlist" }),
    el("label", {}, "Name", input),
    note,
    el("div", { class: "actions" },
      btn("Create", { main: true, onClick: submit }),
      btn("Cancel", { quiet: true, onClick: closeDialog }))));
}

function addToPlaylistDialog(ids) {
  const rows = S.playlists.map((p) => btn(`${p.name}  (${p.items.length})`, { quiet: true, onClick: () => addToPlaylist(p, ids) }));
  openDialog(el("div", { class: "card dialog", role: "dialog", "aria-modal": "true", "aria-label": "Add to playlist" },
    el("h2", { text: "Add to playlist" }),
    S.playlists.length ? el("div", { class: "choices" }, ...rows) : el("p", { class: "muted", text: "No playlists yet." }),
    el("div", { class: "actions" },
      btn("New playlist", { main: true, ico: "plus", onClick: () => newPlaylistDialog(ids) }),
      btn("Cancel", { quiet: true, onClick: closeDialog }))));
}

async function addToPlaylist(p, ids, again = null) {
  const have = new Set(p.items);
  const dups = ids.filter((id) => have.has(id));
  if (dups.length && again === null) {
    openDialog(el("div", { class: "card dialog", role: "dialog", "aria-modal": "true" },
      el("h2", { text: "Already in this playlist" }),
      el("p", { text: `${dups.length === ids.length ? "These songs are" : `${dups.length} of these songs are`} already in “${p.name}”.` }),
      el("div", { class: "actions" },
        btn("Add again", { main: true, onClick: () => { closeDialog(); addToPlaylist(p, ids, true); } }),
        btn("Skip", { quiet: true, onClick: () => { closeDialog(); addToPlaylist(p, ids.filter((x) => !have.has(x)), true); } }))));
    return;
  }
  const items = [...p.items, ...ids.filter((id) => !dups.length || again)];
  try {
    await call("PATCH", `api/playlists/${p.id}`, { items, rev: p.rev });
    closeDialog();
    toast(`Added to “${p.name}”.`);
    await loadPlaylists();
    render();
  } catch (e) { toast(e.message); }
}

function detailsDialog(ids) {
  const list = ids.map((id) => S.byId.get(id)).filter(Boolean);
  if (!list.length) return;
  const multi = list.length > 1;
  const fields = [
    ["title", "Title"], ["artist", "Artist"], ["albumArtist", "Album artist"], ["album", "Album"],
    ["track", "Track"], ["disc", "Disc"], ["year", "Year"], ["genre", "Genre"],
  ];
  const inputs = {};
  const grid = el("div", { class: "fields" });
  for (const [key, label] of fields) {
    const values = new Set(list.map((t) => String(t[key] ?? "")));
    const same = values.size === 1;
    const input = el("input", { type: key === "track" || key === "disc" || key === "year" ? "number" : "text", value: same ? [...values][0] : "", placeholder: multi && !same ? "Keep" : "", "aria-label": label, "data-key": key });
    inputs[key] = { input, original: same ? [...values][0] : null };
    grid.append(el("label", {}, label, input));
  }
  const note = el("p", { class: "muted small", text: "Changes are saved in the library. The file itself is never changed." });
  const save = async () => {
    const set = {};
    for (const [key, { input, original }] of Object.entries(inputs)) {
      if (input.value === "" && original === null) continue;
      if (input.value === original) continue;
      if (input.value === "" && multi) continue;
      if (["track", "disc", "year"].includes(key)) set[key] = Number(input.value) || 0;
      else set[key] = input.value;
    }
    if (!Object.keys(set).length) { closeDialog(); return; }
    try {
      await call("PATCH", "api/tracks", { ids, set, rev: multi ? 0 : list[0].rev });
      closeDialog();
      await loadLibrary();
      render();
      toast("Details saved.");
    } catch (e) { note.textContent = e.message; }
  };
  openDialog(el("div", { class: "card dialog wide", role: "dialog", "aria-modal": "true", "aria-label": "Details" },
    el("h2", { text: multi ? `Details for ${list.length} songs` : "Details" }),
    grid, note,
    el("div", { class: "actions" },
      btn("Save", { main: true, onClick: save }),
      btn("Cancel", { quiet: true, onClick: closeDialog }))));
}

// --- selection actions -----------------------------------------------------------------

async function deleteIds(ids) {
  try {
    await call("POST", "api/tracks/delete", { ids });
    S.sel.clear();
    toast(`Moved ${ids.length === 1 ? "1 song" : `${ids.length} songs`} to Recently deleted.`);
    await refresh();
  } catch (e) { toast(e.message); }
}

async function restoreIds(ids) {
  try {
    await call("POST", "api/tracks/restore", { ids });
    S.sel.clear();
    toast("Restored.");
    await refresh();
  } catch (e) { toast(e.message); }
}

function purgeIds(ids) {
  confirmDialog("Delete forever?", `${ids.length === 1 ? "This song" : `These ${ids.length} songs`} will be removed from this UC-1 and cannot be recovered.`, "Delete forever", async () => {
    try {
      await raw("DELETE", "api/trash", JSON.stringify({ ids }), { "Content-Type": "application/json" });
      S.sel.clear();
      toast("Deleted.");
      await refresh();
    } catch (e) { toast(e.message); }
  }, { danger: true });
}

function emptyTrash() {
  const n = (S.trashed || []).length;
  confirmDialog("Empty Recently deleted?", `${n} ${n === 1 ? "song" : "songs"} will be removed from this UC-1 and cannot be recovered.`, "Empty now", async () => {
    try {
      await raw("DELETE", "api/trash", "", {});
      toast("Recently deleted is empty.");
      await refresh();
    } catch (e) { toast(e.message); }
  }, { danger: true });
}

// --- playlists actions ---------------------------------------------------------------

function renamePlaylist(pl) {
  if (!pl) return;
  const input = el("input", { type: "text", maxlength: 100, value: pl.name, "aria-label": "Playlist name" });
  const note = el("p", { class: "muted small" });
  const save = async () => {
    try {
      await call("PATCH", `api/playlists/${pl.id}`, { name: input.value, rev: pl.rev });
      closeDialog();
      await loadPlaylists();
      render();
    } catch (e) {
      if (e.status === 409 && e.data.suggest) { input.value = e.data.suggest; note.textContent = `That name is taken. Use “${e.data.suggest}”?`; }
      else note.textContent = e.message;
    }
  };
  openDialog(el("div", { class: "card dialog", role: "dialog", "aria-modal": "true" },
    el("h2", { text: "Rename playlist" }), el("label", {}, "Name", input), note,
    el("div", { class: "actions" }, btn("Save", { main: true, onClick: save }), btn("Cancel", { quiet: true, onClick: closeDialog }))));
}

function deletePlaylist(pl) {
  if (!pl) return;
  confirmDialog(`Delete “${pl.name}”?`, "The songs stay in your library.", "Delete playlist", async () => {
    try {
      await call("DELETE", `api/playlists/${pl.id}`);
      location.hash = "#songs";
      await loadPlaylists();
      render();
      toast("Playlist deleted.");
    } catch (e) { toast(e.message); }
  }, { danger: true });
}

async function removeFromPlaylist(pl, id) {
  if (!pl) return;
  const items = pl.items.filter((x) => x !== id);
  try {
    await call("PATCH", `api/playlists/${pl.id}`, { items, rev: pl.rev });
    await loadPlaylists();
    render();
  } catch (e) { toast(e.message); }
}

async function moveInPlaylist(pl, i, dir) {
  if (!pl) return;
  const j = i + dir;
  if (j < 0 || j >= pl.items.length) return;
  const items = [...pl.items];
  [items[i], items[j]] = [items[j], items[i]];
  try {
    await call("PATCH", `api/playlists/${pl.id}`, { items, rev: pl.rev });
    await loadPlaylists();
    render();
  } catch (e) { toast(e.message); }
}

// --- importing -----------------------------------------------------------------------

async function durationOf(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    a.preload = "metadata";
    const done = (v) => { URL.revokeObjectURL(url); a.removeAttribute("src"); resolve(v); };
    const timer = setTimeout(() => done(0), 8000);
    a.addEventListener("loadedmetadata", () => { clearTimeout(timer); done(Number.isFinite(a.duration) ? a.duration : 0); });
    a.addEventListener("error", () => { clearTimeout(timer); done(0); });
    a.src = url;
  });
}

function fromChooser(list) {
  const files = [];
  for (const f of list) {
    if (!f || !f.size) continue;
    files.push(f);
  }
  return files;
}

async function startImport(files) {
  if (!files.length) return toast("Choose songs to add.");
  if (S.importing) return toast("Songs are already being added.");
  let status;
  try { status = await call("GET", "api/status"); } catch (e) { return toast(e.message); }
  const total = files.reduce((n, f) => n + f.size, 0);
  const freeAfter = status.free - total;
  if (freeAfter < 0) {
    return openDialog(el("div", { class: "card dialog", role: "dialog", "aria-modal": "true" },
      el("h2", { text: "Not enough space" }),
      el("p", { text: `These songs need ${fmtSize(total)}, but only ${fmtSize(status.free)} is free. Free up space or add fewer songs. A reserve of ${fmtSize(RESERVE)} is always kept.` }),
      el("div", { class: "actions" }, btn("OK", { main: true, onClick: closeDialog }))));
  }
  openDialog(el("div", { class: "card dialog", role: "dialog", "aria-modal": "true" },
    el("h2", { text: `Add ${files.length === 1 ? "1 song" : `${files.length} songs`}?` }),
    el("p", { text: `${fmtSize(total)} in total. About ${fmtSize(freeAfter)} will stay free. Songs this UC-1 already has are skipped.` }),
    el("div", { class: "actions" },
      btn(`Add ${files.length === 1 ? "song" : "songs"}`, { main: true, onClick: () => { closeDialog(); runImport(files); } }),
      btn("Cancel", { quiet: true, onClick: closeDialog }))));
}

async function runImport(files) {
  S.importing = true;
  S.stop = false;
  const summary = { added: 0, dup: 0, refused: [] };
  S.progress = { done: 0, total: files.length, name: "", bytes: 0, size: 1 };
  render();
  const unfinished = new Map(S.uploads.map((u) => [`${u.name}|${u.size}`, u]));
  try {
    for (let i = 0; i < files.length; i++) {
      if (S.stop) break;
      const file = files[i];
      S.progress = { done: i, total: files.length, name: file.name, bytes: 0, size: file.size };
      renderProgress();
      try {
        await importOne(file, unfinished.get(`${file.name}|${file.size}`), summary);
      } catch (e) {
        if (e.status === 401) throw e;
        summary.refused.push(`${file.name}: ${e.message}`);
      }
      S.progress.done = i + 1;
    }
  } finally {
    S.importing = false;
    S.stop = false;
    await loadUploads().catch(() => {});
    await refresh();
    showSummary(summary, files.length, S.progress.done);
  }
}

function renderProgress() {
  const card = $(".progress");
  if (card) card.replaceWith(progressCard());
  else render();
}

async function importOne(file, resume, summary) {
  const tags = await readTags(file);
  let cover = "";
  if (tags.cover && !resume) {
    const pic = await redrawCover(tags.cover);
    if (pic) {
      try {
        const got = await raw("PUT", "api/covers", pic, { "Content-Type": "image/jpeg" });
        cover = got.hash;
      } catch { cover = ""; }
    }
  }
  delete tags.cover;
  let id;
  let offset = 0;
  if (resume) {
    id = resume.id;
    offset = resume.offset || 0;
  } else {
    const details = { ...tags, duration: await durationOf(file) };
    const started = await call("POST", "api/uploads", { name: file.name, size: file.size, details, cover });
    id = started.id;
  }
  for (let off = offset; off < file.size; ) {
    if (S.stop) return;
    const end = Math.min(off + PART, file.size);
    const body = file.slice(off, end);
    S.progress.bytes = off;
    let res;
    try {
      res = await fetch(`api/uploads/${id}?offset=${off}`, { method: "PUT", credentials: "same-origin", body });
    } catch {
      await sleep(1500);
      continue;
    }
    if (res.status === 401) { signedOut(); throw new ApiError(401, "Sign in again."); }
    if (res.status === 409) {
      const data = await res.json().catch(() => ({}));
      off = typeof data.offset === "number" ? data.offset : off;
      continue;
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(res.status, data.error || "The song could not be sent.");
    }
    off = end;
    S.progress.bytes = off;
    renderProgressBytes();
  }
  const out = await call("POST", `api/uploads/${id}/finish`);
  if (out.duplicate) summary.dup += 1;
  else summary.added += 1;
}

function renderProgressBytes() {
  const bar = $(".progress .meter-in");
  if (!bar || !S.progress?.size) return;
  bar.style.setProperty("width", `${Math.min(100, (S.progress.bytes / S.progress.size) * 100).toFixed(1)}%`);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function showSummary(s, total, done) {
  const lines = [];
  lines.push(s.added ? `Added ${s.added === 1 ? "1 song" : `${s.added} songs`}.` : "No new songs were added.");
  if (s.dup) lines.push(`${s.dup} ${s.dup === 1 ? "was" : "were"} already in your library.`);
  if (done < total) lines.push(`Stopped after ${done} of ${total}. The rest can be added again.`);
  openDialog(el("div", { class: "card dialog", role: "dialog", "aria-modal": "true" },
    el("h2", { text: "Done" }),
    ...lines.map((l) => el("p", { text: l })),
    s.refused.length ? el("div", { class: "refused" }, el("p", { class: "small", text: "Could not be added:" }), ...s.refused.slice(0, 12).map((r) => el("p", { class: "small warn", text: r }))) : null,
    el("div", { class: "actions" }, btn("Close", { main: true, onClick: closeDialog }))));
}

async function discardUploads() {
  try {
    for (const u of S.uploads) await call("DELETE", `api/uploads/${u.id}`);
    S.uploads = [];
    toast("Discarded the unfinished songs.");
    render();
  } catch (e) { toast(e.message); }
}

// --- wiring: inputs, drag and drop, keys ------------------------------------------

function wireInputs() {
  $("#files").addEventListener("change", (e) => { startImport(fromChooser([...e.target.files])); e.target.value = ""; });
  $("#folder").addEventListener("change", (e) => {
    const audio = fromChooser([...e.target.files]).filter((f) => /\.(mp3|m4a|mp4|aac|flac|wav|ogg|oga|opus|aiff?|webm|wma|m4p|alac)$/i.test(f.name));
    startImport(audio);
    e.target.value = "";
  });
  document.addEventListener("dragover", (e) => { if (e.dataTransfer?.types.includes("Files")) { e.preventDefault(); } });
  document.addEventListener("drop", (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    startImport(fromChooser([...e.dataTransfer.files]));
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { if (!dialogEl.hidden) closeDialog(); closeMenu(); return; }
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "") || document.activeElement?.isContentEditable;
    if (typing) return;
    if (e.key === "/") { e.preventDefault(); $("input[type=search]")?.focus(); }
    if (e.key === " ") { e.preventDefault(); S.remote ? remoteCmd("toggle") : player.toggle(); }
    if (e.key === "n" || e.key === "N") { S.remote ? remoteCmd("next") : player.next(); }
    if (e.key === "p" || e.key === "P") { S.remote ? remoteCmd("prev") : player.prev(); }
    if (e.key === "ArrowRight") { S.remote ? remoteCmd("seek", { v: (player.audio.currentTime || 0) + 5 }) : player.seek((player.audio.currentTime || 0) + 5); }
    if (e.key === "ArrowLeft") { S.remote ? remoteCmd("seek", { v: Math.max(0, (player.audio.currentTime || 0) - 5) }) : player.seek(Math.max(0, (player.audio.currentTime || 0) - 5)); }
  });
  window.addEventListener("hashchange", routeFromHash);
  if (bc) bc.onmessage = (e) => handleChannel(e.data);
  window.addEventListener("pagehide", () => {
    if (POPOUT) {
      bc?.postMessage({ t: "bye" });
      player.save();
    }
  });
  window.addEventListener("beforeunload", () => { if (!POPOUT && player.playing) player.save(); });
}

function routeFromHash() {
  const h = location.hash.replace(/^#/, "");
  const [name, arg = ""] = h.split("/");
  S.view = ["songs", "albums", "album", "artists", "artist", "recent", "playlist", "trash"].includes(name) ? name : "songs";
  S.arg = decodeURIComponent(arg);
  if (name !== "songs") S.artistFilter = "";
  if (name === "artist") { S.artistFilter = S.arg; S.view = "songs"; }
  S.sel.clear();
  S.query = "";
  render();
}

// --- popout page -----------------------------------------------------------------------

function setupPopout() {
  document.body.classList.add("popout");
  S.stateOwner = true;
  setInterval(popoutStatus, 1000);
  bc?.postMessage({ t: "owner" });
}

// --- boot ------------------------------------------------------------------------------

async function boot() {
  wireInputs();
  if (POPOUT) {
    setupPopout();
    // The window needs the songs to name what it plays.
    await Promise.all([loadLibrary(), loadStatus()]).catch((e) => toast(e.message));
    await restorePlayer();
    renderPlayerBar();
    return;
  }
  routeFromHash();
  try {
    await Promise.all([loadLibrary(), loadStatus(), loadPlaylists(), loadUploads()]);
  } catch (e) {
    if (e.status !== 401) toast(e.message);
  }
  await restorePlayer();
  render();
  if (!location.hash) location.hash = "#songs";
}

boot();

// Show the time as the song plays without re-rendering the page.
setInterval(() => { if (!S.remote && player.playing) renderTime(); }, 500);

// Remote snapshots arrive on their own; keep the bar fresh while remote.
setInterval(() => { if (S.remote && S.remoteSnap?.playing) renderPlayerBar(); }, 1000);

export { S, render };

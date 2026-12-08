// The app's JSON API, media upload in chunks and a per-page cache of media
// as blob URLs (media are immutable, so each crosses the USB link once).
import { newId, deckText } from "./model.js";

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function req(method, path, { json, body, headers = {}, raw = false } = {}) {
  const opts = { method, credentials: "same-origin", cache: "no-store", headers: { ...headers } };
  if (json !== undefined) {
    opts.body = JSON.stringify(json);
    opts.headers["Content-Type"] = "application/json";
  } else if (body !== undefined) opts.body = body;
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new ApiError("The UC-1 could not be reached. Check that it is still plugged in.", 0);
  }
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).error || msg; } catch { /* not JSON */ }
    if (res.status === 401 || res.status === 403) msg = "Your session has ended. Reload the page to sign in again.";
    if (res.status === 413) msg = msg || "That is too large for the UC-1.";
    throw new ApiError(msg, res.status);
  }
  if (raw) return res;
  const type = res.headers.get("Content-Type") || "";
  return type.includes("json") ? res.json() : res.text();
}

export const api = {
  library: () => req("GET", "api/library"),
  async deck(id) {
    const res = await req("GET", `api/decks/${id}`, { raw: true });
    const rev = +res.headers.get("X-Revision") || 0;
    return { deck: await res.json(), rev };
  },
  create(json, meta, folder = "") {
    return req("POST", "api/decks?folder=" + encodeURIComponent(folder), { body: json, headers: { "Content-Type": "application/json", "X-Deck-Meta": encodeURIComponent(JSON.stringify(meta)) } });
  },
  save(id, json, meta, rev, force = false) {
    return req("PUT", `api/decks/${id}?rev=${rev}${force ? "&force=1" : ""}`, { body: json, headers: { "Content-Type": "application/json", "X-Deck-Meta": encodeURIComponent(JSON.stringify(meta)) } });
  },
  update: (id, fields) => req("POST", `api/decks/${id}/update`, { json: fields }),
  duplicate: (id, title = "") => req("POST", `api/decks/${id}/duplicate`, { json: { title } }),
  trash: (id) => req("POST", `api/decks/${id}/delete`, { json: {} }),
  restore: (id) => req("POST", `api/decks/${id}/restore`, { json: {} }),
  purge: (id) => req("POST", `api/decks/${id}/purge`, { json: {} }),
  emptyTrash: () => req("POST", "api/trash/empty", { json: {} }),
  thumb: (id, blob) => req("PUT", `api/decks/${id}/thumb`, { body: blob, headers: { "Content-Type": blob.type } }),
  thumbURL: (id, v) => `api/decks/${id}/thumb?v=${v}`,
  versions: (id) => req("GET", `api/decks/${id}/versions`),
  newVersion: (id, name) => req("POST", `api/decks/${id}/versions`, { json: { name } }),
  version: (id, vid) => req("GET", `api/decks/${id}/versions/${vid}`),
  restoreVersion: (id, vid) => req("POST", `api/decks/${id}/versions/${vid}/restore`, { json: {} }),
  deleteVersion: (id, vid) => req("POST", `api/decks/${id}/versions/${vid}/delete`, { json: {} }),
  exportURL: (id) => `api/decks/${id}/export`,
  newFolder: (name) => req("POST", "api/folders", { json: { name } }),
  renameFolder: (id, name) => req("POST", `api/folders/${id}/rename`, { json: { name } }),
  deleteFolder: (id) => req("POST", `api/folders/${id}/delete`, { json: {} }),
  async importArchive(file, folder, onProgress) {
    const { token, chunk } = await req("POST", "api/import", { json: {} });
    await sendChunks(file, chunk, (off, part) => req("PUT", `api/import/${token}?offset=${off}&size=${file.size}`, { body: part, headers: { "Content-Type": "application/octet-stream" } }), onProgress);
    return req("POST", `api/import/${token}/done`, { json: { folder } });
  },
};

async function sendChunks(blob, chunk, put, onProgress) {
  const size = blob.size;
  let off = 0;
  do {
    const part = blob.slice(off, Math.min(size, off + chunk));
    let tries = 0;
    for (;;) {
      try {
        await put(off, part);
        break;
      } catch (e) {
        if (++tries >= 3 || (e.status && e.status !== 0 && e.status < 500)) throw e;
        await new Promise((r) => setTimeout(r, 600 * tries));
      }
    }
    off += part.size;
    if (onProgress) onProgress(off / size);
  } while (off < size);
}

const EXT = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/x-m4v": "m4v" };
export const IMAGE_TYPES = "image/png,image/jpeg,image/gif,image/webp,image/svg+xml";
export const VIDEO_TYPES = "video/mp4,video/webm,video/quicktime,video/x-m4v";
export const MAX_IMAGE = 16 << 20, MAX_VIDEO = 64 << 20;

export function mediaExt(type) { return EXT[type]; }

// Media cache: name -> blob URL, per deck.
export class Media {
  constructor(deckId) {
    this.deckId = deckId;
    this.urls = new Map();
    this.pending = new Map();
    this.listeners = new Set();
  }
  url(name, isVideo = false) {
    if (!name) return "";
    if (isVideo || /\.(mp4|webm|mov|m4v)$/.test(name)) return `api/decks/${this.deckId}/media/${name}`;
    const u = this.urls.get(name);
    if (u) return u;
    if (!this.pending.has(name)) this.pending.set(name, this.load(name));
    return "";
  }
  async load(name) {
    try {
      const res = await req("GET", `api/decks/${this.deckId}/media/${name}`, { raw: true });
      const blob = await res.blob();
      this.urls.set(name, URL.createObjectURL(blob));
      for (const l of this.listeners) l(name);
    } catch { /* shown as empty */ }
  }
  async ready(names) {
    for (const n of names) if (!/\.(mp4|webm|mov|m4v)$/.test(n)) this.url(n);
    await Promise.all([...names].map((n) => this.pending.get(n)).filter(Boolean));
  }
  async blob(name) {
    if (!this.urls.has(name)) { this.url(name); await this.pending.get(name); }
    const u = this.urls.get(name);
    if (u) return (await fetch(u)).blob();
    const res = await req("GET", `api/decks/${this.deckId}/media/${name}`, { raw: true });
    return res.blob();
  }
  onLoad(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  // add uploads a file and returns its name.
  async add(file, onProgress) {
    const ext = EXT[file.type];
    if (!ext) throw new ApiError("That kind of file cannot be placed on a slide. Use PNG, JPEG, GIF, WebP, SVG, MP4 or WebM.", 415);
    const video = file.type.startsWith("video/");
    if (file.size > (video ? MAX_VIDEO : MAX_IMAGE)) throw new ApiError(video ? "The video is larger than 64 MB. Shorten or compress it first." : "The picture is larger than 16 MB. Use a smaller picture.", 413);
    const name = newId(16) + "." + ext;
    await sendChunks(file, 4 << 20, (off, part) => req("PUT", `api/decks/${this.deckId}/media/${name}?offset=${off}&size=${file.size}`, { body: part, headers: { "Content-Type": "application/octet-stream" } }), onProgress);
    if (!video) this.urls.set(name, URL.createObjectURL(file));
    return name;
  }
  dispose() { for (const u of this.urls.values()) URL.revokeObjectURL(u); this.urls.clear(); }
}

export function deckMeta(deck) {
  return { title: deck.title, slides: deck.slides.length, text: deckText(deck, 1500) };
}

// createDeck stores a new deck, uploading the media an import produced.
export async function createDeck(deck, media, folder = "", onProgress) {
  const placeholder = JSON.stringify({ ...deck, slides: [] });
  void placeholder;
  const e = await api.create(JSON.stringify(deck), deckMeta(deck), folder);
  if (media && media.size) {
    const m = new Media(e.id);
    let i = 0;
    for (const [name, { bytes, type }] of media) {
      const blob = new Blob([bytes], { type });
      if (blob.size > (type.startsWith("video/") ? MAX_VIDEO : MAX_IMAGE)) continue;
      await sendChunks(blob, 4 << 20, (off, part) => req("PUT", `api/decks/${e.id}/media/${name}?offset=${off}&size=${blob.size}`, { body: part, headers: { "Content-Type": "application/octet-stream" } }));
      if (onProgress) onProgress(++i / media.size);
    }
    m.dispose();
  }
  return e;
}

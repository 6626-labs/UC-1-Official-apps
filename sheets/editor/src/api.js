// Talking to the UC-1: the library, loading workbooks (snapshot plus
// journal) and autosaving small patches, with periodic compaction into a
// new gzipped snapshot uploaded in pieces under the proxy's 8 MB limit.
import { Book } from './engine/book.js';

export class ApiError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

async function req(method, url, body, type = 'application/json') {
  const opts = { method, headers: {} };
  if (body !== undefined) { opts.body = type === 'application/json' && typeof body !== 'string' ? JSON.stringify(body) : body; opts.headers['Content-Type'] = type; }
  let res;
  try { res = await fetch(url, opts); } catch { throw new ApiError('The UC-1 cannot be reached. Check that it is plugged in.', 0); }
  if (!res.ok) {
    let msg = 'The UC-1 could not do that. Try again.';
    try { msg = (await res.json()).error || msg; } catch { /* not JSON */ }
    throw new ApiError(msg, res.status);
  }
  return res;
}
const json = async (p) => (await p).json();

export const api = {
  library: () => json(req('GET', 'api/library')),
  addFolder: (name) => json(req('POST', 'api/folders', { name })),
  renameFolder: (id, name) => json(req('POST', `api/folders/${id}/rename`, { name })),
  deleteFolder: (id) => json(req('POST', `api/folders/${id}/delete`, {})),
  create: (name, folder = '') => json(req('POST', 'api/books', { name, folder })),
  get: (id) => json(req('GET', `api/books/${id}`)),
  update: (id, fields) => json(req('POST', `api/books/${id}/update`, fields)),
  duplicate: (id, name = '') => json(req('POST', `api/books/${id}/duplicate`, { name })),
  trash: (id) => json(req('POST', `api/books/${id}/delete`, {})),
  restore: (id) => json(req('POST', `api/books/${id}/restore`, {})),
  purge: (id) => json(req('POST', `api/books/${id}/purge`, {})),
  versions: (id) => json(req('GET', `api/books/${id}/versions`)),
  addVersion: (id, name, auto = false) => json(req('POST', `api/books/${id}/versions`, { name, auto })),
  restoreVersion: (id, vid) => json(req('POST', `api/books/${id}/versions/${vid}/restore`, {})),
  renameVersion: (id, vid, name) => json(req('POST', `api/books/${id}/versions/${vid}/rename`, { name })),
  deleteVersion: (id, vid) => json(req('POST', `api/books/${id}/versions/${vid}/delete`, {})),
  thumbURL: (id, t) => `api/books/${id}/thumb?t=${encodeURIComponent(t)}`,
};

const PART = 3.5 * 1024 * 1024;

async function gzip(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function randomId() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Loads a workbook: snapshot, then the journal's newer patches.
export async function loadBook(id) {
  const meta = await api.get(id);
  const snap = await req('GET', `api/books/${id}/snapshot`);
  let book;
  if (snap.status === 204) book = null;
  else book = Book.fromJSON(await snap.json());
  const jr = await req('GET', `api/books/${id}/journal`);
  let rev = meta.snapRev;
  if (jr.status !== 204) {
    const text = await jr.text();
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; } // torn last line after a power cut
      if (e.rev <= meta.snapRev) continue;
      if (!book) book = Book.blank();
      book.applyPatch(e.p);
      rev = e.rev;
    }
  }
  return { meta: { ...meta, rev: Math.max(rev, meta.rev) }, book };
}

// Autosave: debounced, one request at a time.
export class Saver {
  constructor(meta, book, { onStatus, thumb } = {}) {
    this.id = meta.id; this.rev = meta.rev; this.gen = meta.gen;
    this.journal = meta.journal || 0;
    this.book = book;
    this.onStatus = onStatus || (() => {});
    this.thumb = thumb;
    this.timer = 0; this.busy = false; this.again = false;
    this.lastThumb = 0; this.versioned = false;
    this.failed = false;
    this.conflict = false;
  }
  schedule(delay = 1200) {
    if (this.conflict) return;
    clearTimeout(this.timer);
    this.onStatus('pending');
    this.timer = setTimeout(() => this.flush(), delay);
  }
  async flush(force = false) {
    clearTimeout(this.timer);
    if (this.conflict) return false;
    if (this.busy) { this.again = true; return this.waitIdle(); }
    if (!this.book.dirty && !force) { this.onStatus('saved'); return true; }
    this.busy = true;
    this.onStatus('saving');
    const book = this.book;
    try {
      if (!this.versioned && this.rev > 0) {
        this.versioned = true;
        api.addVersion(this.id, '', true).catch(() => {});
      }
      let patch = force ? null : book.takePatch();
      let body = patch && JSON.stringify(patch);
      const changes = book.changes;
      book.resetTracking();
      try {
        if (body && body.length < 600000 && this.journal < 4 * 1024 * 1024) {
          const res = await req('POST', `api/books/${this.id}/patch?gen=${this.gen}&rev=${this.rev}`, body);
          const m = await res.json();
          this.rev = m.rev; this.journal = m.journal;
        } else {
          await this.snapshot();
        }
      } catch (e) {
        // Keep what was not saved: the next try sends a full snapshot.
        book.changes = changes;
        book.trackFull();
        if (e.status === 413 && e.message === 'compact') { await this.snapshot(); book.resetTracking(); }
        else throw e;
      }
      this.failed = false;
      this.onStatus(book.dirty ? 'pending' : 'saved');
      if (this.thumb && Date.now() - this.lastThumb > 60000) { this.lastThumb = Date.now(); this.sendThumb(); }
      return true;
    } catch (e) {
      if (e.status === 409) { this.conflict = true; this.onStatus('conflict', e.message); }
      else { this.failed = true; this.onStatus('error', e.message); clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 8000); }
      return false;
    } finally {
      this.busy = false;
      if (this.again) { this.again = false; this.schedule(200); }
    }
  }
  waitIdle() {
    return new Promise((res) => { const t = setInterval(() => { if (!this.busy) { clearInterval(t); res(this.flush()); } }, 100); });
  }
  async snapshot() {
    const text = JSON.stringify(this.book.toJSON());
    const data = await gzip(text);
    if (data.length > 64 * 1024 * 1024) throw new ApiError('This workbook is too large to save (over 64 MB compressed). Delete some data or split it into two workbooks.', 413);
    const parts = Math.max(1, Math.ceil(data.length / PART));
    const upload = randomId();
    for (let i = 0; i < parts; i++) {
      const chunk = data.subarray(i * PART, Math.min(data.length, (i + 1) * PART));
      const res = await req('PUT', `api/books/${this.id}/snapshot?gen=${this.gen}&rev=${this.rev}&part=${i}&parts=${parts}&upload=${upload}`, chunk, 'application/octet-stream');
      if (i === parts - 1) { const m = await res.json(); this.journal = m.book.journal; }
    }
  }
  async sendThumb() {
    try {
      const blob = await this.thumb();
      if (blob && blob.size < 120000) await req('PUT', `api/books/${this.id}/thumb`, blob, 'image/png');
    } catch { /* a missing preview is fine */ }
  }
  // Last chance when the page goes away: small patches only.
  beacon() {
    if (!this.book.dirty || this.conflict) return;
    const p = this.book.takePatch();
    if (!p) return;
    const body = JSON.stringify(p);
    if (body.length > 60000) return;
    try {
      fetch(`api/books/${this.id}/patch?gen=${this.gen}&rev=${this.rev}`, { method: 'POST', body, headers: { 'Content-Type': 'application/json' }, keepalive: true });
      this.book.resetTracking();
      this.rev++;
    } catch { /* nothing more to do */ }
  }
}

// Creates a workbook on the device with initial content.
export async function createBook(name, book, folder = '') {
  const meta = await api.create(name, folder);
  const s = new Saver({ ...meta, rev: 0 }, book);
  await s.snapshot();
  return meta;
}

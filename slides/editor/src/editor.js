// The deck editor: state, undo history, autosave, the toolbar and every
// editing command. The canvas, navigator and inspector call into it.
import { h, icon, ib, menu, popover, closePop, popIsOpen, toast, sheet, confirmSheet, pickFiles, download, safeName, mod, kbd, debounce, isMac, fmtDate } from "./dom.js";
import { api, Media, deckMeta, IMAGE_TYPES, VIDEO_TYPES, ApiError } from "./api.js";
import { Canvas, union } from "./canvas.js";
import { Navigator } from "./navigator.js";
import { Inspector } from "./inspector.js";
import * as M from "./model.js";
import { applyLayout, LAYOUTS, layoutName } from "./themes.js";
import { renderSlide } from "./render.js";
import { slideCanvas, canvasBlob, imageSize } from "./raster.js";
import { selectedParas, exec, setFontSize } from "./textedit.js";
import * as panels from "./panels.js";

const CLIP_TYPE = "web application/x-uc1-slides";
const CLIP_TEXT = "uc1-slides:";

class History {
  constructor(ed) {
    this.ed = ed;
    this.cache = new Map();
    this.undo = [];
    this.redo = [];
    for (const s of ed.deck.slides) this.cache.set(s.id, JSON.stringify(s));
    this.undo.push(this.snap("Open"));
  }
  meta() {
    const { slides, ...rest } = this.ed.deck;
    void slides;
    return JSON.stringify(rest);
  }
  snap(label) {
    const ed = this.ed;
    const order = ed.deck.slides.map((s) => s.id);
    return { label, meta: this.meta(), order, strs: order.map((id) => this.cache.get(id)), cur: ed.slide() && ed.slide().id, sel: [...ed.sel], t: Date.now() };
  }
  // record stores the state after a change. touched slides are serialised
  // again; the others share their previous strings.
  record(label, touched, merge) {
    const changed = [];
    for (const s of this.ed.deck.slides) {
      if (touched === "all" || touched.has(s.id) || !this.cache.has(s.id)) {
        const str = JSON.stringify(s);
        if (this.cache.get(s.id) !== str) changed.push(s.id);
        this.cache.set(s.id, str);
      }
    }
    const ids = new Set(this.ed.deck.slides.map((s) => s.id));
    for (const id of this.cache.keys()) if (!ids.has(id)) this.cache.delete(id);
    const top = this.undo[this.undo.length - 1];
    const snap = this.snap(label);
    const same = top && top.meta === snap.meta && top.order.length === snap.order.length && top.strs.every((s, i) => s === snap.strs[i] && top.order[i] === snap.order[i]);
    if (same) return changed;
    // Typing and fitting fold into the step before them.
    if (top && (merge || (label === "Typing" && top.label === "Typing" && snap.t - top.t < 4000)) && this.undo.length > 1) this.undo[this.undo.length - 1] = snap;
    else this.undo.push(snap);
    if (this.undo.length > 300) this.undo.splice(1, 1);
    this.redo = [];
    return changed;
  }
  restore(snap) {
    const ed = this.ed;
    const meta = JSON.parse(snap.meta);
    const byId = new Map(ed.deck.slides.map((s) => [s.id, s]));
    const changed = [];
    const slides = snap.order.map((id, i) => {
      const str = snap.strs[i];
      if (this.cache.get(id) === str && byId.has(id)) return byId.get(id);
      changed.push(id);
      this.cache.set(id, str);
      return JSON.parse(str);
    });
    for (const k of Object.keys(ed.deck)) if (k !== "slides") delete ed.deck[k];
    Object.assign(ed.deck, meta);
    ed.deck.slides = slides;
    return changed;
  }
  json() {
    const { slides, ...rest } = this.ed.deck;
    void slides;
    const head = JSON.stringify(rest);
    return head.slice(0, -1) + (head.length > 2 ? "," : "") + '"slides":[' + this.ed.deck.slides.map((s) => this.cache.get(s.id)).join(",") + "]}";
  }
}

export class Editor {
  constructor(root, id, deck, rev, entry, onBack) {
    this.root = root;
    this.id = id;
    this.deck = M.normalizeDeck(deck);
    this.rev = rev;
    this.entry = entry || {};
    this.onBack = onBack;
    this.media = new Media(id);
    this.cur = 0;
    this.sel = new Set();
    this.slideSel = new Set([this.deck.slides[0].id]);
    this.view = innerWidth < 800 ? "none" : "navigator";
    this.showNotes = innerWidth >= 800;
    this.hist = new History(this);
    this.saveState = "saved";
    this.saveDeck = debounce(() => this.save(), 1200);
    this.thumbSoon = debounce(() => this.uploadThumb(), 2500);
    this.lastThumb = this.entry.thumb ? this.hist.cache.get(this.deck.slides[0].id) : null;
    this.build();
    this.goto(0);
    this.keys = (e) => this.key(e);
    document.addEventListener("keydown", this.keys);
    this.onCopy = (e) => this.clipCopy(e);
    this.onCut = (e) => { if (this.clipCopy(e)) this.isNav() ? this.deleteSlides() : this.deleteSelection(); };
    this.onPaste = (e) => this.clipPaste(e);
    document.addEventListener("copy", this.onCopy);
    document.addEventListener("cut", this.onCut);
    document.addEventListener("paste", this.onPaste);
    this.beforeUnload = (e) => { if (this.saveState !== "saved") { this.save(); e.preventDefault(); e.returnValue = ""; } };
    addEventListener("beforeunload", this.beforeUnload);
    document.title = this.deck.title + " — Slides";
    if (!this.entry.thumb) this.thumbSoon();
  }

  destroy() {
    document.removeEventListener("keydown", this.keys);
    document.removeEventListener("copy", this.onCopy);
    document.removeEventListener("cut", this.onCut);
    document.removeEventListener("paste", this.onPaste);
    removeEventListener("beforeunload", this.beforeUnload);
    if (this.chan) this.chan.close();
  }

  async close() {
    if (this.canvas.editing) this.canvas.finishEdit();
    this.saveDeck.cancel();
    if (this.saveState !== "saved") await this.save();
    if (this.saveState !== "saved" && !(await confirmSheet("Leave without saving?", "The latest changes could not be saved on this UC-1. If you leave now they are lost.", "Leave", true))) return;
    this.thumbSoon.cancel();
    await this.uploadThumb();
    this.destroy();
    this.media.dispose();
    this.onBack();
  }

  // ---- layout --------------------------------------------------------------------

  build() {
    this.canvas = new Canvas(this);
    this.nav = new Navigator(this);
    this.grid = null;
    this.insp = new Inspector(this);
    this.notes = h("textarea", { class: "notes-in", placeholder: "Speaker notes", "aria-label": "Speaker notes", spellcheck: "true",
      oninput: () => { const s = this.slide(); s.notes = this.notes.value; this.notesCommit(); } });
    this.notesCommit = debounce(() => this.commit("Notes", { noRender: true }), 600);
    this.notesPane = h("div", { class: "notes" }, h("div", { class: "notes-grip", title: "Drag to resize", onpointerdown: (e) => this.resizeNotes(e) }), this.notes);
    this.statusEl = h("span", { class: "status", role: "status", "aria-live": "polite" });
    this.titleEl = h("button", { class: "doc-title", type: "button", title: "Rename deck", onclick: () => this.rename() }, this.deck.title);
    this.center = h("section", { class: "center" }, this.canvas.el, this.notesPane);
    this.main = h("div", { class: "main" }, this.nav.el, this.center, this.insp.el);
    const tbtn = (name, label, onclick, tip, attrs = {}) => h("button", { class: "tbtn", type: "button", title: tip ? kbd(tip) : label, onclick, ...attrs }, icon(name), h("span", {}, label));
    this.undoBtn = ib("undo", kbd("Undo (Mod+Z)"), () => this.undo());
    this.redoBtn = ib("redo", kbd(isMac ? "Redo (Shift+Mod+Z)" : "Redo (Mod+Y)"), () => this.redo());
    this.zoomBtn = h("button", { class: "tbtn zoom", type: "button", title: "Zoom", onclick: (e) => this.zoomMenu(e.currentTarget) }, h("b", { class: "zv" }, "Fit"), h("span", {}, "Zoom"));
    this.fmtBtns = {
      format: tbtn("format", "Format", () => this.insp.toggle("format"), "Format inspector", { "aria-pressed": "false" }),
      animate: tbtn("animate", "Animate", () => this.insp.toggle("animate"), "Animate inspector", { "aria-pressed": "false" }),
      document: tbtn("document", "Document", () => this.insp.toggle("document"), "Document inspector", { "aria-pressed": "false" }),
    };
    const bar = h("header", { class: "toolbar" },
      h("div", { class: "tg left" },
        h("button", { class: "tbtn", type: "button", title: "Back to all decks", onclick: () => this.close() }, icon("decks"), h("span", {}, "Decks")),
        tbtn("sidebar", "View", (e) => this.viewMenu(e.currentTarget), "View options"),
        this.zoomBtn,
        tbtn("plus", "Add slide", (e) => this.addSlideMenu(e.currentTarget), "Add slide (Shift+Mod+N)"),
      ),
      h("div", { class: "tg mid" },
        tbtn("table", "Table", (e) => panels.tablePicker(this, e.currentTarget), "Insert a table"),
        tbtn("chart", "Chart", (e) => panels.chartPicker(this, e.currentTarget), "Insert a chart"),
        tbtn("text", "Text", () => this.insertText(), "Insert a text box"),
        tbtn("shape", "Shape", (e) => panels.shapePicker(this, e.currentTarget), "Insert a shape, line or icon"),
        tbtn("media", "Media", (e) => this.mediaMenu(e.currentTarget), "Insert a picture, video or emoji"),
        h("span", { class: "tsep" }),
        tbtn("play", "Play", (e) => this.playMenu(e.currentTarget), "Play slideshow (Alt+Mod+P)", { class: "tbtn play" }),
      ),
      h("div", { class: "tg right" },
        h("div", { class: "titlebox" }, this.titleEl, this.statusEl),
        this.undoBtn, this.redoBtn,
        this.fmtBtns.format, this.fmtBtns.animate, this.fmtBtns.document,
        tbtn("share", "Export", (e) => this.exportMenu(e.currentTarget), "Export or download"),
      ),
    );
    this.el = h("div", { class: "editor" }, bar, this.main);
    this.root.replaceChildren(this.el);
    this.applyView();
    this.setStatus("saved");
    this.updateUndo();
    this.onZoom = () => { this.zoomBtn.querySelector(".zv").textContent = this.canvas.zoom === "fit" ? "Fit" : Math.round(this.canvas.zoom * 100) + "%"; };
    this.insp.show(innerWidth >= 1000 ? "format" : null);
  }

  applyView() {
    const grid = this.view === "grid";
    this.main.classList.toggle("no-nav", this.view !== "navigator");
    this.main.classList.toggle("grid-view", grid);
    this.notesPane.hidden = !this.showNotes || grid;
    if (grid) {
      if (!this.grid) this.grid = new Navigator(this, true);
      this.center.replaceChildren(this.grid.el);
      this.grid.build();
      this.grid.el.focus();
    } else {
      if (this.center.firstChild !== this.canvas.el) this.center.replaceChildren(this.canvas.el, this.notesPane);
      this.nav.build();
    }
  }

  setView(v) {
    if (this.canvas.editing) this.canvas.finishEdit();
    this.view = v;
    this.applyView();
    if (v !== "grid") { this.canvas.layout(); this.canvas.render(); }
  }

  resizeNotes(e) {
    const start = e.clientY, h0 = this.notesPane.offsetHeight;
    const move = (ev) => { this.notesPane.style.height = Math.max(60, Math.min(innerHeight * 0.6, h0 - (ev.clientY - start))) + "px"; };
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  }

  // ---- state ----------------------------------------------------------------------

  slide() { return this.deck.slides[this.cur]; }
  index() { return this.cur; }
  isNav() { return document.activeElement === this.nav.el || (this.grid && document.activeElement === this.grid.el); }

  selected() {
    const s = this.slide();
    if (!s) return [];
    return s.objects.filter((o) => this.sel.has(o.id));
  }

  goto(i, keepSlideSel = false) {
    if (this.canvas.editing) this.canvas.finishEdit();
    i = Math.max(0, Math.min(this.deck.slides.length - 1, i));
    const changed = i !== this.cur || !this.canvas.root;
    this.cur = i;
    if (!keepSlideSel) this.slideSel = new Set([this.slide().id]);
    if (changed) this.sel = new Set();
    this.notes.value = this.slide().notes || "";
    this.canvas.render();
    this.nav.mark();
    if (this.grid) this.grid.mark();
    this.insp.refresh();
  }

  select(ids, quiet = false) {
    this.sel = new Set(ids);
    this.canvas.drawSelection();
    if (!quiet || this.insp.tab) this.insp.refresh();
  }

  onEditChange(editing) {
    if (editing && this.insp.tab === "format") this.insp.refresh();
  }

  selectAll() {
    this.select(this.slide().objects.filter((o) => !o.locked).map((o) => o.id));
  }

  // commit records a change: undo step, autosave, views. opts: keepEdit
  // (text being typed: leave the canvas alone), slides (ids touched besides
  // the current one), all, nav (rebuild the navigator), merge, noRender.
  commit(label, opts = {}) {
    const touched = opts.all ? "all" : new Set([...(opts.slides || []), ...(this.slide() ? [this.slide().id] : [])]);
    const changed = this.hist.record(label, touched, opts.merge);
    if (!changed.length && !opts.nav && !opts.all && !opts.meta) { this.updateUndo(); return; }
    this.dirty();
    if (opts.nav || opts.all) {
      this.nav.dirty = new Set([...this.nav.dirty, ...changed]);
      if (this.view === "grid") this.grid.build(); else this.nav.build();
    } else {
      this.nav.invalidate(changed);
      if (this.grid && this.view === "grid") this.grid.invalidate(changed);
    }
    if (!opts.keepEdit && !opts.noRender) this.canvas.render();
    else if (opts.keepEdit) this.canvas.drawSelection();
    if (!opts.keepEdit) this.insp.refresh();
    this.updateUndo();
    if (this.chan) this.broadcastDeck();
  }

  updateUndo() {
    this.undoBtn.disabled = this.hist.undo.length <= 1;
    this.redoBtn.disabled = !this.hist.redo.length;
    const u = this.hist.undo[this.hist.undo.length - 1];
    this.undoBtn.title = kbd(`Undo ${u && this.hist.undo.length > 1 ? u.label.toLowerCase() : ""} (Mod+Z)`).replace("  ", " ");
  }

  undo() {
    if (this.canvas.editing) this.canvas.finishEdit();
    if (this.hist.undo.length <= 1) return;
    const top = this.hist.undo.pop();
    this.hist.redo.push(top);
    this.afterRestore(this.hist.restore(this.hist.undo[this.hist.undo.length - 1]), top, "Undid ");
  }

  redo() {
    if (this.canvas.editing) this.canvas.finishEdit();
    const s = this.hist.redo.pop();
    if (!s) return;
    this.hist.undo.push(s);
    this.afterRestore(this.hist.restore(s), s, "Redid ");
  }

  afterRestore(changed, snap, verb) {
    const i = this.deck.slides.findIndex((s) => s.id === snap.cur);
    this.cur = i >= 0 ? i : Math.min(this.cur, this.deck.slides.length - 1);
    this.sel = new Set(snap.sel.filter((id) => M.findObject(this.slide(), id)));
    this.slideSel = new Set([this.slide().id]);
    this.nav.dirty = new Set([...this.nav.dirty, ...changed]);
    this.applyView();
    this.canvas.layout();
    this.canvas.render();
    this.notes.value = this.slide().notes || "";
    this.insp.refresh();
    this.updateUndo();
    this.dirty();
    this.titleEl.textContent = this.deck.title;
    this.status(verb + snap.label.toLowerCase());
  }

  // ---- saving -----------------------------------------------------------------

  dirty() {
    this.setStatus("dirty");
    this.saveDeck();
  }

  setStatus(st, msg) {
    this.saveState = st === "saved" ? "saved" : st;
    const el = this.statusEl;
    el.className = "status " + st;
    el.replaceChildren(
      st === "saved" ? icon("cloudOk") : st === "error" ? icon("warn") : "",
      st === "saved" ? "Saved on this UC-1" : st === "saving" ? "Saving…" : st === "dirty" ? "Edited" : msg || "Not saved",
    );
    if (st === "error") el.append(h("button", { class: "linkbtn", type: "button", onclick: () => this.save() }, "Try again"));
  }

  status(msg) {
    clearTimeout(this._st);
    this.statusEl.dataset.flash = msg;
    this.statusEl.classList.add("flash");
    this._st = setTimeout(() => this.statusEl.classList.remove("flash"), 1400);
  }

  async save(force = false) {
    if (this.saving) { this.saveAgain = true; return; }
    if (this.canvas.editing) this.canvas.commitText(false);
    this.saving = true;
    this.setStatus("saving");
    const json = this.hist.json();
    try {
      const e = await api.save(this.id, json, deckMeta(this.deck), this.rev, force);
      this.rev = e.rev;
      this.entry = e;
      this.retry = 0;
      this.saving = false;
      if (this.saveAgain || this.hist.json() !== json) { this.saveAgain = false; return this.save(); }
      this.setStatus("saved");
      const first = this.hist.cache.get(this.deck.slides[0].id);
      if (first !== this.lastThumb) this.thumbSoon();
    } catch (err) {
      this.saving = false;
      if (err.status === 409) return this.conflict();
      this.setStatus("error", err.status === 413 ? "Too large to save" : "Not saved");
      if (err.status === 413) toast("This deck is too large to save (over 6 MB of text and shapes). Move some slides into another deck.", "bad");
      else if (!this.retry || this.retry < 4) {
        this.retry = (this.retry || 0) + 1;
        clearTimeout(this._retryT);
        this._retryT = setTimeout(() => this.save(), 3000 * this.retry);
        if (this.retry === 1) toast(err.message + " Slides keeps trying.", "bad");
      }
    }
  }

  conflict() {
    this.setStatus("error", "Changed elsewhere");
    sheet("This deck was changed in another window", h("p", { class: "muted" }, "Someone saved this deck from another window or tab since you opened it. Keep this version to overwrite it, or open the other one (your changes here will be lost)."), [
      { label: "Open the other version", action: () => { this.saveState = "saved"; location.reload(); } },
      { label: "Keep this version", cls: "", submit: true, action: () => { this.save(true); } },
    ]);
  }

  async uploadThumb() {
    const first = this.hist.cache.get(this.deck.slides[0].id);
    if (first === this.lastThumb) return;
    try {
      const c = await slideCanvas(this.deck, this.deck.slides[0], this.media, 480);
      const blob = await canvasBlob(c, "image/jpeg", 0.82);
      await api.thumb(this.id, blob);
      this.lastThumb = first;
    } catch { /* thumbnails are a nicety; the library falls back to a live render */ }
  }

  async rename() {
    const { ask } = await import("./dom.js");
    const t = await ask("Rename deck", "Name", this.deck.title, "Rename");
    if (!t) return;
    this.deck.title = t.slice(0, 200);
    this.titleEl.textContent = this.deck.title;
    document.title = this.deck.title + " — Slides";
    this.commit("Rename", { meta: true });
  }

  // ---- keyboard -----------------------------------------------------------------

  key(e) {
    if (document.querySelector(".sheet-back") || document.querySelector(".show")) return;
    const t = e.target;
    const typing = t.closest && (t.closest("input,textarea,select,[contenteditable=true]"));
    const k = e.key.toLowerCase();
    if (mod(e) && k === "s") { e.preventDefault(); this.saveDeck.flush(); return; }
    if (mod(e) && e.altKey && k === "p") { e.preventDefault(); this.play(this.cur); return; }
    if (mod(e) && k === "f") { e.preventDefault(); panels.findReplace(this); return; }
    if (typing) return;
    if (popIsOpen() && e.key !== "Escape") return;
    const sel = this.selected();
    if (mod(e) && k === "z") { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); return; }
    if (mod(e) && k === "y") { e.preventDefault(); this.redo(); return; }
    if (mod(e) && e.shiftKey && k === "n") { e.preventDefault(); this.addSlide(); return; }
    if (mod(e) && k === "d") { e.preventDefault(); this.isNav() ? this.duplicateSlides() : this.duplicateSelection(); return; }
    if (mod(e) && k === "a") { e.preventDefault(); if (this.isNav()) return; this.selectAll(); return; }
    if (mod(e) && k === "g") { e.preventDefault(); e.shiftKey ? this.ungroup() : this.group(); return; }
    if (mod(e) && k === "l") { e.preventDefault(); this.toggleLock(); return; }
    if (mod(e) && e.altKey && e.shiftKey && k === "f") { e.preventDefault(); this.zorder("front"); return; }
    if (mod(e) && e.altKey && e.shiftKey && k === "b") { e.preventDefault(); this.zorder("back"); return; }
    if (mod(e) && (e.key === "=" || e.key === "+")) { e.preventDefault(); this.zoomStep(1); return; }
    if (mod(e) && e.key === "-") { e.preventDefault(); this.zoomStep(-1); return; }
    if (mod(e) && e.key === "0") { e.preventDefault(); this.canvas.setZoom("fit"); return; }
    if (mod(e) && ["b", "i", "u"].includes(k) && sel.length) { e.preventDefault(); this.runToggle(k); return; }
    if (this.isNav()) return;
    if (e.key === "Escape") { if (sel.length) this.select([]); return; }
    if ((e.key === "Delete" || e.key === "Backspace") && sel.length) { e.preventDefault(); this.deleteSelection(); return; }
    if (e.key === "Enter" && sel.length === 1 && (sel[0].type === "text" || sel[0].type === "shape") && !sel[0].locked) { e.preventDefault(); this.canvas.startEdit(sel[0], null, null, true); return; }
    if (e.key === "Tab" && this.slide().objects.length) {
      e.preventDefault();
      const objs = this.slide().objects;
      const i = sel.length ? objs.indexOf(sel[sel.length - 1]) : -1;
      const n = (i + (e.shiftKey ? -1 : 1) + objs.length) % objs.length;
      this.select([objs[n].id]);
      return;
    }
    if (e.key.startsWith("Arrow") && sel.length) {
      e.preventDefault();
      const step = e.shiftKey ? 20 : 2;
      const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
      const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
      for (const o of sel) if (!o.locked) M.moveObject(o, dx, dy);
      this.commit("Nudge", { merge: this.hist.undo[this.hist.undo.length - 1].label === "Nudge" });
      return;
    }
    if (!sel.length && (e.key === "PageDown" || e.key === "ArrowDown" || e.key === "ArrowRight")) { e.preventDefault(); this.goto(this.cur + 1); return; }
    if (!sel.length && (e.key === "PageUp" || e.key === "ArrowUp" || e.key === "ArrowLeft")) { e.preventDefault(); this.goto(this.cur - 1); return; }
  }

  zoomStep(d) {
    const steps = [0.1, 0.15, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3];
    const cur = this.canvas.scale;
    const n = d > 0 ? steps.find((s) => s > cur + 0.01) || 3 : [...steps].reverse().find((s) => s < cur - 0.01) || 0.1;
    this.canvas.setZoom(n);
  }

  // ---- menus --------------------------------------------------------------------

  viewMenu(anchor) {
    menu([
      { label: "Navigator", checked: this.view === "navigator", action: () => this.setView("navigator") },
      { label: "Light table", checked: this.view === "grid", action: () => this.setView("grid") },
      { label: "Slide only", checked: this.view === "none", action: () => this.setView("none") },
      "-",
      { label: "Speaker notes", checked: this.showNotes, action: () => { this.showNotes = !this.showNotes; this.applyView(); this.canvas.layout(); } },
      { label: "Inspector", checked: !!this.insp.tab, action: () => this.insp.toggle(this.insp.tab || "format") },
      "-",
      { label: "Find and replace…", kbd: "Mod+F", action: () => panels.findReplace(this) },
      { label: "Keyboard shortcuts…", action: () => panels.shortcuts() },
    ], 0, 0, anchor);
  }

  zoomMenu(anchor) {
    const z = (v) => () => this.canvas.setZoom(v);
    menu([
      { label: "Fit slide", kbd: "Mod+0", checked: this.canvas.zoom === "fit", action: z("fit") },
      "-",
      ...[0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => ({ label: Math.round(v * 100) + "%", checked: this.canvas.zoom === v, action: z(v) })),
      "-",
      { label: "Zoom in", kbd: "Mod+=", action: () => this.zoomStep(1) },
      { label: "Zoom out", kbd: "Mod+-", action: () => this.zoomStep(-1) },
    ], 0, 0, anchor);
  }

  addSlideMenu(anchor) {
    const grid = h("div", { class: "layouts" });
    for (const [id, name] of LAYOUTS) {
      const s = M.newSlideShell(id);
      applyLayout(s, this.deck.theme, id, this.deck.size);
      const el = renderSlide(this.deck, s, { mode: "edit", media: () => "" });
      el.style.transform = `scale(${150 / this.deck.size.w})`;
      el.style.transformOrigin = "0 0";
      grid.append(h("button", { type: "button", class: "layout", onclick: () => { closePop(); this.addSlide(id); } },
        h("div", { class: "lt", style: { width: "150px", height: (150 * this.deck.size.h) / this.deck.size.w + "px" } }, el), h("span", {}, name)));
    }
    popover(anchor, h("div", {}, h("div", { class: "pop-h" }, "Add slide"), grid), { cls: "wide" });
  }

  mediaMenu(anchor) {
    menu([
      { label: "Picture…", action: () => this.insertMedia(IMAGE_TYPES) },
      { label: "Video…", action: () => this.insertMedia(VIDEO_TYPES) },
      { label: "Pictures as new slides…", action: () => this.picturesAsSlides() },
      "-",
      { label: "Emoji…", action: () => panels.emojiPicker(this, anchor) },
      { label: "Icon…", action: () => panels.iconPicker(this, anchor) },
    ], 0, 0, anchor);
  }

  playMenu(anchor) {
    menu([
      { label: "Play from this slide", kbd: "Alt+Mod+P", action: () => this.play(this.cur) },
      { label: "Play from the start", action: () => this.play(0) },
      { label: "Play with presenter view", action: () => this.play(this.cur, { presenter: true }) },
      { label: "Open presenter view only", action: () => this.openPresenter() },
      "-",
      { label: "Rehearse slideshow", action: () => this.play(0, { presenter: true, rehearse: true }) },
    ], 0, 0, anchor);
  }

  exportMenu(anchor) {
    menu([
      { label: "PowerPoint (.pptx)…", action: () => this.exportPptx() },
      { label: "PDF…", action: () => panels.printSheet(this) },
      { label: "PNG of this slide", action: () => this.exportPng() },
      { label: "UC-1 Slides file (.uc1slides)", action: () => this.exportNative() },
      "-",
      { label: "Versions…", action: () => panels.versions(this) },
    ], 0, 0, anchor);
  }

  // ---- slides -------------------------------------------------------------------

  addSlide(layout) {
    const cur = this.slide();
    if (!layout) {
      // Keynote picks a sensible next layout.
      layout = cur ? (cur.layout === "title" || cur.layout === "section" ? "titleContent" : cur.layout) : "titleContent";
      if (!LAYOUTS.some((l) => l[0] === layout)) layout = "titleContent";
    }
    const s = M.newSlideShell(layout);
    applyLayout(s, this.deck.theme, layout, this.deck.size);
    if (cur && cur.transition && cur.transition.type !== "none") s.transition = { ...cur.transition };
    this.deck.slides.splice(this.cur + 1, 0, s);
    this.cur++;
    this.sel = new Set();
    this.slideSel = new Set([s.id]);
    this.commit("Add slide", { nav: true });
    this.goto(this.cur);
    this.status(`Added a ${layoutName(layout).toLowerCase()} slide`);
  }

  selectedSlides() {
    const list = this.deck.slides.filter((s) => this.slideSel.has(s.id));
    return list.length ? list : [this.slide()];
  }

  duplicateSlides() {
    const sel = this.selectedSlides();
    const last = this.deck.slides.indexOf(sel[sel.length - 1]);
    const copies = sel.map(M.duplicateSlide);
    this.deck.slides.splice(last + 1, 0, ...copies);
    this.slideSel = new Set(copies.map((s) => s.id));
    this.cur = last + copies.length;
    this.commit("Duplicate slide", { nav: true });
    this.goto(this.cur, true);
  }

  async deleteSlides() {
    const sel = this.selectedSlides();
    if (sel.length >= this.deck.slides.length) {
      if (!(await confirmSheet("Delete every slide?", "The deck keeps one blank slide. You can undo this.", "Delete", true))) return;
    }
    const first = this.deck.slides.indexOf(sel[0]);
    const ids = new Set(sel.map((s) => s.id));
    // A section that starts on a deleted slide moves to the next one.
    for (let i = 0; i < this.deck.slides.length; i++) {
      const s = this.deck.slides[i];
      if (ids.has(s.id) && s.section) {
        const next = this.deck.slides.slice(i + 1).find((x) => !ids.has(x.id));
        if (next && !next.section) next.section = s.section;
      }
    }
    this.deck.slides = this.deck.slides.filter((s) => !ids.has(s.id));
    if (!this.deck.slides.length) this.deck.slides.push(M.newSlideShell("blank"));
    this.cur = Math.min(first, this.deck.slides.length - 1);
    this.slideSel = new Set([this.slide().id]);
    this.sel = new Set();
    this.commit(sel.length > 1 ? `Delete ${sel.length} slides` : "Delete slide", { nav: true, all: false });
    this.goto(this.cur);
  }

  skipSlides(on) {
    const sel = this.selectedSlides();
    for (const s of sel) { if (on) s.hidden = true; else delete s.hidden; }
    this.commit(on ? "Skip slide" : "Don't skip slide", { slides: sel.map((s) => s.id), nav: true });
  }

  moveSlides(ids, to) {
    const set = new Set(ids);
    const moving = this.deck.slides.filter((s) => set.has(s.id));
    let idx = to;
    for (let i = 0; i < to; i++) if (set.has(this.deck.slides[i].id)) idx--;
    const rest = this.deck.slides.filter((s) => !set.has(s.id));
    rest.splice(idx, 0, ...moving);
    if (rest.every((s, i) => s === this.deck.slides[i])) return;
    const cur = this.slide();
    this.deck.slides = rest;
    this.cur = rest.indexOf(cur);
    this.commit(moving.length > 1 ? "Move slides" : "Move slide", { nav: true });
    this.nav.mark();
  }

  // ---- objects ------------------------------------------------------------------

  addObjects(objs, label = "Insert", select = true) {
    const s = this.slide();
    s.objects.push(...objs);
    if (select) this.sel = new Set(objs.map((o) => o.id));
    this.commit(label);
    this.canvas.drawSelection();
  }

  centered(w, hh) {
    const c = this.canvas.visibleCenter();
    return { x: Math.round(c.x - w / 2), y: Math.round(c.y - hh / 2) };
  }

  insertText() {
    const w = Math.round(this.deck.size.w * 0.3);
    const p = this.centered(w, 70);
    const o = M.makeText(p.x, p.y, w, 70, [""], { size: 28 });
    this.addObjects([o], "Add text");
    this.canvas.startEdit(o, null, null, true);
  }

  insertShape(kind) {
    const s = Math.round(this.deck.size.h * 0.28);
    const w = kind === "rightArrow" || kind === "leftArrow" || kind === "leftRightArrow" || kind === "chevron" || kind === "homePlate" || kind === "flowChartTerminator" || kind.includes("Callout") ? s * 1.6 : s;
    const p = this.centered(w, s);
    const o = M.makeShape(kind, p.x, p.y, w, s);
    if (kind === "roundRect") o.radius = Math.round(s * 0.16);
    this.addObjects([o], "Add shape");
  }

  insertLine(kind) {
    const c = this.canvas.visibleCenter();
    const L = this.deck.size.w * 0.15;
    const o = M.makeLine(c.x - L, c.y, c.x + L, c.y);
    if (kind === "arrow") o.line.tail = "triangle";
    if (kind === "double") { o.line.head = "triangle"; o.line.tail = "triangle"; }
    if (kind === "elbow") { o.curve = "elbow"; o.line.tail = "triangle"; o.b.y += L * 0.6; M.syncLine(o); }
    if (kind === "curved") { o.curve = "curved"; o.line.tail = "triangle"; o.b.y += L * 0.6; M.syncLine(o); }
    this.addObjects([o], "Add line");
  }

  insertIcon(name) {
    const s = Math.round(this.deck.size.h * 0.16);
    const p = this.centered(s, s);
    this.addObjects([{ id: M.newId(), type: "icon", icon: name, color: "a1", x: p.x, y: p.y, w: s, h: s, rot: 0 }], "Add icon");
  }

  insertEmoji(ch) {
    const s = Math.round(this.deck.size.h * 0.2);
    const p = this.centered(s, s);
    const o = M.makeText(p.x, p.y, s, s, [ch], { size: 88, align: "c" });
    o.text.fit = "none";
    o.text.valign = "m";
    o.text.inset = [0, 0, 0, 0];
    this.addObjects([o], "Add emoji");
  }

  insertTable(rows, cols) {
    const W = this.deck.size.w * 0.7, H = Math.min(this.deck.size.h * 0.6, rows * 80);
    const p = this.centered(W, H);
    const o = M.makeTable(p.x, p.y, W, H, rows, cols);
    this.addObjects([o], "Add table");
  }

  insertChart(kind) {
    const W = this.deck.size.w * 0.55, H = this.deck.size.h * 0.55;
    const p = this.centered(W, H);
    const o = M.makeChart(kind, p.x, p.y, W, H);
    if (kind === "pie" || kind === "donut") { o.data.series = [o.data.series[0]]; o.legend = "r"; o.labels = true; }
    this.addObjects([o], "Add chart");
  }

  async insertMedia(accept) {
    const files = await pickFiles(accept, true);
    if (files.length) this.dropFiles(files);
  }

  async uploadFile(file) {
    const prog = (f) => this.setStatus("saving", `Uploading ${Math.round(f * 100)}%`);
    const name = await this.media.add(file, file.size > 1 << 20 ? prog : null);
    return name;
  }

  async dropFiles(files, at) {
    let x = 0;
    const objs = [];
    for (const f of files) {
      if (/\.pptx$/i.test(f.name)) { toast("To open a PowerPoint file, use Import in the deck library."); continue; }
      if (!f.type.startsWith("image/") && !f.type.startsWith("video/")) { toast(`${f.name} cannot be placed on a slide.`, "bad"); continue; }
      try {
        const name = await this.uploadFile(f);
        let w, hh;
        if (f.type.startsWith("image/")) {
          const sz = await imageSize(f);
          const k = Math.min(1, (this.deck.size.w * 0.6) / sz.w, (this.deck.size.h * 0.7) / sz.h);
          w = sz.w * k; hh = sz.h * k;
          // Fill an empty picture placeholder if there is one.
          const ph = !at && this.slide().objects.find((o) => o.type === "image" && !o.media);
          if (ph && !objs.length) { ph.media = name; ph.natural = sz; ph.fit = "cover"; this.commit("Add picture"); this.select([ph.id]); continue; }
          const p = at ? { x: at.x - w / 2 + x, y: at.y - hh / 2 + x } : this.centered(w, hh);
          objs.push({ id: M.newId(), type: "image", media: name, x: p.x + x, y: p.y + x, w, h: hh, rot: 0, natural: sz });
        } else {
          w = this.deck.size.w * 0.5; hh = (w * 9) / 16;
          const p = at ? { x: at.x - w / 2, y: at.y - hh / 2 } : this.centered(w, hh);
          objs.push({ id: M.newId(), type: "video", media: name, x: p.x + x, y: p.y + x, w, h: hh, rot: 0, autoplay: false });
        }
        x += 30;
      } catch (e) {
        toast(e.message, "bad");
      }
    }
    this.setStatus(this.saveState === "saving" ? "dirty" : this.saveState);
    if (objs.length) this.addObjects(objs, objs.length > 1 ? "Add pictures" : "Add media");
  }

  async picturesAsSlides() {
    const files = await pickFiles(IMAGE_TYPES, true);
    if (!files.length) return;
    const { imageSlide } = await import("./templates.js");
    const add = [];
    for (const f of files) {
      try {
        const name = await this.uploadFile(f);
        const sz = await imageSize(f);
        add.push(imageSlide(this.deck, name, sz.w, sz.h));
      } catch (e) { toast(e.message, "bad"); }
    }
    this.deck.slides.splice(this.cur + 1, 0, ...add);
    this.commit("Add picture slides", { nav: true });
    this.goto(this.cur + add.length);
  }

  async pickImage(o) {
    const [f] = await pickFiles(IMAGE_TYPES);
    if (!f) return;
    try {
      const name = await this.uploadFile(f);
      const sz = await imageSize(f);
      o.media = name;
      o.natural = sz;
      if (o.ph) o.fit = "cover";
      else {
        // Keep the box, fit the new picture's shape inside it.
        const k = Math.min(o.w / sz.w, o.h / sz.h);
        const nw = sz.w * k, nh = sz.h * k;
        o.x += (o.w - nw) / 2; o.y += (o.h - nh) / 2; o.w = nw; o.h = nh;
      }
      delete o.crop;
      this.commit(o.media ? "Replace picture" : "Add picture");
      this.setStatus("dirty");
      this.saveDeck();
    } catch (e) { toast(e.message, "bad"); }
  }

  editChartData(o) { panels.chartData(this, o); }

  deleteSelection() {
    const s = this.slide();
    const ids = new Set(this.selected().filter((o) => !o.locked).map((o) => o.id));
    if (!ids.size) return;
    s.objects = s.objects.filter((o) => !ids.has(o.id));
    s.builds = (s.builds || []).filter((b) => !ids.has(b.obj));
    this.sel = new Set();
    this.commit("Delete");
  }

  duplicateSelection({ dx = 30, dy = 30 } = {}) {
    const objs = this.selected();
    if (!objs.length) return;
    const copies = M.withNewIds(objs);
    for (const o of copies) { M.moveObject(o, dx, dy); delete o.locked; }
    this.addObjects(copies, "Duplicate");
  }

  zorder(how) {
    const s = this.slide();
    const sel = this.selected();
    if (!sel.length) return;
    const set = new Set(sel.map((o) => o.id));
    let list = s.objects.slice();
    if (how === "front") list = [...list.filter((o) => !set.has(o.id)), ...sel];
    else if (how === "back") list = [...sel, ...list.filter((o) => !set.has(o.id))];
    else if (how === "forward") {
      for (let i = list.length - 2; i >= 0; i--) if (set.has(list[i].id) && !set.has(list[i + 1].id)) [list[i], list[i + 1]] = [list[i + 1], list[i]];
    } else {
      for (let i = 1; i < list.length; i++) if (set.has(list[i].id) && !set.has(list[i - 1].id)) [list[i], list[i - 1]] = [list[i - 1], list[i]];
    }
    s.objects = list;
    this.commit({ front: "Bring to front", back: "Send to back", forward: "Bring forward", backward: "Send backward" }[how]);
  }

  group() {
    const sel = this.selected();
    if (sel.length < 2) return;
    const s = this.slide();
    const idx = Math.max(...sel.map((o) => s.objects.indexOf(o)));
    const set = new Set(sel.map((o) => o.id));
    const g = M.groupBox({ id: M.newId(), type: "group", children: s.objects.filter((o) => set.has(o.id)) });
    for (const c of g.children) delete c.ph;
    const rest = s.objects.filter((o) => !set.has(o.id));
    rest.splice(idx - sel.length + 1, 0, g);
    s.objects = rest;
    s.builds = (s.builds || []).filter((b) => !set.has(b.obj));
    this.sel = new Set([g.id]);
    this.commit("Group");
  }

  ungroup() {
    const s = this.slide();
    const gs = this.selected().filter((o) => o.type === "group");
    if (!gs.length) return;
    const ids = [];
    for (const g of gs) {
      const i = s.objects.indexOf(g);
      s.objects.splice(i, 1, ...g.children);
      ids.push(...g.children.map((c) => c.id));
    }
    this.sel = new Set(ids);
    this.commit("Ungroup");
  }

  toggleLock() {
    const sel = this.selected();
    if (!sel.length) return;
    const lock = !sel.every((o) => o.locked);
    for (const o of sel) { if (lock) o.locked = true; else delete o.locked; }
    this.commit(lock ? "Lock" : "Unlock");
  }

  align(how) {
    const sel = this.selected().filter((o) => !o.locked);
    if (!sel.length) return;
    const ref = sel.length === 1 ? { x: 0, y: 0, w: this.deck.size.w, h: this.deck.size.h } : union(sel);
    for (const o of sel) {
      const b = M.rotatedBox(o);
      let dx = 0, dy = 0;
      if (how === "l") dx = ref.x - b.x;
      if (how === "c") dx = ref.x + ref.w / 2 - (b.x + b.w / 2);
      if (how === "r") dx = ref.x + ref.w - (b.x + b.w);
      if (how === "t") dy = ref.y - b.y;
      if (how === "m") dy = ref.y + ref.h / 2 - (b.y + b.h / 2);
      if (how === "b") dy = ref.y + ref.h - (b.y + b.h);
      M.moveObject(o, dx, dy);
    }
    this.commit("Align");
  }

  distribute(axis) {
    const sel = this.selected().filter((o) => !o.locked);
    if (sel.length < 3) return;
    const k = axis === "h" ? "x" : "y", d = axis === "h" ? "w" : "h";
    const boxes = sel.map((o) => ({ o, b: M.rotatedBox(o) })).sort((a, b) => a.b[k] - b.b[k]);
    const first = boxes[0].b, last = boxes[boxes.length - 1].b;
    const total = boxes.reduce((a, x) => a + x.b[d], 0);
    const gap = (last[k] + last[d] - first[k] - total) / (boxes.length - 1);
    let pos = first[k];
    for (const { o, b } of boxes) {
      M.moveObject(o, k === "x" ? pos - b.x : 0, k === "y" ? pos - b.y : 0);
      pos += b[d] + gap;
    }
    this.commit("Distribute");
  }

  // ---- text formatting ------------------------------------------------------------

  textTargets() {
    return this.selected().filter((o) => (o.text && (o.type === "text" || o.type === "shape")) || o.type === "table");
  }

  eachRun(fn) {
    for (const o of this.textTargets()) {
      if (o.type === "table") for (const row of o.cells) for (const c of row) for (const p of c.paras || []) for (const r of p.runs) fn(r, null, o);
      else for (const p of o.text.paras) for (const r of p.runs) fn(r, p, o);
    }
  }

  // runSet applies run formatting: to the selection while editing text,
  // otherwise to whole text boxes (their defaults).
  runSet(props) {
    const E = this.canvas.editing;
    if (E) {
      this.canvas.restoreRange();
      const [k, v] = Object.entries(props)[0];
      const theme = this.deck.theme;
      const { resolveColor, fontCss } = this._themes;
      if (k === "size") setFontSize(E.tb, v, E.cell ? 1 : (E.obj.text.scale || 1));
      else if (k === "color") exec("foreColor", resolveColor(theme, v));
      else if (k === "hl") exec("hiliteColor", v ? resolveColor(theme, v) : "transparent");
      else if (k === "font") exec("fontName", fontCss(this._themes.resolveFont(theme, v)));
      this.canvas.commitText(false);
      return;
    }
    const targets = this.textTargets();
    if (!targets.length) return;
    for (const o of targets) {
      if (o.type === "table") {
        if (props.size) o.style.size = props.size;
        for (const row of o.cells) for (const c of row) for (const p of c.paras || []) for (const r of p.runs) { for (const k of Object.keys(props)) if (k !== "size") r[k] = props[k]; if (props.size) delete r.size; }
        continue;
      }
      Object.assign(o.text.defaults, props);
      for (const p of o.text.paras) for (const r of p.runs) for (const k of Object.keys(props)) delete r[k];
      if (props.size) delete o.text.scale;
    }
    this.commit("Format text");
    for (const o of targets) this.canvas.afterTextChange(o);
  }

  runToggle(k) {
    const E = this.canvas.editing;
    if (E) {
      this.canvas.restoreRange();
      exec({ b: "bold", i: "italic", u: "underline", s: "strikeThrough" }[k]);
      this.canvas.commitText(false);
      this.insp.refreshText();
      return;
    }
    const targets = this.textTargets();
    if (!targets.length) return;
    let all = true;
    this.eachRun((r, p, o) => { const d = o.type === "table" ? 0 : o.text.defaults[k]; if (!(r[k] !== undefined ? r[k] : d)) all = false; });
    if (targets.some((o) => o.type !== "table" && !o.text.paras.some((p) => p.runs.length) && !o.text.defaults[k])) all = false;
    const v = all ? 0 : 1;
    for (const o of targets) {
      if (o.type === "table") { for (const row of o.cells) for (const c of row) for (const p of c.paras || []) for (const r of p.runs) r[k] = v; continue; }
      o.text.defaults[k] = v;
      for (const p of o.text.paras) for (const r of p.runs) delete r[k];
    }
    this.commit("Format text");
  }

  paraSet(props) {
    const E = this.canvas.editing;
    const map = { l: "left", c: "center", r: "right", j: "justify" };
    if (E && !E.cell) {
      this.canvas.restoreRange();
      for (const p of selectedParas(E.tb)) {
        if (props.align) { p.style.textAlign = map[props.align]; p.dataset.al = "1"; }
        if (props.list !== undefined) { if (props.list && props.list !== "none") p.dataset.list = props.list; else delete p.dataset.list; this.indentStyle(p); }
        if (props.lh) p.style.lineHeight = String(1.2 * props.lh);
        if (props.sb !== undefined) p.style.marginTop = props.sb * M.PT * (E.obj.text.scale || 1) + "px";
      }
      this.canvas.commitText(false);
      this.insp.refreshText();
      return;
    }
    const targets = this.textTargets();
    for (const o of targets) {
      const lists = o.type === "table" ? (E && E.cell ? [o.cells[E.cell[0]][E.cell[1]]] : o.cells.flat()) : [o.text];
      for (const t of lists) {
        if (props.align && t !== o.text) { t.align = props.align; for (const p of t.paras || []) delete p.align; continue; }
        if (props.align && t === o.text) { o.text.defaults.align = props.align; for (const p of t.paras) delete p.align; continue; }
        for (const p of t.paras || []) Object.assign(p, props);
      }
    }
    if (E) { this.canvas.finishEdit(); }
    this.commit("Format paragraph");
    for (const o of targets) this.canvas.afterTextChange(o);
  }

  indentStyle(p) {
    const lvl = +p.dataset.lvl || 0;
    const list = p.dataset.list;
    const ind = (list ? 1.15 : 0) + lvl * 1.2 + (list === "number" ? 0.45 : 0);
    p.style.paddingLeft = ind ? ind + "em" : "";
  }

  paraOp(op) {
    const E = this.canvas.editing;
    const d = op === "indent" ? 1 : -1;
    if (E && !E.cell) {
      this.canvas.restoreRange();
      for (const p of selectedParas(E.tb)) {
        p.dataset.lvl = String(Math.max(0, Math.min(4, (+p.dataset.lvl || 0) + d)));
        this.indentStyle(p);
      }
      this.canvas.commitText(false);
      return;
    }
    for (const o of this.textTargets()) if (o.text) for (const p of o.text.paras) { p.lvl = Math.max(0, Math.min(4, (p.lvl || 0) + d)); if (!p.lvl) delete p.lvl; }
    this.commit(op === "indent" ? "Indent" : "Outdent");
  }

  // objSet changes properties of the selected objects.
  objSet(label, fn) {
    const sel = this.selected();
    if (!sel.length) return;
    for (const o of sel) fn(o);
    this.commit(label, { merge: label === this._lastObjLabel && Date.now() - this._lastObjT < 800 });
    this._lastObjLabel = label;
    this._lastObjT = Date.now();
  }

  slideSet(label, fn, all = false) {
    const list = all ? this.deck.slides : this.selectedSlides();
    for (const s of list) fn(s);
    this.commit(label, { slides: list.map((s) => s.id), nav: all });
  }

  tableOp(o, op, cell) {
    const [r, c] = cell || [0, 0];
    const empty = () => ({ paras: [M.para("")] });
    const rh = o.rows[r] || 80, cw = o.cols[c] || 200;
    switch (op) {
      case "rowAbove": o.rows.splice(r, 0, rh); o.cells.splice(r, 0, o.cols.map(empty)); break;
      case "rowBelow": o.rows.splice(r + 1, 0, rh); o.cells.splice(r + 1, 0, o.cols.map(empty)); break;
      case "colLeft": o.cols.splice(c, 0, cw); for (const row of o.cells) row.splice(c, 0, empty()); break;
      case "colRight": o.cols.splice(c + 1, 0, cw); for (const row of o.cells) row.splice(c + 1, 0, empty()); break;
      case "delRow": if (o.rows.length > 1) { o.rows.splice(r, 1); o.cells.splice(r, 1); } break;
      case "delCol": if (o.cols.length > 1) { o.cols.splice(c, 1); for (const row of o.cells) row.splice(c, 1); } break;
    }
    // Spans that now cover missing cells are cleared.
    for (const row of o.cells) for (const x of row) { delete x.span; delete x.merged; }
    M.tableTotals(o);
    this.commit("Edit table");
  }

  // ---- clipboard ----------------------------------------------------------------

  clipCopy(e) {
    const t = e.target;
    if (t.closest && t.closest("input,textarea,[contenteditable=true]")) return false;
    if (this.view === "grid" || this.isNav()) {
      const slides = this.selectedSlides();
      e.clipboardData.setData("text/plain", CLIP_TEXT + JSON.stringify({ deck: this.id, slides }));
      e.preventDefault();
      this.status(slides.length > 1 ? `Copied ${slides.length} slides` : "Copied slide");
      return true;
    }
    const objs = this.selected();
    if (!objs.length) return false;
    const payload = JSON.stringify({ deck: this.id, objects: objs, builds: (this.slide().builds || []).filter((b) => this.sel.has(b.obj)) });
    e.clipboardData.setData("text/plain", CLIP_TEXT + payload);
    try { e.clipboardData.setData(CLIP_TYPE, payload); } catch { /* not supported */ }
    e.preventDefault();
    this.status("Copied");
    return true;
  }

  copySlides() {
    this._copyNav = true;
    document.execCommand("copy");
  }

  cut() { document.execCommand("cut") || this.status("Use " + kbd("Mod+X") + " to cut"); }
  copy() { document.execCommand("copy") || this.status("Use " + kbd("Mod+C") + " to copy"); }

  async pasteFromMenu() {
    try {
      const t = await navigator.clipboard.readText();
      if (t) return this.pasteText(t);
    } catch { /* permission */ }
    toast("Use " + kbd("Mod+V") + " to paste.");
  }

  async clipPaste(e) {
    const t = e.target;
    if (t.closest && t.closest("input,textarea")) return;
    if (this.canvas.editing) {
      const files = [...e.clipboardData.files];
      if (files.length) { e.preventDefault(); this.canvas.finishEdit(); this.dropFiles(files); }
      return;
    }
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
    if (files.length) { e.preventDefault(); return this.dropFiles(files); }
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    this.pasteText(text);
  }

  async pasteText(text) {
    if (text.startsWith(CLIP_TEXT)) {
      let data;
      try { data = JSON.parse(text.slice(CLIP_TEXT.length)); } catch { return; }
      await this.copyMediaFrom(data);
      if (data.slides) {
        const copies = data.slides.map((s) => M.duplicateSlide(M.normalizeDeck({ format: 1, theme: this.deck.theme, slides: [s] }).slides[0]));
        this.deck.slides.splice(this.cur + 1, 0, ...copies);
        this.cur += copies.length;
        this.slideSel = new Set(copies.map((s) => s.id));
        this.commit("Paste slides", { nav: true });
        this.goto(this.cur, true);
        return;
      }
      const map = {};
      const objs = M.withNewIds(data.objects || [], map);
      if (data.deck === this.id && objs.every((o) => M.findObject(this.slide(), Object.keys(map).find((k) => map[k] === o.id)))) for (const o of objs) M.moveObject(o, 30, 30);
      for (const o of objs) delete o.locked;
      const builds = (data.builds || []).filter((b) => map[b.obj]).map((b) => ({ ...b, id: M.newId(), obj: map[b.obj] }));
      this.slide().builds = [...(this.slide().builds || []), ...builds];
      this.addObjects(objs, "Paste");
      return;
    }
    // Plain text: a new text box.
    const w = Math.round(this.deck.size.w * 0.5);
    const p = this.centered(w, 80);
    const o = M.makeText(p.x, p.y, w, 80, text.slice(0, 20000).split(/\r?\n/), { size: 24 });
    this.addObjects([o], "Paste");
    this.canvas.afterTextChange(o);
  }

  // Pictures copied from another deck are copied into this one.
  async copyMediaFrom(data) {
    if (!data.deck || data.deck === this.id) return;
    const names = new Set();
    const visit = (list) => M.walk(list, (o) => { if (o.media) names.add(o.media); });
    if (data.objects) visit(data.objects);
    for (const s of data.slides || []) { visit(s.objects); if (s.bg && s.bg.media) names.add(s.bg.media); }
    for (const n of names) {
      try {
        const src = new Media(data.deck);
        const blob = await src.blob(n);
        const type = blob.type || "image/png";
        const f = new File([blob], n, { type });
        const nn = await this.media.add(f);
        const swap = (o) => { if (o.media === n) o.media = nn; };
        if (data.objects) M.walk(data.objects, swap);
        for (const s of data.slides || []) { M.walk(s.objects, swap); if (s.bg && s.bg.media === n) s.bg.media = nn; }
        src.dispose();
      } catch { /* the picture stays empty */ }
    }
  }

  // ---- export -------------------------------------------------------------------

  async exportPptx() {
    const t = toast("Making the PowerPoint file…");
    void t;
    try {
      const { exportPptx } = await import("./pptx-export.js");
      const { svgToPng } = await import("./raster.js");
      const bytes = await exportPptx(this.deck, {
        getMedia: async (name) => {
          const blob = await this.media.blob(name);
          return { bytes: new Uint8Array(await blob.arrayBuffer()), type: blob.type || "image/png" };
        },
        rasterize: svgToPng,
        rasterizeImage: async (name, w, hh) => {
          const txt = await (await this.media.blob(name)).text();
          return svgToPng(txt, w, hh);
        },
      });
      download(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" }), safeName(this.deck.title) + ".pptx");
    } catch (e) {
      console.error(e);
      toast("The PowerPoint file could not be made: " + e.message, "bad");
    }
  }

  async exportPng() {
    try {
      const c = await slideCanvas(this.deck, this.slide(), this.media, this.deck.size.w);
      download(await canvasBlob(c, "image/png"), `${safeName(this.deck.title)} - slide ${this.cur + 1}.png`);
    } catch (e) {
      toast("This browser could not draw the slide as a picture. Try Chrome, Edge or Firefox.", "bad");
      void e;
    }
  }

  async exportNative() {
    this.saveDeck.flush();
    const a = h("a", { href: api.exportURL(this.id), download: safeName(this.deck.title) + ".uc1slides" });
    document.body.append(a);
    a.click();
    a.remove();
  }

  // ---- presenting ---------------------------------------------------------------

  broadcastDeck() {
    clearTimeout(this._bt);
    this._bt = setTimeout(() => this.chan && this.chan.postMessage({ type: "deck", json: this.hist.json() }), 400);
  }

  async play(from, opts = {}) {
    if (this.canvas.editing) this.canvas.finishEdit();
    this.saveDeck.flush();
    const { Show } = await import("./present.js");
    const visible = this.deck.slides.filter((s) => !s.hidden);
    if (!visible.length) { toast("Every slide is skipped. Turn Skip off for at least one slide."); return; }
    let start = visible.indexOf(this.deck.slides[from]);
    if (start < 0) start = visible.findIndex((s) => this.deck.slides.indexOf(s) > from);
    this.show = new Show(this.deck, this.media, { id: this.id, start: Math.max(0, start), rehearse: opts.rehearse, onEnd: (res) => this.endShow(res) });
    if (opts.presenter) this.openPresenter(opts.rehearse);
  }

  openPresenter(rehearse = false) {
    this.saveDeck.flush();
    const w = window.open(`./?deck=${encodeURIComponent(this.id)}&view=presenter${rehearse ? "&rehearse=1" : ""}`, "uc1-presenter-" + this.id, "popup,width=1100,height=720");
    if (!w) toast("The browser blocked the presenter window. Allow pop-ups for this page, or open it from Play > Open presenter view only.", "bad");
  }

  endShow(res) {
    this.show = null;
    if (res && res.timings) {
      const ok = Object.keys(res.timings).length;
      if (ok) {
        for (const s of this.deck.slides) if (res.timings[s.id]) s.rehearsed = Math.round(res.timings[s.id]);
        this.commit("Rehearse", { all: true, noRender: true });
        const total = Object.values(res.timings).reduce((a, b) => a + b, 0);
        toast(`Rehearsal: ${Math.floor(total / 60)} min ${Math.round(total % 60)} s. Slide timings are shown in the presenter view.`);
      }
    }
    this.canvas.layout();
  }

  // the themes module, for runSet
  get _themes() { return themesRef; }
}

import * as themesRef from "./themes.js";
export { fmtDate, ApiError, M };

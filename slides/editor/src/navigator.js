// The slide navigator (left) and the light table (grid): thumbnails drawn
// lazily when they scroll into view, multi-select, drag to reorder,
// sections, skip, duplicate and delete.
import { h, icon, menu, mod, ask } from "./dom.js";
import { renderSlide } from "./render.js";

export class Navigator {
  constructor(ed, grid = false) {
    this.ed = ed;
    this.grid = grid;
    this.el = h("div", { class: grid ? "lighttable" : "nav", role: "listbox", "aria-label": "Slides", "aria-multiselectable": "true", tabindex: "0" });
    this.items = new Map(); // slide id -> {el, frame, drawn}
    this.dirty = new Set();
    this.io = new IntersectionObserver((ents) => {
      for (const en of ents) {
        const id = en.target.dataset.id;
        const it = this.items.get(id);
        if (!it) continue;
        it.visible = en.isIntersecting;
        if (it.visible && (!it.drawn || this.dirty.has(id))) this.queue(id);
        if (!it.visible && it.drawn && this.items.size > 60) { it.frame.replaceChildren(); it.drawn = false; }
      }
    }, { root: this.el, rootMargin: "300px 0px" });
    this.pending = new Set();
    this.el.addEventListener("keydown", (e) => this.key(e));
    this.el.addEventListener("contextmenu", (e) => this.context(e));
    this.el.addEventListener("pointerdown", (e) => this.down(e));
    ed.media.onLoad(() => { for (const id of this.items.keys()) this.dirty.add(id); this.flushVisible(); });
  }

  thumbWidth() {
    return this.grid ? Math.max(160, Math.min(300, (this.el.clientWidth - 48) / 4 - 24)) : Math.max(120, this.el.clientWidth - 58);
  }

  // build rebuilds the list (after reorder, add, delete).
  build() {
    const ed = this.ed;
    const { w, h: H } = ed.deck.size;
    this.io.disconnect();
    const keep = this.items;
    this.items = new Map();
    const frag = document.createDocumentFragment();
    const tw = this.thumbWidth();
    let n = 0;
    ed.deck.slides.forEach((s, i) => {
      if (s.section) {
        frag.append(h("div", { class: "section", dataset: { section: s.id } }, h("span", {}, s.section), h("button", { class: "ib sm", type: "button", title: "Section options", onclick: (e) => this.sectionMenu(e, s) }, icon("more"))));
      }
      if (!s.hidden) n++;
      const old = keep.get(s.id);
      const frame = old && !this.dirty.has(s.id) ? old.frame : h("div", { class: "frame" });
      const el = h("div", { class: "thumb" + (s.hidden ? " skipped" : ""), role: "option", dataset: { id: s.id, index: i }, "aria-label": `Slide ${i + 1}${s.hidden ? ", skipped" : ""}` },
        h("span", { class: "num" }, s.hidden ? icon("hide") : String(i + 1)),
        h("div", { class: "fwrap", style: { width: tw + "px", height: (tw * H) / w + "px" } }, frame),
        this.grid && s.notes ? h("span", { class: "hasnotes", title: "Has speaker notes" }, icon("notes")) : null,
      );
      const it = { el, frame, drawn: !!(old && old.drawn && !this.dirty.has(s.id) && old.tw === tw), visible: false, tw };
      if (!it.drawn) frame.replaceChildren();
      this.items.set(s.id, it);
      frag.append(el);
      this.io.observe(el);
    });
    void n;
    this.el.replaceChildren(frag);
    this.mark();
  }

  mark() {
    const ed = this.ed;
    const cur = ed.slide();
    for (const [id, it] of this.items) {
      const on = ed.slideSel.has(id) || (cur && cur.id === id);
      it.el.classList.toggle("sel", on);
      it.el.classList.toggle("cur", !!cur && cur.id === id);
      it.el.setAttribute("aria-selected", on ? "true" : "false");
    }
    const it = cur && this.items.get(cur.id);
    if (it) {
      const r = it.el.getBoundingClientRect(), p = this.el.getBoundingClientRect();
      if (r.top < p.top || r.bottom > p.bottom) it.el.scrollIntoView({ block: "nearest" });
    }
  }

  invalidate(ids) {
    for (const id of ids) this.dirty.add(id);
    this.flushVisible();
  }

  flushVisible() {
    for (const [id, it] of this.items) if (it.visible && this.dirty.has(id)) this.queue(id);
  }

  queue(id) {
    this.pending.add(id);
    if (this._idle) return;
    const run = () => {
      this._idle = 0;
      const start = performance.now();
      for (const id of [...this.pending]) {
        this.pending.delete(id);
        this.draw(id);
        if (performance.now() - start > 12) break; // stay out of the way of dragging
      }
      if (this.pending.size) this._idle = (window.requestIdleCallback || setTimeout)(run, { timeout: 200 });
    };
    this._idle = (window.requestIdleCallback || setTimeout)(run, { timeout: 120 });
  }

  draw(id) {
    const it = this.items.get(id);
    const s = this.ed.deck.slides.find((x) => x.id === id);
    if (!it || !s) return;
    this.dirty.delete(id);
    const { w } = this.ed.deck.size;
    const m = this.ed.media;
    const el = renderSlide(this.ed.deck, s, { mode: "thumb", media: (n, v) => (v ? "" : m.url(n)) });
    el.style.transform = `scale(${it.tw / w})`;
    el.style.transformOrigin = "0 0";
    it.frame.replaceChildren(el);
    it.drawn = true;
  }

  // ---- interaction -------------------------------------------------------------

  idAt(t) {
    const el = t.closest && t.closest(".thumb");
    return el ? el.dataset.id : null;
  }

  down(e) {
    if (e.button !== 0) return;
    const id = this.idAt(e.target);
    if (!id) return;
    const ed = this.ed;
    const idx = ed.deck.slides.findIndex((s) => s.id === id);
    if (e.shiftKey) {
      const cur = ed.deck.slides.findIndex((s) => s.id === ed.slide().id);
      const [a, b] = [Math.min(cur, idx), Math.max(cur, idx)];
      ed.slideSel = new Set(ed.deck.slides.slice(a, b + 1).map((s) => s.id));
      this.mark();
      return;
    }
    if (mod(e)) {
      if (ed.slideSel.has(id) && ed.slideSel.size > 1) ed.slideSel.delete(id); else ed.slideSel.add(id);
      this.mark();
      return;
    }
    if (!ed.slideSel.has(id) || ed.slideSel.size <= 1) ed.slideSel = new Set([id]);
    ed.goto(idx, true);
    this.el.focus({ preventScroll: true });
    // Drag to reorder.
    const sx = e.clientX, sy = e.clientY;
    let dragging = false, drop = null;
    const line = h("div", { class: "dropline" });
    const move = (ev) => {
      if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
      if (!dragging) { dragging = true; this.el.classList.add("dragging"); this.el.append(line); }
      const r = this.el.getBoundingClientRect();
      if (ev.clientY < r.top + 30) this.el.scrollTop -= 12;
      if (ev.clientY > r.bottom - 30) this.el.scrollTop += 12;
      drop = this.dropIndex(ev, line);
    };
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      this.el.classList.remove("dragging");
      line.remove();
      if (dragging && drop !== null) ed.moveSlides([...ed.slideSel], drop);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  }

  dropIndex(ev, line) {
    const thumbs = [...this.el.querySelectorAll(".thumb")];
    let best = null;
    for (const t of thumbs) {
      const r = t.getBoundingClientRect();
      const i = +t.dataset.index;
      if (this.grid) {
        if (ev.clientY >= r.top && ev.clientY <= r.bottom && ev.clientX >= r.left - 12 && ev.clientX <= r.right + 12) best = { i: ev.clientX < r.left + r.width / 2 ? i : i + 1, r, side: ev.clientX < r.left + r.width / 2 ? "l" : "r" };
      } else if (ev.clientY >= r.top - 6 && ev.clientY <= r.bottom + 6) best = { i: ev.clientY < r.top + r.height / 2 ? i : i + 1, r, side: ev.clientY < r.top + r.height / 2 ? "t" : "b" };
    }
    if (!best && thumbs.length) {
      const last = thumbs[thumbs.length - 1].getBoundingClientRect();
      if (ev.clientY > last.bottom) best = { i: thumbs.length, r: last, side: this.grid ? "r" : "b" };
    }
    if (!best) return null;
    const p = this.el.getBoundingClientRect();
    const r = best.r;
    if (this.grid) Object.assign(line.style, { left: (best.side === "l" ? r.left - 8 : r.right + 6) - p.left + this.el.scrollLeft + "px", top: r.top - p.top + this.el.scrollTop + "px", width: "3px", height: r.height + "px" });
    else Object.assign(line.style, { left: "12px", right: "8px", top: (best.side === "t" ? r.top - 5 : r.bottom + 3) - p.top + this.el.scrollTop + "px", height: "3px", width: "auto" });
    return best.i;
  }

  key(e) {
    const ed = this.ed;
    const i = ed.index();
    const step = this.grid ? Math.max(1, Math.floor(this.el.clientWidth / (this.thumbWidth() + 36))) : 1;
    if (e.key === "ArrowDown" || (this.grid && e.key === "ArrowRight") || (!this.grid && e.key === "ArrowRight")) {
      e.preventDefault();
      const n = Math.min(ed.deck.slides.length - 1, i + (e.key === "ArrowDown" ? step : 1));
      if (e.shiftKey) ed.slideSel.add(ed.deck.slides[n].id); else ed.slideSel = new Set([ed.deck.slides[n].id]);
      ed.goto(n, true);
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      e.preventDefault();
      const n = Math.max(0, i - (e.key === "ArrowUp" ? step : 1));
      if (e.shiftKey) ed.slideSel.add(ed.deck.slides[n].id); else ed.slideSel = new Set([ed.deck.slides[n].id]);
      ed.goto(n, true);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      ed.deleteSlides();
    } else if (e.key === "Enter" && !mod(e)) {
      e.preventDefault();
      if (this.grid) ed.setView("navigator");
      else ed.addSlide();
    } else if (mod(e) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      ed.slideSel = new Set(ed.deck.slides.map((s) => s.id));
      this.mark();
    } else if (mod(e) && e.key.toLowerCase() === "d") {
      e.preventDefault();
      ed.duplicateSlides();
    } else if (e.key === "Home") { e.preventDefault(); ed.goto(0); }
    else if (e.key === "End") { e.preventDefault(); ed.goto(ed.deck.slides.length - 1); }
  }

  context(e) {
    e.preventDefault();
    const ed = this.ed;
    const id = this.idAt(e.target);
    if (id && !ed.slideSel.has(id)) {
      ed.slideSel = new Set([id]);
      ed.goto(ed.deck.slides.findIndex((s) => s.id === id), true);
    }
    const sel = ed.deck.slides.filter((s) => ed.slideSel.has(s.id));
    const skipped = sel.length && sel.every((s) => s.hidden);
    const first = sel[0];
    menu([
      { label: "New slide", kbd: "Shift+Mod+N", action: () => ed.addSlide() },
      ...(id ? [
        { label: sel.length > 1 ? `Duplicate ${sel.length} slides` : "Duplicate", kbd: "Mod+D", action: () => ed.duplicateSlides() },
        { label: "Copy", kbd: "Mod+C", action: () => ed.copySlides() },
        { label: "Cut", kbd: "Mod+X", action: () => { ed.copySlides(); ed.deleteSlides(); } },
        { label: "Paste", kbd: "Mod+V", action: () => ed.pasteFromMenu() },
        { label: skipped ? "Don't skip slide" : "Skip slide", action: () => ed.skipSlides(!skipped) },
        "-",
        first && first.section ? { label: "Rename section…", action: () => this.renameSection(first) } : { label: "Add section here…", action: () => this.addSection(first) },
        first && first.section ? { label: "Remove section", action: () => { delete first.section; ed.commit("Remove section", { slides: [first.id], nav: true }); } } : null,
        "-",
        { label: sel.length > 1 ? `Delete ${sel.length} slides` : "Delete slide", kbd: "⌫", danger: true, action: () => ed.deleteSlides() },
      ] : [{ label: "Paste", kbd: "Mod+V", action: () => ed.pasteFromMenu() }]),
    ].filter(Boolean), e.clientX, e.clientY);
  }

  sectionMenu(e, s) {
    e.stopPropagation();
    const ed = this.ed;
    menu([
      { label: "Rename section…", action: () => this.renameSection(s) },
      { label: "Select slides in section", action: () => {
        const i = ed.deck.slides.indexOf(s);
        const ids = [];
        for (let k = i; k < ed.deck.slides.length && (k === i || !ed.deck.slides[k].section); k++) ids.push(ed.deck.slides[k].id);
        ed.slideSel = new Set(ids);
        this.mark();
      } },
      { label: "Remove section", action: () => { delete s.section; ed.commit("Remove section", { slides: [s.id], nav: true }); } },
    ], 0, 0, e.currentTarget);
  }

  async addSection(s) {
    const name = await ask("Add section", "Section name", "New section", "Add");
    if (!name || !s) return;
    s.section = name.slice(0, 80);
    this.ed.commit("Add section", { slides: [s.id], nav: true });
  }

  async renameSection(s) {
    const name = await ask("Rename section", "Section name", s.section, "Rename");
    if (!name) return;
    s.section = name.slice(0, 80);
    this.ed.commit("Rename section", { slides: [s.id], nav: true });
  }
}

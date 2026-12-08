// The editing canvas: the current slide on a scaled stage, selection with
// handles, move/resize/rotate with smart guides, marquee selection, text
// editing in place and drag-and-drop of files.
import { h, icon, menu, isMac, mod } from "./dom.js";
import { renderSlide, injectSlideCss } from "./render.js";
import { rotatedBox, moveObject, resizeObject, syncLine, findObject, PT, tableTotals } from "./model.js";
import { parseEditable, caretAtEnd, selectAllIn } from "./textedit.js";

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const SNAP = 7; // screen pixels

export class Canvas {
  constructor(ed) {
    this.ed = ed;
    this.zoom = "fit";
    this.scale = 0.5;
    injectSlideCss();
    this.stage = h("div", { class: "stage" });
    this.overlay = h("div", { class: "overlay" });
    this.guides = h("div", { class: "guides" });
    this.pad = h("div", { class: "stage-pad" }, this.stage);
    this.wrap = h("div", { class: "stage-wrap", tabindex: "-1" }, this.pad);
    this.el = this.wrap;
    this.editing = null; // {id, cell:[r,c]|null, tb, el}
    this.wrap.addEventListener("pointerdown", (e) => this.down(e));
    this.wrap.addEventListener("dblclick", (e) => this.dbl(e));
    this.wrap.addEventListener("contextmenu", (e) => this.context(e));
    this.wrap.addEventListener("dragover", (e) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); this.wrap.classList.add("drop"); } });
    this.wrap.addEventListener("dragleave", () => this.wrap.classList.remove("drop"));
    this.wrap.addEventListener("drop", (e) => {
      this.wrap.classList.remove("drop");
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      this.ed.dropFiles([...e.dataTransfer.files], this.toSlide(e));
    });
    new ResizeObserver(() => this.layout()).observe(this.wrap);
    this.ed.media.onLoad(() => { if (!this.editing) this.renderSoon(); });
    // Remember the text selection, so inspector controls that take focus
    // can still format it.
    document.addEventListener("selectionchange", () => {
      const E = this.editing;
      const s = getSelection();
      if (E && s.rangeCount && E.tb.contains(s.anchorNode)) this.lastRange = s.getRangeAt(0).cloneRange();
    });
  }

  restoreRange() {
    const E = this.editing;
    if (!E) return;
    E.tb.focus({ preventScroll: true });
    if (this.lastRange && E.tb.contains(this.lastRange.startContainer)) {
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(this.lastRange);
    }
  }

  // ---- layout and rendering ----------------------------------------------

  layout() {
    const { w, h: H } = this.ed.deck.size;
    const ww = this.wrap.clientWidth, wh = this.wrap.clientHeight;
    const m = ww < 600 ? 16 : 40;
    let s = this.zoom === "fit" ? Math.min((ww - 2 * m) / w, (wh - 2 * m) / H) : this.zoom;
    s = Math.max(0.05, s);
    this.scale = s;
    this.stage.style.cssText = `width:${w}px;height:${H}px;transform:scale(${s});--k:${1 / s}`;
    const pw = Math.max(ww, w * s + 2 * m), ph = Math.max(wh, H * s + 2 * m);
    this.pad.style.cssText = `width:${pw}px;height:${ph}px`;
    this.stage.style.left = (pw - w * s) / 2 + "px";
    this.stage.style.top = (ph - H * s) / 2 + "px";
    this.drawSelection();
    if (this.ed.onZoom) this.ed.onZoom();
  }

  setZoom(z) {
    this.zoom = z;
    this.layout();
  }

  renderSoon() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.render(); });
  }

  render(force = false) {
    if (this.editing && !force) return;
    if (this.editing) this.editing = null;
    const ed = this.ed;
    const slide = ed.slide();
    if (!slide) return;
    const m = ed.media;
    this.root = renderSlide(ed.deck, slide, { mode: "edit", media: (n, v) => m.url(n, v) });
    this.stage.replaceChildren(this.root, this.guides, this.overlay);
    this.drawSelection();
  }

  elFor(id) {
    return this.root && this.root.querySelector(`:scope > .o[data-id="${CSS.escape(id)}"]`);
  }

  toSlide(e) {
    const r = this.stage.getBoundingClientRect();
    return { x: (e.clientX - r.left) / this.scale, y: (e.clientY - r.top) / this.scale };
  }

  // visibleCenter is where new objects go.
  visibleCenter() {
    const r = this.stage.getBoundingClientRect(), w = this.wrap.getBoundingClientRect();
    const cx = (Math.max(r.left, w.left) + Math.min(r.right, w.right)) / 2, cy = (Math.max(r.top, w.top) + Math.min(r.bottom, w.bottom)) / 2;
    const { w: W, h: H } = this.ed.deck.size;
    return { x: Math.max(0, Math.min(W, (cx - r.left) / this.scale)), y: Math.max(0, Math.min(H, (cy - r.top) / this.scale)) };
  }

  // ---- selection overlay ------------------------------------------------------

  drawSelection() {
    const ed = this.ed;
    const objs = ed.selected();
    this.overlay.replaceChildren();
    if (!objs.length || !this.root) return;
    for (const o of objs) {
      const box = h("div", { class: "selbox" + (o.locked ? " locked" : "") });
      if (o.type === "line") {
        const k = 1 / this.scale;
        const len = Math.hypot(o.b.x - o.a.x, o.b.y - o.a.y);
        const ang = Math.atan2(o.b.y - o.a.y, o.b.x - o.a.x);
        box.className = "selline";
        box.style.cssText = `left:${o.a.x}px;top:${o.a.y - k}px;width:${len}px;height:${2 * k}px;transform:rotate(${ang}rad)`;
        this.overlay.append(box);
        if (objs.length === 1 && !o.locked) for (const end of ["a", "b"]) {
          this.overlay.append(h("div", { class: "handle end", dataset: { h: end }, style: { left: o[end].x + "px", top: o[end].y + "px" } }));
        }
        continue;
      }
      box.style.cssText = `left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${o.h}px;${o.rot ? `transform:rotate(${o.rot}deg)` : ""}`;
      if (objs.length === 1 && !o.locked && !(this.editing && this.editing.id === o.id && this.editing.cell)) {
        for (const hd of HANDLES) {
          if ((o.type === "text" && o.text && o.text.fit === "grow") && (hd === "n" || hd === "s")) continue;
          box.append(h("div", { class: "handle " + hd, dataset: { h: hd } }));
        }
        if (o.type !== "group" && o.type !== "table") box.append(h("div", { class: "handle rot", dataset: { h: "rot" }, title: "Rotate (Shift snaps to 15°)" }));
      }
      if (o.locked) box.append(h("div", { class: "lockbadge" }, icon("lock")));
      this.overlay.append(box);
    }
    if (objs.length > 1 && !objs.some((o) => o.locked)) {
      const u = union(objs);
      const ub = h("div", { class: "selbox union", style: { left: u.x + "px", top: u.y + "px", width: u.w + "px", height: u.h + "px" } });
      for (const hd of ["nw", "ne", "se", "sw"]) ub.append(h("div", { class: "handle " + hd, dataset: { h: hd } }));
      this.overlay.append(ub);
    }
  }

  // ---- pointer ------------------------------------------------------------------

  hitObject(target) {
    let el = target;
    while (el && el !== this.root) {
      if (el.classList && el.classList.contains("o") && el.parentNode === this.root && !el.classList.contains("deco")) return el.dataset.id;
      el = el.parentNode;
    }
    return null;
  }

  down(e) {
    if (e.button !== 0) return;
    const ed = this.ed;
    if (this.editing && this.editing.el.contains(e.target)) return; // caret placement
    const handle = e.target.closest && e.target.closest(".handle");
    if (this.editing) this.finishEdit();
    this.wrap.focus({ preventScroll: true });
    const p = this.toSlide(e);
    if (handle) {
      e.preventDefault();
      const objs = ed.selected();
      const hd = handle.dataset.h;
      if (hd === "rot") return this.dragRotate(e, objs[0]);
      if (hd === "a" || hd === "b") return this.dragEnd(e, objs[0], hd);
      return this.dragResize(e, objs, hd);
    }
    const id = this.hitObject(e.target);
    if (!id) {
      if (!e.shiftKey && !mod(e)) ed.select([]);
      return this.marquee(e, p);
    }
    e.preventDefault();
    let sel = new Set(ed.sel);
    if (e.shiftKey || mod(e)) {
      if (sel.has(id)) sel.delete(id); else sel.add(id);
      ed.select([...sel]);
      return;
    }
    if (!sel.has(id)) ed.select([id]);
    const objs = ed.selected();
    if (objs.some((o) => o.locked)) return;
    this.dragMove(e, objs, e.altKey);
  }

  track(e, move, up) {
    const id = e.pointerId;
    let last = null, raf = 0;
    const onMove = (ev) => {
      if (ev.pointerId !== id) return;
      last = ev;
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (last) move(last); });
    };
    const onUp = (ev) => {
      if (ev.pointerId !== id) return;
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", onUp);
      removeEventListener("pointercancel", onUp);
      cancelAnimationFrame(raf);
      if (last) move(last);
      this.guides.replaceChildren();
      up(ev);
    };
    addEventListener("pointermove", onMove);
    addEventListener("pointerup", onUp);
    addEventListener("pointercancel", onUp);
  }

  snapTargets(excl) {
    const { w, h: H } = this.ed.deck.size;
    const xs = [0, w / 2, w], ys = [0, H / 2, H];
    for (const o of this.ed.slide().objects) {
      if (excl.has(o.id)) continue;
      const b = rotatedBox(o);
      xs.push(b.x, b.x + b.w / 2, b.x + b.w);
      ys.push(b.y, b.y + b.h / 2, b.y + b.h);
    }
    return { xs, ys };
  }

  snap(vals, targets) {
    const thr = SNAP / this.scale;
    let best = null;
    for (const v of vals) for (const t of targets) {
      const d = t - v;
      if (Math.abs(d) <= thr && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, t };
    }
    return best;
  }

  showGuides(gx, gy) {
    const { w, h: H } = this.ed.deck.size;
    this.guides.replaceChildren();
    if (gx) this.guides.append(h("div", { class: "guide v", style: { left: gx.t + "px", height: H + "px" } }));
    if (gy) this.guides.append(h("div", { class: "guide h", style: { top: gy.t + "px", width: w + "px" } }));
  }

  dragMove(e, objs, copy) {
    const ed = this.ed;
    const start = this.toSlide(e);
    const els = objs.map((o) => this.elFor(o.id));
    const base = objs.map((o) => ({ x: o.x, y: o.y }));
    const u = union(objs);
    const targets = this.snapTargets(new Set(objs.map((o) => o.id)));
    const boxes = [...this.overlay.children];
    const baseBoxes = boxes.map((b) => ({ l: parseFloat(b.style.left), t: parseFloat(b.style.top) }));
    let dx = 0, dy = 0, moved = false;
    this.track(e, (ev) => {
      const p = this.toSlide(ev);
      dx = p.x - start.x; dy = p.y - start.y;
      if (!moved && Math.hypot(dx, dy) * this.scale < 3) return;
      moved = true;
      if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      let gx = null, gy = null;
      if (!ev.altKey || !copy) {
        gx = this.snap([u.x + dx, u.x + u.w / 2 + dx, u.x + u.w + dx], targets.xs);
        gy = this.snap([u.y + dy, u.y + u.h / 2 + dy, u.y + u.h + dy], targets.ys);
        if (gx) dx += gx.d;
        if (gy) dy += gy.d;
      }
      this.showGuides(gx, gy);
      els.forEach((el, i) => {
        if (!el) return;
        if (objs[i].type === "line") el.style.translate = `${dx}px ${dy}px`;
        else { el.style.left = base[i].x + dx + "px"; el.style.top = base[i].y + dy + "px"; }
      });
      boxes.forEach((b, i) => { b.style.left = baseBoxes[i].l + dx + "px"; b.style.top = baseBoxes[i].t + dy + "px"; });
    }, () => {
      if (!moved || (!dx && !dy)) return;
      if (copy) {
        ed.duplicateSelection({ dx, dy });
        return;
      }
      for (const o of objs) moveObject(o, dx, dy);
      ed.commit("Move");
    });
  }

  dragResize(e, objs, hd) {
    const ed = this.ed;
    if (objs.length > 1) return this.resizeMany(e, objs, hd);
    const o = objs[0];
    const el = this.elFor(o.id);
    const rad = ((o.rot || 0) * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
    const b0 = { x: o.x, y: o.y, w: o.w, h: o.h };
    const keepDefault = (o.type === "image" || o.type === "icon" || o.type === "group" || o.type === "video") && hd.length === 2;
    const ratio = b0.w / Math.max(1, b0.h);
    const targets = o.rot ? null : this.snapTargets(new Set([o.id]));
    const local = (p) => {
      const cx = b0.x + b0.w / 2, cy = b0.y + b0.h / 2;
      const dx = p.x - cx, dy = p.y - cy;
      return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos };
    };
    const box = this.overlay.querySelector(".selbox");
    let nb = null;
    this.track(e, (ev) => {
      const p = local(this.toSlide(ev));
      let l = -b0.w / 2, r = b0.w / 2, t = -b0.h / 2, bt = b0.h / 2;
      if (hd.includes("w")) l = Math.min(p.x, r - 4);
      if (hd.includes("e")) r = Math.max(p.x, l + 4);
      if (hd.includes("n")) t = Math.min(p.y, bt - 4);
      if (hd.includes("s")) bt = Math.max(p.y, t + 4);
      if (targets) {
        // Snap moving edges (unrotated objects only).
        const cx = b0.x + b0.w / 2, cy = b0.y + b0.h / 2;
        if (hd.includes("w")) { const s = this.snap([cx + l], targets.xs); if (s) l += s.d; }
        if (hd.includes("e")) { const s = this.snap([cx + r], targets.xs); if (s) r += s.d; }
        if (hd.includes("n")) { const s = this.snap([cy + t], targets.ys); if (s) t += s.d; }
        if (hd.includes("s")) { const s = this.snap([cy + bt], targets.ys); if (s) bt += s.d; }
      }
      let w = r - l, hh = bt - t;
      if ((ev.shiftKey !== keepDefault) && hd.length === 2) {
        if (w / hh > ratio) w = hh * ratio; else hh = w / ratio;
        if (hd.includes("w")) l = r - w; else r = l + w;
        if (hd.includes("n")) t = bt - hh; else bt = t + hh;
      } else if (ev.shiftKey && hd.length === 1) {
        if (hd === "e" || hd === "w") { hh = w / ratio; t = -hh / 2; bt = hh / 2; }
        else { w = hh * ratio; l = -w / 2; r = w / 2; }
      }
      // New centre in slide space.
      const lcx = (l + r) / 2, lcy = (t + bt) / 2;
      const cx = b0.x + b0.w / 2 + lcx * cos - lcy * sin, cy = b0.y + b0.h / 2 + lcx * sin + lcy * cos;
      nb = { x: cx - w / 2, y: cy - hh / 2, w, h: hh };
      if (el) Object.assign(el.style, { left: nb.x + "px", top: nb.y + "px", width: nb.w + "px", height: nb.h + "px" });
      if (box) Object.assign(box.style, { left: nb.x + "px", top: nb.y + "px", width: nb.w + "px", height: nb.h + "px" });
      if (el && (o.type !== "text")) el.style.opacity = "0.6";
    }, () => {
      if (!nb) return;
      if (o.type === "text" && o.text.fit === "grow" && (hd === "e" || hd === "w")) nb.h = o.h;
      resizeObject(o, nb);
      if (o.type === "table") tableTotals(o);
      if (o.text) delete o.text.scale;
      ed.commit("Resize");
      this.afterTextChange(o);
    });
  }

  resizeMany(e, objs, hd) {
    const u = union(objs);
    const start = objs.map((o) => JSON.parse(JSON.stringify(o)));
    const ratio = u.w / u.h;
    let nb = null;
    const box = this.overlay.querySelector(".union");
    this.track(e, (ev) => {
      const p = this.toSlide(ev);
      let l = u.x, t = u.y, r = u.x + u.w, b = u.y + u.h;
      if (hd.includes("w")) l = Math.min(p.x, r - 8);
      if (hd.includes("e")) r = Math.max(p.x, l + 8);
      if (hd.includes("n")) t = Math.min(p.y, b - 8);
      if (hd.includes("s")) b = Math.max(p.y, t + 8);
      let w = r - l, hh = b - t;
      if (!ev.shiftKey) {
        if (w / hh > ratio) w = hh * ratio; else hh = w / ratio;
        if (hd.includes("w")) l = r - w;
        if (hd.includes("n")) t = b - hh;
      }
      nb = { x: l, y: t, w, h: hh };
      if (box) Object.assign(box.style, { left: l + "px", top: t + "px", width: w + "px", height: hh + "px" });
    }, () => {
      if (!nb) return;
      const sx = nb.w / u.w, sy = nb.h / u.h;
      objs.forEach((o, i) => {
        const s = start[i];
        resizeObject(o, { x: nb.x + (s.x - u.x) * sx, y: nb.y + (s.y - u.y) * sy, w: s.w * sx, h: s.h * sy });
        if (o.type === "table") tableTotals(o);
        if (o.text) delete o.text.scale;
      });
      this.ed.commit("Resize");
    });
  }

  dragRotate(e, o) {
    const el = this.elFor(o.id);
    const cx = o.x + o.w / 2, cy = o.y + o.h / 2;
    const box = this.overlay.querySelector(".selbox");
    let rot = o.rot || 0;
    this.track(e, (ev) => {
      const p = this.toSlide(ev);
      let a = (Math.atan2(p.y - cy, p.x - cx) * 180) / Math.PI + 90;
      a = ((a % 360) + 360) % 360;
      if (ev.shiftKey) a = Math.round(a / 15) * 15;
      else for (const s of [0, 90, 180, 270, 360]) if (Math.abs(a - s) < 3) a = s;
      rot = Math.round((a % 360) * 10) / 10;
      if (el) el.style.transform = `rotate(${rot}deg)`;
      if (box) box.style.transform = `rotate(${rot}deg)`;
      this.ed.status(`${Math.round(rot)}°`);
    }, () => {
      o.rot = rot;
      this.ed.commit("Rotate");
    });
  }

  dragEnd(e, o, end) {
    const el = this.elFor(o.id);
    const other = end === "a" ? "b" : "a";
    let p0 = null;
    const targets = this.snapTargets(new Set([o.id]));
    this.track(e, (ev) => {
      let p = this.toSlide(ev);
      if (ev.shiftKey) {
        // Keep the line horizontal, vertical or at 45°.
        const q = o[other];
        const ang = Math.round(Math.atan2(p.y - q.y, p.x - q.x) / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(p.x - q.x, p.y - q.y);
        p = { x: q.x + Math.cos(ang) * len, y: q.y + Math.sin(ang) * len };
      } else {
        const sx = this.snap([p.x], targets.xs), sy = this.snap([p.y], targets.ys);
        if (sx) p.x += sx.d;
        if (sy) p.y += sy.d;
      }
      p0 = p;
      o[end] = { x: p.x, y: p.y };
      syncLine(o);
      // Draw directly; the line is cheap.
      const ne = this.root && el ? null : null;
      void ne;
      this.render(true);
    }, () => {
      if (!p0) return;
      delete o.conn;
      this.ed.commit("Move end point");
    });
  }

  marquee(e, p) {
    const ed = this.ed;
    const m = h("div", { class: "marquee" });
    this.overlay.append(m);
    let r = null;
    const before = new Set(e.shiftKey || mod(e) ? ed.sel : []);
    this.track(e, (ev) => {
      const q = this.toSlide(ev);
      r = { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(q.x - p.x), h: Math.abs(q.y - p.y) };
      Object.assign(m.style, { left: r.x + "px", top: r.y + "px", width: r.w + "px", height: r.h + "px" });
    }, () => {
      m.remove();
      if (!r || r.w * this.scale < 3) return;
      const ids = new Set(before);
      for (const o of ed.slide().objects) {
        const b = rotatedBox(o);
        if (b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y) ids.add(o.id);
      }
      ed.select([...ids]);
    });
  }

  // ---- text editing -----------------------------------------------------------

  dbl(e) {
    const id = this.hitObject(e.target);
    if (!id) return;
    const ed = this.ed;
    const o = findObject(ed.slide(), id).obj;
    if (o.locked) return;
    if (o.type === "image" && !o.media) return ed.pickImage(o);
    if (o.type === "image") return ed.insp.show("format", "style");
    if (o.type === "chart") return ed.editChartData(o);
    if (o.type === "table") {
      const td = e.target.closest("td");
      if (td) return this.startEdit(o, [+td.dataset.r, +td.dataset.c], e);
    }
    if (o.type === "text" || o.type === "shape") this.startEdit(o, null, e);
  }

  startEdit(o, cell = null, ev = null, selectAll = false) {
    const ed = this.ed;
    if (this.editing) this.finishEdit();
    ed.select([o.id], true);
    const el = this.elFor(o.id);
    if (!el) return;
    let tb;
    if (cell) {
      const td = el.querySelector(`td[data-r="${cell[0]}"][data-c="${cell[1]}"]`);
      if (!td) return;
      tb = td.querySelector(".tb");
    } else {
      if (!o.text) return;
      tb = el.querySelector(".tb");
      const pr = tb.querySelector(".prompt");
      if (pr) {
        pr.remove();
        const p = document.createElement("p");
        p.dataset.lvl = "0";
        const first = o.text.paras[0];
        if (first && first.list) p.dataset.list = first.list;
        if (o.text.defaults.align) p.style.textAlign = { l: "left", c: "center", r: "right", j: "justify" }[o.text.defaults.align];
        p.append(document.createElement("br"));
        tb.append(p);
      }
    }
    tb.contentEditable = "true";
    tb.spellcheck = true;
    el.classList.add("editing");
    this.editing = { id: o.id, cell, tb, el, obj: o };
    document.execCommand("defaultParagraphSeparator", false, "p");
    tb.focus({ preventScroll: true });
    if (selectAll) selectAllIn(tb);
    else if (ev && document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(ev.clientX, ev.clientY);
      if (r && tb.contains(r.startContainer)) { const s = getSelection(); s.removeAllRanges(); s.addRange(r); } else caretAtEnd(tb);
    } else caretAtEnd(tb);
    tb.addEventListener("input", this._onInput = () => this.onInput());
    tb.addEventListener("keydown", this._onKey = (k) => this.editKey(k));
    tb.addEventListener("paste", this._onPaste = (p) => this.editPaste(p));
    this.drawSelection();
    ed.onEditChange(true);
  }

  editPaste(e) {
    // Paste plain text only, so foreign styles never get in.
    const files = [...(e.clipboardData.files || [])];
    if (files.length) return; // handled by the editor (pictures)
    const t = e.clipboardData.getData("text/plain");
    e.preventDefault();
    document.execCommand("insertText", false, t);
  }

  editKey(e) {
    const ed = this.ed;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.finishEdit(); this.wrap.focus(); return; }
    if (e.key === "Tab" && this.editing.cell) {
      e.preventDefault();
      e.stopPropagation();
      const o = this.editing.obj;
      let [r, c] = this.editing.cell;
      do {
        c += e.shiftKey ? -1 : 1;
        if (c >= o.cols.length) { c = 0; r++; }
        if (c < 0) { c = o.cols.length - 1; r--; }
      } while (r >= 0 && r < o.rows.length && o.cells[r][c].merged);
      if (r >= o.rows.length) { this.finishEdit(); ed.tableOp(o, "rowBelow", [o.rows.length - 1, 0]); r = o.rows.length - 1; c = 0; }
      if (r < 0) return;
      this.finishEdit();
      this.render();
      this.startEdit(findObject(ed.slide(), o.id).obj, [r, c], null, true);
      return;
    }
    if (e.key === "Tab" && !this.editing.cell) {
      e.preventDefault();
      e.stopPropagation();
      ed.paraOp(e.shiftKey ? "outdent" : "indent");
      return;
    }
    if (mod(e) && ["b", "i", "u"].includes(e.key.toLowerCase())) {
      e.preventDefault();
      ed.runToggle({ b: "b", i: "i", u: "u" }[e.key.toLowerCase()]);
      return;
    }
    if (mod(e) && e.shiftKey && e.key.toLowerCase() === "x") { e.preventDefault(); ed.runToggle("s"); return; }
    if (mod(e) && e.key.toLowerCase() === "z") { e.preventDefault(); this.finishEdit(); e.shiftKey ? ed.redo() : ed.undo(); return; }
    e.stopPropagation();
  }

  onInput() {
    const o = this.editing && this.editing.obj;
    if (!o) return;
    if (!this.editing.cell && o.text && o.text.fit === "grow") this.growToFit();
    clearTimeout(this._commitT);
    this._commitT = setTimeout(() => this.commitText(false), 700);
  }

  growToFit() {
    const { tb, el, obj: o } = this.editing;
    const inset = o.text.inset || [14, 10, 14, 10];
    const need = tb.offsetHeight + inset[1] + inset[3];
    if (Math.abs(need - o.h) > 0.5) {
      o.h = need;
      el.style.height = need + "px";
      this.drawSelection();
    }
  }

  // commitText stores the edited text in the model.
  commitText(final) {
    clearTimeout(this._commitT);
    const E = this.editing;
    if (!E) return;
    const o = E.obj;
    const theme = this.ed.deck.theme;
    if (E.cell) {
      const st = o.style || {};
      const head = st.header && E.cell[0] === 0, first = st.firstCol && E.cell[1] === 0;
      const def = { size: st.size || 24, font: "+b", color: head ? "#FFFFFF" : "tx", b: head || first ? 1 : 0 };
      const cell = o.cells[E.cell[0]][E.cell[1]];
      const ps = parseEditable(E.tb, def, theme, 1);
      if (JSON.stringify(ps) === JSON.stringify(cell.paras)) return;
      cell.paras = ps;
      // Rows grow to fit their text.
      const tr = E.tb.closest("tr");
      if (tr && tr.offsetHeight > o.rows[E.cell[0]] + 1) { o.rows[E.cell[0]] = tr.offsetHeight; tableTotals(o); }
    } else {
      const ps = parseEditable(E.tb, o.text.defaults || {}, theme, o.text.scale || 1);
      if (JSON.stringify(ps) === JSON.stringify(o.text.paras)) return;
      o.text.paras = ps;
    }
    this.ed.commit("Typing", { keepEdit: !final });
  }

  finishEdit() {
    const E = this.editing;
    if (!E) return;
    this.commitText(true);
    E.tb.contentEditable = "false";
    E.tb.removeEventListener("input", this._onInput);
    E.tb.removeEventListener("keydown", this._onKey);
    E.tb.removeEventListener("paste", this._onPaste);
    E.el.classList.remove("editing");
    this.editing = null;
    getSelection().removeAllRanges();
    const o = E.obj;
    this.afterTextChange(o, true);
    this.render();
    this.ed.onEditChange(false);
  }

  // afterTextChange measures text: grow boxes take their height, shrink
  // boxes get a font scale so the text fits.
  afterTextChange(o, commit = false) {
    if (!o || !o.text || o.type === "table") return;
    requestAnimationFrame(() => {
      const el = this.elFor(o.id);
      if (!el) return;
      const tb = el.querySelector(".tb"), tx = el.querySelector(".tx");
      if (!tb || !tx) return;
      const inset = o.text.inset || [14, 10, 14, 10];
      let changed = false;
      if (o.text.fit === "grow" && o.type === "text") {
        const need = Math.ceil(tb.offsetHeight + inset[1] + inset[3]);
        if (Math.abs(need - o.h) > 1) { o.h = need; changed = true; }
      } else if (o.text.fit === "shrink") {
        const avail = tx.clientHeight - inset[1] - inset[3];
        const s0 = o.text.scale || 1;
        const natural = tb.offsetHeight / s0;
        let s = 1;
        if (natural > avail + 1) {
          // Font size and line height scale together, so height is linear.
          s = Math.max(0.3, Math.floor((avail / natural) * 100) / 100);
          // Wrapping changes with size; tighten by measuring once more.
          tb.style.fontSize = "";
        }
        if (Math.abs(s - s0) > 0.005) {
          if (s >= 0.999) delete o.text.scale; else o.text.scale = s;
          changed = true;
        }
      }
      if (changed) {
        this.ed.commit("Fit text", { merge: true });
      }
    });
  }

  // ---- context menu -----------------------------------------------------------

  context(e) {
    e.preventDefault();
    const ed = this.ed;
    const id = this.hitObject(e.target);
    if (id && !ed.sel.has(id)) ed.select([id]);
    if (!id) ed.select([]);
    const objs = ed.selected();
    const one = objs.length === 1 ? objs[0] : null;
    const items = objs.length ? [
      { label: "Cut", kbd: "Mod+X", action: () => ed.cut() },
      { label: "Copy", kbd: "Mod+C", action: () => ed.copy() },
      { label: "Paste", kbd: "Mod+V", action: () => ed.pasteFromMenu() },
      { label: "Duplicate", kbd: "Mod+D", action: () => ed.duplicateSelection() },
      { label: "Delete", kbd: "⌫", action: () => ed.deleteSelection() },
      "-",
      one && (one.type === "text" || one.type === "shape") ? { label: "Edit text", kbd: "Enter", action: () => this.startEdit(one, null, null, true) } : null,
      one && one.type === "image" ? { label: one.media ? "Replace picture…" : "Choose picture…", action: () => ed.pickImage(one) } : null,
      one && one.type === "chart" ? { label: "Edit chart data…", action: () => ed.editChartData(one) } : null,
      { label: "Bring to front", kbd: "Alt+Shift+Mod+F", action: () => ed.zorder("front") },
      { label: "Bring forward", action: () => ed.zorder("forward") },
      { label: "Send backward", action: () => ed.zorder("backward") },
      { label: "Send to back", kbd: "Alt+Shift+Mod+B", action: () => ed.zorder("back") },
      "-",
      objs.length > 1 ? { label: "Group", kbd: "Alt+Mod+G", action: () => ed.group() } : null,
      one && one.type === "group" ? { label: "Ungroup", kbd: "Alt+Shift+Mod+G", action: () => ed.ungroup() } : null,
      { label: objs.every((o) => o.locked) ? "Unlock" : "Lock", kbd: "Mod+L", action: () => ed.toggleLock() },
    ] : [
      { label: "Paste", kbd: "Mod+V", action: () => ed.pasteFromMenu() },
      { label: "Select all", kbd: "Mod+A", action: () => ed.selectAll() },
      "-",
      { label: "Add text box", action: () => ed.insertText() },
      { label: "Slide layout and background…", action: () => ed.insp.show("format") },
      { label: "Transition…", action: () => ed.insp.show("animate") },
    ];
    menu(items.filter(Boolean), e.clientX, e.clientY);
    void isMac; void PT;
  }
}

export function union(objs) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const o of objs) {
    const b = rotatedBox(o);
    x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w); y2 = Math.max(y2, b.y + b.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

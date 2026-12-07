// The workbook editor: selection, keyboard, entering values, clipboard
// and the commands behind the toolbar, menus and inspector.
import { Book, snap } from '../engine/book.js';
import { MAXR, MAXC, cellName, rangeName, colName, parseRange, parseCell, numToText, isErr, toNum, quoteSheet } from '../engine/core.js';
import { shiftFormula, rewriteRefs, parse, tokenize } from '../engine/parser.js';
import { isDateFormat, changeDecimals, formatText } from '../engine/numfmt.js';
import { Grid, display, fontOf, CH } from '../grid/grid.js';
import { layout } from '../grid/layout.js';
import { CellEditor } from './celledit.js';
import { series } from './fill.js';
import { grab, toClipboard, parseTSV, parseHTML } from './clipboard.js';
import { h, menu, toast, isMac, keyLabel, closeMenus, confirmDialog, dialog } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { validate, listItems } from './validation.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const norm = (r) => ({ r1: Math.min(r.r1, r.r2), c1: Math.min(r.c1, r.c2), r2: Math.max(r.r1, r.r2), c2: Math.max(r.c1, r.c2) });
let clip = null; // internal clipboard: {book, sheet, range, rows, cut, tsv}

export class Editor {
  constructor(root, { meta, book, saver, onExit }) {
    this.root = root; this.meta = meta; this.book = book; this.saver = saver; this.onExit = onExit;
    this.sheet = book.sheets.find((s) => !s.hidden) || book.sheets[0];
    this.zoom = 1;
    this.sel = { ranges: [{ r1: 0, c1: 0, r2: 0, c2: 0 }], r: 0, c: 0, ar: 0, ac: 0 };
    this.views = new Map(); // per-sheet selection and scroll
    this.refHighlights = [];
    this.editing = false;
    this.inspectorOn = innerWidth > 1100 && localStorageGet('sheets.inspector') !== '0';
  }

  mount(parts) {
    // parts: toolbar, formulaBar, tabs, inspector, charts (modules wired by main)
    this.parts = parts;
    const host = h('div.grid-host');
    this.gridHost = host;
    this.keysink = h('textarea.keysink', { 'aria-label': 'Spreadsheet grid. Type to enter a value.', autocapitalize: 'off', autocomplete: 'off', spellcheck: false });
    this.ce = new CellEditor(this);
    host.append(this.keysink);
    this.grid = new Grid(host, this);
    host.append(this.ce.box);
    document.body.append(this.ce.popup, this.ce.hint);
    this.noteTip = h('div.note-tip', { hidden: true, role: 'tooltip' });
    document.body.append(this.noteTip);
    this.dvTip = h('div.dv-tip', { hidden: true, role: 'status' });
    host.append(this.dvTip);
    this.toolbar = parts.toolbar(this);
    this.fbar = parts.formulaBar(this);
    this.tabs = parts.tabs(this);
    this.inspector = parts.inspector(this);
    this.charts = parts.charts(this);
    const main = h('div.ed-main', h('div.ed-center', host, this.tabs.el), this.inspector.el);
    this.root.replaceChildren(h('div.editor', this.toolbar.el, this.fbar.el, main));
    this.ce.attachBar(this.fbar.input, this.fbar.mirror);
    this.inspector.el.hidden = !this.inspectorOn;
    this.bindKeys();
    this.book.on((info) => this.changed(info));
    this.grid.updateSpacer();
    this.grid.render(true);
    this.charts.refresh();
    this.selectionChanged();
    this.tabs.refresh();
    this.focusGrid();
  }

  // ---- after any change to the book ----
  changed(info) {
    if (info.structural) { this.grid.updateSpacer(); this.tabs.refresh(); if (!this.book.sheets.includes(this.sheet)) this.showSheet(this.book.sheets[0]); }
    this.grid.updateSpacer();
    this.grid.render();
    this.charts.refresh();
    this.selectionChanged(true);
    this.toolbar.refresh();
    if (this.book.circular && !this._circWarned) { this._circWarned = true; toast('There is a circular reference: a formula refers to its own cell. It shows #CIRC! until you fix it.', 'warn', 6000); }
    if (!this.book.circular) this._circWarned = false;
    this.saver && this.saver.schedule();
  }

  focusGrid() {
    if (this.ce.active) return;
    const rc = this.grid.cellRect(this.sel.r, this.sel.c);
    Object.assign(this.keysink.style, { left: clamp(rc.x, 0, this.grid.w - 10) + 'px', top: clamp(rc.y, 0, this.grid.h - 10) + 'px' });
    this.keysink.focus({ preventScroll: true });
  }

  // ---- sheets ----
  showSheet(sheet) {
    if (sheet === this.sheet) return;
    this.views.set(this.sheet, { sel: this.sel, sl: this.grid.scroller.scrollLeft, st: this.grid.scroller.scrollTop });
    this.sheet = sheet;
    const v = this.views.get(sheet);
    this.sel = v ? v.sel : { ranges: [{ r1: 0, c1: 0, r2: 0, c2: 0 }], r: 0, c: 0, ar: 0, ac: 0 };
    this.grid.extentR = 200; this.grid.extentC = 30;
    this.grid.updateSpacer();
    this.grid.scroller.scrollLeft = v ? v.sl : 0; this.grid.scroller.scrollTop = v ? v.st : 0;
    this.copyRange = null;
    this.grid.render(true);
    this.charts.refresh();
    this.tabs.refresh();
    this.selectionChanged();
    if (this.ce.active) this.ce.place();
  }

  // ---- selection ----
  get range() { return this.sel.ranges[this.sel.ranges.length - 1]; }
  setSel(ranges, r, c, ar = r, ac = c) {
    this.sel = { ranges: ranges.map(norm), r, c, ar, ac };
    this.selectionChanged();
  }
  select(r, c, extend = false, add = false) {
    r = clamp(r, 0, MAXR - 1); c = clamp(c, 0, MAXC - 1);
    if (extend) {
      const s = this.sel;
      const rg = this.expandMerges(norm({ r1: s.ar, c1: s.ac, r2: r, c2: c }));
      const ranges = s.ranges.slice(0, -1).concat([rg]);
      this.sel = { ...s, ranges };
    } else {
      const m = this.sheet.mergeAt(r, c);
      const rg = m ? { r1: m.r1, c1: m.c1, r2: m.r2, c2: m.c2 } : { r1: r, c1: c, r2: r, c2: c };
      if (m) { r = m.r1; c = m.c1; }
      this.sel = { ranges: add ? this.sel.ranges.concat([rg]) : [rg], r, c, ar: r, ac: c };
    }
    this.selectionChanged();
  }
  expandMerges(rg) {
    if (!this.sheet.merges.length) return rg;
    let changed = true;
    while (changed) {
      changed = false;
      for (const m of this.sheet.merges) {
        if (m.r2 < rg.r1 || m.r1 > rg.r2 || m.c2 < rg.c1 || m.c1 > rg.c2) continue;
        if (m.r1 < rg.r1 || m.c1 < rg.c1 || m.r2 > rg.r2 || m.c2 > rg.c2) { rg = { r1: Math.min(rg.r1, m.r1), c1: Math.min(rg.c1, m.c1), r2: Math.max(rg.r2, m.r2), c2: Math.max(rg.c2, m.c2) }; changed = true; }
      }
    }
    return rg;
  }
  selectionChanged(fromChange = false) {
    this.grid.render();
    this.updateFormulaBar();
    clearTimeout(this._statusT);
    this._statusT = setTimeout(() => this.tabs.status(), fromChange ? 120 : 40);
    if (!fromChange) { this.toolbar.refresh(); this.inspector.refresh(); }
    this.showValidationTip();
    if (!this.ce.active) this.focusGridSoon();
  }
  focusGridSoon() {
    const a = document.activeElement;
    if (a === this.keysink) { const rc = this.grid.cellRect(this.sel.r, this.sel.c); Object.assign(this.keysink.style, { left: clamp(rc.x, 0, this.grid.w - 10) + 'px', top: clamp(rc.y, 0, this.grid.h - 10) + 'px' }); }
  }
  moveBy(dr, dc, extend) {
    const s = this.sel;
    if (extend) {
      // Move the far corner of the range.
      const rg = this.range;
      let fr = s.ar === rg.r1 ? rg.r2 : rg.r1, fc = s.ac === rg.c1 ? rg.c2 : rg.c1;
      fr = this.nextVisible(fr, dr, 'r'); fc = this.nextVisible(fc, dc, 'c');
      this.select(fr, fc, true);
      this.grid.scrollTo(fr, fc);
      return;
    }
    let r = s.r, c = s.c;
    const m = this.sheet.mergeAt(r, c);
    if (m) { if (dr > 0) r = m.r2; if (dc > 0) c = m.c2; }
    r = this.nextVisible(r, dr, 'r'); c = this.nextVisible(c, dc, 'c');
    this.select(r, c);
    this.grid.scrollTo(r, c);
  }
  nextVisible(i, d, axis) {
    if (!d) return i;
    const L = layout(this.sheet), ax = axis === 'r' ? L.rows : L.cols, max = axis === 'r' ? MAXR : MAXC;
    let k = i;
    do { k += d; } while (k >= 0 && k < max && ax.size(k) === 0);
    return clamp(k, 0, max - 1) === k ? k : i;
  }
  // Ctrl+arrow: to the edge of the data region.
  jumpEdge(dr, dc, extend) {
    const sh = this.sheet, s = this.sel;
    const rg = this.range;
    let r = extend ? (s.ar === rg.r1 ? rg.r2 : rg.r1) : s.r, c = extend ? (s.ac === rg.c1 ? rg.c2 : rg.c1) : s.c;
    const filled = (a, b) => { const x = sh.get(a, b); return x && x.v !== null && x.v !== ''; };
    const used = sh.usedSize();
    const step = () => { r += dr; c += dc; };
    const inside = () => r >= 0 && c >= 0 && r < MAXR && c < MAXC;
    const startFilled = filled(r, c);
    step();
    if (startFilled && inside() && filled(r, c)) {
      while (inside() && filled(r, c)) step();
      r -= dr; c -= dc;
    } else {
      while (inside() && !filled(r, c) && (dr <= 0 || r < used.rows) && (dc <= 0 || c < used.cols)) step();
      if (!inside() || !filled(r, c)) { r = dr > 0 ? MAXR - 1 : dr < 0 ? 0 : r; c = dc > 0 ? MAXC - 1 : dc < 0 ? 0 : c; if (dr > 0 && used.rows && r > used.rows) r = dr > 0 ? MAXR - 1 : r; }
    }
    r = clamp(r, 0, MAXR - 1); c = clamp(c, 0, MAXC - 1);
    if (extend) this.select(r, c, true); else this.select(r, c);
    this.grid.scrollTo(r, c);
  }
  // After Enter/Tab: stay inside a multi-cell selection.
  moveAfterEntry(dr, dc) {
    const rg = this.range, s = this.sel;
    if (this.sel.ranges.length === 1 && (rg.r1 !== rg.r2 || rg.c1 !== rg.c2)) {
      let r = s.r + dr, c = s.c + dc;
      if (dc) { if (c > rg.c2) { c = rg.c1; r++; } if (c < rg.c1) { c = rg.c2; r--; } if (r > rg.r2) r = rg.r1; if (r < rg.r1) r = rg.r2; }
      if (dr) { if (r > rg.r2) { r = rg.r1; c++; } if (r < rg.r1) { r = rg.r2; c--; } if (c > rg.c2) c = rg.c1; if (c < rg.c1) c = rg.c2; }
      this.sel = { ...s, r, c };
      this.selectionChanged();
      this.grid.scrollTo(r, c);
      return;
    }
    if (dc > 0) this._tabStart ??= s.c;
    if (dr && this._tabStart !== undefined) { const c0 = this._tabStart; this._tabStart = undefined; this.select(s.r + dr, c0); this.grid.scrollTo(s.r + dr, c0); return; }
    this.moveBy(dr, dc, false);
  }
  selectAll() { this.setSel([{ r1: 0, c1: 0, r2: MAXR - 1, c2: MAXC - 1 }], this.sel.r, this.sel.c); }
  selectCols() { const rg = this.range; this.setSel([{ r1: 0, c1: rg.c1, r2: MAXR - 1, c2: rg.c2 }], this.sel.r, this.sel.c); }
  selectRows() { const rg = this.range; this.setSel([{ r1: rg.r1, c1: 0, r2: rg.r2, c2: MAXC - 1 }], this.sel.r, this.sel.c); }
  // The block of filled cells around the active cell (Ctrl+A, sort, filter, charts).
  currentRegion(r = this.sel.r, c = this.sel.c) {
    const sh = this.sheet;
    const filled = (a, b) => { if (a < 0 || b < 0) return false; const x = sh.get(a, b); return !!(x && x.v !== null && x.v !== ''); };
    let rg = { r1: r, c1: c, r2: r, c2: c };
    for (let it = 0; it < 50; it++) {
      let grew = false;
      const rowHas = (a) => { for (let b = rg.c1 - 1; b <= rg.c2 + 1; b++) if (filled(a, b)) return true; return false; };
      const colHas = (b) => { for (let a = rg.r1 - 1; a <= rg.r2 + 1; a++) if (filled(a, b)) return true; return false; };
      while (rg.r1 > 0 && rowHas(rg.r1 - 1)) { rg.r1--; grew = true; }
      while (rg.r2 < MAXR - 1 && rowHas(rg.r2 + 1)) { rg.r2++; grew = true; if (rg.r2 - rg.r1 > 1e6) break; }
      while (rg.c1 > 0 && colHas(rg.c1 - 1)) { rg.c1--; grew = true; }
      while (rg.c2 < MAXC - 1 && colHas(rg.c2 + 1)) { rg.c2++; grew = true; }
      if (!grew) break;
    }
    return rg;
  }
  // Selection clipped to the used area (for whole rows/columns).
  clipped(rg) {
    const u = this.sheet.usedSize();
    return { r1: rg.r1, c1: rg.c1, r2: Math.min(rg.r2, Math.max(rg.r1, u.rows - 1)), c2: Math.min(rg.c2, Math.max(rg.c1, u.cols - 1)) };
  }

  // ---- formula bar ----
  rawText(r, c, sheet = this.sheet) {
    const cell = sheet.get(r, c);
    if (!cell) return '';
    if (cell.f != null && !cell.anchor) return '=' + cell.f;
    if (cell.anchor) return '=' + cell.anchor.f;
    const v = cell.v;
    if (v === null) return '';
    if (typeof v === 'number') {
      const nf = this.book.style(cell.s).nf;
      if (nf && isDateFormat(nf)) {
        const hasDate = v >= 1, hasTime = v % 1 !== 0;
        return formatText(v, hasDate && hasTime ? 'm/d/yyyy h:mm:ss' : hasDate ? 'm/d/yyyy' : 'h:mm:ss');
      }
      if (nf && /%/.test(nf)) return numToText(v * 100) + '%';
      return numToText(v);
    }
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    if (isErr(v)) return v.code;
    if (typeof v === 'string' && (/^[=+\-]/.test(v) || parseNumberLike(v))) return "'" + v;
    return v;
  }
  updateFormulaBar() {
    if (!this.fbar) return;
    const rg = this.range, s = this.sel;
    this.fbar.name.value = this.ce.active ? this.fbar.name.value : (rg.r1 === rg.r2 && rg.c1 === rg.c2) || this.sheet.mergeAt(s.r, s.c) && sameMerge(this.sheet, rg) ? this.nameAt(s.r, s.c) : rangeName(rg.r1, rg.c1, rg.r2, rg.c2);
    if (!this.ce.active) {
      const t = this.rawText(s.r, s.c);
      this.fbar.input.value = t;
      this.fbar.mirror.textContent = t + '​';
      const cell = this.sheet.get(s.r, s.c);
      this.fbar.spillNote.hidden = !(cell && cell.anchor);
    }
  }
  nameAt(r, c) {
    for (const n of this.book.names.values()) {
      if (!n.ast || n.ast.t !== 'ref') continue;
      const t = n.ast.ref;
      const sh = t.sheet ? this.book.sheetByName(t.sheet) : null;
      if (sh === this.sheet && t.r1 === r && t.c1 === c && t.r2 === r && t.c2 === c) return n.name;
    }
    return cellName(r, c);
  }
  // Name box: go to a reference or a name, or define a name for the selection.
  goTo(text) {
    text = text.trim();
    if (!text) return;
    let sheet = this.sheet, ref = text;
    const bang = text.lastIndexOf('!');
    if (bang > 0) { sheet = this.book.sheetByName(text.slice(0, bang).replace(/^'|'$/g, '').replace(/''/g, "'")); ref = text.slice(bang + 1); }
    let rg = sheet && parseRange(ref);
    if (!rg) {
      const n = this.book.nameLookup(text, this.sheet);
      if (n && n.ast && n.ast.t === 'ref') { const t = n.ast.ref; sheet = t.sheet ? this.book.sheetByName(t.sheet) : this.sheet; rg = norm(t); }
    }
    if (rg && sheet) {
      if (sheet !== this.sheet) this.showSheet(sheet);
      this.setSel([rg], rg.r1, rg.c1);
      this.grid.scrollTo(rg.r1, rg.c1);
      this.focusGrid();
      return;
    }
    if (/^[A-Za-z_\\][\w.]*$/.test(text) && !parseCell(text)) {
      const r = this.range;
      this.defineName(text, quoteSheet(this.sheet.name) + '!' + absRange(r));
      toast(`Named “${text}”.`);
      this.focusGrid();
      return;
    }
    toast('That is not a cell, a range or a name. Type something like B4, A1:C10 or a name.', 'warn');
  }
  defineName(name, text, sheetId = null) {
    const list = [...this.book.names.values()].map((n) => ({ name: n.name, text: n.text, sheet: n.sheetId, comment: n.comment }));
    const i = list.findIndex((n) => n.name.toUpperCase() === name.toUpperCase() && (n.sheet || null) === sheetId);
    if (i >= 0) list[i].text = text; else list.push({ name, text, sheet: sheetId });
    this.tx('Define name', () => this.book.setProp(null, 'names', list));
  }

  // ---- transactions ----
  tx(label, fn, structural) {
    const b = this.book;
    b.begin(label);
    b.tx.sel = { ...this.sel, sheet: this.sheet.id };
    try { fn(); } catch (e) { console.error(e); b.commit(); toast('That did not work: ' + (e.message || e), 'error'); return; }
    b.commit({ sel: { ...this.sel, sheet: this.sheet.id } });
  }
  undo() {
    if (this.ce.active) return;
    const e = this.book.undo();
    if (!e) return;
    this.restoreSel(e.sel);
    toast('Undo ' + (e.label || ''), 'info', 1200);
  }
  redo() {
    if (this.ce.active) return;
    const e = this.book.redo();
    if (!e) return;
    this.restoreSel(e.sel);
  }
  restoreSel(sel) {
    if (!sel) return;
    const sh = this.book.sheetById(sel.sheet);
    if (sh && sh !== this.sheet) this.showSheet(sh);
    this.setSel(sel.ranges, sel.r, sel.c, sel.ar, sel.ac);
    this.grid.scrollTo(sel.r, sel.c);
  }

  // ---- entering values ----
  enter(sheet, r, c, text, opts = {}) {
    const book = this.book;
    const cell = sheet.get(r, c);
    const old = cell && !cell.anchor ? snap(cell) : { v: null, f: null, s: cell ? cell.s : 0, n: null };
    const e = Book.entry(text);
    if (e.f != null) e.f = closeFormula(e.f);
    if (e.f != null) {
      try { parse(e.f); } catch (err) {
        dialog({ title: 'There is a problem with this formula', body: h('p', err.message + ' Check the parentheses, commas and quotes, or start the entry with an apostrophe (\') to keep it as text.'), actions: [{ label: 'Edit formula', primary: true }] });
        return false;
      }
    }
    // Data validation.
    const dv = sheet.dv.find((d) => d.ranges.some((g) => r >= g.r1 && r <= g.r2 && c >= g.c1 && c <= g.c2));
    if (dv && e.f == null) {
      const ok = validate(this, dv, e.v, sheet, r, c);
      if (!ok) {
        const msg = dv.errorMsg || 'This value does not match the rules set for this cell.';
        if ((dv.errorStyle || 'stop') === 'stop') {
          dialog({ title: dv.errorTitle || 'Value not allowed', body: h('p', msg), actions: [{ label: 'Try again', primary: true }] });
          return false;
        }
        toast(msg, 'warn');
      }
    }
    let s = old.s;
    if (e.fmt) {
      const nf = book.style(s).nf;
      if (!nf || nf === 'General') s = book.withStyle(s, { nf: e.fmt });
    }
    const data = { ...old, v: e.f != null ? null : e.v, f: e.f ?? null, s };
    this.tx('Typing', () => {
      if (opts.fillSelection) {
        for (const rg of this.sel.ranges) {
          const g = this.clipped(rg);
          for (let i = g.r1; i <= g.r2; i++) for (let j = g.c1; j <= g.c2; j++) {
            const ex = sheet.get(i, j);
            const d = { ...data, s: ex && !ex.anchor ? (e.fmt ? s : ex.s) : s, n: ex ? ex.n : null };
            if (d.f != null) d.f = shiftFormula(e.f, i - r, j - c);
            book.setCell(sheet, i, j, d);
          }
        }
      } else book.setCell(sheet, r, c, data);
      if (this.autoTyping) this.autoTyping(sheet, r, c, text);
    });
    return true;
  }

  // Start editing on a key press or F2.
  startEdit(text, mode = 'enter') {
    if (this.readOnly) return;
    const s = this.sel;
    const cell = this.sheet.get(s.r, s.c);
    if (cell && cell.anchor && text === null) { this.select(cell.anchor.r, cell.anchor.c); }
    this.grid.scrollTo(s.r, s.c);
    this.ce.start(text ?? this.rawText(this.sel.r, this.sel.c), mode);
  }

  // ---- keyboard ----
  bindKeys() {
    const k = this.keysink;
    k.addEventListener('keydown', (e) => this.onKey(e));
    k.addEventListener('input', () => {
      if (k.value && !this.ce.active && !this._composing) { const t = k.value; k.value = ''; this.startEdit(t, 'enter'); }
    });
    k.addEventListener('compositionstart', () => { this._composing = true; this.startEdit('', 'enter'); });
    k.addEventListener('compositionend', () => { this._composing = false; });
    document.addEventListener('copy', (e) => this.onCopy(e, false));
    document.addEventListener('cut', (e) => this.onCopy(e, true));
    document.addEventListener('paste', (e) => this.onPaste(e));
    this._docKey = (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); this.saveNow(); }
      if (mod && e.key.toLowerCase() === 'f' && !e.shiftKey) { e.preventDefault(); this.parts.features.find(this, false); }
      if (mod && e.key.toLowerCase() === 'h' && !isMac) { e.preventDefault(); this.parts.features.find(this, true); }
      if (mod && e.key.toLowerCase() === 'p') { e.preventDefault(); this.parts.features.print(this); }
    };
    document.addEventListener('keydown', this._docKey);
  }
  isGridFocus() { return document.activeElement === this.keysink; }

  onKey(e) {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const key = e.key;
    const sh = e.shiftKey;
    const sel = this.sel;
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    if (this.ce.active) return;
    switch (key) {
      case 'ArrowUp': case 'ArrowDown': case 'ArrowLeft': case 'ArrowRight': {
        handled();
        const dr = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0, dc = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
        if (e.altKey && key === 'ArrowDown') { this.showListDropdown(); return; }
        if (mod) this.jumpEdge(dr, dc, sh); else this.moveBy(dr, dc, sh);
        return;
      }
      case 'Tab': handled(); this.moveAfterEntry(0, sh ? -1 : 1); return;
      case 'Enter': handled(); if (mod || e.altKey) { this.startEdit(null, 'edit'); return; } this.moveAfterEntry(sh ? -1 : 1, 0); return;
      case 'Home': handled(); if (mod) { this.select(0, 0, sh); this.grid.scrollTo(0, 0); } else { this.select(sel.r, 0, sh); this.grid.scrollTo(sel.r, 0); } return;
      case 'End': { handled(); const u = this.sheet.usedSize(); if (mod) { this.select(Math.max(0, u.rows - 1), Math.max(0, u.cols - 1), sh); this.grid.scrollTo(u.rows - 1, u.cols - 1); } else this.jumpEdge(0, 1, sh); return; }
      case 'PageDown': case 'PageUp': {
        handled();
        if (e.altKey && !mod) { const i = this.visibleSheets().indexOf(this.sheet); const list = this.visibleSheets(); const n = list[i + (key === 'PageDown' ? 1 : -1)]; if (n) this.showSheet(n); return; }
        if (mod) { const list = this.visibleSheets(), i = list.indexOf(this.sheet); const n = list[i + (key === 'PageDown' ? 1 : -1)]; if (n) this.showSheet(n); return; }
        const d = this.grid.pageRows() * (key === 'PageDown' ? 1 : -1);
        const r = clamp(sel.r + d, 0, MAXR - 1);
        this.grid.scroller.scrollTop += d * this.sheet.defH * this.zoom;
        this.select(r, sel.c, sh);
        return;
      }
      case 'F2': handled(); if (sh) this.parts.features.note(this); else this.startEdit(null, 'edit'); return;
      case 'F4': handled(); this.repeat && this.repeat(); return;
      case 'Delete': case 'Backspace': handled(); if (mod && key === 'Backspace') { this.grid.scrollTo(sel.r, sel.c); return; } this.clearContents(); return;
      case 'Escape': handled(); this.copyRange = null; this.painter = null; this.grid.render(); return;
      case ' ':
        if (mod && !sh) { handled(); this.selectCols(); return; }
        if (sh && !mod) { handled(); this.selectRows(); return; }
        break;
      case 'ContextMenu': handled(); { const rc = this.grid.cellRect(sel.r, sel.c); const hr = this.host.getBoundingClientRect(); this.cellMenu(hr.left + rc.x + rc.w / 2, hr.top + rc.y + rc.h / 2); } return;
    }
    if (mod) {
      const k = key.toLowerCase();
      const map = {
        z: () => (sh ? this.redo() : this.undo()), y: () => this.redo(), a: () => this.selectAll(),
        b: () => this.toggle('b'), i: () => this.toggle('i'), u: () => this.toggle('u'), 5: () => this.toggle('st'),
        d: () => this.fillDir('down'), r: () => this.fillDir('right'), 1: () => this.toggleInspector(true),
        ';': () => this.insertNow(sh), ':': () => this.insertNow(true), '`': () => this.toggleFormulas(),
        9: () => this.hide('r', !sh), 0: () => this.hide('c', !sh), '-': () => this.deleteCells(), '=': () => (sh ? this.insertCells() : null), '+': () => this.insertCells(),
        l: () => (sh ? this.parts.features.toggleFilter(this) : null), k: () => null,
        '$': () => this.setFormat('"$"#,##0.00'), '%': () => this.setFormat('0%'), '#': () => this.setFormat('d-mmm-yy'), '!': () => this.setFormat('#,##0.00'), '~': () => this.setFormat('General'), '@': () => this.setFormat('h:mm AM/PM'), '^': () => this.setFormat('0.00E+00'),
        '&': () => this.border('outer'), '_': () => this.border('none'),
      };
      if (e.altKey && k === 'v') { handled(); this.parts.features.pasteSpecial(this); return; }
      if (e.shiftKey && k === 'v') { return; } // paste values via the paste event
      const fn = map[sh && /^\d$/.test(e.code?.slice(-1) || '') && e.code.startsWith('Digit') ? { 4: '$', 5: '%', 3: '#', 1: '!', 2: '@', 6: '^', 7: '&' }[e.code.slice(-1)] || key : key] || map[k];
      if (fn) { handled(); fn(); return; }
      return;
    }
    if (e.altKey && key === '=') { handled(); this.autoSum('SUM'); return; }
    if (e.altKey) return;
    // Printable characters begin editing (the input event does it, so IME
    // and dead keys work).
  }
  visibleSheets() { return this.book.sheets.filter((s) => !s.hidden); }

  // ---- pointer from the grid ----
  onPointerDown(hit, e) {
    if (this.ce.active) {
      if (this.ce.canPoint() && (hit.area === 'cell' || hit.area === 'colhead' || hit.area === 'rowhead')) {
        this.pointing = true;
        const r0 = hit.area === 'colhead' ? 0 : hit.r, c0 = hit.area === 'rowhead' ? 0 : hit.c;
        const r1 = hit.area === 'colhead' ? MAXR - 1 : hit.r, c1 = hit.area === 'rowhead' ? MAXC - 1 : hit.c;
        if (e.shiftKey && this.ce.pointRef) this.ce.insertRef(this.ce.pointRef.r0, this.ce.pointRef.c0, hit.r, hit.c, this.sheet);
        else this.ce.insertRef(r0, c0, r1, c1, this.sheet);
        return {
          move: (h2) => { if (h2.area === 'cell' || h2.area === 'colhead' || h2.area === 'rowhead') this.ce.insertRef(r0, c0, hit.area === 'colhead' ? MAXR - 1 : h2.r, hit.area === 'rowhead' ? MAXC - 1 : h2.c, this.sheet); },
          end: () => { this.pointing = false; this.ce.el.focus({ preventScroll: true }); },
        };
      }
      if (!this.ce.commit()) return null;
    }
    closeMenus();
    const sh = this.sheet;
    if (this.painter && hit.area === 'cell') {
      return { move: (h2) => this.select(h2.r, h2.c, true), end: () => this.applyPainter() };
    }
    switch (hit.area) {
      case 'corner': this.selectAll(); return null;
      case 'filter': this.parts.features.filterMenu(this, hit.c); return null;
      case 'colhead':
        if (hit.edge !== undefined) return this.resizeDrag('c', hit.edge, hit.x);
        {
          const add = isMac ? e.metaKey : e.ctrlKey;
          const anchor = e.shiftKey ? this.sel.ac : hit.c;
          const mk = (c) => ({ r1: 0, c1: Math.min(anchor, c), r2: MAXR - 1, c2: Math.max(anchor, c) });
          const base = add ? this.sel.ranges : [];
          this.setSel(base.concat([mk(hit.c)]), this.grid.visibleRows ? Math.max(sh.frozen.r, this.grid.visibleRows[0]) : 0, anchor, 0, anchor);
          this.sel.r = this.grid.visibleRows[0]; this.sel.c = anchor;
          return { move: (h2) => { this.sel.ranges[this.sel.ranges.length - 1] = mk(h2.c); this.selectionChanged(); }, scrollY: false };
        }
      case 'rowhead':
        if (hit.edge !== undefined) return this.resizeDrag('r', hit.edge, hit.y);
        {
          const add = isMac ? e.metaKey : e.ctrlKey;
          const anchor = e.shiftKey ? this.sel.ar : hit.r;
          const mk = (r) => ({ r1: Math.min(anchor, r), c1: 0, r2: Math.max(anchor, r), c2: MAXC - 1 });
          const base = add ? this.sel.ranges : [];
          this.setSel(base.concat([mk(hit.r)]), anchor, this.grid.visibleCols ? this.grid.visibleCols[0] : 0, anchor, 0);
          return { move: (h2) => { this.sel.ranges[this.sel.ranges.length - 1] = mk(h2.r); this.selectionChanged(); }, scrollX: false };
        }
      case 'fill': return this.fillDrag();
      case 'move': return this.moveDrag(hit, e);
      default: {
        if (e.shiftKey) this.select(hit.r, hit.c, true);
        else this.select(hit.r, hit.c, false, isMac ? e.metaKey : e.ctrlKey);
        // List validation arrow.
        if (this.listArrowHit && this.listArrowHit(hit)) { this.showListDropdown(); return null; }
        return {
          move: (h2) => { if (h2.area === 'cell' || h2.area === 'move' || h2.area === 'fill') this.select(h2.r, h2.c, true); },
          end: () => this.focusGrid(),
        };
      }
    }
  }
  onDoubleClick(hit) {
    if (hit.area === 'cell' || hit.area === 'move') { this.select(hit.r, hit.c); this.startEdit(null, 'edit'); }
    else if (hit.area === 'colhead' && hit.edge !== undefined) this.autofit('c', this.colsForEdge(hit.edge));
    else if (hit.area === 'rowhead' && hit.edge !== undefined) this.autofit('r', [hit.edge]);
    else if (hit.area === 'fill') this.fillDoubleClick();
  }
  onContext(hit, e) {
    if (this.ce.active) this.ce.commit();
    const inSel = this.sel.ranges.some((g) => hit.r >= g.r1 && hit.r <= g.r2 && hit.c >= g.c1 && hit.c <= g.c2);
    if (hit.area === 'colhead') { if (!inSel) this.onPointerDown({ ...hit, edge: undefined }, { shiftKey: false }); this.colMenu(e.clientX, e.clientY); return; }
    if (hit.area === 'rowhead') { if (!inSel) this.onPointerDown({ ...hit, edge: undefined }, { shiftKey: false }); this.rowMenu(e.clientX, e.clientY); return; }
    if (hit.area === 'cell' || hit.area === 'move' || hit.area === 'fill') { if (!inSel) this.select(hit.r, hit.c); this.cellMenu(e.clientX, e.clientY); }
  }
  onHover(hit, e) {
    const tip = this.noteTip;
    if (!hit || hit.area !== 'cell' || this.ce.active) { tip.hidden = true; return; }
    const cell = this.sheet.get(hit.r, hit.c);
    if (cell && cell.n) {
      const rc = this.grid.cellRect(hit.r, hit.c), hr = this.gridHost.getBoundingClientRect();
      tip.textContent = cell.n;
      tip.hidden = false;
      tip.style.left = Math.min(innerWidth - 260, hr.left + rc.x + rc.w + 6) + 'px';
      tip.style.top = hr.top + rc.y + 'px';
    } else tip.hidden = true;
  }
  get host() { return this.gridHost; }

  colsForEdge(c) {
    const s = this.range;
    if (s.r1 === 0 && s.r2 >= MAXR - 1 && c >= s.c1 && c <= s.c2) { const out = []; for (let k = s.c1; k <= s.c2; k++) out.push(k); return out; }
    return [c];
  }

  resizeDrag(axis, idx, start) {
    const sh = this.sheet, z = this.zoom;
    const size0 = axis === 'c' ? sh.colWidth(idx) : sh.rowHeight(idx);
    const guide = h('div.resize-guide.' + axis);
    this.gridHost.append(guide);
    const pos = (v) => { if (axis === 'c') guide.style.left = v + 'px'; else guide.style.top = v + 'px'; };
    const base = axis === 'c' ? this.grid.cellRect(0, idx).x : this.grid.cellRect(idx, 0).y;
    pos(base + size0 * z);
    let size = size0;
    return {
      scrollX: false, scrollY: false,
      move: (hit) => { const p = axis === 'c' ? hit.x : hit.y; size = Math.max(axis === 'c' ? 8 : 6, Math.round((p - base) / z)); pos(base + size * z); },
      end: () => {
        guide.remove();
        if (size === size0) return;
        const list = axis === 'c' ? this.colsForEdge(idx) : this.rowsForEdge(idx);
        this.setSize(axis, list, size);
      },
    };
  }
  rowsForEdge(r) {
    const s = this.range;
    if (s.c1 === 0 && s.c2 >= MAXC - 1 && r >= s.r1 && r <= s.r2) { const out = []; for (let k = s.r1; k <= Math.min(s.r2, s.r1 + 5000); k++) out.push(k); return out; }
    return [r];
  }
  setSize(axis, list, size) {
    const sh = this.sheet;
    this.tx(axis === 'c' ? 'Column width' : 'Row height', () => {
      const key = axis === 'c' ? 'colW' : 'rowH';
      const m = Object.fromEntries(sh[key]);
      for (const i of list) m[i] = size;
      this.book.setProp(sh, key, m);
      const hid = axis === 'c' ? 'hiddenCols' : 'hiddenRows';
      if (list.some((i) => sh[hid].has(i))) this.book.setProp(sh, hid, [...sh[hid]].filter((i) => !list.includes(i)));
    });
  }
  autofit(axis, list) {
    const sh = this.sheet, book = this.book, ctx = this.grid.ctx;
    const u = sh.usedSize();
    this.tx('Autofit', () => {
      if (axis === 'c') {
        const m = Object.fromEntries(sh.colW);
        for (const c of list) {
          let w = 0, n = 0;
          sh.each(0, c, Math.min(u.rows, 20000), c, (cell, r) => {
            if (n++ > 20000 || sh.mergeAt(r, c)) return;
            const d = display(book, cell);
            if (!d.text) return;
            const st = book.style(cell.s);
            ctx.font = fontOf(st, 1);
            const tw = Math.max(...d.text.split('\n').map((t) => ctx.measureText(t).width)) + 12 + (sh.filter && r === sh.filter.r1 ? 18 : 0);
            if (tw > w) w = tw;
          });
          if (w) m[c] = Math.min(600, Math.ceil(w)); else delete m[c];
        }
        book.setProp(sh, 'colW', m);
      } else {
        const m = Object.fromEntries(sh.rowH);
        for (const r of list) {
          let hgt = sh.defH;
          sh.each(r, 0, r, Math.min(u.cols, 500), (cell, rr, c) => {
            const st = book.style(cell.s);
            const lines = st.w ? Math.ceil((ctx.measureText(display(book, cell).text).width + 8) / Math.max(10, sh.colWidth(c) - 6)) : display(book, cell).text.split('\n').length;
            hgt = Math.max(hgt, Math.ceil(lines * (st.fs || 11) * 1.3 * 1.25 + 6));
          });
          if (hgt === sh.defH) delete m[r]; else m[r] = hgt;
        }
        book.setProp(sh, 'rowH', m);
      }
    });
  }

  // ---- fill handle ----
  fillDrag() {
    const src = { ...this.range };
    let target = null;
    return {
      move: (hit) => {
        const { r, c } = hit;
        const dDown = r - src.r2, dUp = src.r1 - r, dRight = c - src.c2, dLeft = src.c1 - c;
        const best = Math.max(dDown, dUp, dRight, dLeft);
        if (best <= 0) { target = null; this.fillPreview = null; }
        else if (best === dDown) target = { ...src, r2: r, dir: 'down' };
        else if (best === dUp) target = { ...src, r1: r, dir: 'up' };
        else if (best === dRight) target = { ...src, c2: c, dir: 'right' };
        else target = { ...src, c1: c, dir: 'left' };
        this.fillPreview = target;
        this.grid.render();
      },
      end: (hit, e) => {
        this.fillPreview = null;
        if (target) this.fillTo(src, target, e && (e.altKey || e.ctrlKey));
        this.grid.render();
      },
    };
  }
  fillDoubleClick() {
    const src = this.range, sh = this.sheet;
    // Down as far as the neighbouring column has data.
    const col = src.c1 > 0 && sh.get(src.r2 + 1, src.c1 - 1) ? src.c1 - 1 : src.c2 + 1;
    let r = src.r2;
    while (r + 1 < MAXR && sh.get(r + 1, col) && sh.get(r + 1, col).v !== null) r++;
    if (r > src.r2) this.fillTo(src, { ...src, r2: r, dir: 'down' }, false);
  }
  fillDir(dir) {
    const rg = this.range;
    if (dir === 'down') { if (rg.r1 === rg.r2) { if (rg.r1 === 0) return; this.fillTo({ ...rg, r1: rg.r1 - 1, r2: rg.r1 - 1 }, { ...rg, r1: rg.r1 - 1, dir: 'down' }, true); } else this.fillTo({ ...rg, r2: rg.r1 }, { ...rg, dir: 'down' }, true); }
    else { if (rg.c1 === rg.c2) { if (rg.c1 === 0) return; this.fillTo({ ...rg, c1: rg.c1 - 1, c2: rg.c1 - 1 }, { ...rg, c1: rg.c1 - 1, dir: 'right' }, true); } else this.fillTo({ ...rg, c2: rg.c1 }, { ...rg, dir: 'right' }, true); }
  }
  fillTo(src, tgt, copyOnly) {
    const sh = this.sheet, book = this.book;
    const vertical = tgt.dir === 'down' || tgt.dir === 'up';
    const back = tgt.dir === 'up' || tgt.dir === 'left';
    this.tx('Fill', () => {
      const lines = vertical ? [src.c1, src.c2] : [src.r1, src.r2];
      for (let k = lines[0]; k <= lines[1]; k++) {
        const cells = [];
        if (vertical) for (let r = src.r1; r <= src.r2; r++) { const x = sh.get(r, k); cells.push(x && !x.anchor ? snap(x) : null); }
        else for (let c = src.c1; c <= src.c2; c++) { const x = sh.get(k, c); cells.push(x && !x.anchor ? snap(x) : null); }
        const n = cells.length;
        const gen = series(cells, book, copyOnly, back);
        const count = vertical ? tgt.r2 - tgt.r1 + 1 - n : tgt.c2 - tgt.c1 + 1 - n;
        for (let i = 0; i < count; i++) {
          const dist = i + 1;
          const pos = back ? (vertical ? src.r1 - dist : src.c1 - dist) : (vertical ? src.r2 + dist : src.c2 + dist);
          const patIdx = back ? ((n - 1 - (i % n)) + n) % n : i % n;
          const patPos = (vertical ? src.r1 : src.c1) + patIdx;
          const d = pos - patPos;
          const data = gen(back ? patIdx : i, dist, vertical ? d : 0, vertical ? 0 : d);
          if (vertical) book.setCell(sh, pos, k, data); else book.setCell(sh, k, pos, data);
        }
      }
      this.setSel([{ r1: tgt.r1, c1: tgt.c1, r2: tgt.r2, c2: tgt.c2 }], this.sel.r, this.sel.c);
    });
  }

  // Drag the selection border to move cells (Alt/Ctrl copies).
  moveDrag(hit, e) {
    const src = { ...this.range };
    const off = { r: hit.r - src.r1, c: hit.c - src.c1 };
    let dest = null;
    return {
      move: (h2) => {
        const r1 = clamp(h2.r - off.r, 0, MAXR - 1 - (src.r2 - src.r1)), c1 = clamp(h2.c - off.c, 0, MAXC - 1 - (src.c2 - src.c1));
        dest = { r1, c1, r2: r1 + src.r2 - src.r1, c2: c1 + src.c2 - src.c1 };
        this.fillPreview = dest; this.grid.render();
      },
      end: (h2, ev) => {
        this.fillPreview = null;
        if (!dest || (dest.r1 === src.r1 && dest.c1 === src.c1)) { this.grid.render(); return; }
        const copy = ev && (ev.altKey || (isMac ? false : ev.ctrlKey));
        this.moveCells(this.sheet, src, this.sheet, dest, copy);
      },
    };
  }

  // Moves (cut/paste, drag) cells; formulas elsewhere that pointed at the
  // moved cells follow them.
  moveCells(fromSheet, src, toSheet, dest, copy = false) {
    const book = this.book;
    const rows = grab(fromSheet, src);
    const dr = dest.r1 - src.r1, dc = dest.c1 - src.c1;
    this.tx(copy ? 'Copy' : 'Move', () => {
      if (!copy) {
        for (let r = src.r1; r <= src.r2; r++) for (let c = src.c1; c <= src.c2; c++) book.setCell(fromSheet, r, c, null);
      }
      rows.forEach((row, i) => row.forEach((x, j) => {
        let d = x && !x.spilled ? { ...x } : null;
        if (d && d.f != null && copy) d.f = shiftFormula(d.f, dr, dc);
        book.setCell(toSheet, dest.r1 + i, dest.c1 + j, d);
      }));
      if (!copy) {
        // References into the moved block follow it.
        const name = fromSheet.name.toLowerCase();
        book.rewriteFormulas((text, sh) => rewriteRefs(text, (t) => {
          const on = t.sheet == null ? sh === fromSheet : t.sheet.toLowerCase() === name;
          if (!on || t.kind !== 'cell' && t.kind !== 'range') return undefined;
          const r1 = Math.min(t.r1, t.r2), r2 = Math.max(t.r1, t.r2), c1 = Math.min(t.c1, t.c2), c2 = Math.max(t.c1, t.c2);
          if (r1 < src.r1 || r2 > src.r2 || c1 < src.c1 || c2 > src.c2) return undefined;
          const n = { ...t, r1: t.r1 + dr, r2: t.r2 + dr, c1: t.c1 + dc, c2: t.c2 + dc };
          if (toSheet !== fromSheet || (t.sheet != null)) n.sheet = toSheet === sh && t.sheet == null ? null : toSheet.name;
          return n;
        }));
      }
      if (toSheet !== this.sheet) this.showSheet(toSheet);
      this.setSel([dest], dest.r1, dest.c1);
    });
  }

  // ---- clipboard ----
  onCopy(e, cut) {
    if (!this.isGridFocus()) return;
    if (this.sel.ranges.length > 1) { toast('That command cannot be used on several ranges at once.', 'warn'); e.preventDefault(); return; }
    const rg = this.clipped(this.range);
    const data = toClipboard(this.book, this.sheet, rg);
    e.clipboardData.setData('text/plain', data.tsv);
    e.clipboardData.setData('text/html', data.html);
    e.preventDefault();
    clip = { book: this.book, sheet: this.sheet, range: rg, rows: data.rows, cut, tsv: data.tsv };
    this.copyRange = { sheet: this.sheet, ...rg };
    this.animateMarquee();
  }
  animateMarquee() {
    const step = () => { if (!this.copyRange) return; this.grid.render(); setTimeout(() => requestAnimationFrame(step), 90); };
    step();
  }
  onPaste(e) {
    if (!this.isGridFocus()) return;
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain');
    const html = e.clipboardData.getData('text/html');
    this.lastPaste = { text, html };
    this.paste({ text, html });
  }
  // Pastes into the selection. mode: all | values | formats | formulas; transpose.
  paste({ text, html }, mode = 'all', transpose = false, skipBlanks = false) {
    const sh = this.sheet, book = this.book;
    const at = { r: this.range.r1, c: this.range.c1 };
    const internal = clip && clip.book === book && (text == null || norm2(text) === norm2(clip.tsv));
    let rows;
    if (internal) {
      rows = clip.rows.map((row) => row.map((x) => (x ? { ...x } : null)));
      if (clip.cut && mode === 'all' && !transpose) {
        const src = clip.range;
        const dest = { r1: at.r, c1: at.c, r2: at.r + src.r2 - src.r1, c2: at.c + src.c2 - src.c1 };
        this.moveCells(clip.sheet, src, sh, dest, false);
        clip = null; this.copyRange = null;
        return;
      }
      const dr = at.r - clip.range.r1, dc = at.c - clip.range.c1;
      rows = rows.map((row, i) => row.map((x, j) => {
        if (!x) return null;
        if (x.spilled) return { v: x.v, f: null, s: 0, n: null };
        if (x.f != null) x.f = shiftFormula(x.f, transpose ? at.r + j - (clip.range.r1 + i) : dr, transpose ? at.c + i - (clip.range.c1 + j) : dc);
        if (x.s && clip.book !== book) x.s = 0;
        return x;
      }));
    } else {
      const parsed = html ? parseHTML(html) : null;
      if (parsed && parsed.length) {
        rows = parsed.map((row) => row.map((x) => {
          if (!x) return null;
          let st = { ...x.style };
          if (x.fmt && !st.nf) st.nf = x.fmt;
          return { v: x.f ? null : x.v === '' ? null : x.v, f: x.f || null, s: Object.keys(st).length ? book.internStyle(st) : 0, n: null, span: x.cs > 1 || x.rs > 1 ? [x.rs, x.cs] : null };
        }));
      } else if (text) {
        rows = parseTSV(text).map((row) => row.map((t) => {
          if (t === '') return null;
          const e = Book.entry(t);
          return { v: e.f != null ? null : e.v, f: e.f ?? null, s: e.fmt ? book.internStyle({ nf: e.fmt }) : 0, n: null };
        }));
      } else return;
    }
    if (transpose) rows = rows[0].map((_, j) => rows.map((r) => r[j]));
    const H = rows.length, W = Math.max(...rows.map((r) => r.length));
    // Repeat to fill a larger selection that is a multiple of the copy.
    const sel = this.range;
    const reps = (sel.r2 - sel.r1 + 1) % H === 0 && (sel.c2 - sel.c1 + 1) % W === 0 && sel.r2 - sel.r1 + 1 >= H ? [(sel.r2 - sel.r1 + 1) / H, (sel.c2 - sel.c1 + 1) / W] : [1, 1];
    if (at.r + H * reps[0] > MAXR || at.c + W * reps[1] > MAXC) { toast('The pasted cells do not fit on the sheet here.', 'warn'); return; }
    this.tx('Paste', () => {
      for (let a = 0; a < reps[0]; a++) for (let b = 0; b < reps[1]; b++) {
        rows.forEach((row, i) => { for (let j = 0; j < W; j++) {
          const x = row[j];
          const r = at.r + a * H + i, c = at.c + b * W + j;
          if (skipBlanks && !x) continue;
          const ex = sh.get(r, c);
          const exSnap = ex && !ex.anchor ? snap(ex) : { v: null, f: null, s: 0, n: null };
          let d;
          if (mode === 'values') {
            const val = x ? (x.f != null ? (clip?.sheet.get(clip.range.r1 + i, clip.range.c1 + j)?.v ?? null) : x.v) : null;
            d = { ...exSnap, v: val && typeof val === 'object' && val.code ? val : val, f: null };
            if (val && typeof val === 'object' && val.code) d.v = { e: val.code };
          } else if (mode === 'formats') d = { ...exSnap, s: x ? x.s : 0 };
          else if (mode === 'formulas') d = { ...exSnap, v: x ? x.v : null, f: x ? x.f : null };
          else d = x ? { v: x.v, f: x.f, s: x.s, n: x.n } : null;
          book.setCell(sh, r, c, d);
          if (x && x.span && mode === 'all') { const [rs, cs] = x.span; book.setProp(sh, 'merges', sh.merges.concat([{ r1: r, c1: c, r2: r + rs - 1, c2: c + cs - 1 }])); }
        } });
      }
      this.setSel([{ r1: at.r, c1: at.c, r2: at.r + H * reps[0] - 1, c2: at.c + W * reps[1] - 1 }], at.r, at.c);
    });
    if (clip && clip.cut) { clip = null; this.copyRange = null; }
  }
  hasClip() { return !!clip; }
  copyCommand(cut) {
    // Menu items cannot read the clipboard event; use execCommand.
    this.focusGrid();
    if (!document.execCommand(cut ? 'cut' : 'copy')) toast(`Use ${keyLabel(cut ? 'Mod+X' : 'Mod+C')} to ${cut ? 'cut' : 'copy'}.`);
  }
  async pasteCommand(mode = 'all', transpose = false) {
    this.focusGrid();
    if (clip && mode !== 'all' || transpose) { this.paste({ text: null, html: null }, mode, transpose); return; }
    try {
      const text = await navigator.clipboard.readText();
      this.paste({ text, html: '' }, mode, transpose);
    } catch {
      if (clip) this.paste({ text: null, html: null }, mode, transpose);
      else toast(`Use ${keyLabel('Mod+V')} to paste.`);
    }
  }

  // ---- clearing ----
  eachSelected(fn, withEmpty = false) {
    for (const rg of this.sel.ranges) {
      const g = this.clipped(rg);
      if (withEmpty) { for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) fn(r, c, this.sheet.get(r, c)); }
      else this.sheet.each(g.r1, g.c1, g.r2, g.c2, (cell, r, c) => { fn(r, c, cell); });
    }
  }
  clearContents() {
    const book = this.book, sh = this.sheet;
    this.tx('Clear', () => {
      const list = [];
      this.eachSelected((r, c, cell) => { if (!cell.anchor) list.push([r, c, cell]); });
      for (const [r, c, cell] of list) book.setCell(sh, r, c, cell.s || cell.n ? { v: null, f: null, s: cell.s, n: cell.n } : null);
    });
  }
  clearFormats() {
    const book = this.book, sh = this.sheet;
    this.tx('Clear formats', () => {
      const list = [];
      this.eachSelected((r, c, cell) => { if (!cell.anchor && cell.s) list.push([r, c, cell]); });
      for (const [r, c, cell] of list) book.setCell(sh, r, c, { ...snap(cell), s: 0 });
      for (const rg of this.sel.ranges) book.setProp(sh, 'merges', sh.merges.filter((m) => !(m.r1 >= rg.r1 && m.r2 <= rg.r2 && m.c1 >= rg.c1 && m.c2 <= rg.c2)));
    });
  }
  clearAll() {
    const book = this.book, sh = this.sheet;
    this.tx('Clear all', () => {
      const list = [];
      this.eachSelected((r, c, cell) => { if (!cell.anchor) list.push([r, c]); });
      for (const [r, c] of list) book.setCell(sh, r, c, null);
    });
  }

  // ---- styles ----
  activeStyle() { const c = this.sheet.get(this.sel.r, this.sel.c); return this.book.style(c && !c.anchor ? c.s : c && c.anchor ? c.anchor.s : 0); }
  applyStyle(patch, label = 'Format') {
    const book = this.book, sh = this.sheet;
    this.tx(label, () => {
      this.eachSelected((r, c, cell) => {
        if (cell && cell.anchor) return;
        const s = book.withStyle(cell ? cell.s : 0, typeof patch === 'function' ? patch(book.style(cell ? cell.s : 0), r, c) : patch);
        if (cell && s === cell.s) return;
        book.setCell(sh, r, c, cell ? { ...snap(cell), s } : { v: null, f: null, s, n: null });
      }, true);
    });
  }
  toggle(k) {
    const st = this.activeStyle();
    this.applyStyle({ [k]: st[k] ? null : true }, { b: 'Bold', i: 'Italic', u: 'Underline', st: 'Strikethrough' }[k]);
  }
  setFormat(nf) { this.applyStyle({ nf: nf === 'General' ? null : nf }, 'Number format'); }
  decimals(d) {
    const st = this.activeStyle(), cell = this.sheet.get(this.sel.r, this.sel.c);
    const nf = changeDecimals(st.nf || 'General', d, cell ? cell.v : 0);
    this.setFormat(nf);
  }
  // Borders: all, outer, inner, top, bottom, left, right, none, thickOuter, doubleBottom.
  border(kind, style = 'thin', color = null) {
    const spec = style + (color ? ' ' + color : '');
    const rgs = this.sel.ranges.map((g) => this.clipped(g));
    this.applyStyle((st, r, c) => {
      const g = rgs.find((x) => r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2);
      if (!g) return {};
      const top = r === g.r1, bot = r === g.r2, left = c === g.c1, right = c === g.c2;
      switch (kind) {
        case 'none': return { bt: null, bb: null, bl: null, br: null };
        case 'all': return { bt: spec, bb: spec, bl: spec, br: spec };
        case 'outer': return { bt: top ? spec : undefined, bb: bot ? spec : undefined, bl: left ? spec : undefined, br: right ? spec : undefined };
        case 'thickOuter': { const t = 'medium' + (color ? ' ' + color : ''); return { bt: top ? t : undefined, bb: bot ? t : undefined, bl: left ? t : undefined, br: right ? t : undefined }; }
        case 'inner': return { bt: !top ? spec : undefined, bl: !left ? spec : undefined };
        case 'top': return top ? { bt: spec } : {};
        case 'bottom': return bot ? { bb: spec } : {};
        case 'left': return left ? { bl: spec } : {};
        case 'right': return right ? { br: spec } : {};
        case 'doubleBottom': return bot ? { bb: 'double' + (color ? ' ' + color : '') } : {};
        case 'horizontal': return !top ? { bt: spec } : {};
        case 'vertical': return !left ? { bl: spec } : {};
      }
      return {};
    }, 'Borders');
  }
  // Format painter.
  startPainter(sticky = false) {
    const rg = this.range;
    this.painter = { ...rg, sticky, styles: grab(this.sheet, rg).map((row) => row.map((x) => (x ? x.s : 0))) };
    this.grid.render();
    toast('Select the cells to paint the format onto.', 'info', 1800);
  }
  applyPainter() {
    const p = this.painter;
    if (!p) return;
    const H = p.styles.length, W = p.styles[0].length;
    const g = this.range;
    this.applyStyle((st, r, c) => {
      const s = this.book.style(p.styles[(r - g.r1) % H][(c - g.c1) % W]);
      const out = {};
      for (const k of new Set([...Object.keys(st), ...Object.keys(s)])) out[k] = s[k] ?? null;
      return out;
    }, 'Paint format');
    if (!p.sticky) this.painter = null;
    this.grid.render();
  }

  // ---- merges ----
  merge(kind = 'center') {
    const sh = this.sheet, book = this.book;
    const g = this.range;
    if (g.r1 === g.r2 && g.c1 === g.c2) return;
    if ((g.r2 - g.r1 + 1) * (g.c2 - g.c1 + 1) > 100000) { toast('That range is too large to merge.', 'warn'); return; }
    const doIt = () => this.tx('Merge', () => {
      const keep = sh.merges.filter((m) => m.r2 < g.r1 || m.r1 > g.r2 || m.c2 < g.c1 || m.c1 > g.c2);
      const add = [];
      if (kind === 'across') for (let r = g.r1; r <= g.r2; r++) add.push({ r1: r, c1: g.c1, r2: r, c2: g.c2 });
      else add.push({ r1: g.r1, c1: g.c1, r2: g.r2, c2: g.c2 });
      for (const m of add) {
        for (let r = m.r1; r <= m.r2; r++) for (let c = m.c1; c <= m.c2; c++) if (r !== m.r1 || c !== m.c1) { const x = sh.get(r, c); if (x && !x.anchor && (x.v !== null || x.f != null)) book.setCell(sh, r, c, x.s ? { v: null, f: null, s: x.s, n: null } : null); }
      }
      book.setProp(sh, 'merges', keep.concat(add));
      if (kind === 'center') { const x = sh.get(g.r1, g.c1); book.setCell(sh, g.r1, g.c1, { ...(x ? snap(x) : { v: null, f: null, n: null }), s: book.withStyle(x ? x.s : 0, { ha: 'center', va: 'middle' }) }); }
      this.setSel([g], g.r1, g.c1);
    });
    let others = 0;
    sh.each(g.r1, g.c1, g.r2, g.c2, (x, r, c) => { if ((r !== g.r1 || c !== g.c1) && x.v !== null && !x.anchor) others++; });
    if (others && kind !== 'across') confirmDialog('Merge cells?', 'Merging keeps only the upper-left value. The other values in the selection will be removed.', 'Merge').then((ok) => ok && doIt());
    else doIt();
  }
  unmerge() {
    const sh = this.sheet;
    const g = this.range;
    this.tx('Unmerge', () => this.book.setProp(sh, 'merges', sh.merges.filter((m) => m.r2 < g.r1 || m.r1 > g.r2 || m.c2 < g.c1 || m.c1 > g.c2)));
  }

  // ---- rows and columns ----
  insertRows(after = false) { const g = this.range; const n = g.r2 - g.r1 + 1; this.tx('Insert rows', () => this.book.insertRows(this.sheet, after ? g.r2 + 1 : g.r1, Math.min(n, 10000)), true); }
  insertColsCmd(after = false) { const g = this.range; const n = g.c2 - g.c1 + 1; this.tx('Insert columns', () => this.book.insertCols(this.sheet, after ? g.c2 + 1 : g.c1, Math.min(n, 1000)), true); }
  deleteRowsCmd() {
    const g = this.range;
    const ranges = this.sel.ranges.map((x) => [x.r1, Math.min(x.r2, MAXR - 1)]).sort((a, b) => b[0] - a[0]);
    this.tx('Delete rows', () => { for (const [a, b] of ranges) this.book.deleteRows(this.sheet, a, b - a + 1); });
    this.select(g.r1, this.sel.c);
  }
  deleteColsCmd() {
    const g = this.range;
    const ranges = this.sel.ranges.map((x) => [x.c1, Math.min(x.c2, MAXC - 1)]).sort((a, b) => b[0] - a[0]);
    this.tx('Delete columns', () => { for (const [a, b] of ranges) this.book.deleteCols(this.sheet, a, b - a + 1); });
    this.select(this.sel.r, g.c1);
  }
  insertCells() {
    const g = this.range;
    if (g.c1 === 0 && g.c2 >= MAXC - 1) return this.insertRows();
    if (g.r1 === 0 && g.r2 >= MAXR - 1) return this.insertColsCmd();
    menu([{ label: 'Insert rows above', action: () => this.insertRows() }, { label: 'Insert columns to the left', action: () => this.insertColsCmd() }], innerWidth / 2 - 100, innerHeight / 3);
  }
  deleteCells() {
    const g = this.range;
    if (g.c1 === 0 && g.c2 >= MAXC - 1) return this.deleteRowsCmd();
    if (g.r1 === 0 && g.r2 >= MAXR - 1) return this.deleteColsCmd();
    menu([{ label: 'Delete rows', action: () => this.deleteRowsCmd() }, { label: 'Delete columns', action: () => this.deleteColsCmd() }], innerWidth / 2 - 100, innerHeight / 3);
  }
  hide(axis, hide = true) {
    const sh = this.sheet, g = this.range;
    const key = axis === 'r' ? 'hiddenRows' : 'hiddenCols';
    const set = new Set(sh[key]);
    const [a, b] = axis === 'r' ? [g.r1, Math.min(g.r2, g.r1 + 100000)] : [g.c1, g.c2];
    if (hide) for (let i = a; i <= b; i++) set.add(i);
    else for (let i = Math.max(0, a - 1); i <= b + 1; i++) set.delete(i);
    this.tx(hide ? 'Hide' : 'Unhide', () => this.book.setProp(sh, key, [...set]));
  }
  freeze(kind) {
    const s = this.sel, sh = this.sheet;
    let fr;
    if (kind === 'none') fr = { r: 0, c: 0 };
    else if (kind === 'row') fr = { r: 1, c: 0 };
    else if (kind === 'col') fr = { r: 0, c: 1 };
    else if (kind === 'rows') fr = { r: s.r, c: 0 };
    else if (kind === 'cols') fr = { r: 0, c: s.c };
    else fr = { r: s.r, c: s.c };
    this.tx('Freeze', () => this.book.setProp(sh, 'frozen', fr));
    this.grid.scroller.scrollTop = 0; this.grid.scroller.scrollLeft = 0;
  }

  // ---- other commands ----
  autoSum(fn = 'SUM') {
    const sh = this.sheet, g = this.range;
    const numAt = (r, c) => { const x = sh.get(r, c); return x && typeof x.v === 'number'; };
    if (g.r1 === g.r2 && g.c1 === g.c2) {
      // Above, or to the left.
      let r = g.r1 - 1;
      while (r >= 0 && !numAt(r, g.c1)) { if (sh.get(r, g.c1)?.v != null) break; r--; }
      let top = r;
      while (top - 1 >= 0 && numAt(top - 1, g.c1)) top--;
      let ref;
      if (r >= 0 && numAt(r, g.c1)) ref = rangeName(top, g.c1, r, g.c1);
      else {
        let c = g.c1 - 1, left = c;
        while (left - 1 >= 0 && numAt(g.r1, left - 1)) left--;
        if (c >= 0 && numAt(g.r1, c)) ref = rangeName(g.r1, left, g.r1, c);
      }
      this.startEdit('=' + fn + '(' + (ref || '') + ')', 'enter');
      if (ref) { const el = this.ce.input; el.setSelectionRange(fn.length + 2, fn.length + 2 + ref.length); }
      return;
    }
    // Totals under each selected column.
    this.tx('AutoSum', () => {
      for (let c = g.c1; c <= g.c2; c++) {
        let r2 = g.r2;
        if (sh.get(g.r2, c) && sh.get(g.r2, c).v !== null) r2 = g.r2 + 1;
        this.book.setCell(sh, r2, c, { v: null, f: `${fn}(${rangeName(g.r1, c, r2 === g.r2 ? g.r2 - 1 : g.r2, c)})`, s: sh.get(r2, c)?.s || 0, n: null });
      }
    });
  }
  insertNow(time) {
    const d = new Date();
    if (time) this.startEdit(d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }), 'enter');
    else this.startEdit(`${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`, 'enter');
  }
  toggleFormulas() { this.showFormulas = !this.showFormulas; toast(this.showFormulas ? 'Showing formulas is not available; select a cell to see its formula in the formula bar.' : '', 'info', 2000); }
  toggleInspector(on) {
    this.inspectorOn = on ?? !this.inspectorOn;
    this.inspector.el.hidden = !this.inspectorOn;
    localStorageSet('sheets.inspector', this.inspectorOn ? '1' : '0');
    this.inspector.refresh();
    this.toolbar.refresh();
  }
  setZoom(z) {
    z = clamp(Math.round(z * 100) / 100, 0.25, 4);
    if (z === this.zoom) return;
    const L = layout(this.sheet);
    const sx = this.grid.scroller.scrollLeft / this.zoom, sy = this.grid.scroller.scrollTop / this.zoom;
    this.zoom = z;
    this.grid.updateSpacer();
    this.grid.scroller.scrollLeft = sx * z; this.grid.scroller.scrollTop = sy * z;
    this.grid.render(true);
    this.charts.refresh();
    this.tabs.status();
    if (this.ce.active) this.ce.place();
  }
  async saveNow() {
    if (!this.saver) return;
    const ok = await this.saver.flush();
    if (ok) toast('Saved on this UC-1.', 'info', 1400);
  }
  setStatusHint(t) { this.tabs.hint(t); }
  updateBarButtons() { this.fbar.editing(this.ce.active); }
  onScroll() { if (this.ce.active) this.ce.place(); this.charts.scroll(); this.dvTip.hidden = true; this.noteTip.hidden = true; }
  afterRender() { if (this.ce.active) this.ce.place(); }

  // ---- data validation helpers ----
  dvAt(r, c, sheet = this.sheet) { return sheet.dv.find((d) => d.ranges.some((g) => r >= g.r1 && r <= g.r2 && c >= g.c1 && c <= g.c2)); }
  listArrowHit(hit) {
    const dv = this.dvAt(hit.r, hit.c);
    if (!dv || dv.type !== 'list' || dv.dropdown === false) return false;
    const rc = this.grid.cellRect(hit.r, hit.c);
    return hit.x > rc.x + rc.w - 20 && hit.r === this.sel.r && hit.c === this.sel.c;
  }
  showListDropdown() {
    const s = this.sel, dv = this.dvAt(s.r, s.c);
    if (!dv || dv.type !== 'list') return;
    const items = listItems(this, dv);
    const rc = this.grid.cellRect(s.r, s.c), hr = this.gridHost.getBoundingClientRect();
    menu(items.slice(0, 500).map((t) => ({ label: String(t), action: () => this.enter(this.sheet, s.r, s.c, String(t)) })), hr.left + rc.x, hr.top + rc.y + rc.h + 2);
  }
  showValidationTip() {
    const tip = this.dvTip;
    const s = this.sel, dv = this.dvAt(s.r, s.c);
    if (!dv || (!dv.inputMsg && !(dv.type === 'list' && dv.dropdown !== false))) { tip.hidden = true; this.listArrow = null; return; }
    const rc = this.grid.cellRect(s.r, s.c);
    if (dv.type === 'list' && dv.dropdown !== false) this.listArrow = { r: s.r, c: s.c };
    if (dv.inputMsg) {
      tip.replaceChildren(...[dv.inputTitle ? h('b', dv.inputTitle) : null, h('div', dv.inputMsg)].filter(Boolean));
      tip.hidden = false;
      tip.style.left = Math.min(this.grid.w - 220, rc.x + 10) + 'px';
      tip.style.top = rc.y + rc.h + 6 + 'px';
    } else tip.hidden = true;
  }

  // ---- context menus ----
  cellMenu(x, y) {
    const cell = this.sheet.get(this.sel.r, this.sel.c);
    const F = this.parts.features;
    menu([
      { label: 'Cut', key: 'Mod+X', action: () => this.copyCommand(true) },
      { label: 'Copy', key: 'Mod+C', action: () => this.copyCommand(false) },
      { label: 'Paste', key: 'Mod+V', action: () => this.pasteCommand() },
      { label: 'Paste special…', key: 'Mod+Alt+V', action: () => F.pasteSpecial(this) },
      '-',
      { label: 'Insert rows above', action: () => this.insertRows() },
      { label: 'Insert columns left', action: () => this.insertColsCmd() },
      { label: 'Delete rows', action: () => this.deleteRowsCmd() },
      { label: 'Delete columns', action: () => this.deleteColsCmd() },
      '-',
      { label: 'Clear contents', key: 'Delete', action: () => this.clearContents() },
      { label: 'Clear formats', action: () => this.clearFormats() },
      '-',
      { label: 'Sort ascending', action: () => F.quickSort(this, 1) },
      { label: 'Sort descending', action: () => F.quickSort(this, -1) },
      { label: 'Filter by this value', action: () => F.filterByValue(this) },
      '-',
      { label: cell && cell.n ? 'Edit note' : 'Add note', key: 'Shift+F2', action: () => F.note(this) },
      cell && cell.n ? { label: 'Delete note', action: () => F.deleteNote(this) } : null,
      { label: 'Define name…', action: () => F.names(this, true) },
      { label: 'Conditional formatting…', action: () => F.condFormat(this) },
      { label: 'Data validation…', action: () => F.validation(this) },
      { label: 'Insert chart', action: () => this.charts.insert('column') },
      '-',
      { label: 'Format cells…', key: 'Mod+1', action: () => this.toggleInspector(true) },
    ], x, y);
  }
  colMenu(x, y) {
    menu([
      { label: 'Cut', action: () => this.copyCommand(true) }, { label: 'Copy', action: () => this.copyCommand(false) }, { label: 'Paste', action: () => this.pasteCommand() }, '-',
      { label: 'Insert columns left', action: () => this.insertColsCmd(false) }, { label: 'Insert columns right', action: () => this.insertColsCmd(true) },
      { label: 'Delete columns', action: () => this.deleteColsCmd() }, '-',
      { label: 'Hide columns', key: 'Mod+0', action: () => this.hide('c', true) }, { label: 'Unhide columns', action: () => this.hide('c', false) },
      { label: 'Fit to contents', action: () => this.autofit('c', this.colsForEdge(this.range.c1)) },
      { label: 'Column width…', action: () => this.parts.features.sizeDialog(this, 'c') }, '-',
      { label: 'Sort sheet A to Z', action: () => this.parts.features.quickSort(this, 1, true) }, { label: 'Sort sheet Z to A', action: () => this.parts.features.quickSort(this, -1, true) },
      { label: 'Freeze up to this column', action: () => this.freeze('cols') },
      { label: 'Clear contents', action: () => this.clearContents() },
    ], x, y);
  }
  rowMenu(x, y) {
    menu([
      { label: 'Cut', action: () => this.copyCommand(true) }, { label: 'Copy', action: () => this.copyCommand(false) }, { label: 'Paste', action: () => this.pasteCommand() }, '-',
      { label: 'Insert rows above', action: () => this.insertRows(false) }, { label: 'Insert rows below', action: () => this.insertRows(true) },
      { label: 'Delete rows', action: () => this.deleteRowsCmd() }, '-',
      { label: 'Hide rows', key: 'Mod+9', action: () => this.hide('r', true) }, { label: 'Unhide rows', action: () => this.hide('r', false) },
      { label: 'Fit to contents', action: () => this.autofit('r', this.rowsForEdge(this.range.r1)) },
      { label: 'Row height…', action: () => this.parts.features.sizeDialog(this, 'r') }, '-',
      { label: 'Freeze up to this row', action: () => this.freeze('rows') },
      { label: 'Clear contents', action: () => this.clearContents() },
    ], x, y);
  }

  destroy() {
    document.removeEventListener('keydown', this._docKey);
    this.ce.popup.remove(); this.ce.hint.remove(); this.noteTip.remove();
  }
}

// Adds the closing quote and parentheses people leave off, like Excel.
export function closeFormula(f) {
  const toks = tokenize(f);
  let depth = 0, out = f;
  for (const t of toks) { if (t.type === 'lp') depth++; if (t.type === 'rp') depth--; }
  const last = toks[toks.length - 1];
  if (last && last.type === 'str' && last.open) out += '"';
  if (depth > 0) out += ')'.repeat(depth);
  return out;
}
function sameMerge(sheet, rg) { const m = sheet.mergeAt(rg.r1, rg.c1); return m && m.r1 === rg.r1 && m.c1 === rg.c1 && m.r2 === rg.r2 && m.c2 === rg.c2; }
function absRange(r) { return r.r1 === r.r2 && r.c1 === r.c2 ? `$${colName(r.c1)}$${r.r1 + 1}` : `$${colName(r.c1)}$${r.r1 + 1}:$${colName(r.c2)}$${r.r2 + 1}`; }
function norm2(t) { return (t || '').replace(/\r\n?/g, '\n').replace(/\n$/, ''); }
function parseNumberLike(v) { return /^[\s$€£¥(+-]*\d[\d,.\s%)]*$/.test(v) || /^(true|false)$/i.test(v); }
function localStorageGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localStorageSet(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

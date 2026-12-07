// Editing a cell: the in-cell editor and the formula bar share one text,
// with coloured references, point-and-click references, function
// autocomplete and argument hints.
import { tokenize, formatRef } from '../engine/parser.js';
import { FUNCS } from '../engine/eval.js';
import { colName, cellName, rangeName, quoteSheet, MAXR, MAXC } from '../engine/core.js';
import { docFor } from './fndocs.js';
import { h } from '../ui/dom.js';
import { fontOf, PT } from '../grid/grid.js';

export const REF_COLORS = ['#2f6fdf', '#d9373a', '#8e44ad', '#1e9150', '#d97706', '#0f9aa8', '#c2408f', '#8a5a2b'];
const ALL_FUNCS = () => [...FUNCS.keys()].sort();

// Where a reference may be typed: after "=", "(", ",", an operator.
export function refPosition(text, caret) {
  if (!text.startsWith('=')) return false;
  const before = text.slice(0, caret).replace(/\s+$/, '');
  if (before === '=') return true;
  return /[=(,+\-*/^&<>:;{%]$/.test(before) && !/""$/.test(before);
}

export class CellEditor {
  constructor(ed) {
    this.ed = ed;
    this.active = false;
    this.box = h('div.cell-edit', { hidden: true });
    this.mirror = h('div.ce-mirror', { 'aria-hidden': 'true' });
    this.input = h('textarea.ce-input', { spellcheck: false, 'aria-label': 'Cell contents', autocapitalize: 'off', autocomplete: 'off' });
    this.box.append(this.mirror, this.input);
    this.popup = h('div.ac-pop', { hidden: true, role: 'listbox' });
    this.hint = h('div.arg-hint', { hidden: true, role: 'status' });
    this.pointRef = null;
    for (const inp of [this.input]) this.bindInput(inp);
  }

  // The formula bar input is created by the toolbar; bind it here.
  attachBar(barInput, barMirror) {
    this.bar = barInput; this.barMirror = barMirror;
    this.bindInput(barInput);
    barInput.addEventListener('focus', () => {
      if (!this.active) this.start(this.ed.rawText(this.ed.sel.r, this.ed.sel.c), 'edit', true, 'bar');
      this.origin = 'bar';
    });
  }

  bindInput(inp) {
    inp.addEventListener('input', () => {
      if (!this.active) return;
      this.text = inp.value;
      if (inp === this.input && this.bar) this.bar.value = this.text;
      if (inp === this.bar) this.input.value = this.text;
      this.pointRef = null;
      this.refresh();
    });
    inp.addEventListener('keydown', (e) => this.onKey(e, inp));
    inp.addEventListener('keyup', (e) => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) this.refresh(); });
    inp.addEventListener('click', () => this.refresh());
    inp.addEventListener('blur', () => {
      setTimeout(() => {
        if (!this.active) return;
        const a = document.activeElement;
        if (a === this.input || a === this.bar || this.box.contains(a) || this.ed.pointing || this.popup.contains(a)) return;
        if (a && (a.closest('.grid-host') || a.closest('.tabs') || a.closest('.menu') || a.closest('.popover') || a.closest('.sheet-back'))) return;
        this.commit();
      }, 0);
    });
  }

  get el() { return document.activeElement === this.bar ? this.bar : this.input; }

  start(text, mode = 'enter', caretEnd = true, origin = 'cell') {
    const ed = this.ed;
    this.active = true;
    this.mode = mode;
    this.origin = origin;
    this.target = { sheet: ed.sheet, r: ed.sel.r, c: ed.sel.c };
    this.original = ed.rawText(ed.sel.r, ed.sel.c);
    this.text = text;
    this.input.value = text;
    if (this.bar) this.bar.value = text;
    ed.editing = true;
    this.place();
    this.box.hidden = false;
    const el = origin === 'bar' ? this.bar : this.input;
    el.focus({ preventScroll: true });
    if (caretEnd) el.setSelectionRange(text.length, text.length);
    this.refresh();
    ed.grid.render();
    ed.updateBarButtons && ed.updateBarButtons();
  }

  place() {
    const ed = this.ed, t = this.target;
    if (!t || t.sheet !== ed.sheet) { this.box.style.visibility = 'hidden'; return; }
    this.box.style.visibility = '';
    const rc = ed.grid.cellRect(t.r, t.c);
    const cell = t.sheet.get(t.r, t.c);
    const st = ed.book.style(cell ? cell.s : 0);
    const z = ed.zoom;
    const font = fontOf({ ...st, u: false }, z);
    Object.assign(this.box.style, { left: rc.x + 'px', top: rc.y + 'px', minWidth: rc.w + 'px', minHeight: rc.h + 'px', maxWidth: Math.max(rc.w, ed.grid.w - rc.x - 4) + 'px' });
    for (const el of [this.input, this.mirror]) {
      el.style.font = font;
      el.style.lineHeight = ((st.fs || 11) * PT * z * 1.25) + 'px';
      el.style.textAlign = st.ha === 'center' ? 'center' : st.ha === 'right' ? 'right' : 'left';
    }
    this.box.style.background = st.bg || '';
    this.mirror.style.color = st.fc || '';
    this.box.style.setProperty('--ce-wrap', st.w ? 'pre-wrap' : 'pre');
  }

  // Colours, highlights, autocomplete and hints after any change.
  refresh() {
    const text = this.text;
    const ed = this.ed;
    const isF = text.startsWith('=');
    // Mirror with coloured references.
    const frag = document.createDocumentFragment();
    const highlights = [];
    if (isF) {
      frag.append('=');
      const toks = tokenize(text.slice(1));
      const colorOf = new Map();
      for (const t of toks) {
        if (t.type === 'ref') {
          const key = (t.sheet || '').toLowerCase() + '!' + formatRef({ ...t, ar1: false, ac1: false, ar2: false, ac2: false, sheet: null });
          if (!colorOf.has(key)) colorOf.set(key, REF_COLORS[colorOf.size % REF_COLORS.length]);
          const color = colorOf.get(key);
          frag.append(h('span.tok-ref', { style: { color } }, t.text));
          const sheet = t.sheet ? ed.book.sheetByName(t.sheet) : this.target.sheet;
          if (sheet) highlights.push({ sheet, r1: Math.min(t.r1, t.r2), c1: Math.min(t.c1, t.c2), r2: Math.min(MAXR - 1, Math.max(t.r1, t.r2)), c2: Math.min(MAXC - 1, Math.max(t.c1, t.c2)), color });
        } else if (t.type === 'str') frag.append(h('span.tok-str', t.text));
        else if (t.type === 'err') frag.append(h('span.tok-err', t.text));
        else if (t.type === 'func') frag.append(h('span.tok-fn', t.text));
        else frag.append(t.text);
      }
    } else frag.append(text);
    frag.append('​');
    this.mirror.replaceChildren(frag);
    if (this.barMirror) this.barMirror.replaceChildren(...this.mirror.cloneNode(true).childNodes);
    ed.refHighlights = highlights;
    // Grow to fit.
    this.input.style.height = '0px';
    this.input.style.width = '0px';
    this.input.style.width = Math.max(this.mirror.scrollWidth + 8, this.box.clientWidth) + 'px';
    this.input.style.height = Math.max(this.mirror.scrollHeight, 10) + 'px';
    this.autocomplete();
    ed.grid.render();
  }

  caret() { return this.el.selectionStart; }

  // ---- autocomplete and argument hints ----
  autocomplete() {
    const text = this.text, el = this.el;
    const caret = el.selectionStart;
    this.popup.hidden = true;
    this.hint.hidden = true;
    if (!text.startsWith('=')) return;
    const before = text.slice(1, caret);
    const m = /([A-Za-z_][A-Za-z0-9_.]*)$/.exec(before);
    const anchor = this.origin === 'bar' || this.target.sheet !== this.ed.sheet ? this.bar : this.box;
    const ar = anchor.getBoundingClientRect();
    if (m && !/[\d$]/.test(before[before.length - m[1].length - 1] || '') && !/^\d/.test(m[1]) && !/!$/.test(before.slice(0, -m[1].length))) {
      const pre = m[1].toUpperCase();
      const names = [...this.ed.book.names.values()].map((n) => n.name).filter((n) => n.toUpperCase().startsWith(pre));
      const fns = ALL_FUNCS().filter((f) => f.startsWith(pre));
      const items = [...fns.slice(0, 40).map((f) => ({ f, fn: true })), ...names.slice(0, 10).map((f) => ({ f, fn: false }))];
      if (items.length && !(items.length === 1 && items[0].f === pre && !items[0].fn)) {
        this.acItems = items; this.acIndex = 0; this.acWord = m[1];
        this.renderPopup(ar);
        return;
      }
    }
    // Argument hint for the innermost open function.
    const toks = tokenize(text.slice(1, caret));
    const stack = [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.type === 'func') { stack.push({ name: t.name, arg: 0 }); i++; }
      else if (t.type === 'lp') stack.push(null);
      else if (t.type === 'rp') stack.pop();
      else if (t.type === 'comma' && stack.length && stack[stack.length - 1]) stack[stack.length - 1].arg++;
    }
    const top = [...stack].reverse().find((x) => x);
    if (top) {
      const d = docFor(top.name, FUNCS.get(top.name));
      if (d) {
        const args = d.args;
        let idx = top.arg;
        const rep = args.indexOf('…');
        if (rep >= 0 && idx >= rep) idx = rep - 1;
        this.hint.replaceChildren(h('span.hint-fn', top.name), '(', ...args.flatMap((a, i) => [i ? ', ' : '', i === Math.min(idx, args.length - 1) ? h('b', a) : a]), ')', d.desc ? h('div.hint-desc', d.desc) : null);
        this.hint.hidden = false;
        this.hint.style.left = ar.left + 'px';
        this.hint.style.top = ar.bottom + 4 + 'px';
      }
    }
  }
  renderPopup(ar) {
    this.popup.replaceChildren(...this.acItems.map((it, i) => {
      const d = it.fn ? docFor(it.f, FUNCS.get(it.f)) : null;
      return h('div.ac-item' + (i === this.acIndex ? '.on' : ''), { role: 'option', 'aria-selected': String(i === this.acIndex), on: { pointerdown: (e) => { e.preventDefault(); this.acIndex = i; this.accept(); } } },
        h('span.ac-name', it.f), h('span.ac-desc', it.fn ? d?.desc || '' : 'Named range'));
    }));
    this.popup.hidden = false;
    this.popup.style.left = ar.left + 'px';
    this.popup.style.top = ar.bottom + 4 + 'px';
    const on = this.popup.children[this.acIndex];
    on && on.scrollIntoView({ block: 'nearest' });
  }
  accept() {
    const it = this.acItems[this.acIndex];
    const el = this.el, caret = el.selectionStart;
    const start = caret - this.acWord.length;
    const ins = it.f + (it.fn ? '(' : '');
    this.setText(this.text.slice(0, start) + ins + this.text.slice(caret), start + ins.length);
  }
  setText(text, caret) {
    this.text = text;
    this.input.value = text;
    if (this.bar) this.bar.value = text;
    const el = this.el;
    el.focus({ preventScroll: true });
    el.setSelectionRange(caret, caret);
    this.refresh();
  }

  // ---- point-and-click references ----
  canPoint() {
    if (!this.active || !this.text.startsWith('=')) return false;
    const caret = this.el.selectionStart;
    if (this.pointRef && this.pointRef.end === caret) return true;
    return refPosition(this.text, caret);
  }
  insertRef(r1, c1, r2, c2, sheet) {
    const el = this.el;
    let start = el.selectionStart, end = el.selectionEnd;
    if (this.pointRef && this.pointRef.end === start) { start = this.pointRef.start; end = this.pointRef.end; }
    let ref = r1 === r2 && c1 === c2 ? cellName(r1, c1) : rangeName(Math.min(r1, r2), Math.min(c1, c2), Math.max(r1, r2), Math.max(c1, c2));
    if (sheet && sheet !== this.target.sheet) ref = quoteSheet(sheet.name) + '!' + ref;
    const text = this.text.slice(0, start) + ref + this.text.slice(end);
    this.setText(text, start + ref.length);
    this.pointRef = { start, end: start + ref.length, r: r2, c: c2, r0: r1, c0: c1 };
  }

  // F4: cycle $A$1 → A$1 → $A1 → A1 for the reference at the caret.
  toggleAbsolute() {
    const caret = this.el.selectionStart;
    const body = this.text.slice(1);
    for (const t of tokenize(body)) {
      if (t.type !== 'ref' || caret - 1 < t.start || caret - 1 > t.end) continue;
      const state = (t.ac1 ? 2 : 0) + (t.ar1 ? 1 : 0); // 3 $A$1, 1 A$1, 2 $A1, 0 A1
      const next = { 0: 3, 3: 1, 1: 2, 2: 0 }[state];
      const n = { ...t, ac1: !!(next & 2), ar1: !!(next & 1), ac2: !!(next & 2), ar2: !!(next & 1) };
      const txt = formatRef(n);
      const text = '=' + body.slice(0, t.start) + txt + body.slice(t.end);
      this.setText(text, 1 + t.start + txt.length);
      return;
    }
  }

  onKey(e, inp) {
    const ed = this.ed;
    if (!this.active) {
      if (inp === this.bar && e.key === 'Escape') { inp.blur(); ed.focusGrid(); }
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (!this.popup.hidden) {
      if (e.key === 'ArrowDown') { e.preventDefault(); this.acIndex = (this.acIndex + 1) % this.acItems.length; this.renderPopup(this.popup.getBoundingClientRect()); this.popup.style.top = this.popup.style.top; return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); this.acIndex = (this.acIndex - 1 + this.acItems.length) % this.acItems.length; this.renderPopup(this.popup.getBoundingClientRect()); return; }
      if (e.key === 'Tab' || (e.key === 'Enter' && !mod && !e.altKey)) { e.preventDefault(); this.accept(); return; }
      if (e.key === 'Escape') { e.preventDefault(); this.popup.hidden = true; return; }
    }
    if (e.key === 'Enter' && (e.altKey || (e.metaKey && false))) {
      e.preventDefault();
      const s = inp.selectionStart;
      this.setText(this.text.slice(0, s) + '\n' + this.text.slice(inp.selectionEnd), s + 1);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (mod) { this.commit({ fillSelection: true }); return; }
      if (this.commit()) ed.moveAfterEntry(e.shiftKey ? -1 : 1, 0);
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      if (this.commit()) ed.moveAfterEntry(0, e.shiftKey ? -1 : 1);
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); this.cancel(); return; }
    if (e.key === 'F4') { e.preventDefault(); this.toggleAbsolute(); return; }
    if (e.key === 'F2') { e.preventDefault(); this.mode = this.mode === 'enter' ? 'edit' : 'enter'; ed.setStatusHint(this.mode === 'enter' ? 'Enter' : 'Edit'); return; }
    if (e.key.startsWith('Arrow') && this.mode === 'enter' && !e.altKey && inp === this.input) {
      const dr = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0, dc = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (this.canPoint()) {
        e.preventDefault();
        const p = this.pointRef;
        let r = p ? p.r : this.target.r, c = p ? p.c : this.target.c;
        if (e.shiftKey && p) {
          r = Math.max(0, Math.min(MAXR - 1, r + dr)); c = Math.max(0, Math.min(MAXC - 1, c + dc));
          this.insertRef(p.r0, p.c0, r, c, ed.sheet);
          this.pointRef.r = r; this.pointRef.c = c;
        } else {
          r = Math.max(0, Math.min(MAXR - 1, r + dr)); c = Math.max(0, Math.min(MAXC - 1, c + dc));
          this.insertRef(r, c, r, c, ed.sheet);
        }
        ed.grid.scrollTo(r, c);
        return;
      }
      e.preventDefault();
      if (this.commit()) ed.moveBy(dr, dc, false);
    }
  }

  // Writes the text into the cell. Returns false when validation refuses.
  commit(opts = {}) {
    if (!this.active) return true;
    const ed = this.ed, t = this.target;
    const text = this.text;
    if (text !== this.original || opts.fillSelection) {
      const ok = ed.enter(t.sheet, t.r, t.c, text, opts);
      if (ok === false) return false;
    }
    this.end();
    return true;
  }
  cancel() { this.end(); }
  end() {
    const ed = this.ed;
    this.active = false;
    ed.editing = false;
    ed.refHighlights = [];
    this.pointRef = null;
    this.box.hidden = true;
    this.popup.hidden = true;
    this.hint.hidden = true;
    if (this.target && this.target.sheet !== ed.sheet) ed.showSheet(this.target.sheet);
    this.target = null;
    ed.updateFormulaBar();
    ed.focusGrid();
    ed.grid.render();
    ed.updateBarButtons && ed.updateBarButtons();
  }
}

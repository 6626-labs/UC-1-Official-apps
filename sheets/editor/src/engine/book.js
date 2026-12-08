// Workbook model: sheets of sparse cells, a style table, defined names, the
// dependency graph with incremental recalculation (spilling dynamic
// arrays, circular reference detection), undoable transactions and the
// change tracking that autosave turns into small patches.

import { ERR, XErr, isErr, Arr, Ref, MAXR, MAXC, errorFromCode, parseInput } from './core.js';
import { parse, collectRefs, adjustFormula, renameSheetIn, shiftFormula, ParseError, tokenize } from './parser.js';
import { evaluate, FUNCS } from './eval.js';
import './functions.js';

export const FORMAT = 1;
const VOLATILE = new Set(['NOW', 'TODAY', 'RAND', 'RANDBETWEEN', 'RANDARRAY', 'OFFSET', 'INDIRECT', 'CELL', 'INFO', 'SHEETS', 'SHEET']);
const key = (sid, r, c) => sid * 17179869184 + r * 16384 + c;

export class Cell {
  constructor(v = null) {
    this.v = v;      // value (computed value for formulas)
    this.f = null;   // formula text without "="
    this.s = 0;      // style index
    this.n = null;   // note
    this.d = null;   // display cache (grid)
  }
}

// Ranges a formula depends on, bucketed so a changed cell finds its
// dependents without scanning every formula.
class RangeIndex {
  constructor() { this.small = new Map(); this.tall = new Map(); this.wide = []; this.dead = 0; this.live = 0; }
  add(e) {
    this.live++;
    const cols = e.c2 - e.c1 + 1, rows = e.r2 - e.r1 + 1;
    if (cols <= 64 && rows <= 4096) {
      for (let b = e.r1 >> 10; b <= e.r2 >> 10; b++) for (let c = e.c1; c <= e.c2; c++) push(this.small, b * 16384 + c, e);
    } else if (cols <= 64) {
      for (let c = e.c1; c <= e.c2; c++) push(this.tall, c, e);
    } else this.wide.push(e);
  }
  query(r, c, f) {
    const a = this.small.get((r >> 10) * 16384 + c);
    if (a) for (const e of a) if (!e.dead && r >= e.r1 && r <= e.r2) f(e.cell);
    const t = this.tall.get(c);
    if (t) for (const e of t) if (!e.dead && r >= e.r1 && r <= e.r2) f(e.cell);
    for (const e of this.wide) if (!e.dead && r >= e.r1 && r <= e.r2 && c >= e.c1 && c <= e.c2) f(e.cell);
  }
  kill(e) {
    e.dead = true; this.dead++; this.live--;
    if (this.dead > 4096 && this.dead > this.live) this.compact();
  }
  compact() {
    const all = new Set();
    for (const m of [this.small, this.tall]) for (const a of m.values()) for (const e of a) if (!e.dead) all.add(e);
    for (const e of this.wide) if (!e.dead) all.add(e);
    this.small = new Map(); this.tall = new Map(); this.wide = []; this.dead = 0; this.live = 0;
    for (const e of all) this.add(e);
  }
}
function push(m, k, e) { const a = m.get(k); if (a) a.push(e); else m.set(k, [e]); }

export class Sheet {
  constructor(book, id, name) {
    this.book = book; this.id = id; this.name = name;
    this.rows = [];
    this.color = null; this.hidden = false;
    this.colW = new Map(); this.rowH = new Map();
    this.hiddenRows = new Set(); this.hiddenCols = new Set(); this.filterRows = new Set();
    this.frozen = { r: 0, c: 0 };
    this.merges = [];
    this.cf = []; this.dv = []; this.filter = null; this.charts = []; this.tables = []; this.pivots = [];
    this.gridlines = true; this.defW = 88; this.defH = 22;
    this.print = { area: null, fit: 'width', gridlines: false, landscape: false, repeatRows: 0 };
    this.ranges = new RangeIndex();
    this._used = null;
    this.layoutVersion = 0;
  }
  get(r, c) { const row = this.rows[r]; return row ? row[c] : undefined; }
  put(r, c, cell) {
    let row = this.rows[r];
    if (!row) row = this.rows[r] = [];
    row[c] = cell;
    if (this._used && (r >= this._used.rows || c >= this._used.cols)) this._used = null;
  }
  del(r, c) {
    const row = this.rows[r];
    if (!row || row[c] === undefined) return;
    delete row[c];
    this._used = null;
  }
  // Extent of the cells in use (exclusive bounds).
  usedSize() {
    if (this._used) return this._used;
    let rows = 0, cols = 0;
    const R = this.rows;
    for (let r = R.length - 1; r >= 0; r--) {
      const row = R[r];
      if (!row) continue;
      let any = false;
      for (let c = row.length - 1; c >= 0; c--) if (row[c] !== undefined) { any = true; if (c + 1 > cols) cols = c + 1; break; }
      if (any && !rows) rows = r + 1;
    }
    for (const m of this.merges) { rows = Math.max(rows, m.r2 + 1); cols = Math.max(cols, m.c2 + 1); }
    this._used = { rows, cols };
    return this._used;
  }
  // Calls f(cell, r, c) for each stored cell in the area.
  each(r1, c1, r2, c2, f) {
    const R = this.rows;
    const rEnd = Math.min(r2, R.length - 1);
    for (let r = r1; r <= rEnd; r++) {
      const row = R[r];
      if (!row) continue;
      const cEnd = Math.min(c2, row.length - 1);
      if (cEnd - c1 > 64 && row.length < 4 * (cEnd - c1)) {
        // Sparse wide row: let the engine skip holes.
        for (const k in row) { const c = +k; if (c >= c1 && c <= cEnd) if (f(row[c], r, c) === false) return true; }
        continue;
      }
      for (let c = c1; c <= cEnd; c++) { const cell = row[c]; if (cell !== undefined && f(cell, r, c) === false) return true; }
    }
    return false;
  }
  colWidth(c) { return this.hiddenCols.has(c) ? 0 : this.colW.get(c) ?? this.defW; }
  rowHeight(r) { return this.hiddenRows.has(r) || this.filterRows.has(r) ? 0 : this.rowH.get(r) ?? this.defH; }
  mergeAt(r, c) {
    for (const m of this.merges) if (r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2) return m;
    return null;
  }
}

// ---- serialisation of cells ------------------------------------------------------------

export function valueJSON(v) {
  if (v instanceof XErr) return { e: v.code };
  if (typeof v === 'number' && !isFinite(v)) return { e: '#NUM!' };
  return v;
}
export function valueFromJSON(v) {
  if (v && typeof v === 'object' && v.e) return errorFromCode(v.e) || ERR.VALUE;
  return v === undefined ? null : v;
}
// [v, f, s, n] with trailing empties dropped; formulas keep no value.
function cellJSON(cell) {
  const a = [cell.f != null ? null : valueJSON(cell.v), cell.f ?? 0, cell.s || 0, cell.n || 0];
  while (a.length > 1 && !a[a.length - 1]) a.pop();
  if (a.length === 1 && a[0] === null) return [null];
  return a;
}

export class Book {
  constructor() {
    this.sheets = [];
    this.styles = [{}];
    this.styleKeys = new Map([['{}', 0]]);
    this.names = new Map(); // UPPER -> {name, text, sheetId|null, ast}
    this.props = { calc: 'auto' };
    this.nextSheetId = 1;
    this.depCells = new Map();
    this.volatile = new Set();
    this.blocked = new Set();
    this.undoStack = []; this.redoStack = [];
    this.tx = null;
    this.listeners = new Set();
    this.circular = null;
    this.calcCount = 0;
    this.resetTracking();
    this.sheetIndex = new Map();
  }

  // ---- sheets ----
  sheetByName(name) {
    return this.sheetIndex.get(name.toLowerCase()) || null;
  }
  sheetById(id) { return this.sheets.find((s) => s.id === id) || null; }
  reindex() { this.sheetIndex = new Map(this.sheets.map((s) => [s.name.toLowerCase(), s])); }
  uniqueSheetName(base) {
    let name = base, i = 2;
    while (this.sheetByName(name)) name = base.replace(/ \d+$/, '') + ' ' + i++;
    return name;
  }

  // ---- styles ----
  style(i) { return this.styles[i] || this.styles[0]; }
  internStyle(obj) {
    const clean = {};
    for (const k of Object.keys(obj).sort()) if (obj[k] !== undefined && obj[k] !== null && obj[k] !== false && obj[k] !== '') clean[k] = obj[k];
    const k = JSON.stringify(clean);
    let i = this.styleKeys.get(k);
    if (i === undefined) {
      i = this.styles.length;
      this.styles.push(Object.freeze(clean));
      this.styleKeys.set(k, i);
    }
    return i;
  }
  withStyle(i, patch) {
    const s = { ...this.style(i) };
    for (const k in patch) { if (patch[k] === undefined || patch[k] === null) delete s[k]; else s[k] = patch[k]; }
    return this.internStyle(s);
  }

  // ---- names ----
  nameLookup(name, sheet) {
    const k = name.toUpperCase();
    if (sheet) { const local = this.names.get(sheet.id + '!' + k); if (local) return { ...local, sheet }; }
    const g = this.names.get(k);
    return g ? { ...g, sheet: null } : null;
  }

  // ---- values for the evaluator ----
  cellValue(sheet, r, c, ctx) {
    const cell = sheet.get(r, c);
    if (cell === undefined) return null;
    if (cell.dirty) { ctx.needs.push(cell); return 0; }
    if (cell.anchor && cell.anchor.dirty) { ctx.needs.push(cell.anchor); return 0; }
    return cell.v;
  }
  forEachCell(sheet, r1, c1, r2, c2, ctx, f, _ref, skipHidden) {
    return sheet.each(r1, c1, r2, c2, (cell, r, c) => {
      if (skipHidden && (sheet.hiddenRows.has(r) || sheet.filterRows.has(r))) return;
      if (skipHidden === 'filter' && sheet.filterRows.has(r)) return;
      if (cell.dirty) { ctx.needs.push(cell); return; }
      if (cell.anchor && cell.anchor.dirty) { ctx.needs.push(cell.anchor); return; }
      if (cell.v === null) return;
      return f(cell.v, r, c);
    });
  }

  // ---- dependency graph ----
  register(cell, sheet, r, c) {
    cell.sh = sheet; cell.r = r; cell.c = c;
    cell.pk = null; cell.pr = null; cell.vol = false;
    if (!cell.ast) return;
    const refs = [], names = [], fns = new Set();
    collectRefs(cell.ast, refs, names, fns);
    for (const f of fns) if (VOLATILE.has(f)) cell.vol = true;
    const seen = new Set();
    const addName = (nm, scope, depth) => {
      const n = this.nameLookup(nm.name, nm.sheet ? this.sheetByName(nm.sheet) : scope);
      if (!n || !n.ast || depth > 10 || seen.has(n)) return;
      seen.add(n);
      const rr = [], nn = [], ff = new Set();
      collectRefs(n.ast, rr, nn, ff);
      for (const f of ff) if (VOLATILE.has(f)) cell.vol = true;
      for (const t of rr) addRef(t, n.sheet || scope);
      for (const x of nn) addName(x, n.sheet || scope, depth + 1);
    };
    const addRef = (t, scope) => {
      const sh = t.sheet != null ? this.sheetByName(t.sheet) : scope;
      if (!sh) return;
      const r1 = Math.min(t.r1, t.r2), r2 = Math.max(t.r1, t.r2), c1 = Math.min(t.c1, t.c2), c2 = Math.max(t.c1, t.c2);
      if (r1 === r2 && c1 === c2) {
        const k = key(sh.id, r1, c1);
        let set = this.depCells.get(k);
        if (!set) this.depCells.set(k, (set = new Set()));
        set.add(cell);
        (cell.pk || (cell.pk = [])).push(k);
      } else {
        const e = { r1, c1, r2, c2, cell, sh };
        sh.ranges.add(e);
        (cell.pr || (cell.pr = [])).push(e);
      }
    };
    for (const t of refs) addRef(t, sheet);
    for (const nm of names) addName(nm, sheet, 0);
    if (cell.vol) this.volatile.add(cell);
  }
  unregister(cell) {
    if (cell.pk) for (const k of cell.pk) { const s = this.depCells.get(k); if (s) { s.delete(cell); if (!s.size) this.depCells.delete(k); } }
    if (cell.pr) for (const e of cell.pr) e.sh.ranges.kill(e);
    cell.pk = cell.pr = null;
    this.volatile.delete(cell);
    this.blocked.delete(cell);
  }
  dependents(sheet, r, c, f) {
    const s = this.depCells.get(key(sheet.id, r, c));
    if (s) for (const cell of s) f(cell);
    sheet.ranges.query(r, c, f);
  }

  // Rebuilds the graph and recalculates everything (load, structural edits).
  rebuild() {
    this.depCells = new Map(); this.volatile = new Set(); this.blocked = new Set();
    const formulas = [];
    for (const sh of this.sheets) {
      sh.ranges = new RangeIndex();
      sh.each(0, 0, MAXR, MAXC, (cell, r, c) => {
        if (cell.anchor) { sh.del(r, c); return; }
        cell.spill = null; cell.arr = null;
        if (cell.f != null) { formulas.push([cell, sh, r, c]); }
      });
    }
    for (const [cell, sh, r, c] of formulas) {
      this.parseInto(cell);
      this.register(cell, sh, r, c);
      cell.dirty = true;
    }
    this.runCalc(formulas.map((x) => x[0]));
  }

  parseInto(cell) {
    try { cell.ast = parse(cell.f); cell.perr = null; } catch (e) { cell.ast = null; cell.perr = e instanceof ParseError ? e.message : 'Formula error'; }
  }

  // ---- recalculation ----
  // changed: positions [{sheet,r,c}] whose value changed; formulas: formula
  // cells that must be calculated themselves.
  recalc(changed, formulas = []) {
    const work = [];
    const visit = (cell) => { if (!cell.dirty) { cell.dirty = true; work.push(cell); } };
    for (const f of formulas) { if (!f.dirty) { f.dirty = true; } work.push(f); }
    for (const v of this.volatile) visit(v);
    for (const p of changed) this.dependents(p.sheet, p.r, p.c, visit);
    for (let i = 0; i < work.length; i++) {
      const cell = work[i];
      this.dependents(cell.sh, cell.r, cell.c, visit);
      if (cell.spill) {
        const { rows, cols } = cell.spill;
        for (let a = 0; a < rows; a++) for (let b = 0; b < cols; b++) if (a || b) this.dependents(cell.sh, cell.r + a, cell.c + b, visit);
      }
    }
    this.runCalc(work);
  }

  runCalc(work) {
    this.circular = null;
    this.pending = work;
    work.sort((a, b) => (a.sh.id - b.sh.id) || (a.r - b.r) || (a.c - b.c));
    // Depth-first with an explicit stack: a cell that needs uncalculated
    // cells waits ("visiting") while they are calculated above it. Needing
    // a waiting cell means a cycle.
    for (let i = 0; i < this.pending.length; i++) {
      const start = this.pending[i];
      if (!start.dirty) continue;
      const stack = [start];
      let guard = 0;
      while (stack.length) {
        const cell = stack[stack.length - 1];
        if (!cell.dirty) { stack.pop(); cell.visiting = false; continue; }
        const needs = this.evalCell(cell);
        if (!needs) { stack.pop(); cell.visiting = false; continue; }
        cell.visiting = true;
        let pushed = false, cyc = false;
        for (const n of needs) {
          if (!n.dirty) continue;
          if (n.visiting) { cyc = true; continue; }
          stack.push(n); pushed = true;
        }
        if ((!pushed && cyc) || ++guard > 50000000) {
          this.setResult(cell, ERR.CIRC);
          this.circular = this.circular || cell;
          stack.pop(); cell.visiting = false;
        }
      }
    }
    this.pending = null;
    this.calcCount++;
  }

  evalCell(cell) {
    const ctx = { book: this, sheet: cell.sh, r: cell.r, c: cell.c, needs: [], locals: null };
    let v;
    if (cell.ast) {
      try { v = evaluate(cell.ast, ctx); } catch (e) {
        if (e instanceof XErr) v = e;
        else if (e instanceof RangeError) v = ERR.NUM; // too deep
        else { console.error(e); v = ERR.VALUE; }
      }
    } else v = cell.perr ? ERR.NAME : null;
    if (ctx.needs.length) return ctx.needs;
    this.setResult(cell, v);
    return null;
  }

  setResult(cell, v) {
    cell.dirty = false;
    cell.d = null;
    if (v instanceof Ref) v = ERR.VALUE;
    if (typeof v === 'number') { if (!isFinite(v)) v = ERR.NUM; else if (v === 0) v = 0; }
    if (v instanceof Arr) {
      if (v.rows === 1 && v.cols === 1) v = v.data[0];
      else return this.spill(cell, v);
    }
    if (v instanceof Arr || v instanceof Ref || (v && typeof v === 'object' && !(v instanceof XErr))) v = ERR.VALUE;
    if (cell.spill) this.clearSpill(cell);
    this.blocked.delete(cell);
    cell.v = v === undefined ? null : v;
  }

  spill(cell, arr) {
    const sh = cell.sh, r0 = cell.r, c0 = cell.c;
    let blocked = r0 + arr.rows > MAXR || c0 + arr.cols > MAXC;
    for (let i = 0; i < arr.rows && !blocked; i++) {
      const row = sh.rows[r0 + i];
      if (!row) continue;
      for (let j = 0; j < arr.cols; j++) {
        if (!i && !j) continue;
        const x = row[c0 + j];
        if (x !== undefined && x.anchor !== cell) { blocked = true; break; }
      }
    }
    if (!blocked) for (const m of sh.merges) if (m.r2 >= r0 && m.r1 < r0 + arr.rows && m.c2 >= c0 && m.c1 < c0 + arr.cols) { blocked = true; break; }
    const old = cell.spill;
    if (blocked) {
      if (old) this.clearSpill(cell);
      cell.v = ERR.SPILL; cell.arr = null; cell.want = { rows: arr.rows, cols: arr.cols };
      this.blocked.add(cell);
      return;
    }
    this.blocked.delete(cell);
    if (old) {
      for (let i = 0; i < old.rows; i++) for (let j = 0; j < old.cols; j++) {
        if ((!i && !j) || (i < arr.rows && j < arr.cols)) continue;
        sh.del(r0 + i, c0 + j);
      }
    }
    const fresh = [];
    for (let i = 0; i < arr.rows; i++) for (let j = 0; j < arr.cols; j++) {
      let v = arr.data[i * arr.cols + j];
      if (v === null || v === undefined) v = 0;
      if (v instanceof Arr || v instanceof Ref) v = ERR.VALUE;
      if (!i && !j) { cell.v = v; continue; }
      let g = sh.get(r0 + i, c0 + j);
      if (!g) { g = new Cell(v); g.anchor = cell; sh.put(r0 + i, c0 + j, g); if (!old || i >= old.rows || j >= old.cols) fresh.push([r0 + i, c0 + j]); }
      else { g.v = v; g.d = null; }
    }
    cell.spill = { rows: arr.rows, cols: arr.cols };
    cell.arr = arr;
    // Cells that just got a value from the spill: their dependents.
    if (fresh.length && this.pending) {
      const visit = (d) => { if (!d.dirty) { d.dirty = true; this.pending.push(d); } };
      for (const [r, c] of fresh) this.dependents(sh, r, c, visit);
    }
    this.track(sh, r0, c0, true);
  }

  clearSpill(cell) {
    const sp = cell.spill;
    if (!sp) return;
    const sh = cell.sh;
    for (let i = 0; i < sp.rows; i++) for (let j = 0; j < sp.cols; j++) {
      if (!i && !j) continue;
      const g = sh.get(cell.r + i, cell.c + j);
      if (g && g.anchor === cell) sh.del(cell.r + i, cell.c + j);
    }
    if (this.pending) {
      const visit = (d) => { if (!d.dirty) { d.dirty = true; this.pending.push(d); } };
      for (let i = 0; i < sp.rows; i++) for (let j = 0; j < sp.cols; j++) if (i || j) this.dependents(sh, cell.r + i, cell.c + j, visit);
    }
    cell.spill = null; cell.arr = null;
  }

  // ---- transactions and undo ----
  on(f) { this.listeners.add(f); return () => this.listeners.delete(f); }
  emit(info) { for (const f of this.listeners) f(info); }

  begin(label = '') {
    if (this.tx) { this.tx.depth++; return; }
    this.tx = { label, ops: [], changed: [], formulas: [], structural: false, depth: 1, sel: null };
  }
  commit(opts = {}) {
    const tx = this.tx;
    if (!tx) return;
    if (--tx.depth > 0) return;
    this.tx = null;
    if (tx.ops.length) {
      if (!opts.noUndo) {
        this.undoStack.push({ label: tx.label, ops: tx.ops, sel: opts.sel || tx.sel });
        if (this.undoStack.length > 500) this.undoStack.shift();
        this.redoStack = [];
      }
      this.settle(tx);
    }
    this.emit({ label: tx.label, structural: tx.structural, ops: tx.ops.length });
  }
  settle(tx) {
    if (tx.structural) this.rebuild();
    else {
      // Blocked spills next to a changed cell may now fit.
      for (const b of this.blocked) {
        const w = b.want;
        if (!w) continue;
        for (const p of tx.changed) if (p.sheet === b.sh && p.r >= b.r && p.r < b.r + w.rows && p.c >= b.c && p.c < b.c + w.cols) { tx.formulas.push(b); break; }
      }
      this.recalc(tx.changed, tx.formulas.filter((f) => f.sh && f.sh.get(f.r, f.c) === f));
    }
  }
  record(op) {
    if (!this.tx) throw new Error('change outside a transaction');
    this.tx.ops.push(op);
  }
  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }
  undo() {
    const e = this.undoStack.pop();
    if (!e) return null;
    this.replay(e, true);
    this.redoStack.push(e);
    return e;
  }
  redo() {
    const e = this.redoStack.pop();
    if (!e) return null;
    this.replay(e, false);
    this.undoStack.push(e);
    return e;
  }
  replay(e, back) {
    this.tx = { label: e.label, ops: [], changed: [], formulas: [], structural: false, depth: 1, replay: true };
    const ops = back ? e.ops.slice().reverse() : e.ops;
    for (const op of ops) this.applyOp(op, back);
    const tx = this.tx;
    this.tx = null;
    this.settle(tx);
    this.emit({ label: e.label, structural: tx.structural, undo: back, redo: !back });
  }
  applyOp(op, back) {
    switch (op.t) {
      case 'cell': {
        const sh = this.sheetById(op.sid);
        this.writeCell(sh, op.r, op.c, back ? op.before : op.after);
        break;
      }
      case 'prop': {
        const sh = op.sid ? this.sheetById(op.sid) : null;
        this.writeProp(sh, op.key, clone(back ? op.before : op.after));
        break;
      }
      case 'shift': {
        const sh = this.sheetById(op.sid);
        this.shiftCells(sh, op.axis, op.at, back ? -op.n : op.n);
        break;
      }
      case 'perm': {
        const sh = this.sheetById(op.sid);
        this.permuteRows(sh, op.r1, op.c1, op.c2, back ? invert(op.perm) : op.perm);
        break;
      }
      case 'sheet': {
        if (op.add !== back) this.insertSheetRaw(op.data, op.index);
        else this.removeSheetRaw(op.sid);
        break;
      }
      case 'order': this.reorderRaw(back ? op.before : op.after); break;
      case 'style': break;
    }
  }

  // ---- primitive writes (recorded) ----

  // Sets a cell from {v, f, s, n} (any missing key keeps nothing: the cell
  // becomes exactly what is given) or null to clear it.
  setCell(sheet, r, c, data) {
    const old = sheet.get(r, c);
    const before = old && !old.anchor ? snap(old) : null;
    const after = data && (data.v != null || data.f != null || data.s || data.n) ? { v: data.v ?? null, f: data.f ?? null, s: data.s || 0, n: data.n || null } : null;
    if (sameSnap(before, after)) return;
    this.record({ t: 'cell', sid: sheet.id, r, c, before, after });
    this.writeCell(sheet, r, c, after);
  }

  writeCell(sheet, r, c, data) {
    const tx = this.tx;
    const old = sheet.get(r, c);
    if (old) {
      if (old.anchor) {
        // Typing into a spilled area blocks the spill.
        tx.formulas.push(old.anchor);
      } else if (old.f != null) {
        this.unregister(old);
        if (old.spill) { const anchor = old; this.clearSpillNow(anchor); }
      }
    }
    if (!data) {
      if (old) sheet.del(r, c);
    } else {
      const cell = new Cell(data.f != null ? null : valueFromJSON(data.v));
      cell.s = data.s || 0; cell.n = data.n || null;
      if (data.f != null) {
        cell.f = data.f;
        this.parseInto(cell);
        sheet.put(r, c, cell);
        this.register(cell, sheet, r, c);
        cell.dirty = true;
        tx.formulas.push(cell);
      } else sheet.put(r, c, cell);
    }
    tx.changed.push({ sheet, r, c });
    this.track(sheet, r, c);
  }

  clearSpillNow(anchor) {
    const sp = anchor.spill;
    const sh = anchor.sh;
    for (let i = 0; i < sp.rows; i++) for (let j = 0; j < sp.cols; j++) {
      if (!i && !j) continue;
      const g = sh.get(anchor.r + i, anchor.c + j);
      if (g && g.anchor === anchor) { sh.del(anchor.r + i, anchor.c + j); this.tx.changed.push({ sheet: sh, r: anchor.r + i, c: anchor.c + j }); }
    }
    anchor.spill = null;
  }

  // Sheet or book property (sheet null = book). Values are cloned.
  setProp(sheet, k, value) {
    const before = clone(this.readProp(sheet, k));
    const after = clone(value);
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    this.record({ t: 'prop', sid: sheet ? sheet.id : 0, key: k, before, after });
    this.writeProp(sheet, k, clone(after));
  }
  readProp(sheet, k) {
    if (!sheet) {
      if (k === 'names') return namesJSON(this);
      return this.props[k];
    }
    const v = sheet[k];
    if (v instanceof Map) return Object.fromEntries(v);
    if (v instanceof Set) return [...v];
    return v;
  }
  writeProp(sheet, k, v) {
    if (!sheet) {
      if (k === 'names') { loadNames(this, v); this.tx.structural = true; }
      else this.props[k] = v;
      this.trackBook();
      return;
    }
    const cur = sheet[k];
    if (cur instanceof Map) sheet[k] = new Map(Object.entries(v || {}).map(([a, b]) => [+a, b]));
    else if (cur instanceof Set) sheet[k] = new Set(v || []);
    else sheet[k] = v;
    if (k === 'name') {
      this.reindex();
      this.tx.structural = true;
    }
    if (['colW', 'rowH', 'hiddenRows', 'hiddenCols', 'filterRows', 'frozen', 'merges', 'defW', 'defH'].includes(k)) sheet.layoutVersion++;
    if (k === 'filterRows' || k === 'hiddenRows') this.tx.structural = this.tx.structural || this.hasSubtotals;
    if (k === 'merges') sheet._used = null;
    this.trackSheet(sheet);
  }

  // Moves cells for inserted (n > 0) or deleted (n < 0) rows/columns. No
  // formula is rewritten here; callers record that separately.
  shiftCells(sheet, axis, at, n) {
    if (axis === 'r') {
      if (n > 0) { if (sheet.rows.length > at) sheet.rows.splice(at, 0, ...new Array(n)); }
      else sheet.rows.splice(at, -n);
      const map = (m) => remap(m, at, n);
      sheet.rowH = remapMap(sheet.rowH, map); sheet.hiddenRows = remapSet(sheet.hiddenRows, map); sheet.filterRows = remapSet(sheet.filterRows, map);
    } else {
      for (const row of sheet.rows) {
        if (!row) continue;
        if (n > 0) { if (row.length > at) row.splice(at, 0, ...new Array(n)); }
        else row.splice(at, -n);
      }
      const map = (m) => remap(m, at, n);
      sheet.colW = remapMap(sheet.colW, map); sheet.hiddenCols = remapSet(sheet.hiddenCols, map);
    }
    sheet._used = null; sheet.layoutVersion++;
    this.record({ t: 'shift', sid: sheet.id, axis, at, n });
    this.tx.structural = true;
    this.trackFull();
  }

  // Reorders rows r1.. within columns c1..c2: new row i takes old row perm[i].
  permuteRows(sheet, r1, c1, c2, perm) {
    const whole = c1 === 0 && c2 >= MAXC - 1;
    const old = [];
    for (let i = 0; i < perm.length; i++) {
      const row = sheet.rows[r1 + i];
      old.push(whole ? row : row ? row.slice(c1, c2 + 1) : undefined);
    }
    for (let i = 0; i < perm.length; i++) {
      const src = old[perm[i]];
      if (whole) { if (src) sheet.rows[r1 + i] = src; else delete sheet.rows[r1 + i]; continue; }
      let row = sheet.rows[r1 + i];
      if (!row && !src) continue;
      if (!row) row = sheet.rows[r1 + i] = [];
      for (let c = c1; c <= c2; c++) { const x = src ? src[c - c1] : undefined; if (x === undefined) delete row[c]; else row[c] = x; }
    }
    sheet._used = null;
    this.record({ t: 'perm', sid: sheet.id, r1, c1, c2, perm });
    this.tx.structural = true;
    this.trackFull();
  }

  insertSheetRaw(data, index) {
    const sh = sheetFromJSON(this, data);
    this.sheets.splice(Math.min(index, this.sheets.length), 0, sh);
    this.nextSheetId = Math.max(this.nextSheetId, sh.id + 1);
    this.reindex();
    this.tx.structural = true;
    this.trackFull();
    return sh;
  }
  removeSheetRaw(id) {
    const i = this.sheets.findIndex((s) => s.id === id);
    if (i >= 0) this.sheets.splice(i, 1);
    this.reindex();
    this.tx.structural = true;
    this.trackFull();
  }
  reorderRaw(ids) {
    this.sheets.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    this.reindex();
    this.tx.structural = true;
    this.changes.order = true;
  }

  addSheet(name, index = this.sheets.length, data = null) {
    const id = this.nextSheetId++;
    const d = data ? { ...data, id, name } : { id, name, cells: [] };
    this.record({ t: 'sheet', add: true, sid: id, data: d, index });
    return this.insertSheetRaw(d, index);
  }
  removeSheet(sheet) {
    const index = this.sheets.indexOf(sheet);
    const data = sheetJSON(sheet);
    this.record({ t: 'sheet', add: false, sid: sheet.id, data, index });
    this.removeSheetRaw(sheet.id);
  }
  moveSheet(sheet, to) {
    const before = this.sheets.map((s) => s.id);
    const list = this.sheets.filter((s) => s !== sheet);
    list.splice(to, 0, sheet);
    const after = list.map((s) => s.id);
    this.record({ t: 'order', before, after });
    this.reorderRaw(after);
  }

  // ---- higher level edits ----

  // Rewrites every formula (and names, CF, validation) for a structural change.
  rewriteFormulas(fn) {
    for (const sh of this.sheets) {
      sh.each(0, 0, MAXR, MAXC, (cell, r, c) => {
        if (cell.f == null || cell.anchor) return;
        const nf = fn(cell.f, sh);
        if (nf !== cell.f) this.setCell(sh, r, c, { ...snap(cell), f: nf });
      });
    }
    const names = namesJSON(this);
    let changed = false;
    for (const n of names) {
      const sh = n.sheet ? this.sheetById(n.sheet) : null;
      const nt = fn(n.text, sh);
      if (nt !== n.text) { n.text = nt; changed = true; }
    }
    if (changed) this.setProp(null, 'names', names);
  }

  insertRows(sheet, at, n) { this.structural(sheet, 'r', at, n); }
  deleteRows(sheet, at, n) { this.structural(sheet, 'r', at, -n); }
  insertCols(sheet, at, n) { this.structural(sheet, 'c', at, n); }
  deleteCols(sheet, at, n) { this.structural(sheet, 'c', at, -n); }

  structural(sheet, axis, at, n) {
    if (n < 0) {
      // Clear the removed cells first so undo restores them.
      const d = -n;
      const [r1, c1, r2, c2] = axis === 'r' ? [at, 0, at + d - 1, MAXC] : [0, at, MAXR, at + d - 1];
      const victims = [];
      sheet.each(r1, c1, r2, c2, (cell, r, c) => { if (!cell.anchor) victims.push([r, c]); });
      for (const [r, c] of victims) this.setCell(sheet, r, c, null);
    }
    this.shiftCells(sheet, axis, at, n);
    this.rewriteFormulas((text, sh) => adjustFormula(text, sheet.name, sh === sheet, axis, at, n));
    // Sheet features that hold ranges.
    const adj = (rg) => adjustRange(rg, axis, at, n);
    this.setProp(sheet, 'merges', sheet.merges.map(adj).filter((m) => m && (m.r2 > m.r1 || m.c2 > m.c1)));
    this.setProp(sheet, 'cf', sheet.cf.map((x) => ({ ...x, ranges: x.ranges.map(adj).filter(Boolean) })).filter((x) => x.ranges.length));
    this.setProp(sheet, 'dv', sheet.dv.map((x) => ({ ...x, ranges: x.ranges.map(adj).filter(Boolean) })).filter((x) => x.ranges.length));
    this.setProp(sheet, 'tables', sheet.tables.map((x) => { const r = adj(x); return r && { ...x, ...r }; }).filter(Boolean));
    if (sheet.filter) { const r = adj(sheet.filter); this.setProp(sheet, 'filter', r ? { ...sheet.filter, ...r, cols: shiftKeys(sheet.filter.cols, axis === 'c' ? at - sheet.filter.c1 : null, n) } : null); }
    const fr = sheet.frozen;
    if (axis === 'r' && fr.r > at) this.setProp(sheet, 'frozen', { ...fr, r: Math.max(at, fr.r + n) });
    if (axis === 'c' && fr.c > at) this.setProp(sheet, 'frozen', { ...fr, c: Math.max(at, fr.c + n) });
    this.setProp(sheet, 'charts', sheet.charts.map((ch) => ({ ...ch, series: ch.series.map((s) => ({ ...s, ref: s.ref && adjustFormula(s.ref, sheet.name, false, axis, at, n), name: s.name && adjustFormula(s.name, sheet.name, false, axis, at, n) })), cats: ch.cats && adjustFormula(ch.cats, sheet.name, false, axis, at, n) })));
  }

  renameSheet(sheet, name) {
    const old = sheet.name;
    this.rewriteFormulas((text) => renameSheetIn(text, old, name));
    this.setProp(sheet, 'name', name);
    for (const sh of this.sheets) {
      if (!sh.charts.length) continue;
      this.setProp(sh, 'charts', sh.charts.map((ch) => ({ ...ch, cats: ch.cats && renameSheetIn(ch.cats, old, name), series: ch.series.map((s) => ({ ...s, ref: s.ref && renameSheetIn(s.ref, old, name), name: s.name && renameSheetIn(s.name, old, name) })) })));
    }
  }

  // Formula text for a cell copied from (r0,c0) to (r,c).
  static moveFormula(text, dr, dc) { return shiftFormula(text, dr, dc); }

  // Value typed into a cell, with Excel's number recognition. Returns the
  // cell data to store and the number format to apply, if any.
  static entry(text) {
    if (typeof text === 'string' && text.length > 1 && text[0] === '=' ) return { f: text.slice(1) };
    if (typeof text === 'string' && text.length > 1 && (text[0] === '+' || text[0] === '-') && /[A-Za-z(]/.test(text) && !/^[+-][\d.,\s$%]+$/.test(text)) {
      try { parse(text); return { f: text }; } catch { /* plain text */ }
    }
    return parseInput(text);
  }

  // ---- change tracking (autosave) ----
  resetTracking() {
    this.changes = { cells: new Map(), sheets: new Set(), book: false, order: false, full: false, stylesFrom: this.styles ? this.styles.length : 1 };
  }
  track(sheet, r, c, computed) {
    if (computed) return; // spilled values are recalculated on load
    if (this.changes.full) return;
    const m = this.changes.cells;
    m.set(key(sheet.id, r, c), [sheet, r, c]);
    if (m.size > 20000) this.changes.full = true;
  }
  trackSheet(sheet) { this.changes.sheets.add(sheet.id); }
  trackBook() { this.changes.book = true; }
  trackFull() { this.changes.full = true; }
  get dirty() {
    const ch = this.changes;
    return ch.full || ch.book || ch.order || ch.cells.size > 0 || ch.sheets.size > 0 || this.styles.length > ch.stylesFrom;
  }
  // A small patch with what changed since the last save, or null when a
  // full snapshot is needed.
  takePatch() {
    const ch = this.changes;
    if (ch.full) return null;
    const cells = [];
    for (const [sheet, r, c] of ch.cells.values()) {
      if (!this.sheets.includes(sheet)) continue;
      const cell = sheet.get(r, c);
      cells.push([sheet.id, r, c, cell && !cell.anchor ? cellJSON(cell) : 0]);
    }
    const p = { cells };
    if (this.styles.length > ch.stylesFrom) p.styles = { from: ch.stylesFrom, list: this.styles.slice(ch.stylesFrom) };
    if (ch.sheets.size) p.sheets = [...ch.sheets].map((id) => this.sheetById(id)).filter(Boolean).map((s) => sheetJSON(s, false));
    if (ch.order) p.order = this.sheets.map((s) => s.id);
    if (ch.book) { p.props = this.props; p.names = namesJSON(this); }
    return p;
  }
  applyPatch(p) {
    if (p.styles) {
      this.styles.length = Math.min(this.styles.length, p.styles.from);
      for (const s of p.styles.list) { this.styleKeys.set(JSON.stringify(s), this.styles.length); this.styles.push(Object.freeze(s)); }
    }
    if (p.sheets) for (const m of p.sheets) {
      let sh = this.sheetById(m.id);
      if (!sh) { sh = new Sheet(this, m.id, m.name); this.sheets.push(sh); this.nextSheetId = Math.max(this.nextSheetId, m.id + 1); }
      applySheetMeta(sh, m);
    }
    if (p.order) this.sheets = p.order.map((id) => this.sheetById(id)).filter(Boolean);
    if (p.props) this.props = p.props;
    if (p.names) loadNames(this, p.names);
    for (const [sid, r, c, data] of p.cells || []) {
      const sh = this.sheetById(sid);
      if (!sh) continue;
      if (!data) sh.del(r, c);
      else sh.put(r, c, cellFromJSON(data));
    }
    this.reindex();
  }

  toJSON() {
    return { format: FORMAT, props: this.props, styles: this.styles, names: namesJSON(this), sheets: this.sheets.map((s) => sheetJSON(s)), nextSheetId: this.nextSheetId };
  }
  static fromJSON(j) {
    const b = new Book();
    if (j.format > FORMAT) throw new Error('This workbook was saved by a newer version of Sheets.');
    b.props = j.props || { calc: 'auto' };
    b.styles = [];
    b.styleKeys = new Map();
    for (const s of j.styles || [{}]) { b.styleKeys.set(JSON.stringify(s), b.styles.length); b.styles.push(Object.freeze(s)); }
    if (!b.styles.length) { b.styles.push({}); b.styleKeys.set('{}', 0); }
    for (const sj of j.sheets || []) b.sheets.push(sheetFromJSON(b, sj));
    b.nextSheetId = Math.max(j.nextSheetId || 1, ...b.sheets.map((s) => s.id + 1));
    b.reindex();
    loadNames(b, j.names || []);
    b.resetTracking();
    return b;
  }
  static blank(name = 'Sheet 1') {
    const b = new Book();
    b.sheets.push(new Sheet(b, b.nextSheetId++, name));
    b.reindex();
    b.resetTracking();
    return b;
  }
}

export function snap(cell) { return { v: cell.f != null ? null : valueJSON(cell.v), f: cell.f, s: cell.s || 0, n: cell.n || null }; }
function sameSnap(a, b) {
  if (!a || !b) return a === b;
  return a.f === b.f && a.s === b.s && a.n === b.n && JSON.stringify(a.v) === JSON.stringify(b.v);
}
function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
function invert(p) { const q = new Array(p.length); p.forEach((x, i) => { q[x] = i; }); return q; }

function remap(i, at, n) {
  if (n > 0) return i >= at ? i + n : i;
  const d = -n;
  if (i >= at && i < at + d) return -1;
  return i >= at + d ? i - d : i;
}
function remapMap(m, f) { const out = new Map(); for (const [k, v] of m) { const k2 = f(k); if (k2 >= 0) out.set(k2, v); } return out; }
function remapSet(s, f) { const out = new Set(); for (const k of s) { const k2 = f(k); if (k2 >= 0) out.add(k2); } return out; }
function shiftKeys(obj, at, n) {
  if (!obj || at == null) return obj;
  const out = {};
  for (const k of Object.keys(obj)) { const k2 = remap(+k, at, n); if (k2 >= 0) out[k2] = obj[k]; }
  return out;
}
export function adjustRange(rg, axis, at, n) {
  const [k1, k2] = axis === 'r' ? ['r1', 'r2'] : ['c1', 'c2'];
  let a = rg[k1], b = rg[k2];
  if (n > 0) { if (a >= at) a += n; if (b >= at) b += n; }
  else {
    const d = -n, end = at + d - 1;
    if (a >= at && b <= end) return null;
    a = a < at ? a : a > end ? a - d : at;
    b = b < at ? b : b > end ? b - d : at - 1;
    if (b < a) return null;
  }
  return { ...rg, [k1]: a, [k2]: b };
}

// ---- sheet (de)serialisation ------------------------------------------------------------------

const META = ['color', 'hidden', 'frozen', 'merges', 'cf', 'dv', 'filter', 'charts', 'tables', 'pivots', 'gridlines', 'defW', 'defH', 'print'];
export function sheetJSON(sh, withCells = true) {
  const j = { id: sh.id, name: sh.name };
  for (const k of META) j[k] = sh[k];
  j.colW = Object.fromEntries(sh.colW); j.rowH = Object.fromEntries(sh.rowH);
  j.hiddenRows = [...sh.hiddenRows]; j.hiddenCols = [...sh.hiddenCols]; j.filterRows = [...sh.filterRows];
  if (withCells) {
    const rows = [];
    sh.rows.forEach((row, r) => {
      const out = [];
      row.forEach((cell, c) => { if (!cell.anchor) out.push([c, ...cellJSON(cell)]); });
      if (out.length) rows.push([r, out]);
    });
    j.cells = rows;
  }
  return j;
}
function applySheetMeta(sh, j) {
  sh.name = j.name;
  for (const k of META) if (j[k] !== undefined) sh[k] = j[k];
  sh.colW = new Map(Object.entries(j.colW || {}).map(([a, b]) => [+a, b]));
  sh.rowH = new Map(Object.entries(j.rowH || {}).map(([a, b]) => [+a, b]));
  sh.hiddenRows = new Set(j.hiddenRows || []); sh.hiddenCols = new Set(j.hiddenCols || []); sh.filterRows = new Set(j.filterRows || []);
  sh.frozen = sh.frozen || { r: 0, c: 0 };
  sh.print = { area: null, fit: 'width', gridlines: false, landscape: false, repeatRows: 0, ...(sh.print || {}) };
  for (const k of ['merges', 'cf', 'dv', 'charts', 'tables', 'pivots']) if (!Array.isArray(sh[k])) sh[k] = [];
  sh.layoutVersion++;
}
function cellFromJSON(a) {
  const [v, f, s, n] = a;
  const cell = new Cell(f ? null : valueFromJSON(v));
  if (f) cell.f = f;
  cell.s = s || 0; cell.n = n || null;
  return cell;
}
export function sheetFromJSON(book, j) {
  const sh = new Sheet(book, j.id, j.name);
  applySheetMeta(sh, j);
  for (const [r, cells] of j.cells || []) {
    const row = sh.rows[r] = [];
    for (const a of cells) row[a[0]] = cellFromJSON(a.slice(1));
  }
  return sh;
}

function namesJSON(book) {
  return [...book.names.values()].map((n) => ({ name: n.name, text: n.text, sheet: n.sheetId || null, comment: n.comment || undefined }));
}
function loadNames(book, list) {
  book.names = new Map();
  for (const n of list || []) {
    let ast = null;
    try { ast = parse(n.text); } catch { ast = null; }
    const k = (n.sheet ? n.sheet + '!' : '') + n.name.toUpperCase();
    book.names.set(k, { name: n.name, text: n.text, sheetId: n.sheet || null, ast, comment: n.comment });
  }
}

export { tokenize, FUNCS };

// Lookup, reference and dynamic array functions.
import { def, alias, toArr, ev, val, refToArr, evaluate, ERR, isErr, Arr, Ref, compare, wildcard, hasWild, MAXR, MAXC, applyLambda } from './eval.js';
import { toStr, toNum, typeRank, colName, quoteSheet, round15, parseRange, parseCell } from './core.js';
import { parse } from './parser.js';

// ---- lookup vectors over references without copying them -----------------------

class Vec {
  // A single row or column of a Ref or Arr.
  constructor(src, ctx) {
    this.ctx = ctx;
    if (src instanceof Ref) {
      this.ref = src;
      this.horiz = src.rows === 1 && src.cols > 1;
      this.len = this.horiz ? src.cols : src.rows;
      // Do not walk past the used area of a whole-column reference.
      const used = src.sheet.usedSize();
      if (!this.horiz && src.rows > 1000) this.len = Math.max(0, Math.min(this.len, used.rows - src.r1));
      if (this.horiz && src.cols > 100) this.len = Math.max(0, Math.min(this.len, used.cols - src.c1));
    } else {
      const a = src instanceof Arr ? src : new Arr(1, 1, [src]);
      this.arr = a;
      this.horiz = a.rows === 1 && a.cols > 1;
      this.len = this.horiz ? a.cols : a.rows;
    }
  }
  get(i) {
    if (this.ref) {
      const r = this.ref;
      return this.horiz ? this.ctx.book.cellValue(r.sheet, r.r1, r.c1 + i, this.ctx) : this.ctx.book.cellValue(r.sheet, r.r1 + i, r.c1, this.ctx);
    }
    return this.horiz ? this.arr.data[i] : this.arr.data[i * this.arr.cols];
  }
}

const keyOf = (v) => (typeof v === 'number' ? 'n' + round15(v) : typeof v === 'string' ? 's' + v.toLowerCase() : typeof v === 'boolean' ? 'b' + v : null);

// Exact-match index of a vector, cached for one calculation pass.
function exactFind(vec, v, last) {
  const ctx = vec.ctx, book = ctx.book;
  if (vec.ref && vec.len > 64) {
    if (book._lcGen !== book.calcCount) { book._lc = new Map(); book._lcGen = book.calcCount; }
    const r = vec.ref;
    const k = `${r.sheet.id}:${r.r1}:${r.c1}:${vec.horiz ? 'h' : 'v'}:${vec.len}:${last ? 1 : 0}`;
    let idx = book._lc.get(k);
    if (!idx) {
      const before = ctx.needs.length;
      const m = new Map();
      for (let i = 0; i < vec.len; i++) {
        const kk = keyOf(vec.get(i));
        if (kk !== null && (last || !m.has(kk))) m.set(kk, i);
      }
      if (ctx.needs.length > before) return -1;
      idx = m;
      if (book._lc.size > 200) book._lc.clear();
      book._lc.set(k, idx);
    }
    const kk = keyOf(v);
    const i = kk === null ? undefined : idx.get(kk);
    return i === undefined ? -1 : i;
  }
  if (last) { for (let i = vec.len - 1; i >= 0; i--) if (eq(vec.get(i), v)) return i; return -1; }
  for (let i = 0; i < vec.len; i++) if (eq(vec.get(i), v)) return i;
  return -1;
}
const eq = (a, b) => typeRank(a) === typeRank(b) && a !== null && compare(a, b) === 0;

function wildFind(vec, pattern, last) {
  const re = wildcard(pattern);
  if (last) { for (let i = vec.len - 1; i >= 0; i--) { const x = vec.get(i); if (typeof x === 'string' && re.test(x)) return i; } return -1; }
  for (let i = 0; i < vec.len; i++) { const x = vec.get(i); if (typeof x === 'string' && re.test(x)) return i; }
  return -1;
}

// Binary search like Excel: the last position whose value is <= v (asc)
// among values of the same type.
function binFind(vec, v, desc) {
  let lo = 0, hi = vec.len - 1, best = -1;
  const t = typeRank(v);
  while (lo <= hi) {
    let mid = (lo + hi) >> 1;
    let x = vec.get(mid);
    // Skip blanks and other types towards lo.
    let m2 = mid;
    while (m2 >= lo && typeRank(x) !== t) { m2--; if (m2 >= lo) x = vec.get(m2); }
    if (m2 < lo) { lo = mid + 1; continue; }
    const c = compare(x, v);
    if (desc ? c >= 0 : c <= 0) { best = m2; lo = mid + 1; if (c === 0 && !desc) { /* keep going for last equal */ } }
    else hi = m2 - 1;
  }
  return best;
}

function lookupValue(v) { if (v === null) return 0; return v; }

def('VLOOKUP', 'vrn|b', ([v, table, col, approx = true], ctx) => hvlookup(v, table, col, approx, ctx, false));
def('HLOOKUP', 'vrn|b', ([v, table, row, approx = true], ctx) => hvlookup(v, table, row, approx, ctx, true));
function hvlookup(v, table, n, approx, ctx, h) {
  if (isErr(v)) return v;
  v = lookupValue(v);
  n = Math.trunc(n);
  const dims = table instanceof Ref ? [table.rows, table.cols] : table instanceof Arr ? [table.rows, table.cols] : [1, 1];
  if (n < 1) return ERR.VALUE;
  if (n > (h ? dims[0] : dims[1])) return ERR.REF;
  let keyVec;
  if (table instanceof Ref) keyVec = new Vec(h ? new Ref(table.sheet, table.r1, table.c1, table.r1, table.c2) : new Ref(table.sheet, table.r1, table.c1, table.r2, table.c1), ctx);
  else { const a = toArr(table, ctx); keyVec = new Vec(h ? new Arr(1, a.cols, a.data.slice(0, a.cols)) : new Arr(a.rows, 1, a.to2D().map((r) => r[0])), ctx); }
  let i;
  if (approx) i = binFind(keyVec, v, false);
  else i = typeof v === 'string' && hasWild(v) ? wildFind(keyVec, v, false) : exactFind(keyVec, v, false);
  if (i < 0) return ERR.NA;
  if (table instanceof Ref) return h ? ctx.book.cellValue(table.sheet, table.r1 + n - 1, table.c1 + i, ctx) : ctx.book.cellValue(table.sheet, table.r1 + i, table.c1 + n - 1, ctx);
  const a = toArr(table, ctx);
  const x = h ? a.get(n - 1, i) : a.get(i, n - 1);
  return x === null ? 0 : x;
}

def('MATCH', 'vr|n', ([v, arr, type = 1], ctx) => {
  if (isErr(v)) return v;
  v = lookupValue(v);
  const vec = new Vec(arr instanceof Ref || arr instanceof Arr ? arr : toArr(arr, ctx), ctx);
  if ((arr instanceof Ref && arr.rows > 1 && arr.cols > 1) || (arr instanceof Arr && arr.rows > 1 && arr.cols > 1)) return ERR.NA;
  let i;
  if (type === 0) i = typeof v === 'string' && hasWild(v) ? wildFind(vec, v, false) : exactFind(vec, v, false);
  else if (type > 0) i = binFind(vec, v, false);
  else i = binFind(vec, v, true);
  return i < 0 ? ERR.NA : i + 1;
});

function xfind(vec, v, mode, search) {
  if (mode === 2 && typeof v === 'string') return search < 0 ? wildFind(vec, v, true) : wildFind(vec, v, false);
  if (Math.abs(search) === 2) {
    // Binary search; exact or next.
    const desc = search === -2;
    let i = binFind(vec, v, desc);
    if (i >= 0 && compare(vec.get(i), v) === 0) return i;
    if (mode === 0) return -1;
    if (mode === -1) return desc ? (i + 1 < vec.len ? i + 1 : -1) : i;
    if (mode === 1) return desc ? i : i + 1 < vec.len ? i + 1 : -1;
    return -1;
  }
  const exact = exactFind(vec, v, search < 0);
  if (exact >= 0 || mode === 0) return exact;
  // Next smaller (-1) or next larger (1).
  let best = -1;
  for (let k = 0; k < vec.len; k++) {
    const i = search < 0 ? vec.len - 1 - k : k;
    const x = vec.get(i);
    if (typeRank(x) !== typeRank(v)) continue;
    const c = compare(x, v);
    if (mode === -1 && c < 0 && (best < 0 || compare(x, vec.get(best)) > 0)) best = i;
    if (mode === 1 && c > 0 && (best < 0 || compare(x, vec.get(best)) < 0)) best = i;
  }
  return best;
}
def('XLOOKUP', 'vrr|vnn', ([v, look, ret, nf, mode = 0, search = 1], ctx) => {
  if (isErr(v)) return v;
  v = lookupValue(v);
  const vec = new Vec(look, ctx);
  const i = xfind(vec, v, Math.trunc(mode ?? 0), Math.trunc(search ?? 1));
  if (i < 0) return nf !== undefined && nf !== null ? val(nf, ctx) : ERR.NA;
  if (ret instanceof Ref) {
    if (vec.horiz) return new Ref(ret.sheet, ret.r1, ret.c1 + i, ret.r2, ret.c1 + i);
    return new Ref(ret.sheet, ret.r1 + i, ret.c1, ret.r1 + i, ret.c2);
  }
  const a = toArr(ret, ctx);
  if (vec.horiz) return new Arr(a.rows, 1, Array.from({ length: a.rows }, (_, r) => a.get(r, i)));
  return new Arr(1, a.cols, Array.from({ length: a.cols }, (_, c) => a.get(i, c)));
});
def('XMATCH', 'vr|nn', ([v, look, mode = 0, search = 1], ctx) => {
  if (isErr(v)) return v;
  const i = xfind(new Vec(look, ctx), lookupValue(v), Math.trunc(mode), Math.trunc(search));
  return i < 0 ? ERR.NA : i + 1;
});
def('LOOKUP', 'vr|r', ([v, look, res], ctx) => {
  if (isErr(v)) return v;
  let lv = look, rv = res;
  if (rv === undefined) {
    const a = look instanceof Ref ? look : toArr(look, ctx);
    const wide = a.cols > a.rows;
    if (a instanceof Ref) { lv = wide ? new Ref(a.sheet, a.r1, a.c1, a.r1, a.c2) : new Ref(a.sheet, a.r1, a.c1, a.r2, a.c1); rv = wide ? new Ref(a.sheet, a.r2, a.c1, a.r2, a.c2) : new Ref(a.sheet, a.r1, a.c2, a.r2, a.c2); }
    else { const d = a.to2D(); lv = wide ? new Arr(1, a.cols, d[0]) : new Arr(a.rows, 1, d.map((r) => r[0])); rv = wide ? new Arr(1, a.cols, d[a.rows - 1]) : new Arr(a.rows, 1, d.map((r) => r[a.cols - 1])); }
  }
  const i = binFind(new Vec(lv, ctx), v, false);
  if (i < 0) return ERR.NA;
  const out = new Vec(rv, ctx);
  return i < out.len ? out.get(i) : ERR.NA;
});

def('INDEX', 'rn|nn', ([src, row, col, area = 1], ctx) => {
  row = Math.trunc(row ?? 0); col = col === undefined || col === null ? undefined : Math.trunc(col);
  if (src instanceof Ref) {
    const r = src;
    if (col === undefined) { if (r.rows === 1) { col = row; row = 0; } else col = 0; }
    if (row < 0 || col < 0 || row > r.rows || col > r.cols) return ERR.REF;
    const r1 = row ? r.r1 + row - 1 : r.r1, r2 = row ? r1 : r.r2;
    const c1 = col ? r.c1 + col - 1 : r.c1, c2 = col ? c1 : r.c2;
    return new Ref(r.sheet, r1, c1, r2, c2);
  }
  const a = toArr(src, ctx);
  if (col === undefined) { if (a.rows === 1) { col = row; row = 0; } else col = 0; }
  if (row < 0 || col < 0 || row > a.rows || col > a.cols) return ERR.REF;
  if (row && col) return a.get(row - 1, col - 1);
  if (row) return new Arr(1, a.cols, a.data.slice((row - 1) * a.cols, row * a.cols));
  if (col) return new Arr(a.rows, 1, Array.from({ length: a.rows }, (_, i) => a.get(i, col - 1)));
  return a;
});
def('OFFSET', 'rnn|nn', ([ref, dr, dc, h, w]) => {
  if (!(ref instanceof Ref)) return ERR.VALUE;
  h = h === undefined || h === null ? ref.rows : Math.trunc(h);
  w = w === undefined || w === null ? ref.cols : Math.trunc(w);
  const r1 = ref.r1 + Math.trunc(dr), c1 = ref.c1 + Math.trunc(dc);
  if (h === 0 || w === 0) return ERR.REF;
  const r2 = r1 + (h > 0 ? h - 1 : h + 1), c2 = c1 + (w > 0 ? w - 1 : w + 1);
  const a = Math.min(r1, r2), b = Math.max(r1, r2), c = Math.min(c1, c2), d = Math.max(c1, c2);
  if (a < 0 || c < 0 || b >= MAXR || d >= MAXC) return ERR.REF;
  return new Ref(ref.sheet, a, c, b, d);
}, { volatile: true });
def('INDIRECT', 's|b', ([text, a1 = true], ctx) => {
  let t = text.trim();
  let sheet = ctx.sheet;
  const bang = t.lastIndexOf('!');
  if (bang > 0) {
    let name = t.slice(0, bang);
    if (name.startsWith("'") && name.endsWith("'")) name = name.slice(1, -1).replace(/''/g, "'");
    sheet = ctx.book.sheetByName(name);
    if (!sheet) return ERR.REF;
    t = t.slice(bang + 1);
  }
  if (!a1) {
    const m = /^R(\[?-?\d+\]?)?C(\[?-?\d+\]?)?$/i.exec(t);
    if (!m) return ERR.REF;
    const part = (s, base) => (!s ? base : s.startsWith('[') ? base + +s.slice(1, -1) : +s - 1);
    return new Ref(sheet, part(m[1], ctx.r), part(m[2], ctx.c));
  }
  const rg = parseRange(t);
  if (rg) return new Ref(sheet, rg.r1, rg.c1, rg.r2, rg.c2);
  const nm = ctx.book.nameLookup(t, sheet);
  if (nm && nm.ast) { const v = ev(nm.ast, { ...ctx, sheet: nm.sheet || ctx.sheet }); if (v instanceof Ref) return v; }
  return ERR.REF;
}, { volatile: true });
def('ROW', '|r', ([ref], ctx) => {
  if (ref === undefined || ref === null) return ctx.r + 1;
  if (!(ref instanceof Ref)) return ERR.VALUE;
  if (ref.rows === 1) return ref.r1 + 1;
  return new Arr(ref.rows, 1, Array.from({ length: Math.min(ref.rows, 1e6) }, (_, i) => ref.r1 + i + 1));
});
def('COLUMN', '|r', ([ref], ctx) => {
  if (ref === undefined || ref === null) return ctx.c + 1;
  if (!(ref instanceof Ref)) return ERR.VALUE;
  if (ref.cols === 1) return ref.c1 + 1;
  return new Arr(1, ref.cols, Array.from({ length: ref.cols }, (_, i) => ref.c1 + i + 1));
});
const dims = (x, ctx) => (x instanceof Ref ? [x.rows, x.cols] : x instanceof Arr ? [x.rows, x.cols] : isErr(x) ? x : [1, 1]);
def('ROWS', 'r', ([x], ctx) => { const d = dims(x, ctx); return isErr(d) ? d : d[0]; });
def('COLUMNS', 'r', ([x], ctx) => { const d = dims(x, ctx); return isErr(d) ? d : d[1]; });
def('AREAS', 'r', ([x]) => (x instanceof Ref ? 1 : ERR.VALUE));
def('ADDRESS', 'nn|nbs', ([r, c, abs = 1, a1 = true, sheet]) => {
  r = Math.trunc(r); c = Math.trunc(c);
  if (r < 1 || c < 1 || r > MAXR || c > MAXC) return ERR.VALUE;
  abs = Math.trunc(abs);
  let s;
  if (a1) s = (abs === 1 || abs === 3 ? '$' : '') + colName(c - 1) + (abs === 1 || abs === 2 ? '$' : '') + r;
  else s = 'R' + (abs === 1 || abs === 2 ? r : '[' + r + ']') + 'C' + (abs === 1 || abs === 3 ? c : '[' + c + ']');
  return sheet !== undefined && sheet !== null && sheet !== '' ? quoteSheet(sheet) + '!' + s : s;
});
def('CHOOSE', 'nr*', ([i, ...xs]) => { i = Math.trunc(i); return i < 1 || i > xs.length ? ERR.VALUE : xs[i - 1]; });
def('HYPERLINK', 'v|v', ([url, name]) => (name === undefined || name === null ? url : name));
def('FORMULATEXT', 'r', ([ref]) => { if (!(ref instanceof Ref)) return ERR.NA; const c = ref.sheet.get(ref.r1, ref.c1); return c && c.f != null ? '=' + c.f : ERR.NA; });

// ---- dynamic arrays ----
def('TRANSPOSE', 'r', ([x], ctx) => {
  const a = toArr(x, ctx);
  const out = new Arr(a.cols, a.rows);
  for (let i = 0; i < a.rows; i++) for (let j = 0; j < a.cols; j++) out.data[j * a.rows + i] = a.data[i * a.cols + j] ?? 0;
  return out;
});
function sortKeyCmp(a, b) {
  // Excel SORT order: numbers, text, logicals, errors, blanks last.
  const ra = a === null ? 5 : typeRank(a), rb = b === null ? 5 : typeRank(b);
  if (ra !== rb) return ra - rb;
  return compare(a, b);
}
def('SORT', 'r|nnb', ([x, idx = 1, order = 1, byCol = false], ctx) => {
  const a = toArr(x, ctx);
  idx = Math.trunc(idx ?? 1); order = order ?? 1;
  if (order !== 1 && order !== -1) return ERR.VALUE;
  const rows = byCol ? transpose2(a) : a.to2D();
  if (idx < 1 || idx > (rows[0] || []).length) return ERR.VALUE;
  const perm = rows.map((_, i) => i).sort((p, q) => sortKeyCmp(rows[p][idx - 1], rows[q][idx - 1]) * order || p - q);
  const out = Arr.from2D(perm.map((i) => rows[i]));
  return byCol ? Arr.from2D(transpose2(out)) : out;
});
function transpose2(a) { const out = []; for (let j = 0; j < a.cols; j++) { const r = []; for (let i = 0; i < a.rows; i++) r.push(a.data[i * a.cols + j]); out.push(r); } return out; }
def('SORTBY', 'rr|r*', ([x, ...rest], ctx) => {
  const a = toArr(x, ctx);
  const keys = [];
  for (let i = 0; i < rest.length; i += 2) {
    const k = toArr(rest[i], ctx);
    const o = rest[i + 1] === undefined ? 1 : Math.trunc(toNum(val(rest[i + 1], ctx)));
    if (k.data.length !== a.rows && k.data.length !== a.cols) return ERR.VALUE;
    keys.push([k.data, o === -1 ? -1 : 1]);
  }
  const byCol = keys[0][0].length !== a.rows || (a.rows === 1 && a.cols > 1);
  const rows = byCol ? transpose2(a) : a.to2D();
  const perm = rows.map((_, i) => i).sort((p, q) => { for (const [k, o] of keys) { const c = sortKeyCmp(k[p], k[q]) * o; if (c) return c; } return p - q; });
  const out = Arr.from2D(perm.map((i) => rows[i]));
  return byCol ? Arr.from2D(transpose2(out)) : out;
});
def('FILTER', 'rr|v', ([x, inc, empty], ctx) => {
  const a = toArr(x, ctx), m = toArr(inc, ctx);
  const truthy = (v) => { if (isErr(v)) throw v; return typeof v === 'number' ? v !== 0 : typeof v === 'boolean' ? v : typeof v === 'string' ? (() => { throw ERR.VALUE; })() : false; };
  let out;
  if (m.cols === 1 && m.rows === a.rows) {
    const rows = a.to2D().filter((_, i) => truthy(m.data[i]));
    out = rows.length ? Arr.from2D(rows) : null;
  } else if (m.rows === 1 && m.cols === a.cols) {
    const keep = m.data.map(truthy);
    const rows = a.to2D().map((r) => r.filter((_, j) => keep[j]));
    out = rows[0].length ? Arr.from2D(rows) : null;
  } else return ERR.VALUE;
  if (!out) return empty !== undefined && empty !== null ? empty : ERR.CALC;
  return out;
});
def('UNIQUE', 'r|bb', ([x, byCol = false, once = false], ctx) => {
  const a = toArr(x, ctx);
  const rows = byCol ? transpose2(a) : a.to2D();
  const counts = new Map(), order = [];
  for (const r of rows) {
    const k = r.map((v) => (v === null ? 'e' : keyOf(v) ?? (isErr(v) ? 'x' + v.code : ''))).join('\u0001');
    if (!counts.has(k)) { counts.set(k, 0); order.push([k, r]); }
    counts.set(k, counts.get(k) + 1);
  }
  const res = order.filter(([k]) => !once || counts.get(k) === 1).map(([, r]) => r);
  if (!res.length) return ERR.CALC;
  const out = Arr.from2D(res);
  return byCol ? Arr.from2D(transpose2(out)) : out;
});
def('TAKE', 'rn|n', ([x, r, c], ctx) => {
  const a = toArr(x, ctx); const d = a.to2D();
  let rows = d;
  if (r !== undefined && r !== null) { r = Math.trunc(r); if (!r) return ERR.CALC; rows = r > 0 ? d.slice(0, r) : d.slice(r); }
  if (c !== undefined && c !== null) { c = Math.trunc(c); if (!c) return ERR.CALC; rows = rows.map((row) => (c > 0 ? row.slice(0, c) : row.slice(c))); }
  return Arr.from2D(rows);
});
def('DROP', 'rn|n', ([x, r, c], ctx) => {
  const a = toArr(x, ctx); let rows = a.to2D();
  if (r) { r = Math.trunc(r); rows = r > 0 ? rows.slice(r) : rows.slice(0, r); }
  if (c) { c = Math.trunc(c); rows = rows.map((row) => (c > 0 ? row.slice(c) : row.slice(0, c))); }
  if (!rows.length || !rows[0].length) return ERR.CALC;
  return Arr.from2D(rows);
});
def('CHOOSEROWS', 'rn*', ([x, ...idx], ctx) => {
  const d = toArr(x, ctx).to2D(), out = [];
  for (let i of idx) { i = Math.trunc(i); const k = i > 0 ? i - 1 : d.length + i; if (!i || k < 0 || k >= d.length) return ERR.VALUE; out.push(d[k]); }
  return Arr.from2D(out);
}, { noLift: true });
def('CHOOSECOLS', 'rn*', ([x, ...idx], ctx) => {
  const a = toArr(x, ctx), d = a.to2D(), ks = [];
  for (let i of idx) { i = Math.trunc(i); const k = i > 0 ? i - 1 : a.cols + i; if (!i || k < 0 || k >= a.cols) return ERR.VALUE; ks.push(k); }
  return Arr.from2D(d.map((r) => ks.map((k) => r[k])));
}, { noLift: true });
def('VSTACK', 'r*', (xs, ctx) => {
  const arrs = xs.map((x) => toArr(x, ctx)), w = Math.max(...arrs.map((a) => a.cols));
  const rows = [];
  for (const a of arrs) for (const r of a.to2D()) rows.push([...r, ...new Array(w - r.length).fill(ERR.NA)]);
  return Arr.from2D(rows);
});
def('HSTACK', 'r*', (xs, ctx) => {
  const arrs = xs.map((x) => toArr(x, ctx)), h = Math.max(...arrs.map((a) => a.rows));
  const rows = Array.from({ length: h }, () => []);
  for (const a of arrs) for (let i = 0; i < h; i++) for (let j = 0; j < a.cols; j++) rows[i].push(i < a.rows ? a.data[i * a.cols + j] : ERR.NA);
  return Arr.from2D(rows);
});
function flatten(x, ignore, byCol, ctx) {
  const a = toArr(x, ctx);
  const out = [];
  const push = (v) => { if ((ignore === 1 || ignore === 3) && v === null) return; if ((ignore === 2 || ignore === 3) && isErr(v)) return; out.push(v ?? 0); };
  if (byCol) { for (let j = 0; j < a.cols; j++) for (let i = 0; i < a.rows; i++) push(a.data[i * a.cols + j]); }
  else for (const v of a.data) push(v);
  return out;
}
def('TOCOL', 'r|nb', ([x, ig = 0, bc = false], ctx) => { const o = flatten(x, ig, bc, ctx); return o.length ? new Arr(o.length, 1, o) : ERR.CALC; });
def('TOROW', 'r|nb', ([x, ig = 0, bc = false], ctx) => { const o = flatten(x, ig, bc, ctx); return o.length ? new Arr(1, o.length, o) : ERR.CALC; });
function wrap(x, n, pad, cols, ctx) {
  const v = toArr(x, ctx).data; n = Math.trunc(n);
  if (n < 1) return ERR.NUM;
  const k = Math.ceil(v.length / n), out = [];
  for (let i = 0; i < k; i++) { const r = v.slice(i * n, i * n + n); while (r.length < n) r.push(pad ?? ERR.NA); out.push(r); }
  return cols ? Arr.from2D(transpose2(Arr.from2D(out))) : Arr.from2D(out);
}
def('WRAPROWS', 'rn|v', ([x, n, pad], ctx) => wrap(x, n, pad, false, ctx), { noLift: true });
def('WRAPCOLS', 'rn|v', ([x, n, pad], ctx) => wrap(x, n, pad, true, ctx), { noLift: true });
def('EXPAND', 'rn|nv', ([x, r, c, pad], ctx) => {
  const a = toArr(x, ctx);
  r = r == null ? a.rows : Math.trunc(r); c = c == null ? a.cols : Math.trunc(c);
  if (r < a.rows || c < a.cols) return ERR.VALUE;
  const out = new Arr(r, c);
  for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) out.data[i * c + j] = i < a.rows && j < a.cols ? a.data[i * a.cols + j] : pad ?? ERR.NA;
  return out;
}, { noLift: true });

// The formula evaluator and the function registry. Functions register with
// a signature so the evaluator can coerce arguments and apply scalar
// functions element by element over arrays (dynamic array behaviour).

import { ERR, XErr, isErr, Arr, Ref, toNum, toStr, toBool, compare, round15, MAXR, MAXC } from './core.js';

export const FUNCS = new Map();

// def(name, sig, fn, opts)
//  sig: string of argument kinds, one char each:
//    n number, s text, b boolean, v any scalar (blank stays null),
//    r reference/array/scalar kept as is, a any value (Ref turned into Arr),
//    lower-case after '|' are optional; a trailing '*' repeats the last kind.
//  e.g. "nn|n" = two numbers and an optional third.
//  opts.raw: fn(nodes, ctx) gets unevaluated argument nodes.
//  opts.volatile: recalculated on every change.
//  opts.noLift: do not lift scalar kinds over arrays.
export function def(name, sig, fn, opts = {}) {
  const [req, opt = ''] = sig.split('|');
  const repeat = (req + opt).endsWith('*');
  const kinds = (req + opt).replace('*', '').split('');
  const min = repeat && !opt ? req.replace('*', '').length : req.length;
  const max = repeat ? 255 : kinds.length;
  FUNCS.set(name, { name, kinds, min: repeat && opt === '' ? Math.max(0, min) : min, max, repeat, fn, ...opts });
}
export function alias(name, target) { FUNCS.set(name, { ...FUNCS.get(target), name }); }

// Raised (as a value, not thrown) when a function name is unknown.
const SCALAR = new Set(['n', 's', 'b', 'v']);

// ---- evaluation context --------------------------------------------------------
// ctx: { book, sheet, r, c, needs: [] , locals: Map|null }
// book.cellValue(sheet, r, c, ctx) returns the value of a cell, recording a
// pending dependency in ctx.needs when that cell must be calculated first.

export function evaluate(ast, ctx) {
  const v = ev(ast, ctx);
  return v instanceof Ref ? refValue(v, ctx) : v;
}

export function ev(n, ctx) {
  switch (n.t) {
    case 'num': return n.v;
    case 'str': return n.v;
    case 'bool': return n.v;
    case 'err': return errOf(n.v);
    case 'empty': return null;
    case 'paren': return ev(n.a, ctx);
    case 'ref': return makeRef(n.ref, ctx);
    case 'name': return evName(n, ctx);
    case 'arr': return Arr.from2D(n.rows);
    case 'neg': return unaryOp(ev(n.a, ctx), ctx, (x) => -x);
    case 'pct': return unaryOp(ev(n.a, ctx), ctx, (x) => x / 100);
    case 'at': {
      const v = ev(n.a, ctx);
      if (v instanceof Ref) return implicit(v, ctx);
      if (v instanceof Arr) return v.data[0];
      return v;
    }
    case 'bin': return binary(n, ctx);
    case 'fn': return call(n, ctx);
  }
  return ERR.VALUE;
}

function errOf(code) {
  for (const e of Object.values(ERR)) if (e.code === code) return e;
  return ERR.VALUE;
}

export function makeRef(t, ctx) {
  let sheet = ctx.sheet;
  if (t.sheet != null) {
    sheet = ctx.book.sheetByName(t.sheet);
    if (!sheet) return ERR.REF;
  }
  return new Ref(sheet, Math.min(t.r1, t.r2), Math.min(t.c1, t.c2), Math.max(t.r1, t.r2), Math.max(t.c1, t.c2));
}

function evName(n, ctx) {
  const key = n.name.toUpperCase();
  if (ctx.locals) {
    for (let l = ctx.locals; l; l = l.parent) if (l.vars.has(key)) return l.vars.get(key);
  }
  const nm = ctx.book.nameLookup(n.name, n.sheet ? ctx.book.sheetByName(n.sheet) : ctx.sheet);
  if (!nm) return ERR.NAME;
  if (!nm.ast) return ERR.NAME;
  if (ctx.nameDepth > 20) return ERR.REF;
  const sub = { ...ctx, nameDepth: (ctx.nameDepth || 0) + 1, locals: null };
  if (nm.sheet) sub.sheet = nm.sheet;
  const v = ev(nm.ast, sub);
  return v;
}

// Implicit intersection: a multi-cell reference where one value is wanted.
function implicit(ref, ctx) {
  if (ref.isCell) return ctx.book.cellValue(ref.sheet, ref.r1, ref.c1, ctx);
  if (ref.c1 === ref.c2 && ctx.r >= ref.r1 && ctx.r <= ref.r2 && ref.sheet === ctx.sheet) return ctx.book.cellValue(ref.sheet, ctx.r, ref.c1, ctx);
  if (ref.r1 === ref.r2 && ctx.c >= ref.c1 && ctx.c <= ref.c2 && ref.sheet === ctx.sheet) return ctx.book.cellValue(ref.sheet, ref.r1, ctx.c, ctx);
  return ERR.VALUE;
}

// A reference as a value: one cell gives its value, more give an array
// (clipped to the sheet's used area so A:A stays small).
export function refValue(ref, ctx) {
  if (ref.isCell) return ctx.book.cellValue(ref.sheet, ref.r1, ref.c1, ctx);
  return refToArr(ref, ctx);
}

export function refToArr(ref, ctx, clip = true) {
  let { r1, c1, r2, c2 } = ref;
  if (clip) {
    const used = ref.sheet.usedSize();
    if (r2 - r1 > 1000 && r2 >= used.rows) r2 = Math.max(r1, used.rows - 1);
    if (c2 - c1 > 100 && c2 >= used.cols) c2 = Math.max(c1, used.cols - 1);
  }
  const rows = r2 - r1 + 1, cols = c2 - c1 + 1;
  if (rows * cols > 4e6) return ERR.NUM;
  const a = new Arr(rows, cols);
  ctx.book.forEachCell(ref.sheet, r1, c1, r2, c2, ctx, (v, r, c) => { a.data[(r - r1) * cols + (c - c1)] = v; });
  return a;
}

// Value of an argument as a scalar or array (no references).
export function val(v, ctx) { return v instanceof Ref ? refValue(v, ctx) : v; }

function unaryOp(v, ctx, f) {
  v = val(v, ctx);
  if (v instanceof Arr) return mapArr(v, (x) => { const n = toNum(x); return isErr(n) ? n : f(n); });
  const n = toNum(v);
  return isErr(n) ? n : f(n);
}

function mapArr(a, f) {
  const out = new Arr(a.rows, a.cols);
  for (let i = 0; i < a.data.length; i++) out.data[i] = f(a.data[i]);
  return out;
}

const ARITH = {
  '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b,
  '/': (a, b) => (b === 0 ? ERR.DIV0 : a / b),
  '^': (a, b) => {
    if (a === 0 && b === 0) return ERR.NUM;
    if (a === 0 && b < 0) return ERR.DIV0;
    const r = Math.pow(a, b);
    return isFinite(r) ? r : ERR.NUM;
  },
};

function scalarBin(op, x, y) {
  if (op === '&') {
    if (isErr(x)) return x; if (isErr(y)) return y;
    return toStr(x) + toStr(y);
  }
  if (ARITH[op]) {
    const a = toNum(x); if (isErr(a)) return a;
    const b = toNum(y); if (isErr(b)) return b;
    const r = ARITH[op](a, b);
    if (typeof r === 'number' && !isFinite(r)) return ERR.NUM;
    return r;
  }
  if (isErr(x)) return x; if (isErr(y)) return y;
  const c = compare(x, y);
  switch (op) {
    case '=': return c === 0;
    case '<>': return c !== 0;
    case '<': return c < 0;
    case '>': return c > 0;
    case '<=': return c <= 0;
    case '>=': return c >= 0;
  }
  return ERR.VALUE;
}

function binary(n, ctx) {
  if (n.op === ':') {
    const a = ev(n.a, ctx), b = ev(n.b, ctx);
    if (!(a instanceof Ref) || !(b instanceof Ref)) return isErr(a) ? a : isErr(b) ? b : ERR.VALUE;
    if (a.sheet !== b.sheet) return ERR.REF;
    return new Ref(a.sheet, Math.min(a.r1, b.r1), Math.min(a.c1, b.c1), Math.max(a.r2, b.r2), Math.max(a.c2, b.c2));
  }
  const x = val(ev(n.a, ctx), ctx), y = val(ev(n.b, ctx), ctx);
  return elementwise(x, y, (p, q) => scalarBin(n.op, p, q));
}

export function elementwise(x, y, f) {
  if (!(x instanceof Arr) && !(y instanceof Arr)) return f(x, y);
  const xr = x instanceof Arr ? x.rows : 1, xc = x instanceof Arr ? x.cols : 1;
  const yr = y instanceof Arr ? y.rows : 1, yc = y instanceof Arr ? y.cols : 1;
  const rows = Math.max(xr, yr), cols = Math.max(xc, yc);
  const out = new Arr(rows, cols);
  const at = (a, ar, ac, i, j) => {
    if (!(a instanceof Arr)) return a;
    const ii = ar === 1 ? 0 : i, jj = ac === 1 ? 0 : j;
    return ii >= ar || jj >= ac ? ERR.NA : a.data[ii * ac + jj];
  };
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) out.data[i * cols + j] = f(at(x, xr, xc, i, j), at(y, yr, yc, i, j));
  return out;
}

// ---- function calls ------------------------------------------------------------

function coerce(kind, v) {
  switch (kind) {
    case 'n': return toNum(v);
    case 's': return toStr(v);
    case 'b': return toBool(v);
    default: return v;
  }
}

export function call(n, ctx) {
  const d = FUNCS.get(n.name);
  if (!d) {
    // A LAMBDA bound with LET can be called by name.
    const local = ctx.locals && evName({ name: n.name }, ctx);
    if (local && local.lambda) return applyLambda(local, n.args.map((a) => ev(a, ctx)), ctx);
    return ERR.NAME;
  }
  const args = n.args;
  if (args.length < d.min || args.length > d.max) return ERR.VALUE;
  if (d.raw) return d.fn(args, ctx);
  const vals = new Array(args.length);
  let lift = null;
  for (let i = 0; i < args.length; i++) {
    const kind = d.kinds[Math.min(i, d.kinds.length - 1)];
    let v = ev(args[i], ctx);
    if (kind === 'r') { vals[i] = v; continue; }
    if (v instanceof Ref) v = v.isCell ? ctx.book.cellValue(v.sheet, v.r1, v.c1, ctx) : refToArr(v, ctx);
    if (SCALAR.has(kind) && v instanceof Arr && !d.noLift) {
      if (v.rows === 1 && v.cols === 1) v = v.data[0];
      else { (lift || (lift = [])).push(i); }
    }
    vals[i] = v;
  }
  if (lift) {
    let rows = 1, cols = 1;
    for (const i of lift) { rows = Math.max(rows, vals[i].rows); cols = Math.max(cols, vals[i].cols); }
    const out = new Arr(rows, cols);
    const one = vals.slice();
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      for (const i of lift) one[i] = vals[i].get(r, c);
      out.data[r * cols + c] = callScalar(d, one, ctx);
    }
    return out;
  }
  return callScalar(d, vals, ctx);
}

function callScalar(d, vals, ctx) {
  const xs = new Array(vals.length);
  for (let i = 0; i < vals.length; i++) {
    const kind = d.kinds[Math.min(i, d.kinds.length - 1)];
    if (SCALAR.has(kind)) {
      let v = vals[i];
      if (v instanceof Arr) v = v.data[0];
      if (kind !== 'v') { v = coerce(kind, v); if (isErr(v)) return v; }
      xs[i] = v;
    } else xs[i] = vals[i];
  }
  let r;
  try { r = d.fn(xs, ctx); } catch (e) { if (e instanceof XErr) return e; throw e; }
  if (typeof r === 'number' && !isFinite(r)) return ERR.NUM;
  return r === undefined ? ERR.VALUE : r;
}

// ---- LAMBDA ------------------------------------------------------------------------

export function applyLambda(fn, args, ctx) {
  if (!fn || !fn.lambda) return ERR.VALUE;
  if (args.length !== fn.params.length) return ERR.VALUE;
  const vars = new Map();
  fn.params.forEach((p, i) => vars.set(p, args[i]));
  const sub = { ...fn.ctx, needs: ctx.needs, locals: { vars, parent: fn.ctx.locals } };
  const v = ev(fn.body, sub);
  return v;
}

// ---- helpers for function implementations --------------------------------------

// Calls f(value, isDirect) for every value in args (refs expanded, arrays
// flattened). Direct scalars are arguments typed in the formula.
export function eachValue(args, ctx, f, opts = {}) {
  for (const a of args) {
    if (a instanceof Ref) {
      const stop = ctx.book.forEachCell(a.sheet, a.r1, a.c1, a.r2, a.c2, ctx, (v, r, c) => f(v, false, r, c), opts.skipHidden ? a : null, opts.skipHidden);
      if (stop) return;
    } else if (a instanceof Arr) {
      for (const v of a.data) if (f(v, false) === false) return;
    } else if (f(a, true) === false) return;
  }
}

// Numbers from args with SUM's rules: numbers in ranges, coercible direct
// arguments; errors propagate. Returns an array or an error.
export function numbers(args, ctx, opts = {}) {
  const out = [];
  let err = null;
  eachValue(args, ctx, (v, direct) => {
    if (typeof v === 'number') out.push(v);
    else if (isErr(v)) { err = v; return false; }
    else if (direct) {
      if (v === null) { if (opts.blankZero !== false) out.push(0); return; }
      const n = toNum(v);
      if (isErr(n)) { err = n; return false; }
      out.push(n);
    } else if (opts.all) {
      // AVERAGEA and friends: text 0, TRUE 1 in ranges.
      if (typeof v === 'boolean') out.push(v ? 1 : 0);
      else if (typeof v === 'string') out.push(0);
    }
  }, opts);
  return err || out;
}

// Values of an argument as a flat list with its shape (for lookup and
// paired-array functions).
export function flat(v, ctx) {
  if (v instanceof Ref) v = refToArr(v, ctx, true);
  if (v instanceof Arr) return v;
  return new Arr(1, 1, [v]);
}

export function toArr(v, ctx) {
  if (v instanceof Ref) return refToArr(v, ctx, true);
  if (v instanceof Arr) return v;
  return new Arr(1, 1, [v]);
}

export const num = (v) => { const n = toNum(v); if (isErr(n)) throw n; return n; };
export const str = (v) => { const s = toStr(v); if (isErr(s)) throw s; return s; };
export const bool = (v) => { const b = toBool(v); if (isErr(b)) throw b; return b; };
export function check(v) { if (isErr(v)) throw v; return v; }
export function int(v) { return Math.trunc(num(v)); }
export { ERR, isErr, Arr, Ref, compare, round15, MAXR, MAXC };

// Wildcard pattern for criteria and lookups: * ? and ~ escapes.
export function wildcard(p) {
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '~' && i + 1 < p.length) { re += p[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
    if (ch === '*') re += '[\\s\\S]*';
    else if (ch === '?') re += '[\\s\\S]';
    else re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$', 'i');
}
export const hasWild = (s) => /[*?~]/.test(s);

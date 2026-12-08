// Math, trigonometry and aggregation functions.
import { def, alias, numbers, eachValue, toArr, num, int, check, ERR, isErr, Arr, Ref, round15, refToArr, val, evaluate, ev } from './eval.js';
import { toNum, compare } from './core.js';
import { criteria, matchIfs } from './criteria.js';

const n1 = (name, f) => def(name, 'n', ([x]) => f(x));
n1('ABS', Math.abs);
n1('ACOS', (x) => (x < -1 || x > 1 ? ERR.NUM : Math.acos(x)));
n1('ACOSH', (x) => (x < 1 ? ERR.NUM : Math.acosh(x)));
n1('ACOT', (x) => Math.PI / 2 - Math.atan(x));
n1('ACOTH', (x) => (Math.abs(x) <= 1 ? ERR.NUM : 0.5 * Math.log((x + 1) / (x - 1))));
n1('ASIN', (x) => (x < -1 || x > 1 ? ERR.NUM : Math.asin(x)));
n1('ASINH', Math.asinh);
n1('ATAN', Math.atan);
n1('ATANH', (x) => (Math.abs(x) >= 1 ? ERR.NUM : Math.atanh(x)));
def('ATAN2', 'nn', ([x, y]) => (x === 0 && y === 0 ? ERR.DIV0 : Math.atan2(y, x)));
n1('COS', Math.cos); n1('COSH', Math.cosh); n1('SIN', Math.sin); n1('SINH', Math.sinh);
n1('TAN', Math.tan); n1('TANH', Math.tanh);
n1('COT', (x) => (x === 0 ? ERR.DIV0 : 1 / Math.tan(x)));
n1('COTH', (x) => (x === 0 ? ERR.DIV0 : 1 / Math.tanh(x)));
n1('CSC', (x) => (x === 0 ? ERR.DIV0 : 1 / Math.sin(x)));
n1('CSCH', (x) => (x === 0 ? ERR.DIV0 : 1 / Math.sinh(x)));
n1('SEC', (x) => 1 / Math.cos(x)); n1('SECH', (x) => 1 / Math.cosh(x));
n1('DEGREES', (x) => (x * 180) / Math.PI); n1('RADIANS', (x) => (x * Math.PI) / 180);
n1('EXP', Math.exp);
n1('LN', (x) => (x <= 0 ? ERR.NUM : Math.log(x)));
n1('LOG10', (x) => (x <= 0 ? ERR.NUM : Math.log10(x)));
def('LOG', 'n|n', ([x, b = 10]) => (x <= 0 || b <= 0 ? ERR.NUM : b === 1 ? ERR.DIV0 : Math.log(x) / Math.log(b)));
n1('SQRT', (x) => (x < 0 ? ERR.NUM : Math.sqrt(x)));
n1('SQRTPI', (x) => (x < 0 ? ERR.NUM : Math.sqrt(x * Math.PI)));
def('PI', '', () => Math.PI);
n1('SIGN', (x) => Math.sign(x));
n1('INT', (x) => Math.floor(x));
def('POWER', 'nn', ([a, b]) => (a === 0 && b === 0 ? ERR.NUM : a === 0 && b < 0 ? ERR.DIV0 : Math.pow(a, b)));
def('MOD', 'nn', ([a, b]) => (b === 0 ? ERR.DIV0 : round15(a - b * Math.floor(a / b))));
def('QUOTIENT', 'nn', ([a, b]) => (b === 0 ? ERR.DIV0 : Math.trunc(a / b)));
n1('EVEN', (x) => { const s = x < 0 ? -1 : 1; let v = Math.ceil(Math.abs(x) - 1e-12); if (v % 2) v++; return s * v; });
n1('ODD', (x) => { const s = x < 0 ? -1 : 1; let v = Math.ceil(Math.abs(x) - 1e-12); if (v % 2 === 0) v++; return s * v; });
export function fact(n) { if (n < 0) return ERR.NUM; n = Math.floor(n); if (n > 170) return ERR.NUM; let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; }
n1('FACT', fact);
n1('FACTDOUBLE', (x) => { if (x < -1) return ERR.NUM; let r = 1; for (let i = Math.floor(x); i > 1; i -= 2) r *= i; return r; });
export function combin(n, k) { n = Math.floor(n); k = Math.floor(k); if (n < 0 || k < 0 || k > n) return ERR.NUM; let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return Math.round(r); }
def('COMBIN', 'nn', ([n, k]) => combin(n, k));
def('COMBINA', 'nn', ([n, k]) => (n < 0 || k < 0 ? ERR.NUM : n === 0 && k === 0 ? 1 : combin(n + k - 1, k)));
def('PERMUT', 'nn', ([n, k]) => { n = Math.floor(n); k = Math.floor(k); if (n < 0 || k < 0 || k > n) return ERR.NUM; let r = 1; for (let i = 0; i < k; i++) r *= n - i; return r; });
def('PERMUTATIONA', 'nn', ([n, k]) => (n < 0 || k < 0 ? ERR.NUM : Math.pow(Math.floor(n), Math.floor(k))));
def('MULTINOMIAL', 'r*', (args, ctx) => { const xs = numbers(args, ctx); if (isErr(xs)) return xs; let s = 0, d = 1; for (const x of xs) { if (x < 0) return ERR.NUM; s += Math.floor(x); d *= fact(x); } return Math.round(fact(s) / d); });
const gcd2 = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
def('GCD', 'r*', (args, ctx) => { const xs = numbers(args, ctx); if (isErr(xs)) return xs; let g = 0; for (const x of xs) { if (x < 0) return ERR.NUM; g = gcd2(g, Math.floor(x)); } return g; });
def('LCM', 'r*', (args, ctx) => { const xs = numbers(args, ctx); if (isErr(xs)) return xs; let l = 1; for (let x of xs) { x = Math.floor(x); if (x < 0) return ERR.NUM; if (x === 0) return 0; l = (l * x) / gcd2(l, x); } return l; });

// Rounding with Excel's decimal behaviour (2.675 rounds to 2.68).
function roundTo(x, d, mode) {
  d = Math.trunc(d);
  const f = Math.pow(10, d);
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  let v = round15(a * f);
  if (mode === 0) v = Math.floor(v + 0.5);
  else if (mode > 0) v = Math.ceil(v);
  else v = Math.floor(v);
  return s * (d > 0 ? round15(v / f) : v / f);
}
def('ROUND', 'nn', ([x, d]) => roundTo(x, d, 0));
def('ROUNDUP', 'nn', ([x, d]) => roundTo(x, d, 1));
def('ROUNDDOWN', 'nn', ([x, d]) => roundTo(x, d, -1));
def('TRUNC', 'n|n', ([x, d = 0]) => roundTo(x, d, -1));
def('MROUND', 'nn', ([x, m]) => (m === 0 ? 0 : x * m < 0 ? ERR.NUM : round15(Math.round(round15(x / m)) * m)));
const ceilTo = (x, s) => (s === 0 ? 0 : round15(Math.ceil(round15(x / s)) * s));
const floorTo = (x, s) => (s === 0 ? 0 : round15(Math.floor(round15(x / s)) * s));
def('CEILING', 'nn', ([x, s]) => (x > 0 && s < 0 ? ERR.NUM : s === 0 ? 0 : x < 0 && s < 0 ? -ceilTo(-x, -s) : ceilTo(x, s)));
def('FLOOR', 'nn', ([x, s]) => (s === 0 ? (x === 0 ? 0 : ERR.DIV0) : x > 0 && s < 0 ? ERR.NUM : x < 0 && s < 0 ? -floorTo(-x, -s) : floorTo(x, s)));
def('CEILING.MATH', 'n|nn', ([x, s = 1, m = 0]) => { s = Math.abs(s); if (s === 0) return 0; if (x < 0 && m) return -ceilTo(-x, s); return ceilTo(x, s); });
def('FLOOR.MATH', 'n|nn', ([x, s = 1, m = 0]) => { s = Math.abs(s); if (s === 0) return 0; if (x < 0 && m) return -floorTo(-x, s); return floorTo(x, s); });
def('CEILING.PRECISE', 'n|n', ([x, s = 1]) => ceilTo(x, Math.abs(s)));
alias('ISO.CEILING', 'CEILING.PRECISE');
def('FLOOR.PRECISE', 'n|n', ([x, s = 1]) => floorTo(x, Math.abs(s)));

def('RAND', '', () => Math.random(), { volatile: true });
def('RANDBETWEEN', 'nn', ([a, b]) => { a = Math.ceil(a); b = Math.floor(b); return a > b ? ERR.NUM : a + Math.floor(Math.random() * (b - a + 1)); });
def('RANDARRAY', '|nnnnb', ([rows = 1, cols = 1, mn = 0, mx = 1, whole = false]) => {
  rows = rows ?? 1; cols = cols ?? 1; mn = mn ?? 0; mx = mx ?? 1;
  if (rows < 1 || cols < 1 || mn > mx) return ERR.VALUE;
  const a = new Arr(Math.floor(rows), Math.floor(cols));
  for (let i = 0; i < a.data.length; i++) a.data[i] = whole ? Math.ceil(mn) + Math.floor(Math.random() * (Math.floor(mx) - Math.ceil(mn) + 1)) : mn + Math.random() * (mx - mn);
  return a;
}, { noLift: true });
def('SEQUENCE', 'n|nnn', ([rows, cols = 1, start = 1, step = 1]) => {
  rows = Math.trunc(rows); cols = Math.trunc(cols ?? 1); start = start ?? 1; step = step ?? 1;
  if (rows < 1 || cols < 1) return ERR.CALC;
  if (rows * cols > 1e6) return ERR.NUM;
  const a = new Arr(rows, cols);
  for (let i = 0; i < a.data.length; i++) a.data[i] = round15(start + i * step);
  return a;
}, { noLift: true });

// ---- aggregation ----
def('SUM', 'r*', (args, ctx) => {
  let s = 0, err = null;
  eachValue(args, ctx, (v, direct) => {
    if (typeof v === 'number') s += v;
    else if (isErr(v)) { err = v; return false; }
    else if (direct && v !== null) { const n = toNum(v); if (isErr(n)) { err = n; return false; } s += n; }
  });
  return err || round15(s);
});
def('PRODUCT', 'r*', (args, ctx) => { const xs = numbers(args, ctx, { blankZero: false }); if (isErr(xs)) return xs; return xs.length ? xs.reduce((a, b) => a * b, 1) : 0; });
def('SUMSQ', 'r*', (args, ctx) => { const xs = numbers(args, ctx); if (isErr(xs)) return xs; return xs.reduce((a, b) => a + b * b, 0); });
function pairs(a, b, ctx) {
  const x = toArr(a, ctx), y = toArr(b, ctx);
  if (x.rows * x.cols !== y.rows * y.cols) throw ERR.NA;
  const out = [];
  for (let i = 0; i < x.data.length; i++) {
    const p = x.data[i], q = y.data[i];
    if (isErr(p)) throw p; if (isErr(q)) throw q;
    if (typeof p === 'number' && typeof q === 'number') out.push([p, q]);
  }
  return out;
}
export { pairs };
def('SUMX2MY2', 'rr', ([a, b], ctx) => pairs(a, b, ctx).reduce((s, [x, y]) => s + x * x - y * y, 0));
def('SUMX2PY2', 'rr', ([a, b], ctx) => pairs(a, b, ctx).reduce((s, [x, y]) => s + x * x + y * y, 0));
def('SUMXMY2', 'rr', ([a, b], ctx) => pairs(a, b, ctx).reduce((s, [x, y]) => s + (x - y) ** 2, 0));
def('SUMPRODUCT', 'r*', (args, ctx) => {
  const arrs = args.map((a) => toArr(a, ctx));
  const n = arrs[0].data.length;
  for (const a of arrs) if (a.rows !== arrs[0].rows || a.cols !== arrs[0].cols) return ERR.VALUE;
  let s = 0;
  for (let i = 0; i < n; i++) {
    let p = 1;
    for (const a of arrs) {
      const v = a.data[i];
      if (isErr(v)) return v;
      p *= typeof v === 'number' ? v : 0;
    }
    s += p;
  }
  return round15(s);
});
def('SERIESSUM', 'nnnr', ([x, n, m, coeffs], ctx) => { const cs = numbers([coeffs], ctx); if (isErr(cs)) return cs; return cs.reduce((s, a, i) => s + a * Math.pow(x, n + i * m), 0); });

def('SUMIF', 'rv|r', ([range, crit, sumRange], ctx) => {
  if (!(range instanceof Ref)) return ERR.VALUE;
  const test = criteria(crit);
  let s = 0;
  const target = sumRange instanceof Ref ? sumRange : range;
  const dr = target.r1 - range.r1, dc = target.c1 - range.c1;
  const all = test.matchesBlank;
  if (all) {
    for (let r = range.r1; r <= Math.min(range.r2, range.sheet.usedSize().rows); r++) for (let c = range.c1; c <= range.c2; c++) {
      if (test(ctx.book.cellValue(range.sheet, r, c, ctx))) { const v = ctx.book.cellValue(target.sheet, r + dr, c + dc, ctx); if (typeof v === 'number') s += v; }
    }
    return round15(s);
  }
  let err = null;
  ctx.book.forEachCell(range.sheet, range.r1, range.c1, range.r2, range.c2, ctx, (v, r, c) => {
    if (test(v)) {
      const x = ctx.book.cellValue(target.sheet, r + dr, c + dc, ctx);
      if (typeof x === 'number') s += x; else if (isErr(x)) { err = x; return false; }
    }
  });
  return err || round15(s);
});
def('SUMIFS', 'rrr*', ([sumRange, ...rest], ctx) => {
  let s = 0, err = null;
  const r = matchIfs(sumRange, rest, ctx, (v) => { if (typeof v === 'number') s += v; else if (isErr(v)) err = v; });
  return isErr(r) ? r : err || round15(s);
});
def('PRODUCTIFS', 'rrr*', ([range, ...rest], ctx) => { let p = 1; const r = matchIfs(range, rest, ctx, (v) => { if (typeof v === 'number') p *= v; }); return isErr(r) ? r : p; });

// SUBTOTAL and AGGREGATE.
const AGG = {
  1: 'AVERAGE', 2: 'COUNT', 3: 'COUNTA', 4: 'MAX', 5: 'MIN', 6: 'PRODUCT', 7: 'STDEV.S', 8: 'STDEV.P', 9: 'SUM', 10: 'VAR.S', 11: 'VAR.P',
  12: 'MEDIAN', 13: 'MODE.SNGL', 14: 'LARGE', 15: 'SMALL', 16: 'PERCENTILE.INC', 17: 'QUARTILE.INC', 18: 'PERCENTILE.EXC', 19: 'QUARTILE.EXC',
};
import { FUNCS } from './eval.js';
def('SUBTOTAL', 'nr*', ([fn, ...refs], ctx) => {
  fn = Math.trunc(fn);
  const skipManual = fn > 100;
  const name = AGG[fn % 100];
  if (!name || fn % 100 > 11) return ERR.VALUE;
  // Values in visible rows, excluding other SUBTOTAL cells.
  const vals = [];
  for (const ref of refs) {
    if (!(ref instanceof Ref)) { vals.push(ref); continue; }
    const a = [];
    ref.sheet.each(ref.r1, ref.c1, ref.r2, ref.c2, (cell, r, c) => {
      if (ref.sheet.filterRows.has(r) || (skipManual && ref.sheet.hiddenRows.has(r))) return;
      if (cell.f && /^\s*SUBTOTAL\s*\(|^\s*AGGREGATE\s*\(/i.test(cell.f)) return;
      if (cell.dirty) { ctx.needs.push(cell); return; }
      if (cell.v !== null) a.push(cell.v);
    });
    vals.push(new Arr(1, a.length || 1, a.length ? a : [null]));
  }
  return FUNCS.get(name).fn(vals, ctx);
});
def('AGGREGATE', 'nnr|r*', ([fn, opt, ...refs], ctx) => {
  fn = Math.trunc(fn); opt = Math.trunc(opt);
  const name = AGG[fn];
  if (!name) return ERR.VALUE;
  const ignoreErr = [2, 3, 6, 7].includes(opt), ignoreHidden = [1, 3, 5, 7].includes(opt);
  const vals = [];
  const k = fn >= 14 ? refs.pop() : undefined;
  for (const ref of refs) {
    const a = [];
    if (ref instanceof Ref) {
      ref.sheet.each(ref.r1, ref.c1, ref.r2, ref.c2, (cell, r) => {
        if (ref.sheet.filterRows.has(r) || (ignoreHidden && ref.sheet.hiddenRows.has(r))) return;
        if (cell.dirty) { ctx.needs.push(cell); return; }
        if (ignoreErr && isErr(cell.v)) return;
        if (cell.v !== null) a.push(cell.v);
      });
    } else for (const v of toArr(ref, ctx).data) if (!(ignoreErr && isErr(v))) a.push(v);
    vals.push(new Arr(1, a.length || 1, a.length ? a : [null]));
  }
  if (k !== undefined) vals.push(val(k, ctx));
  return FUNCS.get(name).fn(vals, ctx);
});

// ---- matrices ----
function matrix(v, ctx) {
  const a = toArr(v, ctx);
  for (const x of a.data) { if (isErr(x)) throw x; if (typeof x !== 'number') throw ERR.VALUE; }
  return a;
}
def('MMULT', 'rr', ([x, y], ctx) => {
  const a = matrix(x, ctx), b = matrix(y, ctx);
  if (a.cols !== b.rows) return ERR.VALUE;
  const out = new Arr(a.rows, b.cols);
  for (let i = 0; i < a.rows; i++) for (let j = 0; j < b.cols; j++) { let s = 0; for (let k = 0; k < a.cols; k++) s += a.data[i * a.cols + k] * b.data[k * b.cols + j]; out.data[i * b.cols + j] = s; }
  return out;
});
function lu(a) {
  const n = a.rows, m = a.to2D().map((r) => r.slice());
  let det = 1;
  const inv = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-300) return { det: 0, inv: null };
    if (p !== c) { [m[p], m[c]] = [m[c], m[p]]; [inv[p], inv[c]] = [inv[c], inv[p]]; det = -det; }
    const d = m[c][c]; det *= d;
    for (let j = 0; j < n; j++) { m[c][j] /= d; inv[c][j] /= d; }
    for (let r = 0; r < n; r++) if (r !== c) { const f = m[r][c]; if (f) for (let j = 0; j < n; j++) { m[r][j] -= f * m[c][j]; inv[r][j] -= f * inv[c][j]; } }
  }
  return { det, inv };
}
def('MDETERM', 'r', ([x], ctx) => { const a = matrix(x, ctx); if (a.rows !== a.cols) return ERR.VALUE; return round15(lu(a).det); });
def('MINVERSE', 'r', ([x], ctx) => { const a = matrix(x, ctx); if (a.rows !== a.cols) return ERR.VALUE; const { inv } = lu(a); return inv ? Arr.from2D(inv) : ERR.NUM; });
def('MUNIT', 'n', ([n]) => { n = Math.trunc(n); if (n < 1) return ERR.VALUE; const a = new Arr(n, n, new Array(n * n).fill(0)); for (let i = 0; i < n; i++) a.data[i * n + i] = 1; return a; }, { noLift: true });

// ---- number bases ----
const ROMAN = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
def('ROMAN', 'n|n', ([x]) => { x = Math.trunc(x); if (x < 0 || x > 3999) return ERR.VALUE; let s = ''; for (const [v, r] of ROMAN) while (x >= v) { s += r; x -= v; } return s; });
def('ARABIC', 's', ([s]) => {
  s = s.trim().toUpperCase(); let neg = false; if (s.startsWith('-')) { neg = true; s = s.slice(1); }
  if (!/^[MDCLXVI]*$/.test(s)) return ERR.VALUE;
  const v = { M: 1000, D: 500, C: 100, L: 50, X: 10, V: 5, I: 1 }; let t = 0;
  for (let i = 0; i < s.length; i++) { const a = v[s[i]], b = v[s[i + 1]] || 0; t += a < b ? -a : a; }
  return neg ? -t : t;
});
def('BASE', 'nn|n', ([x, b, len = 0]) => { if (x < 0 || b < 2 || b > 36 || x >= 2 ** 53) return ERR.NUM; return Math.trunc(x).toString(b).toUpperCase().padStart(len, '0'); });
def('DECIMAL', 'sn', ([s, b]) => { b = Math.trunc(b); if (b < 2 || b > 36) return ERR.NUM; const v = parseInt(s, b); if (isNaN(v) || !new RegExp(`^[${'0123456789abcdefghijklmnopqrstuvwxyz'.slice(0, b)}]+$`, 'i').test(s)) return ERR.NUM; return v; });

export { roundTo };

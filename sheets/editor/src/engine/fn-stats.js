// Statistics: aggregation, ranks, regression and distributions.
import { def, alias, numbers, eachValue, toArr, ERR, isErr, Arr, Ref, round15 } from './eval.js';
import { toNum, compare } from './core.js';
import { criteria, matchIfs } from './criteria.js';
import { pairs, combin, fact } from './fn-math.js';

const nums = (args, ctx, o) => { const xs = numbers(args, ctx, { blankZero: false, ...o }); if (isErr(xs)) throw xs; return xs; };
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const mean = (xs) => sum(xs) / xs.length;
const devsq = (xs) => { const m = mean(xs); return xs.reduce((a, x) => a + (x - m) ** 2, 0); };

def('AVERAGE', 'r*', (a, ctx) => { const xs = nums(a, ctx); return xs.length ? round15(sum(xs) / xs.length) : ERR.DIV0; });
def('AVERAGEA', 'r*', (a, ctx) => { const xs = nums(a, ctx, { all: true }); return xs.length ? sum(xs) / xs.length : ERR.DIV0; });
def('COUNT', 'r*', (args, ctx) => { let n = 0; eachValue(args, ctx, (v, d) => { if (typeof v === 'number' || (d && (typeof v === 'boolean' || (typeof v === 'string' && !isErr(toNum(v)))))) n++; }); return n; });
def('COUNTA', 'r*', (args, ctx) => { let n = 0; eachValue(args, ctx, (v, d) => { if (v !== null || d) n++; }); return n; });
def('COUNTBLANK', 'r', ([ref], ctx) => {
  if (!(ref instanceof Ref)) return ERR.VALUE;
  let filled = 0;
  ctx.book.forEachCell(ref.sheet, ref.r1, ref.c1, ref.r2, ref.c2, ctx, (v) => { if (v !== '') filled++; });
  return ref.rows * ref.cols - filled;
});
def('COUNTIF', 'rv', ([range, crit], ctx) => { let n = 0; const r = matchIfs(null, [range, crit], ctx, () => n++); return isErr(r) ? r : n; });
def('COUNTIFS', 'rr*', (rest, ctx) => { let n = 0; const r = matchIfs(null, rest, ctx, () => n++); return isErr(r) ? r : n; });
def('AVERAGEIF', 'rv|r', ([range, crit, avg], ctx) => {
  let s = 0, n = 0;
  const target = avg instanceof Ref ? new Ref(avg.sheet, avg.r1, avg.c1, avg.r1 + range.rows - 1, avg.c1 + range.cols - 1) : range;
  const r = matchIfs(target, [range, crit], ctx, (v) => { if (typeof v === 'number') { s += v; n++; } });
  return isErr(r) ? r : n ? s / n : ERR.DIV0;
});
def('AVERAGEIFS', 'rrr*', ([t, ...rest], ctx) => { let s = 0, n = 0; const r = matchIfs(t, rest, ctx, (v) => { if (typeof v === 'number') { s += v; n++; } }); return isErr(r) ? r : n ? s / n : ERR.DIV0; });
def('MAXIFS', 'rrr*', ([t, ...rest], ctx) => { let m = -Infinity; const r = matchIfs(t, rest, ctx, (v) => { if (typeof v === 'number' && v > m) m = v; }); return isErr(r) ? r : m === -Infinity ? 0 : m; });
def('MINIFS', 'rrr*', ([t, ...rest], ctx) => { let m = Infinity; const r = matchIfs(t, rest, ctx, (v) => { if (typeof v === 'number' && v < m) m = v; }); return isErr(r) ? r : m === Infinity ? 0 : m; });

def('MAX', 'r*', (a, ctx) => { const xs = nums(a, ctx); let m = -Infinity; for (const x of xs) if (x > m) m = x; return xs.length ? m : 0; });
def('MIN', 'r*', (a, ctx) => { const xs = nums(a, ctx); let m = Infinity; for (const x of xs) if (x < m) m = x; return xs.length ? m : 0; });
def('MAXA', 'r*', (a, ctx) => { const xs = nums(a, ctx, { all: true }); return xs.length ? Math.max(...xs) : 0; });
def('MINA', 'r*', (a, ctx) => { const xs = nums(a, ctx, { all: true }); return xs.length ? Math.min(...xs) : 0; });
const sorted = (xs) => Float64Array.from(xs).sort();
function median(xs) { if (!xs.length) return ERR.NUM; const s = sorted(xs), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; }
def('MEDIAN', 'r*', (a, ctx) => median(nums(a, ctx)));
function modes(xs) {
  const counts = new Map(); let best = 1;
  for (const x of xs) { const c = (counts.get(x) || 0) + 1; counts.set(x, c); if (c > best) best = c; }
  if (best < 2) return null;
  return [...counts].filter(([, c]) => c === best).map(([x]) => x);
}
def('MODE.SNGL', 'r*', (a, ctx) => { const m = modes(nums(a, ctx)); return m ? m[0] : ERR.NA; });
alias('MODE', 'MODE.SNGL');
def('MODE.MULT', 'r*', (a, ctx) => { const m = modes(nums(a, ctx)); return m ? new Arr(m.length, 1, m) : ERR.NA; });
def('LARGE', 'rn', ([r, k], ctx) => { const s = sorted(nums([r], ctx)); k = Math.ceil(k); return k < 1 || k > s.length ? ERR.NUM : s[s.length - k]; });
def('SMALL', 'rn', ([r, k], ctx) => { const s = sorted(nums([r], ctx)); k = Math.ceil(k); return k < 1 || k > s.length ? ERR.NUM : s[k - 1]; });
def('GEOMEAN', 'r*', (a, ctx) => { const xs = nums(a, ctx); if (!xs.length || xs.some((x) => x <= 0)) return ERR.NUM; return Math.exp(sum(xs.map(Math.log)) / xs.length); });
def('HARMEAN', 'r*', (a, ctx) => { const xs = nums(a, ctx); if (!xs.length || xs.some((x) => x <= 0)) return ERR.NUM; return xs.length / sum(xs.map((x) => 1 / x)); });
def('AVEDEV', 'r*', (a, ctx) => { const xs = nums(a, ctx); if (!xs.length) return ERR.NUM; const m = mean(xs); return sum(xs.map((x) => Math.abs(x - m))) / xs.length; });
def('DEVSQ', 'r*', (a, ctx) => { const xs = nums(a, ctx); return xs.length ? devsq(xs) : ERR.NUM; });
const vr = (xs, s) => (xs.length - s < 1 ? ERR.DIV0 : devsq(xs) / (xs.length - s));
const sd = (xs, s) => { const v = vr(xs, s); return isErr(v) ? v : Math.sqrt(v); };
def('VAR.S', 'r*', (a, ctx) => vr(nums(a, ctx), 1)); alias('VAR', 'VAR.S');
def('VAR.P', 'r*', (a, ctx) => vr(nums(a, ctx), 0)); alias('VARP', 'VAR.P');
def('VARA', 'r*', (a, ctx) => vr(nums(a, ctx, { all: true }), 1));
def('VARPA', 'r*', (a, ctx) => vr(nums(a, ctx, { all: true }), 0));
def('STDEV.S', 'r*', (a, ctx) => sd(nums(a, ctx), 1)); alias('STDEV', 'STDEV.S');
def('STDEV.P', 'r*', (a, ctx) => sd(nums(a, ctx), 0)); alias('STDEVP', 'STDEV.P');
def('STDEVA', 'r*', (a, ctx) => sd(nums(a, ctx, { all: true }), 1));
def('STDEVPA', 'r*', (a, ctx) => sd(nums(a, ctx, { all: true }), 0));
def('SKEW', 'r*', (a, ctx) => { const xs = nums(a, ctx), n = xs.length; if (n < 3) return ERR.DIV0; const m = mean(xs), s = Math.sqrt(devsq(xs) / (n - 1)); if (!s) return ERR.DIV0; return (n / ((n - 1) * (n - 2))) * sum(xs.map((x) => ((x - m) / s) ** 3)); });
def('SKEW.P', 'r*', (a, ctx) => { const xs = nums(a, ctx), n = xs.length; if (n < 1) return ERR.DIV0; const m = mean(xs), s = Math.sqrt(devsq(xs) / n); if (!s) return ERR.DIV0; return sum(xs.map((x) => ((x - m) / s) ** 3)) / n; });
def('KURT', 'r*', (a, ctx) => { const xs = nums(a, ctx), n = xs.length; if (n < 4) return ERR.DIV0; const m = mean(xs), s = Math.sqrt(devsq(xs) / (n - 1)); if (!s) return ERR.DIV0; return (n * (n + 1) / ((n - 1) * (n - 2) * (n - 3))) * sum(xs.map((x) => ((x - m) / s) ** 4)) - (3 * (n - 1) ** 2) / ((n - 2) * (n - 3)); });
def('TRIMMEAN', 'rn', ([r, p], ctx) => { const s = sorted(nums([r], ctx)); if (p < 0 || p >= 1) return ERR.NUM; const k = Math.floor((s.length * p) / 2); const t = Array.from(s.slice(k, s.length - k)); return t.length ? mean(t) : ERR.NUM; });
def('STANDARDIZE', 'nnn', ([x, m, s]) => (s <= 0 ? ERR.NUM : (x - m) / s));

function pctInc(s, p) { const n = s.length; if (!n || p < 0 || p > 1) return ERR.NUM; const h = (n - 1) * p, lo = Math.floor(h); return lo + 1 < n ? s[lo] + (h - lo) * (s[lo + 1] - s[lo]) : s[lo]; }
function pctExc(s, p) { const n = s.length; const h = (n + 1) * p - 1; if (p <= 0 || p >= 1 || h < 0 || h > n - 1) return ERR.NUM; const lo = Math.floor(h); return lo + 1 < n ? s[lo] + (h - lo) * (s[lo + 1] - s[lo]) : s[lo]; }
def('PERCENTILE.INC', 'rn', ([r, p], ctx) => pctInc(sorted(nums([r], ctx)), p)); alias('PERCENTILE', 'PERCENTILE.INC');
def('PERCENTILE.EXC', 'rn', ([r, p], ctx) => pctExc(sorted(nums([r], ctx)), p));
def('QUARTILE.INC', 'rn', ([r, q], ctx) => { q = Math.trunc(q); return q < 0 || q > 4 ? ERR.NUM : pctInc(sorted(nums([r], ctx)), q / 4); }); alias('QUARTILE', 'QUARTILE.INC');
def('QUARTILE.EXC', 'rn', ([r, q], ctx) => { q = Math.trunc(q); return q < 1 || q > 3 ? ERR.NUM : pctExc(sorted(nums([r], ctx)), q / 4); });
function pctRank(s, x, sig, exc) {
  const n = s.length;
  if (!n || x < s[0] || x > s[n - 1]) return ERR.NA;
  let i = 0; while (i < n && s[i] < x) i++;
  let rank;
  if (s[i] === x) rank = exc ? (i + 1) / (n + 1) : n === 1 ? 1 : i / (n - 1);
  else { const lo = exc ? i / (n + 1) : (i - 1) / (n - 1), hi = exc ? (i + 1) / (n + 1) : i / (n - 1); rank = lo + ((x - s[i - 1]) / (s[i] - s[i - 1])) * (hi - lo); }
  const f = Math.pow(10, sig);
  return Math.floor(round15(rank * f)) / f;
}
def('PERCENTRANK.INC', 'rn|n', ([r, x, sig = 3], ctx) => (sig < 1 ? ERR.NUM : pctRank(sorted(nums([r], ctx)), x, Math.trunc(sig), false))); alias('PERCENTRANK', 'PERCENTRANK.INC');
def('PERCENTRANK.EXC', 'rn|n', ([r, x, sig = 3], ctx) => (sig < 1 ? ERR.NUM : pctRank(sorted(nums([r], ctx)), x, Math.trunc(sig), true)));
function rank(x, r, order, ctx, avg) {
  const xs = nums([r], ctx);
  let above = 0, same = 0;
  for (const v of xs) { if (v === x) same++; else if (order ? v < x : v > x) above++; }
  if (!same) return ERR.NA;
  return avg ? above + (same + 1) / 2 : above + 1;
}
def('RANK.EQ', 'nr|n', ([x, r, o = 0], ctx) => rank(x, r, o, ctx, false)); alias('RANK', 'RANK.EQ');
def('RANK.AVG', 'nr|n', ([x, r, o = 0], ctx) => rank(x, r, o, ctx, true));
def('FREQUENCY', 'rr', ([d, b], ctx) => {
  const xs = nums([d], ctx), bins = nums([b], ctx);
  const order = bins.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]);
  const out = new Array(bins.length + 1).fill(0);
  for (const x of xs) { let k = order.findIndex(([v]) => x <= v); out[k < 0 ? bins.length : order[k][1]]++; }
  return new Arr(out.length, 1, out);
});

// ---- regression ----
function xy(ys, xs, ctx) { const p = pairs(ys, xs, ctx); if (!p.length) throw ERR.DIV0; return p; }
function lin(p) {
  const n = p.length, my = mean(p.map((q) => q[0])), mx = mean(p.map((q) => q[1]));
  let sxy = 0, sxx = 0, syy = 0;
  for (const [y, x] of p) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
  return { n, my, mx, sxy, sxx, syy };
}
def('SLOPE', 'rr', ([y, x], ctx) => { const s = lin(xy(y, x, ctx)); return s.sxx ? s.sxy / s.sxx : ERR.DIV0; });
def('INTERCEPT', 'rr', ([y, x], ctx) => { const s = lin(xy(y, x, ctx)); return s.sxx ? s.my - (s.sxy / s.sxx) * s.mx : ERR.DIV0; });
def('CORREL', 'rr', ([a, b], ctx) => { const s = lin(xy(a, b, ctx)); return s.sxx && s.syy ? s.sxy / Math.sqrt(s.sxx * s.syy) : ERR.DIV0; }); alias('PEARSON', 'CORREL');
def('RSQ', 'rr', ([y, x], ctx) => { const s = lin(xy(y, x, ctx)); return s.sxx && s.syy ? (s.sxy * s.sxy) / (s.sxx * s.syy) : ERR.DIV0; });
def('STEYX', 'rr', ([y, x], ctx) => { const s = lin(xy(y, x, ctx)); if (s.n < 3 || !s.sxx) return ERR.DIV0; return Math.sqrt((s.syy - (s.sxy * s.sxy) / s.sxx) / (s.n - 2)); });
def('COVARIANCE.P', 'rr', ([a, b], ctx) => { const s = lin(xy(a, b, ctx)); return s.sxy / s.n; }); alias('COVAR', 'COVARIANCE.P');
def('COVARIANCE.S', 'rr', ([a, b], ctx) => { const s = lin(xy(a, b, ctx)); return s.n < 2 ? ERR.DIV0 : s.sxy / (s.n - 1); });
def('FORECAST.LINEAR', 'nrr', ([x0, y, x], ctx) => { const s = lin(xy(y, x, ctx)); if (!s.sxx) return ERR.DIV0; const b = s.sxy / s.sxx; return s.my - b * s.mx + b * x0; }); alias('FORECAST', 'FORECAST.LINEAR');
function fitLine(y, x, ctx, logY) {
  const ya = toArr(y, ctx), xa = x == null ? null : toArr(x, ctx);
  const ys = ya.data.map((v) => { if (typeof v !== 'number') throw ERR.VALUE; return logY ? (v > 0 ? Math.log(v) : (() => { throw ERR.NUM; })()) : v; });
  const xs = xa ? xa.data.map((v) => { if (typeof v !== 'number') throw ERR.VALUE; return v; }) : ys.map((_, i) => i + 1);
  if (xs.length !== ys.length) throw ERR.REF;
  const s = lin(ys.map((v, i) => [v, xs[i]]));
  const b = s.sxx ? s.sxy / s.sxx : 0, a = s.my - b * s.mx;
  return { a, b, ya, n: ys.length };
}
def('TREND', 'r|rrb', ([y, x, nx, c = true], ctx) => {
  const { a, b, ya, n } = fitLine(y, x, ctx);
  const src = nx != null ? toArr(nx, ctx) : x != null ? toArr(x, ctx) : new Arr(ya.rows, ya.cols, Array.from({ length: n }, (_, i) => i + 1));
  return new Arr(src.rows, src.cols, src.data.map((v) => (typeof v === 'number' ? a + b * v : ERR.VALUE)));
});
def('GROWTH', 'r|rrb', ([y, x, nx], ctx) => {
  const { a, b, ya, n } = fitLine(y, x, ctx, true);
  const src = nx != null ? toArr(nx, ctx) : x != null ? toArr(x, ctx) : new Arr(ya.rows, ya.cols, Array.from({ length: n }, (_, i) => i + 1));
  return new Arr(src.rows, src.cols, src.data.map((v) => (typeof v === 'number' ? Math.exp(a + b * v) : ERR.VALUE)));
});
def('LINEST', 'r|rbb', ([y, x, c = true, stats = false], ctx) => {
  const { a, b, n } = fitLine(y, x, ctx);
  if (!stats) return new Arr(1, 2, [b, c ? a : 0]);
  const p = pairs(y, x ?? new Arr(n, 1, Array.from({ length: n }, (_, i) => i + 1)), ctx);
  const s = lin(p);
  const ssr = (s.sxy * s.sxy) / s.sxx, sse = s.syy - ssr, df = n - 2;
  const sey = Math.sqrt(sse / df), seb = sey / Math.sqrt(s.sxx), sea = sey * Math.sqrt(1 / n + (s.mx * s.mx) / s.sxx);
  return Arr.from2D([[b, a], [seb, sea], [ssr / s.syy, sey], [ssr / (sse / df), df], [ssr, sse]]);
});
def('LOGEST', 'r|rbb', ([y, x], ctx) => { const { a, b } = fitLine(y, x, ctx, true); return new Arr(1, 2, [Math.exp(b), Math.exp(a)]); });

// ---- special functions ----
const LANCZOS = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
export function gammaln(x) {
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - gammaln(1 - x);
  x -= 1;
  let a = LANCZOS[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += LANCZOS[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
export function gamma(x) {
  if (Number.isInteger(x)) { if (x <= 0) return NaN; return fact(x - 1); }
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x));
  return Math.exp(gammaln(x));
}
// Regularised lower incomplete gamma P(a, x).
export function gammp(a, x) {
  if (x <= 0) return 0;
  if (x < a + 1) {
    let sum = 1 / a, del = sum, ap = a;
    for (let i = 0; i < 1000; i++) { ap++; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 1e-15) break; }
    return sum * Math.exp(-x + a * Math.log(x) - gammaln(a));
  }
  let b = x + 1 - a, c = 1e300, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a); b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d; const del = d * c; h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return 1 - Math.exp(-x + a * Math.log(x) - gammaln(a)) * h;
}
function betacf(a, b, x) {
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - (qab * x) / qap;
  if (Math.abs(d) < 1e-300) d = 1e-300;
  d = 1 / d; let h = d;
  for (let m = 1; m <= 1000; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < 1e-300) d = 1e-300; c = 1 + aa / c; if (Math.abs(c) < 1e-300) c = 1e-300; d = 1 / d; h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < 1e-300) d = 1e-300; c = 1 + aa / c; if (Math.abs(c) < 1e-300) c = 1e-300; d = 1 / d;
    const del = d * c; h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return h;
}
// Regularised incomplete beta I_x(a, b).
export function betai(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(gammaln(a + b) - gammaln(a) - gammaln(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
}
export function erf(x) {
  // High precision via the incomplete gamma function.
  return x >= 0 ? gammp(0.5, x * x) : -gammp(0.5, x * x);
}
const normCdf = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
const normPdf = (z) => Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
export function normInv(p) {
  if (p <= 0 || p >= 1) return NaN;
  // Acklam's approximation refined with Halley steps.
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  let x;
  if (p < 0.02425) { const q = Math.sqrt(-2 * Math.log(p)); x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  else if (p > 1 - 0.02425) { const q = Math.sqrt(-2 * Math.log(1 - p)); x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  else { const q = p - 0.5, r = q * q; x = ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1); }
  for (let i = 0; i < 3; i++) { const e = normCdf(x) - p; const u = e * Math.sqrt(2 * Math.PI) * Math.exp((x * x) / 2); x = x - u / (1 + (x * u) / 2); }
  return x;
}
// Inverse of a monotone increasing cdf on [lo, hi] by bisection.
function invert(cdf, p, lo, hi) {
  if (!(p > 0 && p < 1)) return p === 0 ? lo : NaN;
  while (cdf(hi) < p && hi < 1e300) hi *= 2;
  for (let i = 0; i < 300; i++) {
    const mid = (lo + hi) / 2;
    if (cdf(mid) < p) lo = mid; else hi = mid;
    if (hi - lo <= 1e-15 * Math.max(1, Math.abs(mid))) break;
  }
  return (lo + hi) / 2;
}

def('GAMMA', 'n', ([x]) => (x <= 0 && Number.isInteger(x) ? ERR.NUM : gamma(x)));
def('GAMMALN', 'n', ([x]) => (x <= 0 ? ERR.NUM : gammaln(x))); alias('GAMMALN.PRECISE', 'GAMMALN');
def('ERF', 'n|n', ([a, b]) => (b === undefined ? erf(a) : erf(b) - erf(a))); def('ERF.PRECISE', 'n', ([x]) => erf(x));
def('ERFC', 'n', ([x]) => 1 - erf(x)); alias('ERFC.PRECISE', 'ERFC');
def('NORM.DIST', 'nnnb', ([x, m, s, c]) => (s <= 0 ? ERR.NUM : c ? normCdf((x - m) / s) : normPdf((x - m) / s) / s));
def('NORMDIST', 'nnnb', ([x, m, s, c]) => (s <= 0 ? ERR.NUM : c ? normCdf((x - m) / s) : normPdf((x - m) / s) / s));
def('NORM.S.DIST', 'nb', ([z, c]) => (c ? normCdf(z) : normPdf(z)));
def('NORMSDIST', 'n', ([z]) => normCdf(z));
def('NORM.INV', 'nnn', ([p, m, s]) => (p <= 0 || p >= 1 || s <= 0 ? ERR.NUM : m + s * normInv(p))); alias('NORMINV', 'NORM.INV');
def('NORM.S.INV', 'n', ([p]) => (p <= 0 || p >= 1 ? ERR.NUM : normInv(p))); alias('NORMSINV', 'NORM.S.INV');
def('PHI', 'n', ([x]) => normPdf(x));
def('GAUSS', 'n', ([x]) => normCdf(x) - 0.5);
def('FISHER', 'n', ([x]) => (Math.abs(x) >= 1 ? ERR.NUM : 0.5 * Math.log((1 + x) / (1 - x))));
def('FISHERINV', 'n', ([y]) => Math.tanh(y));
def('LOGNORM.DIST', 'nnnb', ([x, m, s, c]) => (x <= 0 || s <= 0 ? ERR.NUM : c ? normCdf((Math.log(x) - m) / s) : normPdf((Math.log(x) - m) / s) / (x * s)));
def('LOGNORMDIST', 'nnn', ([x, m, s]) => (x <= 0 || s <= 0 ? ERR.NUM : normCdf((Math.log(x) - m) / s)));
def('LOGNORM.INV', 'nnn', ([p, m, s]) => (p <= 0 || p >= 1 || s <= 0 ? ERR.NUM : Math.exp(m + s * normInv(p)))); alias('LOGINV', 'LOGNORM.INV');
def('EXPON.DIST', 'nnb', ([x, l, c]) => (x < 0 || l <= 0 ? ERR.NUM : c ? 1 - Math.exp(-l * x) : l * Math.exp(-l * x))); alias('EXPONDIST', 'EXPON.DIST');
const binomPmf = (k, n, p) => combin(n, k) * Math.pow(p, k) * Math.pow(1 - p, n - k);
def('BINOM.DIST', 'nnnb', ([k, n, p, c]) => {
  k = Math.floor(k); n = Math.floor(n);
  if (k < 0 || k > n || p < 0 || p > 1) return ERR.NUM;
  if (!c) return binomPmf(k, n, p);
  let s = 0; for (let i = 0; i <= k; i++) s += binomPmf(i, n, p); return Math.min(1, s);
}); alias('BINOMDIST', 'BINOM.DIST');
def('BINOM.INV', 'nnn', ([n, p, a]) => { n = Math.floor(n); if (n < 0 || p < 0 || p > 1 || a <= 0 || a >= 1) return ERR.NUM; let s = 0; for (let k = 0; k <= n; k++) { s += binomPmf(k, n, p); if (s >= a - 1e-12) return k; } return n; }); alias('CRITBINOM', 'BINOM.INV');
def('NEGBINOM.DIST', 'nnnb', ([f, s, p, c]) => { f = Math.floor(f); s = Math.floor(s); if (f < 0 || s < 1 || p < 0 || p > 1) return ERR.NUM; const pmf = (x) => combin(x + s - 1, s - 1) * Math.pow(p, s) * Math.pow(1 - p, x); if (!c) return pmf(f); let t = 0; for (let i = 0; i <= f; i++) t += pmf(i); return t; });
def('NEGBINOMDIST', 'nnn', ([f, s, p]) => combin(Math.floor(f) + Math.floor(s) - 1, Math.floor(s) - 1) * Math.pow(p, Math.floor(s)) * Math.pow(1 - p, Math.floor(f)));
def('POISSON.DIST', 'nnb', ([x, m, c]) => { x = Math.floor(x); if (x < 0 || m < 0) return ERR.NUM; if (!c) return Math.exp(-m + x * Math.log(m) - gammaln(x + 1)); return 1 - gammp(x + 1, m); }); alias('POISSON', 'POISSON.DIST');
def('HYPGEOM.DIST', 'nnnnb', ([k, n, K, N, c]) => { const pmf = (i) => (combin(K, i) * combin(N - K, n - i)) / combin(N, n); if (!c) return pmf(Math.floor(k)); let s = 0; for (let i = 0; i <= k; i++) s += pmf(i); return s; });
def('WEIBULL.DIST', 'nnnb', ([x, a, b, c]) => (x < 0 || a <= 0 || b <= 0 ? ERR.NUM : c ? 1 - Math.exp(-Math.pow(x / b, a)) : (a / Math.pow(b, a)) * Math.pow(x, a - 1) * Math.exp(-Math.pow(x / b, a)))); alias('WEIBULL', 'WEIBULL.DIST');
const gammaCdf = (x, a, b) => gammp(a, x / b);
def('GAMMA.DIST', 'nnnb', ([x, a, b, c]) => (x < 0 || a <= 0 || b <= 0 ? ERR.NUM : c ? gammaCdf(x, a, b) : Math.exp((a - 1) * Math.log(x) - x / b - gammaln(a) - a * Math.log(b)))); alias('GAMMADIST', 'GAMMA.DIST');
def('GAMMA.INV', 'nnn', ([p, a, b]) => (p < 0 || p >= 1 || a <= 0 || b <= 0 ? ERR.NUM : invert((x) => gammaCdf(x, a, b), p, 0, a * b * 10 + 10))); alias('GAMMAINV', 'GAMMA.INV');
const chiCdf = (x, k) => gammp(k / 2, x / 2);
def('CHISQ.DIST', 'nnb', ([x, k, c]) => { k = Math.floor(k); if (x < 0 || k < 1) return ERR.NUM; return c ? chiCdf(x, k) : x === 0 ? (k === 2 ? 0.5 : 0) : Math.exp((k / 2 - 1) * Math.log(x) - x / 2 - (k / 2) * Math.log(2) - gammaln(k / 2)); });
def('CHISQ.DIST.RT', 'nn', ([x, k]) => (x < 0 || k < 1 ? ERR.NUM : 1 - chiCdf(x, Math.floor(k)))); alias('CHIDIST', 'CHISQ.DIST.RT');
def('CHISQ.INV', 'nn', ([p, k]) => (p < 0 || p >= 1 || k < 1 ? ERR.NUM : invert((x) => chiCdf(x, Math.floor(k)), p, 0, k * 10 + 10)));
def('CHISQ.INV.RT', 'nn', ([p, k]) => (p <= 0 || p > 1 || k < 1 ? ERR.NUM : invert((x) => chiCdf(x, Math.floor(k)), 1 - p, 0, k * 10 + 10))); alias('CHIINV', 'CHISQ.INV.RT');
def('CHISQ.TEST', 'rr', ([o, e], ctx) => { const a = toArr(o, ctx), b = toArr(e, ctx); if (a.data.length !== b.data.length) return ERR.NA; let x = 0; for (let i = 0; i < a.data.length; i++) x += (a.data[i] - b.data[i]) ** 2 / b.data[i]; const df = a.rows > 1 && a.cols > 1 ? (a.rows - 1) * (a.cols - 1) : a.data.length - 1; return 1 - chiCdf(x, df); }); alias('CHITEST', 'CHISQ.TEST');
const tCdf = (t, v) => { const x = v / (v + t * t); const p = 0.5 * betai(x, v / 2, 0.5); return t > 0 ? 1 - p : p; };
def('T.DIST', 'nnb', ([t, v, c]) => { if (v < 1) return ERR.NUM; return c ? tCdf(t, v) : Math.exp(gammaln((v + 1) / 2) - gammaln(v / 2)) / Math.sqrt(v * Math.PI) * Math.pow(1 + (t * t) / v, -(v + 1) / 2); });
def('T.DIST.RT', 'nn', ([t, v]) => (v < 1 ? ERR.NUM : 1 - tCdf(t, v)));
def('T.DIST.2T', 'nn', ([t, v]) => (t < 0 || v < 1 ? ERR.NUM : 2 * (1 - tCdf(t, v))));
def('TDIST', 'nnn', ([t, v, tails]) => (t < 0 || v < 1 ? ERR.NUM : tails * (1 - tCdf(t, Math.floor(v)))));
const tInv = (p, v) => (p === 0.5 ? 0 : p < 0.5 ? -invert((t) => tCdf(t, v), 1 - p, 0, 100) : invert((t) => tCdf(t, v), p, 0, 100));
def('T.INV', 'nn', ([p, v]) => (p <= 0 || p >= 1 || v < 1 ? ERR.NUM : tInv(p, v)));
def('T.INV.2T', 'nn', ([p, v]) => (p <= 0 || p > 1 || v < 1 ? ERR.NUM : tInv(1 - p / 2, v))); alias('TINV', 'T.INV.2T');
const fCdf = (x, a, b) => betai((a * x) / (a * x + b), a / 2, b / 2);
def('F.DIST', 'nnnb', ([x, a, b, c]) => { if (x < 0 || a < 1 || b < 1) return ERR.NUM; if (c) return fCdf(x, a, b); return Math.sqrt(Math.pow(a * x, a) * Math.pow(b, b) / Math.pow(a * x + b, a + b)) / (x * Math.exp(gammaln(a / 2) + gammaln(b / 2) - gammaln((a + b) / 2))); });
def('F.DIST.RT', 'nnn', ([x, a, b]) => (x < 0 || a < 1 || b < 1 ? ERR.NUM : 1 - fCdf(x, Math.floor(a), Math.floor(b)))); alias('FDIST', 'F.DIST.RT');
def('F.INV', 'nnn', ([p, a, b]) => (p < 0 || p >= 1 ? ERR.NUM : invert((x) => fCdf(x, a, b), p, 0, 100)));
def('F.INV.RT', 'nnn', ([p, a, b]) => (p <= 0 || p > 1 ? ERR.NUM : invert((x) => fCdf(x, a, b), 1 - p, 0, 100))); alias('FINV', 'F.INV.RT');
def('BETA.DIST', 'nnnb|nn', ([x, a, b, c, A = 0, B = 1]) => { if (a <= 0 || b <= 0 || x < A || x > B || A === B) return ERR.NUM; const z = (x - A) / (B - A); if (c) return betai(z, a, b); return Math.exp((a - 1) * Math.log(z) + (b - 1) * Math.log(1 - z) - (gammaln(a) + gammaln(b) - gammaln(a + b))) / (B - A); });
def('BETADIST', 'nnn|nn', ([x, a, b, A = 0, B = 1]) => (a <= 0 || b <= 0 || x < A || x > B ? ERR.NUM : betai((x - A) / (B - A), a, b)));
def('BETA.INV', 'nnn|nn', ([p, a, b, A = 0, B = 1]) => (p <= 0 || p > 1 || a <= 0 || b <= 0 ? ERR.NUM : A + (B - A) * invert((x) => betai(x, a, b), p, 0, 1))); alias('BETAINV', 'BETA.INV');
def('CONFIDENCE.NORM', 'nnn', ([a, s, n]) => (a <= 0 || a >= 1 || s <= 0 || n < 1 ? ERR.NUM : normInv(1 - a / 2) * s / Math.sqrt(Math.floor(n)))); alias('CONFIDENCE', 'CONFIDENCE.NORM');
def('CONFIDENCE.T', 'nnn', ([a, s, n]) => (a <= 0 || a >= 1 || s <= 0 || n < 2 ? ERR.NUM : tInv(1 - a / 2, Math.floor(n) - 1) * s / Math.sqrt(Math.floor(n))));
def('Z.TEST', 'rn|n', ([r, x, s], ctx) => { const xs = nums([r], ctx); if (!xs.length) return ERR.NA; const sig = s ?? Math.sqrt(devsq(xs) / (xs.length - 1)); return 1 - normCdf((mean(xs) - x) / (sig / Math.sqrt(xs.length))); }); alias('ZTEST', 'Z.TEST');
def('T.TEST', 'rrnn', ([a, b, tails, type], ctx) => {
  tails = Math.trunc(tails); type = Math.trunc(type);
  if (![1, 2].includes(tails) || ![1, 2, 3].includes(type)) return ERR.NUM;
  let t, df;
  if (type === 1) { const p = pairs(a, b, ctx).map(([x, y]) => x - y); const n = p.length; t = mean(p) / Math.sqrt(devsq(p) / (n - 1) / n); df = n - 1; }
  else {
    const x = nums([a], ctx), y = nums([b], ctx), n1 = x.length, n2 = y.length, v1 = devsq(x) / (n1 - 1), v2 = devsq(y) / (n2 - 1);
    if (type === 2) { df = n1 + n2 - 2; const sp = ((n1 - 1) * v1 + (n2 - 1) * v2) / df; t = (mean(x) - mean(y)) / Math.sqrt(sp * (1 / n1 + 1 / n2)); }
    else { const q1 = v1 / n1, q2 = v2 / n2; t = (mean(x) - mean(y)) / Math.sqrt(q1 + q2); df = (q1 + q2) ** 2 / (q1 * q1 / (n1 - 1) + q2 * q2 / (n2 - 1)); }
  }
  return tails * (1 - tCdf(Math.abs(t), df));
}); alias('TTEST', 'T.TEST');
def('PROB', 'rrn|n', ([xr, pr, lo, hi], ctx) => { const p = pairs(xr, pr, ctx); if (hi === undefined) hi = lo; let s = 0; for (const [x, q] of p) if (x >= lo && x <= hi) s += q; return s; });

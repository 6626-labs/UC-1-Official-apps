// Financial functions.
import { def, alias, numbers, toArr, ERR, isErr, Arr } from './eval.js';
import { yearfrac } from './fn-date.js';

function fv(r, n, p, pv, t) { if (r === 0) return -(pv + p * n); const f = Math.pow(1 + r, n); return -(pv * f + (p * (1 + r * t) * (f - 1)) / r); }
function pmt(r, n, pv, fvv, t) { if (r === 0) return -(pv + fvv) / n; const f = Math.pow(1 + r, n); return -(r * (pv * f + fvv)) / ((1 + r * t) * (f - 1)); }
function pv(r, n, p, fvv, t) { if (r === 0) return -(fvv + p * n); const f = Math.pow(1 + r, n); return -(fvv + (p * (1 + r * t) * (f - 1)) / r) / f; }
function nper(r, p, pvv, fvv, t) {
  if (r === 0) return p === 0 ? ERR.NUM : -(pvv + fvv) / p;
  const a = p * (1 + r * t) - fvv * r, b = pvv * r + p * (1 + r * t);
  if (a / b <= 0) return ERR.NUM;
  return Math.log(a / b) / Math.log(1 + r);
}
function ipmt(r, per, n, pvv, fvv, t) {
  if (per < 1 || per > n) return ERR.NUM;
  const p = pmt(r, n, pvv, fvv, t);
  let i;
  if (per === 1) i = t ? 0 : -pvv * r;
  else i = t ? (fv(r, per - 2, p, pvv, 1) - p) * r : fv(r, per - 1, p, pvv, 0) * r;
  return i;
}
def('FV', 'nn|nnn', ([r, n, p = 0, pvv = 0, t = 0]) => fv(r, n, p ?? 0, pvv ?? 0, t ? 1 : 0));
def('PV', 'nn|nnn', ([r, n, p = 0, fvv = 0, t = 0]) => pv(r, n, p ?? 0, fvv ?? 0, t ? 1 : 0));
def('PMT', 'nnn|nn', ([r, n, pvv, fvv = 0, t = 0]) => (n === 0 ? ERR.NUM : pmt(r, n, pvv, fvv ?? 0, t ? 1 : 0)));
def('NPER', 'nnn|nn', ([r, p, pvv, fvv = 0, t = 0]) => nper(r, p, pvv, fvv ?? 0, t ? 1 : 0));
def('IPMT', 'nnnn|nn', ([r, per, n, pvv, fvv = 0, t = 0]) => ipmt(r, per, n, pvv, fvv ?? 0, t ? 1 : 0));
def('PPMT', 'nnnn|nn', ([r, per, n, pvv, fvv = 0, t = 0]) => { const i = ipmt(r, per, n, pvv, fvv ?? 0, t ? 1 : 0); return isErr(i) ? i : pmt(r, n, pvv, fvv ?? 0, t ? 1 : 0) - i; });
def('CUMIPMT', 'nnnnnn', ([r, n, pvv, s, e, t]) => { if (r <= 0 || n <= 0 || pvv <= 0 || s < 1 || e < s || e > n || (t !== 0 && t !== 1)) return ERR.NUM; let x = 0; for (let k = Math.ceil(s); k <= Math.floor(e); k++) x += ipmt(r, k, n, pvv, 0, t); return x; });
def('CUMPRINC', 'nnnnnn', ([r, n, pvv, s, e, t]) => { if (r <= 0 || n <= 0 || pvv <= 0 || s < 1 || e < s || e > n || (t !== 0 && t !== 1)) return ERR.NUM; const p = pmt(r, n, pvv, 0, t); let x = 0; for (let k = Math.ceil(s); k <= Math.floor(e); k++) x += p - ipmt(r, k, n, pvv, 0, t); return x; });
def('ISPMT', 'nnnn', ([r, per, n, pvv]) => pvv * r * (per / n - 1));
def('RATE', 'nnn|nnn', ([n, p, pvv, fvv = 0, t = 0, guess = 0.1]) => {
  fvv = fvv ?? 0; t = t ? 1 : 0;
  let r = guess ?? 0.1;
  for (let i = 0; i < 100; i++) {
    const f = r === 0 ? pvv + p * n + fvv : pvv * Math.pow(1 + r, n) + (p * (1 + r * t) * (Math.pow(1 + r, n) - 1)) / r + fvv;
    const h = 1e-7;
    const r2 = r + h;
    const f2 = pvv * Math.pow(1 + r2, n) + (p * (1 + r2 * t) * (Math.pow(1 + r2, n) - 1)) / r2 + fvv;
    const d = (f2 - f) / h;
    if (!isFinite(d) || d === 0) return ERR.NUM;
    const nr = r - f / d;
    if (Math.abs(nr - r) < 1e-10) return nr;
    r = nr;
  }
  return ERR.NUM;
});
def('NPV', 'nr*', ([r, ...xs], ctx) => { const v = numbers(xs, ctx, { blankZero: false }); if (isErr(v)) return v; return v.reduce((s, x, i) => s + x / Math.pow(1 + r, i + 1), 0); });
function irr(vals, guess) {
  if (!vals.some((v) => v > 0) || !vals.some((v) => v < 0)) return ERR.NUM;
  const f = (r) => vals.reduce((s, v, i) => s + v / Math.pow(1 + r, i), 0);
  const df = (r) => vals.reduce((s, v, i) => s - (i * v) / Math.pow(1 + r, i + 1), 0);
  let r = guess;
  for (let i = 0; i < 100; i++) {
    const y = f(r), d = df(r);
    if (d === 0) break;
    const nr = r - y / d;
    if (Math.abs(nr - r) < 1e-12) return nr;
    r = nr;
    if (r <= -1) r = -0.999999;
  }
  // Fall back to bisection.
  let lo = -0.9999, hi = 10;
  if (f(lo) * f(hi) > 0) return ERR.NUM;
  for (let i = 0; i < 300; i++) { const m = (lo + hi) / 2; if (f(lo) * f(m) <= 0) hi = m; else lo = m; }
  return (lo + hi) / 2;
}
def('IRR', 'r|n', ([x, g = 0.1], ctx) => { const v = numbers([x], ctx, { blankZero: false }); if (isErr(v)) return v; return irr(v, g); });
def('MIRR', 'rnn', ([x, fr, rr], ctx) => {
  const v = numbers([x], ctx, { blankZero: false }); if (isErr(v)) return v;
  const n = v.length;
  let pvNeg = 0, fvPos = 0;
  v.forEach((c, i) => { if (c < 0) pvNeg += c / Math.pow(1 + fr, i); else fvPos += c * Math.pow(1 + rr, n - 1 - i); });
  if (pvNeg === 0 || fvPos === 0) return ERR.DIV0;
  return Math.pow(-fvPos / pvNeg, 1 / (n - 1)) - 1;
});
function xpairs(a, b, ctx) {
  const v = toArr(a, ctx).data, d = toArr(b, ctx).data;
  if (v.length !== d.length) throw ERR.NUM;
  for (const x of [...v, ...d]) { if (isErr(x)) throw x; if (typeof x !== 'number') throw ERR.VALUE; }
  const d0 = Math.floor(d[0]);
  for (const x of d) if (Math.floor(x) < d0) throw ERR.NUM;
  return v.map((x, i) => [x, (Math.floor(d[i]) - d0) / 365]);
}
const xnpv = (r, p) => p.reduce((s, [v, t]) => s + v / Math.pow(1 + r, t), 0);
def('XNPV', 'nrr', ([r, v, d], ctx) => xnpv(r, xpairs(v, d, ctx)));
def('XIRR', 'rr|n', ([v, d, g = 0.1], ctx) => {
  const p = xpairs(v, d, ctx);
  if (!p.some(([x]) => x > 0) || !p.some(([x]) => x < 0)) return ERR.NUM;
  let r = g;
  for (let i = 0; i < 100; i++) {
    const y = xnpv(r, p), dy = p.reduce((s, [x, t]) => s - (t * x) / Math.pow(1 + r, t + 1), 0);
    if (!dy) break;
    const nr = r - y / dy;
    if (Math.abs(nr - r) < 1e-12) return nr;
    r = nr <= -1 ? (r - 1) / 2 : nr;
  }
  let lo = -0.9999, hi = 100;
  if (xnpv(lo, p) * xnpv(hi, p) > 0) return ERR.NUM;
  for (let i = 0; i < 300; i++) { const m = (lo + hi) / 2; if (xnpv(lo, p) * xnpv(m, p) <= 0) hi = m; else lo = m; }
  return (lo + hi) / 2;
});
def('EFFECT', 'nn', ([r, n]) => { n = Math.trunc(n); return r <= 0 || n < 1 ? ERR.NUM : Math.pow(1 + r / n, n) - 1; });
def('NOMINAL', 'nn', ([r, n]) => { n = Math.trunc(n); return r <= 0 || n < 1 ? ERR.NUM : n * (Math.pow(1 + r, 1 / n) - 1); });
def('PDURATION', 'nnn', ([r, p, f]) => (r <= 0 || p <= 0 || f <= 0 ? ERR.NUM : (Math.log(f) - Math.log(p)) / Math.log(1 + r)));
def('RRI', 'nnn', ([n, p, f]) => (n <= 0 ? ERR.NUM : Math.pow(f / p, 1 / n) - 1));
def('FVSCHEDULE', 'nr', ([p, s], ctx) => { const xs = numbers([s], ctx); if (isErr(xs)) return xs; return xs.reduce((a, r) => a * (1 + r), p); });
def('SLN', 'nnn', ([c, s, l]) => (l === 0 ? ERR.DIV0 : (c - s) / l));
def('SYD', 'nnnn', ([c, s, l, p]) => (p < 1 || p > l ? ERR.NUM : ((c - s) * (l - p + 1) * 2) / (l * (l + 1))));
def('DB', 'nnnn|n', ([c, s, l, p, m = 12]) => {
  if (c < 0 || s < 0 || l <= 0 || p <= 0 || m < 1 || m > 12 || p > l + 1) return ERR.NUM;
  const rate = Math.round((1 - Math.pow(s / c, 1 / l)) * 1000) / 1000;
  let total = 0, dep = 0;
  for (let i = 1; i <= Math.trunc(p); i++) {
    if (i === 1) dep = (c * rate * m) / 12;
    else if (i === l + 1) dep = ((c - total) * rate * (12 - m)) / 12;
    else dep = (c - total) * rate;
    total += dep;
  }
  return dep;
});
function ddb(c, s, l, p, f) {
  let total = 0, dep = 0;
  for (let i = 1; i <= p; i++) { dep = Math.min((c - total) * (f / l), Math.max(0, c - s - total)); total += dep; }
  return dep;
}
def('DDB', 'nnnn|n', ([c, s, l, p, f = 2]) => (c < 0 || s < 0 || l <= 0 || p <= 0 || p > l || f <= 0 ? ERR.NUM : ddb(c, s, l, Math.trunc(p), f)));
def('VDB', 'nnnnn|nb', ([c, s, l, a, b, f = 2, noSwitch = false]) => {
  if (a < 0 || b < a || b > l || c < 0 || s < 0) return ERR.NUM;
  // Period by period, switching to straight line when it is larger.
  let total = 0, value = c;
  const per = (i) => {
    const d = (value * f) / l;
    const sl = (value - s) / (l - i);
    let dep = noSwitch ? Math.min(d, Math.max(0, value - s)) : Math.max(d, sl);
    dep = Math.min(dep, Math.max(0, value - s));
    return dep;
  };
  let res = 0;
  for (let i = 0; i < Math.ceil(b); i++) {
    const dep = per(i);
    const lo = Math.max(a, i), hi = Math.min(b, i + 1);
    if (hi > lo) res += dep * (hi - lo);
    value -= dep;
    total += dep;
  }
  return res;
});
def('DOLLARDE', 'nn', ([d, f]) => { f = Math.trunc(f); if (f < 0) return ERR.NUM; if (f === 0) return ERR.DIV0; const i = Math.trunc(d); return i + ((d - i) * Math.pow(10, Math.ceil(Math.log10(f)))) / f; });
def('DOLLARFR', 'nn', ([d, f]) => { f = Math.trunc(f); if (f < 0) return ERR.NUM; if (f === 0) return ERR.DIV0; const i = Math.trunc(d); return i + ((d - i) * f) / Math.pow(10, Math.ceil(Math.log10(f))); });
def('TBILLPRICE', 'nnn', ([s, m, d]) => { const days = Math.floor(m) - Math.floor(s); return days <= 0 || days > 366 ? ERR.NUM : 100 * (1 - (d * days) / 360); });
def('TBILLYIELD', 'nnn', ([s, m, p]) => { const days = Math.floor(m) - Math.floor(s); return days <= 0 || days > 366 || p <= 0 ? ERR.NUM : ((100 - p) / p) * (360 / days); });
def('TBILLEQ', 'nnn', ([s, m, d]) => { const days = Math.floor(m) - Math.floor(s); return days <= 0 || days > 366 ? ERR.NUM : (365 * d) / (360 - d * days); });
def('DISC', 'nnnn|n', ([s, m, p, r, b = 0]) => (p <= 0 || r <= 0 || s >= m ? ERR.NUM : ((r - p) / r) / yearfrac(s, m, Math.trunc(b))));
def('INTRATE', 'nnnn|n', ([s, m, i, r, b = 0]) => (i <= 0 || r <= 0 || s >= m ? ERR.NUM : ((r - i) / i) / yearfrac(s, m, Math.trunc(b))));
def('RECEIVED', 'nnnn|n', ([s, m, i, d, b = 0]) => (i <= 0 || d <= 0 || s >= m ? ERR.NUM : i / (1 - d * yearfrac(s, m, Math.trunc(b)))));
def('PRICEDISC', 'nnnn|n', ([s, m, d, r, b = 0]) => (d <= 0 || r <= 0 || s >= m ? ERR.NUM : r - d * r * yearfrac(s, m, Math.trunc(b))));
def('YIELDDISC', 'nnnn|n', ([s, m, p, r, b = 0]) => (p <= 0 || r <= 0 || s >= m ? ERR.NUM : ((r - p) / p) / yearfrac(s, m, Math.trunc(b))));

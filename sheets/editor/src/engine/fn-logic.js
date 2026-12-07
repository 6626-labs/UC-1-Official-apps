// Logical, information, LET/LAMBDA, engineering and database functions.
import { def, alias, ev, val, evaluate, eachValue, numbers, toArr, refToArr, applyLambda, ERR, isErr, Arr, Ref, compare } from './eval.js';
import { toBool, toNum, toStr, ERROR_TYPE, XErr, colName } from './core.js';
import { criteria } from './criteria.js';
import { FUNCS } from './eval.js';

const scalar = (v, ctx) => { v = val(v, ctx); return v instanceof Arr ? v : v; };
function truth(v) {
  if (v instanceof Arr) return v;
  return toBool(v);
}

// IF evaluates only the branch it needs, but lifts over arrays.
def('IF', 'v|vv', (nodes, ctx) => {
  const c = scalar(ev(nodes[0], ctx), ctx);
  const pick = (t) => (t ? (nodes[1] ? ev(nodes[1], ctx) : true) : nodes.length > 2 ? (nodes[2].t === 'empty' ? 0 : ev(nodes[2], ctx)) : false);
  if (c instanceof Arr) {
    const a = val(nodes[1] ? ev(nodes[1], ctx) : true, ctx), b = val(nodes.length > 2 ? ev(nodes[2], ctx) : false, ctx);
    const out = new Arr(c.rows, c.cols);
    for (let i = 0; i < c.rows; i++) for (let j = 0; j < c.cols; j++) {
      const t = toBool(c.data[i * c.cols + j]);
      const src = isErr(t) ? t : t ? a : b;
      out.data[i * c.cols + j] = src instanceof Arr ? src.get(i, j) : src;
    }
    return out;
  }
  const t = toBool(c);
  if (isErr(t)) return t;
  const r = pick(t);
  return r === null && nodes[t ? 1 : 2]?.t === 'empty' ? 0 : r;
}, { raw: true });
def('IFS', 'vv|v*', (nodes, ctx) => {
  if (nodes.length % 2) return ERR.VALUE;
  for (let i = 0; i < nodes.length; i += 2) {
    const t = toBool(scalar(ev(nodes[i], ctx), ctx));
    if (isErr(t)) return t;
    if (t) return ev(nodes[i + 1], ctx);
  }
  return ERR.NA;
}, { raw: true });
def('IFERROR', 'vv', (nodes, ctx) => {
  const v = val(ev(nodes[0], ctx), ctx);
  if (v instanceof Arr) { let alt; return new Arr(v.rows, v.cols, v.data.map((x) => (isErr(x) ? (alt === undefined ? (alt = val(ev(nodes[1], ctx), ctx)) : alt) : x))); }
  return isErr(v) ? ev(nodes[1], ctx) : v;
}, { raw: true });
def('IFNA', 'vv', (nodes, ctx) => {
  const v = val(ev(nodes[0], ctx), ctx);
  if (v instanceof Arr) { const alt = val(ev(nodes[1], ctx), ctx); return new Arr(v.rows, v.cols, v.data.map((x) => (x === ERR.NA ? alt : x))); }
  return v === ERR.NA ? ev(nodes[1], ctx) : v;
}, { raw: true });
def('SWITCH', 'vvv|v*', (nodes, ctx) => {
  const x = val(ev(nodes[0], ctx), ctx);
  if (isErr(x)) return x;
  let i = 1;
  for (; i + 1 < nodes.length; i += 2) {
    const v = val(ev(nodes[i], ctx), ctx);
    if (isErr(v)) return v;
    if (compare(x, v) === 0 && typeof x === typeof v) return ev(nodes[i + 1], ctx);
  }
  return i < nodes.length ? ev(nodes[i], ctx) : ERR.NA;
}, { raw: true });
function logical(args, ctx, init, f) {
  let acc = init, any = false, err = null;
  eachValue(args, ctx, (v, direct) => {
    if (isErr(v)) { err = v; return false; }
    if (typeof v === 'boolean' || typeof v === 'number') { any = true; acc = f(acc, typeof v === 'boolean' ? v : v !== 0); }
    else if (direct && typeof v === 'string') { const b = toBool(v); if (isErr(b)) { err = b; return false; } any = true; acc = f(acc, b); }
  });
  return err || (any ? acc : ERR.VALUE);
}
def('AND', 'r*', (a, ctx) => logical(a, ctx, true, (x, y) => x && y));
def('OR', 'r*', (a, ctx) => logical(a, ctx, false, (x, y) => x || y));
def('XOR', 'r*', (a, ctx) => logical(a, ctx, false, (x, y) => x !== y));
def('NOT', 'b', ([b]) => !b);
def('TRUE', '', () => true);
def('FALSE', '', () => false);

// LET(name, value, ..., result)
def('LET', 'vvv|v*', (nodes, ctx) => {
  if (nodes.length % 2 === 0) return ERR.VALUE;
  const vars = new Map();
  const sub = { ...ctx, locals: { vars, parent: ctx.locals } };
  for (let i = 0; i + 1 < nodes.length; i += 2) {
    if (nodes[i].t !== 'name') return ERR.VALUE;
    let v = ev(nodes[i + 1], sub);
    vars.set(nodes[i].name.toUpperCase(), v);
  }
  return ev(nodes[nodes.length - 1], sub);
}, { raw: true });
def('LAMBDA', 'v|v*', (nodes, ctx) => {
  const params = nodes.slice(0, -1).map((n) => (n.t === 'name' ? n.name.toUpperCase() : null));
  if (params.includes(null)) return ERR.VALUE;
  return { lambda: true, params, body: nodes[nodes.length - 1], ctx };
}, { raw: true });
const lam = (v) => { if (!v || !v.lambda) throw ERR.VALUE; return v; };
def('MAP', 'rr|r*', (args, ctx) => {
  const fn = lam(args[args.length - 1]);
  const arrs = args.slice(0, -1).map((a) => toArr(a, ctx));
  const a0 = arrs[0];
  return new Arr(a0.rows, a0.cols, a0.data.map((_, i) => val(applyLambda(fn, arrs.map((a) => a.data[i] ?? 0), ctx), ctx)));
});
def('REDUCE', 'vrr', ([init, x, fn], ctx) => { lam(fn); let acc = init; for (const v of toArr(x, ctx).data) acc = val(applyLambda(fn, [acc, v], ctx), ctx); return acc; });
def('SCAN', 'vrr', ([init, x, fn], ctx) => { lam(fn); const a = toArr(x, ctx); let acc = init; return new Arr(a.rows, a.cols, a.data.map((v) => (acc = val(applyLambda(fn, [acc, v], ctx), ctx)))); });
def('BYROW', 'rr', ([x, fn], ctx) => { lam(fn); const a = toArr(x, ctx); return new Arr(a.rows, 1, a.to2D().map((r) => { const v = val(applyLambda(fn, [new Arr(1, a.cols, r)], ctx), ctx); return v instanceof Arr ? ERR.CALC : v; })); });
def('BYCOL', 'rr', ([x, fn], ctx) => { lam(fn); const a = toArr(x, ctx); const out = []; for (let j = 0; j < a.cols; j++) { const col = new Arr(a.rows, 1, Array.from({ length: a.rows }, (_, i) => a.data[i * a.cols + j])); const v = val(applyLambda(fn, [col], ctx), ctx); out.push(v instanceof Arr ? ERR.CALC : v); } return new Arr(1, a.cols, out); });
def('MAKEARRAY', 'nnr', ([r, c, fn], ctx) => { lam(fn); r = Math.trunc(r); c = Math.trunc(c); if (r < 1 || c < 1) return ERR.VALUE; const out = new Arr(r, c); for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) out.data[i * c + j] = val(applyLambda(fn, [i + 1, j + 1], ctx), ctx); return out; }, { noLift: true });
def('ISOMITTED', 'v', ([v]) => v === undefined);

// ---- information ----
const info = (name, f) => def(name, 'v', ([v]) => f(v));
info('ISBLANK', (v) => v === null);
info('ISERR', (v) => isErr(v) && v !== ERR.NA);
info('ISERROR', (v) => isErr(v));
info('ISNA', (v) => v === ERR.NA);
info('ISLOGICAL', (v) => typeof v === 'boolean');
info('ISNUMBER', (v) => typeof v === 'number');
info('ISTEXT', (v) => typeof v === 'string');
info('ISNONTEXT', (v) => typeof v !== 'string');
def('ISEVEN', 'n', ([n]) => Math.floor(Math.abs(n)) % 2 === 0);
def('ISODD', 'n', ([n]) => Math.floor(Math.abs(n)) % 2 === 1);
def('ISREF', 'v', (nodes, ctx) => ev(nodes[0], ctx) instanceof Ref, { raw: true });
def('ISFORMULA', 'r', ([r]) => (r instanceof Ref ? !!(r.sheet.get(r.r1, r.c1)?.f != null && !r.sheet.get(r.r1, r.c1)?.anchor) : ERR.VALUE));
info('N', (v) => (typeof v === 'number' ? v : typeof v === 'boolean' ? +v : isErr(v) ? v : 0));
def('NA', '', () => ERR.NA);
info('ERROR.TYPE', (v) => (isErr(v) ? ERROR_TYPE[v.code] ?? ERR.NA : ERR.NA));
def('TYPE', 'a', ([v]) => (v instanceof Arr ? 64 : typeof v === 'number' || v === null ? 1 : typeof v === 'string' ? 2 : typeof v === 'boolean' ? 4 : isErr(v) ? 16 : 1));
def('SHEET', '|r', ([r], ctx) => 1 + ctx.book.sheets.indexOf(r instanceof Ref ? r.sheet : typeof r === 'string' ? ctx.book.sheetByName(r) : ctx.sheet));
def('SHEETS', '|r', ([r], ctx) => (r === undefined ? ctx.book.sheets.length : 1));
def('CELL', 's|r', ([type, ref], ctx) => {
  const r = ref instanceof Ref ? ref : new Ref(ctx.sheet, ctx.r, ctx.c);
  const cell = r.sheet.get(r.r1, r.c1);
  switch (type.toLowerCase()) {
    case 'address': return '$' + colName(r.c1) + '$' + (r.r1 + 1);
    case 'row': return r.r1 + 1;
    case 'col': return r.c1 + 1;
    case 'contents': return cell ? cell.v : 0;
    case 'type': return !cell || cell.v === null ? 'b' : typeof cell.v === 'string' ? 'l' : 'v';
    case 'sheetname': return r.sheet.name;
    case 'filename': return '[' + (ctx.book.props.title || 'Workbook') + ']' + r.sheet.name;
    case 'width': return Math.round(r.sheet.colWidth(r.c1) / 7);
    case 'format': { const f = ctx.book.style(cell?.s || 0).nf || 'General'; return f === 'General' ? 'G' : /%/.test(f) ? 'P' + ((f.split('.')[1] || '').replace(/\D/g, '').length) : /\$/.test(f) ? 'C' + ((f.split('.')[1] || '').replace(/[^0]/g, '').length) : 'F' + ((f.split('.')[1] || '').replace(/[^0]/g, '').length); }
  }
  return ERR.VALUE;
}, { volatile: true });

// ---- engineering ----
function fromBase(s, base, bits) {
  s = toStr(s).trim();
  if (s.length > 10 || !new RegExp('^[' + '0123456789ABCDEF'.slice(0, base) + ']*$', 'i').test(s)) throw ERR.NUM;
  if (s === '') return 0;
  let v = parseInt(s, base);
  const max = Math.pow(base, 10);
  if (s.length === 10 && v >= max / 2) v -= max;
  return v;
}
function toBase(n, base, places, minV, maxV) {
  n = Math.trunc(n);
  if (n < minV || n > maxV) throw ERR.NUM;
  let s = n < 0 ? (Math.pow(base, 10) + n).toString(base) : n.toString(base);
  s = s.toUpperCase();
  if (places !== undefined && places !== null) { if (n < 0) return s; places = Math.trunc(places); if (places < s.length || places > 10) throw ERR.NUM; s = s.padStart(places, '0'); }
  return s;
}
const lim = { 2: [-512, 511], 8: [-536870912, 536870911], 16: [-549755813888, 549755813887] };
for (const [from, fb] of [['BIN', 2], ['OCT', 8], ['HEX', 16], ['DEC', 10]]) {
  for (const [to, tb] of [['BIN', 2], ['OCT', 8], ['HEX', 16], ['DEC', 10]]) {
    if (from === to) continue;
    def(`${from}2${to}`, 'v|n', ([v, places]) => {
      const n = fb === 10 ? toNum(v) : fromBase(v, fb);
      if (isErr(n)) return n;
      if (tb === 10) return n;
      return toBase(n, tb, places, lim[tb][0], lim[tb][1]);
    });
  }
}
const bitOk = (n) => { if (n < 0 || n >= 2 ** 48 || !Number.isInteger(n)) throw ERR.NUM; return BigInt(n); };
def('BITAND', 'nn', ([a, b]) => Number(bitOk(a) & bitOk(b)));
def('BITOR', 'nn', ([a, b]) => Number(bitOk(a) | bitOk(b)));
def('BITXOR', 'nn', ([a, b]) => Number(bitOk(a) ^ bitOk(b)));
def('BITLSHIFT', 'nn', ([a, s]) => { const v = s >= 0 ? Number(bitOk(a) << BigInt(s)) : Number(bitOk(a) >> BigInt(-s)); if (v >= 2 ** 48) return ERR.NUM; return v; });
def('BITRSHIFT', 'nn', ([a, s]) => (s >= 0 ? Number(bitOk(a) >> BigInt(s)) : Number(bitOk(a) << BigInt(-s))));
def('DELTA', 'n|n', ([a, b = 0]) => (a === b ? 1 : 0));
def('GESTEP', 'n|n', ([a, b = 0]) => (a >= b ? 1 : 0));
// CONVERT for the common units.
const UNITS = {
  mass: { g: 1, kg: 1000, mg: 1e-3, lbm: 453.59237, ozm: 28.349523125, ton: 907184.74, stone: 6350.29318, u: 1.66053906660e-24 },
  length: { m: 1, km: 1000, cm: 0.01, mm: 0.001, um: 1e-6, nm: 1e-9, mi: 1609.344, yd: 0.9144, ft: 0.3048, in: 0.0254, Nmi: 1852, ang: 1e-10, ly: 9.46073047258e15 },
  time: { sec: 1, s: 1, min: 60, mn: 60, hr: 3600, day: 86400, d: 86400, wk: 604800, yr: 31557600 },
  area: { m2: 1, 'm^2': 1, km2: 1e6, 'km^2': 1e6, ha: 1e4, ar: 100, ft2: 0.09290304, 'ft^2': 0.09290304, in2: 0.00064516, 'in^2': 0.00064516, mi2: 2589988.110336, 'mi^2': 2589988.110336, yd2: 0.83612736, 'yd^2': 0.83612736, uk_acre: 4046.8564224, us_acre: 4046.87261 },
  volume: { l: 1, L: 1, lt: 1, ml: 0.001, mL: 0.001, m3: 1000, 'm^3': 1000, gal: 3.785411784, qt: 0.946352946, pt: 0.473176473, cup: 0.2365882365, oz: 0.0295735295625, tbs: 0.01478676478125, tsp: 0.00492892159375, uk_gal: 4.54609, ft3: 28.316846592, 'ft^3': 28.316846592, in3: 0.016387064, 'in^3': 0.016387064 },
  speed: { 'm/s': 1, 'm/sec': 1, 'm/h': 1 / 3600, 'm/hr': 1 / 3600, mph: 0.44704, kn: 0.514444444444444, admkn: 0.514773333 },
  energy: { J: 1, kJ: 1000, cal: 4.1868, kcal: 4186.8, eV: 1.602176634e-19, Wh: 3600, kWh: 3.6e6, BTU: 1055.05585262, btu: 1055.05585262 },
  power: { W: 1, w: 1, kW: 1000, HP: 745.69987158227, h: 745.69987158227, PS: 735.49875 },
  pressure: { Pa: 1, p: 1, kPa: 1000, atm: 101325, at: 101325, mmHg: 133.322, psi: 6894.75729316836, Torr: 133.322368421, bar: 1e5 },
  force: { N: 1, kN: 1000, dyn: 1e-5, lbf: 4.4482216152605 },
  info: { bit: 1, byte: 8, kbyte: 8000, Mbyte: 8e6, Gbyte: 8e9, kibyte: 8192, Mibyte: 8388608, Gibyte: 8589934592 },
};
def('CONVERT', 'nss', ([x, from, to]) => {
  const temp = { C: [1, 0], cel: [1, 0], F: [5 / 9, -32], fah: [5 / 9, -32], K: [1, -273.15], kel: [1, -273.15] };
  if (temp[from] && temp[to]) {
    let c = from === 'C' || from === 'cel' ? x : from === 'F' || from === 'fah' ? ((x - 32) * 5) / 9 : x - 273.15;
    return to === 'C' || to === 'cel' ? c : to === 'F' || to === 'fah' ? (c * 9) / 5 + 32 : c + 273.15;
  }
  for (const g of Object.values(UNITS)) if (from in g && to in g) return (x * g[from]) / g[to];
  return ERR.NA;
});

// ---- database functions ----
function db(dbRef, field, critRef, ctx) {
  const d = toArr(dbRef, ctx).to2D(), c = toArr(critRef, ctx).to2D();
  if (d.length < 1 || c.length < 1) throw ERR.VALUE;
  const heads = d[0].map((h) => toStr(h).toLowerCase());
  let col;
  if (typeof field === 'number') col = Math.trunc(field) - 1;
  else col = heads.indexOf(toStr(field).toLowerCase());
  if (field !== null && field !== undefined && (col < 0 || col >= heads.length)) throw ERR.VALUE;
  const cheads = c[0].map((h) => heads.indexOf(toStr(h).toLowerCase()));
  const rows = c.slice(1).map((r) => r.map((v, j) => [cheads[j], v === null ? null : criteria(v)]).filter(([k, t]) => t !== null && k >= 0));
  const out = [];
  for (const r of d.slice(1)) {
    const ok = !rows.length || rows.some((conds) => conds.every(([k, t]) => t(r[k])));
    if (ok) out.push(col === undefined || col < 0 ? r : r[col]);
  }
  return out;
}
const dbFn = (name, agg) => def(name, 'rvr', ([d, f, c], ctx) => agg(db(d, f, c, ctx), ctx));
const numsOf = (xs) => xs.filter((v) => typeof v === 'number');
const call = (n, xs, ctx) => FUNCS.get(n).fn([new Arr(1, Math.max(1, xs.length), xs.length ? xs : [null])], ctx);
dbFn('DSUM', (xs) => numsOf(xs).reduce((a, b) => a + b, 0));
dbFn('DCOUNT', (xs) => numsOf(xs).length);
dbFn('DCOUNTA', (xs) => xs.filter((v) => v !== null && v !== '').length);
dbFn('DAVERAGE', (xs) => { const n = numsOf(xs); return n.length ? n.reduce((a, b) => a + b, 0) / n.length : ERR.DIV0; });
dbFn('DMAX', (xs) => { const n = numsOf(xs); return n.length ? Math.max(...n) : 0; });
dbFn('DMIN', (xs) => { const n = numsOf(xs); return n.length ? Math.min(...n) : 0; });
dbFn('DPRODUCT', (xs) => numsOf(xs).reduce((a, b) => a * b, 1));
dbFn('DGET', (xs) => (xs.length === 1 ? xs[0] : xs.length ? ERR.NUM : ERR.VALUE));
dbFn('DSTDEV', (xs, ctx) => call('STDEV.S', numsOf(xs), ctx));
dbFn('DSTDEVP', (xs, ctx) => call('STDEV.P', numsOf(xs), ctx));
dbFn('DVAR', (xs, ctx) => call('VAR.S', numsOf(xs), ctx));
dbFn('DVARP', (xs, ctx) => call('VAR.P', numsOf(xs), ctx));

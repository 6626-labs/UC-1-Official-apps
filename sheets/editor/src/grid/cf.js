// Conditional formatting: highlight rules, top/bottom, duplicates, dates,
// formulas, colour scales, data bars and icon sets. Range statistics are
// computed once per calculation.
import { parse, shiftFormula } from '../engine/parser.js';
import { evaluate } from '../engine/eval.js';
import { isErr, toBool, compare, nowSerial, parseNumberText, round15 } from '../engine/core.js';

const statsCache = new WeakMap();

function inRanges(rule, r, c) {
  for (const g of rule.ranges) if (r >= g.r1 && r <= g.r2 && c >= g.c1 && c <= g.c2) return g;
  return null;
}

function rangeStats(book, sheet, rule) {
  let m = statsCache.get(rule);
  if (m && m.gen === book.calcCount) return m;
  const nums = [], counts = new Map();
  for (const g of rule.ranges) {
    sheet.each(g.r1, g.c1, Math.min(g.r2, g.r1 + 200000), g.c2, (cell) => {
      const v = cell.v;
      if (typeof v === 'number') nums.push(v);
      if (v !== null && v !== '' && !isErr(v)) { const k = typeof v === 'string' ? 's' + v.toLowerCase() : 'n' + v; counts.set(k, (counts.get(k) || 0) + 1); }
    });
  }
  const sorted = Float64Array.from(nums).sort();
  const n = sorted.length;
  m = { gen: book.calcCount, min: n ? sorted[0] : 0, max: n ? sorted[n - 1] : 0, avg: n ? nums.reduce((a, b) => a + b, 0) / n : 0, sorted, counts };
  if (rule.type === 'top' || rule.type === 'bottom') {
    const k = Math.max(1, rule.percent ? Math.floor((n * (rule.n || 10)) / 100) : rule.n || 10);
    m.cut = rule.type === 'top' ? sorted[Math.max(0, n - k)] : sorted[Math.min(n - 1, k - 1)];
  }
  if (rule.type === 'scale' || rule.type === 'bar') {
    const pt = (p, dflt) => {
      if (!p || p.kind === 'min') return m.min;
      if (p.kind === 'max') return m.max;
      if (p.kind === 'num') return +p.v;
      if (p.kind === 'pct') return m.min + ((m.max - m.min) * +p.v) / 100;
      if (p.kind === 'pctile') { const i = (n - 1) * (+p.v / 100), lo = Math.floor(i); return n ? sorted[lo] + (i - lo) * ((sorted[Math.min(lo + 1, n - 1)] || 0) - sorted[lo]) : 0; }
      return dflt;
    };
    m.lo = pt(rule.minPt, m.min); m.hi = pt(rule.maxPt, m.max);
    m.mid = rule.colors && rule.colors.length === 3 ? pt(rule.midPt || { kind: 'pctile', v: 50 }, (m.min + m.max) / 2) : null;
  }
  statsCache.set(rule, m);
  return m;
}

function hex(c) { const v = parseInt(c.slice(1), 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; }
function mix(a, b, t) { const x = hex(a), y = hex(b); return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join(''); }

const formulaCache = new WeakMap();
function evalAt(book, sheet, text, r, c, g) {
  let m = formulaCache.get(sheet);
  if (!m || m.gen !== book.calcCount) { m = { gen: book.calcCount, map: new Map() }; formulaCache.set(sheet, m); }
  const k = text + '\u0001' + r + ',' + c;
  if (m.map.has(k)) return m.map.get(k);
  let v;
  try {
    const ast = parse(shiftFormula(text.replace(/^=/, ''), r - g.r1, c - g.c1));
    v = evaluate(ast, { book, sheet, r, c, needs: [], locals: null });
  } catch { v = null; }
  if (m.map.size > 20000) m.map.clear();
  m.map.set(k, v);
  return v;
}
function operand(book, sheet, x, r, c, g) {
  if (x === undefined || x === null || x === '') return null;
  if (typeof x === 'number') return x;
  const s = String(x);
  if (s.startsWith('=')) return evalAt(book, sheet, s, r, c, g);
  const n = parseNumberText(s);
  return n ? n.v : s;
}

function datePeriod(v, period) {
  if (typeof v !== 'number') return false;
  const today = Math.floor(nowSerial()), d = Math.floor(v);
  const wd = (today + 6) % 7; // 0 = Sunday for serials (serial 1 is a Sunday)
  const weekStart = today - wd;
  const dt = new Date(), y = dt.getFullYear(), mo = dt.getMonth();
  const monthStart = (yy, mm) => Math.round((Date.UTC(yy, mm, 1) - Date.UTC(1899, 11, 30)) / 86400000);
  switch (period) {
    case 'today': return d === today;
    case 'yesterday': return d === today - 1;
    case 'tomorrow': return d === today + 1;
    case 'last7': return d > today - 7 && d <= today;
    case 'thisWeek': return d >= weekStart && d < weekStart + 7;
    case 'lastWeek': return d >= weekStart - 7 && d < weekStart;
    case 'nextWeek': return d >= weekStart + 7 && d < weekStart + 14;
    case 'thisMonth': return d >= monthStart(y, mo) && d < monthStart(y, mo + 1);
    case 'lastMonth': return d >= monthStart(y, mo - 1) && d < monthStart(y, mo);
    case 'nextMonth': return d >= monthStart(y, mo + 1) && d < monthStart(y, mo + 2);
  }
  return false;
}

export function ruleMatches(book, sheet, rule, g, v, r, c) {
  const op = rule.op;
  switch (rule.type) {
    case 'cell': {
      if (v === null) return false;
      const a = operand(book, sheet, rule.a, r, c, g), b = operand(book, sheet, rule.b, r, c, g);
      const cmp = (x) => (x === null ? null : compare(v, x));
      const ca = cmp(a);
      switch (op) {
        case 'gt': return ca > 0; case 'lt': return ca < 0; case 'ge': return ca >= 0; case 'le': return ca <= 0;
        case 'eq': return ca === 0; case 'ne': return ca !== 0;
        case 'between': { const lo = compare(a, b) <= 0 ? a : b, hi = lo === a ? b : a; return compare(v, lo) >= 0 && compare(v, hi) <= 0; }
        case 'notBetween': { const lo = compare(a, b) <= 0 ? a : b, hi = lo === a ? b : a; return compare(v, lo) < 0 || compare(v, hi) > 0; }
      }
      return false;
    }
    case 'text': {
      if (typeof v !== 'string' && typeof v !== 'number') return op === 'notContains';
      const s = String(v).toLowerCase(), t = String(rule.text || '').toLowerCase();
      if (op === 'contains') return s.includes(t);
      if (op === 'notContains') return !s.includes(t);
      if (op === 'begins') return s.startsWith(t);
      if (op === 'ends') return s.endsWith(t);
      return false;
    }
    case 'blank': return v === null || v === '';
    case 'notBlank': return v !== null && v !== '';
    case 'errors': return isErr(v);
    case 'noErrors': return !isErr(v);
    case 'dup': case 'unique': {
      if (v === null || v === '' || isErr(v)) return false;
      const st = rangeStats(book, sheet, rule);
      const n = st.counts.get(typeof v === 'string' ? 's' + v.toLowerCase() : 'n' + v) || 0;
      return rule.type === 'dup' ? n > 1 : n === 1;
    }
    case 'top': case 'bottom': {
      if (typeof v !== 'number') return false;
      const st = rangeStats(book, sheet, rule);
      return rule.type === 'top' ? v >= st.cut : v <= st.cut;
    }
    case 'above': case 'below': {
      if (typeof v !== 'number') return false;
      const st = rangeStats(book, sheet, rule);
      return rule.type === 'above' ? v > st.avg : v < st.avg;
    }
    case 'date': return datePeriod(v, rule.period);
    case 'formula': { const x = evalAt(book, sheet, rule.formula || '', r, c, g); const b = toBool(x); return b === true; }
  }
  return false;
}

const ICONSETS = {
  arrows: [['down', '#d70015'], ['side', '#c69026'], ['up', '#248a3d']],
  traffic: [['dot', '#d70015'], ['dot', '#e5a000'], ['dot', '#248a3d']],
  flags: [['flag', '#d70015'], ['flag', '#e5a000'], ['flag', '#248a3d']],
  stars: [['star0', '#c69026'], ['star1', '#c69026'], ['star2', '#c69026']],
  checks: [['cross', '#d70015'], ['bang', '#e5a000'], ['check', '#248a3d']],
};

// Formatting that applies to a cell, or null.
export function cfFor(book, sheet, r, c, v) {
  if (!sheet.cf.length) return null;
  let out = null;
  for (const rule of sheet.cf) {
    const g = inRanges(rule, r, c);
    if (!g) continue;
    if (rule.type === 'scale') {
      if (typeof v !== 'number') continue;
      const st = rangeStats(book, sheet, rule);
      const [c0, c1, c2] = rule.colors || ['#f8696b', '#ffeb84', '#63be7b'];
      let col;
      if (st.mid !== null && c2) col = v <= st.mid ? mix(c0, c1, st.mid === st.lo ? 1 : Math.max(0, (v - st.lo) / (st.mid - st.lo))) : mix(c1, c2, st.hi === st.mid ? 1 : Math.min(1, (v - st.mid) / (st.hi - st.mid)));
      else col = mix(c0, c1 || c2, st.hi === st.lo ? 0.5 : Math.max(0, Math.min(1, (v - st.lo) / (st.hi - st.lo))));
      out = { ...out, bg: out?.bg || col };
      continue;
    }
    if (rule.type === 'bar') {
      if (typeof v !== 'number') continue;
      const st = rangeStats(book, sheet, rule);
      const lo = Math.min(0, st.lo), span = st.hi - lo || 1;
      out = { ...out, bar: { frac: Math.max(0, Math.min(1, (v - lo) / span)), zero: lo < 0 ? -lo / span : 0, color: rule.color || '#638ec6', neg: v < 0, gradient: rule.gradient !== false } };
      continue;
    }
    if (rule.type === 'icons') {
      if (typeof v !== 'number') continue;
      const st = rangeStats(book, sheet, rule);
      const t = st.hi === st.lo ? 1 : (v - st.lo) / (st.hi - st.lo);
      const set = ICONSETS[rule.set] || ICONSETS.arrows;
      const i = round15(t) >= 0.67 ? 2 : round15(t) >= 0.33 ? 1 : 0;
      out = { ...out, icon: { shape: set[i][0], color: set[i][1] } };
      continue;
    }
    if (out && out.stopped) continue;
    if (ruleMatches(book, sheet, rule, g, v, r, c)) {
      const s = rule.style || {};
      out = { ...out };
      for (const k of ['bg', 'fc', 'b', 'i', 'u', 'st']) if (s[k] !== undefined && out[k] === undefined) out[k] = s[k];
      if (rule.stop) out.stopped = true;
    }
  }
  return out;
}

export const CF_PRESETS = {
  red: { bg: '#ffc7ce', fc: '#9c0006' }, yellow: { bg: '#ffeb9c', fc: '#9c5700' }, green: { bg: '#c6efce', fc: '#006100' },
  redText: { fc: '#9c0006' }, redFill: { bg: '#ffc7ce' }, bold: { b: true },
};

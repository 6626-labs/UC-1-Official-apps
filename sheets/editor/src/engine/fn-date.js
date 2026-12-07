// Date and time functions (1900 date system).
import { def, alias, toArr, numbers, ERR, isErr, Arr } from './eval.js';
import { dateToSerial, serialParts, timeParts, nowSerial, parseDateText } from './core.js';

const day = (s) => Math.floor(s);
const valid = (s) => s >= 0 && s < 2958466;
const P = (s) => serialParts(Math.floor(s));

def('DATE', 'nnn', ([y, m, d]) => {
  y = Math.trunc(y); m = Math.trunc(m); d = Math.trunc(d);
  if (y < 1900) y += 1900;
  if (y < 1900 || y > 9999) return ERR.NUM;
  const s = dateToSerial(y, m, d);
  return s < 0 ? ERR.NUM : s;
});
def('TIME', 'nnn', ([h, m, s]) => { const t = (Math.trunc(h) * 3600 + Math.trunc(m) * 60 + Math.trunc(s)) / 86400; return t < 0 ? ERR.NUM : t - Math.floor(t); });
def('YEAR', 'n', ([s]) => (valid(s) ? P(s).y : ERR.NUM));
def('MONTH', 'n', ([s]) => (valid(s) ? P(s).m : ERR.NUM));
def('DAY', 'n', ([s]) => (valid(s) ? P(s).d : ERR.NUM));
def('HOUR', 'n', ([s]) => (s < 0 ? ERR.NUM : timeParts(s).h % 24));
def('MINUTE', 'n', ([s]) => (s < 0 ? ERR.NUM : timeParts(s).mi));
def('SECOND', 'n', ([s]) => (s < 0 ? ERR.NUM : timeParts(s).s));
def('TODAY', '', () => Math.floor(nowSerial()), { volatile: true });
def('NOW', '', () => nowSerial(), { volatile: true });
def('DATEVALUE', 's', ([t]) => { const p = parseDateText(t.trim()); return p ? Math.floor(p.v) : ERR.VALUE; });
def('TIMEVALUE', 's', ([t]) => { const p = parseDateText(t.trim()); return p ? p.v - Math.floor(p.v) : ERR.VALUE; });
def('WEEKDAY', 'n|n', ([s, t = 1]) => {
  if (!valid(s)) return ERR.NUM;
  const wd = Math.floor(s) === 60 ? 3 : P(s).wd; // 0 = Sunday
  t = Math.trunc(t);
  if (t === 1 || t === 17) return wd + 1;
  if (t === 2 || t === 11) return ((wd + 6) % 7) + 1;
  if (t === 3) return (wd + 6) % 7;
  if (t >= 12 && t <= 16) return ((wd - (t - 10) + 7) % 7) + 1;
  return ERR.NUM;
});
function weekStart(t) { return { 1: 0, 17: 0, 2: 1, 11: 1, 12: 2, 13: 3, 14: 4, 15: 5, 16: 6 }[t]; }
function isoWeek(s) {
  const p = P(s);
  const d = new Date(Date.UTC(p.y, p.m - 1, p.d));
  const wd = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - wd + 3);
  const y1 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d - y1) / 86400000 - 3 + ((y1.getUTCDay() + 6) % 7)) / 7);
}
def('ISOWEEKNUM', 'n', ([s]) => (valid(s) ? isoWeek(s) : ERR.NUM));
def('WEEKNUM', 'n|n', ([s, t = 1]) => {
  if (!valid(s)) return ERR.NUM;
  t = Math.trunc(t);
  if (t === 21) return isoWeek(s);
  const ws = weekStart(t);
  if (ws === undefined) return ERR.NUM;
  const p = P(s);
  const jan1 = dateToSerial(p.y, 1, 1);
  const jwd = P(jan1).wd;
  const offset = (jwd - ws + 7) % 7;
  return Math.floor((Math.floor(s) - jan1 + offset) / 7) + 1;
});
def('EDATE', 'nn', ([s, m]) => { if (!valid(s)) return ERR.NUM; const p = P(s); const y = p.y, mo = p.m + Math.trunc(m); const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate(); return dateToSerial(y, mo, Math.min(p.d, dim)); });
def('EOMONTH', 'nn', ([s, m]) => { if (!valid(s)) return ERR.NUM; const p = P(s); const r = dateToSerial(p.y, p.m + Math.trunc(m) + 1, 0); return r < 0 ? ERR.NUM : r; });
def('DAYS', 'nn', ([e, s]) => day(e) - day(s));
def('DAYS360', 'nn|b', ([s, e, eu = false]) => {
  const a = P(s), b = P(e);
  let d1 = a.d, d2 = b.d;
  if (eu) { if (d1 === 31) d1 = 30; if (d2 === 31) d2 = 30; }
  else {
    const lastFeb = (p) => p.m === 2 && p.d === new Date(Date.UTC(p.y, 2, 0)).getUTCDate();
    if (lastFeb(a)) { if (lastFeb(b)) d2 = 30; d1 = 30; }
    if (d1 === 31) d1 = 30;
    if (d2 === 31 && d1 >= 30) d2 = 30;
  }
  return (b.y - a.y) * 360 + (b.m - a.m) * 30 + (d2 - d1);
});
def('DATEDIF', 'nns', ([s, e, u]) => {
  s = day(s); e = day(e);
  if (s > e) return ERR.NUM;
  const a = P(s), b = P(e);
  switch (u.toUpperCase()) {
    case 'D': return e - s;
    case 'M': { let m = (b.y - a.y) * 12 + b.m - a.m; if (b.d < a.d) m--; return m; }
    case 'Y': { let y = b.y - a.y; if (b.m < a.m || (b.m === a.m && b.d < a.d)) y--; return y; }
    case 'YM': { let m = b.m - a.m; if (b.d < a.d) m--; return (m + 12) % 12; }
    case 'YD': { let y = b.y; if (b.m < a.m || (b.m === a.m && b.d < a.d)) y--; const start = dateToSerial(y, a.m, a.d); return e - start; }
    case 'MD': { if (b.d >= a.d) return b.d - a.d; const prev = new Date(Date.UTC(b.y, b.m - 1, 0)).getUTCDate(); return prev - a.d + b.d; }
  }
  return ERR.NUM;
});
const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export function yearfrac(s, e, basis) {
  s = day(s); e = day(e);
  if (s > e) [s, e] = [e, s];
  const a = P(s), b = P(e);
  switch (basis) {
    case 0: {
      let d1 = a.d, d2 = b.d;
      if (d1 === 31) d1 = 30;
      if (d2 === 31 && d1 === 30) d2 = 30;
      const lastFeb = (p) => p.m === 2 && p.d === new Date(Date.UTC(p.y, 2, 0)).getUTCDate();
      if (lastFeb(a)) { d1 = 30; if (lastFeb(b)) d2 = 30; }
      return ((b.y - a.y) * 360 + (b.m - a.m) * 30 + (d2 - d1)) / 360;
    }
    case 1: {
      if (b.y === a.y || (b.y === a.y + 1 && (b.m < a.m || (b.m === a.m && b.d <= a.d)))) {
        let len = 365;
        if (a.y === b.y) len = isLeap(a.y) ? 366 : 365;
        else if ((isLeap(a.y) && (a.m < 3)) || (isLeap(b.y) && (b.m > 2 || (b.m === 2 && b.d === 29)))) len = 366;
        return (e - s) / len;
      }
      let days = 0;
      for (let y = a.y; y <= b.y; y++) days += isLeap(y) ? 366 : 365;
      return (e - s) / (days / (b.y - a.y + 1));
    }
    case 2: return (e - s) / 360;
    case 3: return (e - s) / 365;
    case 4: { const d1 = Math.min(a.d, 30), d2 = Math.min(b.d, 30); return ((b.y - a.y) * 360 + (b.m - a.m) * 30 + (d2 - d1)) / 360; }
  }
  return ERR.NUM;
}
def('YEARFRAC', 'nn|n', ([s, e, b = 0]) => (b < 0 || b > 4 ? ERR.NUM : yearfrac(s, e, Math.trunc(b))));

// Working days. weekend: number code or "0000011" mask (Mon..Sun).
function weekendMask(w) {
  if (w === undefined || w === null) w = 1;
  if (typeof w === 'string') { if (!/^[01]{7}$/.test(w) || w === '1111111') throw ERR.VALUE; return w.split('').map((c) => c === '1'); }
  const codes = { 1: [5, 6], 2: [6, 0], 3: [0, 1], 4: [1, 2], 5: [2, 3], 6: [3, 4], 7: [4, 5], 11: [6], 12: [0], 13: [1], 14: [2], 15: [3], 16: [4], 17: [5] };
  const c = codes[Math.trunc(w)];
  if (!c) throw ERR.NUM;
  const m = new Array(7).fill(false);
  for (const i of c) m[i] = true; // index 0 = Monday
  return m;
}
function holidays(h, ctx) {
  if (h === undefined || h === null) return new Set();
  const xs = numbers([h], ctx, { blankZero: false });
  if (isErr(xs)) throw xs;
  return new Set(xs.map(Math.floor));
}
const isWork = (s, mask, hol) => !mask[(P(s).wd + 6) % 7] && !hol.has(s);
function networkdays(s, e, mask, hol) {
  s = day(s); e = day(e);
  const sign = s > e ? -1 : 1;
  if (s > e) [s, e] = [e, s];
  let n = 0;
  // Whole weeks fast.
  const perWeek = mask.filter((x) => !x).length;
  const weeks = Math.floor((e - s + 1) / 7);
  n += weeks * perWeek;
  for (let d = s + weeks * 7; d <= e; d++) if (!mask[(P(d).wd + 6) % 7]) n++;
  for (const h of hol) if (h >= s && h <= e && !mask[(P(h).wd + 6) % 7]) n--;
  return sign * n;
}
def('NETWORKDAYS', 'nn|r', ([s, e, h], ctx) => networkdays(s, e, weekendMask(1), holidays(h, ctx)));
def('NETWORKDAYS.INTL', 'nn|vr', ([s, e, w, h], ctx) => networkdays(s, e, weekendMask(w), holidays(h, ctx)));
function workday(s, n, mask, hol) {
  let d = day(s);
  n = Math.trunc(n);
  const step = n < 0 ? -1 : 1;
  while (n !== 0) { d += step; if (isWork(d, mask, hol)) n -= step; }
  return d;
}
def('WORKDAY', 'nn|r', ([s, n, h], ctx) => workday(s, n, weekendMask(1), holidays(h, ctx)));
def('WORKDAY.INTL', 'nn|vr', ([s, n, w, h], ctx) => workday(s, n, weekendMask(w), holidays(h, ctx)));

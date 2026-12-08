// Core value types shared by the formula engine and the grid: errors,
// arrays, references, A1 addresses, coercion and date serials.

export const MAXR = 1048576;
export const MAXC = 16384;

export class XErr {
  constructor(code) { this.code = code; }
  toString() { return this.code; }
}

export const ERR = {
  NULL: new XErr('#NULL!'), DIV0: new XErr('#DIV/0!'), VALUE: new XErr('#VALUE!'),
  REF: new XErr('#REF!'), NAME: new XErr('#NAME?'), NUM: new XErr('#NUM!'),
  NA: new XErr('#N/A'), SPILL: new XErr('#SPILL!'), CALC: new XErr('#CALC!'),
  CIRC: new XErr('#CIRC!'), DATA: new XErr('#GETTING_DATA'),
};
const ERR_BY_CODE = new Map(Object.values(ERR).map((e) => [e.code, e]));
export const errorFromCode = (code) => ERR_BY_CODE.get(String(code).toUpperCase()) || null;
export const isErr = (v) => v instanceof XErr;
// Excel's ERROR.TYPE numbering.
export const ERROR_TYPE = { '#NULL!': 1, '#DIV/0!': 2, '#VALUE!': 3, '#REF!': 4, '#NAME?': 5, '#NUM!': 6, '#N/A': 7, '#GETTING_DATA': 8, '#SPILL!': 9, '#CALC!': 14, '#CIRC!': 4 };

// A 2D array of values (row-major).
export class Arr {
  constructor(rows, cols, data) {
    this.rows = rows; this.cols = cols; this.data = data || new Array(rows * cols).fill(null);
  }
  get(r, c) {
    // Broadcasting of single rows/columns, like Excel.
    if (this.rows === 1) r = 0;
    if (this.cols === 1) c = 0;
    if (r >= this.rows || c >= this.cols) return ERR.NA;
    return this.data[r * this.cols + c];
  }
  set(r, c, v) { this.data[r * this.cols + c] = v; }
  static from2D(rows) {
    const h = rows.length, w = h ? Math.max(...rows.map((r) => r.length)) : 0;
    const a = new Arr(h, w);
    for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) a.data[i * w + j] = rows[i][j] === undefined ? ERR.NA : rows[i][j];
    return a;
  }
  to2D() {
    const out = [];
    for (let i = 0; i < this.rows; i++) out.push(this.data.slice(i * this.cols, (i + 1) * this.cols));
    return out;
  }
}

// A rectangular reference into a sheet. Functions that want references
// (SUM, INDEX, OFFSET, ROWS, ...) receive these; others get values.
export class Ref {
  constructor(sheet, r1, c1, r2 = r1, c2 = c1) {
    this.sheet = sheet; this.r1 = r1; this.c1 = c1; this.r2 = r2; this.c2 = c2;
  }
  get rows() { return this.r2 - this.r1 + 1; }
  get cols() { return this.c2 - this.c1 + 1; }
  get isCell() { return this.r1 === this.r2 && this.c1 === this.c2; }
}

// ---- A1 addresses ----------------------------------------------------------

export function colName(c) {
  let s = '';
  c += 1;
  while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = (c - m - 1) / 26; }
  return s;
}
export function colIndex(name) {
  let c = 0;
  for (let i = 0; i < name.length; i++) c = c * 26 + (name.charCodeAt(i) & 31);
  return c - 1;
}
export const cellName = (r, c) => colName(c) + (r + 1);
export function rangeName(r1, c1, r2, c2) {
  if (r1 === 0 && r2 === MAXR - 1) return colName(c1) + ':' + colName(c2);
  if (c1 === 0 && c2 === MAXC - 1) return (r1 + 1) + ':' + (r2 + 1);
  const a = cellName(r1, c1);
  return r1 === r2 && c1 === c2 ? a : a + ':' + cellName(r2, c2);
}
const A1 = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/;
export function parseCell(s) {
  const m = A1.exec(s.trim());
  if (!m) return null;
  const c = colIndex(m[1].toUpperCase()), r = +m[2] - 1;
  if (c < 0 || c >= MAXC || r < 0 || r >= MAXR) return null;
  return { r, c };
}
// "A1", "A1:B5", "A:C", "3:7" -> {r1,c1,r2,c2}
export function parseRange(s) {
  s = s.trim().replace(/\$/g, '');
  const parts = s.split(':');
  if (parts.length === 1) { const p = parseCell(parts[0]); return p && { r1: p.r, c1: p.c, r2: p.r, c2: p.c }; }
  if (parts.length !== 2) return null;
  const [a, b] = parts;
  if (/^[A-Za-z]{1,3}$/.test(a) && /^[A-Za-z]{1,3}$/.test(b)) {
    const c1 = colIndex(a.toUpperCase()), c2 = colIndex(b.toUpperCase());
    return { r1: 0, c1: Math.min(c1, c2), r2: MAXR - 1, c2: Math.max(c1, c2) };
  }
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const r1 = +a - 1, r2 = +b - 1;
    if (r1 < 0 || r2 < 0) return null;
    return { r1: Math.min(r1, r2), c1: 0, r2: Math.max(r1, r2), c2: MAXC - 1 };
  }
  const p = parseCell(a), q = parseCell(b);
  if (!p || !q) return null;
  return { r1: Math.min(p.r, q.r), c1: Math.min(p.c, q.c), r2: Math.max(p.r, q.r), c2: Math.max(p.c, q.c) };
}
export function quoteSheet(name) {
  return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) && !/^(TRUE|FALSE)$/i.test(name) ? name : "'" + name.replace(/'/g, "''") + "'";
}

// ---- dates (1900 system with Excel's leap year bug) -------------------------

const DAY = 86400000;
const EPOCH = Date.UTC(1899, 11, 30);
export function serialToDate(serial) {
  // Serial 60 is the fictional 29 Feb 1900; before it Excel is off by one.
  let days = Math.floor(serial);
  if (days < 61) days += 1;
  const ms = Math.round((serial - Math.floor(serial)) * DAY);
  return new Date(EPOCH + days * DAY + ms);
}
export function dateToSerial(y, m, d) {
  // y, m (1-12), d may overflow like Excel's DATE.
  const t = Date.UTC(y, m - 1, d);
  let s = (t - EPOCH) / DAY;
  if (s < 61) s -= 1;
  if (y === 1900 && m === 2 && d === 29) return 60;
  return s;
}
export function serialParts(serial) {
  if (Math.floor(serial) === 60) return { y: 1900, m: 2, d: 29, wd: 3 };
  const dt = serialToDate(serial);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), wd: dt.getUTCDay() };
}
export function timeParts(serial) {
  let f = serial - Math.floor(serial);
  let secs = Math.round(f * 86400 * 1000) / 1000;
  const h = Math.floor(secs / 3600); secs -= h * 3600;
  const mi = Math.floor(secs / 60); secs -= mi * 60;
  return { h, mi, s: Math.floor(secs + 1e-9), ms: secs - Math.floor(secs + 1e-9) };
}
export function nowSerial(d = new Date()) {
  // Local time of the browser.
  return dateToSerial(d.getFullYear(), d.getMonth() + 1, d.getDate()) + (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000) / 86400;
}

// ---- coercion ---------------------------------------------------------------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Parses text the way Excel does when it needs a number: plain numbers,
// thousands separators, currency, percent, dates and times. Returns
// {v, fmt} or null. fmt is the number format Excel would apply on entry.
export function parseNumberText(s) {
  const t = s.trim();
  if (t === '') return null;
  let m = /^([+-])?\(?([$€£¥])?\s?([+-])?((?:\d{1,3}(?:,\d{3})+|\d*)(?:\.\d*)?(?:[eE][+-]?\d+)?)\s?([$€£¥])?\)?\s?(%)?$/.exec(t);
  if (m && /\d/.test(m[4])) {
    const paren = t.startsWith('(') && t.endsWith(')') || /^[+-]?\(.*\)%?$/.test(t);
    if ((t.includes('(') || t.includes(')')) && !paren) return null;
    let v = parseFloat(m[4].replace(/,/g, ''));
    if (!isFinite(v)) return null;
    if (m[1] === '-' || m[3] === '-' || paren) v = -v;
    let fmt = null;
    const cur = m[2] || m[5];
    if (m[6]) { v /= 100; fmt = m[4].includes('.') ? '0.00%' : '0%'; }
    else if (cur) fmt = (cur === '$' ? '"$"' : '"' + cur + '"') + '#,##0' + (m[4].includes('.') ? '.00' : '') + (cur !== '$' ? '' : '');
    else if (m[4].includes(',')) fmt = '#,##0' + (m[4].includes('.') ? '.00' : '');
    else if (/[eE]/.test(m[4])) fmt = '0.00E+00';
    return { v, fmt };
  }
  // Fractions: "1 1/2", "3/4" is a date in Excel; keep "0 3/4" style.
  m = /^(-)?(\d+) (\d+)\/(\d+)$/.exec(t);
  if (m && +m[4] !== 0) return { v: (m[1] ? -1 : 1) * (+m[2] + m[3] / m[4]), fmt: '# ?/?' };
  const dt = parseDateText(t);
  if (dt) return dt;
  return null;
}

function timeOf(h, mi, s, ap) {
  h = +h; mi = +(mi || 0); s = +(s || 0);
  if (ap) { ap = ap.toLowerCase(); if (h > 12 || h === 0 && ap) return null; if (ap.startsWith('p') && h < 12) h += 12; if (ap.startsWith('a') && h === 12) h = 0; }
  if (mi >= 60 || s >= 60) return null;
  return (h * 3600 + mi * 60 + s) / 86400;
}

export function parseDateText(t) {
  let m;
  // Time only.
  m = /^(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?\s*([aApP][mM]?)?$/.exec(t);
  if (m) {
    const v = timeOf(m[1], m[2], m[3], m[4]);
    if (v == null || (!m[4] && +m[1] >= 24 && false)) return null;
    return { v, fmt: m[4] ? (m[3] ? 'h:mm:ss AM/PM' : 'h:mm AM/PM') : (m[3] ? 'h:mm:ss' : 'h:mm') };
  }
  let y, mo, d, rest = '';
  // ISO 2026-12-06 [time]
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](.*))?$/.exec(t);
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; rest = m[4] || ''; }
  // US 12/6/2026, 12/6/26, 12/6
  if (!m) {
    m = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?(?:\s+(.*))?$/.exec(t);
    if (m) { mo = +m[1]; d = +m[2]; y = m[3] ? +m[3] : new Date().getFullYear(); rest = m[4] || ''; if (m[3] && m[3].length === 2) y += y < 30 ? 2000 : 1900; }
  }
  // 6-Dec-2026, 6 Dec 2026, Dec 6, 2026, December 6 2026
  if (!m) {
    m = /^(\d{1,2})[\s-]([A-Za-z]{3,9})\.?(?:[\s-,]+(\d{2,4}))?(?:\s+(\d.*))?$/.exec(t);
    if (m) { d = +m[1]; mo = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1; y = m[3] ? +m[3] : new Date().getFullYear(); rest = m[4] || ''; if (m[3] && m[3].length === 2) y += y < 30 ? 2000 : 1900; if (!mo) m = null; }
  }
  if (!m) {
    m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?(?:\s+(\d.*))?$/.exec(t);
    if (m) { mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1; d = +m[2]; y = m[3] ? +m[3] : new Date().getFullYear(); rest = m[4] || ''; if (!mo) m = null; }
  }
  if (!m) return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1900 || y > 9999) return null;
  const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (d > dim && !(y === 1900 && mo === 2 && d === 29)) return null;
  let v = dateToSerial(y, mo, d), fmt = /^\d{4}-/.test(t) ? 'yyyy-mm-dd' : /[A-Za-z]/.test(t) ? 'd-mmm-yyyy' : 'm/d/yyyy';
  if (rest) {
    const tm = /^(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?(?:\.\d+)?\s*([aApP][mM]?)?Z?$/.exec(rest.trim());
    if (!tm) return null;
    const tv = timeOf(tm[1], tm[2], tm[3], tm[4]);
    if (tv == null) return null;
    v += tv; fmt = fmt === 'yyyy-mm-dd' ? 'yyyy-mm-dd h:mm' : 'm/d/yyyy h:mm';
  }
  return { v, fmt };
}

// Value of a cell entry typed by a person: number, boolean, error, date or
// text. Returns {v, fmt}.
export function parseInput(text) {
  if (text === '') return { v: null };
  if (text[0] === "'") return { v: text.slice(1) };
  const up = text.trim().toUpperCase();
  if (up === 'TRUE') return { v: true };
  if (up === 'FALSE') return { v: false };
  const e = errorFromCode(up);
  if (e) return { v: e };
  const n = parseNumberText(text);
  if (n) return n;
  return { v: text };
}

// Number for an argument that wants one. Text is parsed like Excel does.
export function toNum(v) {
  if (typeof v === 'number') return v;
  if (v === null || v === undefined) return 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof XErr) return v;
  if (typeof v === 'string') {
    const p = parseNumberText(v);
    return p ? p.v : ERR.VALUE;
  }
  return ERR.VALUE;
}
export function toStr(v) {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return numToText(v);
  if (v instanceof XErr) return v;
  return '';
}
export function toBool(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (v === null || v === undefined) return false;
  if (v instanceof XErr) return v;
  if (typeof v === 'string') {
    const u = v.toUpperCase();
    if (u === 'TRUE') return true;
    if (u === 'FALSE') return false;
    return ERR.VALUE;
  }
  return ERR.VALUE;
}

// Excel shows up to 15 significant digits; text conversion of a number
// (=A1&"") uses the same rule with "General" formatting.
export function numToText(n) {
  if (!isFinite(n)) return '#NUM!';
  if (n === 0) return '0';
  const a = Math.abs(n);
  if (a >= 1e21 || a < 1e-9) {
    let s = n.toExponential(14).replace(/\.?0+e/, 'e');
    return s.replace('e+', 'E+').replace('e-', 'E-');
  }
  let s = n.toPrecision(15);
  if (s.includes('e')) s = Number(s).toString();
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s;
}

// Rounds away binary noise the way Excel shows results (15 digits).
export function round15(n) {
  if (!isFinite(n) || n === 0) return n;
  return parseFloat(n.toPrecision(15));
}

// Comparison used by =, <, MATCH, SORT: numbers < text < booleans; text
// is case-insensitive.
export function typeRank(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return 1;
  if (typeof v === 'string') return 2;
  if (typeof v === 'boolean') return 3;
  return 4;
}
export function compare(a, b) {
  if (a === null || a === undefined) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0;
  if (b === null || b === undefined) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0;
  const ta = typeRank(a), tb = typeRank(b);
  if (ta !== tb) return ta < tb ? -1 : 1;
  if (ta === 2) {
    const x = a.toLowerCase(), y = b.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (ta === 1) { const x = round15(a), y = round15(b); return x < y ? -1 : x > y ? 1 : 0; }
  if (ta === 3) return a === b ? 0 : a ? 1 : -1;
  return 0;
}

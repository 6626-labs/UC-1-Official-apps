// Excel number format codes: sections, conditions, colours, digit
// placeholders, thousands, percent, scientific, fractions, dates, times,
// elapsed time, text sections and the accounting fill (*).
import { serialParts, timeParts, isErr, XErr, numToText } from './core.js';

const COLORS = { black: '#000000', blue: '#0000ff', cyan: '#00ffff', green: '#008000', magenta: '#ff00ff', red: '#ff0000', white: '#ffffff', yellow: '#ffff00' };
const PALETTE = ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff', '#800000', '#008000', '#000080', '#808000', '#800080', '#008080', '#c0c0c0', '#808080'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const cache = new Map();

function splitSections(code) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (q) { cur += ch; if (ch === '"') q = false; continue; }
    if (ch === '"') { q = true; cur += ch; continue; }
    if (ch === '\\' || ch === '_' || ch === '*') { cur += ch + (code[i + 1] ?? ''); i++; continue; }
    if (ch === '[') { const j = code.indexOf(']', i); if (j > 0) { cur += code.slice(i, j + 1); i = j; continue; } }
    if (ch === ';') { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

// Tokens: {t:'lit', v} {t:'d', v:'0'|'#'|'?'} {t:'.'} {t:','} {t:'%'} {t:'E', sign}
// {t:'/'} {t:'@'} {t:'date', v} {t:'ampm', v} {t:'fill', v}
function tokenizeSection(s) {
  const toks = [];
  let color = null, cond = null, elapsed = false;
  let i = 0;
  const lower = s.toLowerCase();
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"') { const j = s.indexOf('"', i + 1); const end = j < 0 ? s.length : j; toks.push({ t: 'lit', v: s.slice(i + 1, end) }); i = end + 1; continue; }
    if (ch === '\\') { toks.push({ t: 'lit', v: s[i + 1] ?? '' }); i += 2; continue; }
    if (ch === '_') { toks.push({ t: 'lit', v: ' ', pad: true }); i += 2; continue; }
    if (ch === '*') { toks.push({ t: 'fill', v: s[i + 1] ?? ' ' }); i += 2; continue; }
    if (ch === '[') {
      const j = s.indexOf(']', i);
      const inner = s.slice(i + 1, j < 0 ? s.length : j);
      i = j < 0 ? s.length : j + 1;
      const low = inner.toLowerCase();
      if (COLORS[low]) color = COLORS[low];
      else if (/^color\s*\d+$/.test(low)) color = PALETTE[(+low.replace(/\D/g, '') - 1) % PALETTE.length];
      else if (/^(<=|>=|<>|<|>|=)\s*-?[\d.]+$/.test(inner)) { const m = /^(<=|>=|<>|<|>|=)\s*(-?[\d.]+)$/.exec(inner); cond = { op: m[1], v: +m[2] }; }
      else if (/^(h+|m+|s+)$/.test(low)) { toks.push({ t: 'date', v: '[' + low[0] + ']', w: low.length }); elapsed = true; }
      else if (inner.startsWith('$')) { const sym = inner.slice(1).split('-')[0]; if (sym) toks.push({ t: 'lit', v: sym }); }
      continue;
    }
    if (lower.startsWith('am/pm', i)) { toks.push({ t: 'ampm', v: 'AM/PM' }); i += 5; continue; }
    if (lower.startsWith('a/p', i)) { toks.push({ t: 'ampm', v: 'A/P' }); i += 3; continue; }
    if (lower.startsWith('general', i)) { toks.push({ t: 'general' }); i += 7; continue; }
    const c = ch.toLowerCase();
    if ('ymdhse'.includes(c) && !(c === 'e' && /[+-]/.test(s[i + 1] || ''))) {
      let j = i; while (j < s.length && s[j].toLowerCase() === c) j++;
      toks.push({ t: 'date', v: c === 'e' ? 'y' : c, w: c === 'e' ? 4 : j - i });
      i = j; continue;
    }
    if (ch === '0' || ch === '#' || ch === '?') { toks.push({ t: 'd', v: ch }); i++; continue; }
    if (ch === '.') {
      // .0 after seconds is fractional seconds.
      const prev = toks[toks.length - 1];
      if (prev && prev.t === 'date' && prev.v === 's' && s[i + 1] === '0') { let j = i + 1; while (s[j] === '0') j++; toks.push({ t: 'date', v: 'f', w: j - i - 1 }); i = j; continue; }
      toks.push({ t: '.' }); i++; continue;
    }
    if (ch === ',') { toks.push({ t: ',' }); i++; continue; }
    if (ch === '%') { toks.push({ t: '%' }); i++; continue; }
    if ((ch === 'E' || ch === 'e') && /[+-]/.test(s[i + 1] || '')) { toks.push({ t: 'E', sign: s[i + 1] }); i += 2; continue; }
    if (ch === '/') { toks.push({ t: '/' }); i++; continue; }
    if (ch === '@') { toks.push({ t: '@' }); i++; continue; }
    if (/\d/.test(ch)) { toks.push({ t: 'num', v: ch }); i++; continue; }
    toks.push({ t: 'lit', v: ch }); i++;
  }
  // Month or minute: m after h or before s is minutes.
  for (let k = 0; k < toks.length; k++) {
    const tk = toks[k];
    if (tk.t !== 'date' || tk.v !== 'm' || tk.w > 2) continue;
    let p = k - 1; while (p >= 0 && toks[p].t !== 'date') p--;
    let n = k + 1; while (n < toks.length && toks[n].t !== 'date') n++;
    if ((p >= 0 && (toks[p].v === 'h' || toks[p].v === '[h]')) || (n < toks.length && (toks[n].v === 's' || toks[n].v === '[s]'))) tk.v = 'M';
  }
  const isDate = toks.some((t) => t.t === 'date' || t.t === 'ampm');
  const isText = toks.some((t) => t.t === '@');
  return { toks, color, cond, isDate, isText, elapsed, general: toks.some((t) => t.t === 'general') };
}

export function parseFormat(code) {
  let f = cache.get(code);
  if (f) return f;
  const secs = splitSections(code || 'General').map(tokenizeSection);
  f = { code, secs };
  if (cache.size > 2000) cache.clear();
  cache.set(code, f);
  return f;
}

export function isDateFormat(code) {
  if (!code) return false;
  const f = parseFormat(code);
  return f.secs[0].isDate;
}

// General: up to 11 characters, like a default-width Excel column.
export function general(v) {
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e11 || a < 1e-9) {
    let s = v.toExponential(5);
    let [m, e] = s.split('e');
    if (m.includes('.')) m = m.replace(/0+$/, '').replace(/\.$/, '');
    const ex = +e;
    return m + 'E' + (ex < 0 ? '-' : '+') + String(Math.abs(ex)).padStart(2, '0');
  }
  const intLen = Math.floor(Math.log10(a)) + 1;
  const dec = Math.max(0, 10 - Math.max(intLen, 1));
  let s = v.toFixed(dec);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  if (s === '-0') s = '0';
  return s;
}

function pickSection(f, v) {
  const s = f.secs;
  if (typeof v !== 'number') return null;
  const hasCond = s.some((x) => x.cond);
  if (hasCond) {
    const test = (c) => { switch (c.op) { case '<': return v < c.v; case '>': return v > c.v; case '<=': return v <= c.v; case '>=': return v >= c.v; case '=': return v === c.v; case '<>': return v !== c.v; } return false; };
    for (let i = 0; i < Math.min(s.length, 3); i++) if (s[i].cond && test(s[i].cond)) return { sec: s[i], abs: s[i].cond.op === '<' || s[i].cond.op === '<=' ? v < 0 && s[i].cond.v <= 0 : false };
    const rest = s.filter((x) => !x.cond && !x.isText);
    return { sec: rest[0] || s[s.length - 1], abs: false };
  }
  if (s.length === 1 || (s.length >= 2 && s[1].isText && s.length === 2)) return { sec: s[0], abs: false };
  if (v > 0 || (v === 0 && s.length < 3)) return { sec: s[0], abs: false };
  if (v < 0) return { sec: s[1], abs: true };
  return { sec: s[2], abs: false };
}

function pad2(n) { return n < 10 ? '0' + n : '' + n; }

function fmtDate(sec, v) {
  if (v < 0 || v > 2958465.99999) return '#'.repeat(10);
  const hasAmPm = sec.toks.some((t) => t.t === 'ampm');
  // Round to what the format shows (seconds or fraction digits).
  const fdig = sec.toks.find((t) => t.t === 'date' && t.v === 'f')?.w || 0;
  const unit = 86400 * Math.pow(10, fdig);
  v = Math.round(v * unit) / unit;
  const d = serialParts(v), t = timeParts(v);
  let out = '';
  for (const tk of sec.toks) {
    if (tk.t === 'lit' || tk.t === 'num') { out += tk.v; continue; }
    if (tk.t === 'ampm') { const pm = t.h >= 12; out += tk.v === 'AM/PM' ? (pm ? 'PM' : 'AM') : pm ? 'P' : 'A'; continue; }
    if (tk.t === 'd') { out += tk.v === '0' ? '0' : ''; continue; }
    if (tk.t === '.' ) { out += '.'; continue; }
    if (tk.t !== 'date') { if (tk.t === ',') out += ','; if (tk.t === '/') out += '/'; continue; }
    switch (tk.v) {
      case 'y': out += tk.w <= 2 ? pad2(d.y % 100) : String(d.y); break;
      case 'm':
        if (tk.w === 1) out += d.m; else if (tk.w === 2) out += pad2(d.m);
        else if (tk.w === 3) out += MONTHS[d.m - 1].slice(0, 3); else if (tk.w === 5) out += MONTHS[d.m - 1][0]; else out += MONTHS[d.m - 1];
        break;
      case 'd':
        if (tk.w === 1) out += d.d; else if (tk.w === 2) out += pad2(d.d);
        else if (tk.w === 3) out += DAYS[d.wd].slice(0, 3); else out += DAYS[d.wd];
        break;
      case 'h': { let h = t.h; if (hasAmPm) { h %= 12; if (h === 0) h = 12; } out += tk.w >= 2 ? pad2(h) : h; break; }
      case 'M': out += tk.w >= 2 ? pad2(t.mi) : t.mi; break;
      case 's': out += tk.w >= 2 ? pad2(t.s) : t.s; break;
      case 'f': out += t.ms.toFixed(tk.w).slice(1); break;
      case '[h]': out += String(Math.floor(v * 24)).padStart(tk.w, '0'); break;
      case '[m]': out += String(Math.floor(v * 1440 + 1e-9)).padStart(tk.w, '0'); break;
      case '[s]': out += String(Math.floor(v * 86400 + 1e-6)).padStart(tk.w, '0'); break;
    }
  }
  return out;
}

// Fills digit placeholders right to left with the digits of an integer
// string; extra digits go into the first placeholder.
function fillInt(toks, digits, thousands) {
  const ph = [];
  toks.forEach((t, i) => { if (t.t === 'd') ph.push(i); });
  if (!ph.length) return digits === '0' ? '' : digits;
  const ds = digits === '0' ? '' : digits;
  const out = toks.map((t) => (t.t === 'lit' || t.t === 'num' ? t.v : ''));
  let di = ds.length - 1;
  for (let k = ph.length - 1; k >= 0; k--) {
    const i = ph[k], tk = toks[i];
    if (k === 0 && di >= 0) { out[i] = ds.slice(0, di + 1); di = -1; }
    else if (di >= 0) out[i] = ds[di--];
    else out[i] = tk.v === '0' ? '0' : tk.v === '?' ? ' ' : '';
  }
  if (thousands) {
    const all = ph.map((i) => out[i]).join('');
    const lead = /^ */.exec(all)[0];
    const grouped = lead + all.slice(lead.length).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    ph.forEach((i, k) => { out[i] = k === 0 ? grouped : ''; });
  }
  return out.join('');
}

function fillDec(toks, digits) {
  let out = '', i = 0;
  for (const tk of toks) {
    if (tk.t === 'd') {
      const ch = digits[i++];
      out += ch ?? (tk.v === '0' ? '0' : tk.v === '?' ? ' ' : '');
    } else if (tk.t === 'lit' || tk.t === 'num') out += tk.v;
  }
  // Trailing zeros for # placeholders are dropped.
  return out;
}

function fmtNumber(sec, v, signed) {
  const toks = sec.toks;
  let x = v;
  const pct = toks.filter((t) => t.t === '%').length;
  if (pct) x *= Math.pow(100, pct);
  // Scaling commas: commas right after the last digit placeholder.
  let lastD = -1;
  toks.forEach((t, i) => { if (t.t === 'd') lastD = i; });
  let scale = 0;
  for (let i = lastD + 1; i < toks.length && toks[i].t === ','; i++) scale++;
  if (scale) x /= Math.pow(1000, scale);
  let firstD = toks.findIndex((t) => t.t === 'd');
  const dotAt = toks.findIndex((t) => t.t === '.');
  if (dotAt >= 0 && dotAt < firstD) firstD = dotAt;
  const thousands = toks.some((t, i) => t.t === ',' && i > firstD && i < lastD);
  const neg = x < 0 && !signed;
  x = Math.abs(x);
  const eIdx = toks.findIndex((t) => t.t === 'E');
  const slash = toks.findIndex((t) => t.t === '/');
  let body;
  const pre = [], post = [];
  if (eIdx >= 0) {
    const mant = toks.slice(firstD, eIdx), expT = toks.slice(eIdx + 1);
    const dot = mant.findIndex((t) => t.t === '.');
    const intT = dot >= 0 ? mant.slice(0, dot) : mant, decT = dot >= 0 ? mant.slice(dot + 1) : [];
    const intPh = intT.filter((t) => t.t === 'd').length || 1;
    const decN = decT.filter((t) => t.t === 'd').length;
    let e = x === 0 ? 0 : Math.floor(Math.log10(x));
    if (intPh > 1) e = Math.floor(e / intPh) * intPh; // engineering style ##0.0E+0
    let m = x / Math.pow(10, e);
    let ms = m.toFixed(decN);
    if (parseFloat(ms) >= Math.pow(10, intPh)) { e += intPh; m = x / Math.pow(10, e); ms = m.toFixed(decN); }
    const [ip, dp = ''] = ms.split('.');
    const expDigits = expT.filter((t) => t.t === 'd').length;
    const es = String(Math.abs(e)).padStart(expDigits, '0');
    body = fillInt(intT, ip, false) + (dot >= 0 ? '.' + fillDec(decT, dp).replace(/ +$/, (s) => s) : '') + 'E' + (e < 0 ? '-' : toks[eIdx].sign === '+' ? '+' : '') + es;
  } else if (slash >= 0) {
    // Fraction: [int] num/den
    const denT = toks.slice(slash + 1);
    const fixed = denT.filter((t) => t.t === 'num').map((t) => t.v).join('');
    const denPh = denT.filter((t) => t.t === 'd').length;
    // Split integer part placeholders from numerator: tokens before slash,
    // separated by a literal space.
    const before = toks.slice(firstD, slash);
    let sp = -1;
    for (let i = before.length - 1; i >= 0; i--) if (before[i].t === 'lit' && before[i].v === ' ') { sp = i; break; }
    const intT = sp >= 0 ? before.slice(0, sp) : [];
    const numT = sp >= 0 ? before.slice(sp + 1) : before;
    const hasInt = intT.some((t) => t.t === 'd');
    let ip = hasInt ? Math.floor(x) : 0;
    let frac = x - ip;
    let bn = 0, bd = 1;
    if (fixed) { bd = +fixed; bn = Math.round(frac * bd); }
    else {
      const maxD = Math.pow(10, denPh) - 1;
      let best = Infinity;
      for (let d = 1; d <= maxD; d++) { const n = Math.round(frac * d); const err = Math.abs(frac - n / d); if (err < best - 1e-12) { best = err; bn = n; bd = d; } if (err < 1e-12) break; }
    }
    if (bn === bd && hasInt) { ip += 1; bn = 0; }
    const numW = numT.filter((t) => t.t === 'd').length;
    if (bn === 0 && hasInt) {
      body = (ip ? String(ip) : '0') + ' '.repeat(numW + 1 + Math.max(denPh, fixed.length) + 1);
      body = body.replace(/\s+$/, '');
    } else {
      const ns = String(bn).padStart(numW, ' ');
      const ds = fixed ? fixed : String(bd).padEnd(denPh, ' ');
      body = (hasInt ? (ip ? fillInt(intT, String(ip), false) + ' ' : '') : '') + ns + '/' + ds;
      if (hasInt && !ip) body = ' '.repeat(0) + body;
    }
  } else {
    const dot = dotAt;
    const intT = toks.slice(firstD, dot >= 0 ? dot : lastD + 1);
    const decT = dot >= 0 ? toks.slice(dot + 1, lastD + 1) : [];
    const decN = decT.filter((t) => t.t === 'd').length;
    let s = x.toFixed(Math.min(decN, 20));
    if (x >= 1e21) s = BigInt(Math.round(x)).toString();
    let [ip, dp = ''] = s.split('.');
    // # placeholders hide trailing zeros.
    const decPh = decT.filter((t) => t.t === 'd').map((t) => t.v);
    let keep = dp.length;
    while (keep > 0 && dp[keep - 1] === '0' && decPh[keep - 1] !== '0') keep--;
    const shown = dp.slice(0, keep).split('');
    for (let i = keep; i < decPh.length; i++) shown.push(decPh[i] === '?' ? ' ' : decPh[i] === '0' ? '0' : '');
    const intLits = intT.filter((t) => t.t !== ',' && t.t !== '%' && t.t !== 'fill');
    body = fillInt(intLits, ip, thousands) + (dot >= 0 ? '.' + fillDecKeep(decT, shown) : '');
  }
  // Literals and percent signs come from the token stream around digits.
  return { body, neg };
}

function fillDecKeep(toks, shown) {
  let out = '', i = 0;
  for (const tk of toks) {
    if (tk.t === 'd') out += shown[i++] ?? '';
    else if (tk.t === 'lit' || tk.t === 'num') out += tk.v;
    else if (tk.t === '%') out += '%';
  }
  return out;
}

// Renders the parts of a numeric section around the number body.
function assemble(sec, body) {
  // Prefix: literals before the first digit/E/dot; suffix after last.
  const toks = sec.toks;
  let first = toks.findIndex((t) => t.t === 'd' || t.t === '.' || t.t === 'E' || t.t === '/');
  let last = -1;
  toks.forEach((t, i) => { if (t.t === 'd' || t.t === '.' || t.t === 'E' || t.t === '/' || t.t === ',') last = i; });
  if (first < 0) { first = toks.length; last = toks.length - 1; }
  let pre = '', post = '', fillAt = null, fillCh = null;
  for (let i = 0; i < first; i++) {
    const t = toks[i];
    if (t.t === 'lit' || t.t === 'num') pre += t.v; else if (t.t === '%') pre += '%'; else if (t.t === 'fill') { fillAt = pre.length; fillCh = t.v; pre += '\u0000'; } else if (t.t === 'general') pre += '';
  }
  for (let i = last + 1; i < toks.length; i++) {
    const t = toks[i];
    if (t.t === 'lit' || (t.t === 'num' && !toks.slice(0, i).some((x) => x.t === '/'))) post += t.v; else if (t.t === '%') post += '%'; else if (t.t === 'fill') { post += '\u0000'; fillCh = t.v; }
  }
  return { text: pre + body + post, fillCh };
}

// Formats a value with a format code. Returns {text, color, fill} where
// fill (accounting "*") splits the text into a left and right part.
export function formatValue(v, code) {
  if (v === null || v === undefined) return { text: '' };
  if (v instanceof XErr) return { text: v.code };
  if (typeof v === 'boolean') return { text: v ? 'TRUE' : 'FALSE' };
  const f = parseFormat(code || 'General');
  if (typeof v === 'string') {
    const sec = f.secs.length >= 4 ? f.secs[3] : f.secs.find((s) => s.isText) || null;
    if (!sec) return { text: v };
    let text = '';
    let fillCh = null;
    for (const t of sec.toks) {
      if (t.t === '@') text += v; else if (t.t === 'lit' || t.t === 'num') text += t.v; else if (t.t === 'fill') { text += '\u0000'; fillCh = t.v; }
    }
    return split({ text, color: sec.color, fillCh });
  }
  if (typeof v !== 'number') return { text: String(v) };
  const pick = pickSection(f, v);
  if (!pick || !pick.sec) return { text: general(v) };
  const sec = pick.sec;
  if (sec.general || (sec.toks.length === 0 && f.secs.length === 1)) {
    const g = general(pick.abs ? Math.abs(v) : v);
    if (sec.toks.length <= 1) return { text: g, color: sec.color };
    const { text, fillCh } = assembleGeneral(sec, g);
    return split({ text, color: sec.color, fillCh });
  }
  if (sec.isDate) return { text: fmtDate(sec, pick.abs ? Math.abs(v) : v), color: sec.color };
  const hasDigits = sec.toks.some((t) => t.t === 'd');
  if (!hasDigits) {
    // Only literals, e.g. "-" for zero in accounting.
    let text = '', fillCh = null;
    for (const t of sec.toks) if (t.t === 'lit' || t.t === 'num') text += t.v; else if (t.t === 'fill') { text += '\u0000'; fillCh = t.v; } else if (t.t === '%') text += '%';
    return split({ text, color: sec.color, fillCh });
  }
  const { body, neg } = fmtNumber(sec, v, pick.abs);
  const showNeg = neg && !(f.secs.length > 1 && pick.sec === f.secs[0] && v < 0 && false);
  let { text, fillCh } = assemble(sec, body);
  if (showNeg && /[1-9]/.test(body)) text = '-' + text;
  return split({ text, color: sec.color, fillCh });
}

function assembleGeneral(sec, g) {
  let text = '', fillCh = null;
  for (const t of sec.toks) {
    if (t.t === 'general') text += g; else if (t.t === 'lit' || t.t === 'num') text += t.v; else if (t.t === 'fill') { text += '\u0000'; fillCh = t.v; }
  }
  return { text, fillCh };
}

function split({ text, color, fillCh }) {
  const i = text.indexOf('\u0000');
  if (i < 0) return { text, color };
  const left = text.slice(0, i), right = text.slice(i + 1).replace(/\u0000/g, '');
  return { text: left + right, color, fill: { left, right, ch: fillCh } };
}

export function formatText(v, code) { return formatValue(v, code).text; }

// Built-in formats people pick from.
export const FORMATS = {
  general: 'General',
  number: '#,##0.00',
  integer: '#,##0',
  currency: '"$"#,##0.00',
  currencyNeg: '"$"#,##0.00;[Red]-"$"#,##0.00',
  accounting: '_("$"* #,##0.00_);_("$"* (#,##0.00);_("$"* "-"??_);_(@_)',
  percent: '0%',
  percent2: '0.00%',
  scientific: '0.00E+00',
  fraction: '# ?/?',
  fraction2: '# ??/??',
  date: 'm/d/yyyy',
  dateLong: 'dddd, mmmm d, yyyy',
  dateIso: 'yyyy-mm-dd',
  dateShort: 'd-mmm-yy',
  time: 'h:mm AM/PM',
  time24: 'h:mm',
  timeSec: 'h:mm:ss',
  dateTime: 'm/d/yyyy h:mm',
  duration: '[h]:mm:ss',
  text: '@',
};

// Excel's built-in number format ids (for .xlsx).
export const BUILTIN = {
  0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??',
  14: 'm/d/yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yyyy h:mm',
  37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0', 48: '##0.0E+0', 49: '@',
};

// Fewer or more decimals for the toolbar buttons.
export function changeDecimals(code, delta, value) {
  if (!code || code === 'General') {
    if (typeof value !== 'number') return code;
    const g = general(value);
    const cur = g.includes('.') && !g.includes('E') ? g.split('.')[1].length : 0;
    const n = Math.max(0, cur + delta);
    return n ? '0.' + '0'.repeat(n) : '0';
  }
  return splitSections(code).map((sec) => {
    if (/[ymdhs]/i.test(sec.replace(/"[^"]*"|\[[^\]]*\]/g, ''))) return sec;
    // Last run of digit placeholders.
    const m = /(0|#)(\.([0#]*))?(?=[^0#.]*$)/.exec(sec);
    if (!m) return sec;
    const dec = m[3] || '';
    let nd = dec.length + delta;
    if (nd < 0) nd = 0;
    const repl = m[1] + (nd ? '.' + '0'.repeat(nd) : '');
    return sec.slice(0, m.index) + repl + sec.slice(m.index + m[0].length);
  }).join(';');
}

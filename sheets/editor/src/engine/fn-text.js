// Text functions.
import { def, alias, eachValue, toArr, ERR, isErr, Arr, Ref, wildcard, round15 } from './eval.js';
import { toStr, toNum, parseNumberText, numToText } from './core.js';
import { formatText } from './numfmt.js';
import { roundTo } from './fn-math.js';

def('LEN', 's', ([s]) => s.length);
def('LOWER', 's', ([s]) => s.toLowerCase());
def('UPPER', 's', ([s]) => s.toUpperCase());
def('PROPER', 's', ([s]) => s.toLowerCase().replace(/(^|[^A-Za-zÀ-￿'])([a-zà-￿])/g, (m, a, b) => a + b.toUpperCase()).replace(/(\w)'([a-z])/g, (m, a, b) => a + "'" + b));
def('TRIM', 's', ([s]) => s.replace(/ +/g, ' ').trim());
def('CLEAN', 's', ([s]) => s.replace(/[\x00-\x1f]/g, ''));
def('LEFT', 's|n', ([s, n = 1]) => (n < 0 ? ERR.VALUE : s.slice(0, Math.floor(n))));
def('RIGHT', 's|n', ([s, n = 1]) => (n < 0 ? ERR.VALUE : n === 0 ? '' : s.slice(-Math.floor(n))));
def('MID', 'snn', ([s, a, n]) => (a < 1 || n < 0 ? ERR.VALUE : s.substr(Math.floor(a) - 1, Math.floor(n))));
alias('LEFTB', 'LEFT'); alias('RIGHTB', 'RIGHT'); alias('MIDB', 'MID'); alias('LENB', 'LEN');
def('REPT', 'sn', ([s, n]) => (n < 0 || s.length * n > 32767 ? ERR.VALUE : s.repeat(Math.floor(n))));
def('REPLACE', 'snns', ([s, a, n, t]) => (a < 1 || n < 0 ? ERR.VALUE : s.slice(0, a - 1) + t + s.slice(a - 1 + Math.floor(n))));
alias('REPLACEB', 'REPLACE');
def('SUBSTITUTE', 'sss|n', ([s, from, to, which]) => {
  if (from === '') return s;
  if (which === undefined) return s.split(from).join(to);
  which = Math.floor(which);
  if (which < 1) return ERR.VALUE;
  let i = -1;
  for (let k = 0; k < which; k++) { i = s.indexOf(from, i + 1); if (i < 0) return s; }
  return s.slice(0, i) + to + s.slice(i + from.length);
});
def('FIND', 'ss|n', ([f, s, a = 1]) => { if (a < 1 || a > s.length + 1) return ERR.VALUE; const i = s.indexOf(f, a - 1); return i < 0 ? ERR.VALUE : i + 1; });
def('SEARCH', 'ss|n', ([f, s, a = 1]) => {
  if (a < 1 || a > s.length + 1) return ERR.VALUE;
  const re = new RegExp(wildcard(f).source.slice(1, -1), 'i');
  const m = re.exec(s.slice(a - 1));
  return m ? m.index + a : ERR.VALUE;
});
alias('FINDB', 'FIND'); alias('SEARCHB', 'SEARCH');
def('EXACT', 'ss', ([a, b]) => a === b);
def('CHAR', 'n', ([n]) => (n < 1 || n > 255 ? ERR.VALUE : String.fromCharCode(n === 128 ? 8364 : Math.floor(n))));
def('UNICHAR', 'n', ([n]) => (n < 1 || n > 0x10ffff ? ERR.VALUE : String.fromCodePoint(Math.floor(n))));
def('CODE', 's', ([s]) => (s === '' ? ERR.VALUE : s.charCodeAt(0)));
def('UNICODE', 's', ([s]) => (s === '' ? ERR.VALUE : s.codePointAt(0)));
def('T', 'v', ([v]) => (typeof v === 'string' ? v : isErr(v) ? v : ''));
def('VALUE', 'v', ([v]) => {
  if (typeof v === 'number') return v;
  if (v === null) return 0;
  if (typeof v === 'boolean') return ERR.VALUE;
  if (isErr(v)) return v;
  const p = parseNumberText(String(v));
  return p ? p.v : ERR.VALUE;
});
def('NUMBERVALUE', 's|ss', ([s, dec = '.', grp = ',']) => {
  let t = s.replace(/\s/g, '');
  if (grp) t = t.split(grp[0]).join('');
  if (dec && dec[0] !== '.') t = t.replace(dec[0], '.');
  let pct = 0; while (t.endsWith('%')) { pct++; t = t.slice(0, -1); }
  if (t === '') return 0;
  const n = Number(t);
  return isNaN(n) ? ERR.VALUE : n / Math.pow(100, pct);
});
def('TEXT', 'vs', ([v, f]) => {
  if (isErr(v)) return v;
  if (typeof v === 'string') { const p = parseNumberText(v); if (p) v = p.v; }
  return formatText(v, f);
});
def('FIXED', 'n|nb', ([n, d = 2, noComma = false]) => {
  d = Math.trunc(d);
  const r = roundTo(n, d, 0);
  return formatText(r, (noComma ? '0' : '#,##0') + (d > 0 ? '.' + '0'.repeat(d) : ''));
});
def('DOLLAR', 'n|n', ([n, d = 2]) => {
  d = Math.trunc(d);
  const r = roundTo(n, d, 0);
  const f = '"$"#,##0' + (d > 0 ? '.' + '0'.repeat(d) : '');
  return formatText(r, f + ';("$"#,##0' + (d > 0 ? '.' + '0'.repeat(d) : '') + ')');
});
def('CONCATENATE', 's*', (xs) => xs.join(''));
def('CONCAT', 'r*', (args, ctx) => {
  let out = '', err = null;
  eachValue(args, ctx, (v) => { if (isErr(v)) { err = v; return false; } out += toStr(v); });
  return err || (out.length > 32767 ? ERR.VALUE : out);
});
def('TEXTJOIN', 'sbr*', ([delim, ignore, ...args], ctx) => {
  const parts = [];
  let err = null;
  eachValue(args, ctx, (v) => { if (isErr(v)) { err = v; return false; } const s = toStr(v); if (!(ignore && s === '')) parts.push(s); });
  if (err) return err;
  const out = parts.join(delim);
  return out.length > 32767 ? ERR.VALUE : out;
});
def('TEXTBEFORE', 'ss|nnnv', ([s, d, n = 1, mode = 0, end = 0, nf]) => textAround(s, d, n, mode, end, nf, true));
def('TEXTAFTER', 'ss|nnnv', ([s, d, n = 1, mode = 0, end = 0, nf]) => textAround(s, d, n, mode, end, nf, false));
function textAround(s, d, n, mode, end, nf, before) {
  n = Math.trunc(n);
  if (n === 0 || Math.abs(n) > s.length + 1) return ERR.VALUE;
  const hay = mode ? s.toLowerCase() : s, needle = mode ? d.toLowerCase() : d;
  let pos = -1;
  if (d === '') pos = n > 0 ? 0 : s.length;
  else if (n > 0) { let i = -1; for (let k = 0; k < n; k++) { i = hay.indexOf(needle, i + 1); if (i < 0) break; } pos = i; }
  else { let i = hay.length + 1; for (let k = 0; k < -n; k++) { i = hay.lastIndexOf(needle, i - 1); if (i < 0) break; } pos = i; }
  if (pos < 0) {
    if (end) pos = n > 0 ? s.length : 0;
    else return nf !== undefined && nf !== null ? nf : ERR.NA;
  }
  return before ? s.slice(0, pos) : s.slice(pos + (pos >= s.length || (end && pos === 0 && hay.indexOf(needle) !== 0) ? 0 : d.length));
}
def('TEXTSPLIT', 'sr|rbnv', ([s, cd, rd, ignore = false, mode = 0, pad], ctx) => {
  const list = (x) => (x === undefined || x === null ? [] : toArr(x, ctx).data.map(toStr).filter((t) => t !== ''));
  const cds = list(cd), rds = list(rd);
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const splitBy = (t, ds) => (ds.length ? t.split(new RegExp(ds.map(esc).join('|'), mode ? 'i' : '')) : [t]);
  let rows = splitBy(s, rds).map((r) => splitBy(r, cds));
  if (ignore) rows = rows.map((r) => r.filter((x) => x !== '')).filter((r) => r.length);
  const w = Math.max(1, ...rows.map((r) => r.length));
  return Arr.from2D(rows.map((r) => [...r, ...new Array(w - r.length).fill(pad ?? ERR.NA)]));
}, { noLift: true });
def('VALUETOTEXT', 'v|n', ([v, f = 0]) => (typeof v === 'string' && f ? '"' + v.replace(/"/g, '""') + '"' : isErr(v) ? v.code : toStr(v)));
def('ARRAYTOTEXT', 'r|n', ([a, f = 0], ctx) => {
  const x = toArr(a, ctx);
  const t = (v) => (typeof v === 'string' && f ? '"' + v + '"' : isErr(v) ? v.code : toStr(v));
  if (!f) return x.data.map(t).join(', ');
  return '{' + x.to2D().map((r) => r.map(t).join(',')).join(';') + '}';
});
// Regular expressions (Excel 365).
function regex(p, flags = '') { try { return new RegExp(p, flags); } catch { throw ERR.VALUE; } }
def('REGEXTEST', 'ss|n', ([s, p, ci = 0]) => regex(p, ci ? 'i' : '').test(s));
def('REGEXEXTRACT', 'ss|nn', ([s, p, mode = 0, ci = 0]) => {
  const fl = ci ? 'i' : '';
  if (mode === 1) { const all = [...s.matchAll(regex(p, 'g' + fl))].map((m) => m[0]); return all.length ? new Arr(all.length, 1, all) : ERR.NA; }
  const m = regex(p, fl).exec(s);
  if (!m) return ERR.NA;
  if (mode === 2) { const g = m.slice(1); return g.length ? new Arr(1, g.length, g.map((x) => x ?? '')) : ERR.NA; }
  return m[0];
});
def('REGEXREPLACE', 'sss|nn', ([s, p, r, occ = 0, ci = 0]) => {
  const rep = r.replace(/\$(\d)/g, '$$$1');
  if (!occ) return s.replace(regex(p, 'g' + (ci ? 'i' : '')), rep);
  let k = 0;
  const target = occ > 0 ? occ : [...s.matchAll(regex(p, 'g' + (ci ? 'i' : '')))].length + occ + 1;
  return s.replace(regex(p, 'g' + (ci ? 'i' : '')), (...m) => (++k === target ? m[0].replace(regex(p, ci ? 'i' : ''), rep) : m[0]));
});

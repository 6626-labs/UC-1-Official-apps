// CSV and TSV: encoding and delimiter detection, RFC 4180 quoting.
import { display } from '../grid/grid.js';
import { isErr } from '../engine/core.js';

export function decodeText(buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return new TextDecoder('utf-8').decode(buf.subarray(3));
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  // UTF-16 without a BOM: many zero bytes.
  let zeros = 0;
  for (let i = 1; i < Math.min(buf.length, 400); i += 2) if (buf[i] === 0) zeros++;
  if (buf.length > 4 && zeros > Math.min(buf.length, 400) / 4) return new TextDecoder('utf-16le').decode(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1252').decode(buf); }
}

export function detectDelimiter(text) {
  const sample = text.slice(0, 20000).split(/\r?\n/).filter((l) => l.trim()).slice(0, 20);
  let best = ',', bestScore = -1;
  for (const d of [',', ';', '\t', '|']) {
    const counts = sample.map((l) => splitLine(l, d).length);
    if (!counts.length) continue;
    const first = counts[0];
    if (first < 2) continue;
    const same = counts.filter((n) => n === first).length;
    const score = same * 10 + first;
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}
function splitLine(l, d) { let n = [], q = false, f = ''; for (const ch of l) { if (ch === '"') q = !q; else if (ch === d && !q) { n.push(f); f = ''; continue; } f += ch; } n.push(f); return n; }

export function parseCSV(text, delim) {
  delim = delim || detectDelimiter(text);
  const rows = [];
  let row = [], field = '', i = 0, q = false;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } q = false; i++; continue; }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === '') { q = true; i++; continue; }
    if (ch === delim) { row.push(field); field = ''; i++; continue; }
    if (ch === '\r' || ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; if (ch === '\r' && text[i + 1] === '\n') i++; i++; continue; }
    field += ch; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const quote = (s) => (/[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
// A sheet as CSV, values as displayed (like Excel's "CSV UTF-8").
export function toCSV(book, sheet, delim = ',') {
  const u = sheet.usedSize();
  const out = [];
  for (let r = 0; r < u.rows; r++) {
    const row = sheet.rows[r];
    const parts = [];
    for (let c = 0; c < u.cols; c++) {
      const cell = row && row[c];
      if (!cell || cell.v === null) { parts.push(''); continue; }
      const v = cell.v;
      let t = typeof v === 'number' && !book.style(cell.s).nf ? String(v) : isErr(v) ? v.code : display(book, cell).text;
      parts.push(delim === ',' ? quote(t) : /[\t"\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t);
    }
    out.push(parts.join(delim));
  }
  return out.join('\r\n') + (out.length ? '\r\n' : '');
}

// Copy and paste: tab-separated text and an HTML table on the clipboard,
// so cells move to and from Excel, Google Sheets and Numbers with values
// and basic formatting. Within Sheets, formulas and full styles travel too.
import { snap } from '../engine/book.js';
import { display } from '../grid/grid.js';
import { parseInput, isErr } from '../engine/core.js';

export function escapeHTML(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// Cell snapshots of a range (rows of {v,f,s,n} or null).
export function grab(sheet, rg) {
  const rows = [];
  for (let r = rg.r1; r <= rg.r2; r++) {
    const row = [];
    for (let c = rg.c1; c <= rg.c2; c++) {
      const cell = sheet.get(r, c);
      row.push(cell && !cell.anchor ? snap(cell) : cell && cell.anchor ? { v: cell.v, f: null, s: 0, n: null, spilled: true } : null);
    }
    rows.push(row);
  }
  return rows;
}

function cssOf(st) {
  const p = [];
  if (st.b) p.push('font-weight:bold');
  if (st.i) p.push('font-style:italic');
  if (st.u || st.st) p.push('text-decoration:' + [st.u && 'underline', st.st && 'line-through'].filter(Boolean).join(' '));
  if (st.fc) p.push('color:' + st.fc);
  if (st.bg) p.push('background:' + st.bg);
  if (st.fs) p.push('font-size:' + st.fs + 'pt');
  if (st.ff) p.push('font-family:' + st.ff);
  if (st.ha && st.ha !== 'general') p.push('text-align:' + st.ha);
  if (st.va) p.push('vertical-align:' + st.va);
  if (st.w) p.push('white-space:normal');
  for (const [k, side] of [['bt', 'top'], ['bb', 'bottom'], ['bl', 'left'], ['br', 'right']]) if (st[k]) { const [s, c] = st[k].split(' '); p.push(`border-${side}:${s === 'thick' ? 3 : s === 'medium' ? 2 : 1}px ${s === 'dashed' ? 'dashed' : s === 'dotted' ? 'dotted' : s === 'double' ? 'double' : 'solid'} ${c || '#000'}`); }
  if (st.nf && st.nf !== 'General') p.push(`mso-number-format:"${st.nf.replace(/"/g, '\\"')}"`);
  return p.join(';');
}

export function toClipboard(book, sheet, rg) {
  const rows = grab(sheet, rg);
  const tsv = [], html = ['<table>'];
  for (let i = 0; i < rows.length; i++) {
    const r = rg.r1 + i;
    if (sheet.filterRows.has(r)) continue;
    const t = [], hrow = ['<tr>'];
    rows[i].forEach((x, j) => {
      const cell = sheet.get(r, rg.c1 + j);
      const text = cell ? display(book, cell).text : '';
      t.push(/[\t\n"]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text);
      const st = cell ? book.style(cell.s) : {};
      const raw = cell && typeof cell.v === 'number' ? ` x:num="${cell.v}"` : '';
      hrow.push(`<td style="${escapeHTML(cssOf(st))}"${raw}>${escapeHTML(text).replace(/\n/g, '<br>')}</td>`);
    });
    tsv.push(t.join('\t'));
    hrow.push('</tr>');
    html.push(hrow.join(''));
  }
  html.push('</table>');
  return { tsv: tsv.join('\r\n') + (tsv.length > 1 ? '\r\n' : ''), html: '<meta charset="utf-8">' + html.join(''), rows };
}

export function parseTSV(text) {
  text = text.replace(/\r\n?/g, '\n');
  if (text.endsWith('\n')) text = text.slice(0, -1);
  const rows = [[]];
  let i = 0, field = '', q = false;
  while (i < text.length) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } q = false; i++; continue; }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === '') { q = true; i++; continue; }
    if (ch === '\t') { rows[rows.length - 1].push(field); field = ''; i++; continue; }
    if (ch === '\n') { rows[rows.length - 1].push(field); field = ''; rows.push([]); i++; continue; }
    field += ch; i++;
  }
  rows[rows.length - 1].push(field);
  return rows;
}

const CSS_BORDER = (v) => {
  const m = /(\d*\.?\d+)?(px|pt)?\s*(solid|dashed|dotted|double|none)?\s*(#[0-9a-f]{3,6}|rgb\([^)]*\)|[a-z]+)?/i.exec(v || '');
  if (!m || m[3] === 'none' || /^0/.test(m[1] || '')) return undefined;
  const w = parseFloat(m[1] || '1');
  const style = m[3] === 'dashed' ? 'dashed' : m[3] === 'dotted' ? 'dotted' : m[3] === 'double' ? 'double' : w >= 2.5 ? 'thick' : w >= 1.5 ? 'medium' : 'thin';
  return style + ' ' + toHex(m[4] || '#000000');
};
function toHex(c) {
  if (!c) return undefined;
  if (c[0] === '#') return c.length === 4 ? '#' + [...c.slice(1)].map((x) => x + x).join('') : c.toLowerCase();
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(c);
  if (m) { if (m[4] !== undefined && +m[4] === 0) return undefined; return '#' + [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, '0')).join(''); }
  const named = { black: '#000000', white: '#ffffff', red: '#ff0000', blue: '#0000ff', green: '#008000', yellow: '#ffff00', gray: '#808080', grey: '#808080', windowtext: '#000000' };
  return named[c.toLowerCase()];
}

// Rows of {v, f, style, colspan} from an HTML table (Excel, Google Sheets,
// Numbers, web pages).
export function parseHTML(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const table = doc.querySelector('table');
  if (!table) return null;
  // Excel puts styles in a <style> block keyed by class.
  const classes = {};
  for (const st of doc.querySelectorAll('style')) {
    for (const m of st.textContent.matchAll(/\.([\w-]+)\s*\{([^}]*)\}/g)) classes[m[1]] = m[2];
  }
  const out = [];
  const spans = [];
  for (const tr of table.querySelectorAll('tr')) {
    const row = [];
    let c = 0;
    const cells = [...tr.children].filter((x) => x.tagName === 'TD' || x.tagName === 'TH');
    for (const td of cells) {
      while (spans[out.length]?.[c]) { row.push(null); c++; }
      const css = (td.className && classes[td.className] ? classes[td.className] + ';' : '') + (td.getAttribute('style') || '');
      const decl = {};
      for (const part of css.split(';')) { const i = part.indexOf(':'); if (i > 0) decl[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim(); }
      const style = {};
      const fw = decl['font-weight'];
      if (fw && (fw === 'bold' || +fw >= 600) || td.querySelector('b,strong') || td.tagName === 'TH') style.b = true;
      if (decl['font-style'] === 'italic' || td.querySelector('i,em')) style.i = true;
      if (/underline/.test(decl['text-decoration'] || '') || td.querySelector('u')) style.u = true;
      if (/line-through/.test(decl['text-decoration'] || '') || td.querySelector('s,strike')) style.st = true;
      const fc = toHex(decl.color); if (fc && fc !== '#000000') style.fc = fc;
      const bg = toHex(decl.background || decl['background-color'] || td.getAttribute('bgcolor')); if (bg && bg !== '#ffffff') style.bg = bg;
      if (decl['font-size']) { const m = /([\d.]+)(pt|px)/.exec(decl['font-size']); if (m) { const pt = m[2] === 'px' ? +m[1] * 0.75 : +m[1]; if (Math.abs(pt - 11) > 0.5 && pt > 4 && pt < 80) style.fs = Math.round(pt * 2) / 2; } }
      const ta = decl['text-align'] || td.getAttribute('align');
      if (ta && ['left', 'center', 'right'].includes(ta)) style.ha = ta;
      const va = decl['vertical-align'];
      if (va && ['top', 'middle', 'bottom'].includes(va)) style.va = va;
      for (const [k, side] of [['bt', 'top'], ['bb', 'bottom'], ['bl', 'left'], ['br', 'right']]) { const b = CSS_BORDER(decl['border-' + side] || decl.border); if (b) style[k] = b; }
      const nf = decl['mso-number-format'];
      if (nf) { const f = nf.replace(/^"|"$/g, '').replace(/\\"/g, '"').replace(/\\(.)/g, '$1'); if (f && f !== 'General' && f !== '@') style.nf = f; }
      let text = '';
      td.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
      text = td.textContent.replace(/ /g, ' ').replace(/^\n+|\n+$/g, '');
      const raw = td.getAttribute('x:num') ?? td.getAttribute('data-sheets-value');
      let v;
      if (raw != null && raw !== '' && !isNaN(+raw)) v = +raw;
      else if (raw && raw.startsWith('{')) { try { const j = JSON.parse(raw); v = j['3'] ?? j['2'] ?? j['4'] ?? text; } catch { v = text; } }
      else v = parseInput(text).v;
      const f = td.getAttribute('data-sheets-formula');
      const cs = +td.getAttribute('colspan') || 1, rs = +td.getAttribute('rowspan') || 1;
      row.push({ v, style, cs, rs, f: f && f.startsWith('=') && !/R\[/.test(f) ? f.slice(1) : null, fmt: parseInput(text).fmt });
      for (let a = 0; a < rs; a++) for (let b = 0; b < cs; b++) if (a || b) { (spans[out.length + a] ||= [])[c + b] = true; }
      c++;
      for (let b = 1; b < cs; b++) { row.push(null); c++; }
    }
    out.push(row);
  }
  return out;
}

export function valueOf(x) { return isErr(x) ? x : x; }

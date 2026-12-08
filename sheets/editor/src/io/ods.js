// OpenDocument spreadsheet (.ods) import: values, formulas, merged cells
// and number formats for dates, percents and currency. Styles beyond that
// are not read.
import { unzipSync, strFromU8 } from 'fflate';
import { Book, Sheet, Cell, MAXR, MAXC, dateToSerial, errorFromCode } from './engine-shim.js';
import { attrs, unesc } from './xml.js';

function odsFormula(f) {
  let s = f.replace(/^(?:of:|oooc:)?=/, '');
  // [.A1:.B2] [Sheet.A1] [$Sheet.$A$1]
  s = s.replace(/\[([^\]]+)\]/g, (m, ref) => ref.split(':').map((p, i) => {
    const d = p.lastIndexOf('.');
    const sheet = p.slice(0, d).replace(/^\$/, '');
    const cell = p.slice(d + 1);
    return (sheet && i === 0 ? (/^[A-Za-z_]\w*$/.test(sheet) ? sheet : "'" + sheet.replace(/^'|'$/g, '') + "'") + '!' : '') + cell;
  }).join(':'));
  // Separators outside strings.
  let out = '', q = false;
  for (const ch of s) { if (ch === '"') q = !q; out += !q && ch === ';' ? ',' : ch; }
  return out;
}

export function readOds(bytes) {
  let files;
  try { files = unzipSync(bytes); } catch { throw new Error('This is not a valid .ods file.'); }
  if (!files['content.xml']) throw new Error('This file is not an OpenDocument spreadsheet.');
  const xml = strFromU8(files['content.xml']);
  const book = new Book();
  const S = (st) => book.internStyle(st);
  const tables = [...xml.matchAll(/<table:table\b([^>]*)>([\s\S]*?)<\/table:table>/g)];
  let id = 1;
  for (const t of tables) {
    const a = attrs(t[1]);
    const sh = new Sheet(book, id++, (a.name || 'Sheet ' + id).slice(0, 31));
    book.sheets.push(sh);
    book.reindex();
    let r = 0;
    for (const rowM of t[2].matchAll(/<table:table-row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:table-row>)/g)) {
      const ra = attrs(rowM[1]);
      const rep = Math.min(+ra['number-rows-repeated'] || 1, 1000);
      const body = rowM[2] || '';
      if (ra.visibility === 'collapsed' || ra.visibility === 'filter') sh.hiddenRows.add(r);
      for (let k = 0; k < rep && r < MAXR; k++, r++) {
        let c = 0;
        for (const cm of body.matchAll(/<table:(?:covered-)?table-cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:(?:covered-)?table-cell>)/g)) {
          const ca = attrs(cm[1]);
          const crep = Math.min(+ca['number-columns-repeated'] || 1, 1000);
          const text = (cm[2] || '').split(/<\/text:p>/).filter((p) => p.trim()).map((p) => unesc(p.replace(/<text:s(?:\s+text:c="(\d+)")?\s*\/>/g, (m, n) => ' '.repeat(+n || 1)).replace(/<text:tab\/>/g, '\t').replace(/<[^>]+>/g, ''))).join('\n');
          let v = null, fmt = null;
          switch (ca['value-type']) {
            case 'float': v = +ca.value; break;
            case 'percentage': v = +ca.value; fmt = '0%'; break;
            case 'currency': v = +ca.value; fmt = '"$"#,##0.00'; break;
            case 'date': { const d = new Date(ca['date-value'] + (ca['date-value'].length <= 10 ? 'T00:00:00Z' : 'Z')); v = dateToSerial(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()) + (d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds()) / 86400; fmt = ca['date-value'].length > 10 ? 'm/d/yyyy h:mm' : 'm/d/yyyy'; break; }
            case 'time': { const m = /PT(\d+)H(\d+)M([\d.]+)S/.exec(ca['time-value'] || ''); v = m ? (+m[1] * 3600 + +m[2] * 60 + +m[3]) / 86400 : null; fmt = 'h:mm:ss'; break; }
            case 'boolean': v = ca['boolean-value'] === 'true'; break;
            case 'string': v = ca['string-value'] ?? text; break;
            default: v = text || null;
          }
          const f = ca.formula ? odsFormula(ca.formula) : null;
          for (let j = 0; j < crep && c < MAXC; j++, c++) {
            if (v === null && !f) continue;
            const cell = new Cell(f ? null : (typeof v === 'string' && errorFromCode(v)) || v);
            if (f) cell.f = f;
            if (fmt) cell.s = S({ nf: fmt });
            sh.put(r, c, cell);
            if (+ca['number-columns-spanned'] > 1 || +ca['number-rows-spanned'] > 1) sh.merges.push({ r1: r, c1: c, r2: r + (+ca['number-rows-spanned'] || 1) - 1, c2: c + (+ca['number-columns-spanned'] || 1) - 1 });
          }
          if (c >= MAXC) break;
        }
      }
    }
  }
  book.nextSheetId = id;
  if (!book.sheets.length) book.sheets.push(new Sheet(book, book.nextSheetId++, 'Sheet 1'));
  book.reindex();
  book.resetTracking();
  return book;
}

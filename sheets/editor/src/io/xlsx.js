// Excel .xlsx import and export (Office Open XML), done in the browser.
// Values, formulas (shared formulas expanded), styles, number formats,
// merges, column widths, row heights, frozen panes, hidden rows/columns
// and sheets, tab colours, defined names, data validation, conditional
// formatting, notes, filters and charts (best effort).
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { Book, Sheet, Cell, MAXR, MAXC, colIndex, colName, parseRange, rangeName, isErr, errorFromCode, dateToSerial, shiftFormula, tokenize, BUILTIN } from './engine-shim.js';
import { tree, kid, kids, deep, attrs, unesc, esc, textOf } from './xml.js';

const INDEXED = ['000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF', '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF', '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080', '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF', '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF', '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99', '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696', '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333'];
const THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72'];
const NEW_FUNCS = ['XLOOKUP', 'XMATCH', 'FILTER', 'SORT', 'SORTBY', 'UNIQUE', 'SEQUENCE', 'RANDARRAY', 'LET', 'LAMBDA', 'MAP', 'REDUCE', 'SCAN', 'BYROW', 'BYCOL', 'MAKEARRAY', 'IFS', 'SWITCH', 'CONCAT', 'TEXTJOIN', 'MAXIFS', 'MINIFS', 'IFNA', 'XOR', 'DAYS', 'ISOWEEKNUM', 'TEXTBEFORE', 'TEXTAFTER', 'TEXTSPLIT', 'VSTACK', 'HSTACK', 'TAKE', 'DROP', 'CHOOSEROWS', 'CHOOSECOLS', 'TOCOL', 'TOROW', 'WRAPROWS', 'WRAPCOLS', 'EXPAND', 'STDEV.S', 'STDEV.P', 'VAR.S', 'VAR.P', 'MODE.SNGL', 'MODE.MULT', 'NORM.DIST', 'NORM.INV', 'NORM.S.DIST', 'NORM.S.INV', 'PERCENTILE.INC', 'PERCENTILE.EXC', 'QUARTILE.INC', 'QUARTILE.EXC', 'RANK.EQ', 'RANK.AVG', 'T.DIST', 'T.DIST.2T', 'T.DIST.RT', 'T.INV', 'T.INV.2T', 'T.TEST', 'CHISQ.DIST', 'CHISQ.DIST.RT', 'CHISQ.INV', 'CHISQ.INV.RT', 'CHISQ.TEST', 'F.DIST', 'F.DIST.RT', 'F.INV', 'F.INV.RT', 'BINOM.DIST', 'BINOM.INV', 'POISSON.DIST', 'EXPON.DIST', 'GAMMA.DIST', 'GAMMA.INV', 'GAMMALN.PRECISE', 'LOGNORM.DIST', 'LOGNORM.INV', 'BETA.DIST', 'BETA.INV', 'WEIBULL.DIST', 'CONFIDENCE.NORM', 'CONFIDENCE.T', 'COVARIANCE.P', 'COVARIANCE.S', 'CEILING.MATH', 'FLOOR.MATH', 'CEILING.PRECISE', 'FLOOR.PRECISE', 'AGGREGATE', 'FORECAST.LINEAR', 'NETWORKDAYS.INTL', 'WORKDAY.INTL', 'ERF.PRECISE', 'ERFC.PRECISE', 'GAMMA', 'PHI', 'GAUSS', 'SKEW.P', 'PERMUTATIONA', 'COMBINA', 'ARABIC', 'BASE', 'DECIMAL', 'SHEET', 'SHEETS', 'ISFORMULA', 'FORMULATEXT', 'NUMBERVALUE', 'UNICHAR', 'UNICODE', 'BITAND', 'BITOR', 'BITXOR', 'BITLSHIFT', 'BITRSHIFT', 'PDURATION', 'RRI', 'ACOT', 'ACOTH', 'COT', 'COTH', 'CSC', 'CSCH', 'SEC', 'SECH', 'MUNIT', 'ARRAYTOTEXT', 'VALUETOTEXT', 'REGEXTEST', 'REGEXEXTRACT', 'REGEXREPLACE', 'PRODUCTIFS', 'NEGBINOM.DIST', 'HYPGEOM.DIST', 'Z.TEST'];
const NEW_SET = new Set(NEW_FUNCS);

function hex6(c) { return c.replace(/^#/, '').slice(-6).toUpperCase(); }
function applyTint(rgb, tint) {
  if (!tint) return rgb;
  let r = parseInt(rgb.slice(0, 2), 16) / 255, g = parseInt(rgb.slice(2, 4), 16) / 255, b = parseInt(rgb.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0, l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
  const f = (p, q, t) => { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; };
  let R, G, B;
  if (s === 0) R = G = B = l;
  else { const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q; R = f(p, q, h + 1 / 3); G = f(p, q, h); B = f(p, q, h - 1 / 3); }
  return [R, G, B].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}
function colorOf(a, theme) {
  if (!a) return null;
  let rgb = null;
  if (a.rgb) rgb = hex6(a.rgb);
  else if (a.theme !== undefined) rgb = theme[+a.theme] || null;
  else if (a.indexed !== undefined) { const i = +a.indexed; if (i === 64 || i === 65) return null; rgb = INDEXED[i] || null; }
  if (!rgb) return null;
  if (a.tint) rgb = applyTint(rgb, +a.tint);
  return '#' + rgb.toLowerCase();
}

const posix = (base, target) => {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const p of target.split('/')) { if (p === '..') parts.pop(); else if (p !== '.') parts.push(p); }
  return parts.join('/');
};
function rels(files, part) {
  const i = part.lastIndexOf('/');
  const path = part.slice(0, i) + '/_rels/' + part.slice(i + 1) + '.rels';
  const out = {};
  if (!files[path]) return out;
  const t = tree(strFromU8(files[path]));
  for (const r of deep(t, 'Relationship')) out[r.a.Id] = { target: r.a.TargetMode === 'External' ? r.a.Target : posix(part, r.a.Target), type: (r.a.Type || '').split('/').pop() };
  return out;
}

// ---- reading ----
export function readXlsx(bytes) {
  let files;
  try { files = unzipSync(bytes); } catch { throw new Error('This is not a valid .xlsx file.'); }
  const read = (p) => (files[p] ? strFromU8(files[p]) : null);
  const wbPath = Object.keys(files).find((p) => /^xl\/workbook\d*\.xml$/.test(p)) || 'xl/workbook.xml';
  const wbXml = read(wbPath);
  if (!wbXml) throw new Error('This file is not an Excel workbook (.xlsx). Encrypted or older .xls files cannot be opened; save it as .xlsx in Excel first.');
  const wb = tree(wbXml);
  const wbRels = rels(files, wbPath);
  // Theme colours.
  const theme = THEME.slice();
  const themeRel = Object.values(wbRels).find((r) => r.type === 'theme');
  if (themeRel && files[themeRel.target]) {
    const t = tree(read(themeRel.target));
    const scheme = deep(t, 'clrScheme')[0];
    if (scheme) {
      const order = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
      order.forEach((n, i) => { const el = kid(scheme, n); const c = el && (kid(el, 'srgbClr')?.a.val || kid(el, 'sysClr')?.a.lastClr); if (c) theme[i] = c.toUpperCase(); });
    }
  }
  // Shared strings.
  const sst = [];
  const sstRel = Object.values(wbRels).find((r) => r.type === 'sharedStrings');
  const sstXml = sstRel && read(sstRel.target);
  if (sstXml) for (const m of sstXml.matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)) {
    let s = '';
    const body = m[1].replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '');
    for (const t of body.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>|<(?:\w+:)?t\s*\/>/g)) s += unesc(t[1] || '');
    sst.push(s);
  }
  const book = new Book();
  book.styles = [{}]; book.styleKeys = new Map([['{}', 0]]);
  // Styles.
  const stRel = Object.values(wbRels).find((r) => r.type === 'styles');
  const xfMap = [0];
  const dxfs = [];
  if (stRel && files[stRel.target]) {
    const st = tree(read(stRel.target));
    const fmts = { ...BUILTIN };
    for (const f of deep(st, 'numFmt')) fmts[+f.a.numFmtId] = f.a.formatCode;
    const font = (f) => {
      if (!f) return {};
      const o = {};
      const v = (n) => kid(f, n);
      if (v('b') && v('b').a.val !== '0' && v('b').a.val !== 'false') o.b = true;
      if (v('i') && v('i').a.val !== '0' && v('i').a.val !== 'false') o.i = true;
      if (v('strike') && v('strike').a.val !== '0') o.st = true;
      if (v('u')) o.u = v('u').a.val === 'double' ? 'double' : true;
      if (v('sz')) o.fs = +v('sz').a.val;
      if (v('name')) o.ff = v('name').a.val;
      const c = colorOf(v('color')?.a, theme);
      if (c) o.fc = c;
      return o;
    };
    const fonts = kids(kid(kid(st, 'styleSheet'), 'fonts'), 'font').map(font);
    const baseFont = fonts[0] || {};
    const fillOf = (f) => {
      const p = kid(f, 'patternFill');
      if (p && p.a.patternType && p.a.patternType !== 'none') return colorOf(kid(p, 'fgColor')?.a, theme) || colorOf(kid(p, 'bgColor')?.a, theme);
      const g = kid(f, 'gradientFill');
      if (g) { const stop = deep(g, 'stop')[0]; return stop ? colorOf(kid(stop, 'color')?.a, theme) : null; }
      return null;
    };
    const fills = kids(kid(kid(st, 'styleSheet'), 'fills'), 'fill').map(fillOf);
    const borderOf = (b) => {
      const o = {};
      for (const [side, k] of [['top', 'bt'], ['bottom', 'bb'], ['left', 'bl'], ['right', 'br']]) {
        const e = kid(b, side);
        if (!e || !e.a.style || e.a.style === 'none') continue;
        const s = e.a.style;
        const style = { thin: 'thin', hair: 'hair', medium: 'medium', thick: 'thick', dashed: 'dashed', dotted: 'dotted', double: 'double', mediumDashed: 'mediumDashed', dashDot: 'dashed', mediumDashDot: 'mediumDashed', dashDotDot: 'dotted', mediumDashDotDot: 'mediumDashed', slantDashDot: 'mediumDashed' }[s] || 'thin';
        o[k] = style + ' ' + (colorOf(kid(e, 'color')?.a, theme) || '#000000');
      }
      return o;
    };
    const borders = kids(kid(kid(st, 'styleSheet'), 'borders'), 'border').map(borderOf);
    const xfs = kids(kid(kid(st, 'styleSheet'), 'cellXfs'), 'xf');
    xfs.forEach((xf, i) => {
      const a = xf.a;
      const s = {};
      const f = fonts[+a.fontId || 0] || {};
      for (const k of ['b', 'i', 'u', 'st', 'fc']) if (f[k]) s[k] = f[k];
      if (f.fs && f.fs !== (baseFont.fs || 11)) s.fs = f.fs;
      if (f.fs && (baseFont.fs || 11) !== 11 && f.fs !== 11) s.fs = f.fs;
      if (f.ff && f.ff !== baseFont.ff) s.ff = f.ff;
      const bg = fills[+a.fillId || 0];
      if (bg) s.bg = bg;
      Object.assign(s, borders[+a.borderId || 0] || {});
      const nf = fmts[+a.numFmtId || 0];
      if (nf && nf !== 'General') s.nf = nf.replace(/\\-/g, '-');
      const al = kid(xf, 'alignment');
      if (al) {
        const ha = al.a.horizontal;
        if (ha && ha !== 'general') s.ha = ha === 'centerContinuous' || ha === 'distributed' || ha === 'justify' ? 'center' : ha;
        const va = al.a.vertical;
        if (va === 'top') s.va = 'top'; else if (va === 'center' || va === 'distributed' || va === 'justify') s.va = 'middle';
        if (al.a.wrapText === '1' || al.a.wrapText === 'true') s.w = true;
        if (al.a.textRotation) { const r = +al.a.textRotation; s.rot = r === 255 ? 255 : r > 90 ? 90 - r : r; if (!s.rot) delete s.rot; }
        if (al.a.indent) s.ind = +al.a.indent;
      }
      xfMap[i] = book.internStyle(s);
    });
    for (const d of kids(kid(kid(st, 'styleSheet'), 'dxfs'), 'dxf')) {
      const f = font(kid(d, 'font'));
      const o = {};
      if (f.b) o.b = true; if (f.i) o.i = true; if (f.fc) o.fc = f.fc;
      const fill = kid(d, 'fill');
      if (fill) { const p = kid(fill, 'patternFill'); const c = p && (colorOf(kid(p, 'bgColor')?.a, theme) || colorOf(kid(p, 'fgColor')?.a, theme)); if (c) o.bg = c; }
      dxfs.push(o);
    }
  }
  // Sheets.
  const sheetEls = deep(kid(wb, 'workbook') || wb, 'sheet');
  let id = 1;
  const nameById = [];
  const pending = [];
  for (const se of sheetEls) {
    const rel = wbRels[se.a.id];
    if (!rel || rel.type !== 'worksheet') { nameById.push(null); continue; }
    const sh = new Sheet(book, id++, uniq(book, (se.a.name || 'Sheet').slice(0, 31)));
    if (se.a.state === 'hidden' || se.a.state === 'veryHidden') sh.hidden = true;
    book.sheets.push(sh);
    book.reindex();
    nameById.push(sh);
    pending.push([sh, rel.target]);
  }
  for (const [sh, path] of pending) readSheet(files, path, sh, book, sst, xfMap, dxfs, theme);
  book.nextSheetId = id;
  if (!book.sheets.some((s) => !s.hidden) && book.sheets.length) book.sheets[0].hidden = false;
  // Defined names.
  const names = [];
  for (const dn of deep(wb, 'definedName')) {
    const text = (dn.text || '').trim().replace(/_xlfn\.(_xlws\.)?/g, '');
    const scope = dn.a.localSheetId !== undefined ? nameById[+dn.a.localSheetId] : null;
    if (dn.a.name === '_xlnm.Print_Area' && scope) { const r = parseRange(text.split('!').pop().split(',')[0]); if (r) scope.print = { ...scope.print, area: r }; continue; }
    if (dn.a.name === '_xlnm.Print_Titles' && scope) { const m = /\$(\d+):\$(\d+)/.exec(text); if (m) scope.print = { ...scope.print, repeatRows: +m[2] }; continue; }
    if (dn.a.name.startsWith('_xlnm.') || dn.a.hidden === '1' || /#REF!/.test(text)) continue;
    names.push({ name: dn.a.name, text, sheet: scope ? scope.id : null });
  }
  book.begin(); book.setProp(null, 'names', names); book.commit({ noUndo: true });
  if (!book.sheets.length) book.sheets.push(new Sheet(book, book.nextSheetId++, 'Sheet 1'));
  book.reindex();
  book.undoStack = [];
  book.resetTracking();
  return book;
}
function uniq(book, name) { let n = name || 'Sheet', i = 2; while (book.sheetByName(n)) n = name.slice(0, 28) + ' ' + i++; return n; }

const ERRS = new Set(['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#GETTING_DATA', '#SPILL!', '#CALC!']);
function readSheet(files, path, sh, book, sst, xfMap, dxfs, theme) {
  const xml = files[path] ? strFromU8(files[path]) : '';
  const sr = rels(files, path);
  // Header parts before sheetData.
  const headEnd = xml.indexOf('<sheetData') >= 0 ? xml.indexOf('<sheetData') : xml.search(/<\w+:sheetData/);
  const head = tree(xml.slice(0, headEnd < 0 ? xml.length : headEnd) + '</worksheet>');
  const pr = deep(head, 'sheetPr')[0];
  const tab = pr && kid(pr, 'tabColor');
  if (tab) sh.color = colorOf(tab.a, theme);
  const fmtPr = deep(head, 'sheetFormatPr')[0];
  if (fmtPr && fmtPr.a.defaultRowHeight) sh.defH = Math.max(14, Math.round(+fmtPr.a.defaultRowHeight * 4 / 3));
  if (fmtPr && (fmtPr.a.defaultColWidth || fmtPr.a.baseColWidth)) sh.defW = Math.round(fmtPr.a.defaultColWidth ? +fmtPr.a.defaultColWidth * 7 + 5 : (+fmtPr.a.baseColWidth + 0.43) * 7 + 5);
  const view = deep(head, 'sheetView')[0];
  if (view && (view.a.showGridLines === '0' || view.a.showGridLines === 'false')) sh.gridlines = false;
  const pane = view && kid(view, 'pane');
  if (pane && (pane.a.state === 'frozen' || pane.a.state === 'frozenSplit')) sh.frozen = { r: Math.round(+pane.a.ySplit || 0), c: Math.round(+pane.a.xSplit || 0) };
  for (const col of deep(head, 'col')) {
    const a = +col.a.min - 1, b = Math.min(+col.a.max - 1, MAXC - 1, a + 2000);
    for (let c = a; c <= b; c++) {
      if (col.a.width !== undefined && (col.a.customWidth === '1' || Math.abs(+col.a.width * 7 + 5 - sh.defW) > 1)) sh.colW.set(c, Math.max(0, Math.round(+col.a.width * 7 + 5)));
      if (col.a.hidden === '1' || col.a.hidden === 'true') sh.hiddenCols.add(c);
    }
  }
  // Cells.
  const shared = new Map();
  const rowRe = /<(?:\w+:)?row\b([^>]*?)(\/?)>/g;
  const cellRe = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
  const dataStart = headEnd < 0 ? xml.length : headEnd;
  const dataEnd = xml.search(/<\/(?:\w+:)?sheetData>/);
  const data = dataEnd > 0 ? xml.slice(dataStart, dataEnd) : '';
  let m, nextRow = 0;
  rowRe.lastIndex = 0;
  // Row attributes.
  while ((m = rowRe.exec(data))) {
    const a = attrs(m[1]);
    const r = a.r ? +a.r - 1 : nextRow;
    nextRow = r + 1;
    if (a.ht !== undefined && (a.customHeight === '1' || a.customHeight === 'true')) sh.rowH.set(r, Math.round(+a.ht * 4 / 3));
    if (a.hidden === '1' || a.hidden === 'true') sh.hiddenRows.add(r);
  }
  let lastR = -1, lastC = -1;
  const rowStarts = [];
  rowRe.lastIndex = 0; nextRow = 0;
  while ((m = rowRe.exec(data))) { const a = attrs(m[1]); const r = a.r ? +a.r - 1 : nextRow; nextRow = r + 1; rowStarts.push([m.index, r]); }
  let ri = 0;
  cellRe.lastIndex = 0;
  while ((m = cellRe.exec(data))) {
    while (ri + 1 < rowStarts.length && rowStarts[ri + 1][0] < m.index) ri++;
    const a = attrs(m[1]);
    let r, c;
    if (a.r) { const mm = /^([A-Z]+)(\d+)$/.exec(a.r); c = colIndex(mm[1]); r = +mm[2] - 1; }
    else { r = rowStarts[ri] ? rowStarts[ri][1] : lastR; c = r === lastR ? lastC + 1 : 0; }
    lastR = r; lastC = c;
    if (r >= MAXR || c >= MAXC) continue;
    const inner = m[2] || '';
    let v = null, f = null;
    const vm = /<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner);
    const raw = vm ? unesc(vm[1]) : null;
    const fm = /<(?:\w+:)?f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?f>)/.exec(inner);
    if (fm) {
      const fa = attrs(fm[1]);
      let text = fm[2] !== undefined ? unesc(fm[2]) : '';
      if (fa.t === 'shared' && fa.si !== undefined) {
        if (text) shared.set(fa.si, { text, r, c });
        else { const s = shared.get(fa.si); if (s) text = shiftFormula(s.text, r - s.r, c - s.c); }
      }
      if (text && fa.t !== 'dataTable') f = text.replace(/_xlfn\.(_xlws\.)?/g, '').replace(/_xlws\./g, '').replace(/\bANCHORARRAY\(([^)]+)\)/g, '$1');
    }
    switch (a.t) {
      case 's': v = sst[+raw] ?? ''; break;
      case 'str': v = raw ?? ''; break;
      case 'inlineStr': { const t = /<(?:\w+:)?is>([\s\S]*?)<\/(?:\w+:)?is>/.exec(inner); v = t ? [...t[1].matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((x) => unesc(x[1])).join('') : ''; break; }
      case 'b': v = raw === '1' || raw === 'true'; break;
      case 'e': v = { e: ERRS.has(raw) ? raw : '#VALUE!' }; break;
      case 'd': { const d = new Date(raw); v = isNaN(d) ? raw : dateToSerial(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()) + (d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds()) / 86400; break; }
      default: v = raw === null || raw === '' ? null : +raw; if (typeof v === 'number' && isNaN(v)) v = raw;
    }
    const s = a.s ? xfMap[+a.s] || 0 : 0;
    if (v === null && f === null && !s) continue;
    const cell = new Cell(f ? null : v && typeof v === 'object' ? errorFromCode(v.e) : v);
    if (f) cell.f = f;
    cell.s = s;
    sh.put(r, c, cell);
  }
  // After sheetData.
  const tail = tree(dataEnd > 0 ? '<x>' + xml.slice(dataEnd).replace(/<\/(?:\w+:)?worksheet>\s*$/, '') + '</x>' : '<x/>');
  for (const mc of deep(tail, 'mergeCell')) { const g = parseRange(mc.a.ref || ''); if (g && (g.r2 > g.r1 || g.c2 > g.c1)) sh.merges.push(g); }
  const af = deep(tail, 'autoFilter')[0];
  if (af && af.a.ref) { const g = parseRange(af.a.ref); if (g) sh.filter = { ...g, cols: {} }; }
  for (const dv of deep(tail, 'dataValidation')) {
    const ranges = (dv.a.sqref || '').split(/\s+/).map(parseRange).filter(Boolean);
    if (!ranges.length) continue;
    const f1 = textOf(kid(dv, 'formula1')).replace(/_xlfn\./g, ''), f2 = textOf(kid(dv, 'formula2'));
    const type = { list: 'list', whole: 'whole', decimal: 'decimal', date: 'date', time: 'time', textLength: 'length', custom: 'custom' }[dv.a.type];
    if (!type) continue;
    const rule = { ranges, type, op: { between: 'between', notBetween: 'notBetween', equal: 'eq', notEqual: 'ne', greaterThan: 'gt', lessThan: 'lt', greaterThanOrEqual: 'ge', lessThanOrEqual: 'le' }[dv.a.operator || 'between'], allowBlank: dv.a.allowBlank === '1', dropdown: dv.a.showDropDown !== '1', errorStyle: dv.a.errorStyle === 'warning' ? 'warning' : dv.a.errorStyle === 'information' ? 'info' : 'stop', errorTitle: dv.a.errorTitle || '', errorMsg: dv.a.error || '', inputTitle: dv.a.promptTitle || '', inputMsg: dv.a.prompt || '', sheetId: sh.id };
    if (type === 'list') rule.list = /^".*"$/.test(f1) ? f1.slice(1, -1) : '=' + f1;
    else if (type === 'custom') rule.formula = '=' + f1;
    else { rule.a = /^-?[\d.]+$/.test(f1) ? f1 : '=' + f1; rule.b = f2 ? (/^-?[\d.]+$/.test(f2) ? f2 : '=' + f2) : ''; }
    sh.dv.push(rule);
  }
  for (const cf of deep(tail, 'conditionalFormatting')) {
    const ranges = (cf.a.sqref || '').split(/\s+/).map(parseRange).filter(Boolean);
    for (const rule of kids(cf, 'cfRule')) {
      const style = rule.a.dxfId !== undefined ? dxfs[+rule.a.dxfId] || {} : {};
      const fs = kids(rule, 'formula').map((x) => x.text);
      const op = { greaterThan: 'gt', lessThan: 'lt', between: 'between', notBetween: 'notBetween', equal: 'eq', notEqual: 'ne', greaterThanOrEqual: 'ge', lessThanOrEqual: 'le' }[rule.a.operator];
      const t = rule.a.type;
      const num = (s) => (s === undefined ? '' : /^-?[\d.]+$/.test(s) ? s : /^".*"$/.test(s) ? s.slice(1, -1) : '=' + s);
      let out = null;
      if (t === 'cellIs' && op) out = { type: 'cell', op, a: num(fs[0]), b: num(fs[1]), style };
      else if (t === 'expression') out = { type: 'formula', formula: '=' + (fs[0] || 'FALSE'), style };
      else if (t === 'containsText' || t === 'notContainsText' || t === 'beginsWith' || t === 'endsWith') out = { type: 'text', op: { containsText: 'contains', notContainsText: 'notContains', beginsWith: 'begins', endsWith: 'ends' }[t], text: rule.a.text || '', style };
      else if (t === 'duplicateValues' || t === 'uniqueValues') out = { type: t === 'duplicateValues' ? 'dup' : 'unique', style };
      else if (t === 'top10') out = { type: rule.a.bottom === '1' ? 'bottom' : 'top', n: +rule.a.rank || 10, percent: rule.a.percent === '1', style };
      else if (t === 'aboveAverage') out = { type: rule.a.aboveAverage === '0' ? 'below' : 'above', style };
      else if (t === 'containsBlanks' || t === 'notContainsBlanks') out = { type: t === 'containsBlanks' ? 'blank' : 'notBlank', style };
      else if (t === 'containsErrors') out = { type: 'errors', style };
      else if (t === 'timePeriod') out = { type: 'date', period: { today: 'today', yesterday: 'yesterday', tomorrow: 'tomorrow', last7Days: 'last7', thisWeek: 'thisWeek', lastWeek: 'lastWeek', nextWeek: 'nextWeek', thisMonth: 'thisMonth', lastMonth: 'lastMonth', nextMonth: 'nextMonth' }[rule.a.timePeriod] || 'today', style };
      else if (t === 'colorScale') { const cs = kid(rule, 'colorScale'); out = { type: 'scale', colors: kids(cs, 'color').map((c) => colorOf(c.a, THEME) || '#ffffff') }; }
      else if (t === 'dataBar') { const db = kid(rule, 'dataBar'); out = { type: 'bar', color: colorOf(kid(db, 'color')?.a, THEME) || '#638ec6' }; }
      else if (t === 'iconSet') { const is = kid(rule, 'iconSet'); const set = (is && is.a.iconSet) || '3TrafficLights1'; out = { type: 'icons', set: /Arrow/.test(set) ? 'arrows' : /Flag/.test(set) ? 'flags' : /Star/.test(set) ? 'stars' : /Symbol/.test(set) ? 'checks' : 'traffic' }; }
      if (out) { out.ranges = ranges; if (rule.a.stopIfTrue === '1') out.stop = true; sh.cf.push(out); }
    }
  }
  // Notes.
  for (const r of Object.values(sr)) {
    if (r.type === 'comments' && files[r.target]) {
      const t = tree(strFromU8(files[r.target]));
      for (const cm of deep(t, 'comment')) {
        const p = parseRange(cm.a.ref || '');
        if (!p) continue;
        const text = deep(kid(cm, 'text'), 't').map((x) => x.text).join('').replace(/^[^:\n]{1,40}:\n/, '');
        let cell = sh.get(p.r1, p.c1);
        if (!cell) { cell = new Cell(null); sh.put(p.r1, p.c1, cell); }
        cell.n = text.trim();
      }
    }
    if (r.type === 'drawing' && files[r.target]) readCharts(files, r.target, sh);
  }
}

function readCharts(files, path, sh) {
  const dr = rels(files, path);
  const t = tree(strFromU8(files[path]));
  const colX = (c, off) => { let x = 0; for (let i = 0; i < c; i++) x += sh.colWidth(i); return x + off / 9525; };
  const rowY = (r, off) => { let y = 0; for (let i = 0; i < Math.min(r, 100000); i++) y += sh.rowHeight(i); return y + off / 9525; };
  for (const anchor of [...deep(t, 'twoCellAnchor'), ...deep(t, 'oneCellAnchor')]) {
    const chartRef = deep(anchor, 'chart')[0];
    if (!chartRef) continue;
    const rel = dr[chartRef.a.id];
    if (!rel || !files[rel.target]) continue;
    const from = kid(anchor, 'from'), to = kid(anchor, 'to');
    const pos = (n) => ({ c: +textOf(kid(n, 'col')), co: +textOf(kid(n, 'colOff')), r: +textOf(kid(n, 'row')), ro: +textOf(kid(n, 'rowOff')) });
    const a = pos(from);
    const x = colX(a.c, a.co), y = rowY(a.r, a.ro);
    let w = 480, hgt = 300;
    if (to) { const b = pos(to); w = Math.max(160, colX(b.c, b.co) - x); hgt = Math.max(120, rowY(b.r, b.ro) - y); }
    const ext = kid(anchor, 'ext');
    if (!to && ext) { w = +ext.a.cx / 9525; hgt = +ext.a.cy / 9525; }
    try {
      const ct = tree(strFromU8(files[rel.target]));
      const plot = deep(ct, 'plotArea')[0];
      if (!plot) continue;
      const kinds = [['barChart', 'column'], ['bar3DChart', 'column'], ['lineChart', 'line'], ['line3DChart', 'line'], ['areaChart', 'area'], ['pieChart', 'pie'], ['pie3DChart', 'pie'], ['doughnutChart', 'donut'], ['scatterChart', 'scatter']];
      const groups = kinds.map(([k, type]) => [kid(plot, k), type]).filter(([g]) => g);
      if (!groups.length) continue;
      let type = groups[0][1];
      const g0 = groups[0][0];
      if (type === 'column' && kid(g0, 'barDir')?.a.val === 'bar') type = 'bar';
      const grouping = kid(g0, 'grouping')?.a.val;
      const series = [];
      let cats = null;
      for (const [g, gt] of groups) for (const ser of kids(g, 'ser')) {
        const ref = (n) => { const f = deep(n, 'f')[0]; return f ? f.text : null; };
        const val = kid(ser, 'val') || kid(ser, 'yVal');
        const cat = kid(ser, 'cat') || kid(ser, 'xVal');
        if (!cats && cat) cats = ref(cat);
        const tx = kid(ser, 'tx');
        const color = deep(kid(ser, 'spPr'), 'srgbClr')[0]?.a.val;
        series.push({ name: tx ? ref(tx) || textOf(deep(tx, 'v')[0]) : '', ref: val ? ref(val) : null, color: color ? '#' + color.toLowerCase() : undefined, type: groups.length > 1 ? (gt === 'line' ? 'line' : 'column') : undefined });
      }
      if (groups.length > 1) type = 'combo';
      const titleEl = deep(ct, 'title')[0];
      const title = titleEl ? deep(titleEl, 't').map((x) => x.text).join('') : '';
      const legendPos = deep(ct, 'legendPos')[0]?.a.val;
      sh.charts.push({ id: 'c' + Math.random().toString(36).slice(2, 9), type, x, y, w, h: hgt, title, legend: deep(ct, 'legend').length ? { b: 'bottom', t: 'top', r: 'right', l: 'right', tr: 'right' }[legendPos] || 'right' : 'none', stacked: grouping === 'stacked' || grouping === 'percentStacked', grid: true, cats, series: series.filter((s) => s.ref) });
    } catch { /* skip charts that cannot be read */ }
  }
}

// ---- writing ----
function xlsxFormula(f) {
  // Newer functions need the _xlfn. prefix in the file.
  let out = '';
  for (const t of tokenize(f)) {
    if (t.type === 'func' && NEW_SET.has(t.name)) out += '_xlfn.' + t.text.replace(/^_xlfn\./i, '');
    else out += t.text;
  }
  return out;
}
const ref = (r, c) => colName(c) + (r + 1);

export function writeXlsx(book) {
  const files = {};
  const sst = [], sstIndex = new Map();
  const str = (s) => { let i = sstIndex.get(s); if (i === undefined) { i = sst.length; sst.push(s); sstIndex.set(s, i); } return i; };
  // Styles: fonts, fills, borders, numFmts, xfs from the style table.
  const fonts = ['<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>'], fontIdx = new Map([[fonts[0], 0]]);
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'], fillIdx = new Map();
  const borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'], borderIdx = new Map([[borders[0], 0]]);
  const numFmts = [], numIdx = new Map();
  const builtinRev = new Map(Object.entries(BUILTIN).map(([k, v]) => [v, +k]));
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'], xfIdx = new Map([[xfs[0], 0]]);
  const add = (list, idx, x) => { let i = idx.get(x); if (i === undefined) { i = list.length; list.push(x); idx.set(x, i); } return i; };
  const rgb = (c) => 'FF' + hex6(c);
  const dxfs = [];
  const xfOf = new Map();
  const styleXf = (si) => {
    if (!si) return 0;
    if (xfOf.has(si)) return xfOf.get(si);
    const s = book.style(si);
    const font = `<font>${s.b ? '<b/>' : ''}${s.i ? '<i/>' : ''}${s.st ? '<strike/>' : ''}${s.u ? `<u${s.u === 'double' ? ' val="double"' : ''}/>` : ''}<sz val="${s.fs || 11}"/>${s.fc ? `<color rgb="${rgb(s.fc)}"/>` : '<color theme="1"/>'}<name val="${esc(s.ff || 'Calibri')}"/><family val="2"/></font>`;
    const fontId = add(fonts, fontIdx, font);
    const fillId = s.bg ? add(fills, fillIdx, `<fill><patternFill patternType="solid"><fgColor rgb="${rgb(s.bg)}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const side = (k, name) => { if (!s[k]) return `<${name}/>`; const [st, c] = s[k].split(' '); return `<${name} style="${st}"><color rgb="${rgb(c || '#000000')}"/></${name}>`; };
    const borderId = s.bt || s.bb || s.bl || s.br ? add(borders, borderIdx, `<border>${side('bl', 'left')}${side('br', 'right')}${side('bt', 'top')}${side('bb', 'bottom')}<diagonal/></border>`) : 0;
    let numFmtId = 0;
    if (s.nf) { numFmtId = builtinRev.get(s.nf) ?? numIdx.get(s.nf); if (numFmtId === undefined) { numFmtId = 164 + numFmts.length; numFmts.push(s.nf); numIdx.set(s.nf, numFmtId); } }
    const al = s.ha || s.va || s.w || s.rot || s.ind ? `<alignment${s.ha ? ` horizontal="${s.ha}"` : ''}${s.va ? ` vertical="${s.va === 'middle' ? 'center' : s.va}"` : ''}${s.w ? ' wrapText="1"' : ''}${s.rot ? ` textRotation="${s.rot === 255 ? 255 : s.rot < 0 ? 90 - s.rot : s.rot}"` : ''}${s.ind ? ` indent="${s.ind}"` : ''}/>` : '';
    const xf = `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"${numFmtId ? ' applyNumberFormat="1"' : ''}${fontId ? ' applyFont="1"' : ''}${fillId ? ' applyFill="1"' : ''}${borderId ? ' applyBorder="1"' : ''}${al ? ' applyAlignment="1">' + al + '</xf>' : '/>'}`;
    const i = add(xfs, xfIdx, xf);
    xfOf.set(si, i);
    return i;
  };
  const dxf = (st = {}) => {
    const x = `<dxf>${st.b || st.i || st.fc ? `<font>${st.b ? '<b/>' : ''}${st.i ? '<i/>' : ''}${st.fc ? `<color rgb="${rgb(st.fc)}"/>` : ''}</font>` : ''}${st.bg ? `<fill><patternFill patternType="solid"><bgColor rgb="${rgb(st.bg)}"/></patternFill></fill>` : ''}</dxf>`;
    dxfs.push(x);
    return dxfs.length - 1;
  };
  const sheetsXml = [], wbRels = [], ctypes = [], definedNames = [];
  let chartN = 0, drawingN = 0, commentN = 0;
  book.sheets.forEach((sh, si) => {
    const n = si + 1;
    const used = sh.usedSize();
    const rowsXml = [];
    const notes = [];
    const rowSet = new Set();
    sh.rows.forEach((_, r) => rowSet.add(r));
    for (const r of sh.rowH.keys()) rowSet.add(r);
    for (const r of sh.hiddenRows) rowSet.add(r);
    for (const r of sh.filterRows) rowSet.add(r);
    const rowList = [...rowSet].filter((r) => r < MAXR).sort((a, b) => a - b);
    for (const r of rowList) {
      const row = sh.rows[r];
      const cells = [];
      if (row) row.forEach((cell, c) => {
        if (cell.n) notes.push([r, c, cell.n]);
        const s = styleXf(cell.anchor ? 0 : cell.s);
        const sa = s ? ` s="${s}"` : '';
        const v = cell.v;
        let vx = '', t = '';
        if (v === null || v === undefined) vx = '';
        else if (typeof v === 'number') vx = `<v>${Number.isFinite(v) ? v : 0}</v>`;
        else if (typeof v === 'boolean') { t = ' t="b"'; vx = `<v>${v ? 1 : 0}</v>`; }
        else if (isErr(v)) { if (v.code === '#CIRC!') vx = '<v>0</v>'; else { t = ' t="e"'; vx = `<v>${esc(ERRS.has(v.code) ? v.code : '#VALUE!')}</v>`; } }
        else if (typeof v === 'string') { if (cell.f != null && !cell.anchor) { t = ' t="str"'; vx = `<v>${esc(v)}</v>`; } else { t = ' t="s"'; vx = `<v>${str(v)}</v>`; } }
        let fx = '';
        if (cell.f != null && !cell.anchor) {
          const f = esc(xlsxFormula(cell.f));
          fx = cell.spill ? `<f t="array" ref="${ref(r, c)}:${ref(r + cell.spill.rows - 1, c + cell.spill.cols - 1)}">${f}</f>` : `<f>${f}</f>`;
        }
        if (!fx && !vx && !s) return;
        cells.push(`<c r="${ref(r, c)}"${sa}${t}>${fx}${vx}</c>`);
      });
      const ht = sh.rowH.get(r);
      const hidden = sh.hiddenRows.has(r) || sh.filterRows.has(r);
      if (!cells.length && ht === undefined && !hidden) continue;
      rowsXml.push(`<row r="${r + 1}"${ht !== undefined ? ` ht="${(ht * 0.75).toFixed(2)}" customHeight="1"` : ''}${hidden ? ' hidden="1"' : ''}>${cells.join('')}</row>`);
    }
    const cols = [];
    const colSet = new Set([...sh.colW.keys(), ...sh.hiddenCols]);
    for (const c of [...colSet].sort((a, b) => a - b)) {
      const w = sh.colW.get(c) ?? sh.defW;
      cols.push(`<col min="${c + 1}" max="${c + 1}" width="${Math.max(0, (w - 5) / 7).toFixed(2)}" customWidth="1"${sh.hiddenCols.has(c) ? ' hidden="1"' : ''}/>`);
    }
    const fr = sh.frozen;
    const pane = fr.r || fr.c ? `<pane${fr.c ? ` xSplit="${fr.c}"` : ''}${fr.r ? ` ySplit="${fr.r}"` : ''} topLeftCell="${ref(fr.r, fr.c)}" activePane="${fr.r && fr.c ? 'bottomRight' : fr.r ? 'bottomLeft' : 'topRight'}" state="frozen"/>` : '';
    const parts = [];
    parts.push(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`);
    parts.push(`<sheetPr${sh.filter ? ' filterMode="' + (sh.filterRows.size ? 1 : 0) + '"' : ''}>${sh.color ? `<tabColor rgb="${rgb(sh.color)}"/>` : ''}</sheetPr>`);
    parts.push(`<dimension ref="A1${used.rows && used.cols ? ':' + ref(used.rows - 1, used.cols - 1) : ''}"/>`);
    parts.push(`<sheetViews><sheetView workbookViewId="0"${sh.gridlines ? '' : ' showGridLines="0"'}${si === 0 ? ' tabSelected="1"' : ''}>${pane}</sheetView></sheetViews>`);
    parts.push(`<sheetFormatPr defaultRowHeight="${(sh.defH * 0.75).toFixed(2)}"${sh.defW !== 64 ? ` defaultColWidth="${((sh.defW - 5) / 7).toFixed(2)}"` : ''}/>`);
    if (cols.length) parts.push(`<cols>${cols.join('')}</cols>`);
    parts.push(`<sheetData>${rowsXml.join('')}</sheetData>`);
    if (sh.filter) parts.push(`<autoFilter ref="${rangeName(sh.filter.r1, sh.filter.c1, sh.filter.r2, sh.filter.c2)}"/>`);
    if (sh.merges.length) parts.push(`<mergeCells count="${sh.merges.length}">${sh.merges.map((m) => `<mergeCell ref="${ref(m.r1, m.c1)}:${ref(m.r2, m.c2)}"/>`).join('')}</mergeCells>`);
    // Conditional formatting.
    let prio = 1;
    const sq = (rs) => rs.map((g) => rangeName(g.r1, g.c1, Math.min(g.r2, MAXR - 1), Math.min(g.c2, MAXC - 1))).join(' ');
    const fx = (x) => (x === undefined || x === null || x === '' ? '0' : String(x).startsWith('=') ? esc(xlsxFormula(String(x).slice(1))) : /^-?[\d.]+(E[+-]?\d+)?$/i.test(String(x)) ? String(x) : '"' + esc(String(x).replace(/"/g, '""')) + '"');
    for (const rule of sh.cf) {
      const tl = rule.ranges[0] ? ref(rule.ranges[0].r1, rule.ranges[0].c1) : 'A1';
      let x = '';
      const d = () => ` dxfId="${dxf(rule.style)}"`;
      const stop = rule.stop ? ' stopIfTrue="1"' : '';
      switch (rule.type) {
        case 'cell': x = `<cfRule type="cellIs"${d()} priority="${prio++}"${stop} operator="${{ gt: 'greaterThan', lt: 'lessThan', ge: 'greaterThanOrEqual', le: 'lessThanOrEqual', eq: 'equal', ne: 'notEqual', between: 'between', notBetween: 'notBetween' }[rule.op]}"><formula>${fx(rule.a)}</formula>${rule.op.includes('etween') ? `<formula>${fx(rule.b)}</formula>` : ''}</cfRule>`; break;
        case 'formula': x = `<cfRule type="expression"${d()} priority="${prio++}"${stop}><formula>${esc(xlsxFormula(String(rule.formula).replace(/^=/, '')))}</formula></cfRule>`; break;
        case 'text': {
          const t = esc(rule.text || ''), q = String(rule.text || '').replace(/"/g, '""');
          const f = { contains: `NOT(ISERROR(SEARCH("${q}",${tl})))`, notContains: `ISERROR(SEARCH("${q}",${tl}))`, begins: `LEFT(${tl},LEN("${q}"))="${q}"`, ends: `RIGHT(${tl},LEN("${q}"))="${q}"` }[rule.op];
          x = `<cfRule type="${{ contains: 'containsText', notContains: 'notContainsText', begins: 'beginsWith', ends: 'endsWith' }[rule.op]}"${d()} priority="${prio++}" operator="${{ contains: 'containsText', notContains: 'notContains', begins: 'beginsWith', ends: 'endsWith' }[rule.op]}" text="${t}"><formula>${esc(f)}</formula></cfRule>`; break;
        }
        case 'dup': case 'unique': x = `<cfRule type="${rule.type === 'dup' ? 'duplicateValues' : 'uniqueValues'}"${d()} priority="${prio++}"/>`; break;
        case 'top': case 'bottom': x = `<cfRule type="top10"${d()} priority="${prio++}" rank="${rule.n || 10}"${rule.percent ? ' percent="1"' : ''}${rule.type === 'bottom' ? ' bottom="1"' : ''}/>`; break;
        case 'above': case 'below': x = `<cfRule type="aboveAverage"${d()} priority="${prio++}"${rule.type === 'below' ? ' aboveAverage="0"' : ''}/>`; break;
        case 'blank': x = `<cfRule type="containsBlanks"${d()} priority="${prio++}"><formula>LEN(TRIM(${tl}))=0</formula></cfRule>`; break;
        case 'notBlank': x = `<cfRule type="notContainsBlanks"${d()} priority="${prio++}"><formula>LEN(TRIM(${tl}))&gt;0</formula></cfRule>`; break;
        case 'errors': x = `<cfRule type="containsErrors"${d()} priority="${prio++}"><formula>ISERROR(${tl})</formula></cfRule>`; break;
        case 'date': x = `<cfRule type="timePeriod"${d()} priority="${prio++}" timePeriod="${{ today: 'today', yesterday: 'yesterday', tomorrow: 'tomorrow', last7: 'last7Days', thisWeek: 'thisWeek', lastWeek: 'lastWeek', nextWeek: 'nextWeek', thisMonth: 'thisMonth', lastMonth: 'lastMonth', nextMonth: 'nextMonth' }[rule.period] || 'today'}"><formula>FLOOR(${tl},1)=TODAY()</formula></cfRule>`; break;
        case 'scale': { const cs = rule.colors || []; const pts = cs.length === 3 ? '<cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/>' : '<cfvo type="min"/><cfvo type="max"/>'; x = `<cfRule type="colorScale" priority="${prio++}"><colorScale>${pts}${cs.map((c) => `<color rgb="${rgb(c)}"/>`).join('')}</colorScale></cfRule>`; break; }
        case 'bar': x = `<cfRule type="dataBar" priority="${prio++}"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="${rgb(rule.color || '#638ec6')}"/></dataBar></cfRule>`; break;
        case 'icons': x = `<cfRule type="iconSet" priority="${prio++}"><iconSet iconSet="${{ arrows: '3Arrows', traffic: '3TrafficLights1', flags: '3Flags', stars: '3Stars', checks: '3Symbols' }[rule.set] || '3Arrows'}"><cfvo type="percent" val="0"/><cfvo type="percent" val="33"/><cfvo type="percent" val="67"/></iconSet></cfRule>`; break;
      }
      if (x) parts.push(`<conditionalFormatting sqref="${sq(rule.ranges)}">${x}</conditionalFormatting>`);
    }
    if (sh.dv.length) {
      parts.push(`<dataValidations count="${sh.dv.length}">` + sh.dv.map((d) => {
        const type = { list: 'list', whole: 'whole', decimal: 'decimal', date: 'date', time: 'time', length: 'textLength', custom: 'custom' }[d.type];
        const op = { between: 'between', notBetween: 'notBetween', eq: 'equal', ne: 'notEqual', gt: 'greaterThan', lt: 'lessThan', ge: 'greaterThanOrEqual', le: 'lessThanOrEqual' }[d.op || 'between'];
        let f1 = '', f2 = '';
        if (d.type === 'list') f1 = String(d.list || '').startsWith('=') ? esc(String(d.list).slice(1)) : '"' + esc(String(d.list || '').split(/\s*,\s*/).join(',')) + '"';
        else if (d.type === 'custom') f1 = esc(xlsxFormula(String(d.formula || 'TRUE').replace(/^=/, '')));
        else { f1 = fx(d.a); f2 = d.op && d.op.includes('etween') ? fx(d.b) : ''; }
        return `<dataValidation type="${type}"${type !== 'list' && type !== 'custom' ? ` operator="${op}"` : ''}${d.allowBlank !== false ? ' allowBlank="1"' : ''}${d.dropdown === false ? ' showDropDown="1"' : ''} showInputMessage="1" showErrorMessage="1"${d.errorStyle && d.errorStyle !== 'stop' ? ` errorStyle="${d.errorStyle === 'info' ? 'information' : 'warning'}"` : ''}${d.errorTitle ? ` errorTitle="${esc(d.errorTitle)}"` : ''}${d.errorMsg ? ` error="${esc(d.errorMsg)}"` : ''}${d.inputTitle ? ` promptTitle="${esc(d.inputTitle)}"` : ''}${d.inputMsg ? ` prompt="${esc(d.inputMsg)}"` : ''} sqref="${sq(d.ranges)}"><formula1>${f1}</formula1>${f2 ? `<formula2>${f2}</formula2>` : ''}</dataValidation>`;
      }).join('') + '</dataValidations>');
    }
    const P = sh.print || {};
    parts.push(`<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>`);
    if (P.landscape || P.fit === 'width') parts.push(`<pageSetup${P.landscape ? ' orientation="landscape"' : ''}${P.fit === 'width' ? ' fitToHeight="0"' : ''}/>`);
    const srels = [];
    if (sh.charts.length) {
      drawingN++;
      srels.push(`<Relationship Id="rIdDr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${drawingN}.xml"/>`);
      parts.push('<drawing r:id="rIdDr"/>');
      const anchors = [], drels = [];
      sh.charts.forEach((ch, i) => {
        chartN++;
        const at = (px, axis) => { let k = 0, acc = 0; const size = axis === 'c' ? (j) => sh.colWidth(j) : (j) => sh.rowHeight(j); while (acc + size(k) <= px && k < 20000) { acc += size(k); k++; } return [k, Math.round((px - acc) * 9525)]; };
        const [c1, co1] = at(ch.x, 'c'), [r1, ro1] = at(ch.y, 'r'), [c2, co2] = at(ch.x + ch.w, 'c'), [r2, ro2] = at(ch.y + ch.h, 'r');
        anchors.push(`<xdr:twoCellAnchor><xdr:from><xdr:col>${c1}</xdr:col><xdr:colOff>${co1}</xdr:colOff><xdr:row>${r1}</xdr:row><xdr:rowOff>${ro1}</xdr:rowOff></xdr:from><xdr:to><xdr:col>${c2}</xdr:col><xdr:colOff>${co2}</xdr:colOff><xdr:row>${r2}</xdr:row><xdr:rowOff>${ro2}</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Chart ${i + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rIdC${i}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`);
        drels.push(`<Relationship Id="rIdC${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${chartN}.xml"/>`);
        files[`xl/charts/chart${chartN}.xml`] = strToU8(chartXml(ch, sh));
        ctypes.push(`<Override PartName="/xl/charts/chart${chartN}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
      });
      files[`xl/drawings/drawing${drawingN}.xml`] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors.join('')}</xdr:wsDr>`);
      files[`xl/drawings/_rels/drawing${drawingN}.xml.rels`] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${drels.join('')}</Relationships>`);
      ctypes.push(`<Override PartName="/xl/drawings/drawing${drawingN}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
    }
    if (notes.length) {
      commentN++;
      srels.push(`<Relationship Id="rIdCm" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments${commentN}.xml"/>`);
      srels.push(`<Relationship Id="rIdVml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing" Target="../drawings/vmlDrawing${commentN}.vml"/>`);
      parts.push('<legacyDrawing r:id="rIdVml"/>');
      files[`xl/comments${commentN}.xml`] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author>Sheets</author></authors><commentList>${notes.map(([r, c, t]) => `<comment ref="${ref(r, c)}" authorId="0"><text><t xml:space="preserve">${esc(t)}</t></text></comment>`).join('')}</commentList></comments>`);
      files[`xl/drawings/vmlDrawing${commentN}.vml`] = strToU8(`<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="${commentN}"/></o:shapelayout><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>${notes.map(([r, c], i) => `<v:shape id="_x0000_s${commentN * 1024 + i + 1}" type="#_x0000_t202" style="position:absolute;margin-left:80pt;margin-top:2pt;width:120pt;height:60pt;z-index:${i + 1};visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto"><v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/><v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox><x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>${c + 1}, 15, ${r}, 2, ${c + 3}, 15, ${r + 4}, 4</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>${r}</x:Row><x:Column>${c}</x:Column></x:ClientData></v:shape>`).join('')}</xml>`);
      ctypes.push(`<Override PartName="/xl/comments${commentN}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml"/>`);
    }
    parts.push('</worksheet>');
    files[`xl/worksheets/sheet${n}.xml`] = strToU8(parts.join(''));
    if (srels.length) files[`xl/worksheets/_rels/sheet${n}.xml.rels`] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${srels.join('')}</Relationships>`);
    sheetsXml.push(`<sheet name="${esc(sh.name)}" sheetId="${n}"${sh.hidden ? ' state="hidden"' : ''} r:id="rId${n}"/>`);
    wbRels.push(`<Relationship Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n}.xml"/>`);
    ctypes.push(`<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    const q = "'" + sh.name.replace(/'/g, "''") + "'";
    if (P.area) definedNames.push(`<definedName name="_xlnm.Print_Area" localSheetId="${si}">${esc(q)}!$${colName(P.area.c1)}$${P.area.r1 + 1}:$${colName(P.area.c2)}$${P.area.r2 + 1}</definedName>`);
    if (P.repeatRows) definedNames.push(`<definedName name="_xlnm.Print_Titles" localSheetId="${si}">${esc(q)}!$1:$${P.repeatRows}</definedName>`);
    if (sh.filter) definedNames.push(`<definedName name="_xlnm._FilterDatabase" localSheetId="${si}" hidden="1">${esc(q)}!$${colName(sh.filter.c1)}$${sh.filter.r1 + 1}:$${colName(sh.filter.c2)}$${sh.filter.r2 + 1}</definedName>`);
  });
  for (const nm of book.names.values()) {
    const local = nm.sheetId ? book.sheets.findIndex((s) => s.id === nm.sheetId) : -1;
    definedNames.push(`<definedName name="${esc(nm.name)}"${local >= 0 ? ` localSheetId="${local}"` : ''}>${esc(xlsxFormula(nm.text))}</definedName>`);
  }
  const firstVisible = Math.max(0, book.sheets.findIndex((s) => !s.hidden));
  files['xl/workbook.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr/><bookViews><workbookView activeTab="${firstVisible}"/></bookViews><sheets>${sheetsXml.join('')}</sheets>${definedNames.length ? `<definedNames>${definedNames.join('')}</definedNames>` : ''}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`);
  const n = book.sheets.length;
  wbRels.push(`<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`);
  wbRels.push(`<Relationship Id="rId${n + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`);
  files['xl/_rels/workbook.xml.rels'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wbRels.join('')}</Relationships>`);
  files['xl/styles.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${numFmts.length ? `<numFmts count="${numFmts.length}">${numFmts.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(f)}"/>`).join('')}</numFmts>` : ''}<fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>${dxfs.length ? `<dxfs count="${dxfs.length}">${dxfs.join('')}</dxfs>` : '<dxfs count="0"/>'}</styleSheet>`);
  files['xl/sharedStrings.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sst.length}" uniqueCount="${sst.length}">${sst.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`);
  files['_rels/.rels'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`);
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  files['docProps/core.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>Sheets</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`);
  files['docProps/app.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Sheets for UC-1</Application></Properties>`);
  files['[Content_Types].xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>${ctypes.join('')}</Types>`);
  return zipSync(files, { level: 6 });
}

function chartXml(ch, sh) {
  const isPie = ch.type === 'pie' || ch.type === 'donut';
  const ser = (s, i, type) => {
    const color = (s.color || ['0A84FF', '34C759', 'FF9F0A', 'FF375F', 'AF52DE', '5AC8FA'][i % 6]).replace('#', '').toUpperCase();
    const fill = type === 'line' || type === 'scatter' ? `<c:spPr><a:ln w="28575"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:ln></c:spPr>` : isPie ? '' : `<c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr>`;
    const tx = s.name ? (/!/.test(s.name) ? `<c:tx><c:strRef><c:f>${esc(s.name.replace(/^=/, ''))}</c:f></c:strRef></c:tx>` : `<c:tx><c:v>${esc(s.name)}</c:v></c:tx>`) : '';
    const cat = ch.cats ? (type === 'scatter' ? `<c:xVal><c:numRef><c:f>${esc(ch.cats)}</c:f></c:numRef></c:xVal>` : `<c:cat><c:strRef><c:f>${esc(ch.cats)}</c:f></c:strRef></c:cat>`) : '';
    const val = type === 'scatter' ? `<c:yVal><c:numRef><c:f>${esc(s.ref)}</c:f></c:numRef></c:yVal>` : `<c:val><c:numRef><c:f>${esc(s.ref)}</c:f></c:numRef></c:val>`;
    return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${tx}${fill}${type === 'line' ? '<c:marker><c:symbol val="circle"/></c:marker>' : ''}${type === 'scatter' ? '<c:marker><c:symbol val="circle"/></c:marker>' : ''}${cat}${val}${type === 'line' ? '<c:smooth val="0"/>' : ''}</c:ser>`;
  };
  const axes = '<c:axId val="111"/><c:axId val="222"/>';
  const grouping = ch.stacked ? 'stacked' : 'clustered';
  let plot = '';
  const series = ch.series.filter((s) => s.ref);
  const group = (type, list, offset = 0) => {
    const xs = list.map((s, i) => ser(s, i + offset, type)).join('');
    switch (type) {
      case 'column': case 'bar': return `<c:barChart><c:barDir val="${type === 'bar' ? 'bar' : 'col'}"/><c:grouping val="${grouping}"/><c:varyColors val="0"/>${xs}<c:gapWidth val="80"/>${ch.stacked ? '<c:overlap val="100"/>' : ''}${axes}</c:barChart>`;
      case 'line': return `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${xs}<c:marker val="1"/>${axes}</c:lineChart>`;
      case 'area': return `<c:areaChart><c:grouping val="${ch.stacked ? 'stacked' : 'standard'}"/><c:varyColors val="0"/>${xs}${axes}</c:areaChart>`;
      case 'scatter': return `<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>${xs.replace(/<c:ser>/g, '<c:ser>')}${axes}</c:scatterChart>`;
      case 'pie': return `<c:pieChart><c:varyColors val="1"/>${xs}<c:firstSliceAng val="0"/></c:pieChart>`;
      case 'donut': return `<c:doughnutChart><c:varyColors val="1"/>${xs}<c:firstSliceAng val="0"/><c:holeSize val="58"/></c:doughnutChart>`;
    }
    return '';
  };
  if (ch.type === 'combo') {
    const bars = series.filter((s, i) => (s.type || (i === 0 ? 'column' : 'line')) === 'column');
    const lines = series.filter((s) => !bars.includes(s));
    plot = group('column', bars) + group('line', lines, bars.length);
  } else plot = group(ch.type, isPie ? series.slice(0, 1) : series);
  const axXml = isPie ? '' : ch.type === 'scatter'
    ? `<c:valAx><c:axId val="111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="222"/></c:valAx><c:valAx><c:axId val="222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/><c:crossAx val="111"/></c:valAx>`
    : `<c:catAx><c:axId val="111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${ch.type === 'bar' ? 'l' : 'b'}"/>${ch.xTitle ? titleXml(ch.xTitle) : ''}<c:crossAx val="222"/></c:catAx><c:valAx><c:axId val="222"/><c:scaling><c:orientation val="minMax"/>${ch.yMax != null && ch.yMax !== '' ? `<c:max val="${+ch.yMax}"/>` : ''}${ch.yMin != null && ch.yMin !== '' ? `<c:min val="${+ch.yMin}"/>` : ''}</c:scaling><c:delete val="0"/><c:axPos val="${ch.type === 'bar' ? 'b' : 'l'}"/>${ch.grid !== false ? '<c:majorGridlines/>' : ''}${ch.yTitle ? titleXml(ch.yTitle) : ''}<c:crossAx val="111"/></c:valAx>`;
  const legend = ch.legend === 'none' ? '' : `<c:legend><c:legendPos val="${{ bottom: 'b', top: 't', right: 'r' }[ch.legend || 'bottom'] || 'b'}"/><c:overlay val="0"/></c:legend>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:chart>${ch.title ? titleXml(ch.title) + '<c:autoTitleDeleted val="0"/>' : '<c:autoTitleDeleted val="1"/>'}<c:plotArea><c:layout/>${plot}${axXml}</c:plotArea>${legend}<c:plotVisOnly val="1"/></c:chart></c:chartSpace>`;
}
function titleXml(t) { return `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${esc(t)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`; }

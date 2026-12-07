// Data tools and dialogs: sort, filter, find and replace, conditional
// formatting, validation, duplicates, text to columns, pivot tables, notes,
// names, versions, tables, paste special, import, export and print.
import { h, dialog, menu, menuAt, popover, closePopover, toast, confirmDialog, promptDialog, pickFile, download, keyLabel, colorGrid } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { snap, Book, sheetJSON } from '../engine/book.js';
import { MAXR, MAXC, colName, rangeName, cellName, parseRange, quoteSheet, compare, typeRank, isErr, toStr, parseNumberText } from '../engine/core.js';
import { shiftFormula, tokenize, parse } from '../engine/parser.js';
import { FUNCS } from '../engine/eval.js';
import { display } from '../grid/grid.js';
import { CF_PRESETS } from '../grid/cf.js';
import { criteria } from '../engine/criteria.js';
import { DOCS, CATEGORIES, docFor } from './fndocs.js';
import { api } from '../api.js';
import { parseCSV, toCSV, decodeText } from '../io/csv.js';
import { escapeHTML } from './clipboard.js';
import { formatText } from '../engine/numfmt.js';

const field = (label, ctrl, hint) => h('label.field', h('span.field-label', label), ctrl, hint ? h('span.field-hint', hint) : null);
const select = (opts, value, attrs = {}) => h('select', attrs, opts.map(([v, n]) => h('option', { value: v, selected: v === value }, n)));
const colLabel = (ed, c, r0, header) => { if (header) { const v = ed.sheet.get(r0, c)?.v; if (v !== null && v !== undefined && v !== '') return `${colName(c)}: ${toStr(v)}`; } return 'Column ' + colName(c); };
const hasHeader = (ed, rg) => {
  const sh = ed.sheet;
  if (rg.r1 === rg.r2) return false;
  let text = 0, nums = 0;
  for (let c = rg.c1; c <= rg.c2; c++) { const a = sh.get(rg.r1, c)?.v, b = sh.get(rg.r1 + 1, c)?.v; if (typeof a === 'string' && typeof b !== 'string' && b != null) text++; if (typeof a === 'string') nums++; }
  return text > 0 || (nums === rg.c2 - rg.c1 + 1 && !!ed.book.style(sh.get(rg.r1, rg.c1)?.s || 0).b);
};
function sortRegion(ed, whole) {
  let rg = ed.range;
  if (whole || (rg.r1 === rg.r2 && rg.c1 === rg.c2)) rg = ed.currentRegion();
  return ed.clipped(rg);
}

// ---- sorting ----
export function sortRange(ed, rg, keys, header) {
  const sh = ed.sheet, book = ed.book;
  const r0 = header ? rg.r1 + 1 : rg.r1;
  if (r0 > rg.r2) return;
  const n = rg.r2 - r0 + 1;
  const vals = keys.map((k) => { const a = new Array(n); for (let i = 0; i < n; i++) { const c = sh.get(r0 + i, k.c); a[i] = c ? c.v : null; } return a; });
  const perm = Array.from({ length: n }, (_, i) => i);
  perm.sort((p, q) => {
    for (let k = 0; k < keys.length; k++) {
      const a = vals[k][p], b = vals[k][q];
      // Blanks always last, like Excel.
      if (a === null || a === '') { if (b === null || b === '') continue; return 1; }
      if (b === null || b === '') return -1;
      let c = isErr(a) || isErr(b) ? (isErr(a) ? 1 : 0) - (isErr(b) ? 1 : 0) : compare(a, b);
      if (keys[k].caseSensitive && typeof a === 'string' && typeof b === 'string' && !c) c = a < b ? -1 : a > b ? 1 : 0;
      if (c) return c * keys[k].dir;
    }
    return p - q;
  });
  if (perm.every((x, i) => x === i)) return;
  ed.tx('Sort', () => {
    const whole = rg.c1 === 0 && rg.c2 >= sh.usedSize().cols - 1 && false;
    book.permuteRows(sh, r0, rg.c1, rg.c2, perm);
    // Moved formulas keep pointing at their own row, as in Excel.
    for (let i = 0; i < n; i++) {
      if (perm[i] === i) continue;
      const d = i - perm[i];
      sh.each(r0 + i, rg.c1, r0 + i, rg.c2, (cell, r, c) => {
        if (cell.f != null && !cell.anchor) { const f = shiftFormula(cell.f, d, 0); if (f !== cell.f) book.setCell(sh, r, c, { ...snap(cell), f }); }
      });
    }
  });
}
export function quickSort(ed, dir, whole = false) {
  const rg = sortRegion(ed, true);
  sortRange(ed, rg, [{ c: ed.sel.c, dir }], hasHeader(ed, rg));
}
export function sortDialog(ed) {
  const rg = sortRegion(ed, false);
  let header = hasHeader(ed, rg);
  const levels = h('div.sort-levels');
  const cols = () => { const o = []; for (let c = rg.c1; c <= rg.c2; c++) o.push([String(c), colLabel(ed, c, rg.r1, header)]); return o; };
  const addLevel = (c = ed.sel.c, dir = 1) => {
    const row = h('div.sort-level', select(cols(), String(c), { 'aria-label': 'Column' }), select([['1', 'A to Z, smallest first'], ['-1', 'Z to A, largest first']], String(dir), { 'aria-label': 'Order' }),
      h('button.tb', { type: 'button', 'aria-label': 'Remove level', on: { click: () => row.remove() } }, icon('minus', 16)));
    levels.append(row);
  };
  addLevel();
  const head = h('input', { type: 'checkbox', checked: header, on: { change: (e) => { header = e.target.checked; for (const s of levels.querySelectorAll('select:first-child')) { const v = s.value; s.replaceChildren(...cols().map(([a, n]) => h('option', { value: a, selected: a === v }, n))); } } } });
  const cs = h('input', { type: 'checkbox' });
  dialog({
    title: 'Sort ' + rangeName(rg.r1, rg.c1, rg.r2, rg.c2), width: 520,
    body: [levels, h('button.quiet.small-btn', { type: 'button', on: { click: () => addLevel(rg.c1) } }, icon('plus', 14), 'Add level'), h('label.inline', head, 'The first row has headers'), h('label.inline', cs, 'Match case')],
    actions: [{ label: 'Cancel' }, { label: 'Sort', primary: true, action: () => {
      const keys = [...levels.children].map((row) => { const [a, b] = row.querySelectorAll('select'); return { c: +a.value, dir: +b.value, caseSensitive: cs.checked }; });
      sortRange(ed, rg, keys, header);
    } }],
  });
}

// ---- filter ----
export function toggleFilter(ed) {
  const sh = ed.sheet;
  if (sh.filter) { ed.tx('Remove filter', () => { ed.book.setProp(sh, 'filter', null); ed.book.setProp(sh, 'filterRows', []); }); return; }
  let rg = ed.range;
  if (rg.r1 === rg.r2) rg = ed.currentRegion();
  rg = ed.clipped(rg);
  if (rg.r1 === rg.r2) rg = { ...rg, r2: Math.max(rg.r2, sh.usedSize().rows - 1) };
  ed.tx('Filter', () => ed.book.setProp(sh, 'filter', { r1: rg.r1, c1: rg.c1, r2: rg.r2, c2: rg.c2, cols: {} }));
}
function applyFilter(ed, f) {
  const sh = ed.sheet;
  // Grow the range down to the data.
  let r2 = f.r2;
  while (r2 + 1 < MAXR && [...Array(f.c2 - f.c1 + 1).keys()].some((k) => { const c = sh.get(r2 + 1, f.c1 + k); return c && c.v !== null; })) r2++;
  f = { ...f, r2 };
  const hidden = [];
  const tests = Object.entries(f.cols || {}).map(([k, spec]) => [f.c1 + +k, spec]);
  for (let r = f.r1 + 1; r <= f.r2; r++) {
    for (const [c, spec] of tests) {
      const cell = sh.get(r, c);
      const v = cell ? cell.v : null;
      const text = cell ? display(ed.book, cell).text : '';
      let ok = true;
      if (spec.values) ok = spec.values.includes(text);
      if (ok && spec.cond) ok = condTest(spec.cond, v, text);
      if (!ok) { hidden.push(r); break; }
    }
  }
  ed.tx('Filter', () => { ed.book.setProp(sh, 'filter', f); ed.book.setProp(sh, 'filterRows', hidden); });
}
function condTest(cond, v, text) {
  const a = cond.a ?? '', num = parseNumberText(String(a));
  switch (cond.op) {
    case 'contains': return text.toLowerCase().includes(String(a).toLowerCase());
    case 'notContains': return !text.toLowerCase().includes(String(a).toLowerCase());
    case 'begins': return text.toLowerCase().startsWith(String(a).toLowerCase());
    case 'ends': return text.toLowerCase().endsWith(String(a).toLowerCase());
    case 'eq': return num && typeof v === 'number' ? v === num.v : text.toLowerCase() === String(a).toLowerCase();
    case 'ne': return !(num && typeof v === 'number' ? v === num.v : text.toLowerCase() === String(a).toLowerCase());
    case 'gt': return typeof v === 'number' && num && v > num.v;
    case 'ge': return typeof v === 'number' && num && v >= num.v;
    case 'lt': return typeof v === 'number' && num && v < num.v;
    case 'le': return typeof v === 'number' && num && v <= num.v;
    case 'between': { const b = parseNumberText(String(cond.b ?? '')); return typeof v === 'number' && num && b && v >= num.v && v <= b.v; }
    case 'blank': return v === null || v === '';
    case 'notBlank': return v !== null && v !== '';
  }
  return true;
}
export function filterMenu(ed, c) {
  const sh = ed.sheet, f = sh.filter;
  if (!f) return;
  const k = c - f.c1;
  const spec = (f.cols || {})[k] || {};
  // Values seen in this column (ignoring other columns' filters).
  const counts = new Map();
  for (let r = f.r1 + 1; r <= Math.max(f.r2, sh.usedSize().rows - 1); r++) {
    const cell = sh.get(r, c);
    const t = cell ? display(ed.book, cell).text : '';
    counts.set(t, (counts.get(t) || 0) + 1);
    if (counts.size > 10000) break;
  }
  const values = [...counts.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : compare(parseNumberText(a)?.v ?? a, parseNumberText(b)?.v ?? b)));
  const checked = new Set(spec.values || values);
  const list = h('div.filter-list', { role: 'group', 'aria-label': 'Values' });
  const search = h('input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search values' });
  const all = h('input', { type: 'checkbox', checked: checked.size === values.length });
  const draw = () => {
    const q = search.value.toLowerCase();
    list.replaceChildren(...values.filter((v) => !q || v.toLowerCase().includes(q)).slice(0, 1000).map((v) => {
      const cb = h('input', { type: 'checkbox', checked: checked.has(v), on: { change: (e) => { if (e.target.checked) checked.add(v); else checked.delete(v); all.checked = checked.size === values.length; } } });
      return h('label.filter-item', cb, h('span', v === '' ? '(Blanks)' : v), h('span.muted', String(counts.get(v))));
    }));
  };
  all.addEventListener('change', () => { if (all.checked) values.forEach((v) => checked.add(v)); else checked.clear(); draw(); });
  search.addEventListener('input', draw);
  draw();
  const condOp = select([['', 'No condition'], ['contains', 'Text contains'], ['notContains', 'Text does not contain'], ['begins', 'Text begins with'], ['ends', 'Text ends with'], ['eq', 'Is equal to'], ['ne', 'Is not equal to'], ['gt', 'Greater than'], ['ge', 'Greater than or equal to'], ['lt', 'Less than'], ['le', 'Less than or equal to'], ['between', 'Between'], ['blank', 'Is empty'], ['notBlank', 'Is not empty']], spec.cond?.op || '', { 'aria-label': 'Condition' });
  const condA = h('input', { value: spec.cond?.a ?? '', 'aria-label': 'Value', placeholder: 'Value' });
  const condB = h('input', { value: spec.cond?.b ?? '', 'aria-label': 'Second value', placeholder: 'And' });
  const apply = () => {
    const cols = { ...(f.cols || {}) };
    const ns = {};
    if (checked.size !== values.length) ns.values = [...checked];
    if (condOp.value) ns.cond = { op: condOp.value, a: condA.value, b: condB.value };
    if (ns.values || ns.cond) cols[k] = ns; else delete cols[k];
    closePopover();
    applyFilter(ed, { ...f, cols });
  };
  const rc = ed.grid.cellRect(f.r1, c), hr = ed.gridHost.getBoundingClientRect();
  const anchor = { left: hr.left + rc.x, right: hr.left + rc.x + rc.w, top: hr.top + rc.y, bottom: hr.top + rc.y + rc.h, width: rc.w, height: rc.h };
  popover(anchor, h('div.filter-pop',
    h('div.seg-row', h('button.quiet.small-btn', { type: 'button', on: { click: () => { closePopover(); sortRange(ed, { r1: f.r1, c1: f.c1, r2: Math.max(f.r2, sh.usedSize().rows - 1), c2: f.c2 }, [{ c, dir: 1 }], true); } } }, 'Sort A to Z'), h('button.quiet.small-btn', { type: 'button', on: { click: () => { closePopover(); sortRange(ed, { r1: f.r1, c1: f.c1, r2: Math.max(f.r2, sh.usedSize().rows - 1), c2: f.c2 }, [{ c, dir: -1 }], true); } } }, 'Sort Z to A')),
    h('details', { open: !!spec.cond }, h('summary', 'Filter by condition'), condOp, h('div.seg-row', condA, condB)),
    search, h('label.filter-item.all', all, h('span', 'Select all')), list,
    h('div.pop-actions', h('button.quiet', { type: 'button', on: { click: () => { const cols = { ...(f.cols || {}) }; delete cols[k]; closePopover(); applyFilter(ed, { ...f, cols }); } } }, 'Clear'), h('button', { type: 'button', on: { click: apply } }, 'Apply'))), { align: 'left', label: 'Filter column ' + colName(c) });
}
export function filterByValue(ed) {
  const sh = ed.sheet, cell = sh.get(ed.sel.r, ed.sel.c);
  const text = cell ? display(ed.book, cell).text : '';
  if (!sh.filter) toggleFilter(ed);
  const f = sh.filter;
  if (!f || ed.sel.c < f.c1 || ed.sel.c > f.c2) return;
  applyFilter(ed, { ...f, cols: { ...(f.cols || {}), [ed.sel.c - f.c1]: { values: [text] } } });
}

// ---- find and replace ----
let findState = { q: '', rep: '', mc: false, whole: false, re: false, inF: true, all: false };
export function find(ed, replace) {
  const q = h('input', { value: findState.q, 'aria-label': 'Find', placeholder: 'Find' });
  const rep = h('input', { value: findState.rep, 'aria-label': 'Replace with', placeholder: 'Replace with' });
  const opt = (label, key) => h('label.inline', h('input', { type: 'checkbox', checked: findState[key], on: { change: (e) => { findState[key] = e.target.checked; } } }), label);
  const result = h('p.find-result.muted.small', { role: 'status' });
  const make = () => {
    findState.q = q.value; findState.rep = rep.value;
    if (!q.value) return null;
    try {
      const src = findState.re ? q.value : q.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(findState.whole ? '^(?:' + src + ')$' : src, findState.mc ? 'g' : 'gi');
    } catch { result.textContent = 'That regular expression is not valid.'; return null; }
  };
  const textOf = (cell) => (findState.inF && cell.f != null && !cell.anchor ? '=' + cell.f : display(ed.book, cell).text);
  const sheets = () => (findState.all ? ed.book.sheets : [ed.sheet]);
  const matches = (re) => {
    const out = [];
    for (const sh of sheets()) sh.each(0, 0, MAXR, MAXC, (cell, r, c) => { if (cell.anchor && findState.inF) return; re.lastIndex = 0; if (re.test(textOf(cell))) out.push([sh, r, c]); if (out.length > 100000) return false; });
    return out;
  };
  const next = () => {
    const re = make(); if (!re) return;
    const list = matches(re);
    if (!list.length) { result.textContent = 'Nothing found.'; return; }
    const cur = list.findIndex(([sh, r, c]) => (sh === ed.sheet ? 0 : 1) * 0 + (ed.book.sheets.indexOf(sh) > ed.book.sheets.indexOf(ed.sheet) || (sh === ed.sheet && (r > ed.sel.r || (r === ed.sel.r && c > ed.sel.c)))));
    const [sh, r, c] = list[cur >= 0 ? cur : 0];
    if (sh !== ed.sheet) ed.showSheet(sh);
    ed.select(r, c); ed.grid.scrollTo(r, c);
    result.textContent = `${list.length} match${list.length === 1 ? '' : 'es'}.`;
  };
  const replaceIn = (cell, re) => {
    re.lastIndex = 0;
    const src = textOf(cell);
    const out = src.replace(re, findState.re ? rep.value : rep.value.replace(/\$/g, '$$$$'));
    return out === src ? null : out;
  };
  const replaceOne = () => {
    const re = make(); if (!re) return;
    const cell = ed.sheet.get(ed.sel.r, ed.sel.c);
    if (cell) { const t = replaceIn(cell, re); if (t !== null) ed.enter(ed.sheet, ed.sel.r, ed.sel.c, t); }
    next();
  };
  const replaceAll = () => {
    const re = make(); if (!re) return;
    const list = matches(re);
    let n = 0;
    ed.tx('Replace all', () => {
      for (const [sh, r, c] of list) {
        const cell = sh.get(r, c);
        const t = replaceIn(cell, re);
        if (t === null) continue;
        const e = Book.entry(t);
        ed.book.setCell(sh, r, c, { ...snap(cell), v: e.f != null ? null : e.v, f: e.f ?? null });
        n++;
      }
    });
    result.textContent = `Replaced ${n} cell${n === 1 ? '' : 's'}.`;
  };
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); next(); } });
  dialog({
    title: replace ? 'Find and replace' : 'Find', width: 460,
    body: [q, replace ? rep : null, h('div.opts', opt('Match case', 'mc'), opt('Whole cell', 'whole'), opt('Regular expression', 're'), opt('Look in formulas', 'inF'), opt('All sheets', 'all')), result,
      !replace ? h('button.link-btn', { type: 'button', on: { click: () => { closeAll(); find(ed, true); } } }, 'Replace…') : null],
    actions: [{ label: 'Close' }, ...(replace ? [{ label: 'Replace all', action: () => { replaceAll(); return false; } }, { label: 'Replace', action: () => { replaceOne(); return false; } }] : []), { label: 'Find next', primary: true, action: () => { next(); return false; } }],
  });
  function closeAll() { document.querySelector('.sheet-back')?.remove(); }
}

// ---- conditional formatting ----
const CF_TYPES = [
  ['cell:gt', 'Greater than'], ['cell:lt', 'Less than'], ['cell:between', 'Between'], ['cell:eq', 'Equal to'], ['cell:ne', 'Not equal to'],
  ['text:contains', 'Text contains'], ['text:notContains', 'Text does not contain'], ['text:begins', 'Text begins with'], ['text:ends', 'Text ends with'],
  ['date', 'A date occurring…'], ['dup', 'Duplicate values'], ['unique', 'Unique values'], ['top', 'Top 10 items'], ['bottom', 'Bottom 10 items'], ['above', 'Above average'], ['below', 'Below average'],
  ['blank', 'Blank'], ['notBlank', 'Not blank'], ['errors', 'Errors'], ['formula', 'Custom formula is…'],
  ['scale', 'Colour scale'], ['bar', 'Data bar'], ['icons', 'Icon set'],
];
export function condFormat(ed) {
  const sh = ed.sheet;
  const rg = ed.clipped(ed.range);
  const typeSel = select(CF_TYPES, 'cell:gt', { 'aria-label': 'Rule' });
  const a = h('input', { 'aria-label': 'Value', placeholder: 'Value or =formula' });
  const b = h('input', { 'aria-label': 'Second value', placeholder: 'And' });
  const period = select([['today', 'Today'], ['yesterday', 'Yesterday'], ['tomorrow', 'Tomorrow'], ['last7', 'In the last 7 days'], ['thisWeek', 'This week'], ['lastWeek', 'Last week'], ['nextWeek', 'Next week'], ['thisMonth', 'This month'], ['lastMonth', 'Last month'], ['nextMonth', 'Next month']], 'today');
  const nIn = h('input', { type: 'number', value: 10, min: 1, 'aria-label': 'How many' });
  const pct = h('input', { type: 'checkbox' });
  const preset = select([['red', 'Light red fill, dark red text'], ['yellow', 'Yellow fill, dark yellow text'], ['green', 'Green fill, dark green text'], ['redText', 'Red text'], ['redFill', 'Light red fill'], ['bold', 'Bold'], ['custom', 'Custom…']], 'red', { 'aria-label': 'Format' });
  let custom = { bg: '#cfe2f3' };
  const customRow = h('div.seg-row', { hidden: true },
    h('label.inline', 'Fill', h('input', { type: 'color', value: '#cfe2f3', on: { input: (e) => { custom.bg = e.target.value; } } })),
    h('label.inline', 'Text', h('input', { type: 'color', value: '#000000', on: { input: (e) => { custom.fc = e.target.value; } } })),
    h('label.inline', h('input', { type: 'checkbox', on: { change: (e) => { custom.b = e.target.checked || undefined; } } }), 'Bold'));
  preset.addEventListener('change', () => { customRow.hidden = preset.value !== 'custom'; });
  const scaleSel = select([['g-y-r', 'Green – yellow – red'], ['r-y-g', 'Red – yellow – green'], ['w-g', 'White – green'], ['w-r', 'White – red'], ['b-w-r', 'Blue – white – red']], 'g-y-r');
  const barColor = h('input', { type: 'color', value: '#638ec6', 'aria-label': 'Bar colour' });
  const iconSel = select([['arrows', 'Arrows'], ['traffic', 'Traffic lights'], ['flags', 'Flags'], ['stars', 'Stars'], ['checks', 'Checks and crosses']], 'arrows');
  const ranges = h('input.mono', { value: rangeName(rg.r1, rg.c1, rg.r2, rg.c2), 'aria-label': 'Apply to range' });
  const fields = h('div.cf-fields');
  const refresh = () => {
    const t = typeSel.value;
    const kids = [];
    if (t.startsWith('cell:')) kids.push(a, t === 'cell:between' ? b : null);
    else if (t.startsWith('text:')) kids.push(a);
    else if (t === 'date') kids.push(period);
    else if (t === 'top' || t === 'bottom') kids.push(h('div.seg-row', nIn, h('label.inline', pct, 'Percent')));
    else if (t === 'formula') { a.placeholder = '=$C2>100'; kids.push(a); }
    if (t === 'scale') kids.push(field('Colours', scaleSel));
    else if (t === 'bar') kids.push(field('Colour', barColor));
    else if (t === 'icons') kids.push(field('Icons', iconSel));
    else kids.push(field('Format with', preset), customRow);
    fields.replaceChildren(...kids.filter(Boolean));
  };
  typeSel.addEventListener('change', refresh);
  refresh();
  const existing = h('div.cf-list');
  const drawExisting = () => existing.replaceChildren(...(sh.cf.length ? sh.cf.map((rule, i) => h('div.cf-item',
    h('span.cf-swatch', { style: { background: rule.style?.bg || (rule.type === 'scale' ? 'linear-gradient(90deg,#63be7b,#ffeb84,#f8696b)' : rule.type === 'bar' ? rule.color : '#eee'), color: rule.style?.fc || '' } }, 'Aa'),
    h('span.cf-desc', describe(rule)), h('span.muted.small', rule.ranges.map((g) => rangeName(g.r1, g.c1, g.r2, g.c2)).join(', ')),
    h('button.tb', { type: 'button', 'aria-label': 'Delete rule', 'data-tip': 'Delete rule', on: { click: () => { ed.tx('Delete rule', () => ed.book.setProp(sh, 'cf', sh.cf.filter((_, j) => j !== i))); drawExisting(); } } }, icon('trash', 15)))) : [h('p.muted.small', 'No rules on this sheet yet.')]));
  drawExisting();
  dialog({
    title: 'Conditional formatting', width: 520,
    body: [h('h3.dlg-sub', 'New rule'), field('Apply to', ranges), field('Format cells if', typeSel), fields, h('h3.dlg-sub', 'Rules on this sheet'), existing],
    actions: [{ label: 'Done' }, { label: 'Add rule', primary: true, action: () => {
      const g = ranges.value.split(',').map((s) => parseRange(s)).filter(Boolean);
      if (!g.length) { toast('Type a range such as B2:B20.', 'warn'); return false; }
      const t = typeSel.value;
      const rule = { ranges: g };
      if (t.includes(':')) { const [ty, op] = t.split(':'); rule.type = ty; rule.op = op; if (ty === 'cell') { rule.a = a.value; rule.b = b.value; } else rule.text = a.value; }
      else rule.type = t;
      if (t === 'date') rule.period = period.value;
      if (t === 'top' || t === 'bottom') { rule.n = +nIn.value || 10; rule.percent = pct.checked; }
      if (t === 'formula') { rule.formula = a.value.startsWith('=') ? a.value : '=' + a.value; try { parse(rule.formula.slice(1)); } catch { toast('That formula has a problem.', 'warn'); return false; } }
      if (t === 'scale') rule.colors = { 'g-y-r': ['#63be7b', '#ffeb84', '#f8696b'], 'r-y-g': ['#f8696b', '#ffeb84', '#63be7b'], 'w-g': ['#ffffff', '#63be7b'], 'w-r': ['#ffffff', '#f8696b'], 'b-w-r': ['#5a8ac6', '#fcfcff', '#f8696b'] }[scaleSel.value];
      if (t === 'bar') rule.color = barColor.value;
      if (t === 'icons') rule.set = iconSel.value;
      if (!['scale', 'bar', 'icons'].includes(t)) rule.style = preset.value === 'custom' ? { ...custom } : CF_PRESETS[preset.value];
      ed.tx('Conditional formatting', () => ed.book.setProp(sh, 'cf', sh.cf.concat([rule])));
      drawExisting();
      return false;
    } }],
  });
}
function describe(rule) {
  const t = CF_TYPES.find(([k]) => k === (rule.op ? rule.type + ':' + rule.op : rule.type));
  let s = t ? t[1] : rule.type;
  if (rule.type === 'cell') s += ' ' + rule.a + (rule.op === 'between' ? ' and ' + rule.b : '');
  if (rule.type === 'text') s += ' “' + rule.text + '”';
  if (rule.type === 'formula') s = 'Formula ' + rule.formula;
  if (rule.type === 'top' || rule.type === 'bottom') s = (rule.type === 'top' ? 'Top ' : 'Bottom ') + rule.n + (rule.percent ? '%' : '');
  return s;
}

// ---- data validation ----
export function validation(ed) {
  const sh = ed.sheet, rg = ed.clipped(ed.range);
  const cur = ed.dvAt(ed.sel.r, ed.sel.c) || {};
  const type = select([['any', 'Any value'], ['list', 'List of items'], ['whole', 'Whole number'], ['decimal', 'Decimal number'], ['date', 'Date'], ['time', 'Time'], ['length', 'Text length'], ['custom', 'Custom formula']], cur.type || 'list', { 'aria-label': 'Allow' });
  const op = select([['between', 'between'], ['notBetween', 'not between'], ['eq', 'equal to'], ['ne', 'not equal to'], ['gt', 'greater than'], ['lt', 'less than'], ['ge', 'greater than or equal to'], ['le', 'less than or equal to']], cur.op || 'between', { 'aria-label': 'Condition' });
  const a = h('input', { value: cur.a ?? '', placeholder: 'Minimum or =formula', 'aria-label': 'Value' });
  const b = h('input', { value: cur.b ?? '', placeholder: 'Maximum', 'aria-label': 'Second value' });
  const list = h('input', { value: cur.list ?? '', placeholder: 'Yes, No, Maybe   or   =$H$2:$H$10', 'aria-label': 'Items' });
  const formula = h('input', { value: cur.formula ?? '', placeholder: '=ISNUMBER(A2)', 'aria-label': 'Formula' });
  const dropdown = h('input', { type: 'checkbox', checked: cur.dropdown !== false });
  const blank = h('input', { type: 'checkbox', checked: cur.allowBlank !== false });
  const inTitle = h('input', { value: cur.inputTitle || '', placeholder: 'Title', 'aria-label': 'Input message title' });
  const inMsg = h('textarea', { rows: 2, placeholder: 'Shown when the cell is selected', 'aria-label': 'Input message' }, cur.inputMsg || '');
  const errStyle = select([['stop', 'Reject the value'], ['warning', 'Warn but allow'], ['info', 'Inform only']], cur.errorStyle || 'stop', { 'aria-label': 'On invalid data' });
  const errTitle = h('input', { value: cur.errorTitle || '', placeholder: 'Title', 'aria-label': 'Error title' });
  const errMsg = h('textarea', { rows: 2, placeholder: 'Shown when a value is not allowed', 'aria-label': 'Error message' }, cur.errorMsg || '');
  const crit = h('div');
  const draw = () => {
    const t = type.value;
    crit.replaceChildren(...[
      t === 'list' ? field('Items or range', list) : null, t === 'list' ? h('label.inline', dropdown, 'Show a dropdown in the cell') : null,
      ['whole', 'decimal', 'date', 'time', 'length'].includes(t) ? h('div', field('Data', op), h('div.seg-row', a, op.value.includes('etween') ? b : null)) : null,
      t === 'custom' ? field('Formula', formula, 'The value is allowed when the formula is TRUE.') : null].filter(Boolean));
  };
  type.addEventListener('change', draw); op.addEventListener('change', draw);
  draw();
  dialog({
    title: 'Data validation for ' + rangeName(rg.r1, rg.c1, rg.r2, rg.c2), width: 500,
    body: [field('Allow', type), crit, h('label.inline', blank, 'Allow empty cells'), h('details', h('summary', 'Input message'), inTitle, inMsg), h('details', h('summary', 'Error alert'), field('When a value is not allowed', errStyle), errTitle, errMsg)],
    actions: [{ label: 'Remove', action: () => { ed.tx('Remove validation', () => ed.book.setProp(sh, 'dv', stripRange(sh.dv, rg))); } }, { label: 'Cancel' }, { label: 'Save', primary: true, action: () => {
      const rule = { ranges: [rg], type: type.value, op: op.value, a: a.value, b: b.value, list: list.value, formula: formula.value, dropdown: dropdown.checked, allowBlank: blank.checked, inputTitle: inTitle.value, inputMsg: inMsg.value, errorStyle: errStyle.value, errorTitle: errTitle.value, errorMsg: errMsg.value, sheetId: sh.id };
      const rest = stripRange(sh.dv, rg);
      ed.tx('Data validation', () => ed.book.setProp(sh, 'dv', type.value === 'any' ? rest : rest.concat([rule])));
      ed.showValidationTip();
    } }],
  });
}
function stripRange(list, rg) {
  return list.map((d) => ({ ...d, ranges: d.ranges.filter((g) => g.r2 < rg.r1 || g.r1 > rg.r2 || g.c2 < rg.c1 || g.c1 > rg.c2) })).filter((d) => d.ranges.length);
}

// ---- duplicates, text to columns ----
export function removeDuplicates(ed) {
  const rg = sortRegion(ed, false);
  let header = hasHeader(ed, rg);
  const boxes = [];
  for (let c = rg.c1; c <= rg.c2; c++) boxes.push([c, h('input', { type: 'checkbox', checked: true })]);
  const head = h('input', { type: 'checkbox', checked: header, on: { change: (e) => { header = e.target.checked; } } });
  dialog({
    title: 'Remove duplicates', width: 440,
    body: [h('p.small.muted', `Rows in ${rangeName(rg.r1, rg.c1, rg.r2, rg.c2)} that repeat the chosen columns are removed; the first one stays.`), h('label.inline', head, 'The first row has headers'), h('div.col-checks', boxes.map(([c, cb]) => h('label.inline', cb, colLabel(ed, c, rg.r1, true))))],
    actions: [{ label: 'Cancel' }, { label: 'Remove duplicates', primary: true, action: () => {
      const sh = ed.sheet, book = ed.book;
      const keyCols = boxes.filter(([, cb]) => cb.checked).map(([c]) => c);
      if (!keyCols.length) return false;
      const r0 = header ? rg.r1 + 1 : rg.r1;
      const seen = new Set(), keep = [];
      for (let r = r0; r <= rg.r2; r++) {
        const k = keyCols.map((c) => { const v = sh.get(r, c)?.v; return typeof v === 'string' ? 's' + v.toLowerCase() : JSON.stringify(v ?? null); }).join('\u0001');
        if (!seen.has(k)) { seen.add(k); keep.push(r); }
      }
      const removed = rg.r2 - r0 + 1 - keep.length;
      if (!removed) { toast('No duplicates found.'); return; }
      const rows = keep.map((r) => { const out = []; for (let c = rg.c1; c <= rg.c2; c++) { const x = sh.get(r, c); out.push(x && !x.anchor ? snap(x) : null); } return [r, out]; });
      ed.tx('Remove duplicates', () => {
        for (let r = r0; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) book.setCell(sh, r, c, null);
        rows.forEach(([src, row], i) => row.forEach((x, j) => book.setCell(sh, r0 + i, rg.c1 + j, x && x.f != null ? { ...x, f: shiftFormula(x.f, r0 + i - src, 0) } : x)));
      });
      toast(`Removed ${removed} duplicate row${removed === 1 ? '' : 's'}; ${keep.length} unique row${keep.length === 1 ? '' : 's'} remain.`);
    } }],
  });
}
export function textToColumns(ed) {
  const rg = ed.clipped(ed.range);
  if (rg.c1 !== rg.c2) { toast('Select cells in one column first.', 'warn'); return; }
  const sh = ed.sheet;
  let delim = ',', other = '', merge = false;
  const preview = h('div.preview-table');
  const split = (s) => {
    const d = delim === 'other' ? other : delim === 'tab' ? '\t' : delim === 'space' ? ' ' : delim;
    if (!d) return [s];
    let parts = s.split(d);
    if (merge) parts = parts.filter((p) => p !== '');
    return parts;
  };
  const draw = () => {
    const rows = [];
    for (let r = rg.r1; r <= Math.min(rg.r2, rg.r1 + 5); r++) rows.push(split(toStr(sh.get(r, rg.c1)?.v ?? '')));
    preview.innerHTML = '<table>' + rows.map((r) => '<tr>' + r.map((x) => '<td>' + escapeHTML(x) + '</td>').join('') + '</tr>').join('') + '</table>';
  };
  const radios = h('div.opts', [[',', 'Comma'], [';', 'Semicolon'], ['tab', 'Tab'], ['space', 'Space'], ['other', 'Other']].map(([v, n]) => h('label.inline', h('input', { type: 'radio', name: 'delim', checked: v === delim, on: { change: () => { delim = v; draw(); } } }), n)));
  const otherIn = h('input', { 'aria-label': 'Other delimiter', maxlength: 5, on: { input: (e) => { other = e.target.value; draw(); } } });
  draw();
  dialog({
    title: 'Text to columns', width: 520,
    body: [radios, field('Other', otherIn), h('label.inline', h('input', { type: 'checkbox', on: { change: (e) => { merge = e.target.checked; draw(); } } }), 'Treat consecutive delimiters as one'), h('h3.dlg-sub', 'Preview'), preview],
    actions: [{ label: 'Cancel' }, { label: 'Split', primary: true, action: () => {
      ed.tx('Text to columns', () => {
        for (let r = rg.r1; r <= rg.r2; r++) {
          const cell = sh.get(r, rg.c1);
          if (!cell || typeof cell.v !== 'string') continue;
          split(cell.v).forEach((p, j) => { const e = Book.entry(p.trim()); const ex = sh.get(r, rg.c1 + j); ed.book.setCell(sh, r, rg.c1 + j, { v: e.f != null ? null : e.v, f: null, s: ex ? ex.s : cell.s, n: null }); });
        }
      });
    } }],
  });
}

// ---- pivot tables ----
const AGGS = [['sum', 'Sum'], ['count', 'Count'], ['average', 'Average'], ['min', 'Min'], ['max', 'Max']];
export function pivot(ed, existing) {
  let rg = existing ? parseRange(existing.src.split('!').pop()) : ed.range;
  let srcSheet = existing ? ed.book.sheetByName(existing.src.split('!')[0].replace(/^'|'$/g, '').replace(/''/g, "'")) : ed.sheet;
  if (!existing && rg.r1 === rg.r2 && rg.c1 === rg.c2) rg = ed.currentRegion();
  if (!existing) rg = ed.clipped(rg);
  const sh = srcSheet;
  const heads = [];
  for (let c = rg.c1; c <= rg.c2; c++) heads.push([String(c - rg.c1), toStr(sh.get(rg.r1, c)?.v ?? '') || 'Column ' + colName(c)]);
  const none = [['', '(none)']];
  const rowsSel = select(heads, existing ? String(existing.rows) : '0', { 'aria-label': 'Rows' });
  const rows2 = select(none.concat(heads), existing && existing.rows2 != null ? String(existing.rows2) : '', { 'aria-label': 'Then by' });
  const colsSel = select(none.concat(heads), existing && existing.cols != null ? String(existing.cols) : '', { 'aria-label': 'Columns' });
  const numericCol = heads.find(([k]) => typeof sh.get(rg.r1 + 1, rg.c1 + +k)?.v === 'number');
  const valSel = select(heads, existing ? String(existing.vals[0].f) : numericCol ? numericCol[0] : heads[heads.length - 1][0], { 'aria-label': 'Values' });
  const aggSel = select(AGGS, existing ? existing.vals[0].agg : 'sum', { 'aria-label': 'Summarise by' });
  const val2 = select(none.concat(heads), existing && existing.vals[1] ? String(existing.vals[1].f) : '', { 'aria-label': 'Second value' });
  const agg2 = select(AGGS, existing && existing.vals[1] ? existing.vals[1].agg : 'count', { 'aria-label': 'Second summary' });
  dialog({
    title: existing ? 'Edit pivot table' : 'Create pivot table', width: 480,
    body: [h('p.small.muted', 'Source: ' + quoteSheet(sh.name) + '!' + rangeName(rg.r1, rg.c1, rg.r2, rg.c2) + '. The first row holds the field names.'),
      field('Rows', rowsSel), field('Then by', rows2), field('Columns', colsSel), h('div.seg-row', field('Values', valSel), field('Summarise by', aggSel)), h('div.seg-row', field('Second value', val2), field('Summarise by', agg2))],
    actions: [{ label: 'Cancel' }, { label: existing ? 'Update' : 'Create', primary: true, action: () => {
      const def = { src: quoteSheet(sh.name) + '!' + rangeName(rg.r1, rg.c1, rg.r2, rg.c2), rows: +rowsSel.value, rows2: rows2.value === '' ? null : +rows2.value, cols: colsSel.value === '' ? null : +colsSel.value, vals: [{ f: +valSel.value, agg: aggSel.value }].concat(val2.value === '' ? [] : [{ f: +val2.value, agg: agg2.value }]) };
      buildPivot(ed, def, existing ? ed.book.sheetById(existing.sheetId) : null);
    } }],
  });
}
function aggregate(list, agg) {
  const nums = list.filter((v) => typeof v === 'number');
  switch (agg) {
    case 'count': return list.filter((v) => v !== null && v !== '').length;
    case 'sum': return nums.reduce((a, b) => a + b, 0);
    case 'average': return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
    case 'min': return nums.length ? Math.min(...nums) : null;
    case 'max': return nums.length ? Math.max(...nums) : null;
  }
  return null;
}
export function computePivot(book, def) {
  const [sname, ref] = [def.src.slice(0, def.src.lastIndexOf('!')).replace(/^'|'$/g, '').replace(/''/g, "'"), def.src.slice(def.src.lastIndexOf('!') + 1)];
  const sh = book.sheetByName(sname), rg = parseRange(ref);
  if (!sh || !rg) throw new Error('The source range no longer exists.');
  const head = (k) => toStr(sh.get(rg.r1, rg.c1 + k)?.v ?? '') || 'Column ' + colName(rg.c1 + k);
  const key = (v) => (v === null || v === '' ? '(blank)' : v);
  const groups = new Map(), colKeys = new Map();
  for (let r = rg.r1 + 1; r <= rg.r2; r++) {
    const g = (k) => (k == null ? '' : key(sh.get(r, rg.c1 + k)?.v ?? null));
    const rk = [g(def.rows), def.rows2 != null ? g(def.rows2) : null];
    const ck = def.cols != null ? g(def.cols) : 'Total';
    colKeys.set(String(ck), ck);
    const id = JSON.stringify(rk);
    let e = groups.get(id);
    if (!e) groups.set(id, (e = { rk, cells: new Map() }));
    let cc = e.cells.get(String(ck));
    if (!cc) e.cells.set(String(ck), (cc = def.vals.map(() => [])));
    def.vals.forEach((v, i) => cc[i].push(sh.get(r, rg.c1 + v.f)?.v ?? null));
  }
  const sortKeys = (a, b) => compare(a === '(blank)' ? '￿' : a, b === '(blank)' ? '￿' : b);
  const cols = [...colKeys.values()].sort(sortKeys);
  const rowsOut = [...groups.values()].sort((a, b) => sortKeys(a.rk[0], b.rk[0]) || (a.rk[1] != null ? sortKeys(a.rk[1], b.rk[1]) : 0));
  const valName = (v) => `${AGGS.find(([k]) => k === v.agg)[1]} of ${head(v.f)}`;
  const out = [];
  const hdr = [head(def.rows)];
  if (def.rows2 != null) hdr.push(head(def.rows2));
  for (const c of cols) for (const v of def.vals) hdr.push(def.cols != null ? (def.vals.length > 1 ? `${c} · ${valName(v)}` : c) : valName(v));
  if (def.cols != null) for (const v of def.vals) hdr.push('Total ' + valName(v));
  out.push(hdr);
  const allByCol = cols.map(() => def.vals.map(() => []));
  const rowTotals = [];
  for (const g of rowsOut) {
    const line = [g.rk[0]];
    if (def.rows2 != null) line.push(g.rk[1]);
    const tot = def.vals.map(() => []);
    cols.forEach((c, ci) => { const cc = g.cells.get(String(c)); def.vals.forEach((v, i) => { const list = cc ? cc[i] : []; line.push(aggregate(list, v.agg)); tot[i].push(...list); allByCol[ci][i].push(...list); }); });
    if (def.cols != null) def.vals.forEach((v, i) => line.push(aggregate(tot[i], v.agg)));
    rowTotals.push(tot);
    out.push(line);
  }
  const grand = ['Grand total'];
  if (def.rows2 != null) grand.push('');
  cols.forEach((c, ci) => def.vals.forEach((v, i) => grand.push(aggregate(allByCol[ci][i], v.agg))));
  if (def.cols != null) def.vals.forEach((v, i) => grand.push(aggregate(rowTotals.flatMap((t) => t[i]), v.agg)));
  out.push(grand);
  return out;
}
function buildPivot(ed, def, target) {
  let out;
  try { out = computePivot(ed.book, def); } catch (e) { toast(e.message, 'warn'); return; }
  const book = ed.book;
  let sh = target;
  ed.tx('Pivot table', () => {
    if (!sh) sh = book.addSheet(book.uniqueSheetName('Pivot'), book.sheets.indexOf(ed.sheet) + 1);
    else sh.each(0, 0, MAXR, MAXC, (c, r, cc) => { if (!c.anchor) book.setCell(sh, r, cc, null); });
    const bold = book.internStyle({ b: true, bg: '#e8eefb', bb: 'thin #9db3e0' });
    const tot = book.internStyle({ b: true, bt: 'thin #9db3e0' });
    const numS = book.internStyle({ nf: '#,##0.##' });
    out.forEach((row, i) => row.forEach((v, j) => book.setCell(sh, i, j, { v: v === null ? null : v, f: null, s: i === 0 ? bold : i === out.length - 1 ? tot : typeof v === 'number' ? numS : 0, n: null })));
    book.setProp(sh, 'pivots', [{ ...def, sheetId: sh.id }]);
    book.setProp(sh, 'frozen', { r: 1, c: 0 });
  });
  ed.showSheet(sh);
  ed.autofit('c', out[0].map((_, j) => j));
}
export function refreshPivots(ed) {
  let n = 0;
  for (const sh of ed.book.sheets) for (const p of sh.pivots || []) { buildPivot(ed, p, sh); n++; }
  toast(n ? `Refreshed ${n} pivot table${n === 1 ? '' : 's'}.` : 'There are no pivot tables in this workbook.');
}

// ---- notes ----
export function note(ed) {
  const sh = ed.sheet, { r, c } = ed.sel;
  const cell = sh.get(r, c);
  const ta = h('textarea', { rows: 4, 'aria-label': 'Note' }, cell?.n || '');
  dialog({
    title: 'Note for ' + cellName(r, c), width: 380, body: [ta],
    actions: [{ label: 'Cancel' }, { label: 'Save', primary: true, action: () => {
      const t = ta.value.trim();
      const base = cell && !cell.anchor ? snap(cell) : { v: null, f: null, s: 0, n: null };
      ed.tx(t ? 'Note' : 'Delete note', () => ed.book.setCell(sh, r, c, { ...base, n: t || null }));
    } }],
  });
}
export function deleteNote(ed) {
  const sh = ed.sheet;
  ed.tx('Delete note', () => ed.eachSelected((r, c, cell) => { if (cell.n && !cell.anchor) ed.book.setCell(sh, r, c, { ...snap(cell), n: null }); }));
}

// ---- named ranges ----
export function names(ed, addCurrent = false) {
  const list = h('div.names-list');
  const draw = () => list.replaceChildren(...([...ed.book.names.values()].length ? [...ed.book.names.values()].map((n) => h('div.name-item', h('b', n.name), h('code', n.text), n.sheetId ? h('span.muted.small', ' (' + ed.book.sheetById(n.sheetId)?.name + ')') : null,
    h('button.tb', { type: 'button', 'aria-label': 'Delete name', on: { click: () => { const rest = [...ed.book.names.values()].filter((x) => x !== n).map((x) => ({ name: x.name, text: x.text, sheet: x.sheetId })); ed.tx('Delete name', () => ed.book.setProp(null, 'names', rest)); draw(); } } }, icon('trash', 15)))) : [h('p.muted.small', 'No names yet.')]));
  draw();
  const rg = ed.range;
  const name = h('input', { placeholder: 'Name, e.g. TaxRate', 'aria-label': 'Name' });
  const ref = h('input.mono', { value: '=' + quoteSheet(ed.sheet.name) + '!' + rangeName(rg.r1, rg.c1, rg.r2, rg.c2).replace(/([A-Z]+)(\d+)/g, '$$$1$$$2'), 'aria-label': 'Refers to' });
  dialog({
    title: 'Named ranges', width: 520, body: [list, h('h3.dlg-sub', 'New name'), h('div.seg-row', name, ref)],
    actions: [{ label: 'Done' }, { label: 'Add', primary: true, action: () => {
      const n = name.value.trim();
      if (!/^[A-Za-z_\\][\w.]*$/.test(n) || parseRange(n) || /^(TRUE|FALSE)$/i.test(n)) { toast('Names start with a letter, use letters, numbers, _ and ., and cannot look like a cell address.', 'warn'); return false; }
      try { parse(ref.value.replace(/^=/, '')); } catch { toast('“Refers to” must be a reference or formula.', 'warn'); return false; }
      ed.defineName(n, ref.value.replace(/^=/, ''));
      name.value = ''; draw();
      return false;
    } }],
  });
  if (addCurrent) setTimeout(() => name.focus(), 0);
}

// ---- tables ----
export function formatTable(ed, style) {
  const sh = ed.sheet;
  let rg = ed.range;
  if (rg.r1 === rg.r2 && rg.c1 === rg.c2) rg = ed.currentRegion();
  rg = ed.clipped(rg);
  const rest = sh.tables.filter((t) => t.r2 < rg.r1 || t.r1 > rg.r2 || t.c2 < rg.c1 || t.c1 > rg.c2);
  ed.tx('Table style', () => {
    ed.book.setProp(sh, 'tables', rest.concat([{ r1: rg.r1, c1: rg.c1, r2: rg.r2, c2: rg.c2, style, header: true, banded: true }]));
    // Header text in white and bold.
    for (let c = rg.c1; c <= rg.c2; c++) { const x = sh.get(rg.r1, c); const s = ed.book.withStyle(x ? x.s : 0, { b: true, fc: style === 'plain' ? null : '#ffffff' }); ed.book.setCell(sh, rg.r1, c, x && !x.anchor ? { ...snap(x), s } : { v: null, f: null, s, n: null }); }
  });
  ed.inspector.refresh();
}
export function updateTable(ed, t, patch) {
  const sh = ed.sheet;
  ed.tx('Table style', () => ed.book.setProp(sh, 'tables', patch === null ? sh.tables.filter((x) => x !== t) : sh.tables.map((x) => (x === t ? { ...x, ...patch } : x))));
  ed.inspector.refresh();
}
export function tableMenu(ed, anchor) {
  menuAt(anchor, [['blue', 'Blue'], ['green', 'Green'], ['orange', 'Orange'], ['gray', 'Grey'], ['purple', 'Purple'], ['teal', 'Teal'], ['plain', 'Plain']].map(([k, n]) => ({ label: n + ' table', action: () => formatTable(ed, k) })).concat(['-', { label: 'Table and cell styles…', action: () => { ed.toggleInspector(true); ed.inspector.show('table'); } }]));
}

// ---- paste special, sizes ----
export function pasteSpecial(ed) {
  let mode = 'all';
  const radios = h('div.opts.col', [['all', 'All'], ['values', 'Values only'], ['formulas', 'Formulas without formatting'], ['formats', 'Formats only']].map(([v, n]) => h('label.inline', h('input', { type: 'radio', name: 'ps', checked: v === mode, on: { change: () => { mode = v; } } }), n)));
  const tr = h('input', { type: 'checkbox' }), skip = h('input', { type: 'checkbox' });
  dialog({
    title: 'Paste special', width: 360, body: [radios, h('label.inline', tr, 'Transpose'), h('label.inline', skip, 'Skip blanks')],
    actions: [{ label: 'Cancel' }, { label: 'Paste', primary: true, action: () => {
      if (!ed.hasClip() && !ed.lastPaste) { toast(`Copy cells first, then use Paste special. To paste from another app, use ${keyLabel('Mod+V')}.`, 'warn'); return; }
      ed.paste(ed.hasClip() ? { text: null, html: null } : ed.lastPaste, mode, tr.checked, skip.checked);
    } }],
  });
}
export function sizeDialog(ed, axis) {
  const cur = axis === 'c' ? ed.sheet.colWidth(ed.range.c1) : ed.sheet.rowHeight(ed.range.r1);
  promptDialog(axis === 'c' ? 'Column width' : 'Row height', 'Size in pixels', String(cur), 'Set').then((v) => {
    const n = Math.round(+v);
    if (!v || !(n >= 2 && n <= 2000)) return;
    const g = ed.range, list = [];
    if (axis === 'c') for (let c = g.c1; c <= Math.min(g.c2, g.c1 + 1000); c++) list.push(c);
    else for (let r = g.r1; r <= Math.min(g.r2, g.r1 + 10000); r++) list.push(r);
    ed.setSize(axis, list, n);
  });
}

// ---- function browser ----
export function functionBrowser(ed) {
  const search = h('input', { type: 'search', placeholder: 'Search functions', 'aria-label': 'Search functions' });
  const cat = select([['', 'All categories'], ...CATEGORIES.map((c) => [c, c])], '', { 'aria-label': 'Category' });
  const list = h('div.fn-list', { role: 'listbox' });
  const detail = h('div.fn-detail');
  let pick = 'SUM';
  const all = [...FUNCS.keys()].sort();
  const draw = () => {
    const q = search.value.trim().toUpperCase();
    const items = all.filter((f) => (!q || f.includes(q) || (DOCS.get(f)?.desc || '').toUpperCase().includes(q)) && (!cat.value || (docFor(f, FUNCS.get(f))?.cat || 'Other') === cat.value));
    list.replaceChildren(...items.slice(0, 400).map((f) => h('button.fn-item' + (f === pick ? '.on' : ''), { type: 'button', on: { click: () => { pick = f; draw(); }, dblclick: () => insert() } }, f)));
    const d = docFor(pick, FUNCS.get(pick));
    detail.replaceChildren(h('code', pick + '(' + (d?.args.join(', ') || '') + ')'), h('p', d?.desc || 'See Excel documentation for this function.'));
  };
  search.addEventListener('input', () => { const q = search.value.trim().toUpperCase(); if (all.includes(q)) pick = q; draw(); });
  cat.addEventListener('change', draw);
  draw();
  const insert = () => {
    document.querySelector('.sheet-back')?.remove();
    if (ed.ce.active && ed.ce.text.startsWith('=')) { const el = ed.ce.el, s = el.selectionStart; ed.ce.setText(ed.ce.text.slice(0, s) + pick + '(' + ed.ce.text.slice(el.selectionEnd), s + pick.length + 1); }
    else ed.startEdit('=' + pick + '(', 'enter');
  };
  dialog({ title: 'Insert function', width: 560, body: [h('div.seg-row', search, cat), h('div.fn-browser', list, detail)], actions: [{ label: 'Cancel' }, { label: 'Insert', primary: true, action: () => { insert(); return false; } }] });
}

export function shortcuts() {
  const rows = [
    ['Edit cell', 'F2'], ['New line in a cell', 'Alt+Enter'], ['Fill selection with entry', 'Mod+Enter'], ['Make reference absolute', 'F4'],
    ['Jump to edge of data', 'Mod+Arrow'], ['Extend selection', 'Shift+Arrow'], ['Select column / row', 'Mod+Space / Shift+Space'], ['Select all', 'Mod+A'],
    ['Copy / cut / paste', 'Mod+C / Mod+X / Mod+V'], ['Paste special', 'Mod+Alt+V'], ['Undo / redo', 'Mod+Z / Shift+Mod+Z'],
    ['Fill down / right', 'Mod+D / Mod+R'], ['AutoSum', 'Alt+='], ['Insert date / time', 'Mod+; / Mod+Shift+;'],
    ['Bold / italic / underline', 'Mod+B / Mod+I / Mod+U'], ['Strikethrough', 'Mod+5'], ['Format inspector', 'Mod+1'],
    ['Number / currency / percent', 'Mod+Shift+! / $ / %'], ['Filter', 'Mod+Shift+L'], ['Find / replace', 'Mod+F / Mod+H'],
    ['Note', 'Shift+F2'], ['Hide rows / columns', 'Mod+9 / Mod+0'], ['Next / previous sheet', 'Alt+PageDown / Alt+PageUp'], ['List dropdown', 'Alt+Down'], ['Save now', 'Mod+S'], ['Print', 'Mod+P'],
  ];
  dialog({ title: 'Keyboard shortcuts', width: 520, body: h('table.shortcuts', rows.map(([a, b]) => h('tr', h('td', a), h('td', h('kbd', keyLabel(b)))))), actions: [{ label: 'Done', primary: true }] });
}

// ---- versions ----
export async function versions(ed) {
  const list = h('div.versions-list', h('p.muted.small', 'Loading…'));
  const draw = async () => {
    let vs;
    try { vs = await api.versions(ed.meta.id); } catch (e) { list.replaceChildren(h('p.err', e.message)); return; }
    list.replaceChildren(...(vs.length ? vs.map((v) => h('div.version-item',
      h('div', h('b', v.name || 'Automatic version'), h('div.muted.small', new Date(v.created).toLocaleString() + ' · ' + Math.max(1, Math.round(v.size / 1024)) + ' KB')),
      h('div.version-btns',
        h('button.quiet.small-btn', { type: 'button', on: { click: async () => { if (!(await confirmDialog('Restore this version?', 'The workbook goes back to this version. The current state is kept as a version first, so you can return to it.', 'Restore'))) return; await ed.saver.flush(); try { await api.restoreVersion(ed.meta.id, v.id); location.reload(); } catch (e) { toast(e.message, 'error'); } } } }, 'Restore'),
        h('button.tb', { type: 'button', 'aria-label': 'Rename version', 'data-tip': 'Rename', on: { click: async () => { const n = await promptDialog('Rename version', 'Name', v.name || ''); if (n) { await api.renameVersion(ed.meta.id, v.id, n); draw(); } } } }, icon('pencil', 15)),
        h('button.tb', { type: 'button', 'aria-label': 'Delete version', 'data-tip': 'Delete', on: { click: async () => { if (await confirmDialog('Delete this version?', 'It cannot be recovered.', 'Delete', true)) { await api.deleteVersion(ed.meta.id, v.id); draw(); } } } }, icon('trash', 15)))))
      : [h('p.muted.small', 'No versions yet. Sheets keeps one automatically when you start editing (at most every 15 minutes), and you can save named versions.')]));
  };
  draw();
  const name = h('input', { placeholder: 'Version name, e.g. Before Q3 changes', 'aria-label': 'Version name' });
  dialog({
    title: 'Versions', width: 520, body: [h('p.small.muted', 'Versions are saved on this UC-1. The last 20 automatic versions are kept, plus the ones you name.'), list, h('div.seg-row', name)],
    actions: [{ label: 'Done' }, { label: 'Save version', primary: true, action: async () => {
      if (!name.value.trim()) { name.focus(); return false; }
      await ed.saver.flush();
      try { await api.addVersion(ed.meta.id, name.value.trim()); name.value = ''; draw(); toast('Version saved on this UC-1.'); } catch (e) { toast(e.message, 'error'); }
      return false;
    } }],
  });
}

// ---- import and export ----
let xlsxModule = null;
export function loadXlsx() {
  if (xlsxModule) return xlsxModule;
  xlsxModule = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = document.body.dataset.xlsx;
    s.onload = () => res(window.SheetsXlsx);
    s.onerror = () => { xlsxModule = null; rej(new Error('The Excel converter could not be loaded.')); };
    document.head.append(s);
  });
  return xlsxModule;
}
export async function importFile(ed) {
  const f = await pickFile('.xlsx,.xlsm,.csv,.tsv,.txt,.ods');
  if (!f) return;
  try {
    const book = await readFile(f);
    // Add the imported sheets to this workbook.
    let first;
    ed.tx('Import', () => {
      const base = f.name.replace(/\.[^.]+$/, '');
      const styleMap = book.styles.map((s) => ed.book.internStyle(s));
      book.sheets.forEach((s, i) => {
        const j = sheetJSON(s);
        for (const [, cells] of j.cells) for (const a of cells) if (a[3]) a[3] = styleMap[a[3]] || 0;
        const name = ed.book.uniqueSheetName(book.sheets.length === 1 ? base.slice(0, 31) : s.name);
        const sh = ed.book.addSheet(name, ed.book.sheets.length, j);
        first = first || sh;
      });
    });
    if (first) ed.showSheet(first);
    toast(`Imported ${f.name}.`);
  } catch (e) { console.error(e); toast(e.message || 'That file could not be read.', 'error', 6000); }
}
export async function readFile(f) {
  if (f.size > 100 * 1024 * 1024) throw new Error('That file is larger than 100 MB.');
  const buf = new Uint8Array(await f.arrayBuffer());
  const name = f.name.toLowerCase();
  if (/\.(xlsx|xlsm|ods)$/.test(name) || (buf[0] === 0x50 && buf[1] === 0x4b)) {
    const X = await loadXlsx();
    return name.endsWith('.ods') ? X.readOds(buf) : X.readXlsx(buf);
  }
  const text = decodeText(buf);
  const rows = parseCSV(text, name.endsWith('.tsv') ? '\t' : undefined);
  const book = Book.blank(f.name.replace(/\.[^.]+$/, '').slice(0, 31) || 'Sheet 1');
  const sh = book.sheets[0];
  book.begin();
  rows.forEach((row, r) => row.forEach((t, c) => {
    if (t === '') return;
    const e = Book.entry(t);
    book.setCell(sh, r, c, { v: e.f != null ? null : e.v, f: e.f ?? null, s: e.fmt ? book.internStyle({ nf: e.fmt }) : 0, n: null });
  }));
  book.commit({ noUndo: true });
  return book;
}
export async function exportXlsx(ed) {
  try {
    toast('Preparing the Excel file…', 'info', 1500);
    const X = await loadXlsx();
    const bytes = X.writeXlsx(ed.book);
    download(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), safeName(ed.meta.name) + '.xlsx');
  } catch (e) { console.error(e); toast(e.message || 'The Excel file could not be made.', 'error'); }
}
export function exportCsv(ed) {
  const text = toCSV(ed.book, ed.sheet);
  download(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }), safeName(ed.meta.name + ' - ' + ed.sheet.name) + '.csv');
}
const safeName = (s) => s.replace(/[\\/:*?"<>|]/g, '-').trim() || 'Workbook';

// ---- print ----
export function print(ed) {
  const sh = ed.sheet, P = sh.print || {};
  const g = ed.range;
  const area = select([['used', 'Whole sheet'], ['sel', 'Selection (' + rangeName(g.r1, g.c1, Math.min(g.r2, MAXR - 1), Math.min(g.c2, MAXC - 1)) + ')'], ['area', P.area ? 'Print area (' + rangeName(P.area.r1, P.area.c1, P.area.r2, P.area.c2) + ')' : 'Print area (not set)']], P.area ? 'area' : 'used', { 'aria-label': 'What to print' });
  const orient = select([['portrait', 'Portrait'], ['landscape', 'Landscape']], P.landscape ? 'landscape' : 'portrait', { 'aria-label': 'Orientation' });
  const fit = h('input', { type: 'checkbox', checked: P.fit !== 'none' });
  const gridl = h('input', { type: 'checkbox', checked: !!P.gridlines });
  const heads = h('input', { type: 'checkbox', checked: !!P.headings });
  const repeat = h('input', { type: 'number', min: 0, max: 20, value: P.repeatRows || 0, 'aria-label': 'Rows to repeat' });
  dialog({
    title: 'Print or save as PDF', width: 440,
    body: [field('Print', area), field('Orientation', orient), h('label.inline', fit, 'Fit to page width'), h('label.inline', gridl, 'Print gridlines'), h('label.inline', heads, 'Print row and column headings'), field('Repeat the top rows on each page', repeat),
      h('div.seg-row', h('button.quiet.small-btn', { type: 'button', on: { click: () => { ed.tx('Print area', () => ed.book.setProp(sh, 'print', { ...sh.print, area: ed.clipped(g) })); toast('Print area set.'); } } }, 'Set print area to selection'), h('button.quiet.small-btn', { type: 'button', on: { click: () => ed.tx('Print area', () => ed.book.setProp(sh, 'print', { ...sh.print, area: null })) } }, 'Clear print area')),
      h('p.small.muted', 'Choose “Save as PDF” in the print window to make a PDF.')],
    actions: [{ label: 'Cancel' }, { label: 'Print…', primary: true, action: () => {
      const settings = { ...sh.print, landscape: orient.value === 'landscape', fit: fit.checked ? 'width' : 'none', gridlines: gridl.checked, headings: heads.checked, repeatRows: +repeat.value || 0 };
      ed.tx('Print settings', () => ed.book.setProp(sh, 'print', settings));
      let rg = area.value === 'sel' ? ed.clipped(g) : area.value === 'area' && sh.print.area ? sh.print.area : { r1: 0, c1: 0, r2: Math.max(0, sh.usedSize().rows - 1), c2: Math.max(0, sh.usedSize().cols - 1) };
      setTimeout(() => doPrint(ed, sh, rg, settings), 50);
    } }],
  });
}
function doPrint(ed, sh, rg, opt) {
  const book = ed.book;
  const old = document.getElementById('print-root');
  old && old.remove();
  const cols = [];
  for (let c = rg.c1; c <= rg.c2; c++) if (!sh.hiddenCols.has(c)) cols.push(c);
  const css = (st) => {
    const p = [];
    if (st.b) p.push('font-weight:600'); if (st.i) p.push('font-style:italic');
    if (st.u || st.st) p.push('text-decoration:' + [st.u && 'underline', st.st && 'line-through'].filter(Boolean).join(' '));
    if (st.fc) p.push('color:' + st.fc); if (st.bg) p.push('background:' + st.bg);
    if (st.fs) p.push('font-size:' + st.fs + 'pt'); if (st.ff) p.push(`font-family:"${st.ff}"`);
    if (st.va) p.push('vertical-align:' + st.va); if (st.w) p.push('white-space:pre-wrap');
    for (const [k, side] of [['bt', 'top'], ['bb', 'bottom'], ['bl', 'left'], ['br', 'right']]) if (st[k]) { const [s, c] = st[k].split(' '); p.push(`border-${side}:${s === 'thick' ? 3 : s === 'medium' ? 2 : 1}px ${['dashed', 'dotted', 'double'].includes(s) ? s : 'solid'} ${c || '#000'}`); }
    return p.join(';');
  };
  const merges = new Map();
  for (const m of sh.merges) for (let r = m.r1; r <= m.r2; r++) for (let c = m.c1; c <= m.c2; c++) merges.set(r * 16384 + c, m);
  const rowHTML = (r) => {
    let s = `<tr style="height:${sh.rowHeight(r)}px">` + (opt.headings ? `<th>${r + 1}</th>` : '');
    for (const c of cols) {
      const m = merges.get(r * 16384 + c);
      if (m && (m.r1 !== r || m.c1 !== c)) continue;
      const cell = sh.get(r, c);
      const st = cell ? book.style(cell.s) : {};
      const d = cell ? display(book, cell) : { text: '', ha: 'left' };
      const span = m ? ` rowspan="${m.r2 - m.r1 + 1}" colspan="${m.c2 - m.c1 + 1}"` : '';
      s += `<td${span} style="text-align:${d.ha === 'general' ? 'left' : d.ha};${d.color ? 'color:' + d.color + ';' : ''}${css(st)}">${escapeHTML(d.text)}</td>`;
    }
    return s + '</tr>';
  };
  const rep = Math.min(opt.repeatRows || 0, rg.r2 - rg.r1 + 1);
  let thead = '', tbody = '';
  if (opt.headings) thead += '<tr><th></th>' + cols.map((c) => `<th>${colName(c)}</th>`).join('') + '</tr>';
  for (let r = rg.r1; r <= rg.r2; r++) {
    if (sh.hiddenRows.has(r) || sh.filterRows.has(r)) continue;
    if (r < rg.r1 + rep) thead += rowHTML(r); else tbody += rowHTML(r);
    if (tbody.length > 30e6) break;
  }
  const colgroup = '<colgroup>' + (opt.headings ? '<col style="width:36px">' : '') + cols.map((c) => `<col style="width:${sh.colWidth(c)}px">`).join('') + '</colgroup>';
  const root = h('div#print-root' + (opt.gridlines ? '.gridlines' : ''));
  root.innerHTML = `<style>@page{size:${opt.landscape ? 'landscape' : 'portrait'};margin:12mm}</style><table class="print-table${opt.fit === 'width' ? ' fit' : ''}">${colgroup}<thead>${thead}</thead><tbody>${tbody}</tbody></table>`;
  // Charts on the sheet print after the table.
  for (const el of ed.charts.els.values()) { const svgEl = el.querySelector('svg'); if (svgEl) root.append(h('div.print-chart', svgEl.cloneNode(true))); }
  document.body.append(root);
  document.body.classList.add('printing');
  const done = () => { document.body.classList.remove('printing'); root.remove(); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
  setTimeout(() => { if (document.body.classList.contains('printing')) done(); }, 60000);
}

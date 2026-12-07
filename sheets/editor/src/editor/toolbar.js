// Translucent toolbar with grouped icon buttons and the formula bar.
import { h, tbtn, menu, menuAt, popover, closePopover, colorGrid, keyLabel, isMac } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { FORMATS } from '../engine/numfmt.js';

export const FONTS = ['System', 'Helvetica Neue', 'Arial', 'Calibri', 'Aptos', 'Georgia', 'Times New Roman', 'Verdana', 'Courier New', 'Menlo', 'Avenir Next', 'Gill Sans'];
export const SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 36, 48, 64];
export const NUMBER_FORMATS = [
  ['General', 'General', '1234.5'], ['Number', FORMATS.number, '1,234.50'], ['Currency', FORMATS.currency, '$1,234.50'], ['Accounting', FORMATS.accounting, '$ 1,234.50'],
  ['Percent', FORMATS.percent2, '12.35%'], ['Scientific', FORMATS.scientific, '1.23E+03'], ['Fraction', FORMATS.fraction, '1 1/4'],
  ['Short date', FORMATS.date, '12/6/2026'], ['Long date', FORMATS.dateLong, 'Sunday, December 6, 2026'], ['ISO date', FORMATS.dateIso, '2026-12-06'],
  ['Time', FORMATS.time, '6:30 PM'], ['Date and time', FORMATS.dateTime, '12/6/2026 18:30'], ['Duration', FORMATS.duration, '36:15:00'], ['Text', '@', 'abc'],
];
export const CURRENCIES = [['$', 'US dollar'], ['€', 'Euro'], ['£', 'Pound'], ['¥', 'Yen'], ['CHF ', 'Swiss franc'], ['C$', 'Canadian dollar'], ['A$', 'Australian dollar'], ['₹', 'Rupee'], ['kr ', 'Krona']];

export function currencyFormat(sym, dec = 2) {
  const d = dec ? '.' + '0'.repeat(dec) : '';
  return `"${sym}"#,##0${d};-"${sym}"#,##0${d}`;
}

export function buildToolbar(ed) {
  const st = () => ed.activeStyle();
  const fontSel = h('select.tb-select.font', { 'aria-label': 'Font', 'data-tip': 'Font', on: { change: (e) => { ed.applyStyle({ ff: e.target.value === 'System' ? null : e.target.value }, 'Font'); ed.focusGrid(); } } }, FONTS.map((f) => h('option', { value: f }, f)));
  const sizeSel = h('select.tb-select.size', { 'aria-label': 'Font size', 'data-tip': 'Font size', on: { change: (e) => { ed.applyStyle({ fs: +e.target.value === 11 ? null : +e.target.value }, 'Font size'); ed.focusGrid(); } } }, SIZES.map((s) => h('option', { value: s }, String(s))));
  const fmtSel = h('select.tb-select.fmt', { 'aria-label': 'Number format', 'data-tip': 'Number format', on: { change: (e) => { if (e.target.value === 'more') { ed.toggleInspector(true); ed.inspector.show('cell'); } else ed.setFormat(e.target.value); ed.focusGrid(); } } },
    NUMBER_FORMATS.map(([n, f]) => h('option', { value: f }, n)), h('option', { value: 'custom', disabled: true, hidden: true }, 'Custom'), h('option', { value: 'more' }, 'More formats…'));
  const b = {
    undo: tbtn('undo', 'Undo', () => ed.undo(), { key: 'Mod+Z' }),
    redo: tbtn('redo', 'Redo', () => ed.redo(), { key: isMac ? 'Shift+Mod+Z' : 'Mod+Y' }),
    painter: tbtn('painter', 'Format painter (double-click to keep it on)', () => (ed.painter ? (ed.painter = null, ed.grid.render()) : ed.startPainter())),
    bold: tbtn('bold', 'Bold', () => ed.toggle('b'), { key: 'Mod+B', toggle: true }),
    italic: tbtn('italic', 'Italic', () => ed.toggle('i'), { key: 'Mod+I', toggle: true }),
    underline: tbtn('underline', 'Underline', () => ed.toggle('u'), { key: 'Mod+U', toggle: true }),
    strike: tbtn('strike', 'Strikethrough', () => ed.toggle('st'), { key: 'Mod+5', toggle: true }),
    color: tbtn('textColor', 'Text colour', (e) => popover(e.currentTarget, colorGrid((c) => { closePopover(); ed.applyStyle({ fc: c }, 'Text colour'); ed.focusGrid(); }, { none: 'Automatic', label: 'Text colour' }), { label: 'Text colour' })),
    fill: tbtn('fill', 'Fill colour', (e) => popover(e.currentTarget, colorGrid((c) => { closePopover(); ed.applyStyle({ bg: c }, 'Fill'); ed.focusGrid(); }, { none: 'No fill', label: 'Fill colour' }), { label: 'Fill colour' })),
    borders: tbtn('borders', 'Borders', (e) => bordersMenu(ed, e.currentTarget)),
    left: tbtn('alignLeft', 'Align left', () => ed.applyStyle({ ha: 'left' }), { toggle: true }),
    center: tbtn('alignCenter', 'Align centre', () => ed.applyStyle({ ha: 'center' }), { toggle: true }),
    right: tbtn('alignRight', 'Align right', () => ed.applyStyle({ ha: 'right' }), { toggle: true }),
    valign: tbtn('alignMiddle', 'Vertical alignment', (e) => menuAt(e.currentTarget, [
      { label: 'Top', icon: 'alignTop', action: () => ed.applyStyle({ va: 'top' }) }, { label: 'Middle', icon: 'alignMiddle', action: () => ed.applyStyle({ va: 'middle' }) }, { label: 'Bottom', icon: 'alignBottom', action: () => ed.applyStyle({ va: null }) }])),
    wrap: tbtn('wrap', 'Wrap text', () => ed.applyStyle({ w: st().w ? null : true }, 'Wrap'), { toggle: true }),
    merge: tbtn('merge', 'Merge cells', (e) => menuAt(e.currentTarget, [
      { label: 'Merge and centre', action: () => ed.merge('center') }, { label: 'Merge cells', action: () => ed.merge('all') }, { label: 'Merge across', action: () => ed.merge('across') }, '-', { label: 'Unmerge', action: () => ed.unmerge() }])),
    currency: tbtn('currency', 'Currency', (e) => menuAt(e.currentTarget, CURRENCIES.map(([s, n]) => ({ label: `${s.trim()}  ${n}`, action: () => ed.setFormat(currencyFormat(s)) })).concat(['-', { label: 'Accounting', action: () => ed.setFormat(FORMATS.accounting) }]))),
    percent: tbtn('percent', 'Percent', () => ed.setFormat('0%'), { key: 'Mod+Shift+%' }),
    decDec: tbtn('decDec', 'Fewer decimals', () => ed.decimals(-1)),
    decInc: tbtn('decInc', 'More decimals', () => ed.decimals(1)),
    sum: tbtn('sum', 'AutoSum', (e) => menuAt(e.currentTarget, ['SUM', 'AVERAGE', 'COUNT', 'MAX', 'MIN'].map((f) => ({ label: f[0] + f.slice(1).toLowerCase(), key: f === 'SUM' ? 'Alt+=' : null, action: () => ed.autoSum(f) })).concat(['-', { label: 'More functions…', action: () => ed.parts.features.functionBrowser(ed) }]))),
    chart: tbtn('chart', 'Insert chart', (e) => menuAt(e.currentTarget, [['column', 'Column'], ['bar', 'Bar'], ['line', 'Line'], ['area', 'Area'], ['pie', 'Pie'], ['donut', 'Donut'], ['scatter', 'Scatter'], ['combo', 'Column and line']].map(([t, n]) => ({ label: n, action: () => ed.charts.insert(t) })))),
    pivot: tbtn('pivot', 'Pivot table', () => ed.parts.features.pivot(ed)),
    table: tbtn('table', 'Format as table', (e) => ed.parts.features.tableMenu(ed, e.currentTarget)),
    note: tbtn('comment', 'Note', () => ed.parts.features.note(ed), { key: 'Shift+F2' }),
    sort: tbtn('sort', 'Sort', (e) => menuAt(e.currentTarget, [
      { label: 'Sort A to Z', action: () => ed.parts.features.quickSort(ed, 1) }, { label: 'Sort Z to A', action: () => ed.parts.features.quickSort(ed, -1) }, '-', { label: 'Custom sort…', action: () => ed.parts.features.sortDialog(ed) }])),
    filter: tbtn('filter', 'Filter', () => ed.parts.features.toggleFilter(ed), { key: 'Mod+Shift+L', toggle: true }),
    cf: tbtn('cf', 'Conditional formatting', () => ed.parts.features.condFormat(ed)),
    dv: tbtn('validation', 'Data validation', () => ed.parts.features.validation(ed)),
    freeze: tbtn('freeze', 'Freeze panes', (e) => menuAt(e.currentTarget, [
      { label: 'Freeze top row', action: () => ed.freeze('row') }, { label: 'Freeze first column', action: () => ed.freeze('col') }, { label: 'Freeze at selection', action: () => ed.freeze('both') }, '-', { label: 'Unfreeze', action: () => ed.freeze('none') }])),
    grid: tbtn('grid', 'Gridlines', () => ed.tx('Gridlines', () => ed.book.setProp(ed.sheet, 'gridlines', !ed.sheet.gridlines)), { toggle: true }),
    find: tbtn('search', 'Find and replace', () => ed.parts.features.find(ed, false), { key: 'Mod+F' }),
    inspector: tbtn('inspector', 'Format inspector', () => ed.toggleInspector(), { key: 'Mod+1', toggle: true }),
    more: tbtn('more', 'More', (e) => moreMenu(ed, e.currentTarget)),
  };
  const group = (...items) => h('div.tb-group', items);
  const title = h('input.doc-title', { value: ed.meta.name, 'aria-label': 'Workbook name', spellcheck: false, on: {
    change: async (e) => { const v = e.target.value.trim(); if (!v) { e.target.value = ed.meta.name; return; } try { await ed.renameBook(v); } catch { e.target.value = ed.meta.name; } },
    keydown: (e) => { if (e.key === 'Enter' || e.key === 'Escape') { if (e.key === 'Escape') e.target.value = ed.meta.name; e.target.blur(); ed.focusGrid(); } },
  } });
  const status = h('span.save-state', { role: 'status', 'aria-live': 'polite' }, icon('saved', 15), h('span', 'Saved on this UC-1'));
  const back = h('button.tb.back', { type: 'button', 'aria-label': 'All workbooks', 'data-tip': 'All workbooks', on: { click: () => ed.onExit() } }, icon('left'), h('span.tb-label', 'Workbooks'));
  const row1 = h('div.tb-row.top', back, h('div.doc-head', title, status), h('div.tb-spacer'), group(b.find, b.inspector, b.more));
  const row2 = h('div.tb-row.tools',
    group(b.undo, b.redo, b.painter),
    group(fontSel, sizeSel),
    group(b.bold, b.italic, b.underline, b.strike, b.color, b.fill, b.borders),
    group(b.left, b.center, b.right, b.valign, b.wrap, b.merge),
    group(fmtSel, b.currency, b.percent, b.decDec, b.decInc),
    group(b.sum, b.chart, b.pivot, b.table, b.note),
    group(b.sort, b.filter, b.cf, b.dv),
    group(b.freeze, b.grid));
  b.painter.addEventListener('dblclick', () => ed.startPainter(true));
  const el = h('header.toolbar', row1, row2);
  return {
    el, title, status,
    setStatus(kind, msg) {
      status.className = 'save-state ' + kind;
      const text = { saved: 'Saved on this UC-1', saving: 'Saving…', pending: 'Saving…', error: 'Not saved. Retrying…', conflict: 'Changed in another window' }[kind] || '';
      status.replaceChildren(icon(kind === 'error' || kind === 'conflict' ? 'warn' : 'saved', 15), h('span', text));
      status.title = msg || text;
    },
    refresh() {
      const s = st();
      const p = (btn, on) => btn.setAttribute('aria-pressed', String(!!on));
      p(b.bold, s.b); p(b.italic, s.i); p(b.underline, s.u); p(b.strike, s.st); p(b.wrap, s.w);
      p(b.left, s.ha === 'left'); p(b.center, s.ha === 'center'); p(b.right, s.ha === 'right');
      p(b.filter, !!ed.sheet.filter); p(b.grid, ed.sheet.gridlines); p(b.inspector, ed.inspectorOn);
      b.undo.disabled = !ed.book.canUndo(); b.redo.disabled = !ed.book.canRedo();
      fontSel.value = s.ff && FONTS.includes(s.ff) ? s.ff : 'System';
      sizeSel.value = String(s.fs || 11);
      const nf = s.nf || 'General';
      const known = NUMBER_FORMATS.find(([, f]) => f === nf);
      if (known) fmtSel.value = nf; else { fmtSel.querySelector('option[value=custom]').hidden = false; fmtSel.value = 'custom'; }
      b.painter.setAttribute('aria-pressed', String(!!ed.painter));
    },
  };
}

function bordersMenu(ed, anchor) {
  let style = 'thin', color = null;
  const kinds = [['all', 'All borders'], ['outer', 'Outside borders'], ['inner', 'Inside borders'], ['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right'], ['thickOuter', 'Thick outside'], ['doubleBottom', 'Double bottom'], ['none', 'No borders']];
  const preview = (k) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 20 20'); s.setAttribute('width', 20); s.setAttribute('height', 20);
    const lines = { all: 'M3 3h14v14H3zM10 3v14M3 10h14', outer: 'M3 3h14v14H3z', inner: 'M10 3v14M3 10h14', top: 'M3 3h14', bottom: 'M3 17h14', left: 'M3 3v14', right: 'M17 3v14', thickOuter: 'M3 3h14v14H3z', doubleBottom: 'M3 15.5h14M3 18h14', none: '' }[k];
    s.innerHTML = `<path d="M3 3h14v14H3zM10 3v14M3 10h14" stroke="currentColor" stroke-opacity=".25" stroke-dasharray="1 2" fill="none"/><path d="${lines}" stroke="currentColor" stroke-width="${k === 'thickOuter' ? 2.4 : 1.5}" fill="none"/>`;
    return s;
  };
  const styleSel = h('select', { 'aria-label': 'Line style', on: { change: (e) => { style = e.target.value; } } }, [['thin', 'Thin'], ['medium', 'Medium'], ['thick', 'Thick'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['double', 'Double'], ['hair', 'Hairline']].map(([v, n]) => h('option', { value: v }, n)));
  const colorIn = h('input', { type: 'color', value: '#000000', 'aria-label': 'Line colour', on: { input: (e) => { color = e.target.value; } } });
  const grid = h('div.border-grid', kinds.map(([k, n]) => h('button.tb', { type: 'button', 'aria-label': n, 'data-tip': n, on: { click: () => { closePopover(); ed.border(k, style, color); ed.focusGrid(); } } }, preview(k))));
  popover(anchor, h('div.border-pop', grid, h('div.border-opts', h('label.inline', 'Style', styleSel), h('label.inline', 'Colour', colorIn))), { label: 'Borders' });
}

function moreMenu(ed, anchor) {
  const F = ed.parts.features;
  menuAt(anchor, [
    { header: 'File' },
    { label: 'Import file…', icon: 'import', action: () => F.importFile(ed) },
    { label: 'Download as Excel (.xlsx)', icon: 'download', action: () => F.exportXlsx(ed) },
    { label: 'Download sheet as CSV', icon: 'download', action: () => F.exportCsv(ed) },
    { label: 'Print or save as PDF…', icon: 'print', key: 'Mod+P', action: () => F.print(ed) },
    { label: 'Versions…', icon: 'clock', action: () => F.versions(ed) },
    '-',
    { header: 'Data' },
    { label: 'Named ranges…', icon: 'name', action: () => F.names(ed) },
    { label: 'Text to columns…', icon: 'textCols', action: () => F.textToColumns(ed) },
    { label: 'Remove duplicates…', icon: 'dedupe', action: () => F.removeDuplicates(ed) },
    { label: 'Insert function…', icon: 'fx', action: () => F.functionBrowser(ed) },
    { label: 'Refresh pivot tables', icon: 'pivot', action: () => F.refreshPivots(ed) },
    '-',
    { header: 'View' },
    { label: 'Zoom in', action: () => ed.setZoom(ed.zoom * 1.1) },
    { label: 'Zoom out', action: () => ed.setZoom(ed.zoom / 1.1) },
    { label: 'Actual size', action: () => ed.setZoom(1) },
    { label: 'Keyboard shortcuts', action: () => F.shortcuts(ed) },
  ]);
}

export function buildFormulaBar(ed) {
  const name = h('input.name-box', { 'aria-label': 'Name box: type a cell, range or name to go there', spellcheck: false, on: {
    keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); ed.goTo(name.value); } if (e.key === 'Escape') { ed.updateFormulaBar(); ed.focusGrid(); } },
    focus: () => name.select(),
  } });
  const mirror = h('div.fb-mirror', { 'aria-hidden': 'true' });
  const input = h('textarea.fb-input', { rows: 1, spellcheck: false, 'aria-label': 'Formula bar', autocapitalize: 'off' });
  const cancel = h('button.tb.fb-cancel', { type: 'button', 'aria-label': 'Cancel', 'data-tip': 'Cancel (Esc)', hidden: true, on: { pointerdown: (e) => e.preventDefault(), click: () => ed.ce.cancel() } }, icon('close', 16));
  const ok = h('button.tb.fb-ok', { type: 'button', 'aria-label': 'Enter', 'data-tip': 'Enter', hidden: true, on: { pointerdown: (e) => e.preventDefault(), click: () => ed.ce.commit() } }, icon('check', 16));
  const fx = h('button.tb.fb-fx', { type: 'button', 'aria-label': 'Insert function', 'data-tip': 'Insert function', on: { click: () => ed.parts.features.functionBrowser(ed) } }, icon('fx', 17));
  const expand = h('button.tb.fb-expand', { type: 'button', 'aria-label': 'Expand formula bar', 'data-tip': 'Expand formula bar', on: { click: () => { wrap.classList.toggle('tall'); } } }, icon('down', 16));
  const spillNote = h('span.spill-note', { hidden: true }, 'Spilled from a formula');
  const wrap = h('div.fbar', name, h('div.fb-btns', cancel, ok, fx), h('div.fb-field', mirror, input), spillNote, expand);
  return { el: wrap, name, input, mirror, spillNote, editing(on) { cancel.hidden = ok.hidden = !on; } };
}

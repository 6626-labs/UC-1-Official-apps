// The Format inspector on the right, like Numbers: Cell (number formats,
// fill, borders), Text (font, alignment, wrap, rotation), Table (table and
// cell styles) and Chart (when a chart is selected).
import { h, colorGrid, popover, closePopover, tbtn } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { FONTS, SIZES, NUMBER_FORMATS, CURRENCIES, currencyFormat } from './toolbar.js';
import { formatText, FORMATS } from '../engine/numfmt.js';
import { TABLE_STYLES } from '../grid/grid.js';

export const CELL_STYLES = [
  ['Normal', {}], ['Title', { fs: 18, b: true }], ['Heading', { fs: 13, b: true, bb: 'medium #4472c4' }], ['Subheading', { b: true, fc: '#44546a' }],
  ['Total', { b: true, bt: 'thin #4472c4', bb: 'double #4472c4' }], ['Input', { bg: '#ffcc99', fc: '#3f3f76', bt: 'thin #7f7f7f', bb: 'thin #7f7f7f', bl: 'thin #7f7f7f', br: 'thin #7f7f7f' }],
  ['Calculation', { bg: '#f2f2f2', fc: '#fa7d00', b: true, bt: 'thin #7f7f7f', bb: 'thin #7f7f7f', bl: 'thin #7f7f7f', br: 'thin #7f7f7f' }],
  ['Note', { bg: '#ffffcc', bt: 'thin #b2b2b2', bb: 'thin #b2b2b2', bl: 'thin #b2b2b2', br: 'thin #b2b2b2' }],
  ['Good', { bg: '#c6efce', fc: '#006100' }], ['Bad', { bg: '#ffc7ce', fc: '#9c0006' }], ['Neutral', { bg: '#ffeb9c', fc: '#9c5700' }],
  ['Accent', { bg: '#4472c4', fc: '#ffffff', b: true }],
];

export function buildInspector(ed) {
  let tab = 'cell';
  const seg = h('div.segmented', { role: 'tablist' });
  const body = h('div.insp-body');
  const close = h('button.tb.insp-close', { type: 'button', 'aria-label': 'Close inspector', 'data-tip': 'Close', on: { click: () => ed.toggleInspector(false) } }, icon('close', 15));
  const el = h('aside.inspector', { 'aria-label': 'Format inspector' }, h('div.insp-head', seg, close), body);
  const tabs = () => (ed.charts.selected ? [['chart', 'Chart'], ['cell', 'Cell'], ['text', 'Text']] : [['cell', 'Cell'], ['text', 'Text'], ['table', 'Table']]);
  const api = {
    el,
    show(t) { tab = t; api.refresh(); },
    refresh() {
      if (el.hidden) return;
      const list = tabs();
      if (!list.some(([k]) => k === tab)) tab = list[0][0];
      seg.replaceChildren(...list.map(([k, n]) => h('button' + (k === tab ? '.on' : ''), { type: 'button', role: 'tab', 'aria-selected': String(k === tab), on: { click: () => api.show(k) } }, n)));
      const panes = { cell: cellPane, text: textPane, table: tablePane, chart: (e) => e.charts.inspector() };
      body.replaceChildren(panes[tab](ed));
    },
  };
  return api;
}

const section = (title, ...kids) => h('section.insp-sec', h('h3', title), ...kids);
const row = (label, ctrl) => h('label.insp-row', h('span', label), ctrl);

function swatchButton(label, value, onPick, none) {
  const b = h('button.swatch-btn', { type: 'button', 'aria-label': label, style: { background: value || 'transparent' }, class: value ? '' : 'empty' });
  b.addEventListener('click', () => popover(b, colorGrid((c) => { closePopover(); onPick(c); }, { none, label }), { label }));
  return b;
}

function cellPane(ed) {
  const st = ed.activeStyle();
  const nf = st.nf || 'General';
  const cell = ed.sheet.get(ed.sel.r, ed.sel.c);
  const sample = cell && typeof cell.v === 'number' ? cell.v : 1234.5678;
  const cat = categoryOf(nf);
  const catSel = h('select', { 'aria-label': 'Number format', on: { change: (e) => ed.setFormat(e.target.value === 'custom' ? nf : e.target.value) } },
    NUMBER_FORMATS.map(([n, f]) => h('option', { value: f, selected: f === nf }, n)), h('option', { value: 'custom', selected: !NUMBER_FORMATS.some(([, f]) => f === nf) }, 'Custom'));
  const decimals = (nf.split(';')[0].match(/\.(0+)/) || ['', ''])[1].length;
  const dec = h('input', { type: 'number', min: 0, max: 15, value: decimals, 'aria-label': 'Decimal places', on: { change: (e) => ed.decimals(+e.target.value - decimals) } });
  const thousands = h('input', { type: 'checkbox', checked: /#,##0/.test(nf), 'aria-label': 'Thousands separator', on: { change: (e) => ed.setFormat(e.target.checked ? nf.replace(/(^|[^#,])0(\.|;|$|[^0#.,])/, '$1#,##0$2').replace(/(?<![#,])0(?=\.)/, '#,##0') : nf.replace(/#,##0/g, '0')) } });
  const negSel = h('select', { 'aria-label': 'Negative numbers', on: { change: (e) => { const base = nf.split(';')[0]; ed.setFormat({ minus: base, red: `${base};[Red]-${base}`, paren: `${base};(${base})`, redparen: `${base};[Red](${base})` }[e.target.value]); } } },
    [['minus', '-1,234.10'], ['red', '-1,234.10 in red'], ['paren', '(1,234.10)'], ['redparen', '(1,234.10) in red']].map(([v, n]) => h('option', { value: v, selected: negKind(nf) === v }, n)));
  const curSel = h('select', { 'aria-label': 'Currency symbol', on: { change: (e) => ed.setFormat(currencyFormat(e.target.value, decimals)) } }, CURRENCIES.map(([s, n]) => h('option', { value: s, selected: nf.includes('"' + s + '"') }, `${s.trim()} ${n}`)));
  const custom = h('input.mono', { value: nf, 'aria-label': 'Custom format code', spellcheck: false, on: { change: (e) => ed.setFormat(e.target.value || 'General') } });
  const preview = h('div.fmt-preview', formatText(sample, nf) || ' ');
  const detail = [];
  if (cat === 'number' || cat === 'currency' || cat === 'percent' || cat === 'scientific') detail.push(row('Decimals', dec));
  if (cat === 'number' || cat === 'currency') { detail.push(row('Thousands separator', thousands)); detail.push(row('Negative numbers', negSel)); }
  if (cat === 'currency') detail.push(row('Symbol', curSel));
  const fill = swatchButton('Fill colour', st.bg, (c) => ed.applyStyle({ bg: c }, 'Fill'), 'No fill');
  const borderKinds = [['all', 'All'], ['outer', 'Outside'], ['inner', 'Inside'], ['bottom', 'Bottom'], ['none', 'None']];
  let bStyle = 'thin', bColor = null;
  const bStyleSel = h('select', { 'aria-label': 'Border style', on: { change: (e) => { bStyle = e.target.value; } } }, ['thin', 'medium', 'thick', 'dashed', 'dotted', 'double', 'hair'].map((s) => h('option', { value: s }, s[0].toUpperCase() + s.slice(1))));
  const bColorBtn = swatchButton('Border colour', '#000000', (c) => { bColor = c; bColorBtn.style.background = c || ''; }, 'Automatic');
  return h('div',
    section('Data format', catSel, ...detail, row('Format code', custom), preview),
    section('Fill', row('Colour', fill)),
    section('Border', h('div.seg-row', borderKinds.map(([k, n]) => h('button.quiet.small-btn', { type: 'button', on: { click: () => ed.border(k, bStyle, bColor) } }, n))), row('Style', bStyleSel), row('Colour', bColorBtn)),
    section('Cell', h('div.seg-row',
      h('button.quiet.small-btn', { type: 'button', on: { click: () => ed.merge('center') } }, 'Merge'),
      h('button.quiet.small-btn', { type: 'button', on: { click: () => ed.unmerge() } }, 'Unmerge'),
      h('button.quiet.small-btn', { type: 'button', on: { click: () => ed.clearFormats() } }, 'Clear formats'))),
  );
}

function categoryOf(nf) {
  if (nf === 'General') return 'general';
  if (/[ymdhs]/i.test(nf.replace(/"[^"]*"|\[[^\]]*\]/g, ''))) return 'date';
  if (/%/.test(nf)) return 'percent';
  if (/E[+-]/.test(nf)) return 'scientific';
  if (/[$€£¥₹]|"[^"]+"#/.test(nf)) return 'currency';
  if (/[0#]/.test(nf)) return 'number';
  return 'other';
}
function negKind(nf) {
  const p = nf.split(';');
  if (p.length < 2) return 'minus';
  const red = /\[Red\]/i.test(p[1]);
  const paren = /\(/.test(p[1]);
  return red && paren ? 'redparen' : red ? 'red' : paren ? 'paren' : 'minus';
}

function textPane(ed) {
  const st = ed.activeStyle();
  const font = h('select', { 'aria-label': 'Font', on: { change: (e) => ed.applyStyle({ ff: e.target.value === 'System' ? null : e.target.value }, 'Font') } }, FONTS.map((f) => h('option', { value: f, selected: (st.ff || 'System') === f }, f)));
  const size = h('select', { 'aria-label': 'Size', on: { change: (e) => ed.applyStyle({ fs: +e.target.value === 11 ? null : +e.target.value }, 'Font size') } }, SIZES.map((s) => h('option', { value: s, selected: (st.fs || 11) === s }, s + ' pt')));
  const tog = (k, ic, label) => { const b = tbtn(ic, label, () => ed.toggle(k), { toggle: true }); b.setAttribute('aria-pressed', String(!!st[k])); return b; };
  const color = swatchButton('Text colour', st.fc, (c) => ed.applyStyle({ fc: c }, 'Text colour'), 'Automatic');
  const seg = (items, cur, key) => h('div.segmented.icons', items.map(([v, ic, label]) => h('button' + (cur === v ? '.on' : ''), { type: 'button', 'aria-label': label, 'data-tip': label, 'aria-pressed': String(cur === v), on: { click: () => ed.applyStyle({ [key]: v }) } }, icon(ic, 16))));
  const rot = h('input', { type: 'range', min: -90, max: 90, step: 5, value: st.rot && st.rot !== 255 ? st.rot : 0, 'aria-label': 'Rotation', on: { change: (e) => ed.applyStyle({ rot: +e.target.value || null }, 'Rotate text') } });
  const ind = h('input', { type: 'number', min: 0, max: 15, value: st.ind || 0, 'aria-label': 'Indent', on: { change: (e) => ed.applyStyle({ ind: +e.target.value || null }, 'Indent') } });
  const wrap = h('input', { type: 'checkbox', checked: !!st.w, on: { change: (e) => ed.applyStyle({ w: e.target.checked || null }, 'Wrap') } });
  return h('div',
    section('Font', font, h('div.seg-row', size, color), h('div.seg-row', tog('b', 'bold', 'Bold'), tog('i', 'italic', 'Italic'), tog('u', 'underline', 'Underline'), tog('st', 'strike', 'Strikethrough'))),
    section('Alignment',
      seg([[null, 'alignLeft', 'Automatic'], ['left', 'alignLeft', 'Left'], ['center', 'alignCenter', 'Centre'], ['right', 'alignRight', 'Right']].slice(1), st.ha, 'ha'),
      seg([['top', 'alignTop', 'Top'], ['middle', 'alignMiddle', 'Middle'], [null, 'alignBottom', 'Bottom']], st.va || null, 'va'),
      row('Wrap text in cell', wrap), row('Indent', ind), row('Rotation', rot)),
  );
}

function tablePane(ed) {
  const sh = ed.sheet;
  const rg = ed.range;
  const t = sh.tables.find((x) => ed.sel.r >= x.r1 && ed.sel.r <= x.r2 && ed.sel.c >= x.c1 && ed.sel.c <= x.c2);
  const styles = Object.entries(TABLE_STYLES).map(([k, [hd, band]]) => h('button.table-swatch' + (t && t.style === k ? '.on' : ''), { type: 'button', 'aria-label': k + ' table style', 'data-tip': k[0].toUpperCase() + k.slice(1), on: { click: () => ed.parts.features.formatTable(ed, k) } },
    h('span', { style: { background: hd } }), h('span', { style: { background: band || 'transparent' } }), h('span', { style: { background: 'transparent' } }), h('span', { style: { background: band || 'transparent' } })));
  const opts = t ? [
    row('Header row', h('input', { type: 'checkbox', checked: t.header !== false, on: { change: (e) => ed.parts.features.updateTable(ed, t, { header: e.target.checked }) } })),
    row('Alternating rows', h('input', { type: 'checkbox', checked: t.banded !== false, on: { change: (e) => ed.parts.features.updateTable(ed, t, { banded: e.target.checked }) } })),
    h('button.quiet.small-btn', { type: 'button', on: { click: () => ed.parts.features.updateTable(ed, t, null) } }, 'Remove table style'),
  ] : [h('p.muted.small', 'Choose a style to format the selected cells as a table with alternating row colours.')];
  const cellStyles = h('div.cell-styles', CELL_STYLES.map(([n, s]) => h('button.cell-style', { type: 'button', style: { background: s.bg || '', color: s.fc || '', fontWeight: s.b ? 600 : 400 }, on: { click: () => ed.applyStyle((cur) => { const out = {}; for (const k of ['bg', 'fc', 'b', 'i', 'fs', 'bt', 'bb', 'bl', 'br']) out[k] = s[k] ?? null; return out; }, 'Cell style') } }, n)));
  return h('div', section('Table style', h('div.table-styles', styles), ...opts), section('Cell styles', cellStyles));
}

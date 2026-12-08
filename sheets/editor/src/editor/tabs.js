// Sheet tabs (add, rename, reorder by dragging, duplicate, colour, hide,
// delete) and the status bar with selection statistics and zoom.
import { h, menu, menuAt, popover, closePopover, colorGrid, confirmDialog, toast, tbtn } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { sheetJSON } from '../engine/book.js';
import { MAXR, MAXC } from '../engine/core.js';
import { general } from '../engine/numfmt.js';
import { formatValue } from '../engine/numfmt.js';

export function buildTabs(ed) {
  const list = h('div.tab-list', { role: 'tablist', 'aria-label': 'Sheets' });
  const add = tbtn('plus', 'Add sheet', () => addSheet(ed));
  const all = tbtn('list', 'All sheets', (e) => menuAt(e.currentTarget, ed.book.sheets.map((s) => ({ label: s.name + (s.hidden ? ' (hidden)' : ''), checked: s === ed.sheet, action: () => { if (s.hidden) ed.tx('Unhide sheet', () => ed.book.setProp(s, 'hidden', false)); ed.showSheet(s); } }))));
  const stats = h('button.stats', { type: 'button', 'aria-label': 'Selection summary', 'data-tip': 'Choose what the summary shows' });
  const hintEl = h('span.mode-hint');
  let shown = loadShown();
  stats.addEventListener('click', () => menuAt(stats, ['Sum', 'Average', 'Count', 'Numbers', 'Min', 'Max'].map((k) => ({ label: k, checked: shown.includes(k), action: () => { shown = shown.includes(k) ? shown.filter((x) => x !== k) : shown.concat(k); saveShown(shown); t.status(); } }))));
  const zoomBtn = h('button.zoom', { type: 'button', 'aria-label': 'Zoom', 'data-tip': 'Zoom', on: { click: (e) => menuAt(e.currentTarget, [50, 75, 90, 100, 125, 150, 200].map((z) => ({ label: z + '%', checked: Math.round(ed.zoom * 100) === z, action: () => ed.setZoom(z / 100) }))) } });
  const zOut = tbtn('minus', 'Zoom out', () => ed.setZoom(ed.zoom / 1.1));
  const zIn = tbtn('plus', 'Zoom in', () => ed.setZoom(ed.zoom * 1.1));
  const el = h('footer.tabs', h('div.tab-btns', add, all), list, h('div.status', hintEl, stats, h('div.zoom-ctl', zOut, zoomBtn, zIn)));
  let drag = null;
  const t = {
    el,
    refresh() {
      list.replaceChildren(...ed.book.sheets.filter((s) => !s.hidden).map((s) => {
        const tab = h('button.tab' + (s === ed.sheet ? '.on' : ''), { type: 'button', role: 'tab', 'aria-selected': String(s === ed.sheet), draggable: true, title: s.name }, s.color ? h('span.tab-color', { style: { background: s.color } }) : null, h('span.tab-name', s.name));
        tab.addEventListener('click', () => { if (ed.ce.active && ed.ce.text.startsWith('=')) { ed.showSheet(s); ed.ce.el.focus(); return; } ed.showSheet(s); ed.focusGrid(); });
        tab.addEventListener('dblclick', () => rename(ed, s, tab));
        tab.addEventListener('contextmenu', (e) => { e.preventDefault(); tabMenu(ed, s, e.clientX, e.clientY, tab); });
        tab.addEventListener('keydown', (e) => { if (e.key === 'F2' || e.key === 'Enter') { e.preventDefault(); rename(ed, s, tab); } if (e.key === 'ContextMenu') { const r = tab.getBoundingClientRect(); tabMenu(ed, s, r.left, r.top - 4, tab); } });
        tab.addEventListener('dragstart', (e) => { drag = s; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', s.name); });
        tab.addEventListener('dragover', (e) => { if (drag) { e.preventDefault(); tab.classList.add('drop'); } });
        tab.addEventListener('dragleave', () => tab.classList.remove('drop'));
        tab.addEventListener('drop', (e) => { e.preventDefault(); tab.classList.remove('drop'); if (drag && drag !== s) { const to = ed.book.sheets.indexOf(s); ed.tx('Move sheet', () => ed.book.moveSheet(drag, to)); } drag = null; });
        return tab;
      }));
      const on = list.querySelector('.tab.on');
      on && on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      zoomBtn.textContent = Math.round(ed.zoom * 100) + '%';
    },
    status() {
      zoomBtn.textContent = Math.round(ed.zoom * 100) + '%';
      const sh = ed.sheet;
      let sum = 0, count = 0, nums = 0, min = Infinity, max = -Infinity, cells = 0;
      const one = ed.sel.ranges.length === 1 && ed.range.r1 === ed.range.r2 && ed.range.c1 === ed.range.c2;
      if (one) { stats.replaceChildren(); stats.hidden = true; return; }
      for (const rg of ed.sel.ranges) {
        const g = ed.clipped(rg);
        sh.each(g.r1, g.c1, g.r2, g.c2, (cell, r) => {
          if (sh.filterRows.has(r) || sh.hiddenRows.has(r)) return;
          if (++cells > 2e6) return false;
          const v = cell.v;
          if (v === null || v === '') return;
          count++;
          if (typeof v === 'number') { nums++; sum += v; if (v < min) min = v; if (v > max) max = v; }
        });
      }
      const cell = sh.get(ed.sel.r, ed.sel.c);
      const nf = ed.book.style(cell ? cell.s : 0).nf;
      const f = (v) => formatValue(parseFloat(v.toPrecision(15)), nf && !/@/.test(nf) ? nf : 'General').text;
      const parts = [];
      for (const k of shown) {
        if (k === 'Sum' && nums) parts.push(['Sum', f(sum)]);
        if (k === 'Average' && nums) parts.push(['Average', f(sum / nums)]);
        if (k === 'Count' && count) parts.push(['Count', String(count)]);
        if (k === 'Numbers' && nums) parts.push(['Numbers', String(nums)]);
        if (k === 'Min' && nums) parts.push(['Min', f(min)]);
        if (k === 'Max' && nums) parts.push(['Max', f(max)]);
      }
      stats.hidden = !parts.length;
      stats.replaceChildren(...parts.map(([k, v]) => h('span.stat', h('span.stat-k', k), ' ', h('span.stat-v', v))));
    },
    hint(text) { hintEl.textContent = text || ''; },
  };
  return t;
}

function loadShown() { try { return JSON.parse(localStorage.getItem('sheets.stats')) || ['Sum', 'Average', 'Count', 'Min', 'Max']; } catch { return ['Sum', 'Average', 'Count', 'Min', 'Max']; } }
function saveShown(v) { try { localStorage.setItem('sheets.stats', JSON.stringify(v)); } catch { /* private mode */ } }

export function addSheet(ed, index = ed.book.sheets.indexOf(ed.sheet) + 1) {
  let sh;
  ed.tx('Add sheet', () => { sh = ed.book.addSheet(ed.book.uniqueSheetName('Sheet ' + (ed.book.sheets.length + 1)), index); });
  ed.showSheet(sh);
  ed.focusGrid();
}

function rename(ed, s, tab) {
  const input = h('input.tab-edit', { value: s.name, 'aria-label': 'Sheet name' });
  tab.replaceChildren(input);
  input.focus(); input.select();
  let done = false;
  const finish = (save) => {
    if (done) return; done = true;
    const v = input.value.trim();
    if (save && v && v !== s.name) {
      if (/[\\/?*[\]:]/.test(v) || v.length > 31) { toast('Sheet names can have up to 31 characters and cannot use \\ / ? * [ ] :', 'warn'); }
      else if (ed.book.sheetByName(v) && ed.book.sheetByName(v) !== s) toast('Another sheet already has that name.', 'warn');
      else ed.tx('Rename sheet', () => ed.book.renameSheet(s, v));
    }
    ed.tabs.refresh();
    ed.focusGrid();
  };
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
  input.addEventListener('blur', () => finish(true));
}

function tabMenu(ed, s, x, y, tab) {
  const book = ed.book;
  const visible = book.sheets.filter((x) => !x.hidden);
  menu([
    { label: 'Rename', action: () => rename(ed, s, tab) },
    { label: 'Duplicate', action: () => { let n; ed.tx('Duplicate sheet', () => { const j = sheetJSON(s); n = book.addSheet(book.uniqueSheetName(s.name + ' copy'), book.sheets.indexOf(s) + 1, j); }); ed.showSheet(n); } },
    { label: 'Insert sheet', action: () => addSheet(ed, book.sheets.indexOf(s)) },
    { label: 'Tab colour', submenu: [{ label: 'None', action: () => ed.tx('Tab colour', () => book.setProp(s, 'color', null)) }, ...['#e74c3c', '#e67e22', '#f1c40f', '#27ae60', '#16a085', '#2980b9', '#8e44ad', '#7f8c8d'].map((c) => ({ label: '●  ' + { '#e74c3c': 'Red', '#e67e22': 'Orange', '#f1c40f': 'Yellow', '#27ae60': 'Green', '#16a085': 'Teal', '#2980b9': 'Blue', '#8e44ad': 'Purple', '#7f8c8d': 'Grey' }[c], action: () => ed.tx('Tab colour', () => book.setProp(s, 'color', c)) }))] },
    '-',
    { label: 'Move left', disabled: book.sheets.indexOf(s) === 0, action: () => ed.tx('Move sheet', () => book.moveSheet(s, book.sheets.indexOf(s) - 1)) },
    { label: 'Move right', disabled: book.sheets.indexOf(s) === book.sheets.length - 1, action: () => ed.tx('Move sheet', () => book.moveSheet(s, book.sheets.indexOf(s) + 1)) },
    { label: 'Hide', disabled: visible.length < 2, action: () => { ed.tx('Hide sheet', () => book.setProp(s, 'hidden', true)); if (s === ed.sheet) ed.showSheet(book.sheets.find((x) => !x.hidden)); } },
    { label: 'Unhide…', disabled: visible.length === book.sheets.length, submenu: book.sheets.filter((x) => x.hidden).map((x) => ({ label: x.name, action: () => { ed.tx('Unhide sheet', () => book.setProp(x, 'hidden', false)); ed.showSheet(x); } })) },
    '-',
    { label: 'Delete', danger: true, disabled: book.sheets.length < 2, action: async () => {
      const used = s.usedSize();
      if (used.rows && !(await confirmDialog(`Delete “${s.name}”?`, 'Formulas that refer to this sheet will show #REF!. You can undo this.', 'Delete', true))) return;
      const i = book.sheets.indexOf(s);
      ed.tx('Delete sheet', () => book.removeSheet(s));
      ed.showSheet(book.sheets[Math.max(0, i - 1)]);
    } },
  ], x, y);
}

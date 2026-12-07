// The workbook library: a source list (all, folders, Recently deleted) and
// a grid of workbook cards with previews.
import { h, dialog, menu, toast, confirmDialog, promptDialog, tbtn, download } from './ui/dom.js';
import { icon } from './ui/icons.js';
import { api, createBook, loadBook } from './api.js';
import { TEMPLATES } from './templates.js';
import { readFile, loadXlsx } from './editor/features.js';
import { Book } from './engine/book.js';

const pref = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

export async function showLibrary(root, open) {
  let lib = { folders: [], books: [], deleted: [] };
  let view = pref('sheets.view', 'grid'), place = 'all', query = '', sort = pref('sheets.sort', 'date');
  const side = h('nav.lib-side', { 'aria-label': 'Folders' });
  const main = h('main.lib-main');
  const search = h('input.lib-search', { type: 'search', placeholder: 'Search workbooks', 'aria-label': 'Search workbooks', on: { input: (e) => { query = e.target.value.trim().toLowerCase(); draw(); } } });
  const newBtn = h('button.lib-new', { type: 'button', on: { click: () => chooseTemplate() } }, icon('plus', 16), 'New workbook');
  const importBtn = h('button.quiet', { type: 'button', on: { click: () => importInto() } }, icon('import', 16), 'Import');
  const viewSeg = h('div.segmented.icons', { role: 'group', 'aria-label': 'View' },
    h('button', { type: 'button', 'aria-label': 'Grid', 'data-tip': 'Grid', on: { click: () => { view = 'grid'; setPref('sheets.view', view); draw(); } } }, icon('grid4', 16)),
    h('button', { type: 'button', 'aria-label': 'List', 'data-tip': 'List', on: { click: () => { view = 'list'; setPref('sheets.view', view); draw(); } } }, icon('list', 16)));
  const sortSel = h('select.lib-sort', { 'aria-label': 'Sort by', on: { change: (e) => { sort = e.target.value; setPref('sheets.sort', sort); draw(); } } }, h('option', { value: 'date', selected: sort === 'date' }, 'Date edited'), h('option', { value: 'name', selected: sort === 'name' }, 'Name'));
  // On narrow screens the source list becomes a menu.
  const placeSel = h('select.lib-place', { 'aria-label': 'Show', on: { change: (e) => { place = e.target.value; draw(); } } });
  const bar = h('header.lib-bar', h('h1.lib-title', 'Sheets'), placeSel, search, h('div.tb-spacer'), sortSel, viewSeg, importBtn, newBtn);
  const status = h('p.lib-note', icon('saved', 14), 'Workbooks are saved on this UC-1. Editing happens in this browser.');
  root.replaceChildren(h('div.library', bar, h('div.lib-body', side, h('div.lib-content', main, status))));

  async function load() {
    try { lib = await api.library(); } catch (e) { main.replaceChildren(h('p.err', { role: 'alert' }, e.message)); return; }
    draw();
  }
  function drawSide() {
    placeSel.replaceChildren(h('option', { value: 'all' }, 'All workbooks'), ...lib.folders.map((f) => h('option', { value: 'f:' + f.id }, f.name)), h('option', { value: 'deleted' }, 'Recently deleted'));
    placeSel.value = place;
    const item = (id, label, ic, count) => h('button.side-item' + (place === id ? '.on' : ''), { type: 'button', 'aria-current': place === id ? 'page' : null, on: { click: () => { place = id; draw(); }, contextmenu: (e) => { if (!id.startsWith('f:')) return; e.preventDefault(); folderMenu(id.slice(2), e.clientX, e.clientY); } } }, icon(ic, 17), h('span', label), count != null ? h('span.side-count', String(count)) : null);
    side.replaceChildren(
      h('div.side-head', 'Library'),
      item('all', 'All workbooks', 'sheet', lib.books.length),
      h('div.side-head', 'Folders', h('button.tb.side-add', { type: 'button', 'aria-label': 'New folder', 'data-tip': 'New folder', on: { click: newFolder } }, icon('plus', 15))),
      ...lib.folders.map((f) => item('f:' + f.id, f.name, 'folder', lib.books.filter((b) => b.folder === f.id).length)),
      lib.folders.length ? null : h('p.side-empty', 'No folders yet.'),
      h('div.side-sep'),
      item('deleted', 'Recently deleted', 'trash', lib.deleted.length || null));
  }
  function draw() {
    drawSide();
    for (const b of viewSeg.children) b.setAttribute('aria-pressed', String((b.getAttribute('aria-label') === 'Grid') === (view === 'grid')));
    let books = place === 'deleted' ? lib.deleted : place === 'all' ? lib.books : lib.books.filter((b) => b.folder === place.slice(2));
    if (query) books = books.filter((b) => b.name.toLowerCase().includes(query));
    books = [...books].sort(sort === 'name' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => b.updated.localeCompare(a.updated));
    const heading = place === 'all' ? 'All workbooks' : place === 'deleted' ? 'Recently deleted' : lib.folders.find((f) => 'f:' + f.id === place)?.name || '';
    const sub = place === 'deleted' ? h('p.muted.small', 'Workbooks here are removed for good after 30 days.') : null;
    if (!books.length) {
      main.replaceChildren(...[h('h2.lib-h', heading), sub, h('div.lib-empty', icon(place === 'deleted' ? 'trash' : 'sheet', 40),
        h('p', query ? 'No workbooks match your search.' : place === 'deleted' ? 'Nothing was deleted recently.' : 'No workbooks here yet.'),
        place !== 'deleted' && !query ? h('div.actions', h('button', { type: 'button', on: { click: () => chooseTemplate() } }, 'New workbook'), h('button.quiet', { type: 'button', on: { click: importInto } }, 'Import a file')) : null)].filter(Boolean));
      return;
    }
    const cards = books.map((b) => card(b));
    main.replaceChildren(...[h('h2.lib-h', heading), sub, h(view === 'grid' ? 'div.cards' : 'div.rows', { role: 'list' }, cards)].filter(Boolean));
  }
  function card(b) {
    const deleted = place === 'deleted';
    const when = new Date(b.updated);
    const date = when.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: when.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) + ' ' + when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const thumb = b.thumb ? h('img', { src: api.thumbURL(b.id, b.updated), alt: '', loading: 'lazy', on: { error: (e) => e.target.replaceWith(h('div.thumb-blank', icon('sheet', 30))) } }) : h('div.thumb-blank', icon('sheet', 30));
    const el = h('div.card-book', { role: 'listitem', tabindex: 0, 'aria-label': b.name },
      h('div.thumb', thumb), h('div.card-meta', h('div.card-name', b.name), h('div.card-date', date + (b.size ? ' · ' + size(b.size) : ''))),
      h('button.tb.card-more', { type: 'button', 'aria-label': 'Actions for ' + b.name, on: { click: (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); bookMenu(b, r.left, r.bottom + 4); } } }, icon('more', 16)));
    el.addEventListener('click', () => (deleted ? bookMenu(b, ...center(el)) : open(b.id)));
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); deleted ? bookMenu(b, ...center(el)) : open(b.id); } if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleted ? purge(b) : trash(b); } if (e.key === 'ContextMenu') { e.preventDefault(); bookMenu(b, ...center(el)); } });
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); bookMenu(b, e.clientX, e.clientY); });
    return el;
  }
  const center = (el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  const size = (n) => (n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  function bookMenu(b, x, y) {
    if (place === 'deleted') {
      menu([{ label: 'Restore', icon: 'restore', action: async () => { await act(() => api.restore(b.id)); toast(`“${b.name}” is back.`); } }, '-', { label: 'Delete permanently…', icon: 'trash', danger: true, action: () => purge(b) }], x, y);
      return;
    }
    menu([
      { label: 'Open', action: () => open(b.id) },
      { label: 'Rename…', icon: 'pencil', action: async () => { const n = await promptDialog('Rename workbook', 'Name', b.name, 'Rename'); if (n && n.trim()) act(() => api.update(b.id, { name: n.trim() })); } },
      { label: 'Duplicate', icon: 'duplicate', action: () => act(() => api.duplicate(b.id)) },
      { label: 'Move to', icon: 'folder', submenu: [{ label: 'No folder', checked: !b.folder, action: () => act(() => api.update(b.id, { folder: '' })) }, ...lib.folders.map((f) => ({ label: f.name, checked: b.folder === f.id, action: () => act(() => api.update(b.id, { folder: f.id })) }))] },
      { label: 'Download as Excel', icon: 'download', action: () => exportBook(b) },
      '-',
      { label: 'Move to Recently deleted', icon: 'trash', danger: true, action: () => trash(b) },
    ], x, y);
  }
  async function act(fn) { try { await fn(); await load(); } catch (e) { toast(e.message, 'error'); } }
  async function trash(b) { await act(() => api.trash(b.id)); toast(`Moved “${b.name}” to Recently deleted.`); }
  async function purge(b) { if (await confirmDialog(`Delete “${b.name}” permanently?`, 'The workbook and its versions are removed from this UC-1. This cannot be undone.', 'Delete', true)) act(() => api.purge(b.id)); }
  async function exportBook(b) {
    try {
      const [{ book }, X] = await Promise.all([loadBook(b.id), loadXlsx()]);
      const bk = book || Book.blank();
      bk.rebuild();
      download(new Blob([X.writeXlsx(bk)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), b.name.replace(/[\\/:*?"<>|]/g, '-') + '.xlsx');
    } catch (e) { toast(e.message || 'The workbook could not be exported.', 'error'); }
  }
  async function newFolder() {
    const n = await promptDialog('New folder', 'Folder name', '', 'Create');
    if (n && n.trim()) act(async () => { const f = await api.addFolder(n.trim()); place = 'f:' + f.id; });
  }
  function folderMenu(id, x, y) {
    const f = lib.folders.find((x) => x.id === id);
    menu([
      { label: 'Rename…', action: async () => { const n = await promptDialog('Rename folder', 'Folder name', f.name, 'Rename'); if (n && n.trim()) act(() => api.renameFolder(id, n.trim())); } },
      { label: 'Delete folder…', danger: true, action: async () => { if (await confirmDialog(`Delete the folder “${f.name}”?`, 'The workbooks in it stay in your library.', 'Delete folder', true)) { place = 'all'; act(() => api.deleteFolder(id)); } } },
    ], x, y);
  }
  const folderId = () => (place.startsWith('f:') ? place.slice(2) : '');
  function chooseTemplate() {
    const grid = h('div.templates', TEMPLATES.map((t) => h('button.template', { type: 'button', on: { click: async () => { close(); await createFrom(t); } } }, h('div.template-art', templateArt(t.id)), h('b', t.name), h('span.muted.small', t.desc))));
    const { close } = dialog({ title: 'New workbook', width: 720, body: grid, actions: [{ label: 'Cancel' }] });
  }
  async function createFrom(t) {
    try {
      const book = t.make();
      const meta = await createBook(t.id === 'blank' ? 'Untitled workbook' : t.name, book, folderId());
      open(meta.id);
    } catch (e) { toast(e.message, 'error'); }
  }
  async function importInto() {
    const { pickFile } = await import('./ui/dom.js');
    const f = await pickFile('.xlsx,.xlsm,.csv,.tsv,.txt,.ods');
    if (!f) return;
    try {
      toast('Importing ' + f.name + '…', 'info', 1500);
      const book = await readFile(f);
      const meta = await createBook(f.name.replace(/\.[^.]+$/, '') || 'Imported workbook', book, folderId());
      open(meta.id);
    } catch (e) { console.error(e); toast(e.message || 'That file could not be imported.', 'error', 6000); }
  }
  // Drop a file anywhere on the library to import it.
  root.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); root.classList.add('dropping'); } });
  root.addEventListener('dragleave', () => root.classList.remove('dropping'));
  root.addEventListener('drop', async (e) => {
    e.preventDefault(); root.classList.remove('dropping');
    const f = e.dataTransfer.files[0];
    if (!f) return;
    try { const book = await readFile(f); const meta = await createBook(f.name.replace(/\.[^.]+$/, ''), book, folderId()); open(meta.id); } catch (err) { toast(err.message || 'That file could not be imported.', 'error'); }
  });
  main.replaceChildren(h('p.muted', 'Loading…'));
  await load();
}

function templateArt(id) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 120 80');
  const art = {
    blank: '<rect x="8" y="8" width="104" height="64" rx="4" fill="var(--paper)" stroke="var(--border)"/><path d="M8 24h104M8 40h104M8 56h104M34 8v64M60 8v64M86 8v64" stroke="var(--border)"/>',
    budget: '<rect x="8" y="8" width="104" height="64" rx="4" fill="var(--paper)" stroke="var(--border)"/><rect x="8" y="8" width="104" height="12" rx="4" fill="#2f5597"/><path d="M16 30h30M16 40h26M16 50h34M16 60h22" stroke="#9aa7bd" stroke-width="3"/><rect x="66" y="44" width="8" height="20" fill="#0a84ff"/><rect x="78" y="34" width="8" height="30" fill="#34c759"/><rect x="90" y="50" width="8" height="14" fill="#0a84ff"/>',
    invoice: '<rect x="20" y="6" width="80" height="68" rx="4" fill="var(--paper)" stroke="var(--border)"/><text x="28" y="22" font-size="10" font-weight="700" fill="#2f5597">INVOICE</text><path d="M28 32h40M28 42h64M28 50h64M28 58h64" stroke="#9aa7bd" stroke-width="2.5"/><path d="M70 66h22" stroke="#2f5597" stroke-width="3"/>',
    expenses: '<rect x="8" y="8" width="104" height="64" rx="4" fill="var(--paper)" stroke="var(--border)"/><rect x="8" y="8" width="70" height="12" fill="#2f5597"/><path d="M14 30h56M14 40h56M14 50h56M14 60h56" stroke="#9aa7bd" stroke-width="3"/><circle cx="96" cy="42" r="12" fill="none" stroke="#ff9f0a" stroke-width="6"/><path d="M96 30a12 12 0 0 1 11 16" fill="none" stroke="#0a84ff" stroke-width="6"/>',
    tracker: '<rect x="8" y="8" width="104" height="64" rx="4" fill="var(--paper)" stroke="var(--border)"/><rect x="8" y="8" width="104" height="12" rx="4" fill="#2f5597"/><path d="M14 30h30M14 42h30M14 54h30M14 66h30" stroke="#9aa7bd" stroke-width="3"/><rect x="54" y="26" width="26" height="8" rx="2" fill="#c6efce"/><rect x="54" y="38" width="26" height="8" rx="2" fill="#ffeb9c"/><rect x="86" y="27" width="20" height="6" fill="#34c759"/><rect x="86" y="39" width="12" height="6" fill="#34c759"/>',
    loan: '<rect x="8" y="8" width="104" height="64" rx="4" fill="var(--paper)" stroke="var(--border)"/><rect x="14" y="16" width="34" height="8" rx="2" fill="#eef4ff" stroke="#9db3e0"/><rect x="14" y="28" width="34" height="8" rx="2" fill="#eef4ff" stroke="#9db3e0"/><path d="M14 48h34" stroke="#1d1d1f" stroke-width="3"/><path d="M58 16h48M58 26h48M58 36h48M58 46h48M58 56h48M58 66h48" stroke="#9aa7bd" stroke-width="2"/>',
    sales: '<rect x="8" y="8" width="104" height="64" rx="4" fill="var(--paper)" stroke="var(--border)"/><path d="M16 62V50M26 62V44M36 62V40M46 62V34M56 62V30" stroke="#0a84ff" stroke-width="6"/><path d="M66 56 78 44l10 6 18-22" fill="none" stroke="#34c759" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>',
  }[id];
  s.innerHTML = art || '';
  return s;
}

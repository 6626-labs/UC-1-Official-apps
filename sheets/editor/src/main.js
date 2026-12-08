// Sheets for the UC-1: entry point. The library is the home page; a
// workbook opens at ?book=<id>.
import { h, tooltips, toast, dialog } from './ui/dom.js';
import { api, loadBook, Saver } from './api.js';
import { Book } from './engine/book.js';
import { showLibrary } from './library.js';
import { Editor } from './editor/editor.js';
import { buildToolbar, buildFormulaBar } from './editor/toolbar.js';
import { buildTabs } from './editor/tabs.js';
import { buildInspector } from './editor/inspector.js';
import { buildCharts } from './editor/charts.js';
import * as features from './editor/features.js';
import { SheetsEngine } from './engine/exports.js';

window.SheetsEngine = SheetsEngine;

const root = document.getElementById('app');
let current = null;

function route() {
  const id = new URLSearchParams(location.search).get('book');
  if (current) { current.destroy(); current = null; }
  if (id) openBook(id); else { document.title = 'Sheets'; showLibrary(root, go); }
}
function go(id) {
  history.pushState(null, '', id ? '?book=' + encodeURIComponent(id) : './');
  route();
}
window.addEventListener('popstate', async () => {
  if (current && current.saver) await current.saver.flush();
  route();
});

async function openBook(id) {
  root.replaceChildren(h('div.loading-book', h('div.spinner'), h('p', 'Opening workbook…')));
  let meta, book;
  try { ({ meta, book } = await loadBook(id)); } catch (e) {
    root.replaceChildren(h('div.lib-empty', h('p', e.status === 404 ? 'This workbook no longer exists. It may have been deleted.' : e.message), h('button', { type: 'button', on: { click: () => go(null) } }, 'Back to workbooks')));
    return;
  }
  if (!book) book = Book.blank();
  const t0 = performance.now();
  book.rebuild();
  book.undoStack = []; book.redoStack = [];
  book.resetTracking();
  console.info(`Sheets: calculated in ${Math.round(performance.now() - t0)} ms`);
  document.title = `Sheets — ${meta.name}`;
  let ed;
  const saver = new Saver(meta, book, {
    onStatus: (kind, msg) => {
      ed && ed.toolbar.setStatus(kind, msg);
      if (kind === 'conflict') dialog({ title: 'Changed in another window', body: h('p', msg + ' Your latest changes in this window were not saved.'), actions: [{ label: 'Reload', primary: true, action: () => location.reload() }] });
      if (kind === 'error') toast((msg || 'Not saved.') + ' Sheets keeps trying; your changes stay in this window.', 'error', 5000);
    },
    thumb: () => new Promise((res) => { try { ed.grid.thumbnail().toBlob(res, 'image/png'); } catch { res(null); } }),
  });
  ed = new Editor(root, { meta, book, saver, onExit: async () => { await saver.flush(); go(null); } });
  ed.renameBook = async (name) => {
    const m = await api.update(meta.id, { name });
    meta.name = m.name; ed.meta.name = m.name;
    document.title = `Sheets — ${m.name}`;
  };
  ed.mount({
    toolbar: buildToolbar, formulaBar: buildFormulaBar, tabs: buildTabs, inspector: buildInspector, charts: buildCharts, features,
  });
  current = ed;
  ed.saver = saver;
  // A thumbnail for workbooks that do not have one yet.
  if (!meta.thumb) setTimeout(() => saver.sendThumb(), 1500);
  window.__sheets = ed; // for diagnostics in the console
}

window.addEventListener('beforeunload', (e) => {
  if (current && current.saver && (current.book.dirty || current.saver.busy)) {
    current.saver.beacon();
    if (current.book.dirty) { e.preventDefault(); e.returnValue = ''; }
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && current && current.saver) current.saver.flush();
});

tooltips();
route();

// Pixel Editor page: the library, the editor, drawing tools, the timeline and
// export. Pixel maths is in model.js and the encoders in codec.js.
import * as M from './model.js';
import { encodeApng, encodeGif, encodePng } from './codec.js';

const $ = (id) => document.getElementById(id);
const KEEP = Symbol('keep');
const FPS_CHOICES = [4, 6, 8, 10, 12, 15, 24, 30];
const ZOOMS = [1, 2, 3, 4, 6, 8, 10, 12, 16, 24, 32];
const TOOLS = [
  { id: 'pencil', label: 'Pencil', key: 'p', help: 'Click or drag to draw with the colour.', icon: '<path d="M11.5 2.5l2 2L6 12l-2.8.8L4 10z"/>' },
  { id: 'eraser', label: 'Eraser', key: 'e', help: 'Drag to make pixels transparent.', icon: '<path d="M3 11.5 8.5 6l4 4-3 3H5.5zM7 13.5h6"/>' },
  { id: 'fill', label: 'Fill', key: 'g', help: 'Click to fill the area of one colour.', icon: '<path d="M3.5 7.5 8 3l4.5 4.5-4 4.5zM12.5 9.5s-1 1.3-1 2a1 1 0 0 0 2 0c0-.7-1-2-1-2z"/>' },
  { id: 'pick', label: 'Eyedropper', key: 'i', help: 'Click a pixel to take its colour.', icon: '<path d="M10.5 2.5l3 3-1.5 1.5-3-3zM8.5 4.5 3 10v3h3l5.5-5.5"/>' },
  { id: 'line', label: 'Line', key: 'l', help: 'Drag from one end to the other.', icon: '<path d="M3 13 13 3"/>' },
  { id: 'rect', label: 'Rectangle', key: 'r', help: 'Drag to draw the outline of a rectangle.', icon: '<rect x="2.5" y="3.5" width="11" height="9" rx=".5"/>' },
  { id: 'ellipse', label: 'Ellipse', key: 'o', help: 'Drag to draw the outline of an ellipse.', icon: '<circle cx="8" cy="8" r="5.5"/>' },
  { id: 'select', label: 'Select', key: 'm', help: 'Drag a box. Delete clears it; Move moves it.', icon: '<path d="M3 3h10v10H3z" stroke-dasharray="2 2"/>' },
  { id: 'move', label: 'Move', key: 'v', help: 'Drag inside the selection to move its pixels.', icon: '<path d="M8 2v12M2 8h12M5.5 4.5 8 2l2.5 2.5M5.5 11.5 8 14l2.5-2.5M4.5 5.5 2 8l2.5 2.5M11.5 5.5 14 8l-2.5 2.5"/>' },
  { id: 'zoom', label: 'Zoom', key: 'z', help: 'Click to zoom in; hold Alt to zoom out.', icon: '<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>' },
];
const svg = (inner) => `<svg class="uc-i" viewBox="0 0 16 16" aria-hidden="true">${inner}</svg>`;
const ICON_EYE = svg('<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>');
const ICON_PLAY = svg('<path d="M5 3.2v9.6L13 8z"/>');
const ICON_STOP = svg('<rect x="4" y="4" width="8" height="8" rx="1"/>');
const ICON_NEW = svg('<path d="M8 3v10M3 8h10"/>');

// --- small helpers ---------------------------------------------------------

function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'value') node.value = v;
    else if (k === 'checked' || k === 'hidden' || k === 'disabled') node[k] = !!v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    if (typeof kid === 'string' && kid.startsWith('<svg')) {
      const t = document.createElement('template');
      t.innerHTML = kid;
      node.append(t.content);
      continue;
    }
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.textContent = ''; }, 4000);
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function errorText(e) {
  return (e && e.message) ? e.message.trim() : 'Something went wrong.';
}

async function api(method, path, body) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  if (!res.ok) {
    const err = new Error((await res.text()).trim() || res.statusText);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

// Put RGBA bytes on a canvas at its own size (pixel for pixel).
function paint(canvas, rgba, w, h) {
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!rgba) { ctx.clearRect(0, 0, w, h); return; }
  ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
}

function safeName(name) {
  return (name || 'sprite').replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-') || 'sprite';
}

// --- dialogs -----------------------------------------------------------------

let activeDialog = null;

// A centred card over a dimmed page. actions[0] is the main button. A
// run(ctx) can call ctx.close(value) itself, or return KEEP to stay open.
function openDialog({ title, body, actions, onClose, focus }) {
  closeDialog(null);
  $('dialog-title').textContent = title;
  $('dialog-body').replaceChildren(...[body].flat());
  const row = $('dialog-actions');
  row.replaceChildren();
  const ctx = { close: (v) => closeDialog(v) };
  for (const a of actions) {
    const btn = el('button', {
      type: 'button',
      class: a.danger ? 'danger' : a.primary ? '' : 'quiet',
      onclick: () => {
        const out = a.run ? a.run(ctx) : a.value;
        if (out && typeof out.then === 'function') {
          out.then(finish, () => finish(KEEP));
          return;
        }
        if (out === KEEP) return;
        if (a.run === undefined || out !== undefined) closeDialog(out ?? a.value ?? null);
      },
    }, a.label);
    row.append(btn);
  }
  $('scrim').hidden = false;
  $('dialog').hidden = false;
  const token = {};
  activeDialog = { onClose, token };
  const finish = (v) => {
    if (v === KEEP) return;
    if (activeDialog && activeDialog.token === token) closeDialog(v ?? null);
  };
  const first = focus ? $('dialog-body').querySelector(focus) : null;
  (first || row.querySelector('button') || $('dialog')).focus();
  return ctx;
}

function closeDialog(value) {
  if (!activeDialog) return;
  const d = activeDialog;
  activeDialog = null;
  $('scrim').hidden = true;
  $('dialog').hidden = true;
  if (d.onClose) d.onClose();
}

// --- library -----------------------------------------------------------------

const lib = { list: [], view: 'grid', search: '', sort: 'recent', thumbs: new Map() };

async function showLibrary() {
  $('library').hidden = false;
  $('editor').hidden = true;
  try {
    lib.list = await api('GET', 'sprites');
  } catch (e) {
    toast('Could not load your sprites: ' + errorText(e));
  }
  renderLibrary();
}

function visibleSprites() {
  const q = lib.search.trim().toLowerCase();
  let items = lib.list.filter((s) => s.name.toLowerCase().includes(q));
  if (lib.sort === 'name') items = [...items].sort((a, b) => a.name.localeCompare(b.name));
  return items;
}

function renderLibrary() {
  const grid = $('grid');
  const items = visibleSprites();
  const hasAny = lib.list.length > 0;
  $('blank').hidden = items.length > 0;
  grid.hidden = items.length === 0;
  grid.className = 'px-grid' + (lib.view === 'list' ? ' rows' : '');
  if (!hasAny) {
    $('blank-text').textContent = 'No sprites here yet.';
    $('blank-actions').replaceChildren(
      el('button', { type: 'button', onclick: () => openNewDialog() }, 'New sprite'),
      el('button', { type: 'button', class: 'quiet', onclick: () => $('import-file').click() }, 'Import'),
    );
    $('blank-hint').textContent = 'Import a PNG, GIF or WebP picture to start from it. Only its first frame comes in.';
    $('blank-actions').hidden = false;
  } else {
    $('blank-text').textContent = `No sprite matches “${lib.search.trim()}”.`;
    $('blank-actions').replaceChildren();
    $('blank-actions').hidden = true;
    $('blank-hint').textContent = '';
  }
  grid.replaceChildren(...items.map((s) => (lib.view === 'list' ? rowItem(s) : cardItem(s))));
  loadThumbs();
}

function thumbHolder(s, big) {
  const box = el('div', { class: 'px-thumb-box' });
  const c = el('canvas', { 'aria-hidden': 'true', 'data-id': s.id, 'data-updated': s.updated, 'data-big': big ? '1' : '0' });
  box.append(c);
  return box;
}

function cardItem(s) {
  const card = el('button', {
    type: 'button', class: 'px-card',
    onclick: () => { location.hash = '#/sprite/' + s.id; },
  },
    thumbHolder(s, true),
    el('b', { text: s.name }),
    el('span', { text: `${s.width} × ${s.height} px · ${s.frames} ${s.frames === 1 ? 'frame' : 'frames'}` }),
  );
  return card;
}

function rowItem(s) {
  return el('button', {
    type: 'button', class: 'px-row-item',
    onclick: () => { location.hash = '#/sprite/' + s.id; },
  },
    thumbHolder(s, false),
    el('b', { text: s.name }),
    el('span', { text: `${s.width} × ${s.height} px` }),
    el('span', { text: `${s.frames} ${s.frames === 1 ? 'frame' : 'frames'}` }),
    el('span', { text: formatWhen(s.updated) }),
  );
}

function formatWhen(iso) {
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

// Thumbnails load one at a time after the list is drawn: the first frame of
// each sprite, composited from its visible layers.
let thumbQueue = [];
let thumbBusy = false;
function loadThumbs() {
  thumbQueue = [...document.querySelectorAll('#grid canvas[data-id]')];
  if (!thumbBusy) pumpThumbs();
}

async function pumpThumbs() {
  thumbBusy = true;
  while (thumbQueue.length) {
    const c = thumbQueue.shift();
    if (!c.isConnected) continue;
    const key = c.dataset.id + ':' + c.dataset.updated;
    try {
      let t = lib.thumbs.get(key);
      if (!t) {
        const doc = await api('GET', 'sprites/' + c.dataset.id);
        const cels = doc.frames[0].cels.map((b) => M.fromBase64(b));
        const rgba = M.composite(cels, doc.layers, doc.width, doc.height);
        t = { rgba, w: doc.width, h: doc.height };
        lib.thumbs.set(key, t);
      }
      if (!c.isConnected) continue;
      const big = c.dataset.big === '1';
      const s = Math.max(1, Math.floor((big ? 112 : 40) / t.w));
      paint(c, t.rgba, t.w, t.h);
      c.style.width = t.w * s + 'px';
      c.style.height = t.h * s + 'px';
    } catch {
      // A sprite that cannot be read keeps its empty box.
    }
  }
  thumbBusy = false;
}

function openNewDialog() {
  const name = el('input', { type: 'text', value: 'Untitled', maxlength: 80, 'aria-label': 'Sprite name', id: 'new-name' });
  const sizeOpts = (v) => [8, 16, 32, 64].map((n) => el('option', { value: n, selected: n === v }, `${n} px`));
  const w = el('select', { id: 'new-w', 'aria-label': 'Width' }, sizeOpts(16));
  const h = el('select', { id: 'new-h', 'aria-label': 'Height' }, sizeOpts(16));
  const err = el('p', { class: 'err', role: 'alert', hidden: true });
  const body = el('div', {},
    el('label', { for: 'new-name', style: 'margin-top:0' }, 'Name'), name,
    el('div', { class: 'px-two' },
      el('div', {}, el('label', { for: 'new-w' }, 'Width'), w),
      el('div', {}, el('label', { for: 'new-h' }, 'Height'), h)),
    el('p', { class: 'muted', style: 'margin-top:10px' }, 'Sizes from 8 to 64 pixels. You can draw in any colour; the palette holds 16 to start.'),
    err,
  );
  openDialog({
    title: 'New sprite',
    body,
    focus: '#new-name',
    actions: [
      {
        label: 'New sprite', primary: true,
        run: async (ctx) => {
          const nm = name.value.trim() || 'Untitled';
          try {
            const made = await api('POST', 'sprites', { name: nm, width: Number(w.value), height: Number(h.value) });
            ctx.close(made.id);
            location.hash = '#/sprite/' + made.id;
          } catch (e) {
            err.textContent = errorText(e);
            err.hidden = false;
            return KEEP;
          }
          return undefined;
        },
      },
      { label: 'Cancel', value: null },
    ],
  });
}

async function importPicture(file) {
  if (!file) return;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    toast('That file is not a picture this app can read.');
    return;
  }
  if (bitmap.width > 64 || bitmap.height > 64) {
    toast(`Pictures up to 64 × 64 px can be imported. This one is ${bitmap.width} × ${bitmap.height}.`);
    bitmap.close?.();
    return;
  }
  const w = Math.max(8, bitmap.width), h = Math.max(8, bitmap.height);
  const name = (file.name || 'Imported').replace(/\.[^.]+$/, '').slice(0, 80) || 'Imported';
  try {
    const made = await api('POST', 'sprites', { name, width: w, height: h });
    // Draw the picture onto a transparent canvas of the sprite's size.
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    const ox = Math.floor((w - bitmap.width) / 2), oy = Math.floor((h - bitmap.height) / 2);
    ctx.drawImage(bitmap, ox, oy);
    const cel = ctx.getImageData(0, 0, w, h).data;
    const doc = await api('GET', 'sprites/' + made.id);
    doc.frames[0].cels[0] = M.toBase64(new Uint8Array(cel));
    doc.name = name;
    await api('PUT', 'sprites/' + made.id, doc);
    location.hash = '#/sprite/' + made.id;
  } catch (e) {
    toast('Could not import the picture: ' + errorText(e));
  } finally {
    bitmap.close?.();
  }
}

// --- editor state ------------------------------------------------------------

const ed = {
  id: null,
  doc: null,         // sprite as stored (no pixel data)
  px: [],            // px[frame][layer] = Uint8ClampedArray
  tool: 'pencil',
  colour: '#ef476f',
  swatch: 1,
  frame: 0,
  layer: 0,
  zoom: 8,
  grid: true,
  onion: true,
  playing: false,
  timer: null,
  undo: [],
  redo: [],
  sel: null,
  drag: null,
  stroke: null,
  dirty: false,
  saving: false,
  conflict: false,
  saveTimer: 0,
  keyHandler: null,
};

function cel(f = ed.frame, l = ed.layer) {
  return ed.px[f][l];
}

function W() { return ed.doc.width; }
function H() { return ed.doc.height; }

function setSaveState(text, bad = false) {
  const s = $('save-state');
  s.textContent = text;
  s.classList.toggle('bad', bad);
}

async function openEditor(id) {
  if (ed.id && ed.id !== id) await leaveEditor();
  let doc;
  try {
    doc = await api('GET', 'sprites/' + id);
  } catch (e) {
    toast(e.status === 404 ? 'That sprite is gone.' : 'Could not open the sprite: ' + errorText(e));
    location.hash = '#/';
    return;
  }
  ed.id = id;
  ed.doc = doc;
  ed.px = doc.frames.map((f) => f.cels.map((c) => M.fromBase64(c)));
  ed.frame = 0;
  ed.layer = 0;
  ed.undo = [];
  ed.redo = [];
  ed.sel = null;
  ed.dirty = false;
  ed.conflict = false;
  ed.onion = doc.onion !== false;
  ed.grid = true;
  ed.zoom = fitZoom();
  $('library').hidden = true;
  $('editor').hidden = false;
  buildMenus();
  buildRail();
  buildFpsOptions();
  $('name').value = doc.name;
  $('loop').value = doc.loop;
  $('onion-tb').checked = ed.onion;
  $('opt-onion').checked = ed.onion;
  $('opt-grid').checked = ed.grid;
  $('zoom-label').textContent = '';
  setSaveState('Saved');
  setColour(doc.palette[ed.swatch] || ed.colour, false);
  setTool('pencil');
  ed.zoom = fitZoom();
  attachKeys();
  renderAll();
  renderPalette();
  renderLayers();
}

function fitZoom() {
  const stage = $('stage');
  const room = Math.min((stage.clientWidth || 800) - 60, (stage.clientHeight || 500) - 60);
  let z = 1;
  for (const v of ZOOMS) {
    if (v * Math.max(W(), H()) <= room) z = v;
  }
  return z;
}

async function leaveEditor() {
  stopPlay();
  if (ed.dirty) await flushSave();
  detachKeys();
  ed.id = null;
  ed.doc = null;
  ed.px = [];
  closeMenus();
}

// --- rendering -------------------------------------------------------------------

function renderAll() {
  if (!ed.doc) return;
  sizeCanvases();
  renderMain();
  renderTimeline();
  renderStatus();
  renderMenuState();
  $('zoom-label').textContent = `${ed.zoom * 100} %${ed.grid ? ' · grid' : ''}`;
}

function sizeCanvases() {
  const w = W(), h = H(), z = ed.zoom;
  const art = $('art');
  art.style.width = w * z + 'px';
  art.style.height = h * z + 'px';
  for (const id of ['onion', 'main']) {
    const c = $(id);
    c.style.width = w * z + 'px';
    c.style.height = h * z + 'px';
  }
  const over = $('overlay');
  over.width = w * z;
  over.height = h * z;
  over.style.width = w * z + 'px';
  over.style.height = h * z + 'px';
}

function renderMain() {
  const w = W(), h = H();
  const f = ed.frame;
  const main = $('main');
  const onion = $('onion');
  paint(main, M.composite(ed.px[f], ed.doc.layers, w, h), w, h);
  if (ed.onion && f > 0) {
    paint(onion, M.composite(ed.px[f - 1], ed.doc.layers, w, h), w, h);
    onion.hidden = false;
  } else {
    paint(onion, null, w, h);
    onion.hidden = true;
  }
  drawOverlay();
}

function drawOverlay() {
  const over = $('overlay');
  const ctx = over.getContext('2d');
  const z = ed.zoom, w = W(), h = H();
  ctx.clearRect(0, 0, over.width, over.height);
  if (ed.grid && z >= 4) {
    ctx.strokeStyle = cssVar('--separator') || 'rgba(128,128,128,.4)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= w; x++) { ctx.moveTo(x * z + 0.5, 0); ctx.lineTo(x * z + 0.5, h * z); }
    for (let y = 0; y <= h; y++) { ctx.moveTo(0, y * z + 0.5); ctx.lineTo(w * z, y * z + 0.5); }
    ctx.stroke();
  }
  if (ed.sel) {
    const s = ed.sel;
    ctx.strokeStyle = cssVar('--accent') || 'rgba(0,113,227,1)';
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.5;
    ctx.strokeRect(s.x * z + 0.75, s.y * z + 0.75, s.w * z - 1.5, s.h * z - 1.5);
    ctx.setLineDash([]);
  }
}

function thumbScale(w) {
  return Math.max(1, Math.floor(60 / w));
}

function renderTimeline() {
  const frames = $('frames');
  const s = thumbScale(W());
  const items = ed.px.map((cels, i) => {
    const c = el('canvas', { 'aria-hidden': 'true', style: `width:${W() * s}px;height:${H() * s}px` });
    paint(c, M.composite(cels, ed.doc.layers, W(), H()), W(), H());
    return el('div', { class: 'px-fr' + (i === ed.frame ? ' on' : '') },
      el('button', {
        type: 'button', class: 'pick', 'aria-label': `Frame ${i + 1}`,
        'aria-pressed': i === ed.frame ? 'true' : 'false',
        onclick: () => selectFrame(i),
      }, c),
      el('span', { text: String(i + 1) }));
  });
  items.push(el('button', { type: 'button', class: 'quiet px-fr-add', onclick: () => addFrame() }, ICON_NEW, 'Frame'));
  frames.replaceChildren(...items);
  const n = ed.px.length;
  const secs = n / ed.doc.fps;
  $('frame-count').textContent = `${n} ${n === 1 ? 'frame' : 'frames'} · ${secs.toFixed(secs < 10 ? 2 : 1)} s`;
}

function highlightFrame() {
  const items = document.querySelectorAll('#frames .px-fr');
  items.forEach((node, i) => {
    node.classList.toggle('on', i === ed.frame);
    node.querySelector('button.pick')?.setAttribute('aria-pressed', i === ed.frame ? 'true' : 'false');
  });
}

function renderStatus() {
  if (!ed.doc) return;
  const st = $('status');
  const tool = TOOLS.find((t) => t.id === ed.tool);
  st.replaceChildren(
    el('span', { text: `${W()} × ${H()} px` }),
    el('span', { text: `Frame ${ed.frame + 1} of ${ed.px.length}` }),
    el('span', { text: `Layer: ${ed.doc.layers[ed.layer]?.name ?? ''}` }),
    el('span', { text: `Zoom ${ed.zoom * 100} %` }),
    el('span', { text: `Tool: ${tool.label} · Colour ${ed.colour.toUpperCase()}` }),
  );
}

function renderPalette() {
  const pal = $('palette');
  pal.replaceChildren(...ed.doc.palette.map((hex, i) => {
    const b = el('button', {
      type: 'button', role: 'option', 'aria-selected': i === ed.swatch ? 'true' : 'false',
      'aria-label': `Swatch ${i + 1} ${hex}`, title: hex,
      onclick: () => { ed.swatch = i; setColour(hex, true); renderPalette(); },
    });
    b.style.background = hex;
    return b;
  }));
  const cur = $('cur-swatch');
  cur.style.background = ed.colour;
}

function renderLayers() {
  const list = $('layer-list');
  const layers = ed.doc.layers;
  const rows = [];
  for (let i = layers.length - 1; i >= 0; i--) {
    const L = layers[i];
    rows.push(el('div', { class: 'px-layer' + (i === ed.layer ? ' on' : '') },
      el('button', { type: 'button', class: 'name', onclick: () => { ed.layer = i; renderLayers(); renderStatus(); } }, L.name),
      el('button', {
        type: 'button', class: 'eye', 'aria-pressed': L.visible ? 'true' : 'false',
        'aria-label': (L.visible ? 'Hide ' : 'Show ') + L.name,
        onclick: () => { L.visible = !L.visible; renderLayers(); renderAll(); scheduleSave(); },
      }, ICON_EYE),
    ));
  }
  list.replaceChildren(...rows);
}

function renderMenuState() {
  document.querySelectorAll('[data-cmd]').forEach((btn) => {
    const cmd = COMMANDS.find((c) => c.id === btn.dataset.cmd);
    if (cmd && cmd.enabled) btn.disabled = !cmd.enabled();
  });
  $('play-label').textContent = ed.playing ? 'Stop' : 'Play';
  $('play').querySelector('svg').outerHTML = ed.playing ? ICON_STOP : ICON_PLAY;
}

// --- tools -----------------------------------------------------------------------

function buildRail() {
  const rail = $('rail');
  rail.replaceChildren(...TOOLS.map((t, i) => {
    if (i === 4 || i === 7 || i === 9) rail.append(el('hr'));
    return el('button', {
      type: 'button', 'data-tool': t.id,
      'aria-label': `${t.label} (${t.key.toUpperCase()})`, title: `${t.label} (${t.key.toUpperCase()})`,
      onclick: () => setTool(t.id),
    }, svgIcon(t.icon));
  }));
  // Keep the separators of the rail where the groups begin.
}

function svgIcon(inner) {
  const wrap = document.createElement('span');
  wrap.innerHTML = svg(inner);
  return wrap.firstElementChild;
}

function setTool(id) {
  ed.tool = id;
  document.querySelectorAll('#rail button[data-tool]').forEach((b) => {
    const on = b.dataset.tool === id;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  const t = TOOLS.find((x) => x.id === id);
  $('tool-name').textContent = t.label;
  $('tool-help').textContent = t.help;
  $('overlay').style.cursor = id === 'zoom' ? 'zoom-in' : id === 'pick' ? 'copy' : id === 'fill' ? 'cell' : 'crosshair';
  renderStatus();
}

function setColour(hex, redraw = true) {
  ed.colour = hex.toLowerCase();
  $('hex').value = ed.colour.toUpperCase();
  $('picker').value = ed.colour;
  $('cur-swatch').style.background = ed.colour;
  if (redraw) renderStatus();
}

function colourPx() {
  return M.hexToRgba(ed.colour);
}

// The pointer maps to a pixel through the overlay's size on screen.
function pixelAt(e) {
  const r = $('overlay').getBoundingClientRect();
  return {
    x: Math.floor((e.clientX - r.left) * W() / r.width),
    y: Math.floor((e.clientY - r.top) * H() / r.height),
  };
}

function inSelection(p) {
  const s = ed.sel;
  return s && p.x >= s.x && p.y >= s.y && p.x < s.x + s.w && p.y < s.y + s.h;
}

function beginStroke() {
  ed.stroke = { f: ed.frame, l: ed.layer, before: M.cloneCel(cel()) };
}

function endStroke() {
  const st = ed.stroke;
  ed.stroke = null;
  if (!st) return;
  const now = cel(st.f, st.l);
  let changed = false;
  for (let i = 0; i < now.length; i++) {
    if (now[i] !== st.before[i]) { changed = true; break; }
  }
  if (!changed) return;
  ed.undo.push({ f: st.f, l: st.l, data: st.before });
  if (ed.undo.length > 60) ed.undo.shift();
  ed.redo = [];
  scheduleSave();
}

function onDown(e) {
  if (e.button !== 0) return;
  if (ed.playing) stopPlay();
  const p = pixelAt(e);
  const tool = ed.tool;
  if (tool === 'zoom') {
    stepZoom(e.altKey ? -1 : 1, p);
    return;
  }
  e.currentTarget.setPointerCapture(e.pointerId);
  ed.drag = { start: p, last: p, mode: tool };
  const w = W(), h = H();
  switch (tool) {
    case 'pencil':
    case 'eraser':
      beginStroke();
      paintLine(p, p);
      break;
    case 'fill':
      beginStroke();
      M.floodFill(cel(), w, h, p.x, p.y, tool === 'fill' ? colourPx() : M.CLEAR);
      endStroke();
      renderAll();
      ed.drag = null;
      break;
    case 'pick': {
      const px = M.pixelAt(cel(), w, p.x, p.y);
      if (px[3] > 0) setColour(M.rgbaToHex(px));
      ed.drag = null;
      break;
    }
    case 'line':
    case 'rect':
    case 'ellipse':
      beginStroke();
      break;
    case 'select':
      ed.sel = null;
      break;
    case 'move':
      if (!ed.sel) ed.sel = { x: 0, y: 0, w, h };
      if (!inSelection(p)) { ed.drag = null; break; }
      beginStroke();
      ed.drag.orig = { ...ed.sel };
      ed.drag.block = M.copyRect(cel(), w, ed.sel);
      break;
    default:
      break;
  }
  renderAll();
}

function paintLine(a, b) {
  const px = ed.tool === 'eraser' ? M.CLEAR : colourPx();
  M.drawLine(cel(), W(), H(), a.x, a.y, b.x, b.y, px);
}

function onMove(e) {
  if (!ed.drag) return;
  const p = pixelAt(e);
  const d = ed.drag;
  const w = W(), h = H();
  switch (d.mode) {
    case 'pencil':
    case 'eraser':
      paintLine(d.last, p);
      d.last = p;
      break;
    case 'line':
    case 'rect':
    case 'ellipse': {
      cel().set(ed.stroke.before);
      const px = colourPx();
      if (d.mode === 'line') M.drawLine(cel(), w, h, d.start.x, d.start.y, p.x, p.y, px);
      if (d.mode === 'rect') M.drawRect(cel(), w, h, d.start.x, d.start.y, p.x, p.y, px);
      if (d.mode === 'ellipse') M.drawEllipse(cel(), w, h, d.start.x, d.start.y, p.x, p.y, px);
      break;
    }
    case 'select':
      ed.sel = M.clipRect(M.normRect(d.start.x, d.start.y, p.x, p.y), w, h);
      break;
    case 'move': {
      const dx = p.x - d.start.x, dy = p.y - d.start.y;
      const o = d.orig;
      const c = cel();
      c.set(ed.stroke.before);
      M.clearRect(c, w, o);
      M.pasteBlock(c, w, h, d.block, o.w, o.h, o.x + dx, o.y + dy);
      ed.sel = { x: o.x + dx, y: o.y + dy, w: o.w, h: o.h };
      break;
    }
    default:
      return;
  }
  renderMain();
  renderStatus();
}

function onUp(e) {
  if (!ed.drag) return;
  const mode = ed.drag.mode;
  ed.drag = null;
  if (e && e.currentTarget && e.currentTarget.hasPointerCapture?.(e.pointerId)) {
    e.currentTarget.releasePointerCapture(e.pointerId);
  }
  if (['pencil', 'eraser', 'line', 'rect', 'ellipse', 'move'].includes(mode)) endStroke();
  if (mode === 'select' && ed.sel && ed.sel.w === 1 && ed.sel.h === 1) ed.sel = null;
  renderAll();
}

function stepZoom(dir, anchor) {
  const i = ZOOMS.indexOf(ed.zoom);
  const next = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (i < 0 ? 0 : i) + dir))];
  if (next === ed.zoom) return;
  ed.zoom = next;
  void anchor;
  renderAll();
}

// --- editing commands ------------------------------------------------------------

function undo() {
  const e = ed.undo.pop();
  if (!e) return;
  const current = M.cloneCel(ed.px[e.f][e.l]);
  ed.redo.push({ f: e.f, l: e.l, data: current });
  ed.px[e.f][e.l] = e.data;
  ed.frame = e.f;
  ed.layer = e.l;
  ed.sel = null;
  afterEdit();
}

function redo() {
  const e = ed.redo.pop();
  if (!e) return;
  const current = M.cloneCel(ed.px[e.f][e.l]);
  ed.undo.push({ f: e.f, l: e.l, data: current });
  ed.px[e.f][e.l] = e.data;
  ed.frame = e.f;
  ed.layer = e.l;
  afterEdit();
}

function afterEdit() {
  renderAll();
  renderLayers();
  scheduleSave();
}

function clearHistory() {
  ed.undo = [];
  ed.redo = [];
}

function clearSelection() {
  if (!ed.sel) return;
  beginStroke();
  M.clearRect(cel(), W(), ed.sel);
  endStroke();
  ed.sel = null;
  renderAll();
}

function selectAll() {
  ed.sel = { x: 0, y: 0, w: W(), h: H() };
  renderAll();
}

function blankCels() {
  return ed.doc.layers.map(() => M.newCel(W(), H()));
}

function addFrame() {
  stopPlay();
  ed.px.splice(ed.frame + 1, 0, blankCels());
  ed.frame += 1;
  structureChanged();
}

function duplicateFrame() {
  stopPlay();
  ed.px.splice(ed.frame + 1, 0, ed.px[ed.frame].map((c) => M.cloneCel(c)));
  ed.frame += 1;
  structureChanged();
}

function deleteFrame() {
  if (ed.px.length < 2) { toast('A sprite needs at least one frame.'); return; }
  stopPlay();
  ed.px.splice(ed.frame, 1);
  ed.frame = Math.min(ed.frame, ed.px.length - 1);
  structureChanged();
}

function structureChanged() {
  clearHistory();
  ed.sel = null;
  renderAll();
  renderLayers();
  scheduleSave();
}

function selectFrame(i) {
  if (ed.playing) stopPlay();
  ed.frame = i;
  ed.sel = null;
  renderAll();
}

function addLayer() {
  const n = ed.doc.layers.length + 1;
  ed.doc.layers.push({ name: `Layer ${n}`, visible: true });
  for (const frame of ed.px) frame.push(M.newCel(W(), H()));
  ed.layer = ed.doc.layers.length - 1;
  structureChanged();
  renderLayers();
}

function deleteLayer() {
  if (ed.doc.layers.length < 2) { toast('A sprite needs at least one layer.'); return; }
  const idx = ed.layer;
  const name = ed.doc.layers[idx].name;
  openDialog({
    title: `Delete “${name}”?`,
    body: el('p', { class: 'muted' }, 'The pixels on this layer in every frame are removed. This cannot be undone.'),
    actions: [
      {
        label: 'Delete layer', danger: true,
        run: (ctx) => {
          ed.doc.layers.splice(idx, 1);
          for (const frame of ed.px) frame.splice(idx, 1);
          ed.layer = Math.max(0, Math.min(idx, ed.doc.layers.length - 1));
          ctx.close(true);
          structureChanged();
          renderLayers();
        },
      },
      { label: 'Cancel', value: false },
    ],
  });
}

function duplicateSprite() {
  flushSave().then(async () => {
    try {
      const made = await api('POST', 'sprites', { from: ed.id, name: ed.doc.name + ' copy' });
      location.hash = '#/sprite/' + made.id;
    } catch (e) {
      toast('Could not duplicate: ' + errorText(e));
    }
  });
}

function deleteSprite() {
  const name = ed.doc.name;
  const id = ed.id;
  openDialog({
    title: `Delete “${name}”?`,
    body: el('p', { class: 'muted' }, 'The sprite and all its frames are deleted from this device. This cannot be undone.'),
    actions: [
      {
        label: 'Delete sprite', danger: true,
        run: async (ctx) => {
          try {
            clearTimeout(ed.saveTimer);
            ed.conflict = true;
            await api('DELETE', 'sprites/' + id);
            ed.dirty = false;
            ctx.close(true);
            toast('Deleted.');
            location.hash = '#/';
          } catch (e) {
            toast('Could not delete: ' + errorText(e));
            ctx.close(false);
          }
        },
      },
      { label: 'Cancel', value: false },
    ],
  });
}

// --- playback --------------------------------------------------------------------

function togglePlay() {
  if (ed.playing) stopPlay(); else startPlay();
}

function startPlay() {
  if (ed.px.length < 2) { toast('Add a frame to play.'); return; }
  ed.playing = true;
  if (ed.frame >= ed.px.length - 1 && ed.doc.loop === 'once') ed.frame = 0;
  ed.timer = setInterval(tick, 1000 / ed.doc.fps);
  renderMenuState();
}

function tick() {
  const last = ed.px.length - 1;
  if (ed.frame >= last) {
    if (ed.doc.loop === 'once') { stopPlay(); return; }
    ed.frame = 0;
  } else {
    ed.frame += 1;
  }
  renderMain();
  highlightFrame();
  renderStatus();
}

function stopPlay() {
  if (!ed.playing) return;
  ed.playing = false;
  clearInterval(ed.timer);
  ed.timer = null;
  renderMenuState();
  renderAll();
}

// --- saving --------------------------------------------------------------------------

function scheduleSave() {
  if (!ed.doc) return;
  ed.dirty = true;
  if (!ed.conflict) setSaveState('Not saved yet');
  clearTimeout(ed.saveTimer);
  ed.saveTimer = setTimeout(() => flushSave(), 700);
}

function docForSave() {
  const d = ed.doc;
  return {
    id: ed.id,
    name: d.name,
    width: d.width,
    height: d.height,
    revision: d.revision,
    updated: d.updated,
    fps: d.fps,
    loop: d.loop,
    onion: ed.onion,
    palette: d.palette,
    layers: d.layers,
    frames: ed.px.map((cels) => ({ cels: cels.map((c) => M.toBase64(c)) })),
  };
}

async function flushSave() {
  if (!ed.id || ed.conflict) return;
  clearTimeout(ed.saveTimer);
  if (ed.saving) return waitSaved();
  if (!ed.dirty) return;
  ed.saving = true;
  ed.dirty = false;
  const id = ed.id;
  setSaveState('Saving…');
  let ok = false;
  try {
    const saved = await api('PUT', 'sprites/' + id, docForSave());
    if (ed.id === id) {
      ed.doc.revision = saved.revision;
      ed.doc.updated = saved.updated;
    }
    ok = true;
    if (!ed.dirty && ed.id === id) setSaveState('Saved');
  } catch (e) {
    if (e.status === 409) {
      ed.conflict = true;
      setSaveState('Changed elsewhere', true);
      toast('This sprite changed in another window. Reload it to see the latest; the last change is not saved.');
    } else {
      ed.dirty = true;
      setSaveState('Not saved: ' + errorText(e), true);
      ed.saveTimer = setTimeout(() => flushSave(), 3000);
    }
  } finally {
    ed.saving = false;
  }
  if (ok && ed.dirty && !ed.conflict) return flushSave();
}

function waitSaved() {
  return new Promise((resolve) => {
    const t = setInterval(() => {
      if (!ed.saving) { clearInterval(t); resolve(); }
    }, 50);
  });
}

// --- menus and commands ----------------------------------------------------------

const COMMANDS = [
  { id: 'file.dup', group: 'File', label: 'Duplicate sprite', run: duplicateSprite },
  { id: 'file.export', group: 'File', label: 'Export animation…', keys: 'Ctrl+E', run: () => openExport() },
  { id: 'file.delete', group: 'File', label: 'Delete sprite…', danger: true, run: deleteSprite },
  { id: 'edit.undo', group: 'Edit', label: 'Undo', keys: 'Ctrl+Z', enabled: () => ed.undo.length > 0, run: undo },
  { id: 'edit.redo', group: 'Edit', label: 'Redo', keys: 'Ctrl+Shift+Z', enabled: () => ed.redo.length > 0, run: redo },
  { id: 'edit.all', group: 'Edit', label: 'Select all', keys: 'Ctrl+A', run: selectAll },
  { id: 'edit.clear', group: 'Edit', label: 'Clear selection', keys: 'Delete', enabled: () => !!ed.sel, run: clearSelection },
  { id: 'frame.add', group: 'Frame', label: 'Add frame', run: addFrame },
  { id: 'frame.dup', group: 'Frame', label: 'Duplicate frame', run: duplicateFrame },
  { id: 'frame.del', group: 'Frame', label: 'Delete frame', run: deleteFrame },
  { id: 'frame.prev', group: 'Frame', label: 'Previous frame', keys: '←', enabled: () => ed.frame > 0, run: () => selectFrame(ed.frame - 1) },
  { id: 'frame.next', group: 'Frame', label: 'Next frame', keys: '→', enabled: () => ed.frame < ed.px.length - 1, run: () => selectFrame(ed.frame + 1) },
  { id: 'layer.add', group: 'Layer', label: 'New layer', run: addLayer },
  { id: 'layer.del', group: 'Layer', label: 'Delete layer…', run: deleteLayer },
  { id: 'view.in', group: 'View', label: 'Zoom in', keys: '+', run: () => stepZoom(1, null) },
  { id: 'view.out', group: 'View', label: 'Zoom out', keys: '-', run: () => stepZoom(-1, null) },
  { id: 'view.fit', group: 'View', label: 'Fit to window', run: () => { ed.zoom = fitZoom(); renderAll(); } },
  { id: 'view.grid', group: 'View', label: 'Pixel grid', run: () => { ed.grid = !ed.grid; $('opt-grid').checked = ed.grid; renderAll(); } },
  { id: 'view.onion', group: 'View', label: 'Onion skin', run: () => setOnion(!ed.onion) },
  { id: 'play', group: 'Play', label: 'Play / stop', keys: 'Space', run: togglePlay },
];

function buildMenus() {
  const groups = ['File', 'Edit', 'Frame', 'Layer', 'View'];
  $('menus').replaceChildren(...groups.map((g) => {
    const items = COMMANDS.filter((c) => c.group === g).map((c) => el('button', {
      type: 'button', class: 'px-item' + (c.danger ? ' danger' : ''), 'data-cmd': c.id,
      onclick: (e) => { e.currentTarget.closest('details').open = false; runCommand(c.id); },
    }, c.label, c.keys ? el('kbd', { text: c.keys }) : null));
    return el('details', {}, el('summary', {}, g), el('div', { class: 'px-drop' }, items));
  }));
}

function closeMenus() {
  document.querySelectorAll('#menus details[open]').forEach((d) => { d.open = false; });
}

function runCommand(id) {
  const c = COMMANDS.find((x) => x.id === id);
  if (!c) return;
  if (c.enabled && !c.enabled()) return;
  c.run();
  renderMenuState();
}

function openCommandSearch() {
  const input = el('input', { type: 'search', placeholder: 'Type a command', 'aria-label': 'Search commands', id: 'cmd-q' });
  const list = el('div', { class: 'px-cmd-list', role: 'listbox', 'aria-label': 'Commands' });
  let shown = [];
  let sel = 0;
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    shown = COMMANDS.filter((c) => (c.label + ' ' + (c.keys || '')).toLowerCase().includes(q));
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    list.replaceChildren(...shown.map((c, i) => el('button', {
      type: 'button', class: 'px-item', role: 'option', 'aria-selected': i === sel ? 'true' : 'false',
      onclick: () => { closeDialog(null); runCommand(c.id); },
    }, c.label, c.keys ? el('kbd', { text: c.keys }) : null)));
    if (!shown.length) list.replaceChildren(el('p', { class: 'muted small' }, 'No command matches.'));
  };
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(shown.length - 1, sel + 1); draw(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); }
    if (e.key === 'Enter' && shown[sel]) { e.preventDefault(); const id = shown[sel].id; closeDialog(null); runCommand(id); }
  });
  draw();
  openDialog({
    title: 'Search commands',
    body: [input, list],
    actions: [{ label: 'Close', value: null }],
    focus: '#cmd-q',
  });
}

function setOnion(on) {
  ed.onion = on;
  $('onion-tb').checked = on;
  $('opt-onion').checked = on;
  ed.doc.onion = on;
  renderMain();
  scheduleSave();
}

// --- export ----------------------------------------------------------------------

const EXPORT_FORMATS = [
  { id: 'gif', label: 'GIF, animated', desc: 'Works in most places. Transparency is on or off, with no soft edges.', ext: '.gif' },
  { id: 'apng', label: 'APNG, animated', desc: 'Full colour and soft transparency. Some older programs show only the first frame.', ext: '.png' },
  { id: 'sheet', label: 'PNG sprite sheet', desc: 'One image with every frame in a grid, for game engines.', ext: '-sheet.png' },
];

function openExport() {
  const n = ed.px.length;
  const w = W(), h = H();
  const defaultScale = [8, 16, 4, 2, 1].find((s) => s * Math.max(w, h) <= 128) || 1;
  const scale = el('select', { id: 'ex-scale', 'aria-label': 'Scale' },
    [1, 2, 4, 8, 16].map((s) => el('option', { value: s, selected: s === defaultScale }, `${s}× (${w * s} px)`)));
  const bg = el('select', { id: 'ex-bg', 'aria-label': 'Background' },
    el('option', { value: 'transparent' }, 'Transparent'),
    el('option', { value: 'white' }, 'White'),
    el('option', { value: 'black' }, 'Black'));
  const loop = el('select', { id: 'ex-loop', 'aria-label': 'Loop' },
    el('option', { value: 'forever', selected: ed.doc.loop === 'forever' }, 'Forever'),
    el('option', { value: 'once', selected: ed.doc.loop === 'once' }, 'Once'));
  const opts = EXPORT_FORMATS.map((f, i) => {
    const radio = el('input', { type: 'radio', name: 'ex-format', value: f.id, checked: i === 0, 'aria-label': f.label });
    const row = el('label', { class: 'px-opt' + (i === 0 ? ' on' : '') }, radio, el('div', {}, el('b', { text: f.label }), el('span', { text: f.desc })));
    radio.addEventListener('change', () => {
      document.querySelectorAll('.px-opt').forEach((o) => o.classList.remove('on'));
      row.classList.add('on');
    });
    return row;
  });
  const prevCv = el('canvas', { 'aria-label': 'Preview' });
  prevCv.style.width = Math.min(128, w * 4) + 'px';
  prevCv.style.height = Math.min(128, h * 4) + 'px';
  let pi = 0;
  const previewTimer = setInterval(() => {
    paint(prevCv, M.composite(ed.px[pi % n], ed.doc.layers, w, h), w, h);
    pi++;
  }, 1000 / ed.doc.fps);
  paint(prevCv, M.composite(ed.px[0], ed.doc.layers, w, h), w, h);
  const secs = (n / ed.doc.fps).toFixed(n / ed.doc.fps < 10 ? 2 : 1);
  const summary = el('p', { class: 'muted small', style: 'margin-top:10px' },
    `${n} ${n === 1 ? 'frame' : 'frames'} at ${ed.doc.fps} fps, ${secs} s per loop. The file downloads to the computer you are using.`);
  const body = el('div', {},
    el('label', { style: 'margin-top:0' }, 'Scale'), scale,
    el('div', { class: 'px-two' },
      el('div', {}, el('label', { for: 'ex-bg', style: 'margin-top:14px' }, 'Background'), bg),
      el('div', {}, el('label', { for: 'ex-loop', style: 'margin-top:14px' }, 'Loop'), loop)),
    opts,
    el('div', { class: 'px-prev' }, prevCv, el('div', {}, el('b', { text: 'Preview' }), summary)),
  );
  openDialog({
    title: 'Export animation',
    body,
    onClose: () => clearInterval(previewTimer),
    actions: [
      {
        label: 'Export', primary: true,
        run: async (ctx) => {
          const format = document.querySelector('input[name="ex-format"]:checked')?.value || 'gif';
          const v = {
            format,
            scale: Number(scale.value),
            bg: bg.value,
            loopOnce: loop.value === 'once',
          };
          ctx.close(null);
          await exportAs(v);
        },
      },
      { label: 'Cancel', value: null },
    ],
  });
}

const BACKGROUNDS = { transparent: null, white: [255, 255, 255], black: [0, 0, 0] };

async function exportAs({ format, scale, bg, loopOnce }) {
  const w = W(), h = H(), n = ed.px.length;
  const fmt = EXPORT_FORMATS.find((f) => f.id === format);
  const colour = BACKGROUNDS[bg];
  const frames = ed.px.map((cels) => M.scaleRgba(M.flatten(M.composite(cels, ed.doc.layers, w, h), colour), w, h, scale));
  const ms = 1000 / ed.doc.fps;
  const delays = frames.map(() => ms);
  const W2 = w * scale, H2 = h * scale;
  let bytes, type;
  try {
    if (format === 'gif') {
      bytes = encodeGif({ frames, w: W2, h: H2, delays, loopOnce });
      type = 'image/gif';
    } else if (format === 'apng') {
      bytes = await encodeApng({ frames, w: W2, h: H2, delays, loopOnce });
      type = 'image/png';
    } else {
      const cols = Math.ceil(Math.sqrt(n));
      const rows = Math.ceil(n / cols);
      const SW = cols * W2, SH = rows * H2;
      const sheet = new Uint8ClampedArray(SW * SH * 4);
      frames.forEach((f, i) => {
        const ox = (i % cols) * W2, oy = Math.floor(i / cols) * H2;
        for (let y = 0; y < H2; y++) {
          sheet.set(f.subarray(y * W2 * 4, (y + 1) * W2 * 4), ((oy + y) * SW + ox) * 4);
        }
      });
      bytes = await encodePng(sheet, SW, SH);
      type = 'image/png';
    }
  } catch (e) {
    toast('Could not make the file: ' + errorText(e));
    return;
  }
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = el('a', { href: url, download: safeName(ed.doc.name) + fmt.ext });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
  toast(`Saved ${safeName(ed.doc.name) + fmt.ext} (${Math.max(1, Math.round(bytes.length / 1024))} KB).`);
}

// --- timeline controls ---------------------------------------------------------

function buildFpsOptions() {
  $('fps').replaceChildren(...FPS_CHOICES.map((f) => el('option', { value: f, selected: f === ed.doc.fps }, `${f} fps`)));
}

// --- keys and wiring ----------------------------------------------------------

function typing(target) {
  return target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
}

function onKey(e) {
  if (activeDialog) {
    if (e.key === 'Escape') { e.preventDefault(); closeDialog(null); }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openCommandSearch();
    return;
  }
  if (typing(e.target)) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); selectAll(); return; }
  if (mod && e.key.toLowerCase() === 'e') { e.preventDefault(); openExport(); return; }
  if (mod) return;
  if (e.key === 'Escape') { if (ed.sel) { ed.sel = null; renderAll(); } return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { if (ed.sel) { e.preventDefault(); clearSelection(); } return; }
  if (e.key === ' ') { e.preventDefault(); togglePlay(); return; }
  if (e.key === 'ArrowLeft' && ed.frame > 0) { e.preventDefault(); selectFrame(ed.frame - 1); return; }
  if (e.key === 'ArrowRight' && ed.frame < ed.px.length - 1) { e.preventDefault(); selectFrame(ed.frame + 1); return; }
  if (e.key === '+' || e.key === '=') { stepZoom(1, null); return; }
  if (e.key === '-') { stepZoom(-1, null); return; }
  const t = TOOLS.find((x) => x.key === e.key.toLowerCase());
  if (t) setTool(t.id);
}

function attachKeys() {
  if (ed.keyHandler) return;
  ed.keyHandler = onKey;
  document.addEventListener('keydown', onKey);
}

function detachKeys() {
  if (!ed.keyHandler) return;
  document.removeEventListener('keydown', ed.keyHandler);
  ed.keyHandler = null;
}

function wire() {
  const ov = $('overlay');
  ov.addEventListener('pointerdown', onDown);
  ov.addEventListener('pointermove', onMove);
  ov.addEventListener('pointerup', onUp);
  ov.addEventListener('pointercancel', onUp);

  $('search').addEventListener('input', (e) => { lib.search = e.target.value; renderLibrary(); });
  $('sort').addEventListener('change', (e) => { lib.sort = e.target.value; renderLibrary(); });
  $('view-grid').addEventListener('click', () => setView('grid'));
  $('view-list').addEventListener('click', () => setView('list'));
  $('new-btn').addEventListener('click', () => openNewDialog());
  $('import-btn').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', (e) => { importPicture(e.target.files[0]); e.target.value = ''; });

  $('to-library').addEventListener('click', () => { location.hash = '#/'; });
  $('name').addEventListener('change', (e) => {
    ed.doc.name = e.target.value.trim().slice(0, 80) || 'Untitled';
    e.target.value = ed.doc.name;
    scheduleSave();
  });
  $('cmd-btn').addEventListener('click', () => openCommandSearch());
  $('export-btn').addEventListener('click', () => openExport());
  $('play').addEventListener('click', () => togglePlay());
  $('fps').addEventListener('change', (e) => { ed.doc.fps = Number(e.target.value); renderTimeline(); scheduleSave(); if (ed.playing) { stopPlay(); startPlay(); } });
  $('loop').addEventListener('change', (e) => { ed.doc.loop = e.target.value; scheduleSave(); });
  $('onion-tb').addEventListener('change', (e) => setOnion(e.target.checked));
  $('opt-onion').addEventListener('change', (e) => setOnion(e.target.checked));
  $('opt-grid').addEventListener('change', (e) => { ed.grid = e.target.checked; renderAll(); });
  $('hex').addEventListener('change', (e) => {
    const v = e.target.value.trim();
    if (/^#?[0-9a-fA-F]{6}$/.test(v)) {
      setColour(v.startsWith('#') ? v : '#' + v);
      renderPalette();
    } else {
      e.target.value = ed.colour.toUpperCase();
    }
  });
  $('picker').addEventListener('input', (e) => { setColour(e.target.value); });
  $('set-swatch').addEventListener('click', () => {
    if (!ed.doc) return;
    ed.doc.palette[ed.swatch] = ed.colour;
    renderPalette();
    scheduleSave();
  });
  $('add-layer').addEventListener('click', () => addLayer());
  document.querySelectorAll('#tabs a[data-tab]').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    const tab = a.dataset.tab;
    document.querySelectorAll('#tabs a[data-tab]').forEach((x) => x.classList.toggle('on', x === a));
    for (const t of ['colour', 'layers', 'tool']) $('tab-' + t).hidden = t !== tab;
  }));

  $('scrim').addEventListener('click', () => closeDialog(null));
  document.addEventListener('click', (e) => {
    if (!e.target.closest?.('#menus details')) closeMenus();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
  window.addEventListener('pagehide', () => { flushSave(); });
  window.addEventListener('hashchange', () => route());
  setTool('pencil');
  setColour(ed.colour, false);
}

function setView(v) {
  lib.view = v;
  $('view-grid').classList.toggle('on', v === 'grid');
  $('view-list').classList.toggle('on', v === 'list');
  $('view-grid').setAttribute('aria-pressed', v === 'grid' ? 'true' : 'false');
  $('view-list').setAttribute('aria-pressed', v === 'list' ? 'true' : 'false');
  renderLibrary();
}

async function route() {
  const m = location.hash.match(/^#\/sprite\/([A-Za-z0-9_-]{16})$/);
  if (m) {
    await openEditor(m[1]);
  } else {
    if (ed.id) await leaveEditor();
    await showLibrary();
  }
}

wire();
route();

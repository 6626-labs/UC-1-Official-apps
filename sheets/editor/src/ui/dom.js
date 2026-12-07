// Small DOM toolkit: element builder, menus, popovers, sheet dialogs,
// toasts and tooltips with platform-aware shortcut labels.
import { icon } from './icons.js';

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const MOD = isMac ? '⌘' : 'Ctrl+';
export function keyLabel(k) {
  if (!k) return '';
  return k.replace(/Mod\+/g, isMac ? '⌘' : 'Ctrl+').replace(/Shift\+/g, isMac ? '⇧' : 'Shift+').replace(/Alt\+/g, isMac ? '⌥' : 'Alt+');
}
export const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// h('div.cls#id', {attrs, on: {click}}, children...)
export function h(sel, attrs, ...kids) {
  if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) { kids.unshift(attrs); attrs = {}; }
  const m = /^([a-z0-9-]+)?((?:[.#][\w-]+)*)$/i.exec(sel);
  const el = document.createElement(m[1] || 'div');
  for (const p of (m[2] || '').match(/[.#][\w-]+/g) || []) { if (p[0] === '.') el.classList.add(p.slice(1)); else el.id = p.slice(1); }
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'on') { for (const [e, f] of Object.entries(v)) el.addEventListener(e, f); }
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'class') el.className += ' ' + v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, kids);
  return el;
}
function append(el, kids) {
  for (const k of kids) {
    if (k == null || k === false) continue;
    if (Array.isArray(k)) append(el, k);
    else el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// ---- tooltips ----
let tipEl = null, tipTimer = 0;
export function tooltips(root = document.body) {
  root.addEventListener('pointerover', (e) => {
    const t = e.target.closest('[data-tip]');
    clearTimeout(tipTimer);
    if (!t) { hideTip(); return; }
    tipTimer = setTimeout(() => showTip(t), 550);
  });
  root.addEventListener('pointerdown', hideTip, true);
  root.addEventListener('keydown', hideTip, true);
}
function showTip(t) {
  hideTip();
  const r = t.getBoundingClientRect();
  tipEl = h('div.tip', { role: 'tooltip' }, t.dataset.tip, t.dataset.key ? h('span.tip-key', keyLabel(t.dataset.key)) : null);
  document.body.append(tipEl);
  const w = tipEl.offsetWidth;
  tipEl.style.left = Math.max(6, Math.min(innerWidth - w - 6, r.left + r.width / 2 - w / 2)) + 'px';
  tipEl.style.top = (r.bottom + 6 + tipEl.offsetHeight > innerHeight ? r.top - tipEl.offsetHeight - 6 : r.bottom + 6) + 'px';
}
function hideTip() { clearTimeout(tipTimer); if (tipEl) { tipEl.remove(); tipEl = null; } }

// ---- buttons ----
export function tbtn(name, tip, onclick, opts = {}) {
  return h('button.tb' + (opts.cls ? '.' + opts.cls : ''), { type: 'button', 'aria-label': tip, 'data-tip': tip, 'data-key': opts.key || null, on: { click: onclick }, 'aria-pressed': opts.toggle ? 'false' : null, ...(opts.attrs || {}) }, icon(name), opts.label ? h('span.tb-label', opts.label) : null);
}

// ---- menus ----
let openMenu = null;
export function closeMenus() { if (openMenu) { openMenu.close(); openMenu = null; } }
// items: [{label, key, icon, action, disabled, checked, danger, submenu: [...]}, '-' separator]
export function menu(items, x, y, opts = {}) {
  closeMenus();
  const el = h('div.menu', { role: 'menu', tabindex: '-1' });
  const buttons = [];
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { el.append(h('div.menu-sep', { role: 'separator' })); continue; }
    if (it.header) { el.append(h('div.menu-head', it.header)); continue; }
    const b = h('button.menu-item' + (it.danger ? '.danger' : ''), { type: 'button', role: it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem', 'aria-checked': it.checked !== undefined ? String(!!it.checked) : null, disabled: it.disabled },
      h('span.menu-check', it.checked ? '✓' : ''), it.icon ? icon(it.icon) : null, h('span.menu-label', it.label), it.key ? h('span.menu-key', keyLabel(it.key)) : null, it.submenu ? h('span.menu-sub', '›') : null);
    b.addEventListener('click', (e) => {
      if (it.submenu) { const r = b.getBoundingClientRect(); const parent = openMenu; menu(it.submenu, r.right - 4, r.top - 6, { parent }); return; }
      closeMenus();
      it.action && it.action();
    });
    b.addEventListener('pointerenter', () => b.focus({ preventScroll: true }));
    buttons.push(b);
    el.append(b);
  }
  document.body.append(el);
  const w = el.offsetWidth, hh = el.offsetHeight;
  el.style.left = Math.max(4, Math.min(x, innerWidth - w - 4)) + 'px';
  el.style.top = Math.max(4, y + hh > innerHeight - 4 ? Math.max(4, y - hh) : y) + 'px';
  const prev = document.activeElement;
  const onKey = (e) => {
    const i = buttons.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); next(buttons, i, 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); next(buttons, i < 0 ? 0 : i, -1); }
    else if (e.key === 'Escape') { e.preventDefault(); closeMenus(); prev && prev.focus && prev.focus(); }
    else if (e.key === 'ArrowRight' && i >= 0 && items.filter((x) => x && x !== '-' && !x.header)[i]?.submenu) buttons[i].click();
    else if (e.key === 'ArrowLeft' && opts.parent) { closeMenus(); }
  };
  const onDown = (e) => { if (!el.contains(e.target) && !(opts.anchor && opts.anchor.contains(e.target))) closeMenus(); };
  setTimeout(() => { document.addEventListener('pointerdown', onDown, true); }, 0);
  el.addEventListener('keydown', onKey);
  const m = {
    el, close() {
      el.remove(); document.removeEventListener('pointerdown', onDown, true);
      if (opts.parent) opts.parent.close();
      opts.onClose && opts.onClose();
    },
  };
  openMenu = m;
  if (opts.focus !== false) (buttons.find((b) => !b.disabled) || el).focus({ preventScroll: true });
  return m;
}
function next(list, i, d) {
  for (let k = 1; k <= list.length; k++) { const b = list[(i + d * k + list.length * 2) % list.length]; if (!b.disabled) { b.focus(); return; } }
}
export function menuAt(anchor, items, opts = {}) {
  const r = anchor.getBoundingClientRect();
  return menu(items, r.left, r.bottom + 4, { anchor, ...opts });
}

// ---- popovers ----
let openPop = null;
export function closePopover() { if (openPop) { openPop.close(); } }
export function popover(anchor, content, opts = {}) {
  closePopover();
  const el = h('div.popover', { role: 'dialog', 'aria-label': opts.label || null }, content);
  document.body.append(el);
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor;
  const w = el.offsetWidth, hh = el.offsetHeight;
  let left = r.left + (r.width || 0) / 2 - w / 2;
  if (opts.align === 'left') left = r.left;
  el.style.left = Math.max(6, Math.min(left, innerWidth - w - 6)) + 'px';
  el.style.top = (r.bottom + 8 + hh > innerHeight ? Math.max(6, r.top - hh - 8) : r.bottom + 8) + 'px';
  const onDown = (e) => { if (!el.contains(e.target) && !(anchor.contains && anchor.contains(e.target)) && !e.target.closest('.menu')) p.close(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); p.close(); anchor.focus && anchor.focus(); } };
  setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0);
  el.addEventListener('keydown', onKey);
  const p = { el, close() { el.remove(); document.removeEventListener('pointerdown', onDown, true); if (openPop === p) openPop = null; opts.onClose && opts.onClose(); } };
  openPop = p;
  const f = el.querySelector('input,select,button,textarea');
  if (f && opts.focus !== false) f.focus();
  return p;
}

// ---- sheet dialogs ----
// dialog({title, body, actions: [{label, primary, danger, action(close) -> false keeps open}], width})
export function dialog({ title, body, actions = [], width = 420, onClose }) {
  const prev = document.activeElement;
  const back = h('div.sheet-back');
  const box = h('div.sheet', { role: 'dialog', 'aria-modal': 'true', 'aria-label': title, style: { width: width + 'px' } });
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); onClose && onClose(); prev && prev.focus && prev.focus(); };
  const btns = actions.map((a) => h('button' + (a.primary ? '' : a.danger ? '.danger' : '.quiet'), {
    type: 'button', on: { click: async () => { if (a.action) { const r = await a.action(close); if (r === false) return; } close(); } },
  }, a.label));
  box.append(h('h2.sheet-title', title), h('div.sheet-body', body), btns.length ? h('div.sheet-actions', btns) : null);
  back.append(box);
  document.body.append(back);
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); }
    if (e.key === 'Enter' && !e.shiftKey && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON' && e.target.tagName !== 'SELECT') {
      const p = actions.findIndex((a) => a.primary);
      if (p >= 0) { e.preventDefault(); btns[p].click(); }
    }
    if (e.key === 'Tab') {
      const f = [...box.querySelectorAll('input,select,textarea,button,[tabindex="0"]')].filter((x) => !x.disabled && x.offsetParent);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  };
  document.addEventListener('keydown', onKey, true);
  const first = box.querySelector('input,select,textarea') || btns.find((b, i) => actions[i].primary) || btns[0];
  first && first.focus();
  if (first && first.select) first.select();
  return { close, box };
}
export function confirmDialog(title, text, label = 'OK', danger = false) {
  return new Promise((res) => dialog({ title, body: h('p', text), actions: [{ label: 'Cancel', action: () => res(false) }, { label, primary: !danger, danger, action: () => res(true) }], onClose: () => res(false) }));
}
export function promptDialog(title, label, value = '', okLabel = 'OK') {
  return new Promise((res) => {
    const input = h('input', { value, 'aria-label': label });
    dialog({ title, body: [h('label', label), input], actions: [{ label: 'Cancel', action: () => res(null) }, { label: okLabel, primary: true, action: () => res(input.value) }], onClose: () => res(null) });
  });
}

// ---- toasts ----
let toastBox = null;
export function toast(text, kind = 'info', ms = 3200) {
  if (!toastBox) { toastBox = h('div.toasts', { role: 'status', 'aria-live': 'polite' }); document.body.append(toastBox); }
  const t = h('div.toast.' + kind, text);
  toastBox.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 250); }, ms);
}

// ---- downloads ----
export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name, style: { display: 'none' } });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 4000);
}
export function pickFile(accept) {
  return new Promise((res) => {
    const i = h('input', { type: 'file', accept, style: { display: 'none' } });
    i.addEventListener('change', () => { res(i.files[0] || null); i.remove(); });
    document.body.append(i);
    i.click();
  });
}

// Colour swatch picker used by toolbar and inspector.
export const SWATCHES = [
  '#000000', '#434343', '#666666', '#999999', '#b7b7b7', '#d9d9d9', '#efefef', '#ffffff',
  '#c0392b', '#e67e22', '#f1c40f', '#27ae60', '#16a085', '#2980b9', '#8e44ad', '#d35400',
  '#f4cccc', '#fce5cd', '#fff2cc', '#d9ead3', '#d0e0e3', '#cfe2f3', '#d9d2e9', '#ead1dc',
  '#e06666', '#f6b26b', '#ffd966', '#93c47d', '#76a5af', '#6fa8dc', '#8e7cc3', '#c27ba0',
  '#990000', '#b45f06', '#bf9000', '#38761d', '#134f5c', '#0b5394', '#351c75', '#741b47',
];
export function colorGrid(onPick, opts = {}) {
  const grid = h('div.swatches', { role: 'listbox', 'aria-label': opts.label || 'Colours' });
  if (opts.none) grid.append(h('button.swatch.none', { type: 'button', 'aria-label': opts.none, 'data-tip': opts.none, on: { click: () => onPick(null) } }));
  for (const c of SWATCHES) grid.append(h('button.swatch', { type: 'button', 'aria-label': c, style: { background: c }, on: { click: () => onPick(c) } }));
  const custom = h('input.swatch-custom', { type: 'color', 'aria-label': 'Custom colour', value: opts.value || '#000000', on: { change: (e) => onPick(e.target.value) } });
  return h('div.colorpick', grid, h('label.custom-row', 'Custom', custom));
}

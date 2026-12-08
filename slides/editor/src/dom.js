// DOM helpers, the UI icon set (drawn for this app, 20 × 20, stroked with
// currentColor), popovers, menus, sheets and toasts.

export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k === "value") el.value = v;
    else if (k === "checked") el.checked = !!v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const MOD = isMac ? "⌘" : "Ctrl+";
export const SHIFT = isMac ? "⇧" : "Shift+";
export const ALT = isMac ? "⌥" : "Alt+";
export const kbd = (s) => s.replace(/Mod\+/g, MOD).replace(/Shift\+/g, SHIFT).replace(/Alt\+/g, ALT);
export const mod = (e) => (isMac ? e.metaKey : e.ctrlKey);

const P = {
  table: '<rect x="3" y="4" width="14" height="12" rx="1.5"/><path d="M3 8h14M3 12h14M8 4v12M12.5 4v12"/>',
  chart: '<path d="M3.5 16.5h13M6 16.5v-5M10 16.5V5M14 16.5V9"/>',
  text: '<path d="M4.5 5V3.5h11V5M10 3.5v13M7.5 16.5h5"/>',
  shape: '<circle cx="7.5" cy="8" r="4.5"/><path d="M10 11h7v6h-7z"/>',
  media: '<rect x="2.5" y="4" width="15" height="12" rx="1.5"/><circle cx="7" cy="8.2" r="1.5"/><path d="m3 15 4.5-4.5 3 3 2-2 4.5 4.5"/>',
  play: '<path d="M6 4.2v11.6L15.5 10z"/>',
  format: '<path d="M11.5 3.5 16.5 8.5 8 17H3v-5z"/><path d="m9.5 5.5 5 5"/>',
  animate: '<circle cx="12.5" cy="10" r="4.5"/><path d="M2.5 7h4M1.5 10h5M2.5 13h4"/>',
  document: '<path d="M5 2.5h6.5L15 6v11.5H5z"/><path d="M11.5 2.5V6H15M7.5 10h5M7.5 13h5"/>',
  plus: '<path d="M10 4v12M4 10h12"/>',
  minus: '<path d="M4 10h12"/>',
  chevDown: '<path d="m5.5 8 4.5 4.5L14.5 8"/>',
  chevRight: '<path d="m8 5.5 4.5 4.5L8 14.5"/>',
  chevLeft: '<path d="M12 5.5 7.5 10l4.5 4.5"/>',
  back: '<path d="M12 4.5 6.5 10l5.5 5.5"/>',
  undo: '<path d="M7 5 3.5 8.5 7 12"/><path d="M3.5 8.5H12a4.5 4.5 0 0 1 0 9H8"/>',
  redo: '<path d="M13 5l3.5 3.5L13 12"/><path d="M16.5 8.5H8a4.5 4.5 0 0 0 0 9h4"/>',
  zoom: '<circle cx="8.5" cy="8.5" r="5"/><path d="m12.3 12.3 4.2 4.2"/>',
  grid: '<rect x="3" y="3" width="5.5" height="5.5" rx="1"/><rect x="11.5" y="3" width="5.5" height="5.5" rx="1"/><rect x="3" y="11.5" width="5.5" height="5.5" rx="1"/><rect x="11.5" y="11.5" width="5.5" height="5.5" rx="1"/>',
  sidebar: '<rect x="2.5" y="4" width="15" height="12" rx="1.5"/><path d="M7 4v12"/>',
  notes: '<rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M2.5 11.5h15M5.5 14h7"/>',
  share: '<path d="M10 2.5v10M6.5 6 10 2.5 13.5 6"/><path d="M6 9H4.5v8.5h11V9H14"/>',
  import: '<path d="M10 3v10M6.5 9.5 10 13l3.5-3.5"/><path d="M4 12.5v4h12v-4"/>',
  search: '<circle cx="8.5" cy="8.5" r="5"/><path d="m12.3 12.3 4.2 4.2"/>',
  folder: '<path d="M2.5 5.5a1 1 0 0 1 1-1h4l1.5 1.8h7.5a1 1 0 0 1 1 1V15a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z"/>',
  folderPlus: '<path d="M2.5 5.5a1 1 0 0 1 1-1h4l1.5 1.8h7.5a1 1 0 0 1 1 1V15a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z"/><path d="M10 8.5v5M7.5 11h5"/>',
  decks: '<rect x="3" y="5.5" width="11" height="8" rx="1.2"/><path d="M6 3.5h10a1 1 0 0 1 1 1v7"/><path d="M8 16.5h4"/>',
  clock: '<circle cx="10" cy="10" r="7"/><path d="M10 6v4l2.5 1.5"/>',
  trash: '<path d="M3.5 5.5h13M8 5.5V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M5.5 5.5l.8 11a1 1 0 0 0 1 .9h5.4a1 1 0 0 0 1-.9l.8-11"/>',
  more: '<circle cx="5" cy="10" r="1.1" fill="currentColor"/><circle cx="10" cy="10" r="1.1" fill="currentColor"/><circle cx="15" cy="10" r="1.1" fill="currentColor"/>',
  close: '<path d="m5.5 5.5 9 9M14.5 5.5l-9 9"/>',
  check: '<path d="m4 10.5 4 4 8-9"/>',
  bold: '<path d="M6 4h5a3 3 0 0 1 0 6H6zM6 10h6a3.2 3.2 0 0 1 0 6.4H6z" stroke-width="2.2"/>',
  italic: '<path d="M11.5 4H15M5 16h3.5M12.8 4 7.2 16"/>',
  underline: '<path d="M6 3.5v6a4 4 0 0 0 8 0v-6M5 17h10"/>',
  strike: '<path d="M4 10h12M13.5 6.2C13 4.8 11.7 4 10 4 8 4 6.5 5 6.5 6.8c0 1.3.9 2.2 3.5 2.9M7 13.6c.4 1.5 1.7 2.4 3.3 2.4 2 0 3.5-1 3.5-2.8"/>',
  alignL: '<path d="M3.5 5h13M3.5 8.5h8M3.5 12h13M3.5 15.5h8"/>',
  alignC: '<path d="M3.5 5h13M6 8.5h8M3.5 12h13M6 15.5h8"/>',
  alignR: '<path d="M3.5 5h13M8.5 8.5h8M3.5 12h13M8.5 15.5h8"/>',
  alignJ: '<path d="M3.5 5h13M3.5 8.5h13M3.5 12h13M3.5 15.5h13"/>',
  bullets: '<circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="10" r="1" fill="currentColor"/><circle cx="4.5" cy="14" r="1" fill="currentColor"/><path d="M8 6h8.5M8 10h8.5M8 14h8.5"/>',
  numbers: '<path d="M3.5 4.5h1.2v3.2M3.3 7.7h2.4M3.4 11.5c.3-.6 1.9-.7 1.9.3 0 .8-2 1.5-2 2.5h2.2M8 6h8.5M8 10h8.5M8 14h8.5"/>',
  indent: '<path d="M3.5 4.5h13M9 8.5h7.5M9 12h7.5M3.5 15.5h13M3.5 8l2.5 2-2.5 2"/>',
  outdent: '<path d="M3.5 4.5h13M9 8.5h7.5M9 12h7.5M3.5 15.5h13M6 8l-2.5 2L6 12"/>',
  vTop: '<path d="M3.5 3.5h13M10 7v9.5M6.5 10.5 10 7l3.5 3.5"/>',
  vMid: '<path d="M3.5 10h13M10 3v4.5M10 12.5V17M7.5 5.5 10 8l2.5-2.5M7.5 14.5 10 12l2.5 2.5"/>',
  vBot: '<path d="M3.5 16.5h13M10 3.5V13M6.5 9.5 10 13l3.5-3.5"/>',
  front: '<rect x="7" y="7" width="9.5" height="9.5" rx="1" fill="currentColor" fill-opacity=".25"/><path d="M3.5 12.5v-8a1 1 0 0 1 1-1h8"/>',
  backward: '<rect x="3.5" y="3.5" width="9.5" height="9.5" rx="1"/><path d="M16.5 7.5v8a1 1 0 0 1-1 1h-8"/>',
  group: '<rect x="2.5" y="2.5" width="15" height="15" rx="2" stroke-dasharray="2 2"/><rect x="5.5" y="5.5" width="5" height="5" rx="1"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/>',
  lock: '<rect x="4.5" y="9" width="11" height="8" rx="1.5"/><path d="M7 9V6.5a3 3 0 0 1 6 0V9"/>',
  unlock: '<rect x="4.5" y="9" width="11" height="8" rx="1.5"/><path d="M7 9V6.5a3 3 0 0 1 5.8-1"/>',
  copy: '<rect x="6.5" y="6.5" width="10" height="10" rx="1.5"/><path d="M13.5 4V3.5a1 1 0 0 0-1-1h-9a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h.5"/>',
  hide: '<path d="M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5z"/><path d="M3.5 16.5l13-13"/>',
  eye: '<path d="M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5z"/><circle cx="10" cy="10" r="2.3"/>',
  image: '<rect x="2.5" y="4" width="15" height="12" rx="1.5"/><circle cx="7" cy="8.2" r="1.5"/><path d="m3 15 4.5-4.5 3 3 2-2 4.5 4.5"/>',
  video: '<rect x="2.5" y="5" width="11" height="10" rx="1.5"/><path d="m13.5 9 4-2.5v7l-4-2.5"/>',
  emoji: '<circle cx="10" cy="10" r="7"/><path d="M7 12c.7 1.2 1.8 1.8 3 1.8s2.3-.6 3-1.8"/><circle cx="7.5" cy="8" r=".6" fill="currentColor"/><circle cx="12.5" cy="8" r=".6" fill="currentColor"/>',
  star: '<path d="M10 3l2.1 4.4 4.9.7-3.5 3.4.8 4.8L10 14l-4.3 2.3.8-4.8L3 8.1l4.9-.7z"/>',
  line: '<path d="M4 16 16 4"/>',
  arrow: '<path d="M4 16 16 4M9.5 4H16v6.5"/>',
  crop: '<path d="M5.5 2.5v11a1 1 0 0 0 1 1h11M2.5 5.5h11a1 1 0 0 1 1 1v11"/>',
  replace: '<path d="M4 7.5a6 6 0 0 1 10.5-2.5M16 12.5A6 6 0 0 1 5.5 15"/><path d="M14.8 2.5V5H12.3M5.2 17.5V15h2.5"/>',
  presenter: '<rect x="2.5" y="3.5" width="15" height="10" rx="1.5"/><path d="M7 17h6M10 13.5V17M5.5 7h5M5.5 10h3"/>',
  timer: '<circle cx="10" cy="11" r="6"/><path d="M10 7.5V11l2 2M8 2.5h4"/>',
  download: '<path d="M10 3v10M6.5 9.5 10 13l3.5-3.5"/><path d="M4 15.5h12"/>',
  pdf: '<path d="M5 2.5h6.5L15 6v11.5H5z"/><path d="M11.5 2.5V6H15"/><path d="M7 14v-3.5h1.3a1.1 1.1 0 0 1 0 2.2H7"/>',
  versions: '<path d="M3.5 10a6.5 6.5 0 1 0 2-4.7"/><path d="M3 3.5v3.5h3.5M10 6.5V10l2.5 1.5"/>',
  find: '<circle cx="8.5" cy="8.5" r="5"/><path d="m12.3 12.3 4.2 4.2"/>',
  distH: '<path d="M3 3v14M17 3v14"/><rect x="7.5" y="6" width="5" height="8" rx="1"/>',
  distV: '<path d="M3 3h14M3 17h14"/><rect x="6" y="7.5" width="8" height="5" rx="1"/>',
  aL: '<path d="M3.5 3v14"/><rect x="6" y="5" width="10" height="3.5" rx="1"/><rect x="6" y="11.5" width="6" height="3.5" rx="1"/>',
  aC: '<path d="M10 3v14"/><rect x="4.5" y="5" width="11" height="3.5" rx="1"/><rect x="6.5" y="11.5" width="7" height="3.5" rx="1"/>',
  aR: '<path d="M16.5 3v14"/><rect x="4" y="5" width="10" height="3.5" rx="1"/><rect x="8" y="11.5" width="6" height="3.5" rx="1"/>',
  aT: '<path d="M3 3.5h14"/><rect x="5" y="6" width="3.5" height="10" rx="1"/><rect x="11.5" y="6" width="3.5" height="6" rx="1"/>',
  aM: '<path d="M3 10h14"/><rect x="5" y="4.5" width="3.5" height="11" rx="1"/><rect x="11.5" y="6.5" width="3.5" height="7" rx="1"/>',
  aB: '<path d="M3 16.5h14"/><rect x="5" y="4" width="3.5" height="10" rx="1"/><rect x="11.5" y="8" width="3.5" height="6" rx="1"/>',
  flipH: '<path d="M10 2.5v15M8 5 3 14h5zM12 5l5 9h-5z"/>',
  flipV: '<path d="M2.5 10h15M5 8l9-5v5zM5 12l9 5v-5z"/>',
  section: '<path d="M3 5h14M3 10h9M3 15h14"/>',
  icons: '<path d="M10 3l2.1 4.4 4.9.7-3.5 3.4.8 4.8L10 14l-4.3 2.3.8-4.8L3 8.1l4.9-.7z"/>',
  warn: '<path d="M10 3 18 16.5H2z"/><path d="M10 8v4M10 14.2v.3"/>',
  cloudOk: '<path d="M6 15.5a3.8 3.8 0 0 1-.4-7.6 5 5 0 0 1 9.7 1.3 3.2 3.2 0 0 1-.4 6.3z"/><path d="m7.8 11.6 1.7 1.7 3-3.3"/>',
  device: '<rect x="6" y="2.5" width="8" height="15" rx="2"/><path d="M9 14.5h2"/>',
  black: '<rect x="3" y="4" width="14" height="12" rx="1.5" fill="currentColor"/>',
  white: '<rect x="3" y="4" width="14" height="12" rx="1.5"/>',
  pause: '<path d="M7 4.5v11M13 4.5v11"/>',
  reset: '<path d="M4 10a6 6 0 1 0 1.8-4.3"/><path d="M4 3.5V7h3.5"/>',
  exit: '<path d="M8 3.5H4.5v13H8M12 6.5 15.5 10 12 13.5M15.5 10h-8"/>',
  layout: '<rect x="3" y="3.5" width="14" height="13" rx="1.5"/><path d="M3 7.5h14M8.5 7.5v9"/>',
  rotate: '<path d="M15.5 10A5.5 5.5 0 1 1 10 4.5h3"/><path d="m11 2 2.5 2.5L11 7"/>',
  link: '<path d="M8.5 11.5a3 3 0 0 0 4.3 0l2.5-2.5a3 3 0 0 0-4.3-4.3l-.8.8M11.5 8.5a3 3 0 0 0-4.3 0l-2.5 2.5a3 3 0 0 0 4.3 4.3l.8-.8"/>',
};

export function icon(name, cls = "") {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 20 20");
  s.setAttribute("aria-hidden", "true");
  s.setAttribute("class", "i " + cls);
  s.innerHTML = P[name] || P.more;
  return s;
}

export function ib(name, title, onclick, attrs = {}) {
  return h("button", { class: "ib", type: "button", title, "aria-label": title.replace(/\s*\(.*\)$/, ""), onclick, ...attrs }, icon(name));
}

// ---- toast ---------------------------------------------------------------------

let toastBox;
export function toast(msg, kind = "") {
  if (!toastBox) {
    toastBox = h("div", { class: "toasts", role: "status", "aria-live": "polite" });
    document.body.append(toastBox);
  }
  const t = h("div", { class: "toast " + kind }, msg);
  toastBox.append(t);
  setTimeout(() => t.classList.add("out"), kind === "bad" ? 6000 : 3200);
  setTimeout(() => t.remove(), kind === "bad" ? 6400 : 3600);
}

// ---- popovers and menus ----------------------------------------------------------

let openPop = null;
export function closePop() {
  if (openPop) {
    const p = openPop;
    openPop = null;
    p.remove();
    if (p._onclose) p._onclose();
    if (p._anchor) p._anchor.setAttribute("aria-expanded", "false");
  }
}

function place(el, x, y, anchorRect) {
  document.body.append(el);
  const r = el.getBoundingClientRect();
  const vw = innerWidth, vh = innerHeight;
  if (anchorRect) {
    x = anchorRect.left + anchorRect.width / 2 - r.width / 2;
    y = anchorRect.bottom + 6;
    if (y + r.height > vh - 8 && anchorRect.top - r.height - 6 > 8) y = anchorRect.top - r.height - 6;
  }
  x = Math.max(8, Math.min(x, vw - r.width - 8));
  y = Math.max(8, Math.min(y, vh - r.height - 8));
  el.style.left = x + "px";
  el.style.top = y + "px";
}

// popover shows content under an anchor element.
export function popover(anchor, content, { cls = "", onclose } = {}) {
  const same = openPop && openPop._anchor === anchor;
  closePop();
  if (same) return null;
  const el = h("div", { class: "pop " + cls, role: "dialog" }, content);
  el._anchor = anchor;
  el._onclose = onclose;
  openPop = el;
  anchor.setAttribute("aria-expanded", "true");
  place(el, 0, 0, anchor.getBoundingClientRect());
  const f = el.querySelector("input,button,select,textarea,[tabindex]");
  if (f && !cls.includes("nofocus")) setTimeout(() => f.focus(), 0);
  return el;
}

// menu: items are {label, kbd, action, disabled, danger, checked} or "-".
export function menu(items, x, y, anchor) {
  closePop();
  const el = h("div", { class: "pop menu", role: "menu" });
  for (const it of items) {
    if (it === "-") { el.append(h("div", { class: "sep", role: "separator" })); continue; }
    if (!it) continue;
    if (it.header) { el.append(h("div", { class: "mh" }, it.header)); continue; }
    el.append(h("button", {
      type: "button", role: "menuitem", class: "mi" + (it.danger ? " danger" : ""), disabled: it.disabled,
      onclick: () => { closePop(); it.action && it.action(); },
    }, h("span", { class: "mc" }, it.checked ? icon("check") : ""), h("span", { class: "ml" }, it.label), it.kbd ? h("span", { class: "mk" }, kbd(it.kbd)) : ""));
  }
  el._anchor = anchor || null;
  openPop = el;
  place(el, x, y, anchor ? anchor.getBoundingClientRect() : null);
  const first = el.querySelector(".mi:not([disabled])");
  if (first) first.focus();
  el.addEventListener("keydown", (e) => {
    const list = [...el.querySelectorAll(".mi:not([disabled])")];
    const i = list.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); (list[i + 1] || list[0]).focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); (list[i - 1] || list[list.length - 1]).focus(); }
  });
  return el;
}

document.addEventListener("pointerdown", (e) => {
  if (openPop && !openPop.contains(e.target) && !(openPop._anchor && openPop._anchor.contains(e.target))) closePop();
}, true);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && openPop) { const a = openPop._anchor; closePop(); if (a) a.focus(); e.stopPropagation(); e.preventDefault(); }
}, true);
export const popIsOpen = () => !!openPop;

// ---- sheets (modal dialogs) -----------------------------------------------------

export function sheet(title, body, buttons = [], { wide = false, onclose } = {}) {
  closePop();
  const prev = document.activeElement;
  const dlg = h("div", { class: "sheet" + (wide ? " wide" : ""), role: "dialog", "aria-modal": "true", "aria-label": title });
  const close = (v) => {
    back.remove();
    if (prev && prev.focus) prev.focus();
    if (onclose) onclose(v);
  };
  const foot = h("div", { class: "sheet-foot" });
  for (const b of buttons) {
    foot.append(h("button", { type: b.submit ? "submit" : "button", class: b.cls || "quiet", onclick: async (e) => {
      if (b.submit) return;
      e.preventDefault();
      const r = b.action ? await b.action() : undefined;
      if (r !== false) close(b.value);
    } }, b.label));
  }
  const form = h("form", { onsubmit: async (e) => {
    e.preventDefault();
    const b = buttons.find((x) => x.submit);
    if (!b) return;
    const r = b.action ? await b.action() : undefined;
    if (r !== false) close(b.value);
  } }, h("h2", {}, title), body, buttons.length ? foot : "");
  dlg.append(form);
  const back = h("div", { class: "sheet-back", onpointerdown: (e) => { if (e.target === back) close(); } }, dlg);
  back.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.stopPropagation(); close(); }
    if (e.key === "Tab") {
      const f = [...dlg.querySelectorAll("button,input,select,textarea,[tabindex]:not([tabindex='-1'])")].filter((x) => !x.disabled && x.offsetParent);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  });
  document.body.append(back);
  setTimeout(() => {
    const f = dlg.querySelector("input,select,textarea") || dlg.querySelector(".sheet-foot button:last-child");
    if (f) { f.focus(); if (f.select) f.select(); }
  }, 0);
  return { el: dlg, close };
}

export function ask(title, label, value = "", ok = "OK") {
  return new Promise((resolve) => {
    const input = h("input", { type: "text", value, "aria-label": label, maxlength: 200 });
    let result = null;
    sheet(title, h("label", {}, label, input), [
      { label: "Cancel" },
      { label: ok, cls: "", submit: true, action: () => { result = input.value.trim(); if (!result) return false; } },
    ], { onclose: () => resolve(result) });
  });
}

export function confirmSheet(title, text, ok = "OK", danger = false) {
  return new Promise((resolve) => {
    let yes = false;
    sheet(title, h("p", { class: "muted" }, text), [
      { label: "Cancel" },
      { label: ok, cls: danger ? "danger" : "", submit: true, action: () => { yes = true; } },
    ], { onclose: () => resolve(yes) });
  });
}

// pickFiles opens the file chooser.
export function pickFiles(accept, multiple = false) {
  return new Promise((resolve) => {
    const inp = h("input", { type: "file", accept, multiple, style: { display: "none" } });
    inp.addEventListener("change", () => { resolve([...inp.files]); inp.remove(); });
    inp.addEventListener("cancel", () => { resolve([]); inp.remove(); });
    document.body.append(inp);
    inp.click();
  });
}

export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: name, style: { display: "none" } });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 4000);
}

export function safeName(s) {
  return (String(s || "Deck").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").trim() || "Deck").slice(0, 120);
}

export const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function debounce(fn, ms) {
  let t;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.cancel = () => clearTimeout(t);
  d.flush = (...a) => { clearTimeout(t); fn(...a); };
  return d;
}

export function fmtDate(ms) {
  const d = new Date(ms), now = new Date();
  if (d.toDateString() === now.toDateString()) return "Today, " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Yesterday, " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toLocaleDateString([], { day: "numeric", month: "short", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

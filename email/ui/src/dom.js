// Small DOM helpers: elements, icons, menus, popovers, sheets, toasts.

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modKey = isMac ? "⌘" : "Ctrl+";
export const isMod = (e) => (isMac ? e.metaKey : e.ctrlKey);

// h builds an element: h("div.cls#id", {attrs, on: {click}}, children...)
export function h(sel, props, ...kids) {
  const m = sel.match(/^([a-z0-9-]+)?((?:[.#][^.#]+)*)$/i);
  const el = document.createElement(m[1] || "div");
  for (const part of (m[2] || "").match(/[.#][^.#]+/g) || []) {
    if (part[0] === ".") el.classList.add(part.slice(1));
    else el.id = part.slice(1);
  }
  if (props && (typeof props !== "object" || props instanceof Node || Array.isArray(props))) {
    kids.unshift(props);
    props = null;
  }
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "on") for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === "class") el.className += " " + v;
    else if (k === "html") el.innerHTML = v; // only for our own icon markup
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  append(el, kids);
  return el;
}

function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

export function clear(el, ...kids) {
  el.replaceChildren();
  append(el, kids);
  return el;
}

// ---- icons: SF Symbols-like line icons, drawn here ----------------------------

const P = {
  compose: '<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="M14 7l3 3"/>',
  reply: '<path d="M10 7L5 12l5 5"/><path d="M5 12h9a5 5 0 0 1 5 5v1"/>',
  replyAll: '<path d="M9 7l-5 5 5 5"/><path d="M13 7l-5 5 5 5"/><path d="M8 12h7a5 5 0 0 1 5 5v1"/>',
  forward: '<path d="M14 7l5 5-5 5"/><path d="M19 12h-9a5 5 0 0 0-5 5v1"/>',
  archive: '<rect x="3.5" y="4.5" width="17" height="4" rx="1"/><path d="M5 8.5v10a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-10"/><path d="M10 12.5h4"/>',
  trash: '<path d="M4.5 7h15"/><path d="M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/><path d="M6.5 7l1 12a1.5 1.5 0 0 0 1.5 1.4h6a1.5 1.5 0 0 0 1.5-1.4l1-12"/><path d="M10.5 11v6M13.5 11v6"/>',
  junk: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M7 9l10 6M17 9L7 15"/>',
  flag: '<path d="M6 21V4"/><path d="M6 4.5c3-1.6 5 .4 8 0s3.5-1 4.5-1v9c-1 0-1.5.6-4.5 1s-5-1.6-8 0"/>',
  flagFill: '<path d="M6 21V4" /><path d="M6 4.5c3-1.6 5 .4 8 0s3.5-1 4.5-1v9c-1 0-1.5.6-4.5 1s-5-1.6-8 0z" fill="currentColor"/>',
  unread: '<circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none"/>',
  envelope: '<rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/>',
  envelopeOpen: '<path d="M3 10l9-6 9 6v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/><path d="M3.5 10.5l8.5 5.5 8.5-5.5"/>',
  move: '<path d="M3.5 7.5V18a1.5 1.5 0 0 0 1.5 1.5h14a1.5 1.5 0 0 0 1.5-1.5V9.5A1.5 1.5 0 0 0 19 8h-7l-2-2.5H5A1.5 1.5 0 0 0 3.5 7z"/><path d="M10 13.5h5M13 11l2.5 2.5L13 16"/>',
  save: '<path d="M7 3.5h10a1 1 0 0 1 1 1V21l-6-4-6 4V4.5a1 1 0 0 1 1-1z"/>',
  more: '<circle cx="6" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="18" cy="12" r="1.3" fill="currentColor"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/>',
  search: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4v4.5H15"/>',
  chevronRight: '<path d="M9.5 6l6 6-6 6"/>',
  chevronDown: '<path d="M6 9.5l6 6 6-6"/>',
  chevronLeft: '<path d="M14.5 6l-6 6 6 6"/>',
  inbox: '<path d="M3.5 13.5l2.6-7.2A1.5 1.5 0 0 1 7.5 5.3h9a1.5 1.5 0 0 1 1.4 1l2.6 7.2V18a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18z"/><path d="M3.5 13.5h4.5l1.2 2h5.6l1.2-2h4.5"/>',
  drafts: '<path d="M6.5 3.5h7l4 4v12a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1z"/><path d="M13.5 3.5v4h4M8.5 12.5h7M8.5 16h5"/>',
  sent: '<path d="M20.5 3.5L3.5 10.5l7 3 3 7z"/><path d="M20.5 3.5l-10 10"/>',
  outbox: '<path d="M3.5 13.5V18a1.5 1.5 0 0 0 1.5 1.5h14a1.5 1.5 0 0 0 1.5-1.5v-4.5"/><path d="M12 15V4M8 8l4-4 4 4"/>',
  saved: '<path d="M7 3.5h10a1 1 0 0 1 1 1V21l-6-4-6 4V4.5a1 1 0 0 1 1-1z"/>',
  folder: '<path d="M3.5 7.5V18a1.5 1.5 0 0 0 1.5 1.5h14a1.5 1.5 0 0 0 1.5-1.5V9.5A1.5 1.5 0 0 0 19 8h-7l-2-2.5H5A1.5 1.5 0 0 0 3.5 7z"/>',
  all: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9h17"/>',
  star: '<path d="M12 4l2.4 5 5.4.7-4 3.7 1 5.4L12 16.2l-4.8 2.6 1-5.4-4-3.7 5.4-.7z"/>',
  clip: '<path d="M15.5 7.5l-6.8 6.8a2 2 0 0 0 2.8 2.8l7.1-7.1a3.5 3.5 0 0 0-5-5l-7.3 7.3a5 5 0 0 0 7.1 7.1l6.1-6.1"/>',
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  download: '<path d="M12 4v11M7.5 11l4.5 4.5 4.5-4.5"/><path d="M4.5 19.5h15"/>',
  bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z" stroke-width="2.2"/>',
  italic: '<path d="M10 5h8M6 19h8M14 5l-4 14"/>',
  underline: '<path d="M7 4.5v6a5 5 0 0 0 10 0v-6M5.5 20h13"/>',
  listBullet: '<circle cx="5" cy="7" r="1" fill="currentColor"/><circle cx="5" cy="12" r="1" fill="currentColor"/><circle cx="5" cy="17" r="1" fill="currentColor"/><path d="M9 7h11M9 12h11M9 17h11"/>',
  listNumber: '<path d="M9 7h11M9 12h11M9 17h11"/><path d="M4 5.5l1.3-.7V9M3.8 14c.3-.7 1.9-.9 2 .1.1.8-1.9 1.9-2 2.9h2.2" stroke-width="1.3"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  quote: '<path d="M5 5v14"/><path d="M9.5 8h9.5M9.5 12h9.5M9.5 16h6"/>',
  clearFormat: '<path d="M6 5h12M12 5l-3.5 14"/><path d="M14 14l6 6M20 14l-6 6"/>',
  text: '<path d="M5 6h14M12 6v13"/>',
  headers: '<path d="M4.5 6h15M4.5 10h15M4.5 14h9M4.5 18h6"/>',
  person: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.5v.1"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 8v.1"/>',
  image: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4.5 3.5 3 3-2.5 4.5 4"/>',
  up: '<path d="M6 14.5l6-6 6 6"/>',
  down: '<path d="M6 9.5l6 6 6-6"/>',
  sidebar: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M9.5 5v14"/>',
};

export function icon(name, cls = "") {
  const span = document.createElement("span");
  span.className = "ic " + cls;
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = `<svg viewBox="0 0 24 24">${P[name] || ""}</svg>`;
  return span;
}

// button with an icon, a label for screen readers and a tooltip with its
// keyboard shortcut.
export function iconButton(name, label, onClick, key) {
  const tip = key ? `${label} (${key})` : label;
  return h("button.tool", { type: "button", title: tip, "aria-label": label, on: { click: onClick } }, icon(name));
}

// ---- floating layers -----------------------------------------------------------

let openLayer = null;

// Layers go into the open modal dialog, if any, so they show above it.
const layerHost = () => [...document.querySelectorAll("dialog[open]:not(.closing)")].pop() || document.body;

export function closeLayer() {
  if (openLayer) {
    const l = openLayer;
    openLayer = null;
    l.close();
  }
}

// popover shows content next to an anchor; it closes on Escape or outside clicks.
export function popover(anchor, content, { align = "start", cls = "" } = {}) {
  closeLayer();
  const pop = h("div.popover" + (cls ? "." + cls : ""), { role: "dialog" }, content);
  layerHost().append(pop);
  const place = () => {
    const r = anchor.getBoundingClientRect();
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    let left = align === "end" ? r.right - pw : r.left;
    left = Math.max(8, Math.min(left, innerWidth - pw - 8));
    let top = r.bottom + 6;
    if (top + ph > innerHeight - 8) top = Math.max(8, r.top - ph - 6);
    pop.style.left = left + "px";
    pop.style.top = top + "px";
  };
  place();
  const onDown = (e) => {
    if (!pop.contains(e.target) && !anchor.contains(e.target)) closeLayer();
  };
  setTimeout(() => document.addEventListener("mousedown", onDown), 0);
  const layer = {
    close() {
      document.removeEventListener("mousedown", onDown);
      pop.remove();
      anchor.focus?.();
    },
  };
  openLayer = layer;
  const first = pop.querySelector("input, button, select, [tabindex]");
  first?.focus();
  return { el: pop, close: closeLayer, place };
}

// menu is a context or pull-down menu: items are {label, icon, key, action,
// danger, disabled} or "-" for a separator.
export function menu(items, at) {
  closeLayer();
  const el = h("div.menu", { role: "menu" });
  const buttons = [];
  for (const it of items) {
    if (!it) continue;
    if (it === "-") {
      el.append(h("div.menu-sep", { role: "separator" }));
      continue;
    }
    const b = h("button.menu-item" + (it.danger ? ".danger" : ""), {
      type: "button", role: "menuitem", disabled: !!it.disabled,
      on: { click: () => { closeLayer(); it.action(); } },
    }, it.icon ? icon(it.icon) : h("span.ic"), h("span.menu-label", it.label), it.key ? h("span.menu-key", it.key) : null);
    buttons.push(b);
    el.append(b);
  }
  layerHost().append(el);
  let x, y;
  if (at instanceof Element) {
    const r = at.getBoundingClientRect();
    x = r.left;
    y = r.bottom + 4;
  } else {
    x = at.x;
    y = at.y;
  }
  x = Math.max(6, Math.min(x, innerWidth - el.offsetWidth - 6));
  if (y + el.offsetHeight > innerHeight - 6) y = Math.max(6, y - el.offsetHeight);
  el.style.left = x + "px";
  el.style.top = y + "px";
  const onDown = (e) => { if (!el.contains(e.target)) closeLayer(); };
  const onKey = (e) => {
    const i = buttons.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); buttons[(i + 1) % buttons.length]?.focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); buttons[(i - 1 + buttons.length) % buttons.length]?.focus(); }
  };
  setTimeout(() => document.addEventListener("mousedown", onDown), 0);
  el.addEventListener("keydown", onKey);
  openLayer = { close() { document.removeEventListener("mousedown", onDown); el.remove(); } };
  buttons.find((b) => !b.disabled)?.focus();
}

// sheet opens a modal dialog that slides from the top like a macOS sheet.
export function sheet({ title, body, footer, cls = "", onClose, label }) {
  closeLayer();
  const prev = document.activeElement;
  const dlg = h("dialog.sheet" + (cls ? "." + cls : ""), { "aria-label": label || title });
  const head = title ? h("header.sheet-head", h("h2", title)) : null;
  const content = h("div.sheet-body", body);
  const foot = footer ? h("footer.sheet-foot", footer) : null;
  dlg.append(...[head, content, foot].filter(Boolean));
  document.body.append(dlg);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    dlg.classList.add("closing");
    const done = () => {
      if (toastBox && dlg.contains(toastBox)) document.body.append(toastBox);
      dlg.close();
      dlg.remove();
      prev?.focus?.();
      onClose?.();
    };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) done();
    else setTimeout(done, 140);
  };
  dlg.addEventListener("cancel", (e) => { e.preventDefault(); if (!openLayer) close(); else closeLayer(); });
  dlg.showModal();
  return { el: dlg, body: content, head, foot, close, setTitle: (t) => head && (head.querySelector("h2").textContent = t) };
}

let toastBox;
// toast shows a short message at the bottom; role=status for screen readers.
export function toast(msg, { error = false, action, actionLabel, ms = 4200 } = {}) {
  if (!toastBox) {
    toastBox = h("div.toasts", { role: "status", "aria-live": "polite" });
    document.body.append(toastBox);
  }
  // Inside an open dialog, toasts must be in its top layer to show.
  const dlg = [...document.querySelectorAll("dialog[open]:not(.closing)")].pop();
  (dlg || document.body).append(toastBox);
  const t = h("div.toast" + (error ? ".error" : ""), error ? icon("warn") : null, h("span", msg),
    action ? h("button.link", { type: "button", on: { click: () => { t.remove(); action(); } } }, actionLabel) : null);
  toastBox.append(t);
  setTimeout(() => t.classList.add("out"), ms);
  setTimeout(() => t.remove(), ms + 300);
}

// confirmSheet asks a yes/no question.
export function confirmSheet(title, text, okLabel, { danger = false } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const ok = h("button" + (danger ? ".danger" : ""), { type: "button", on: { click: () => { answered = true; s.close(); resolve(true); } } }, okLabel);
    const cancel = h("button.quiet", { type: "button", on: { click: () => s.close() } }, "Cancel");
    const s = sheet({ title, body: h("p", text), footer: [cancel, ok], cls: "small", onClose: () => { if (!answered) resolve(false); } });
    ok.focus();
  });
}

// Small UI kit: DOM builder, popovers, menus, sheets, toasts, tooltips.
import { icon } from "./icons.js";

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const MOD = isMac ? "⌘" : "Ctrl+";

// keyLabel turns "Mod-Shift-b" into "⇧⌘B" or "Ctrl+Shift+B".
export function keyLabel(k) {
  if (!k) return "";
  const parts = k.split("-");
  const key = parts.pop();
  const name = key.length === 1 ? key.toUpperCase() : { Enter: "↩", Backspace: "⌫", ArrowUp: "↑", ArrowDown: "↓" }[key] || key;
  if (isMac) {
    const sym = { Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Mod: "⌘" };
    const order = ["Ctrl", "Alt", "Shift", "Mod"];
    return order.filter((m) => parts.includes(m)).map((m) => sym[m]).join("") + name;
  }
  return [...parts.map((m) => (m === "Mod" ? "Ctrl" : m)), name].join("+");
}

// h builds an element: h("button.quiet#id", {onclick, title}, children…)
export function h(sel, props, ...kids) {
  const m = /^([a-z0-9-]*)((?:[.#][\w-]+)*)$/i.exec(sel) || [];
  const el = document.createElement(m[1] || "div");
  for (const part of (m[2] || "").match(/[.#][\w-]+/g) || []) {
    if (part[0] === ".") el.classList.add(part.slice(1));
    else el.id = part.slice(1);
  }
  if (props && (typeof props !== "object" || props instanceof Node || Array.isArray(props))) {
    kids.unshift(props);
    props = null;
  }
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export function iconEl(name, cls) {
  const span = document.createElement("span");
  span.className = "icw";
  span.innerHTML = icon(name, cls);
  return span.firstChild;
}

// tool makes a toolbar button with an icon, a tooltip and an optional
// shortcut shown in the tooltip.
export function tool(name, label, onclick, opts = {}) {
  const b = h("button.tb", { type: "button", "aria-label": label, onmousedown: (e) => opts.keepFocus !== false && e.preventDefault(), onclick });
  b.innerHTML = icon(name) + (opts.text ? `<span class="tb-text">${esc(opts.text)}</span>` : "") + (opts.caret ? icon("chevronDown", "caret") : "");
  tip(b, label + (opts.key ? `  ${keyLabel(opts.key)}` : ""));
  return b;
}

export function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---- tooltips ---------------------------------------------------------------
let tipEl, tipTimer;
export function tip(el, text) {
  el.dataset.tip = text;
  if (!el.hasAttribute("aria-label")) el.setAttribute("aria-label", text);
}
document.addEventListener("pointerover", (e) => {
  const t = e.target.closest && e.target.closest("[data-tip]");
  clearTimeout(tipTimer);
  if (tipEl) { tipEl.remove(); tipEl = null; }
  if (!t || e.pointerType === "touch") return;
  tipTimer = setTimeout(() => {
    if (!t.isConnected || document.querySelector(".pop.open")) return;
    tipEl = h("div.tooltip", t.dataset.tip);
    document.body.append(tipEl);
    const r = t.getBoundingClientRect();
    const tr = tipEl.getBoundingClientRect();
    let x = r.left + r.width / 2 - tr.width / 2;
    x = Math.max(6, Math.min(innerWidth - tr.width - 6, x));
    let y = r.bottom + 6;
    if (y + tr.height > innerHeight - 4) y = r.top - tr.height - 6;
    tipEl.style.left = x + "px";
    tipEl.style.top = y + "px";
  }, 550);
});
document.addEventListener("pointerdown", () => { clearTimeout(tipTimer); if (tipEl) { tipEl.remove(); tipEl = null; } }, true);

// ---- popovers ---------------------------------------------------------------
let openPop = null;

export function closePop() {
  if (openPop) {
    const p = openPop;
    openPop = null;
    p.el.remove();
    if (p.anchor) p.anchor.classList.remove("on-pop");
    p.onclose && p.onclose();
  }
}

// popover shows content next to anchor (an element or {x, y}).
export function popover(anchor, content, opts = {}) {
  closePop();
  const el = h("div.pop" + (opts.cls ? "." + opts.cls : ""), { role: opts.role || "dialog" }, content);
  document.body.append(el);
  const isEl = anchor instanceof Element;
  const r = isEl ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y, width: 0 };
  const pr = el.getBoundingClientRect();
  let x = opts.align === "right" ? r.right - pr.width : opts.align === "center" ? r.left + r.width / 2 - pr.width / 2 : r.left;
  x = Math.max(8, Math.min(innerWidth - pr.width - 8, x));
  let y = r.bottom + 6;
  if (y + pr.height > innerHeight - 8) y = Math.max(8, r.top - pr.height - 6);
  if (y + pr.height > innerHeight - 8) { y = 8; el.style.maxHeight = innerHeight - 16 + "px"; }
  el.style.left = x + "px";
  el.style.top = y + "px";
  requestAnimationFrame(() => el.classList.add("open"));
  openPop = { el, anchor: isEl ? anchor : null, onclose: opts.onclose };
  if (isEl) anchor.classList.add("on-pop");
  const f = el.querySelector("[autofocus], input, select, textarea, button:not([disabled])");
  if (f && opts.focus !== false) setTimeout(() => f.focus(), 0);
  return el;
}

document.addEventListener("pointerdown", (e) => {
  if (openPop && !openPop.el.contains(e.target) && !(openPop.anchor && openPop.anchor.contains(e.target))) closePop();
}, true);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && openPop) { e.preventDefault(); e.stopPropagation(); closePop(); }
}, true);

// menu shows a list of actions. items: {label, icon, key, run, disabled,
// checked, danger, sub: [...]} or "-" for a separator.
export function menu(anchor, items, opts = {}) {
  const list = h("div.menu", { role: "menu" });
  const build = (container, items) => {
    for (const it of items) {
      if (!it) continue;
      if (it === "-") { container.append(h("div.sep", { role: "separator" })); continue; }
      if (it.header) { container.append(h("div.menu-h", it.header)); continue; }
      const b = h("button.mi" + (it.danger ? ".danger" : ""), { type: "button", role: it.checked != null ? "menuitemcheckbox" : "menuitem", disabled: !!it.disabled });
      if (it.checked != null) b.setAttribute("aria-checked", it.checked ? "true" : "false");
      b.innerHTML = `<span class="mi-check">${it.checked ? icon("check") : ""}</span>${it.icon ? icon(it.icon) : ""}<span class="mi-l"></span>${it.key ? `<kbd>${esc(keyLabel(it.key))}</kbd>` : ""}${it.sub ? icon("chevronRight", "mi-sub") : ""}`;
      b.querySelector(".mi-l").textContent = it.label;
      if (it.style) b.querySelector(".mi-l").setAttribute("style", it.style);
      if (it.sub) {
        b.onclick = () => menu(b, it.sub, { align: "left", from: list });
      } else {
        b.onclick = () => { closePop(); it.run && it.run(); };
      }
      container.append(b);
    }
  };
  build(list, items);
  list.addEventListener("keydown", (e) => {
    const btns = [...list.querySelectorAll("button.mi:not([disabled])")];
    const i = btns.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); btns[(i + 1) % btns.length]?.focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length]?.focus(); }
  });
  const el = popover(anchor, list, { cls: "menu-pop", role: "presentation", align: opts.align, focus: opts.focus });
  return el;
}

// ---- sheets (modal dialogs) ---------------------------------------------------
export function sheet(title, body, actions = [], opts = {}) {
  closePop();
  const prev = document.activeElement;
  const box = h("div.sheet" + (opts.wide ? ".wide" : ""), { role: "dialog", "aria-modal": "true", "aria-label": title });
  const close = () => {
    back.classList.remove("open");
    setTimeout(() => back.remove(), 160);
    document.removeEventListener("keydown", onKey, true);
    if (prev && prev.focus) prev.focus();
    opts.onclose && opts.onclose();
  };
  const foot = h("div.sheet-actions");
  for (const a of actions) {
    const b = h("button" + (a.quiet ? ".quiet" : "") + (a.danger ? ".danger" : ""), { type: a.submit ? "submit" : "button" }, a.label);
    b.onclick = async (e) => {
      e.preventDefault();
      if (a.run) {
        const r = await a.run(b);
        if (r === false) return;
      }
      close();
    };
    if (a.left) b.classList.add("left");
    foot.append(b);
  }
  const form = h("form", { onsubmit: (e) => { e.preventDefault(); const def = [...foot.querySelectorAll("button")].find((b) => b.type === "submit"); def && def.click(); } },
    h("h2", title), body, actions.length ? foot : null);
  box.append(form);
  const back = h("div.sheet-back", box);
  back.addEventListener("pointerdown", (e) => { if (e.target === back && opts.dismiss !== false) close(); });
  const onKey = (e) => {
    if (e.key === "Escape" && !document.querySelector(".pop.open")) { e.preventDefault(); close(); }
    if (e.key === "Tab") {
      const f = [...box.querySelectorAll("button, input, select, textarea, [tabindex]")].filter((x) => !x.disabled && x.offsetParent);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  };
  document.addEventListener("keydown", onKey, true);
  document.body.append(back);
  requestAnimationFrame(() => back.classList.add("open"));
  setTimeout(() => {
    const f = box.querySelector("[autofocus]") || box.querySelector("input, select, textarea") || foot.querySelector("button[type=submit]");
    f && f.focus();
    if (f && f.select && f.tagName === "INPUT") f.select();
  }, 30);
  return { close, el: box };
}

export function confirmSheet(title, text, label, opts = {}) {
  return new Promise((resolve) => {
    let ok = false;
    sheet(title, h("p.sheet-text", text), [
      { label: "Cancel", quiet: true },
      { label, danger: opts.danger, submit: true, run: () => { ok = true; } },
    ], { onclose: () => resolve(ok) });
  });
}

export function promptSheet(title, label, value, action = "Save") {
  return new Promise((resolve) => {
    let out = null;
    const input = h("input", { type: "text", value: value || "", "aria-label": label, maxlength: 120 });
    sheet(title, h("label", label, input), [
      { label: "Cancel", quiet: true },
      { label: action, submit: true, run: () => { out = input.value; } },
    ], { onclose: () => resolve(out) });
  });
}

// ---- toasts -------------------------------------------------------------------
let toastBox;
export function toast(text, opts = {}) {
  if (!toastBox) { toastBox = h("div.toasts", { role: "status", "aria-live": "polite" }); document.body.append(toastBox); }
  const t = h("div.toast" + (opts.bad ? ".bad" : ""), h("span", text));
  if (opts.action) t.append(h("button.quiet", { type: "button", onclick: () => { opts.action.run(); t.remove(); } }, opts.action.label));
  toastBox.append(t);
  requestAnimationFrame(() => t.classList.add("open"));
  setTimeout(() => { t.classList.remove("open"); setTimeout(() => t.remove(), 250); }, opts.time || 3800);
}

// segmented control
export function segmented(options, value, onchange, label) {
  const el = h("div.seg", { role: "radiogroup", "aria-label": label || "" });
  const set = (v) => {
    for (const b of el.children) {
      const on = b.dataset.v === String(v);
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", on ? "true" : "false");
    }
  };
  for (const o of options) {
    const b = h("button", { type: "button", role: "radio", "data-v": String(o.value), onclick: () => { set(o.value); onchange(o.value); } });
    if (o.icon) { b.innerHTML = icon(o.icon); tip(b, o.label); } else b.textContent = o.label;
    el.append(b);
  }
  set(value);
  el.set = set;
  return el;
}

export function relTime(t) {
  const d = new Date(t);
  const now = new Date();
  const diff = (now - d) / 1000;
  if (diff < 60) return "Just now";
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (d.toDateString() === now.toDateString()) return "Today, " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Yesterday, " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toLocaleDateString([], { year: d.getFullYear() === now.getFullYear() ? undefined : "numeric", month: "short", day: "numeric" });
}

// download hands a Blob to the browser as a file.
export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: name, style: "display:none" });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 4000);
}

export function safeFileName(t) {
  return (String(t || "Untitled").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").trim() || "Untitled").slice(0, 100);
}

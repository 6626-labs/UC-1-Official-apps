// Workbench widgets shared by every view: context menus, modal dialogs,
// the quick pick (quick open, command palette, pickers) and notifications.
import { h, icon, keyLabel, highlight } from "./dom.js";

// ---- context menu ----------------------------------------------------------

let menuEl = null;
export function closeMenu() {
  if (!menuEl) return;
  menuEl.remove();
  menuEl = null;
  document.removeEventListener("mousedown", outside, true);
  window.removeEventListener("blur", closeMenu);
  window.removeEventListener("resize", closeMenu);
}
function outside(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }

// items: [{label, key, run, disabled, danger} | "-"]
export function contextMenu(x, y, items) {
  closeMenu();
  const rows = [];
  menuEl = h("div", { class: "menu", role: "menu" });
  for (const it of items) {
    if (it === "-") { menuEl.append(h("div", { class: "sep", role: "separator" })); continue; }
    const row = h("div", {
      class: "mi" + (it.disabled ? " off" : "") + (it.danger ? " danger" : ""), role: "menuitem", tabindex: "-1",
      "aria-disabled": it.disabled ? "true" : null,
      onclick: () => { if (it.disabled) return; closeMenu(); it.run(); },
      onmousemove: () => row.focus(),
    }, h("span", { class: "ml" }, it.label), h("span", { class: "mk" }, keyLabel(it.key)));
    if (!it.disabled) rows.push(row);
    menuEl.append(row);
  }
  menuEl.addEventListener("keydown", (e) => {
    const i = rows.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); rows[(i + 1) % rows.length]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); rows[(i - 1 + rows.length) % rows.length]?.focus(); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); document.activeElement.click(); }
    else if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); closeMenu(); }
  });
  document.body.append(menuEl);
  const r = menuEl.getBoundingClientRect();
  menuEl.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 4)) + "px";
  menuEl.style.top = Math.max(4, y + r.height > innerHeight - 4 ? y - r.height : y) + "px";
  setTimeout(() => {
    document.addEventListener("mousedown", outside, true);
    window.addEventListener("blur", closeMenu);
    window.addEventListener("resize", closeMenu);
  });
  rows[0]?.focus({ preventScroll: true });
}

// menuFrom opens a context menu under a button.
export function menuFrom(button, items) {
  const r = button.getBoundingClientRect();
  contextMenu(r.left, r.bottom + 2, items);
}

// ---- modal dialog ----------------------------------------------------------

// dialog resolves with the chosen button's value, or cancel's value.
// buttons: [{label, value, primary, danger}]
export function dialog({ title, message, detail, buttons, cancel = null, kind = "info" }) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const done = (v) => {
      back.remove();
      document.removeEventListener("keydown", key, true);
      prev?.focus?.();
      resolve(v);
    };
    const btns = buttons.map((b) => h("button", {
      type: "button", class: "btn" + (b.primary ? " primary" : "") + (b.danger ? " danger" : ""), onclick: () => done(b.value),
    }, b.label));
    const box = h("div", { class: "dialog", role: "alertdialog", "aria-modal": "true", "aria-label": title || message },
      h("div", { class: "dbody" },
        icon(kind === "warning" ? "error" : "info", "dicon " + kind),
        h("div", {},
          title ? h("h2", {}, title) : null,
          h("p", { class: "dmsg" }, message),
          detail ? h("p", { class: "ddetail" }, detail) : null)),
      h("div", { class: "dbtns" }, btns));
    const back = h("div", { class: "modal", onmousedown: (e) => { if (e.target === back) done(cancel); } }, box);
    const key = (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(cancel); }
      else if (e.key === "Tab") {
        // Keep focus inside the dialog.
        const i = btns.indexOf(document.activeElement);
        e.preventDefault();
        btns[(i + (e.shiftKey ? -1 : 1) + btns.length) % btns.length].focus();
      }
    };
    document.addEventListener("keydown", key, true);
    document.body.append(back);
    (btns.find((_, i) => buttons[i].primary) || btns[0]).focus();
  });
}

// ---- quick pick ------------------------------------------------------------

let pick = null;
export const quickPickOpen = () => !!pick;
export function closeQuickPick() { pick?.close(); }

// quickPick shows the VS Code-style picker at the top of the window.
//   source(value) → {items:[{label, description, detail, key, icon, idx, didx}], message?, placeholder?}
//     (may return a promise)
//   accept(item, value) → return true to keep the picker open
//   value, placeholder, title
export function quickPick({ source, accept, value = "", placeholder = "", title = "", select = false }) {
  pick?.close();
  const prev = document.activeElement;
  const input = h("input", { class: "qp-input", spellcheck: "false", autocomplete: "off", placeholder, "aria-label": title || placeholder, value });
  const list = h("div", { class: "qp-list", role: "listbox" });
  const msg = h("div", { class: "qp-msg", hidden: true });
  const head = title ? h("div", { class: "qp-title" }, title) : null;
  const box = h("div", { class: "qp", role: "dialog" }, head, h("div", { class: "qp-in" }, input), msg, list);
  const back = h("div", { class: "qp-back", onmousedown: (e) => { if (e.target === back) close(); } }, box);
  let items = [], sel = 0, seq = 0;

  function close() {
    if (pick !== self) return;
    pick = null;
    back.remove();
    if (prev && document.contains(prev)) prev.focus({ preventScroll: true });
  }
  async function refresh() {
    const my = ++seq;
    const res = await source(input.value);
    if (my !== seq || pick !== self) return;
    items = res.items || [];
    input.placeholder = res.placeholder ?? placeholder;
    msg.hidden = !res.message;
    msg.textContent = res.message || "";
    msg.className = "qp-msg" + (res.error ? " bad" : "");
    sel = Math.min(Math.max(0, res.selected ?? 0), Math.max(0, items.length - 1));
    render();
  }
  function render() {
    list.replaceChildren(...items.slice(0, 200).map((it, i) => h("div", {
      class: "qp-item" + (i === sel ? " on" : "") + (it.separator ? " sepabove" : ""), role: "option", "aria-selected": i === sel ? "true" : "false",
      onmousedown: (e) => e.preventDefault(),
      onclick: () => { sel = i; go(); },
      onmousemove: () => { if (sel !== i) { sel = i; mark(); } },
    },
    it.icon || null,
    h("span", { class: "qp-label" }, highlight(it.label, it.idx)),
    it.description ? h("span", { class: "qp-desc" }, highlight(it.description, it.didx)) : null,
    h("span", { class: "qp-grow" }),
    it.group ? h("span", { class: "qp-group" }, it.group) : null,
    it.key ? h("span", { class: "qp-key" }, keyLabel(it.key)) : null)));
    mark();
  }
  function mark() {
    [...list.children].forEach((c, i) => { c.classList.toggle("on", i === sel); c.setAttribute("aria-selected", i === sel); });
    list.children[sel]?.scrollIntoView({ block: "nearest" });
  }
  async function go() {
    const it = items[sel];
    if (!it && !input.value) return;
    const keep = await accept(it, input.value);
    if (keep) { refresh(); return; }
    close();
  }
  input.addEventListener("input", refresh);
  input.addEventListener("keydown", (e) => {
    const n = Math.min(items.length, 200);
    if (e.key === "ArrowDown") { e.preventDefault(); if (n) { sel = (sel + 1) % n; mark(); } }
    else if (e.key === "ArrowUp") { e.preventDefault(); if (n) { sel = (sel - 1 + n) % n; mark(); } }
    else if (e.key === "PageDown") { e.preventDefault(); sel = Math.min(n - 1, sel + 10); mark(); }
    else if (e.key === "PageUp") { e.preventDefault(); sel = Math.max(0, sel - 10); mark(); }
    else if (e.key === "Enter") { e.preventDefault(); go(); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
  });
  input.addEventListener("blur", () => setTimeout(() => { if (pick === self && !box.contains(document.activeElement)) close(); }, 0));
  const self = { close, setValue(v) { input.value = v; refresh(); }, input };
  pick = self;
  document.body.append(back);
  input.focus();
  if (select) input.select();
  else input.setSelectionRange(input.value.length, input.value.length);
  refresh();
  return self;
}

// inputBox asks for one line of text with live validation.
export function inputBox({ title, placeholder, value = "", validate = () => "", selectBase = false }) {
  return new Promise((resolve) => {
    let resolved = false;
    const p = quickPick({
      title, placeholder, value, select: !selectBase,
      source: async (v) => {
        const err = v ? validate(v) : "";
        return { items: [], message: err || (v ? `Press Enter to confirm or Escape to cancel.` : ""), error: !!err };
      },
      accept: (_, v) => {
        if (!v || validate(v)) return true;
        resolved = true;
        resolve(v);
        return false;
      },
    });
    if (selectBase) {
      const dot = value.lastIndexOf(".");
      p.input.setSelectionRange(0, dot > 0 ? dot : value.length);
    }
    const obs = new MutationObserver(() => {
      if (!document.contains(p.input)) { obs.disconnect(); if (!resolved) resolve(null); }
    });
    obs.observe(document.body, { childList: true });
  });
}

// ---- notifications -----------------------------------------------------------

let toasts;
// toast shows a notification at the bottom right. kind: info | error.
export function toast(message, kind = "info", actions = []) {
  if (!toasts) { toasts = h("div", { class: "toasts", role: "status", "aria-live": "polite" }); document.body.append(toasts); }
  const t = h("div", { class: "toast " + kind },
    icon(kind === "error" ? "error" : "info", "ticon"),
    h("div", { class: "tmsg" }, message),
    actions.length ? h("div", { class: "tacts" }, actions.map((a) => h("button", { class: "btn", type: "button", onclick: () => { t.remove(); a.run(); } }, a.label))) : null,
    h("button", { class: "ib tclose", type: "button", title: "Close", "aria-label": "Close", onclick: () => t.remove() }, icon("close")));
  toasts.append(t);
  while (toasts.children.length > 3) toasts.firstChild.remove();
  setTimeout(() => t.remove(), kind === "error" ? 9000 : 4500);
}

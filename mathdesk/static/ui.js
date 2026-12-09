// DOM helpers. Text from projects is only ever set through textContent.
export const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return node;
};

// The shared icons (UI.md section 6): new, import, export (up arrow), box.
const GLYPH = {
  new: "M8 3v10M3 8h10",
  import: "M8 2v8M4.5 7 8 10.5 11.5 7M3 13.5h10",
  export: "M8 10V2M4.5 5 8 1.5 11.5 5M3 13.5h10",
  box: "M4.5 2.5h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM2.5 6.5h11M6.5 6.5v7",
  back: "M10 3 5 8l5 5",
};
export function glyph(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "uc-i");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", GLYPH[name]);
  svg.append(path);
  return svg;
}

// kind: "" main (blue), "quiet" secondary (grey), "danger".
export function button(label, onclick, kind = "", icon = "") {
  const b = el("button", { type: "button", onclick, className: kind });
  if (icon) b.append(glyph(icon));
  b.append(label);
  return b;
}

let timer = 0;
export function toast(message, bad = false) {
  const t = document.getElementById("toast");
  t.textContent = message;
  t.className = bad ? "show bad" : "show";
  clearTimeout(timer);
  timer = setTimeout(() => (t.className = ""), bad ? 7000 : 3500);
}

export const download = (name, data, type) => {
  const url = URL.createObjectURL(new Blob([data], { type }));
  el("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
};

export const pickFiles = (accept) => new Promise((resolve) => {
  const input = el("input", { type: "file", accept, multiple: true });
  input.onchange = () => resolve([...input.files]);
  input.click();
});

export const size = (n) => (n < 1024 ? n + " B" : n < 1048576 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1048576).toFixed(1) + " MB");

// A drop-down menu or popover under an anchor. One at a time; Escape or a
// click elsewhere closes it. items: { label, kbd, onclick, off, sep, head }.
let openMenuNode = null;
export function closeMenu() {
  openMenuNode?.remove();
  openMenuNode = null;
}
export function menu(anchor, items, { right = false, extra = null } = {}) {
  closeMenu();
  const box = el("div", { className: "md-menu", role: "menu" });
  if (extra) box.append(extra);
  const list = el("div", { className: "md-menu-list" });
  for (const it of items) {
    if (it.sep) { list.append(el("hr")); continue; }
    if (it.head) { list.append(el("h4", { textContent: it.head })); continue; }
    const b = el("button", { type: "button", role: "menuitem", className: "item" + (it.off ? " off" : "") },
      el("span", { textContent: it.label }), it.kbd ? el("kbd", { textContent: it.kbd }) : null);
    b.onclick = (e) => {
      e.stopPropagation();
      if (it.off) return;
      if (it.keepOpen) { it.onclick(b); return; }
      closeMenu();
      it.onclick();
    };
    list.append(b);
  }
  box.append(list);
  document.body.append(box);
  const r = anchor.getBoundingClientRect();
  box.style.top = r.bottom + 6 + "px";
  if (right) box.style.right = innerWidth - r.right + "px";
  else box.style.left = Math.min(r.left, innerWidth - box.offsetWidth - 8) + "px";
  openMenuNode = box;
  const away = (e) => {
    if (!box.contains(e.target)) { closeMenu(); document.removeEventListener("pointerdown", away, true); }
  };
  setTimeout(() => document.addEventListener("pointerdown", away, true));
  box.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeMenu(); anchor.focus?.(); } });
  box.querySelector("input,button")?.focus();
  return box;
}

// Small DOM helpers. Everything that comes from a database (names, values,
// error messages) goes in as text nodes or textContent, never as markup.

const SVG = "http://www.w3.org/2000/svg";

const ICONS = {
  new: "M8 3v10M3 8h10",
  import: "M8 2v8M4.5 7 8 10.5 11.5 7M3 13.5h10",
  export: "M8 11V3M4.5 6 8 2.5 11.5 6M3 13.5h10",
  box: "M2.5 6.5h11M6.5 6.5v7",
  search: "m10 10 3.5 3.5",
  back: "M10 3 5 8l5 5",
  table: "M2.5 6.5h11M6.5 6.5V13",
};

// icon draws one of the shared outline icons.
export function icon(name, cls = "uc-i") {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", cls);
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const shapes = [];
  if (name === "box" || name === "table") shapes.push(["rect", { x: 2.5, y: name === "box" ? 2.5 : 3, width: 11, height: name === "box" ? 11 : 10, rx: name === "box" ? 2 : 1.5 }]);
  if (name === "search") shapes.push(["circle", { cx: 7, cy: 7, r: 4 }]);
  for (const [tag, attrs] of shapes) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

function add(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

// h builds an element: h("button", {class: "quiet", onclick: fn}, "Text").
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value" || k === "checked" || k === "disabled" || k === "title" || k === "placeholder" || k === "type" || k === "hidden" || k === "multiple" || k === "accept" || k === "autofocus" || k === "spellcheck") el[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  add(el, kids);
  return el;
}

export function clear(el, ...kids) {
  el.replaceChildren();
  add(el, kids);
  return el;
}

export function button(label, props, ...kids) {
  return h("button", { type: "button", ...props }, ...kids, label);
}

// say shows a message under the toolbar; errors stay until dismissed by the
// next action, other messages fade.
let msgTimer = 0;
export function say(text, kind = "ok") {
  let box = document.getElementById("msgs");
  if (!box) {
    box = h("div", { id: "msgs", class: "msg", "aria-live": "polite" });
    document.getElementById("app").prepend(box);
  }
  clearTimeout(msgTimer);
  clear(box, h("p", { class: kind === "err" ? "err" : "ok", role: kind === "err" ? "alert" : "status" }, text));
  if (kind !== "err") msgTimer = setTimeout(() => box.replaceChildren(), 4000);
}
export function unsay() {
  const box = document.getElementById("msgs");
  if (box) box.replaceChildren();
}

// dialog opens a modal. fields is a DOM node for the body; actions are
// {label, kind: "main"|"quiet"|"danger", run}. run may return false to stay open.
export function dialog({ title, body, actions, width, onClose }) {
  const veil = h("div", { class: "veil" });
  const prev = document.activeElement;
  const close = () => {
    veil.remove();
    document.removeEventListener("keydown", onKey, true);
    if (prev && prev.focus) prev.focus();
    onClose?.();
  };
  const foot = h("div", { class: "foot" });
  const buttons = [];
  actions.forEach((a, i) => {
    if (a.kind === "quiet" && i > 0 && !foot.querySelector(".sp")) foot.append(h("span", { class: "sp" }));
    const b = h("button", { type: "button", class: a.kind === "quiet" ? "quiet" : a.kind === "danger" ? "danger" : "" }, a.label);
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        if ((await a.run?.()) !== false) close();
      } finally {
        b.disabled = false;
      }
    });
    buttons.push(b);
    foot.append(b);
  });
  const box = h("div", { class: "dlg", role: "dialog", "aria-modal": "true", "aria-label": title }, h("h2", null, title), h("div", { class: "in" }, body), foot);
  if (width) box.style.width = width + "px";
  veil.append(box);
  function onKey(e) {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    } else if (e.key === "Enter" && e.target.tagName === "INPUT" && !e.isComposing) {
      const main = buttons.find((b) => !b.classList.contains("quiet"));
      if (main && !main.disabled) main.click();
    }
  }
  document.addEventListener("keydown", onKey, true);
  veil.addEventListener("mousedown", (e) => {
    if (e.target === veil) close();
  });
  document.body.append(veil);
  const first = box.querySelector("input, select, button");
  if (first) first.focus();
  return { close, box };
}

// ask opens a dialog with one text field.
export function ask({ title, label, value = "", ok = "Save" }) {
  return new Promise((resolve) => {
    const input = h("input", { value, spellcheck: false, "aria-label": label });
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    dialog({
      title,
      body: [h("label", null, label), input],
      onClose: () => finish(null),
      actions: [
        { label: ok, run: () => (input.value.trim() ? (finish(input.value.trim()), true) : false) },
        { label: "Cancel", kind: "quiet", run: () => finish(null) },
      ],
    });
  });
}

export function confirmBox({ title, text, ok, danger }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    dialog({
      title,
      body: h("p", { class: "small" }, text),
      onClose: () => finish(false),
      actions: [
        { label: ok, kind: danger ? "danger" : "main", run: () => finish(true) },
        { label: "Cancel", kind: "quiet", run: () => finish(false) },
      ],
    });
  });
}

// popup shows a menu next to an anchor. items: {label, run, small, checked,
// disabled, keep} or "-" for a rule. Returns close().
let openPopup = null;
export function popup(anchor, items, { align = "left", content } = {}) {
  openPopup?.();
  const pop = h("div", { class: "menu-pop", role: "menu" });
  const close = () => {
    pop.remove();
    document.removeEventListener("mousedown", away, true);
    document.removeEventListener("keydown", key, true);
    anchor.classList.remove("open");
    if (openPopup === close) openPopup = null;
  };
  const away = (e) => {
    if (!pop.contains(e.target) && !anchor.contains(e.target)) close();
  };
  const key = (e) => {
    if (e.key === "Escape") close();
  };
  if (content) pop.append(content(close));
  for (const it of items || []) {
    if (it === "-") {
      pop.append(h("hr"));
      continue;
    }
    if (it.checkbox) {
      const cb = h("input", { type: "checkbox", checked: it.checked });
      cb.addEventListener("change", () => it.run(cb.checked));
      pop.append(h("label", null, cb, it.label));
      continue;
    }
    const b = h("button", { type: "button", role: "menuitem", disabled: it.disabled }, it.label, it.small ? h("small", null, it.small) : null);
    b.addEventListener("click", () => {
      if (!it.keep) close();
      it.run?.();
    });
    pop.append(b);
  }
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth;
  const left = align === "right" ? r.right - w : r.left;
  pop.style.left = Math.max(8, Math.min(left, innerWidth - w - 8)) + "px";
  pop.style.top = Math.min(r.bottom + 6, innerHeight - 80) + "px";
  anchor.classList.add("open");
  setTimeout(() => {
    document.addEventListener("mousedown", away, true);
    document.addEventListener("keydown", key, true);
  }, 0);
  openPopup = close;
  return close;
}

export function bytes(n) {
  n = Number(n);
  if (n < 1024) return n + " B";
  const u = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < u.length - 1);
  return (n < 10 ? n.toFixed(1) : Math.round(n)) + " " + u[i];
}

export function when(iso) {
  const d = new Date(iso);
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

export function plural(n, one, many) {
  return n.toLocaleString() + " " + (n === 1 ? one : many);
}

import { el, button, select, labelled, download } from "./ui.js";
import { clean, newID, shapeNodes, linkNodes, toSVG, toMermaid, bounds, SHAPES, COLOURS } from "./model.js";
import { saveSVG, savePNG, print, copy } from "./export.js";

const NS = "http://www.w3.org/2000/svg";
const GRID = 10;
const snap = (n) => Math.round(n / GRID) * GRID;

function node([tag, attrs, kids]) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (Array.isArray(kids)) n.append(...kids.map(node));
  else if (kids !== undefined) n.textContent = kids;
  return n;
}

const group = (cls, id, nodes) => {
  const g = node(["g", { class: cls }]);
  g.dataset.id = id;
  g.append(...nodes.map(node));
  return g;
};

export function canvasEditor(root, { content, name, onChange }) {
  let doc = clean(content);
  const svg = node(["svg", { class: "board", tabindex: 0 }]);
  const world = node(["g", {}]);
  svg.append(world);
  const panel = el("aside", { className: "inspector" });
  let view = { x: 0, y: 0, k: 1 };
  let selected = new Set();
  let connecting = false, from = null, drag = null;
  const past = [], future = [];

  const snapshot = () => JSON.stringify(doc);
  const changed = (before) => {
    past.push(before);
    if (past.length > 100) past.shift();
    future.length = 0;
    onChange(snapshot());
  };
  const edit = (fn) => {
    const before = snapshot();
    fn();
    changed(before);
    draw();
    inspect();
  };
  const travel = (a, b) => {
    if (!a.length) return;
    b.push(snapshot());
    doc = clean(a.pop());
    selected = new Set();
    onChange(snapshot());
    draw();
    inspect();
  };

  function draw() {
    const shapes = new Map(doc.shapes.map((s) => [s.id, s]));
    world.setAttribute("transform", `translate(${view.x} ${view.y}) scale(${view.k})`);
    const parts = [
      ...doc.links.map((l) => group("link" + (selected.has(l.id) ? " on" : ""), l.id, [
        ...linkNodes(l, shapes),
        // A wide invisible line makes thin links easy to click.
        ...linkNodes({ ...l, label: "", arrow: false }, shapes).map(([t, a]) => [t, { ...a, stroke: "transparent", "stroke-width": 14 }]),
      ])),
      ...doc.shapes.map((s) => {
        const g = group("shape" + (selected.has(s.id) || from === s.id ? " on" : ""), s.id, shapeNodes(s));
        if (selected.has(s.id)) {
          g.append(node(["rect", { x: s.x - 4, y: s.y - 4, width: s.w + 8, height: s.h + 8, class: "outline" }]));
          if (selected.size === 1) g.append(node(["rect", { x: s.x + s.w - 1, y: s.y + s.h - 1, width: 10, height: 10, class: "handle" }]));
        }
        return g;
      }),
    ];
    world.replaceChildren(...parts);
    svg.classList.toggle("connecting", connecting);
  }

  const point = (e) => {
    const box = svg.getBoundingClientRect();
    return [(e.clientX - box.left - view.x) / view.k, (e.clientY - box.top - view.y) / view.k];
  };

  svg.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    svg.focus();
    const g = e.target.closest("g.shape, g.link");
    const id = g?.dataset.id;
    const [x, y] = point(e);
    if (connecting) {
      if (!g || !g.classList.contains("shape")) return;
      if (!from) from = id;
      else if (from !== id) {
        const start = from;
        from = null;
        edit(() => doc.links.push({ id: newID("l"), from: start, to: id, label: "", arrow: true, dashed: false }));
        return;
      }
      draw();
      return;
    }
    svg.setPointerCapture(e.pointerId);
    if (e.target.classList.contains("handle")) {
      const s = doc.shapes.find((s) => s.id === id);
      drag = { kind: "resize", s, before: snapshot() };
    } else if (g) {
      if (e.shiftKey) { if (!selected.delete(id)) selected.add(id); }
      else if (!selected.has(id)) selected = new Set([id]);
      drag = { kind: "move", x, y, before: snapshot(), moved: false, origin: doc.shapes.filter((s) => selected.has(s.id)).map((s) => [s, s.x, s.y]) };
    } else {
      selected = new Set();
      drag = { kind: "pan", x: e.clientX - view.x, y: e.clientY - view.y };
    }
    draw();
    inspect();
  });
  svg.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const [x, y] = point(e);
    if (drag.kind === "pan") view = { ...view, x: e.clientX - drag.x, y: e.clientY - drag.y };
    else if (drag.kind === "resize") {
      drag.s.w = Math.max(20, snap(x - drag.s.x));
      drag.s.h = Math.max(20, snap(y - drag.s.y));
      drag.moved = true;
    } else {
      const dx = snap(x - drag.x), dy = snap(y - drag.y);
      if (dx || dy) drag.moved = true;
      for (const [s, ox, oy] of drag.origin) { s.x = ox + dx; s.y = oy + dy; }
    }
    draw();
  });
  const release = () => {
    if (drag?.moved) { changed(drag.before); inspect(); }
    drag = null;
  };
  svg.addEventListener("pointerup", release);
  svg.addEventListener("pointercancel", release);
  svg.addEventListener("dblclick", (e) => {
    if (!e.target.closest("g.shape, g.link")) {
      const [x, y] = point(e);
      add("rect", x - 60, y - 30);
    }
    panel.querySelector("textarea, input")?.select();
  });
  svg.addEventListener("wheel", (e) => {
    e.preventDefault();
    const box = svg.getBoundingClientRect();
    zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - box.left, e.clientY - box.top);
  }, { passive: false });

  function zoomAt(factor, x = svg.clientWidth / 2, y = svg.clientHeight / 2) {
    const k = Math.min(4, Math.max(0.15, view.k * factor));
    view = { k, x: x - ((x - view.x) / view.k) * k, y: y - ((y - view.y) / view.k) * k };
    draw();
  }

  function fit() {
    const b = bounds(doc);
    const k = Math.min(1.4, Math.min(svg.clientWidth / b.w, svg.clientHeight / b.h) || 1);
    view = { k, x: (svg.clientWidth - b.w * k) / 2 - b.x * k, y: (svg.clientHeight - b.h * k) / 2 - b.y * k };
    draw();
  }

  function add(shape, x, y) {
    const sizes = { diamond: [140, 90], ellipse: [140, 70], cylinder: [90, 100], person: [70, 90], server: [80, 100], firewall: [90, 70], cloud: [170, 100], note: [160, 90], text: [140, 40] };
    const [w, h] = sizes[shape] || [140, 60];
    if (x === undefined) {
      x = (svg.clientWidth / 2 - view.x) / view.k - w / 2;
      y = (svg.clientHeight / 2 - view.y) / view.k - h / 2;
      while (doc.shapes.some((s) => s.x === snap(x) && s.y === snap(y))) { x += 20; y += 20; }
    }
    const id = newID();
    selected = new Set([id]);
    edit(() => doc.shapes.push({ id, shape, x: snap(x), y: snap(y), w, h, label: shape === "text" ? "Text" : SHAPES[shape], color: shape === "text" ? "white" : "blue" }));
  }

  const remove = () => selected.size && edit(() => {
    doc.shapes = doc.shapes.filter((s) => !selected.has(s.id));
    const left = new Set(doc.shapes.map((s) => s.id));
    doc.links = doc.links.filter((l) => !selected.has(l.id) && left.has(l.from) && left.has(l.to));
    selected = new Set();
  });
  const duplicate = () => edit(() => {
    const copies = new Map();
    for (const s of doc.shapes.filter((s) => selected.has(s.id))) copies.set(s.id, { ...s, id: newID(), x: s.x + 20, y: s.y + 20 });
    for (const l of [...doc.links]) if (copies.has(l.from) && copies.has(l.to)) doc.links.push({ ...l, id: newID("l"), from: copies.get(l.from).id, to: copies.get(l.to).id });
    doc.shapes.push(...copies.values());
    selected = new Set([...copies.values()].map((s) => s.id));
  });

  function align(how) {
    const items = doc.shapes.filter((s) => selected.has(s.id));
    if (items.length < 2) return;
    edit(() => {
      const left = Math.min(...items.map((s) => s.x)), top = Math.min(...items.map((s) => s.y));
      if (how === "left") items.forEach((s) => (s.x = left));
      else if (how === "top") items.forEach((s) => (s.y = top));
      else {
        const axis = how === "row" ? ["x", "w"] : ["y", "h"];
        items.sort((a, b) => a[axis[0]] - b[axis[0]]);
        const start = items[0][axis[0]], end = Math.max(...items.map((s) => s[axis[0]] + s[axis[1]]));
        const gap = (end - start - items.reduce((n, s) => n + s[axis[1]], 0)) / (items.length - 1);
        let at = start;
        for (const s of items) { s[axis[0]] = snap(at); at += s[axis[1]] + gap; }
      }
    });
  }

  function inspect() {
    const shapes = doc.shapes.filter((s) => selected.has(s.id));
    const links = doc.links.filter((l) => selected.has(l.id));
    const kids = [];
    const live = (field, apply) => {
      let before = null;
      field.oninput = () => { before ??= snapshot(); apply(field.value); onChange(snapshot()); draw(); };
      field.onchange = () => { if (before) { past.push(before); future.length = 0; before = null; } };
    };
    if (shapes.length === 1 && !links.length) {
      const s = shapes[0];
      const label = el("textarea", { value: s.label, rows: 3 });
      live(label, (v) => (s.label = v));
      const shape = select(Object.keys(SHAPES), s.shape);
      [...shape.options].forEach((o) => (o.textContent = SHAPES[o.value]));
      shape.onchange = () => edit(() => (s.shape = shape.value));
      kids.push(el("h2", { textContent: "Shape" }), labelled("Label", label), labelled("Kind", shape));
    } else if (links.length === 1 && !shapes.length) {
      const l = links[0];
      const label = el("input", { value: l.label });
      live(label, (v) => (l.label = v));
      const check = (text, key) => {
        const box = el("input", { type: "checkbox", checked: l[key] });
        box.onchange = () => edit(() => (l[key] = box.checked));
        return el("label", { className: "check" }, box, " " + text);
      };
      kids.push(el("h2", { textContent: "Connector" }), labelled("Label", label), check("Arrow", "arrow"), check("Dashed", "dashed"),
        button("Reverse direction", () => edit(() => ([l.from, l.to] = [l.to, l.from]))));
    } else kids.push(el("h2", { textContent: shapes.length ? `${shapes.length} shapes` : "Canvas" }));
    if (shapes.length) {
      kids.push(el("h3", { textContent: "Colour" }), el("div", { className: "swatches" }, ...Object.entries(COLOURS).map(([key, [fill, stroke]]) => {
        const b = button("", () => edit(() => shapes.forEach((s) => (s.color = key))), shapes.every((s) => s.color === key) ? "swatch on" : "swatch");
        b.style.background = fill;
        b.style.borderColor = stroke;
        b.title = key;
        b.setAttribute("aria-label", key);
        return b;
      })));
    }
    if (shapes.length > 1) kids.push(el("h3", { textContent: "Arrange" }), el("div", { className: "grid" },
      button("Align left", () => align("left")), button("Align top", () => align("top")), button("Space across", () => align("row")), button("Space down", () => align("column"))));
    if (selected.size) kids.push(el("div", { className: "grid" }, shapes.length ? button("Duplicate", duplicate) : null, button("Delete", remove)));
    else kids.push(el("p", { className: "hint", textContent: "Add a shape on the left, or double-click the canvas. Drag to move, drag the background to pan, scroll to zoom. Shift-click selects several." }));
    panel.replaceChildren(...kids.filter(Boolean));
  }

  const connectButton = button("Connect shapes", () => {
    connecting = !connecting;
    from = null;
    connectButton.classList.toggle("primary", connecting);
    draw();
  });
  const palette = el("div", { className: "palette" }, connectButton, ...Object.entries(SHAPES).map(([key, label]) => button(label, () => add(key))));

  root.replaceChildren(
    el("div", { className: "subbar" },
      button("Undo", () => travel(past, future)), button("Redo", () => travel(future, past)),
      button("−", () => zoomAt(1 / 1.2)), button("+", () => zoomAt(1.2)), button("Fit", fit),
      el("span", { className: "spacer" }),
      button("SVG", () => saveSVG(name(), toSVG(doc))), button("PNG", () => savePNG(name(), toSVG(doc))), button("Print / PDF", () => print(toSVG(doc))),
      button("Copy as Mermaid", () => copy(toMermaid(doc))), button("Download source", () => download(name() + ".canvas.json", snapshot(), "application/json"))),
    el("div", { className: "canvaswrap" }, palette, svg, panel));

  svg.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (e.key === "Delete" || e.key === "Backspace") remove();
    else if (mod && e.key === "d") duplicate();
    else if (mod && e.key === "z") travel(e.shiftKey ? future : past, e.shiftKey ? past : future);
    else if (mod && e.key === "y") travel(future, past);
    else if (mod && e.key === "a") { selected = new Set(doc.shapes.map((s) => s.id)); draw(); inspect(); }
    else if (e.key === "Escape") { selected = new Set(); from = null; draw(); inspect(); }
    else if (arrows[e.key] && selected.size) edit(() => doc.shapes.filter((s) => selected.has(s.id)).forEach((s) => { s.x += arrows[e.key][0] * GRID; s.y += arrows[e.key][1] * GRID; }));
    else return;
    e.preventDefault();
  });

  draw();
  inspect();
  requestAnimationFrame(fit);
  return { value: snapshot, destroy: () => {} };
}

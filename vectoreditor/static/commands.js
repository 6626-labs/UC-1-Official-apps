// Every menu command, their shortcuts, the command search and the dialogs
// they open.
import * as api from "./api.js";
import * as g from "./core.js";
import * as model from "./model.js";
import * as ir from "./ir.js";
import * as text from "./text.js";
import * as io from "./io.js";
import * as gen from "./generate.js";
import * as boolean from "./boolean.js";
import { TOOLS, editText } from "./tools.js";
import { el, button, toast, pick, labelled, download } from "./ui.js";
import { num, choose, check, colorInput, row } from "./forms.js";
import { dialog } from "./dialog.js";

const need = (ed, count = 1, what = "an object") => {
  const nodes = ed.selected();
  if (nodes.length < count) throw new Error(count > 1 ? `Select at least ${count} objects` : `Select ${what} first`);
  return nodes;
};
const pathsIn = (nodes) => nodes.flatMap(model.leaves).filter((n) => n.type === "path");
const needPaths = (ed) => {
  const paths = pathsIn(need(ed, 1, "a path"));
  if (!paths.length) throw new Error("Select a path first (text and pictures cannot be changed this way)");
  return paths;
};
const edit = (ed, label, fn) => { fn(); ed.commit(label); };

// ---- Arranging ------------------------------------------------------------

function reorder(ed, how) {
  const nodes = need(ed);
  for (const node of how === "front" || how === "backward" ? nodes : [...nodes].reverse()) {
    const f = model.find(ed.doc, node.id);
    const to = { front: f.list.length - 1, back: 0, forward: Math.min(f.list.length - 1, f.index + 1), backward: Math.max(0, f.index - 1) }[how];
    f.list.splice(f.index, 1);
    f.list.splice(to, 0, node);
  }
  ed.commit("Arrange");
}

// replaceWith puts one node where the topmost of several were.
function replaceWith(ed, nodes, made) {
  const top = model.find(ed.doc, nodes.at(-1).id);
  top.list.splice(top.index + 1, 0, ...made);
  ed.removeNodes(new Set(nodes.map((n) => n.id)));
  ed.sel = new Set(made.map((n) => n.id));
  ed.points.clear();
}

function groupNodes(ed, extra = {}, label = "Group") {
  const nodes = need(ed);
  const group = model.group([], extra);
  const top = model.find(ed.doc, nodes.at(-1).id);
  top.list.splice(top.index + 1, 0, group);
  const ids = new Set(nodes.map((n) => n.id));
  const strip = (list) => {
    for (let i = list.length - 1; i >= 0; i--) {
      if (ids.has(list[i].id)) list.splice(i, 1);
      else if (list[i].children && list[i] !== group) {
        strip(list[i].children);
        if (list[i].type === "group" && !list[i].children.length) list.splice(i, 1);
      }
    }
  };
  strip(ed.doc.layers);
  group.children = nodes;
  ed.sel = new Set([group.id]);
  ed.commit(label);
  return group;
}

function ungroup(ed) {
  const groups = need(ed).filter((n) => n.type === "group");
  if (!groups.length) throw new Error("Select a group first");
  const ids = [];
  for (const group of groups) {
    const f = model.find(ed.doc, group.id);
    for (const child of group.children) {
      if ((group.opacity ?? 1) < 1) child.opacity = (child.opacity ?? 1) * group.opacity;
      if (group.blend) child.blend ||= group.blend;
    }
    f.list.splice(f.index, 1, ...group.children);
    ids.push(...group.children.map((c) => c.id));
  }
  ed.sel = new Set(ids);
  ed.commit("Ungroup");
}

export function align(ed, how) {
  const nodes = need(ed);
  const a = ed.doc.artboards[ed.artboard];
  const toArtboard = nodes.length === 1 || ed.options.alignTo === "artboard";
  const frame = toArtboard ? [a.x, a.y, a.x + a.w, a.y + a.h] : model.boundsOfAll(nodes, ed.doc, ed.env);
  for (const n of nodes) {
    const b = model.bounds(n, ed.doc, ed.env);
    const dx = how === "left" ? frame[0] - b[0] : how === "center" ? (frame[0] + frame[2] - b[0] - b[2]) / 2 : how === "right" ? frame[2] - b[2] : 0;
    const dy = how === "top" ? frame[1] - b[1] : how === "middle" ? (frame[1] + frame[3] - b[1] - b[3]) / 2 : how === "bottom" ? frame[3] - b[3] : 0;
    model.transformNode(n, g.translation(dx, dy));
  }
  ed.commit("Align " + how);
}

export function distribute(ed, axis, gaps) {
  const nodes = need(ed, 3);
  const at = axis === "x" ? 0 : 1;
  const items = nodes.map((n) => ({ n, b: model.bounds(n, ed.doc, ed.env) })).sort((p, q) => p.b[at] + p.b[at + 2] - q.b[at] - q.b[at + 2]);
  const first = items[0].b, last = items.at(-1).b;
  let move;
  if (gaps) {
    const used = items.reduce((s, i) => s + i.b[at + 2] - i.b[at], 0);
    const space = (last[at + 2] - first[at] - used) / (items.length - 1);
    let edge = first[at];
    move = (i) => { const d = edge - i.b[at]; edge += i.b[at + 2] - i.b[at] + space; return d; };
  } else {
    const from = (first[at] + first[at + 2]) / 2, to = (last[at] + last[at + 2]) / 2;
    move = (i, k) => from + ((to - from) * k) / (items.length - 1) - (i.b[at] + i.b[at + 2]) / 2;
  }
  items.forEach((item, k) => {
    const d = move(item, k);
    model.transformNode(item.n, axis === "x" ? g.translation(d, 0) : g.translation(0, d));
  });
  ed.commit("Distribute");
}

// ---- Combining ------------------------------------------------------------

const shapesOf = (ed, nodes) => nodes.map((n) => ({ subs: ir.geometry(n, ed.env), rule: n.rule || "nonzero" }));
const styleOf = (node) => model.copyStyle(node.style || model.mainStyle(node) || model.style());

export function pathfinder(ed, op) {
  const nodes = need(ed, 2).filter((n) => n.type !== "image");
  if (nodes.length < 2) throw new Error("Select at least 2 shapes");
  const shapes = shapesOf(ed, nodes);
  const make = (subs, from) => model.path(subs, styleOf(nodes[from]), { opacity: nodes[from].opacity, blend: nodes[from].blend });
  let made;
  if (op === "unite" || op === "intersect" || op === "exclude" || op === "subtract") {
    const subs = boolean.combine(op, shapes);
    made = subs.length ? [make(subs, op === "subtract" ? 0 : nodes.length - 1)] : [];
  } else if (op === "divide") made = boolean.divide(shapes).map((f) => make(f.subs, f.from));
  else if (op === "trim" || op === "merge") {
    made = boolean.trim(shapes).map((f) => make(f.subs, f.from));
    for (const n of made) n.style.strokes.forEach((s) => { s.paint = null; });
    if (op === "merge") {
      const byColour = new Map();
      for (const n of made) {
        const paint = n.style.fills[0]?.paint;
        const key = paint?.type === "solid" ? paint.color + paint.a : n.id;
        const other = byColour.get(key);
        if (other) other.subs = boolean.combine("unite", [{ subs: other.subs }, { subs: n.subs }]);
        else byColour.set(key, n);
      }
      made = [...byColour.values()];
    }
  }
  if (!made.length) throw new Error("Those shapes do not overlap in a way that leaves anything");
  replaceWith(ed, nodes, made.length > 1 ? [model.group(made)] : made);
  ed.commit("Pathfinder: " + op);
}

const liveBoolean = (ed, op) => {
  const nodes = need(ed, 2);
  const style = styleOf(nodes[op === "subtract" ? 0 : nodes.length - 1]);
  groupNodes(ed, { bool: op, style, name: "Live " + op }, "Live " + op);
};

function expand(ed) {
  const nodes = need(ed);
  const made = nodes.map((n) => {
    if (n.type === "text") {
      return model.path(ir.geometry(n, ed.env), styleOf(n), { opacity: n.opacity, blend: n.blend, effects: n.effects, name: n.text.slice(0, 30) });
    }
    if (n.type === "use") {
      const copy = model.clone(ed.doc.symbols[n.symbol].node);
      model.transformNode(copy, n.m, true);
      return copy;
    }
    if (n.bool) return model.path(ir.geometry(n, ed.env), styleOf(n), { opacity: n.opacity, blend: n.blend, effects: n.effects });
    if (n.type === "path") {
      const out = { ...n, subs: ir.geometry(n, ed.env) };
      delete out.shape;
      delete out.corners;
      out.effects = (out.effects || []).filter((e) => e.type !== "round");
      return out;
    }
    return n;
  });
  nodes.forEach((n, i) => {
    const f = model.find(ed.doc, n.id);
    f.list[f.index] = made[i];
  });
  ed.sel = new Set(made.map((n) => n.id));
}

function compound(ed) {
  const nodes = need(ed, 2);
  if (nodes.some((n) => n.type !== "path")) throw new Error("A compound path is made from paths. Convert text to outlines first.");
  replaceWith(ed, nodes, [model.path(nodes.flatMap((n) => n.subs), styleOf(nodes[0]), { rule: "evenodd" })]);
}
function release(ed) {
  const [node] = need(ed);
  if (node.type !== "path" || node.subs.length < 2) throw new Error("Select a compound path first");
  const f = model.find(ed.doc, node.id);
  const made = node.subs.map((s) => model.path([s], styleOf(node)));
  f.list.splice(f.index, 1, ...made);
  ed.sel = new Set(made.map((n) => n.id));
}

// ---- Path commands --------------------------------------------------------

function join(ed) {
  const paths = needPaths(ed);
  const open = [];
  for (const node of paths) node.subs.forEach((s) => { if (!s.closed) open.push({ node, s }); });
  if (!open.length) throw new Error("There is no open path to join");
  if (open.length === 1) { open[0].s.closed = true; delete open[0].node.shape; return; }
  // Chain every open path to the nearest free end.
  const first = open.shift();
  let pts = first.s.pts;
  while (open.length) {
    const end = pts.at(-1);
    let best = null;
    open.forEach((o, i) => {
      for (const flip of [false, true]) {
        const q = flip ? o.s.pts.at(-1) : o.s.pts[0];
        const d = g.dist(end.x, end.y, q.x, q.y);
        if (!best || d < best.d) best = { d, i, flip };
      }
    });
    const [next] = open.splice(best.i, 1);
    const more = (best.flip ? g.reverseSub(next.s) : next.s).pts.map((a) => ({ ...a }));
    if (best.d < 0.01) { end.ox = more[0].ox; end.oy = more[0].oy; more.shift(); }
    pts = [...pts, ...more];
  }
  const target = first.node;
  const joined = { closed: false, pts };
  for (const node of paths) node.subs = node.subs.filter((s) => s.closed);
  target.subs.push(joined);
  delete target.shape;
  ed.removeNodes(new Set(paths.filter((n) => !n.subs.length).map((n) => n.id)));
  ed.sel = new Set([target.id]);
}

const askNumber = (title, label, value, confirm, action, props) => {
  const input = num(value, null, props);
  dialog(title, [labelled(label, input)], confirm, () => action(+input.value));
};

function outlineStroke(ed) {
  const paths = needPaths(ed);
  let done = 0;
  for (const n of paths) {
    const strokes = n.style.strokes.filter((s) => s.paint && s.width > 0);
    if (!strokes.length) continue;
    const made = strokes.map((s) => {
      const source = s.dash.length ? g.dashSubs(n.subs, s.dash) : n.subs;
      let subs = g.strokeOutline(source, { width: s.align === "center" ? s.width : s.width * 2, cap: s.cap, join: s.join, miter: s.miter, profile: s.profile, brush: s.brush });
      subs = boolean.combine("unite", [{ subs }]);
      if (s.align !== "center") subs = boolean.combine(s.align === "inside" ? "intersect" : "subtract", [{ subs }, { subs: n.subs, rule: n.rule }]);
      const style = model.style(null, null);
      style.fills[0] = { paint: structuredClone(s.paint), opacity: s.opacity };
      return model.path(subs, style);
    });
    const f = model.find(ed.doc, n.id);
    const keep = n.style.fills.some((x) => x.paint);
    for (const s of n.style.strokes) s.paint = null;
    f.list.splice(f.index, 1, ...(keep ? [n] : []), ...made);
    ed.sel = new Set([...(keep ? [n.id] : []), ...made.map((m) => m.id)]);
    done++;
  }
  if (!done) throw new Error("There is no stroke to outline");
}

const offsetPath = (ed) => {
  needPaths(ed);
  askNumber("Offset path", `Distance (${ed.doc.unit}, negative shrinks)`, model.toUnit(10, ed.doc.unit), "Offset", (value) => {
    const d = model.fromUnit(value, ed.doc.unit);
    if (!d) return;
    const made = [];
    for (const n of needPaths(ed)) {
      let subs;
      if (n.subs.every((s) => s.closed)) {
        // Grow or shrink the filled area by the outline of a thick stroke.
        const base = boolean.combine("unite", [{ subs: n.subs, rule: n.rule }]);
        const band = boolean.combine("unite", [{ subs: g.strokeOutline(base, { width: Math.abs(d) * 2, join: "round" }) }]);
        subs = boolean.combine(d > 0 ? "unite" : "subtract", [{ subs: base }, { subs: band }]);
      } else subs = g.offsetSubs(n.subs, d);
      if (!subs.length) continue;
      const copy = model.path(subs, styleOf(n));
      const f = model.find(ed.doc, n.id);
      f.list.splice(f.index + (d > 0 ? 0 : 1), 0, copy);
      made.push(copy.id);
    }
    if (!made.length) throw new Error("Nothing is left at that distance");
    ed.sel = new Set(made);
    ed.commit("Offset path");
  });
};

// ---- Transforms -----------------------------------------------------------

function applyTransform(ed, matrix, copy, label) {
  let nodes = need(ed);
  if (copy) {
    nodes = nodes.map((n) => {
      const c = model.clone(n);
      const f = model.find(ed.doc, n.id);
      f.list.splice(f.index + 1, 0, c);
      return c;
    });
    ed.sel = new Set(nodes.map((n) => n.id));
  }
  for (const n of nodes) model.transformNode(n, matrix, !!ed.settings.scaleStrokes);
  ed.lastTransform = { matrix, copy };
  ed.commit(label);
}

function transformDialog(ed, kind) {
  need(ed);
  const box = ed.selectionBox();
  const c = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const unit = ed.doc.unit;
  const copy = check("Make a copy", false);
  const go = (title, fields, matrix) => dialog(title, [...fields, copy], "Apply", () => applyTransform(ed, matrix(), copy.input.checked, title));
  if (kind === "move") {
    const x = num(0), y = num(0);
    go("Move", [labelled(`Right (${unit})`, x), labelled(`Down (${unit})`, y)], () => g.translation(model.fromUnit(+x.value, unit), model.fromUnit(+y.value, unit)));
  } else if (kind === "scale") {
    const x = num(100), y = num(100);
    go("Scale", [labelled("Width %", x), labelled("Height %", y)], () => g.scaling(+x.value / 100 || 1, +y.value / 100 || 1, ...c));
  } else if (kind === "rotate") {
    const a = num(45);
    go("Rotate", [labelled("Angle (clockwise)", a)], () => g.rotation(+a.value, ...c));
  } else if (kind === "reflect") {
    const axis = choose([["x", "Left to right"], ["y", "Top to bottom"]], "x");
    go("Reflect", [labelled("Flip", axis)], () => (axis.value === "x" ? g.scaling(-1, 1, ...c) : g.scaling(1, -1, ...c)));
  } else {
    const x = num(15), y = num(0);
    go("Shear", [labelled("Horizontal angle", x), labelled("Vertical angle", y)], () => g.shearing(Math.max(-80, Math.min(80, +x.value)), Math.max(-80, Math.min(80, +y.value)), ...c));
  }
}

function transformEach(ed) {
  need(ed);
  const sx = num(100), sy = num(100), angle = num(0), mx = num(0), my = num(0);
  const random = check("Random amounts up to these values", false), copy = check("Make copies", false);
  dialog("Transform each", [labelled("Width %", sx), labelled("Height %", sy), labelled("Rotate", angle), labelled("Move right", mx), labelled("Move down", my), random, copy], "Apply", () => {
    const nodes = need(ed), made = [];
    for (const n of nodes) {
      const k = () => (random.input.checked ? Math.random() : 1);
      const b = model.bounds(n, ed.doc, ed.env), c = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
      const matrix = g.mul(g.translation(model.fromUnit(+mx.value, ed.doc.unit) * k(), model.fromUnit(+my.value, ed.doc.unit) * k()),
        g.mul(g.rotation(+angle.value * k(), ...c), g.scaling(1 + (+sx.value / 100 - 1) * k() || 1, 1 + (+sy.value / 100 - 1) * k() || 1, ...c)));
      let target = n;
      if (copy.input.checked) {
        target = model.clone(n);
        const f = model.find(ed.doc, n.id);
        f.list.splice(f.index + 1, 0, target);
      }
      model.transformNode(target, matrix, !!ed.settings.scaleStrokes);
      made.push(target.id);
    }
    ed.sel = new Set(made);
    ed.commit("Transform each");
  });
}

function warpDialog(ed) {
  need(ed);
  const styleSelect = choose(g.WARPS, "arc"), amount = num(50, null, { min: -100, max: 100 });
  dialog("Warp", [labelled("Style", styleSelect), labelled("Bend (-100 to 100)", amount)], "Warp", () => {
    const nodes = need(ed), box = ed.selectionBox();
    const fn = g.warp(box, styleSelect.value, +amount.value);
    for (const n of nodes) {
      if (n.type === "text") throw new Error("Convert text to outlines before warping it");
      model.mapNode(n, fn, ed.doc, ed.env);
    }
    ed.commit("Warp");
  });
}

// ---- Selecting ------------------------------------------------------------

function selectSame(ed, what) {
  const [first] = need(ed);
  const key = (n) => {
    const s = model.mainStyle(n);
    if (what === "type") return n.shape?.kind || n.type;
    if (!s) return null;
    if (what === "fill") return JSON.stringify(s.fills[0]?.paint?.color ?? s.fills[0]?.paint);
    if (what === "stroke") return JSON.stringify(s.strokes[0]?.paint?.color ?? s.strokes[0]?.paint);
    return String(s.strokes[0]?.paint ? s.strokes[0].width : 0);
  };
  const wanted = key(first);
  ed.select(ed.units().filter((n) => key(n) === wanted).map((n) => n.id));
}

// ---- Symbols, patterns, blends, masks -------------------------------------

export function makeSymbol(ed) {
  const nodes = need(ed);
  const name = el("input", { value: "Symbol " + (Object.keys(ed.doc.symbols).length + 1), maxLength: 80 });
  dialog("New symbol", [labelled("Name", name)], "Create", () => {
    const art = nodes.length === 1 ? model.clone(nodes[0]) : model.group(nodes.map((n) => model.clone(n)));
    const b = model.bounds(art, ed.doc, ed.env), x = (b[0] + b[2]) / 2, y = (b[1] + b[3]) / 2;
    model.transformNode(art, g.translation(-x, -y), true);
    const id = model.uid();
    ed.doc.symbols[id] = { name: name.value.trim() || "Symbol", node: art };
    replaceWith(ed, nodes, [{ id: model.uid(), type: "use", symbol: id, m: g.translation(x, y), name: name.value.trim() }]);
    ed.commit("New symbol");
  });
}

// editSymbol puts the symbol's art on a copy to change, then writes it back
// to every instance.
export function editSymbol(ed, key) {
  const symbol = ed.doc.symbols[key];
  const a = ed.doc.artboards[ed.artboard];
  const art = model.clone(symbol.node);
  model.transformNode(art, g.translation(a.x + a.w / 2, a.y + a.h / 2), true);
  const holder = model.group([art], { name: "Editing " + symbol.name, symbolOf: key });
  ed.add(holder);
  ed.commit("Edit symbol");
  ed.isolate = holder.id;
  ed.select([art.id]);
  toast("Change the art, then Object ▸ Finish editing symbol");
}
function finishSymbol(ed) {
  let holder = null;
  model.walk(ed.doc.layers, (n) => { if (n.symbolOf) holder = n; });
  if (!holder) throw new Error("No symbol is being edited");
  const symbol = ed.doc.symbols[holder.symbolOf];
  if (symbol && holder.children.length) {
    const art = holder.children.length === 1 ? model.clone(holder.children[0]) : model.group(holder.children.map((n) => model.clone(n)));
    const b = model.bounds(art, ed.doc, ed.env);
    model.transformNode(art, g.translation(-(b[0] + b[2]) / 2, -(b[1] + b[3]) / 2), true);
    symbol.node = art;
  }
  ed.isolate = null;
  ed.removeNodes(new Set([holder.id]));
  ed.sel.clear();
}

export function makePattern(ed) {
  const nodes = need(ed);
  const box = ed.selectionBox();
  const w = num(model.toUnit(box[2] - box[0], ed.doc.unit)), h = num(model.toUnit(box[3] - box[1], ed.doc.unit));
  const brick = check("Brick layout", false);
  const name = el("input", { value: "Pattern " + (Object.keys(ed.doc.patterns).length + 1), maxLength: 80 });
  const preview = el("canvas", { width: 300, height: 220, className: "tilepreview", ariaLabel: "Tile preview" });
  const make = () => {
    const tile = { name: name.value.trim() || "Pattern", w: Math.max(0.1, model.fromUnit(+w.value, ed.doc.unit)), h: Math.max(0.1, model.fromUnit(+h.value, ed.doc.unit)), brick: brick.input.checked };
    const cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2;
    tile.nodes = nodes.map((n) => { const c = model.clone(n); model.transformNode(c, g.translation(tile.w / 2 - cx, tile.h / 2 - cy), true); return c; });
    return tile;
  };
  const update = async () => {
    const tile = make();
    const { draw } = await import("./draw.js");
    const ctx = preview.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, 300, 220);
    const k = Math.min(1, 90 / Math.max(tile.w, tile.h)) * (Math.max(tile.w, tile.h) < 30 ? 3 : 1);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    const env = { ...ed.env, cache: new WeakMap(), doc: { ...ed.doc, patterns: { preview: tile } } };
    draw(ctx, ir.build(model.path(g.rect(0, 0, 300 / k, 220 / k), { fills: [model.fillOf({ type: "pattern", pattern: "preview" })], strokes: [] }), env), { images: (n) => ed.images.get(n.parts.join()), k });
  };
  for (const input of [w, h, brick.input]) input.onchange = update;
  dialog("New pattern", [labelled("Name", name), labelled(`Tile width (${ed.doc.unit})`, w), labelled(`Tile height (${ed.doc.unit})`, h), brick, preview], "Create", () => {
    ed.doc.patterns[model.uid()] = make();
    ed.commit("New pattern");
    toast("Pattern added. Apply it from the Swatches panel.");
  });
  update();
}

function blendDialog(ed) {
  const nodes = need(ed, 2);
  if (nodes.length !== 2 || nodes.some((n) => n.type !== "path")) throw new Error("Select exactly two paths");
  askNumber("Blend", "Steps between them", 5, "Blend", (steps) => {
    const made = model.blend(nodes[0], nodes[1], Math.max(1, Math.min(200, Math.round(steps))));
    const f = model.find(ed.doc, nodes[0].id);
    f.list.splice(f.index + 1, 0, ...made);
    ed.sel = new Set([nodes[0].id, ...made.map((n) => n.id), nodes[1].id]);
    groupNodes(ed, { name: "Blend" }, "Blend");
  }, { min: 1, max: 200 });
}

function clippingMask(ed) {
  const nodes = need(ed, 2);
  groupNodes(ed, { clip: true, name: "Clipping group" }, "Clipping mask");
  const shape = nodes.at(-1);
  if (shape.style) for (const x of [...shape.style.fills, ...shape.style.strokes]) x.paint = null;
  ed.commit("Clipping mask");
}
function releaseMask(ed) {
  const [node] = need(ed);
  if (!node.clip && !node.bool) throw new Error("Select a clipping group or live boolean group first");
  delete node.clip;
  delete node.bool;
  delete node.style;
  ed.commit("Release");
}

// ---- Type -----------------------------------------------------------------

const textsIn = (ed) => need(ed).flatMap(model.leaves).filter((n) => n.type === "text");

function linkBoxes(ed) {
  const texts = textsIn(ed).filter((n) => n.width && !n.path);
  if (texts.length < 2) throw new Error("Select two or more text boxes (drag with the Type tool to make one)");
  for (let i = 0; i + 1 < texts.length; i++) texts[i].next = texts[i + 1].id;
  delete texts.at(-1).next;
  ed.commit("Link text boxes");
}

function textOffPath(ed) {
  for (const n of textsIn(ed)) {
    if (!n.path) continue;
    const subs = n.path, b = g.boundsOf(subs);
    n.m = g.translation(b[0], b[3]);
    delete n.path;
    const found = model.find(ed.doc, n.id);
    found.list.splice(found.index, 0, model.path(subs, model.style(null, "#14161a", 1)));
  }
  ed.commit("Text off path");
}

async function uploadFont(ed) {
  const file = await pick(".ttf,.otf,.woff");
  if (!file) return;
  const family = el("input", { value: file.name.replace(/\.[^.]+$/, ""), maxLength: 80 });
  dialog("Add a font", [labelled("Family name", family), el("p", { className: "hint", textContent: "Only add fonts you have a licence to use." })], "Add", async () => {
    if (file.size > 4 * 1024 * 1024) throw new Error("A font is limited to 4 MB");
    const name = family.value.trim();
    if (text.BUNDLED[name]) throw new Error("A bundled font already has that name");
    try { opentype.parse(await file.arrayBuffer()); } catch { throw new Error("That font could not be read"); }
    const added = await api.addFont(name, file);
    text.addUploaded(added.family, "fonts/" + added.id);
    ed.refresh();
    toast("Font added");
  });
}

async function manageFonts(ed) {
  const fonts = await api.fonts();
  const list = el("div", { className: "found" });
  const draw = () => list.replaceChildren(...(fonts.length ? fonts.map((f, i) => row(el("span", { textContent: f.family }), button("Remove", async () => {
    await api.removeFont(f.id);
    text.removeUploaded(f.family);
    fonts.splice(i, 1);
    draw();
    ed.invalidate();
    ed.refresh();
  }))) : [el("p", { className: "hint", textContent: "No uploaded fonts. Text using a removed font falls back to Noto Sans." })]));
  draw();
  dialog("Uploaded fonts", [list], null, () => {});
}

// ---- Effects --------------------------------------------------------------

const EFFECTS = {
  shadow: ["Drop shadow", [["x", "Right", 4], ["y", "Down", 4], ["blur", "Blur", 6], ["color", "Colour", "#000000"], ["a", "Opacity", 0.4]]],
  glow: ["Glow", [["blur", "Size", 6], ["color", "Colour", "#ffd23f"], ["a", "Opacity", 0.9]]],
  blur: ["Blur", [["radius", "Radius", 3]]],
  round: ["Round corners", [["radius", "Radius", 8]]],
};

export function effectDialog(ed, type, existing = null) {
  const nodes = need(ed);
  const [title, fields] = EFFECTS[type];
  const inputs = fields.map(([key, label, fallback]) => {
    const value = existing?.[key] ?? fallback;
    const input = key === "color" ? colorInput(value, () => {}, label) : num(value);
    return [key, label, input];
  });
  dialog(title, inputs.map(([, label, input]) => labelled(label, input)), existing ? "Change" : "Add", () => {
    const effect = { type };
    for (const [key, , input] of inputs) effect[key] = key === "color" ? input.value : +input.value;
    if (effect.a !== undefined) effect.a = Math.max(0, Math.min(1, effect.a));
    for (const key of ["blur", "radius"]) if (effect[key] !== undefined) effect[key] = Math.max(0, Math.min(500, effect[key]));
    for (const n of nodes) {
      n.effects = (n.effects || []).filter((e) => e.type !== type);
      n.effects.push({ ...effect });
    }
    ed.commit(title);
  });
}
export const effectName = (type) => EFFECTS[type]?.[0] || type;

// ---- Documents ------------------------------------------------------------

function documentDialog(ed) {
  const unit = choose(Object.keys(model.UNITS), ed.doc.unit);
  const grid = num(ed.doc.grid, null, { min: 0.1 });
  const bleed = num(model.toUnit(ed.doc.bleed, "mm"), null, { min: 0, max: 50 });
  dialog("Document setup", [labelled("Units", unit), labelled("Grid spacing (pixels)", grid), labelled("Bleed (mm)", bleed)], "Apply", () => {
    ed.doc.unit = unit.value;
    ed.doc.grid = Math.max(0.1, +grid.value);
    ed.doc.bleed = model.fromUnit(Math.max(0, +bleed.value), "mm");
    ed.commit("Document setup");
  });
}

export function addArtboard(ed) {
  const a = ed.doc.artboards[ed.artboard];
  const right = Math.max(...ed.doc.artboards.map((b) => b.x + b.w));
  ed.doc.artboards.push(model.artboard("Artboard " + (ed.doc.artboards.length + 1), Math.round(right + Math.max(20, a.w / 8)), a.y, a.w, a.h, a.bg));
  ed.artboard = ed.doc.artboards.length - 1;
  ed.commit("New artboard");
}
function arrangeArtboards(ed) {
  const columns = num(Math.ceil(Math.sqrt(ed.doc.artboards.length)), null, { min: 1, max: 50 }), gap = num(40, null, { min: 0 });
  dialog("Arrange artboards", [labelled("Columns", columns), labelled("Gap (pixels)", gap)], "Arrange", () => {
    const boards = ed.doc.artboards, n = Math.max(1, Math.round(+columns.value));
    const w = Math.max(...boards.map((a) => a.w)), h = Math.max(...boards.map((a) => a.h));
    const contents = boards.map((a) => ed.units().filter((u) => {
      const b = model.bounds(u, ed.doc, ed.env), x = (b[0] + b[2]) / 2, y = (b[1] + b[3]) / 2;
      return x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h;
    }));
    const moved = new Set();
    boards.forEach((a, i) => {
      const x = (i % n) * (w + +gap.value), y = Math.floor(i / n) * (h + +gap.value);
      const m = g.translation(x - a.x, y - a.y);
      for (const node of contents[i]) if (!moved.has(node)) { model.transformNode(node, m); moved.add(node); }
      a.x = x; a.y = y;
    });
    ed.commit("Arrange artboards");
  });
}

function chartDialog(ed) {
  const data = el("textarea", { rows: 8, value: "Month,Sales\nJan,12\nFeb,19\nMar,15\nApr,24", ariaLabel: "CSV data" });
  const kind = choose([["bar", "Bars"], ["line", "Lines"], ["pie", "Pie"]], "bar");
  dialog("Chart from CSV", [labelled("Data", data), button("Load a CSV file…", async () => {
    const file = await pick(".csv,.tsv,.txt");
    if (file) data.value = (await file.slice(0, 200000).text());
  }), labelled("Chart", kind)], "Create", async () => {
    const a = ed.doc.artboards[ed.artboard];
    const w = Math.max(200, a.w * 0.8), h = Math.max(150, a.h * 0.6);
    const node = gen.chart(gen.parseCsv(data.value), kind.value, a.x + (a.w - w) / 2, a.y + (a.h - h) / 2, w, h);
    await text.load(node.children.filter((c) => c.type === "text"));
    ed.add(node);
    ed.commit("Chart");
    ed.select([node.id]);
  });
}

async function versions(ed) {
  await ed.save();
  const list = await api.versions(ed.id);
  const name = el("input", { placeholder: "Name of this version", maxLength: 200 });
  const rows = el("div", { className: "found" }, ...(list.length ? list.map((v) => row(el("span", { textContent: `${v.label || "Version " + v.n} · ${new Date(v.updated).toLocaleString()}` }), button("Restore", async () => {
    const saved = await api.version(ed.id, v.n);
    await ed.save("Before restoring " + (v.label || "version " + v.n));
    ed.doc = model.parse(saved.content);
    ed.sel.clear();
    ed.isolate = null;
    ed.layerId = ed.doc.layers.at(-1).id;
    ed.artboard = 0;
    ed.commit("Restore version");
    close();
  }))) : [el("p", { className: "hint", textContent: "No versions yet. The last 20 are kept." })]));
  const close = dialog("Versions", [labelled("Save a version now", name), button("Save version", async () => {
    await ed.save(name.value.trim() || "Version");
    close();
    toast("Version saved");
  }), rows], null, () => {});
}

function shortcutsDialog(ed) {
  const all = commandList(ed);
  const list = el("div", { className: "found" }, ...all.map((c) => {
    const input = el("input", { value: keyFor(ed, c), ariaLabel: "Shortcut for " + c.label, placeholder: "none" });
    input.onkeydown = (e) => {
      if (e.key === "Tab" || e.key === "Escape") return;
      e.preventDefault();
      if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
      input.value = e.key === "Backspace" ? "" : keyName(e);
      ed.settings.keys = { ...ed.settings.keys, [c.id]: input.value };
      ed.saveSettings();
    };
    return row(el("span", { textContent: `${c.menu} ▸ ${c.label}` }), el("span", { className: "spacer" }), input);
  }));
  dialog("Shortcuts", [el("p", { className: "hint", textContent: "Press the new keys in a box. Backspace clears it." }), list, button("Restore the defaults", () => { delete ed.settings.keys; ed.saveSettings(); toast("Defaults restored"); })], null, () => {}, { cancel: () => menus(ed) });
}

const toggle = (key) => (ed) => { ed.show[key] = !ed.show[key]; ed.refresh(); };

// [menu, label, run, key]; "-" separates.
const COMMANDS = [
  ["File", "Place file…", async (ed) => { const f = await pick(io.ACCEPT); if (f) await io.place(ed, f); }, "mod+shift+p"],
  ["File", "Export…", (ed) => io.exportDialog(ed), "mod+shift+e"],
  ["File", "Export icons and favicon…", (ed) => io.iconDialog(ed)],
  ["File", "Copy as SVG code", async (ed) => {
    const box = ed.selectionBox() || ed.artboardBox(ed.doc.artboards[ed.artboard]);
    const svg = await io.svgOf(ed, box, { selection: ed.sel.size > 0, digits: 2 });
    if (navigator.clipboard) { await navigator.clipboard.writeText(svg); toast("SVG code copied"); }
    else download("selection.svg", svg, "image/svg+xml");
  }],
  ["File", "Versions…", versions, "mod+s"],
  ["File", "Document setup…", documentDialog],
  ["-", "File"],
  ["File", "Back to the library", () => { location.hash = ""; }],

  ["Edit", "Undo", (ed) => ed.undo(), "mod+z"],
  ["Edit", "Redo", (ed) => ed.redo(), "mod+shift+z"],
  ["-", "Edit"],
  ["Edit", "Cut", (ed) => { need(ed); io.copy(ed); ed.removeNodes(new Set(ed.sel)); ed.sel.clear(); ed.commit("Cut"); }, "mod+x"],
  ["Edit", "Copy", (ed) => { need(ed); io.copy(ed); toast("Copied"); }, "mod+c"],
  ["Edit", "Paste", (ed) => io.pasteHeld(ed)],
  ["Edit", "Paste in place", (ed) => io.pasteHeld(ed, true), "mod+shift+v"],
  ["Edit", "Duplicate", (ed) => applyTransform(ed, g.translation(10 / ed.zoom, 10 / ed.zoom), true, "Duplicate"), "mod+d"],
  ["Edit", "Delete", (ed) => {
    if (ed.tool === "direct" && ed.points.size) {
      const by = new Map();
      for (const key of ed.points) { const [id, s, i] = key.split(":"); (by.get(id) || by.set(id, []).get(id)).push([+s, +i]); }
      for (const [id, list] of by) {
        const node = model.find(ed.doc, id)?.node;
        if (!node) continue;
        for (const [s, i] of list.sort((a, b) => b[1] - a[1])) node.subs[s].pts.splice(i, 1);
        node.subs = node.subs.filter((s) => s.pts.length > 1);
        delete node.shape;
        if (!node.subs.length) ed.removeNodes(new Set([id]));
      }
      ed.points.clear();
      return ed.commit("Delete points");
    }
    need(ed);
    ed.removeNodes(new Set(ed.sel));
    ed.sel.clear();
    ed.commit("Delete");
  }, "delete"],
  ["-", "Edit"],
  ["Edit", "Shortcuts…", shortcutsDialog],

  ["Object", "Group", (ed) => groupNodes(ed), "mod+g"],
  ["Object", "Ungroup", ungroup, "mod+shift+g"],
  ["Object", "Bring to front", (ed) => reorder(ed, "front"), "mod+shift+]"],
  ["Object", "Bring forward", (ed) => reorder(ed, "forward"), "mod+]"],
  ["Object", "Send backward", (ed) => reorder(ed, "backward"), "mod+["],
  ["Object", "Send to back", (ed) => reorder(ed, "back"), "mod+shift+["],
  ["Object", "Lock", (ed) => edit(ed, "Lock", () => { for (const n of need(ed)) n.locked = true; ed.sel.clear(); }), "mod+2"],
  ["Object", "Unlock all", (ed) => edit(ed, "Unlock all", () => model.walk(ed.doc.layers, (n) => { if (n.type !== "layer") delete n.locked; })), "mod+alt+2"],
  ["Object", "Hide", (ed) => edit(ed, "Hide", () => { for (const n of need(ed)) n.hidden = true; ed.sel.clear(); }), "mod+3"],
  ["Object", "Show all", (ed) => edit(ed, "Show all", () => model.walk(ed.doc.layers, (n) => { if (n.type !== "layer") delete n.hidden; })), "mod+alt+3"],
  ["-", "Object"],
  ["Object", "Move…", (ed) => transformDialog(ed, "move"), "mod+shift+m"],
  ["Object", "Scale…", (ed) => transformDialog(ed, "scale")],
  ["Object", "Rotate…", (ed) => transformDialog(ed, "rotate")],
  ["Object", "Reflect…", (ed) => transformDialog(ed, "reflect")],
  ["Object", "Shear…", (ed) => transformDialog(ed, "shear")],
  ["Object", "Transform again", (ed) => { if (!ed.lastTransform) throw new Error("Transform something first"); applyTransform(ed, ed.lastTransform.matrix, ed.lastTransform.copy, "Transform again"); }, "mod+shift+d"],
  ["Object", "Transform each…", transformEach],
  ["Object", "Warp…", warpDialog],
  ["-", "Object"],
  ["Object", "Join", (ed) => edit(ed, "Join", () => join(ed)), "mod+j"],
  ["Object", "Smooth", (ed) => edit(ed, "Smooth", () => { for (const n of needPaths(ed)) { n.subs.forEach((s) => s.pts.forEach((_, i) => { if (s.closed || (i && i < s.pts.length - 1)) g.smoothPoint(s, i); })); delete n.shape; } })],
  ["Object", "Simplify…", (ed) => { needPaths(ed); askNumber("Simplify", "Tolerance (pixels; larger removes more points)", 2, "Simplify", (v) => edit(ed, "Simplify", () => { for (const n of needPaths(ed)) { n.subs = g.simplify(n.subs, Math.max(0.1, v)); delete n.shape; } }), { min: 0.1, max: 100 }); }],
  ["Object", "Reverse direction", (ed) => edit(ed, "Reverse", () => { for (const n of needPaths(ed)) { n.subs = n.subs.map(g.reverseSub); delete n.shape; } })],
  ["Object", "Outline stroke", (ed) => edit(ed, "Outline stroke", () => outlineStroke(ed))],
  ["Object", "Offset path…", offsetPath],
  ["Object", "Convert to outlines / expand", (ed) => edit(ed, "Expand", () => expand(ed)), "mod+shift+o"],
  ["-", "Object"],
  ["Object", "Make compound path", (ed) => edit(ed, "Compound path", () => compound(ed)), "mod+8"],
  ["Object", "Release compound path", (ed) => edit(ed, "Release compound", () => release(ed))],
  ["Object", "Make clipping mask", clippingMask, "mod+7"],
  ["Object", "Release mask or live group", releaseMask, "mod+alt+7"],
  ["Object", "Live unite", (ed) => liveBoolean(ed, "unite")],
  ["Object", "Live subtract", (ed) => liveBoolean(ed, "subtract")],
  ["Object", "Live intersect", (ed) => liveBoolean(ed, "intersect")],
  ["Object", "Live exclude", (ed) => liveBoolean(ed, "exclude")],
  ["Object", "Blend…", blendDialog],
  ["-", "Object"],
  ["Object", "New symbol…", makeSymbol],
  ["Object", "Finish editing symbol", (ed) => edit(ed, "Change symbol", () => finishSymbol(ed))],
  ["Object", "New pattern from selection…", makePattern],
  ["Object", "Trace picture…", (ed) => { const [n] = need(ed); if (n.type !== "image") throw new Error("Select a placed picture first"); io.traceDialog(ed, n); }],
  ["Object", "Chart from CSV…", chartDialog],

  ["Pathfinder", "Unite", (ed) => pathfinder(ed, "unite"), "mod+alt+u"],
  ["Pathfinder", "Subtract front", (ed) => pathfinder(ed, "subtract")],
  ["Pathfinder", "Intersect", (ed) => pathfinder(ed, "intersect")],
  ["Pathfinder", "Exclude", (ed) => pathfinder(ed, "exclude")],
  ["Pathfinder", "Divide", (ed) => pathfinder(ed, "divide")],
  ["Pathfinder", "Trim", (ed) => pathfinder(ed, "trim")],
  ["Pathfinder", "Merge", (ed) => pathfinder(ed, "merge")],

  ["Type", "Edit text", (ed) => { const [n] = textsIn(ed); if (!n) throw new Error("Select text first"); editText(ed, n); }],
  ["Type", "Convert to outlines", (ed) => edit(ed, "Convert to outlines", () => expand(ed))],
  ["Type", "Link text boxes", linkBoxes],
  ["Type", "Unlink text boxes", (ed) => edit(ed, "Unlink", () => { for (const n of textsIn(ed)) delete n.next; })],
  ["Type", "Take text off its path", textOffPath],
  ["Type", "Add a font…", uploadFont],
  ["Type", "Uploaded fonts…", manageFonts],

  ["Select", "All", (ed) => ed.select(ed.units().map((n) => n.id)), "mod+a"],
  ["Select", "All on this artboard", (ed) => { const a = ed.doc.artboards[ed.artboard]; ed.select(ed.units().filter((n) => g.overlaps(model.bounds(n, ed.doc, ed.env), ed.artboardBox(a))).map((n) => n.id)); }, "mod+alt+a"],
  ["Select", "Nothing", (ed) => ed.select([]), "mod+shift+a"],
  ["Select", "Inverse", (ed) => ed.select(ed.units().filter((n) => !ed.sel.has(n.id)).map((n) => n.id))],
  ["Select", "Same fill colour", (ed) => selectSame(ed, "fill")],
  ["Select", "Same stroke colour", (ed) => selectSame(ed, "stroke")],
  ["Select", "Same stroke width", (ed) => selectSame(ed, "width")],
  ["Select", "Same kind of object", (ed) => selectSame(ed, "type")],

  ["Effect", "Drop shadow…", (ed) => effectDialog(ed, "shadow")],
  ["Effect", "Glow…", (ed) => effectDialog(ed, "glow")],
  ["Effect", "Blur…", (ed) => effectDialog(ed, "blur")],
  ["Effect", "Round corners…", (ed) => effectDialog(ed, "round")],
  ["Effect", "Remove all effects", (ed) => edit(ed, "Remove effects", () => { for (const n of need(ed)) delete n.effects; })],

  ["View", "Zoom in", (ed) => { ed.zoomTo(ed.zoom * 1.5); ed.refresh(); }, "mod+="],
  ["View", "Zoom out", (ed) => { ed.zoomTo(ed.zoom / 1.5); ed.refresh(); }, "mod+-"],
  ["View", "Actual size", (ed) => { ed.zoomTo(1); ed.refresh(); }, "mod+1"],
  ["View", "Fit artboard", (ed) => { ed.fit(); ed.refresh(); }, "mod+0"],
  ["View", "Fit everything", (ed) => { ed.fit(ed.doc.artboards.reduce((b, a) => g.union(b, ed.artboardBox(a)), model.boundsOfAll(ed.units(), ed.doc, ed.env))); ed.refresh(); }, "mod+alt+0"],
  ["-", "View"],
  ["View", "Rulers", toggle("rulers"), "mod+r"],
  ["View", "Grid", toggle("grid"), "mod+'"],
  ["View", "Guides", toggle("guides"), "mod+;"],
  ["View", "Clear guides", (ed) => edit(ed, "Clear guides", () => { ed.doc.guides = []; })],
  ["View", "Snapping", toggle("snap"), "mod+shift+;"],
  ["View", "Smart guides", toggle("smart"), "mod+u"],
  ["View", "Outline view", toggle("outline"), "mod+y"],
  ["View", "Pixel preview", toggle("pixels"), "mod+alt+y"],
  ["-", "View"],
  ["View", "New artboard", addArtboard],
  ["View", "Arrange artboards…", arrangeArtboards],
];

const commandList = (ed) => COMMANDS.filter((c) => c[0] !== "-").map(([menu, label, run, key]) => ({ id: menu + "/" + label, menu, label, run, key }));
const keyFor = (ed, c) => ed.settings.keys?.[c.id] ?? c.key ?? "";

export function keyName(e) {
  let key = e.key.toLowerCase();
  if (e.code.startsWith("Digit")) key = e.code.slice(5);
  else if (e.code.startsWith("Key") && (e.altKey || key.length > 1)) key = e.code.slice(3).toLowerCase();
  else if (e.code === "BracketLeft") key = "[";
  else if (e.code === "BracketRight") key = "]";
  else if (e.code === "Semicolon") key = ";";
  else if (e.code === "Backslash") key = "\\";
  else if (e.code === "Backquote") key = "`";
  else if (e.code === "Equal") key = "=";
  else if (e.code === "Quote") key = "'";
  if (key === "backspace") key = "delete";
  return (e.ctrlKey || e.metaKey ? "mod+" : "") + (e.altKey ? "alt+" : "") + (e.shiftKey ? "shift+" : "") + key;
}

async function run(ed, command) {
  try {
    ed.finishText?.();
    await command.run(ed);
  } catch (e) {
    toast(e.message, true);
  }
}

export function runKey(ed, e) {
  const name = keyName(e);
  if (name.startsWith("arrow") || name.startsWith("shift+arrow")) {
    const step = (e.shiftKey ? 10 : 1) * (ed.options.pixelSnap ? 1 : ed.doc.unit === "px" ? 1 : model.UNITS[ed.doc.unit] / 10);
    const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!ed.sel.size) return;
    e.preventDefault();
    if (ed.tool === "direct" && ed.points.size) {
      for (const key of ed.points) {
        const [id, s, i] = key.split(":");
        const node = model.find(ed.doc, id)?.node;
        const point = node?.subs[+s]?.pts[+i];
        if (point) { Object.assign(point, g.mapPoint(point, (x, y) => [x + dx, y + dy])); delete node.shape; }
      }
    } else for (const n of ed.selected()) model.transformNode(n, g.translation(dx, dy));
    return ed.commit("Nudge");
  }
  // Ctrl+V is left to the paste event, which can read the clipboard.
  if (name === "mod+v") return;
  const command = commandList(ed).find((c) => keyFor(ed, c) === name);
  if (command) {
    e.preventDefault();
    run(ed, command);
    return;
  }
  const tool = Object.entries(TOOLS).find(([, t]) => t.key === name);
  if (tool) { e.preventDefault(); ed.setTool(tool[0]); }
  else if (name === "x") {
    const s = ed.style, fill = s.fills[0].paint;
    s.fills[0].paint = s.strokes[0].paint;
    s.strokes[0].paint = fill;
    for (const n of ed.selected()) model.applyStyle(n, s);
    if (ed.sel.size) ed.commit("Swap fill and stroke");
    else ed.refresh();
  }
}

// ---- Menus ----------------------------------------------------------------

let openOne = null;
export function closeMenu() {
  openOne?.remove();
  openOne = null;
}

export function openMenu(ed, anchor, name) {
  closeMenu();
  const items = COMMANDS.filter((c) => (c[0] === "-" ? c[1] === name : c[0] === name)).map((c) => {
    if (c[0] === "-") return el("hr");
    const command = { id: c[0] + "/" + c[1], run: c[2], key: c[3] };
    return el("button", { type: "button", onclick: () => { closeMenu(); run(ed, command); } }, el("span", { textContent: c[1] }), el("kbd", { textContent: keyFor(ed, command).replace("mod", "ctrl") }));
  });
  const box = el("div", { className: "menu" }, ...items);
  const r = anchor.getBoundingClientRect();
  box.style.left = Math.max(4, Math.min(r.left, innerWidth - 270)) + "px";
  box.style.top = r.bottom + 4 + "px";
  box.style.maxHeight = innerHeight - r.bottom - 12 + "px";
  ed.root.append(box);
  openOne = box;
}

const MENUS = ["File", "Edit", "Object", "Pathfinder", "Type", "Select", "Effect", "View"];

export function menus(ed) {
  ed.menuBar.replaceChildren(...MENUS.map((name) => {
    const b = button(name, () => (openOne?.dataset.name === name ? closeMenu() : (openMenu(ed, b, name), (openOne.dataset.name = name))));
    b.onpointerenter = () => { if (openOne && openOne.dataset.name !== name) { openMenu(ed, b, name); openOne.dataset.name = name; } };
    return b;
  }));
}

export function commandSearch(ed) {
  closeMenu();
  const all = [...commandList(ed), ...Object.entries(TOOLS).map(([id, t]) => ({ id, menu: "Tool", label: t.label, run: () => ed.setTool(id), key: t.key }))];
  const input = el("input", { type: "search", placeholder: "Type a command", ariaLabel: "Search commands" });
  const list = el("div", { className: "found" });
  let shown = [];
  const draw = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    shown = all.filter((c) => words.every((w) => (c.menu + " " + c.label).toLowerCase().includes(w))).slice(0, 40);
    list.replaceChildren(...shown.map((c) => button(`${c.menu} ▸ ${c.label}`, () => { close(); run(ed, c); })));
  };
  input.oninput = draw;
  const close = dialog("Commands", [input, list], null, () => {});
  input.onkeydown = (e) => { if (e.key === "Enter" && shown[0]) { e.preventDefault(); close(); run(ed, shown[0]); } };
  draw();
  input.focus();
}

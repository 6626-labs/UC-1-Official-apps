// The document: layers of nodes, artboards, swatches, symbols and patterns.
// No DOM. Geometry is stored in document coordinates.
import * as g from "./core.js";

export const VERSION = 1;
export const BLENDS = ["normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "hard-light", "soft-light", "difference", "exclusion", "hue", "saturation", "color", "luminosity"];
export const UNITS = { px: 1, pt: 96 / 72, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 };
export const PRESETS = [
  ["Screen 1920 × 1080", 1920, 1080, "px"], ["Screen 1440 × 900", 1440, 900, "px"], ["Phone 390 × 844", 390, 844, "px"],
  ["Icon 24", 24, 24, "px"], ["Icon 64", 64, 64, "px"], ["App icon 1024", 1024, 1024, "px"], ["Logo 800 × 600", 800, 600, "px"],
  ["A4", 210, 297, "mm"], ["A3", 297, 420, "mm"], ["US Letter", 8.5, 11, "in"], ["Business card", 85, 55, "mm"], ["Poster 18 × 24", 18, 24, "in"],
];

export const uid = () => Math.random().toString(36).slice(2, 10);
export const toUnit = (px, unit) => Math.round((px / UNITS[unit]) * 1000) / 1000;
export const fromUnit = (v, unit) => v * UNITS[unit];

export const solid = (color, a = 1) => ({ type: "solid", color, a });
export const fillOf = (paint) => ({ paint, opacity: 1 });
export const strokeOf = (paint, width = 1) => ({ paint, opacity: 1, width, cap: "butt", join: "miter", miter: 10, dash: [], align: "center", start: "none", end: "none" });
export const style = (fill = "#ffffff", stroke = "#14161a", width = 1) => ({
  fills: [fillOf(fill ? solid(fill) : null)],
  strokes: [strokeOf(stroke ? solid(stroke) : null, width)],
});

export const layer = (name, children = []) => ({ id: uid(), type: "layer", name, children });
export const path = (subs, s, extra = {}) => ({ id: uid(), type: "path", subs, style: s, ...extra });
export const group = (children, extra = {}) => ({ id: uid(), type: "group", children, ...extra });
export const artboard = (name, x, y, w, h, bg = "#ffffff") => ({ id: uid(), name, x, y, w, h, bg });

export function newDoc(w = 800, h = 600, unit = "px") {
  return {
    v: VERSION, unit, artboards: [artboard("Artboard 1", 0, 0, w, h)], layers: [layer("Layer 1")],
    swatches: ["#14161a", "#ffffff", "#e0442e", "#f2a31b", "#f4d93a", "#2f9e57", "#1273de", "#7048c4"].map((c) => ({ id: uid(), color: c, global: false })),
    symbols: {}, patterns: {}, styles: [], guides: [], grid: unit === "px" ? 10 : UNITS[unit] * (unit === "in" ? 0.25 : 5),
    bleed: 0,
  };
}

export const textNode = (x, y, text, extra = {}) => ({
  id: uid(), type: "text", m: [1, 0, 0, 1, x, y], text, font: "Noto Sans", weight: 400, italic: false, size: 24,
  leading: 1.25, tracking: 0, kerning: true, ligatures: true, align: "left", width: 0, height: 0,
  style: style("#14161a", null), ...extra,
});

// ---- Shapes that stay editable -------------------------------------------

// A live shape keeps its parameters and a matrix; subs is derived from them.
export function shapeSubs(s) {
  let subs;
  if (s.kind === "rect") subs = g.rect(-s.w / 2, -s.h / 2, s.w, s.h, s.r);
  else if (s.kind === "ellipse") subs = g.ellipse(0, 0, s.w / 2, s.h / 2);
  else if (s.kind === "polygon") subs = g.polygon(0, 0, s.w / 2, s.sides);
  else subs = g.star(0, 0, s.w / 2, s.sides, s.inner);
  const sy = s.kind === "polygon" || s.kind === "star" ? s.h / s.w || 1 : 1;
  return g.transformSubs(subs, g.mul(s.m, [1, 0, 0, sy, 0, 0]));
}
export function liveShape(kind, box, s, params = {}) {
  const w = Math.max(0.01, box[2] - box[0]), h = Math.max(0.01, box[3] - box[1]);
  const shape = { kind, w, h, r: 0, sides: 5, inner: 0.5, ...params, m: g.translation(box[0] + w / 2, box[1] + h / 2) };
  return path(shapeSubs(shape), s, { shape });
}
export const rebuild = (n) => { if (n.shape) n.subs = shapeSubs(n.shape); };
export const expandShape = (n) => { delete n.shape; };

// ---- Traversal ----------------------------------------------------------

export function walk(nodes, fn, parents = []) {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (fn(n, parents, nodes, i) === false) continue;
    if (n.children) walk(n.children, fn, [...parents, n]);
  }
}
export function find(doc, id) {
  let out = null;
  walk(doc.layers, (node, parents, list, index) => {
    if (node.id === id) out = { node, parents, list, index };
    return !out;
  });
  return out;
}
export const count = (doc) => { let n = 0; walk(doc.layers, () => { n++; }); return n; };

export function clone(node, keepIds = false) {
  const copy = structuredClone(node);
  if (!keepIds) walk([copy], (n) => { n.id = uid(); delete n.next; });
  return copy;
}

// ---- Bounds -------------------------------------------------------------

// env supplies what needs more than geometry: textBox(node) and
// booleanSubs(group).
export function localBox(node, doc, env) {
  if (node.type === "text") {
    const b = env?.textBox?.(node) || [0, -node.size, node.size * node.text.length * 0.6, node.size * 0.25];
    return b;
  }
  if (node.type === "image") return [0, 0, node.w, node.h];
  return null;
}
export const boxCorners = (b) => [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]];
export const boxThrough = (m, b) => boxCorners(b).reduce((out, [x, y]) => g.grow(out, ...g.apply(m, x, y)), g.emptyBox());

export function bounds(node, doc, env, depth = 0) {
  if (node.type === "path") return g.boundsOf(node.subs);
  if (node.type === "text" || node.type === "image") {
    if (node.type === "text" && node.path) return g.boundsOf(node.path);
    return boxThrough(node.m, localBox(node, doc, env));
  }
  if (node.type === "use") {
    const symbol = doc.symbols[node.symbol];
    if (!symbol || depth > 8) return g.emptyBox();
    return boxThrough(node.m, bounds(symbol.node, doc, env, depth + 1));
  }
  const children = node.clip && node.children.length ? [node.children.at(-1)] : node.children;
  return children.reduce((out, c) => (c.hidden ? out : g.union(out, bounds(c, doc, env, depth + 1))), g.emptyBox());
}
export const boundsOfAll = (nodes, doc, env) => nodes.reduce((out, n) => g.union(out, bounds(n, doc, env)), g.emptyBox());

// ---- Transforms ---------------------------------------------------------

const transformPaint = (p, m) => {
  if (!p || (p.type !== "linear" && p.type !== "radial")) return;
  [p.x1, p.y1] = g.apply(m, p.x1, p.y1);
  [p.x2, p.y2] = g.apply(m, p.x2, p.y2);
};

// transformNode applies m to a node in place. Strokes and effects grow with
// it only when scaleStrokes is set.
export function transformNode(node, m, scaleStrokes = false) {
  const k = g.meanScale(m);
  if (node.style) {
    for (const f of node.style.fills) transformPaint(f.paint, m);
    for (const s of node.style.strokes) {
      transformPaint(s.paint, m);
      if (scaleStrokes) {
        s.width *= k;
        s.dash = s.dash.map((d) => d * k);
      }
    }
  }
  if (scaleStrokes) for (const e of node.effects || []) for (const key of ["x", "y", "blur", "radius"]) if (e[key]) e[key] *= k;
  if (node.type === "path") {
    node.subs = g.transformSubs(node.subs, m);
    if (node.shape) node.shape.m = g.mul(m, node.shape.m);
  } else if (node.type === "text") {
    node.m = g.mul(m, node.m);
    if (node.path) node.path = g.transformSubs(node.path, m);
  } else if (node.type === "image" || node.type === "use") node.m = g.mul(m, node.m);
  for (const c of node.children || []) transformNode(c, m, scaleStrokes);
}

// mapNode applies a non-affine mapping (distort, warp). Text, images and
// symbols cannot bend, so they move with their centre.
export function mapNode(node, fn, doc, env) {
  if (node.type === "path") {
    node.subs = g.distort(node.subs, fn);
    delete node.shape;
  } else if (node.children) node.children.forEach((c) => mapNode(c, fn, doc, env));
  else {
    const b = bounds(node, doc, env), x = (b[0] + b[2]) / 2, y = (b[1] + b[3]) / 2, to = fn(x, y);
    transformNode(node, g.translation(to[0] - x, to[1] - y));
  }
}

// ---- Colours and styles -------------------------------------------------

export function eachPaint(nodes, fn) {
  walk(nodes, (n) => {
    for (const f of n.style?.fills || []) if (f.paint) fn(f.paint, "fill", n);
    for (const s of n.style?.strokes || []) if (s.paint) fn(s.paint, "stroke", n);
  });
}
export function allRoots(doc) {
  return [...doc.layers, ...Object.values(doc.symbols).map((s) => s.node), ...Object.values(doc.patterns).flatMap((p) => p.nodes)];
}
// setGlobal changes a global colour everywhere it is used.
export function setGlobal(doc, id, color) {
  const swatch = doc.swatches.find((s) => s.id === id);
  if (!swatch) return;
  swatch.color = color;
  eachPaint(allRoots(doc), (p) => {
    if (p.global === id) p.color = color;
    for (const stop of p.stops || []) if (stop.global === id) stop.color = color;
  });
}

export const leaves = (node) => (node.children ? node.children.flatMap(leaves) : [node]);
export const mainStyle = (node) => leaves(node).find((n) => n.style)?.style;
export const copyStyle = (s) => structuredClone(s);
// applyStyle gives a node (and its members) a copy of a style.
export function applyStyle(node, s) {
  for (const n of leaves(node)) if (n.style) n.style = copyStyle(s);
}

export const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export const rgbToHex = (r, gg, b) => "#" + [r, gg, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
export function mixColor(a, b, t) {
  const x = hexToRgb(a), y = hexToRgb(b);
  return rgbToHex(...x.map((v, i) => v + (y[i] - v) * t));
}

// ---- Blend between two shapes -------------------------------------------

function resample(subs, n) {
  const sub = subs[0], poly = g.flatten(sub, 0.1);
  if (sub.closed) poly.push(poly[0]);
  const lengths = g.polyLength(poly), total = lengths.at(-1);
  return Array.from({ length: n }, (_, i) => {
    const p = g.along(poly, lengths, (total * i) / (sub.closed ? n : n - 1));
    return [p.x, p.y];
  });
}
export function blend(a, b, steps) {
  const sa = a.subs[0], sb = b.subs[0];
  const same = a.subs.length === 1 && b.subs.length === 1 && sa.pts.length === sb.pts.length && sa.closed === sb.closed;
  const ra = same ? null : resample(a.subs, 64), rb = same ? null : resample(b.subs, 64);
  const out = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / (steps + 1), mix = (x, y) => x + (y - x) * t;
    const subs = same
      ? [{ closed: sa.closed, pts: sa.pts.map((p, k) => Object.fromEntries(Object.keys(p).map((key) => [key, mix(p[key], sb.pts[k][key])]))) }]
      : [g.fit(ra.map((p, k) => [mix(p[0], rb[k][0]), mix(p[1], rb[k][1])]), 0.5, sa.closed)];
    const s = copyStyle(a.style);
    for (const key of ["fills", "strokes"]) {
      s[key].forEach((item, k) => {
        const other = b.style[key][k];
        if (item.paint?.type === "solid" && other?.paint?.type === "solid") {
          item.paint = solid(mixColor(item.paint.color, other.paint.color, t), mix(item.paint.a, other.paint.a));
        }
        if (other && key === "strokes") item.width = mix(item.width, other.width);
      });
    }
    out.push(path(subs, s, { opacity: mix(a.opacity ?? 1, b.opacity ?? 1) }));
  }
  return out;
}

// ---- Checking -----------------------------------------------------------

const ONE_OF = {
  type: ["layer", "group", "path", "text", "image", "use", "solid", "linear", "radial", "pattern", "shadow", "glow", "blur", "round"],
  blend: BLENDS, cap: ["butt", "round", "square"], join: ["miter", "round", "bevel"], rule: ["nonzero", "evenodd"],
  bool: ["unite", "subtract", "intersect", "exclude"], kind: ["rect", "ellipse", "polygon", "star"], unit: Object.keys(UNITS), axis: ["x", "y"],
};

// sanitise cleans data that came from a file or the clipboard. Colours and
// keywords end up inside exported SVG, so only known forms are kept.
export function sanitise(value, key = "", depth = 0) {
  if (depth > 80) throw new Error("That drawing is nested too deeply");
  if (typeof value === "number") return Number.isFinite(value) && Math.abs(value) < 1e9 ? value : 0;
  if (typeof value === "string") {
    if (key === "color" || key === "bg") return /^#[0-9a-fA-F]{6}$/.test(value) ? value : "#000000";
    if (ONE_OF[key]) return ONE_OF[key].includes(value) ? value : ONE_OF[key][0];
    return value.slice(0, 100000);
  }
  if (Array.isArray(value)) return value.map((v) => sanitise(v, key, depth + 1));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([k]) => k !== "__proto__" && k !== "constructor" && k !== "prototype")
    .map(([k, v]) => [k, sanitise(v, k, depth + 1)]));
}

// ---- Saving -------------------------------------------------------------

export const serialize = (doc) => JSON.stringify(doc, (key, v) => (typeof v === "number" ? Math.round(v * 10000) / 10000 : v));

// parse reads a stored document, rejecting anything that is not one.
export function parse(text) {
  const doc = JSON.parse(text);
  if (!doc || !Array.isArray(doc.layers) || !Array.isArray(doc.artboards) || !doc.artboards.length) throw new Error("This is not a Vector Editor document");
  if (doc.v > VERSION) throw new Error("This document was made by a newer version");
  return { swatches: [], symbols: {}, patterns: {}, styles: [], guides: [], grid: 10, unit: "px", bleed: 0, ...doc };
}

// images lists the stored parts the document refers to.
export function imageParts(doc) {
  const out = new Map();
  walk(allRoots(doc), (n) => { if (n.type === "image") out.set(n.parts.join(), n.parts); });
  return [...out.values()].flat();
}

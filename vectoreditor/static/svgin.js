// Reads SVG into document nodes. The file is treated as hostile: it is
// parsed into an inert XML document and only known shapes and presentation
// values are copied out. Scripts, handlers, external links, embedded HTML and
// the markup itself never reach the page.
import * as g from "./core.js";
import * as model from "./model.js";

const MAX_NODES = 20000;
const PROPS = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray",
  "fill-opacity", "stroke-opacity", "opacity", "fill-rule", "display", "visibility", "color", "font-family", "font-size",
  "font-weight", "font-style", "text-anchor", "stop-color", "stop-opacity", "clip-path", "mix-blend-mode"];
const INHERITED = new Set(PROPS.filter((p) => !["opacity", "display", "clip-path", "mix-blend-mode", "stop-color", "stop-opacity"].includes(p)));

const NAMED = { black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000", lime: "#00ff00", blue: "#0000ff", yellow: "#ffff00", gray: "#808080", grey: "#808080", silver: "#c0c0c0", maroon: "#800000", navy: "#000080", teal: "#008080", olive: "#808000", purple: "#800080", fuchsia: "#ff00ff", magenta: "#ff00ff", aqua: "#00ffff", cyan: "#00ffff", orange: "#ffa500", pink: "#ffc0cb", brown: "#a52a2a", gold: "#ffd700", indigo: "#4b0082", violet: "#ee82ee", crimson: "#dc143c", coral: "#ff7f50", salmon: "#fa8072", khaki: "#f0e68c", darkgray: "#a9a9a9", darkgrey: "#a9a9a9", lightgray: "#d3d3d3", lightgrey: "#d3d3d3", darkblue: "#00008b", darkgreen: "#006400", darkred: "#8b0000", lightblue: "#add8e6", steelblue: "#4682b4", tomato: "#ff6347", turquoise: "#40e0d0" };

function hsl(h, s, l) {
  const f = (n) => {
    const k = (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return model.rgbToHex(f(0), f(8), f(4));
}

// colour returns {color, a} or null for none or anything not understood.
export function colour(value) {
  const v = String(value ?? "").trim().toLowerCase();
  if (!v || v === "none") return null;
  if (v === "transparent") return { color: "#000000", a: 0 };
  if (/^#[0-9a-f]{3,4}$/.test(v)) return { color: "#" + [...v.slice(1, 4)].map((c) => c + c).join(""), a: v[4] ? parseInt(v[4] + v[4], 16) / 255 : 1 };
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(v)) return { color: v.slice(0, 7), a: v[7] ? parseInt(v.slice(7), 16) / 255 : 1 };
  const fn = /^(rgb|hsl)a?\(([^)]*)\)$/.exec(v);
  if (fn) {
    const parts = fn[2].split(/[\s,/]+/).filter(Boolean);
    const num = (s, full) => (s.endsWith("%") ? (parseFloat(s) / 100) * full : parseFloat(s));
    const a = parts[3] === undefined ? 1 : num(parts[3], 1);
    if (parts.length < 3 || parts.slice(0, 3).some((p) => Number.isNaN(parseFloat(p)))) return null;
    if (fn[1] === "rgb") return { color: model.rgbToHex(...parts.slice(0, 3).map((p) => num(p, 255))), a };
    return { color: hsl(((parseFloat(parts[0]) % 360) + 360) % 360, num(parts[1], 1), num(parts[2], 1)), a };
  }
  return NAMED[v] ? { color: NAMED[v], a: 1 } : null;
}

const UNIT = { px: 1, pt: 96 / 72, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, em: 16, "": 1 };
function length(value, full = 0, fallback = 0) {
  const m = /^\s*([+-]?[\d.]+(?:e[+-]?\d+)?)\s*(px|pt|pc|mm|cm|in|em|%)?\s*$/i.exec(value ?? "");
  if (!m || !Number.isFinite(+m[1])) return fallback;
  const unit = (m[2] || "").toLowerCase();
  return unit === "%" ? (+m[1] / 100) * full : +m[1] * UNIT[unit];
}

export function parseTransform(value) {
  let out = g.IDENTITY;
  for (const [, name, args] of String(value || "").matchAll(/([a-zA-Z]+)\s*\(([^)]*)\)/g)) {
    const a = args.split(/[\s,]+/).filter(Boolean).map(Number);
    if (a.some((v) => !Number.isFinite(v))) continue;
    let m = null;
    if (name === "matrix" && a.length === 6) m = a;
    else if (name === "translate") m = g.translation(a[0] || 0, a[1] || 0);
    else if (name === "scale") m = g.scaling(a[0], a[1] ?? a[0]);
    else if (name === "rotate") m = g.rotation(a[0] || 0, a[1] || 0, a[2] || 0);
    else if (name === "skewX") m = g.shearing(a[0]);
    else if (name === "skewY") m = g.shearing(0, a[0]);
    if (m) out = g.mul(out, m);
  }
  return out;
}

// Only simple selectors: tag, .class, #id and tag.class.
function sheet(root) {
  const rules = [];
  for (const el of root.getElementsByTagName("style")) {
    const css = el.textContent.slice(0, 100000).replace(/\/\*[\s\S]*?\*\//g, "").replace(/@[^{;]*(;|\{(?:[^{}]|\{[^{}]*\})*\})/g, "");
    for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      for (const selector of selectors.split(",")) {
        const m = /^\s*([a-zA-Z]+)?(?:([.#])([\w-]+))?\s*$/.exec(selector);
        if (m && (m[1] || m[2])) rules.push({ tag: m[1], kind: m[2], name: m[3], decls: declarations(body), weight: (m[2] === "#" ? 100 : m[2] ? 10 : 0) + (m[1] ? 1 : 0) });
      }
    }
  }
  return rules.sort((a, b) => a.weight - b.weight);
}
function declarations(text) {
  const out = {};
  for (const part of String(text || "").split(";")) {
    const at = part.indexOf(":");
    if (at > 0) out[part.slice(0, at).trim().toLowerCase()] = part.slice(at + 1).replace(/!important/i, "").trim();
  }
  return out;
}

function computed(el, parent, rules) {
  const style = {};
  for (const key of INHERITED) if (parent[key] !== undefined) style[key] = parent[key];
  const own = {};
  for (const key of PROPS) if (el.hasAttribute(key)) own[key] = el.getAttribute(key);
  const classes = (el.getAttribute("class") || "").split(/\s+/);
  for (const r of rules) {
    if (r.tag && r.tag !== el.localName) continue;
    if (r.kind === "." && !classes.includes(r.name)) continue;
    if (r.kind === "#" && el.getAttribute("id") !== r.name) continue;
    Object.assign(own, r.decls);
  }
  Object.assign(own, declarations(el.getAttribute("style")));
  for (const key of PROPS) if (own[key] !== undefined && own[key] !== "inherit") style[key] = own[key];
  return style;
}

const SAFE_IMAGE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/;

// readSvg returns {width, height, nodes, images, dropped}. Image nodes carry
// a temporary `data` URI that the caller stores and removes.
export function readSvg(source, Parser = globalThis.DOMParser) {
  if (source.length > 12e6) throw new Error("That SVG is too large");
  const xml = new Parser().parseFromString(source, "image/svg+xml");
  const root = xml.documentElement;
  if (!root || root.localName !== "svg" || xml.getElementsByTagName("parsererror").length) throw new Error("That file is not a readable SVG");
  const ids = new Map();
  for (const el of root.getElementsByTagName("*")) if (el.hasAttribute("id") && !ids.has(el.getAttribute("id"))) ids.set(el.getAttribute("id"), el);
  const rules = sheet(root);
  const view = (root.getAttribute("viewBox") || "").split(/[\s,]+/).filter(Boolean).map(Number);
  const hasView = view.length === 4 && view[2] > 0 && view[3] > 0;
  const width = length(root.getAttribute("width"), hasView ? view[2] : 300, hasView ? view[2] : 300);
  const height = length(root.getAttribute("height"), hasView ? view[3] : 150, hasView ? view[3] : 150);
  const vw = hasView ? view[2] : width, vh = hasView ? view[3] : height;
  let base = g.IDENTITY;
  if (hasView) {
    const s = Math.min(width / vw, height / vh);
    base = g.mul(g.translation((width - vw * s) / 2, (height - vh * s) / 2), g.mul(g.scaling(s), g.translation(-view[0], -view[1])));
  }
  const dropped = new Set(), images = [];
  let made = 0;

  const reference = (value) => {
    const m = /url\(\s*['"]?#([^'")\s]+)/.exec(value || "");
    return m ? ids.get(m[1]) : null;
  };
  const href = (el) => el.getAttribute("href") ?? el.getAttributeNS("http://www.w3.org/1999/xlink", "href") ?? "";
  const target = (el) => { const h = href(el); return h.startsWith("#") ? ids.get(h.slice(1)) : null; };

  const gradient = (el, box, m) => {
    const chain = [];
    for (let at = el; at && chain.length < 8 && !chain.includes(at); at = target(at)) chain.push(at);
    const attr = (name) => chain.find((c) => c.hasAttribute(name))?.getAttribute(name) ?? null;
    const withStops = chain.find((c) => c.getElementsByTagName("stop").length);
    if (!withStops) return null;
    let at = 0;
    const stops = [...withStops.getElementsByTagName("stop")].slice(0, 64).map((s) => {
      const style = computed(s, {}, rules);
      const c = colour(style["stop-color"] || "#000000") || { color: "#000000", a: 1 };
      at = Math.max(at, Math.min(1, length(s.getAttribute("offset"), 1, 0)));
      return { o: at, color: c.color, a: c.a * Math.max(0, Math.min(1, +(style["stop-opacity"] ?? 1))) };
    });
    const user = attr("gradientUnits") === "userSpaceOnUse";
    const bm = user ? g.IDENTITY : [box[2] - box[0] || 1, 0, 0, box[3] - box[1] || 1, box[0], box[1]];
    const full = g.mul(m, g.mul(bm, parseTransform(attr("gradientTransform"))));
    const val = (name, fallback, size) => length(attr(name) ?? fallback, user ? size : 1, 0);
    const radial = el.localName === "radialGradient";
    let p1, p2;
    if (radial) {
      const cx = val("cx", "50%", vw), cy = val("cy", "50%", vh), r = val("r", "50%", Math.hypot(vw, vh) / Math.SQRT2);
      p1 = g.apply(full, cx, cy);
      const radius = r * g.meanScale(full);
      p2 = [p1[0] + radius, p1[1]];
    } else {
      p1 = g.apply(full, val("x1", "0%", vw), val("y1", "0%", vh));
      p2 = g.apply(full, val("x2", "100%", vw), val("y2", "0%", vh));
    }
    return { type: radial ? "radial" : "linear", stops, x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1] };
  };

  const paintFor = (value, style, box, m) => {
    const ref = reference(value);
    if (ref) {
      if (ref.localName === "linearGradient" || ref.localName === "radialGradient") return gradient(ref, box, m);
      dropped.add("pattern fills");
      return model.solid("#888888");
    }
    const c = colour(value === "currentColor" ? style.color || "#000000" : value);
    return c ? model.solid(c.color, c.a) : null;
  };

  const styleFor = (style, subs, m) => {
    const inverse = g.invert(m);
    const box = g.boundsOf(g.transformSubs(subs, inverse));
    const k = g.meanScale(m);
    const num = (key, fallback) => { const v = parseFloat(style[key]); return Number.isFinite(v) ? v : fallback; };
    const stroke = model.strokeOf(paintFor(style.stroke ?? "none", style, box, m), length(style["stroke-width"], vw, 1) * k);
    stroke.opacity = Math.max(0, Math.min(1, num("stroke-opacity", 1)));
    if (["round", "square"].includes(style["stroke-linecap"])) stroke.cap = style["stroke-linecap"];
    if (["round", "bevel"].includes(style["stroke-linejoin"])) stroke.join = style["stroke-linejoin"];
    stroke.miter = num("stroke-miterlimit", 4);
    const dash = String(style["stroke-dasharray"] || "").split(/[\s,]+/).map((d) => length(d, vw, NaN)).filter(Number.isFinite);
    if (dash.length && dash.some((d) => d > 0) && dash.every((d) => d >= 0)) stroke.dash = (dash.length % 2 ? [...dash, ...dash] : dash).map((d) => d * k);
    const fill = model.fillOf(paintFor(style.fill ?? "#000000", style, box, m));
    fill.opacity = Math.max(0, Math.min(1, num("fill-opacity", 1)));
    return { fills: [fill], strokes: [stroke] };
  };

  const shapeD = (el) => {
    const a = (name, full = vw) => length(el.getAttribute(name), full, 0);
    switch (el.localName) {
      case "path": return g.parseD(el.getAttribute("d") || "");
      case "rect": {
        const w = a("width"), h = a("height", vh);
        if (!(w > 0 && h > 0)) return [];
        const rx = el.hasAttribute("rx") ? a("rx") : a("ry", vh), ry = el.hasAttribute("ry") ? a("ry", vh) : rx;
        const x = a("x"), y = a("y", vh);
        if (!rx || !ry) return g.rect(x, y, w, h);
        const r = Math.min(rx, w / 2), q = Math.min(ry, h / 2);
        return g.transformSubs(g.rect(0, 0, w / r, h / q, 1), [r, 0, 0, q, x, y]);
      }
      case "circle": { const r = a("r"); return r > 0 ? g.ellipse(a("cx"), a("cy", vh), r, r) : []; }
      case "ellipse": { const rx = a("rx"), ry = a("ry", vh); return rx > 0 && ry > 0 ? g.ellipse(a("cx"), a("cy", vh), rx, ry) : []; }
      case "line": return g.line(a("x1"), a("y1", vh), a("x2"), a("y2", vh));
      case "polyline":
      case "polygon": {
        const v = (el.getAttribute("points") || "").split(/[\s,]+/).filter(Boolean).map(Number).slice(0, 100000);
        const points = [];
        for (let i = 0; i + 1 < v.length; i += 2) if (Number.isFinite(v[i]) && Number.isFinite(v[i + 1])) points.push([v[i], v[i + 1]]);
        return points.length > 1 ? [g.polySub(points, el.localName === "polygon")] : [];
      }
      default: return [];
    }
  };

  const convert = (el, parent, m, depth) => {
    if (++made > MAX_NODES || depth > 32) { dropped.add("some content (too complex)"); return null; }
    const tag = el.localName;
    if (el.namespaceURI && el.namespaceURI !== "http://www.w3.org/2000/svg") return null;
    if (["defs", "style", "title", "desc", "metadata", "linearGradient", "radialGradient", "clipPath", "symbol", "marker", "pattern", "mask", "filter"].includes(tag) && !(tag === "symbol" && depth && parent.used)) return null;
    if (["script", "foreignObject", "animate", "animateTransform", "animateMotion", "set", "iframe", "audio", "video"].includes(tag)) {
      dropped.add("scripts, animation or embedded content");
      return null;
    }
    const style = computed(el, parent, rules);
    if (style.display === "none" || style.visibility === "hidden") return null;
    let local = g.mul(m, parseTransform(el.getAttribute("transform")));
    let node = null;
    if (tag === "g" || tag === "svg" || tag === "a" || tag === "switch" || tag === "symbol") {
      if (tag === "svg") local = g.mul(local, g.translation(length(el.getAttribute("x"), vw), length(el.getAttribute("y"), vh)));
      const children = [...el.children].map((c) => convert(c, style, local, depth + 1)).filter(Boolean);
      if (children.length) node = model.group(children);
    } else if (tag === "use") {
      const ref = target(el);
      if (ref) {
        const at = g.mul(local, g.translation(length(el.getAttribute("x"), vw), length(el.getAttribute("y"), vh)));
        const inner = convert(ref, { ...style, used: true }, at, depth + 1);
        if (inner) node = inner;
      }
    } else if (tag === "text") {
      const content = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 5000);
      if (content) {
        const tspan = el.querySelector("tspan");
        const x = length(el.getAttribute("x") ?? tspan?.getAttribute("x"), vw), y = length(el.getAttribute("y") ?? tspan?.getAttribute("y"), vh);
        const size = length(style["font-size"], 16, 16);
        const family = /serif/i.test(style["font-family"] || "") && !/sans/i.test(style["font-family"] || "") ? "Noto Serif" : /mono|courier/i.test(style["font-family"] || "") ? "Noto Sans Mono" : "Noto Sans";
        node = model.textNode(0, 0, content, {
          m: g.mul(local, g.translation(x, y)), size, font: family,
          weight: /bold|[6-9]00/.test(style["font-weight"] || "") ? 700 : 400, italic: style["font-style"] === "italic",
          align: { middle: "center", end: "right" }[style["text-anchor"]] || "left",
          style: styleFor(style, g.rect(...g.apply(local, x, y), size * content.length * 0.5, size), g.IDENTITY),
        });
      }
    } else if (tag === "image") {
      const data = href(el).trim();
      const w = length(el.getAttribute("width"), vw), h = length(el.getAttribute("height"), vh);
      if (SAFE_IMAGE.test(data) && w > 0 && h > 0) {
        node = { id: model.uid(), type: "image", m: g.mul(local, g.translation(length(el.getAttribute("x"), vw), length(el.getAttribute("y"), vh))), w, h, data, parts: [] };
        images.push(node);
      } else dropped.add("linked pictures");
    } else {
      const subs = shapeD(el);
      if (subs.length) {
        const placed = g.transformSubs(subs, local);
        node = model.path(placed, styleFor(style, placed, local));
        if (tag === "line") node.style.fills[0].paint = null;
        if (style["fill-rule"] === "evenodd") node.rule = "evenodd";
      }
    }
    if (!node) return null;
    const name = el.getAttribute("id");
    if (name) node.name = name.slice(0, 80);
    const opacity = parseFloat(style.opacity);
    if (Number.isFinite(opacity) && opacity < 1) node.opacity = Math.max(0, opacity) * (node.opacity ?? 1);
    if (model.BLENDS.includes(style["mix-blend-mode"])) node.blend = style["mix-blend-mode"];
    const clip = reference(style["clip-path"]);
    if (clip?.localName === "clipPath") {
      const outlines = [...clip.children].flatMap((c) => g.transformSubs(shapeD(c), g.mul(local, parseTransform(c.getAttribute("transform")))));
      if (outlines.length) node = model.group([node, model.path(outlines, model.style(null, null))], { clip: true });
    }
    if (el.getAttribute("filter") || el.getAttribute("mask")) dropped.add("filters and masks");
    return node;
  };

  const rootStyle = computed(root, {}, rules);
  const nodes = [...root.children].map((c) => convert(c, rootStyle, base, 0)).filter(Boolean);
  return { width: Math.max(1, width), height: Math.max(1, height), nodes, images, dropped: [...dropped] };
}

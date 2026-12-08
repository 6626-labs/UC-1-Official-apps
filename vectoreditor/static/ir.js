// Turns nodes into a short drawing list that the canvas, SVG and PDF writers
// all understand: fill, stroke, image and group. No DOM.
//
//   {t:"fill", subs, paint, alpha, rule, blend}
//   {t:"stroke", subs, paint, alpha, width, cap, join, miter, dash, blend}
//   {t:"image", node, m, alpha}
//   {t:"group", ops, alpha, blend, clip:[{subs, rule}], effects}
import * as g from "./core.js";
import * as model from "./model.js";
import * as text from "./text.js";

const ARROW = {
  triangle: (s) => [{ closed: true, pts: [g.pt(s * 0.9, 0), g.pt(-s * 0.9, -s * 0.9), g.pt(-s * 0.9, s * 0.9)] }],
  open: (s) => g.strokeOutline([{ closed: false, pts: [g.pt(-s, -s * 0.8), g.pt(s * 0.2, 0), g.pt(-s, s * 0.8)] }], { width: s * 0.4, cap: "round", join: "round" }),
  circle: (s) => g.ellipse(0, 0, s * 0.7, s * 0.7),
  square: (s) => g.rect(-s * 0.65, -s * 0.65, s * 1.3, s * 1.3),
  bar: (s) => g.rect(-s * 0.2, -s, s * 0.4, s * 2),
};
export const ARROWS = ["none", ...Object.keys(ARROW)];

function arrows(subs, stroke) {
  const out = [], size = Math.max(2, stroke.width * 1.8);
  for (const s of subs) {
    if (s.closed || s.pts.length < 2) continue;
    const poly = g.flatten(s, 0.05);
    for (const [kind, tip, step] of [[stroke.start, 0, 1], [stroke.end, poly.length - 1, -1]]) {
      if (!ARROW[kind]) continue;
      let i = tip + step;
      while (poly[i + step] && g.dist(...poly[tip], ...poly[i]) < 0.5) i += step;
      const angle = Math.atan2(poly[tip][1] - poly[i][1], poly[tip][0] - poly[i][0]);
      const cos = Math.cos(angle), sin = Math.sin(angle);
      out.push(...g.transformSubs(ARROW[kind](size), [cos, sin, -sin, cos, ...poly[tip]]));
    }
  }
  return out;
}

const visible = (p) => p && !(p.type === "solid" && p.a === 0);

// patternOps tiles a pattern over a box.
function patternOps(paint, box, env, depth) {
  const pattern = env.doc.patterns[paint.pattern];
  if (!pattern || depth > 2) return [];
  const m = g.mul(g.rotation(paint.angle || 0), g.scaling(paint.scale || 1));
  const area = model.boxThrough(g.invert(m), box);
  const { w, h } = pattern;
  if (!(w > 0.01 && h > 0.01)) return [];
  const x0 = Math.floor(area[0] / w) - 1, x1 = Math.ceil(area[2] / w), y0 = Math.floor(area[1] / h) - 1, y1 = Math.ceil(area[3] / h);
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > 2500) return [{ t: "fill", subs: g.rect(box[0], box[1], box[2] - box[0], box[3] - box[1]), paint: model.solid("#888888"), alpha: 0.5, rule: "nonzero" }];
  const out = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const shift = pattern.brick && y % 2 ? w / 2 : 0;
      const place = g.mul(m, g.translation(x * w + shift, y * h));
      for (const n of pattern.nodes) {
        const copy = model.clone(n, true);
        model.transformNode(copy, place, true);
        out.push(...build(copy, env, depth + 1, false));
      }
    }
  }
  return out;
}

// brushOps repeats a symbol along a path.
function brushOps(subs, stroke, env, depth) {
  const symbol = env.doc.symbols[stroke.brush.symbol];
  if (!symbol || depth > 2) return [];
  const box = model.bounds(symbol.node, env.doc, env);
  const scale = stroke.width / ((box[3] - box[1]) || 1), advance = Math.max(1, (box[2] - box[0]) * scale * (stroke.brush.spacing || 1));
  const out = [];
  for (const s of subs) {
    const poly = g.flatten(s, 0.1);
    if (s.closed) poly.push(poly[0]);
    const lengths = g.polyLength(poly), total = lengths.at(-1);
    for (let at = advance / 2, i = 0; at <= total && i < 600; at += advance, i++) {
      const p = g.along(poly, lengths, at), cos = Math.cos(p.angle), sin = Math.sin(p.angle);
      const copy = model.clone(symbol.node, true);
      model.transformNode(copy, g.mul([cos, sin, -sin, cos, p.x, p.y], g.mul(g.scaling(scale), g.translation(-(box[0] + box[2]) / 2, -(box[1] + box[3]) / 2))), true);
      out.push(...build(copy, env, depth + 1, false));
    }
  }
  return out;
}

function strokeOps(subs, s, env, depth) {
  if (!visible(s.paint) || !(s.width > 0)) return [];
  const alpha = s.opacity, blend = s.blend;
  if (s.brush?.type === "pattern") return [{ t: "group", alpha, blend, ops: brushOps(subs, s, env, depth) }];
  const heads = s.start !== "none" || s.end !== "none" ? arrows(subs, s) : [];
  const tail = heads.length ? [{ t: "fill", subs: heads, paint: s.paint, alpha, rule: "nonzero", blend }] : [];
  const gradient = s.paint.type !== "solid";
  if (s.profile || s.brush || gradient) {
    const source = s.dash.length ? g.dashSubs(subs, s.dash) : subs;
    const area = g.strokeOutline(source, { width: s.width, cap: s.cap, join: s.join, miter: s.miter, profile: s.profile, brush: s.brush });
    return [...paintOps(area, s.paint, alpha, "nonzero", blend, env, depth), ...tail];
  }
  const closed = subs.every((x) => x.closed);
  const op = { t: "stroke", subs, paint: s.paint, alpha, width: s.width, cap: s.cap, join: s.join, miter: s.miter, dash: s.dash, blend };
  if (s.align === "center" || !closed) return [op, ...tail];
  // Inside and outside: a stroke of double width, clipped to one side.
  op.width = s.width * 2;
  let clip = [{ subs, rule: env.rule || "nonzero" }];
  if (s.align === "outside") {
    const b = g.boundsOf(subs), pad = s.width * Math.max(2, s.miter) + 2;
    clip = [{ subs: [...g.rect(b[0] - pad, b[1] - pad, b[2] - b[0] + 2 * pad, b[3] - b[1] + 2 * pad), ...subs], rule: "evenodd" }];
  }
  return [{ t: "group", clip, ops: [op] }, ...tail];
}

function paintOps(subs, paint, alpha, rule, blend, env, depth) {
  if (!visible(paint)) return [];
  if (paint.type === "pattern") {
    return [{ t: "group", alpha, blend, clip: [{ subs, rule }], ops: patternOps(paint, g.boundsOf(subs), env, depth) }];
  }
  return [{ t: "fill", subs, paint, alpha, rule, blend }];
}

function styled(subs, style, rule, env, depth) {
  const out = [];
  for (const f of style.fills) out.push(...paintOps(subs, f.paint, f.opacity, rule, f.blend, env, depth));
  for (const s of style.strokes) {
    env.rule = rule;
    out.push(...strokeOps(subs, s, env, depth));
  }
  return out;
}

const rounded = (node, subs) => {
  const r = (node.effects || []).find((e) => e.type === "round" && !e.off);
  return r ? g.roundCorners(subs, r.radius) : subs;
};

// geometry returns the filled outline of a node, used for clipping, live
// booleans, outlining and hit testing.
export function geometry(node, env, depth = 0) {
  if (node.type === "path") return rounded(node, node.subs);
  if (node.type === "text") return textSubs(node, env).subs;
  if (node.type === "image") {
    const q = model.boxCorners([0, 0, node.w, node.h]).map(([x, y]) => g.pt(...g.apply(node.m, x, y)));
    return [{ closed: true, pts: q }];
  }
  if (node.type === "use") {
    const symbol = env.doc.symbols[node.symbol];
    return symbol && depth < 8 ? g.transformSubs(geometry(symbol.node, env, depth + 1), node.m) : [];
  }
  if (node.bool) return env.boolean(node.bool, node.children.filter((c) => !c.hidden).map((c) => ({ subs: geometry(c, env, depth + 1), rule: c.rule || "nonzero" })));
  if (node.clip && node.children.length) return geometry(node.children.at(-1), env, depth + 1);
  return node.children.flatMap((c) => (c.hidden ? [] : geometry(c, env, depth + 1)));
}

// textSubs gives the glyph outlines of a text node in document coordinates.
export function textSubs(node, env) {
  const flow = env.flow?.(node) ?? node.text;
  const out = text.layout(node, flow);
  return { ...out, subs: node.path ? out.subs : g.transformSubs(out.subs, node.m) };
}

function content(node, env, depth, top) {
  if (node.type === "path") return styled(rounded(node, node.subs), node.style, node.rule || "nonzero", env, depth);
  if (node.type === "text") return styled(textSubs(node, env).subs, node.style, "nonzero", env, depth);
  if (node.type === "image") return [{ t: "image", node, m: node.m, alpha: 1 }];
  if (node.type === "use") {
    const symbol = env.doc.symbols[node.symbol];
    if (!symbol || depth > 8) return [];
    const copy = model.clone(symbol.node, true);
    model.transformNode(copy, node.m, true);
    return build(copy, env, depth + 1, false);
  }
  if (node.bool) {
    const s = node.style || model.mainStyle(node);
    return s ? styled(geometry(node, env, depth), s, "nonzero", env, depth) : [];
  }
  const members = node.clip ? node.children.slice(0, -1) : node.children;
  return members.flatMap((c) => build(c, env, depth, top));
}

// build returns the drawing list for one node. With top set, results for
// leaf nodes are remembered in env.cache until the node changes.
export function build(node, env, depth = 0, top = true) {
  if (node.hidden) return [];
  const cache = top && !node.children ? env.cache : null;
  let ops = cache?.get(node);
  if (ops) return ops;
  ops = content(node, env, depth, top);
  const effects = (node.effects || []).filter((e) => e.type !== "round" && !e.off);
  const clip = node.clip && node.children?.length ? [{ subs: geometry(node.children.at(-1), env, depth), rule: node.children.at(-1).rule || "nonzero" }] : undefined;
  const alpha = node.opacity ?? 1, blend = node.blend && node.blend !== "normal" ? node.blend : undefined;
  if (alpha < 1 || blend || effects.length || clip) ops = [{ t: "group", ops, alpha, blend, clip, effects: effects.length ? effects : undefined }];
  cache?.set(node, ops);
  return ops;
}

// flowFor resolves linked text boxes: a box that follows another shows what
// did not fit in the one before it.
export function flowFor(doc) {
  const before = new Map(), byId = new Map();
  model.walk(doc.layers, (n) => {
    if (n.type !== "text") return;
    byId.set(n.id, n);
    if (n.next) before.set(n.next, n.id);
  });
  const done = new Map();
  const of = (node, seen = new Set()) => {
    const from = byId.get(before.get(node.id));
    if (!from || seen.has(node.id)) return node.text;
    seen.add(node.id);
    if (!done.has(node.id)) done.set(node.id, text.layout(from, of(from, seen)).overflow);
    return done.get(node.id);
  };
  return (node) => of(node);
}


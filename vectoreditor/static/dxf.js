// DXF in and out: lines, polylines, circles, arcs and ellipses. No DOM.
// DXF has y pointing up; drawings are flipped on the way through.
import * as g from "./core.js";
import * as model from "./model.js";

export function writeDxf(nodesSubs, height) {
  const out = ["0", "SECTION", "2", "HEADER", "9", "$ACADVER", "1", "AC1009", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES"];
  const n = (v) => String(Math.round(v * 10000) / 10000);
  for (const { subs, layer } of nodesSubs) {
    const name = String(layer || "0").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 31) || "0";
    for (const s of subs) {
      const poly = g.flatten(s, 0.05);
      if (poly.length < 2) continue;
      out.push("0", "POLYLINE", "8", name, "66", "1", "70", s.closed ? "1" : "0");
      for (const [x, y] of s.closed && g.dist(...poly[0], ...poly.at(-1)) < 1e-4 ? poly.slice(0, -1) : poly) {
        out.push("0", "VERTEX", "8", name, "10", n(x), "20", n(height - y));
      }
      out.push("0", "SEQEND");
    }
  }
  out.push("0", "ENDSEC", "0", "EOF");
  return out.join("\n") + "\n";
}

// A polyline vertex with a bulge starts a circular arc to the next one.
function bulged(points, closed) {
  let d = `M${points[0].x} ${-points[0].y}`;
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    if (a.bulge) {
      const chord = g.dist(a.x, a.y, b.x, b.y), theta = 4 * Math.atan(a.bulge);
      const r = Math.abs(chord / (2 * Math.sin(theta / 2)));
      d += `A${r} ${r} 0 ${Math.abs(theta) > Math.PI ? 1 : 0} ${a.bulge > 0 ? 0 : 1} ${b.x} ${-b.y}`;
    } else d += `L${b.x} ${-b.y}`;
  }
  return g.parseD(d + (closed ? "Z" : ""));
}

export function readDxf(text) {
  if (text.length > 20e6) throw new Error("That DXF is too large");
  const lines = text.split(/\r?\n/);
  const entities = [];
  let current = null, inEntities = false;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i], 10), value = lines[i + 1].trim();
    if (code === 0) {
      if (value === "ENDSEC") { inEntities = false; current = null; continue; }
      current = { type: value, codes: [] };
      if (inEntities && entities.length < 50000) entities.push(current);
    } else if (code === 2 && current?.type === "SECTION") inEntities = value === "ENTITIES";
    else current?.codes.push([code, value]);
  }
  if (!entities.length) throw new Error("No drawing was found in that DXF (binary DXF is not supported)");
  const paths = [], skipped = new Set();
  const get = (e, code, fallback = 0) => { const found = e.codes.find((c) => c[0] === code); const v = found ? +found[1] : fallback; return Number.isFinite(v) ? v : fallback; };
  let poly = null;
  for (const e of entities) {
    const add = (subs) => subs.length && paths.push(subs);
    const arcPath = (cx, cy, r, from, to) => {
      const sweep = (((to - from) % 360) + 360) % 360 || 360;
      const at = (deg) => `${cx + r * Math.cos((deg * Math.PI) / 180)} ${-(cy + r * Math.sin((deg * Math.PI) / 180))}`;
      return g.parseD(`M${at(from)}A${r} ${r} 0 0 0 ${at(from + sweep / 2)}A${r} ${r} 0 0 0 ${at(from + sweep)}`);
    };
    if (e.type === "LINE") add(g.line(get(e, 10), -get(e, 20), get(e, 11), -get(e, 21)));
    else if (e.type === "CIRCLE") add(g.ellipse(get(e, 10), -get(e, 20), get(e, 40), get(e, 40)));
    else if (e.type === "ARC") add(arcPath(get(e, 10), get(e, 20), get(e, 40), get(e, 50), get(e, 51)));
    else if (e.type === "ELLIPSE") {
      const mx = get(e, 11), my = get(e, 21), major = Math.hypot(mx, my), angle = (Math.atan2(my, mx) * 180) / Math.PI;
      add(g.transformSubs(g.ellipse(0, 0, major, major * get(e, 40, 1)), g.mul(g.translation(get(e, 10), -get(e, 20)), g.rotation(-angle))));
    } else if (e.type === "LWPOLYLINE") {
      const points = [];
      for (const [code, value] of e.codes) {
        if (code === 10) points.push({ x: +value || 0, y: 0, bulge: 0 });
        else if (code === 20 && points.length) points.at(-1).y = +value || 0;
        else if (code === 42 && points.length) points.at(-1).bulge = +value || 0;
      }
      if (points.length > 1) add(bulged(points, (get(e, 70) & 1) === 1));
    } else if (e.type === "POLYLINE") poly = { points: [], closed: (get(e, 70) & 1) === 1 };
    else if (e.type === "VERTEX" && poly) poly.points.push({ x: get(e, 10), y: get(e, 20), bulge: get(e, 42) });
    else if (e.type === "SEQEND") {
      if (poly?.points.length > 1) add(bulged(poly.points, poly.closed));
      poly = null;
    } else skipped.add(e.type);
  }
  const nodes = paths.map((subs) => model.path(subs, model.style(null, "#14161a", 1)));
  const box = nodes.reduce((b, node) => g.union(b, g.boundsOf(node.subs)), g.emptyBox());
  if (!g.valid(box)) throw new Error("No shapes this editor can read were found in that DXF");
  for (const node of nodes) model.transformNode(node, g.translation(-box[0] + 10, -box[1] + 10));
  return { width: box[2] - box[0] + 20, height: box[3] - box[1] + 20, nodes, dropped: [...skipped].map((s) => s.toLowerCase()) };
}

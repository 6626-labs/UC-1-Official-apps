// Boolean operations, built on Paper.js (the vendored `paper` global).
// Shapes are {subs, rule}.
import * as g from "./core.js";

let scope;
function setup() {
  if (!scope) {
    scope = new paper.PaperScope();
    scope.setup(document.createElement("canvas"));
    scope.settings.insertItems = false;
  }
  return scope;
}

function toPaper(shape) {
  const s = setup();
  s.activate();
  const children = shape.subs.filter((sub) => sub.pts.length > 1).map((sub) => new s.Path({
    segments: sub.pts.map((p) => new s.Segment(new s.Point(p.x, p.y), new s.Point(p.ix - p.x, p.iy - p.y), new s.Point(p.ox - p.x, p.oy - p.y))),
    closed: true,
  }));
  const item = new s.CompoundPath({ children });
  item.fillRule = shape.rule || "nonzero";
  return item;
}

function fromPaper(item) {
  const paths = item.children ? item.children : [item];
  return paths.filter((p) => p.segments.length > 1 && Math.abs(p.area) > 1e-3).map((p) => ({
    closed: true,
    pts: p.segments.map((s) => ({
      x: s.point.x, y: s.point.y,
      ix: s.point.x + s.handleIn.x, iy: s.point.y + s.handleIn.y,
      ox: s.point.x + s.handleOut.x, oy: s.point.y + s.handleOut.y,
    })),
  }));
}

const NAMES = { unite: "unite", subtract: "subtract", intersect: "intersect", exclude: "exclude" };

// combine folds shapes, given bottom first. "subtract" removes everything
// above from the bottom one.
export function combine(op, shapes) {
  if (!shapes.length) return [];
  let out = toPaper(shapes[0]);
  if (shapes.length === 1) out = out.unite(toPaper(shapes[0]), { insert: false });
  for (let i = 1; i < shapes.length; i++) out = out[NAMES[op]](toPaper(shapes[i]), { insert: false });
  return fromPaper(out);
}

// pieces splits an outline into separate shapes, each with its holes.
export function pieces(subs) {
  const rings = subs.map((sub) => ({ sub, poly: g.flatten(sub, 0.5) })).map((r) => ({ ...r, area: Math.abs(g.ringArea(r.poly)) }));
  rings.sort((a, b) => b.area - a.area);
  const out = [];
  rings.forEach((ring, i) => {
    const probe = ring.poly.length > 1 ? [(ring.poly[0][0] + ring.poly[1][0]) / 2, (ring.poly[0][1] + ring.poly[1][1]) / 2] : ring.poly[0];
    const holders = rings.slice(0, i).filter((o) => g.inside([o.poly], ...probe));
    if (holders.length % 2 === 0) out.push((ring.piece = [ring.sub]));
    else {
      const owner = holders.at(-1);
      if (owner.piece) owner.piece.push(ring.sub);
    }
  });
  return out;
}

// divide cuts overlapping shapes into faces; each face says which shape was
// on top there.
export function divide(shapes) {
  let faces = [], covered = null;
  shapes.forEach((shape, from) => {
    const next = [];
    for (const face of faces) {
      const both = combine("intersect", [face, shape]);
      if (!both.length) { next.push(face); continue; }
      next.push({ subs: both, from });
      const rest = combine("subtract", [face, shape]);
      if (rest.length) next.push({ subs: rest, from: face.from });
    }
    const alone = covered ? combine("subtract", [shape, { subs: covered }]) : combine("unite", [shape]);
    if (alone.length) next.push({ subs: alone, from });
    covered = covered ? combine("unite", [{ subs: covered }, shape]) : combine("unite", [shape]);
    faces = next;
  });
  return faces.flatMap((f) => pieces(f.subs).map((subs) => ({ subs, from: f.from })));
}

// trim removes the hidden part of every shape.
export function trim(shapes) {
  return shapes.map((shape, from) => {
    const above = shapes.slice(from + 1);
    return { from, subs: above.length ? combine("subtract", [shape, { subs: combine("unite", above) }]) : combine("unite", [shape]) };
  }).filter((f) => f.subs.length);
}

// knifeCut splits a shape along a drawn line.
export function knifeCut(shape, cut) {
  const blade = g.strokeOutline([cut], { width: 0.02, cap: "square", join: "round" });
  const left = combine("subtract", [shape, { subs: blade }]);
  return pieces(left);
}

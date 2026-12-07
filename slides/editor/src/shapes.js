// Shape geometry: SVG path data for each shape in a w × h box. Names are
// the OOXML preset names, so .pptx import and export map one to one.

const f = (n) => Math.round(n * 100) / 100;
const P = (pts) => "M" + pts.map(([x, y]) => `${f(x)},${f(y)}`).join("L") + "Z";

function star(w, h, n, inner) {
  const pts = [];
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 ? inner : 1;
    const a = (Math.PI * i) / n - Math.PI / 2;
    pts.push([w / 2 + (Math.cos(a) * r * w) / 2, h / 2 + (Math.sin(a) * r * h) / 2]);
  }
  return P(pts);
}

function polygon(w, h, n, rot = -Math.PI / 2) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = rot + (2 * Math.PI * i) / n;
    pts.push([w / 2 + (Math.cos(a) * w) / 2, h / 2 + (Math.sin(a) * h) / 2]);
  }
  return P(pts);
}

function roundRect(w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  if (!r) return P([[0, 0], [w, 0], [w, h], [0, h]]);
  return `M${f(r)},0H${f(w - r)}A${f(r)},${f(r)} 0 0 1 ${f(w)},${f(r)}V${f(h - r)}A${f(r)},${f(r)} 0 0 1 ${f(w - r)},${f(h)}H${f(r)}A${f(r)},${f(r)} 0 0 1 0,${f(h - r)}V${f(r)}A${f(r)},${f(r)} 0 0 1 ${f(r)},0Z`;
}

function ellipse(w, h) {
  return `M0,${f(h / 2)}A${f(w / 2)},${f(h / 2)} 0 1 1 ${f(w)},${f(h / 2)}A${f(w / 2)},${f(h / 2)} 0 1 1 0,${f(h / 2)}Z`;
}

// Callout tails point at (tx, ty), fractions of the box (may be outside).
function tail(adj, w, h) {
  return [w * (adj && adj.tx !== undefined ? adj.tx : 0.2), h * (adj && adj.ty !== undefined ? adj.ty : 1.35)];
}

export function shapePath(kind, w, h, o = {}) {
  const adj = o.adj || {};
  const m = Math.min(w, h);
  switch (kind) {
    case "rect": return P([[0, 0], [w, 0], [w, h], [0, h]]);
    case "roundRect": return roundRect(w, h, o.radius !== undefined ? o.radius : m * 0.16);
    case "ellipse": return ellipse(w, h);
    case "triangle": return P([[w / 2, 0], [w, h], [0, h]]);
    case "rtTriangle": return P([[0, 0], [w, h], [0, h]]);
    case "diamond": return P([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]);
    case "parallelogram": { const d = m * 0.25; return P([[d, 0], [w, 0], [w - d, h], [0, h]]); }
    case "trapezoid": { const d = m * 0.25; return P([[d, 0], [w - d, 0], [w, h], [0, h]]); }
    case "pentagon": return polygon(w, h, 5);
    case "hexagon": return P([[w * 0.25, 0], [w * 0.75, 0], [w, h / 2], [w * 0.75, h], [w * 0.25, h], [0, h / 2]]);
    case "octagon": { const d = m * 0.29; return P([[d, 0], [w - d, 0], [w, d], [w, h - d], [w - d, h], [d, h], [0, h - d], [0, d]]); }
    case "star4": return star(w, h, 4, 0.38);
    case "star5": return star(w, h, 5, 0.42);
    case "star6": return star(w, h, 6, 0.55);
    case "star8": return star(w, h, 8, 0.7);
    case "star12": return star(w, h, 12, 0.75);
    case "rightArrow": { const t = h * 0.25, hl = Math.min(w * 0.45, h * 0.6); return P([[0, t], [w - hl, t], [w - hl, 0], [w, h / 2], [w - hl, h], [w - hl, h - t], [0, h - t]]); }
    case "leftArrow": { const t = h * 0.25, hl = Math.min(w * 0.45, h * 0.6); return P([[w, t], [hl, t], [hl, 0], [0, h / 2], [hl, h], [hl, h - t], [w, h - t]]); }
    case "upArrow": { const t = w * 0.25, hl = Math.min(h * 0.45, w * 0.6); return P([[t, h], [t, hl], [0, hl], [w / 2, 0], [w, hl], [w - t, hl], [w - t, h]]); }
    case "downArrow": { const t = w * 0.25, hl = Math.min(h * 0.45, w * 0.6); return P([[t, 0], [w - t, 0], [w - t, h - hl], [w, h - hl], [w / 2, h], [0, h - hl], [t, h - hl]]); }
    case "leftRightArrow": { const t = h * 0.25, hl = Math.min(w * 0.3, h * 0.6); return P([[0, h / 2], [hl, 0], [hl, t], [w - hl, t], [w - hl, 0], [w, h / 2], [w - hl, h], [w - hl, h - t], [hl, h - t], [hl, h]]); }
    case "chevron": { const d = Math.min(w * 0.4, h * 0.5); return P([[0, 0], [w - d, 0], [w, h / 2], [w - d, h], [0, h], [d, h / 2]]); }
    case "homePlate": { const d = Math.min(w * 0.4, h * 0.5); return P([[0, 0], [w - d, 0], [w, h / 2], [w - d, h], [0, h]]); }
    case "plus": case "mathPlus": { const t = m * 0.3; const x1 = (w - t) / 2, y1 = (h - t) / 2; return P([[x1, 0], [x1 + t, 0], [x1 + t, y1], [w, y1], [w, y1 + t], [x1 + t, y1 + t], [x1 + t, h], [x1, h], [x1, y1 + t], [0, y1 + t], [0, y1], [x1, y1]]); }
    case "heart":
      return `M${f(w / 2)},${f(h * 0.28)}C${f(w * 0.5)},${f(h * 0.05)} ${f(w * 0.08)},${f(-h * 0.05)} ${f(w * 0.02)},${f(h * 0.3)}C${f(-w * 0.03)},${f(h * 0.58)} ${f(w * 0.3)},${f(h * 0.75)} ${f(w / 2)},${f(h)}C${f(w * 0.7)},${f(h * 0.75)} ${f(w * 1.03)},${f(h * 0.58)} ${f(w * 0.98)},${f(h * 0.3)}C${f(w * 0.92)},${f(-h * 0.05)} ${f(w * 0.5)},${f(h * 0.05)} ${f(w / 2)},${f(h * 0.28)}Z`;
    case "lightningBolt": return P([[w * 0.39, 0], [w * 0.72, 0], [w * 0.55, h * 0.36], [w * 0.86, h * 0.36], [w * 0.3, h], [w * 0.44, h * 0.52], [w * 0.14, h * 0.52]]);
    case "cloud": {
      const c = (x, y) => `${f(x * w)},${f(y * h)}`;
      return `M${c(0.2, 0.9)}C${c(0.02, 0.9)} ${c(0, 0.6)} ${c(0.16, 0.55)}C${c(0.08, 0.3)} ${c(0.32, 0.16)} ${c(0.44, 0.28)}C${c(0.5, 0.05)} ${c(0.8, 0.06)} ${c(0.8, 0.3)}C${c(1, 0.3)} ${c(1.02, 0.6)} ${c(0.86, 0.66)}C${c(0.96, 0.86)} ${c(0.76, 0.98)} ${c(0.64, 0.88)}C${c(0.56, 1)} ${c(0.32, 1)} ${c(0.2, 0.9)}Z`;
    }
    case "donut": { const t = m * 0.25; return ellipse(w, h) + `M${f(t)},${f(h / 2)}A${f(w / 2 - t)},${f(h / 2 - t)} 0 1 0 ${f(w - t)},${f(h / 2)}A${f(w / 2 - t)},${f(h / 2 - t)} 0 1 0 ${f(t)},${f(h / 2)}Z`; }
    case "frame": { const t = m * 0.12; return P([[0, 0], [w, 0], [w, h], [0, h]]) + P([[t, t], [t, h - t], [w - t, h - t], [w - t, t]]); }
    case "can": { const ry = Math.min(h * 0.12, w * 0.25); return `M0,${f(ry)}A${f(w / 2)},${f(ry)} 0 0 1 ${f(w)},${f(ry)}V${f(h - ry)}A${f(w / 2)},${f(ry)} 0 0 1 0,${f(h - ry)}Z M0,${f(ry)}A${f(w / 2)},${f(ry)} 0 0 0 ${f(w)},${f(ry)}`; }
    case "snip1Rect": { const d = m * 0.2; return P([[0, 0], [w - d, 0], [w, d], [w, h], [0, h]]); }
    case "flowChartTerminator": return roundRect(w, h, h / 2);
    case "moon": return `M${f(w)},0A${f(w)},${f(h / 2)} 0 0 0 ${f(w)},${f(h)}A${f(w * 0.6)},${f(h / 2)} 0 0 1 ${f(w)},0Z`;
    case "teardrop": return `M${f(w)},0V${f(h / 2)}A${f(w / 2)},${f(h / 2)} 0 1 1 ${f(w / 2)},0Z`;
    case "wedgeRectCallout": {
      const [tx, ty] = tail(adj, w, h);
      return P([[0, 0], [w, 0], [w, h], [w * 0.42, h], [tx, ty], [w * 0.22, h], [0, h]]);
    }
    case "wedgeRoundRectCallout": {
      const [tx, ty] = tail(adj, w, h), r = m * 0.16;
      return `M${f(r)},0H${f(w - r)}A${f(r)},${f(r)} 0 0 1 ${f(w)},${f(r)}V${f(h - r)}A${f(r)},${f(r)} 0 0 1 ${f(w - r)},${f(h)}H${f(w * 0.42)}L${f(tx)},${f(ty)}L${f(w * 0.22)},${f(h)}H${f(r)}A${f(r)},${f(r)} 0 0 1 0,${f(h - r)}V${f(r)}A${f(r)},${f(r)} 0 0 1 ${f(r)},0Z`;
    }
    case "wedgeEllipseCallout": {
      const [tx, ty] = tail(adj, w, h);
      const a1 = Math.PI * 0.62, a2 = Math.PI * 0.78;
      const p = (a) => [w / 2 + (Math.cos(a) * w) / 2, h / 2 + (Math.sin(a) * h) / 2];
      const [x1, y1] = p(a1), [x2, y2] = p(a2);
      return `M${f(x2)},${f(y2)}A${f(w / 2)},${f(h / 2)} 0 1 1 ${f(x1)},${f(y1)}L${f(tx)},${f(ty)}Z`;
    }
    default:
      return P([[0, 0], [w, 0], [w, h], [0, h]]);
  }
}

// The shape library shown in the Shape popover.
export const SHAPE_GROUPS = [
  ["Basic", ["rect", "roundRect", "ellipse", "triangle", "rtTriangle", "diamond", "parallelogram", "trapezoid", "pentagon", "hexagon", "octagon", "snip1Rect", "flowChartTerminator", "can", "donut", "frame"]],
  ["Arrows", ["rightArrow", "leftArrow", "upArrow", "downArrow", "leftRightArrow", "chevron", "homePlate"]],
  ["Stars and symbols", ["star4", "star5", "star6", "star8", "star12", "heart", "lightningBolt", "cloud", "plus", "moon", "teardrop"]],
  ["Callouts", ["wedgeRectCallout", "wedgeRoundRectCallout", "wedgeEllipseCallout"]],
];

export const SHAPE_NAMES = {
  rect: "Rectangle", roundRect: "Rounded rectangle", ellipse: "Oval", triangle: "Triangle", rtTriangle: "Right triangle", diamond: "Diamond",
  parallelogram: "Parallelogram", trapezoid: "Trapezoid", pentagon: "Pentagon", hexagon: "Hexagon", octagon: "Octagon", snip1Rect: "Snipped rectangle",
  flowChartTerminator: "Pill", can: "Cylinder", donut: "Ring", frame: "Frame", rightArrow: "Right arrow", leftArrow: "Left arrow", upArrow: "Up arrow",
  downArrow: "Down arrow", leftRightArrow: "Double arrow", chevron: "Chevron", homePlate: "Pointer", star4: "4-point star", star5: "Star", star6: "6-point star",
  star8: "8-point star", star12: "Burst", heart: "Heart", lightningBolt: "Lightning", cloud: "Cloud", plus: "Plus", moon: "Moon", teardrop: "Teardrop",
  wedgeRectCallout: "Speech box", wedgeRoundRectCallout: "Rounded speech box", wedgeEllipseCallout: "Speech bubble",
};

// clipPath turns a shape into a CSS clip-path (for masking pictures).
export function clipPath(kind, w, h, o) {
  if (!kind || kind === "rect") return "";
  return `path("${shapePath(kind, w, h, o)}")`;
}

// Text area inside a shape, as insets in fractions of w and h.
export function textArea(kind) {
  switch (kind) {
    case "ellipse": case "wedgeEllipseCallout": case "cloud": return [0.15, 0.15, 0.15, 0.15];
    case "triangle": return [0.25, 0.45, 0.25, 0.05];
    case "diamond": return [0.25, 0.25, 0.25, 0.25];
    case "star5": case "star6": case "star4": return [0.3, 0.32, 0.3, 0.25];
    default: return [0, 0, 0, 0];
  }
}

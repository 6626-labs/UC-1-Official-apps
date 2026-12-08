// Geometry: matrices, Bezier paths, shapes, curve fitting and offsets. No DOM.
//
// A path is a list of subpaths {closed, pts}. A point is
// {x, y, ix, iy, ox, oy}: the anchor and its incoming and outgoing handles,
// all absolute. A handle equal to its anchor means "no handle".

export const IDENTITY = [1, 0, 0, 1, 0, 0];
export const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export const mul = (a, b) => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];
export const invert = (m) => {
  const det = m[0] * m[3] - m[1] * m[2] || 1e-12;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
};
export const translation = (dx, dy) => [1, 0, 0, 1, dx, dy];
export const about = (m, cx, cy) => mul(translation(cx, cy), mul(m, translation(-cx, -cy)));
export const scaling = (sx, sy = sx, cx = 0, cy = 0) => about([sx, 0, 0, sy, 0, 0], cx, cy);
export const rotation = (deg, cx = 0, cy = 0) => {
  const r = (deg * Math.PI) / 180;
  return about([Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0], cx, cy);
};
export const shearing = (degX, degY = 0, cx = 0, cy = 0) => about([1, Math.tan((degY * Math.PI) / 180), Math.tan((degX * Math.PI) / 180), 1, 0, 0], cx, cy);
export const meanScale = (m) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;

export const pt = (x, y, ix = x, iy = y, ox = x, oy = y) => ({ x, y, ix, iy, ox, oy });
export const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
export const hasIn = (p) => p.ix !== p.x || p.iy !== p.y;
export const hasOut = (p) => p.ox !== p.x || p.oy !== p.y;

export const mapPoint = (p, fn) => {
  const [x, y] = fn(p.x, p.y), [ix, iy] = fn(p.ix, p.iy), [ox, oy] = fn(p.ox, p.oy);
  return { x, y, ix, iy, ox, oy };
};
export const mapSubs = (subs, fn) => subs.map((s) => ({ closed: s.closed, pts: s.pts.map((p) => mapPoint(p, fn)) }));
export const transformSubs = (subs, m) => mapSubs(subs, (x, y) => apply(m, x, y));
export const copySubs = (subs) => subs.map((s) => ({ closed: s.closed, pts: s.pts.map((p) => ({ ...p })) }));

// segments returns the cubics [x0,y0, x1,y1, x2,y2, x3,y3] of a subpath.
export function segments(sub) {
  const out = [], n = sub.pts.length;
  for (let i = 0; i < (sub.closed ? n : n - 1); i++) {
    const a = sub.pts[i], b = sub.pts[(i + 1) % n];
    out.push([a.x, a.y, a.ox, a.oy, b.ix, b.iy, b.x, b.y]);
  }
  return out;
}
export function cubicAt(c, t) {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t;
  return [a * c[0] + b * c[2] + d * c[4] + e * c[6], a * c[1] + b * c[3] + d * c[5] + e * c[7]];
}
export function splitCubic(c, t) {
  const mix = (a, b) => a + (b - a) * t;
  const x01 = mix(c[0], c[2]), y01 = mix(c[1], c[3]), x12 = mix(c[2], c[4]), y12 = mix(c[3], c[5]);
  const x23 = mix(c[4], c[6]), y23 = mix(c[5], c[7]), xa = mix(x01, x12), ya = mix(y01, y12);
  const xb = mix(x12, x23), yb = mix(y12, y23), x = mix(xa, xb), y = mix(ya, yb);
  return [[c[0], c[1], x01, y01, xa, ya, x, y], [x, y, xb, yb, x23, y23, c[6], c[7]]];
}
const isLine = (c) => c[0] === c[2] && c[1] === c[3] && c[4] === c[6] && c[5] === c[7];

export const emptyBox = () => [Infinity, Infinity, -Infinity, -Infinity];
export const grow = (b, x, y) => { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; return b; };
export const union = (a, b) => (b ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : a);
export const valid = (b) => b && b[0] <= b[2] && b[1] <= b[3];
export const overlaps = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

// boundsOf is the tight box, using the extrema of each curve.
export function boundsOf(subs) {
  const box = emptyBox();
  for (const s of subs) {
    for (const p of s.pts) grow(box, p.x, p.y);
    for (const c of segments(s)) {
      if (isLine(c)) continue;
      for (let axis = 0; axis < 2; axis++) {
        const p0 = c[axis], p1 = c[axis + 2], p2 = c[axis + 4], p3 = c[axis + 6];
        const a = -p0 + 3 * p1 - 3 * p2 + p3, b = 2 * (p0 - 2 * p1 + p2), d = p1 - p0;
        const roots = [];
        if (Math.abs(a) < 1e-9) { if (b) roots.push(-d / b); }
        else {
          const q = b * b - 4 * a * d;
          if (q >= 0) roots.push((-b + Math.sqrt(q)) / (2 * a), (-b - Math.sqrt(q)) / (2 * a));
        }
        for (const t of roots) if (t > 0 && t < 1) grow(box, ...cubicAt(c, t));
      }
    }
  }
  return box;
}

// flatten turns a subpath into a polyline [[x,y],…] within tol.
export function flatten(sub, tol = 0.25) {
  if (!sub.pts.length) return [];
  const out = [[sub.pts[0].x, sub.pts[0].y]];
  const walk = (c, depth) => {
    const dx = c[6] - c[0], dy = c[7] - c[1], len = Math.hypot(dx, dy);
    const off = (x, y) => (len > 1e-9 ? Math.abs((x - c[0]) * dy - (y - c[1]) * dx) / len : Math.hypot(x - c[0], y - c[1]));
    if (depth > 12 || (depth > 0 && off(c[2], c[3]) <= tol && off(c[4], c[5]) <= tol)) { out.push([c[6], c[7]]); return; }
    const [a, b] = splitCubic(c, 0.5);
    walk(a, depth + 1);
    walk(b, depth + 1);
  };
  for (const c of segments(sub)) {
    if (isLine(c)) out.push([c[6], c[7]]);
    else walk(c, 0);
  }
  return out;
}

export function polyLength(line) {
  const at = [0];
  for (let i = 1; i < line.length; i++) at.push(at[i - 1] + dist(...line[i - 1], ...line[i]));
  return at;
}
// along returns the position and tangent angle at distance d on a polyline.
export function along(line, lengths, d) {
  let lo = 0, hi = lengths.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (lengths[mid] <= d) lo = mid; else hi = mid; }
  const a = line[lo], b = line[hi] || a, span = (lengths[hi] - lengths[lo]) || 1, t = (d - lengths[lo]) / span;
  return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, angle: Math.atan2(b[1] - a[1], b[0] - a[0]) };
}

// nearest finds the closest point of a path: {sub, seg, t, x, y, d}.
export function nearest(subs, x, y) {
  let best = { d: Infinity };
  subs.forEach((s, si) => segments(s).forEach((c, seg) => {
    let at = 0, d = Infinity;
    for (let i = 0; i <= 24; i++) {
      const [px, py] = cubicAt(c, i / 24), q = dist(x, y, px, py);
      if (q < d) { d = q; at = i / 24; }
    }
    for (let step = 1 / 48; step > 1e-4; step /= 2) {
      for (const t of [at - step, at + step]) {
        if (t < 0 || t > 1) continue;
        const [px, py] = cubicAt(c, t), q = dist(x, y, px, py);
        if (q < d) { d = q; at = t; }
      }
    }
    if (d < best.d) { const [px, py] = cubicAt(c, at); best = { sub: si, seg, t: at, x: px, y: py, d }; }
  }));
  return best;
}

export function inside(lines, x, y, rule = "nonzero") {
  let wind = 0, cross = 0;
  for (const line of lines) {
    for (let i = 0, j = line.length - 1; i < line.length; j = i++) {
      const a = line[j], b = line[i];
      if ((a[1] > y) !== (b[1] > y) && x < a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) {
        cross++;
        wind += b[1] > a[1] ? 1 : -1;
      }
    }
  }
  return rule === "evenodd" ? cross % 2 === 1 : wind !== 0;
}

// insertPoint splits a segment and returns the new point's index.
export function insertPoint(sub, seg, t) {
  const a = sub.pts[seg], b = sub.pts[(seg + 1) % sub.pts.length];
  const c = [a.x, a.y, a.ox, a.oy, b.ix, b.iy, b.x, b.y];
  if (isLine(c)) {
    const x = c[0] + (c[6] - c[0]) * t, y = c[1] + (c[7] - c[1]) * t;
    sub.pts.splice(seg + 1, 0, pt(x, y));
  } else {
    const [l, r] = splitCubic(c, t);
    a.ox = l[2]; a.oy = l[3];
    b.ix = r[4]; b.iy = r[5];
    sub.pts.splice(seg + 1, 0, { x: l[6], y: l[7], ix: l[4], iy: l[5], ox: r[2], oy: r[3] });
  }
  return seg + 1;
}

export function reverseSub(sub) {
  return { closed: sub.closed, pts: sub.pts.map((p) => ({ x: p.x, y: p.y, ix: p.ox, iy: p.oy, ox: p.ix, oy: p.iy })).reverse() };
}

// smoothPoint gives a point handles along the line joining its neighbours.
export function smoothPoint(sub, i, tension = 1 / 3) {
  const n = sub.pts.length, p = sub.pts[i];
  const a = sub.closed || i > 0 ? sub.pts[(i - 1 + n) % n] : p;
  const b = sub.closed || i < n - 1 ? sub.pts[(i + 1) % n] : p;
  const len = dist(a.x, a.y, b.x, b.y) || 1, ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
  const la = dist(p.x, p.y, a.x, a.y) * tension, lb = dist(p.x, p.y, b.x, b.y) * tension;
  p.ix = p.x - ux * la; p.iy = p.y - uy * la;
  p.ox = p.x + ux * lb; p.oy = p.y + uy * lb;
}
export const cornerPoint = (p) => { p.ix = p.ox = p.x; p.iy = p.oy = p.y; };
export function throughPoints(points, closed) {
  const sub = { closed, pts: points.map((p) => pt(p[0], p[1])) };
  if (points.length > 2) sub.pts.forEach((_, i) => smoothPoint(sub, i));
  if (!closed && sub.pts.length > 2) { cornerPoint(sub.pts[0]); cornerPoint(sub.pts[sub.pts.length - 1]); }
  return sub;
}

// ---- Shapes -------------------------------------------------------------

const K = 0.5522847498307936;

export function rect(x, y, w, h, r = 0) {
  const radii = (Array.isArray(r) ? r : [r, r, r, r]).map((v) => Math.max(0, Math.min(v, w / 2, h / 2)));
  const [a, b, c, d] = radii;
  if (!a && !b && !c && !d) return [{ closed: true, pts: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)] }];
  const pts = [];
  const corner = (rad, cx, cy, from, to) => {
    if (!rad) { pts.push(pt(cx, cy)); return; }
    const p = [cx + from[0] * rad, cy + from[1] * rad], q = [cx + to[0] * rad, cy + to[1] * rad];
    pts.push(pt(p[0], p[1], p[0], p[1], p[0] + (cx - p[0]) * K, p[1] + (cy - p[1]) * K));
    pts.push(pt(q[0], q[1], q[0] + (cx - q[0]) * K, q[1] + (cy - q[1]) * K, q[0], q[1]));
  };
  corner(a, x, y, [0, 1], [1, 0]);
  corner(b, x + w, y, [-1, 0], [0, 1]);
  corner(c, x + w, y + h, [0, -1], [-1, 0]);
  corner(d, x, y + h, [1, 0], [0, -1]);
  return [{ closed: true, pts }];
}

export function ellipse(cx, cy, rx, ry) {
  const kx = rx * K, ky = ry * K;
  return [{ closed: true, pts: [
    pt(cx, cy - ry, cx - kx, cy - ry, cx + kx, cy - ry), pt(cx + rx, cy, cx + rx, cy - ky, cx + rx, cy + ky),
    pt(cx, cy + ry, cx + kx, cy + ry, cx - kx, cy + ry), pt(cx - rx, cy, cx - rx, cy + ky, cx - rx, cy - ky),
  ] }];
}

export function polygon(cx, cy, r, sides, start = -90) {
  const pts = [];
  for (let i = 0; i < sides; i++) {
    const a = ((start + (i * 360) / sides) * Math.PI) / 180;
    pts.push(pt(cx + r * Math.cos(a), cy + r * Math.sin(a)));
  }
  return [{ closed: true, pts }];
}

export function star(cx, cy, r, points, inner = 0.5, start = -90) {
  const pts = [];
  for (let i = 0; i < points * 2; i++) {
    const a = ((start + (i * 180) / points) * Math.PI) / 180, q = i % 2 ? r * inner : r;
    pts.push(pt(cx + q * Math.cos(a), cy + q * Math.sin(a)));
  }
  return [{ closed: true, pts }];
}

export const line = (x1, y1, x2, y2) => [{ closed: false, pts: [pt(x1, y1), pt(x2, y2)] }];

// A quarter ellipse from the first corner to the second.
export const arc = (x1, y1, x2, y2) => [{ closed: false, pts: [
  pt(x1, y1, x1, y1, x1 + (x2 - x1) * K, y1), pt(x2, y2, x2, y2 - (y2 - y1) * K, x2, y2),
] }];

export function spiral(cx, cy, r, turns = 3, decay = 0.8) {
  const pts = [], quarters = Math.max(1, Math.round(turns * 4));
  const at = (i) => r * decay ** (quarters - i);
  for (let i = 0; i <= quarters; i++) {
    const a = (i * Math.PI) / 2, q = at(i), x = cx + q * Math.cos(a), y = cy + q * Math.sin(a);
    const h = q * K, tx = -Math.sin(a), ty = Math.cos(a);
    pts.push(pt(x, y, x - tx * h, y - ty * h, x + tx * h, y + ty * h));
  }
  cornerPoint(pts[0]);
  cornerPoint(pts[pts.length - 1]);
  return [{ closed: false, pts }];
}

export function grid(x, y, w, h, columns, rows) {
  const out = [];
  for (let i = 0; i <= columns; i++) out.push(...line(x + (w * i) / columns, y, x + (w * i) / columns, y + h));
  for (let i = 0; i <= rows; i++) out.push(...line(x, y + (h * i) / rows, x + w, y + (h * i) / rows));
  return out;
}

// roundCorners replaces each sharp corner between straight sides with an arc.
export function roundCorners(subs, radius) {
  return subs.map((s) => {
    const n = s.pts.length, pts = [];
    if (n < 3 || radius <= 0) return s;
    s.pts.forEach((p, i) => {
      const ends = !s.closed && (i === 0 || i === n - 1);
      const a = s.pts[(i - 1 + n) % n], b = s.pts[(i + 1) % n];
      if (ends || hasIn(p) || hasOut(p) || hasOut(a) || hasIn(b)) { pts.push({ ...p }); return; }
      const la = dist(p.x, p.y, a.x, a.y), lb = dist(p.x, p.y, b.x, b.y);
      const r = Math.min(radius, la / 2, lb / 2);
      if (!r) { pts.push({ ...p }); return; }
      const ax = p.x + ((a.x - p.x) / la) * r, ay = p.y + ((a.y - p.y) / la) * r;
      const bx = p.x + ((b.x - p.x) / lb) * r, by = p.y + ((b.y - p.y) / lb) * r;
      pts.push(pt(ax, ay, ax, ay, ax + (p.x - ax) * K, ay + (p.y - ay) * K));
      pts.push(pt(bx, by, bx + (p.x - bx) * K, by + (p.y - by) * K, bx, by));
    });
    return { closed: s.closed, pts };
  });
}

// ---- Path data ----------------------------------------------------------

export function toD(subs, digits = 3) {
  const f = 10 ** digits;
  const n = (v) => String(Math.round(v * f) / f).replace(/^(-?)0\./, "$1.");
  let d = "";
  for (const s of subs) {
    if (!s.pts.length) continue;
    d += `M${n(s.pts[0].x)} ${n(s.pts[0].y)}`;
    const all = segments(s);
    all.forEach((c, i) => {
      const closing = s.closed && i === all.length - 1;
      if (isLine(c)) { if (!closing) d += `L${n(c[6])} ${n(c[7])}`; }
      else d += `C${n(c[2])} ${n(c[3])} ${n(c[4])} ${n(c[5])} ${n(c[6])} ${n(c[7])}`;
    });
    if (s.closed) d += "Z";
  }
  return d;
}

// An SVG elliptical arc as cubics, following the SVG implementation notes.
function arcToCubics(x0, y0, rx, ry, deg, large, sweep, x, y) {
  if (!rx || !ry) return [[x0, y0, x, y, x, y]];
  const phi = (deg * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (x0 - x) / 2, dy = (y0 - y) / 2;
  const px = cos * dx + sin * dy, py = -sin * dx + cos * dy;
  rx = Math.abs(rx); ry = Math.abs(ry);
  const scale = Math.sqrt((px * px) / (rx * rx) + (py * py) / (ry * ry));
  if (scale > 1) { rx *= scale; ry *= scale; }
  const num = rx * rx * ry * ry - rx * rx * py * py - ry * ry * px * px;
  const den = rx * rx * py * py + ry * ry * px * px;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / (den || 1)));
  const cx1 = (k * rx * py) / ry, cy1 = (-k * ry * px) / rx;
  const cx = cos * cx1 - sin * cy1 + (x0 + x) / 2, cy = sin * cx1 + cos * cy1 + (y0 + y) / 2;
  const a0 = Math.atan2((py - cy1) / ry, (px - cx1) / rx);
  let da = Math.atan2((-py - cy1) / ry, (-px - cx1) / rx) - a0;
  if (!sweep && da > 0) da -= 2 * Math.PI;
  if (sweep && da < 0) da += 2 * Math.PI;
  const count = Math.max(1, Math.ceil(Math.abs(da) / (Math.PI / 2) - 1e-6)), step = da / count;
  const t = (4 / 3) * Math.tan(step / 4);
  const at = (a) => [cx + rx * Math.cos(a) * cos - ry * Math.sin(a) * sin, cy + rx * Math.cos(a) * sin + ry * Math.sin(a) * cos];
  const dv = (a) => [-rx * Math.sin(a) * cos - ry * Math.cos(a) * sin, -rx * Math.sin(a) * sin + ry * Math.cos(a) * cos];
  const out = [];
  for (let i = 0; i < count; i++) {
    const a = a0 + i * step, b = a + step, p = at(a), q = at(b), u = dv(a), v = dv(b);
    out.push([p[0] + t * u[0], p[1] + t * u[1], q[0] - t * v[0], q[1] - t * v[1], q[0], q[1]]);
  }
  return out;
}

export function parseD(d, maxPoints = 200000) {
  const tokens = String(d);
  let at = 0, count = 0;
  const skip = () => { while (at < tokens.length && " ,\t\r\n".includes(tokens[at])) at++; };
  const number = /[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/y;
  const num = () => {
    skip();
    number.lastIndex = at;
    const m = number.exec(tokens);
    if (!m) throw new Error("bad path");
    at = number.lastIndex;
    const v = +m[0];
    if (!Number.isFinite(v) || Math.abs(v) > 1e9) throw new Error("bad path");
    return v;
  };
  const flag = () => { skip(); const c = tokens[at++]; if (c !== "0" && c !== "1") throw new Error("bad path"); return +c; };
  const subs = [];
  let sub = null, cmd = "", x = 0, y = 0, sx = 0, sy = 0, cubic = null, quad = null;
  const start = () => { if (!sub) { sub = { closed: false, pts: [pt(x, y)] }; subs.push(sub); } };
  const curve = (x1, y1, x2, y2, ex, ey) => {
    start();
    const last = sub.pts[sub.pts.length - 1];
    last.ox = x1; last.oy = y1;
    sub.pts.push(pt(ex, ey, x2, y2));
    x = ex; y = ey;
  };
  const to = (ex, ey) => { start(); sub.pts.push(pt(ex, ey)); x = ex; y = ey; };
  try {
    for (;;) {
      skip();
      if (at >= tokens.length || ++count > maxPoints) break;
      if (/[a-zA-Z]/.test(tokens[at])) cmd = tokens[at++];
      else if (!cmd || cmd === "z" || cmd === "Z") break;
      const rel = cmd >= "a", ox = rel ? x : 0, oy = rel ? y : 0, up = cmd.toUpperCase();
      let nextCubic = null, nextQuad = null;
      if (up === "M") {
        x = num() + ox; y = num() + oy; sx = x; sy = y;
        sub = { closed: false, pts: [pt(x, y)] };
        subs.push(sub);
        cmd = rel ? "l" : "L";
      } else if (up === "L") to(num() + ox, num() + oy);
      else if (up === "H") to(num() + ox, y);
      else if (up === "V") to(x, num() + oy);
      else if (up === "C" || up === "S") {
        let x1, y1;
        if (up === "C") { x1 = num() + ox; y1 = num() + oy; }
        else [x1, y1] = cubic ? [2 * x - cubic[0], 2 * y - cubic[1]] : [x, y];
        const x2 = num() + ox, y2 = num() + oy;
        curve(x1, y1, x2, y2, num() + ox, num() + oy);
        nextCubic = [x2, y2];
      } else if (up === "Q" || up === "T") {
        let qx, qy;
        if (up === "Q") { qx = num() + ox; qy = num() + oy; }
        else [qx, qy] = quad ? [2 * x - quad[0], 2 * y - quad[1]] : [x, y];
        const ex = num() + ox, ey = num() + oy;
        curve(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey);
        nextQuad = [qx, qy];
      } else if (up === "A") {
        const rx = num(), ry = num(), rot = num(), large = flag(), sweep = flag(), ex = num() + ox, ey = num() + oy;
        if (ex !== x || ey !== y) {
          for (const c of arcToCubics(x, y, rx, ry, rot, large, sweep, ex, ey)) curve(...c);
          x = ex; y = ey;
        }
      } else if (up === "Z") {
        if (sub) closeSub(sub);
        sub = null; x = sx; y = sy;
      } else break;
      cubic = nextCubic;
      quad = nextQuad;
    }
  } catch { /* keep what was read before the error, as SVG viewers do */ }
  return subs.filter((s) => s.pts.length > 1);
}

// closeSub closes a subpath, folding a repeated end point into the first.
export function closeSub(sub) {
  const a = sub.pts[0], b = sub.pts[sub.pts.length - 1];
  if (sub.pts.length > 1 && dist(a.x, a.y, b.x, b.y) < 1e-6) {
    a.ix = b.ix; a.iy = b.iy;
    sub.pts.pop();
  }
  sub.closed = true;
}

// ---- Curve fitting (Schneider, Graphics Gems 1990) ----------------------

const norm = (x, y) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; };

function fitRun(points, t1, t2, error, out, depth) {
  const first = points[0], last = points[points.length - 1];
  const third = dist(...first, ...last) / 3;
  const fallback = () => [...first, first[0] + t1[0] * third, first[1] + t1[1] * third, last[0] + t2[0] * third, last[1] + t2[1] * third, ...last];
  if (points.length === 2) { out.push(fallback()); return; }
  const lengths = polyLength(points), total = lengths[lengths.length - 1] || 1;
  let u = lengths.map((l) => l / total);
  const generate = () => {
    let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
    for (let i = 0; i < points.length; i++) {
      const t = u[i], s = 1 - t, b1 = 3 * s * s * t, b2 = 3 * s * t * t, b0 = s * s * s + b1, b3 = t * t * t + b2;
      const a1 = [t1[0] * b1, t1[1] * b1], a2 = [t2[0] * b2, t2[1] * b2];
      c00 += a1[0] * a1[0] + a1[1] * a1[1];
      c01 += a1[0] * a2[0] + a1[1] * a2[1];
      c11 += a2[0] * a2[0] + a2[1] * a2[1];
      const dx = points[i][0] - first[0] * b0 - last[0] * b3, dy = points[i][1] - first[1] * b0 - last[1] * b3;
      x0 += a1[0] * dx + a1[1] * dy;
      x1 += a2[0] * dx + a2[1] * dy;
    }
    const det = c00 * c11 - c01 * c01;
    let al = det ? (x0 * c11 - x1 * c01) / det : 0, ar = det ? (c00 * x1 - c01 * x0) / det : 0;
    if (al < 1e-6 || ar < 1e-6 || al > total * 2 || ar > total * 2) return fallback();
    return [...first, first[0] + t1[0] * al, first[1] + t1[1] * al, last[0] + t2[0] * ar, last[1] + t2[1] * ar, ...last];
  };
  const worst = (c) => {
    let max = 0, split = points.length >> 1;
    for (let i = 1; i < points.length - 1; i++) {
      const [x, y] = cubicAt(c, u[i]), d = (x - points[i][0]) ** 2 + (y - points[i][1]) ** 2;
      if (d > max) { max = d; split = i; }
    }
    return [max, split];
  };
  let c = generate(), [max, split] = worst(c);
  for (let i = 0; i < 4 && max > error * error && max < error * error * 16; i++) {
    u = u.map((t, k) => {
      const p = cubicAt(c, t), s = 1 - t;
      const d1 = [0, 1].map((a) => 3 * (s * s * (c[a + 2] - c[a]) + 2 * s * t * (c[a + 4] - c[a + 2]) + t * t * (c[a + 6] - c[a + 4])));
      const d2 = [0, 1].map((a) => 6 * (s * (c[a + 4] - 2 * c[a + 2] + c[a]) + t * (c[a + 6] - 2 * c[a + 4] + c[a + 2])));
      const num = (p[0] - points[k][0]) * d1[0] + (p[1] - points[k][1]) * d1[1];
      const den = d1[0] ** 2 + d1[1] ** 2 + (p[0] - points[k][0]) * d2[0] + (p[1] - points[k][1]) * d2[1];
      return den ? Math.max(0, Math.min(1, t - num / den)) : t;
    });
    c = generate();
    [max, split] = worst(c);
  }
  if (max <= error * error || depth > 30) { out.push(c); return; }
  const mid = norm(points[split - 1][0] - points[split + 1][0], points[split - 1][1] - points[split + 1][1]);
  fitRun(points.slice(0, split + 1), t1, mid, error, out, depth + 1);
  fitRun(points.slice(split), [-mid[0], -mid[1]], t2, error, out, depth + 1);
}

// fit turns a polyline into a smooth subpath, keeping corners sharper than
// cornerAngle degrees.
// reach is how many points each side are used to measure a corner.
export function fit(input, error = 2, closed = false, cornerAngle = 60, reach = 1) {
  const points = input.filter((p, i) => !i || dist(...p, ...input[i - 1]) > 1e-3);
  if (closed && points.length > 2 && dist(...points[0], ...points[points.length - 1]) < 1e-3) points.pop();
  if (points.length < 3) return { closed, pts: points.map((p) => pt(p[0], p[1])) };
  const n = points.length, limit = Math.cos((cornerAngle * Math.PI) / 180);
  const k = Math.max(1, Math.min(reach, Math.floor(n / 8)));
  const sharpness = (i) => {
    if (!closed && (i < k || i >= n - k)) return 1;
    const a = points[(i - k + n) % n], p = points[i], b = points[(i + k) % n];
    const u = norm(p[0] - a[0], p[1] - a[1]), v = norm(b[0] - p[0], b[1] - p[1]);
    return u[0] * v[0] + u[1] * v[1];
  };
  const turns = points.map((_, i) => sharpness(i));
  const corners = [];
  for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) {
    // Only the sharpest point of a neighbourhood counts as the corner.
    let sharpest = turns[i] < limit;
    for (let d = 1; d <= (k > 1 ? k : 0) && sharpest; d++) sharpest = turns[i] <= turns[(i + d) % n] && turns[i] < turns[(i - d + n) % n];
    if (sharpest) corners.push(i);
  }
  const smoothClosed = closed && !corners.length;
  let ring = points, cuts;
  if (closed) {
    const from = corners[0] ?? 0;
    ring = [...points.slice(from), ...points.slice(0, from), points[from]];
    cuts = [0, ...corners.slice(1).map((c) => c - from), n];
  } else cuts = [0, ...corners, n - 1];
  const cubics = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const run = ring.slice(cuts[k], cuts[k + 1] + 1), m = run.length - 1;
    if (m < 1) continue;
    let t1 = norm(run[1][0] - run[0][0], run[1][1] - run[0][1]);
    let t2 = norm(run[m - 1][0] - run[m][0], run[m - 1][1] - run[m][1]);
    if (smoothClosed && cuts.length === 2) {
      t1 = norm(run[1][0] - run[m - 1][0], run[1][1] - run[m - 1][1]);
      t2 = [-t1[0], -t1[1]];
    }
    fitRun(run, t1, t2, error, cubics, 0);
  }
  const pts = [pt(cubics[0][0], cubics[0][1])];
  for (const c of cubics) {
    const last = pts[pts.length - 1];
    last.ox = c[2]; last.oy = c[3];
    pts.push(pt(c[6], c[7], c[4], c[5]));
  }
  const sub = { closed: false, pts };
  if (closed) closeSub(sub);
  return sub;
}

export const simplify = (subs, error) => subs.map((s) => fit(flatten(s, Math.min(0.2, error / 4)), error, s.closed, 45));

// ---- Offsets and stroke outlines ----------------------------------------

function segmentDistance(px, py, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l)) : 0;
  return Math.hypot(px - a[0] - dx * t, py - a[1] - dy * t);
}

// side offsets a polyline to the left by widthAt(distance, angle), with
// round or miter joins on the outer side of each turn.
function side(poly, closed, widthAt, join, miterLimit) {
  const lengths = polyLength(closed ? [...poly, poly[0]] : poly);
  const n = poly.length, count = closed ? n : n - 1, out = [];
  for (let i = 0; i < count; i++) {
    const a = poly[i], b = poly[(i + 1) % n], angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const nx = Math.sin(angle), ny = -Math.cos(angle);
    const wa = widthAt(lengths[i], angle), wb = widthAt(lengths[i + 1], angle);
    const p = [a[0] + nx * wa, a[1] + ny * wa], q = [b[0] + nx * wb, b[1] + ny * wb];
    if (i > 0 || closed) {
      const prev = poly[(i - 1 + n) % n], before = Math.atan2(a[1] - prev[1], a[0] - prev[0]);
      let turn = angle - before;
      turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      if (turn * wa > 1e-9 && Math.abs(turn) > 0.02) {
        const half = Math.cos(turn / 2);
        if (join === "miter" && half > 0 && 1 / half <= miterLimit) {
          const mid = before + turn / 2;
          out.push([a[0] + (Math.sin(mid) * wa) / half, a[1] - (Math.cos(mid) * wa) / half]);
        } else if (join !== "bevel") {
          const steps = Math.ceil(Math.abs(turn) / 0.25);
          for (let k = 1; k < steps; k++) {
            const m = before + (turn * k) / steps;
            out.push([a[0] + Math.sin(m) * wa, a[1] - Math.cos(m) * wa]);
          }
        }
      }
    }
    out.push(p, q);
  }
  return out;
}

const clean = (ring) => ring.filter((p, i) => !i || dist(...p, ...ring[i - 1]) > 0.02);

// splitCrossings adds a vertex wherever two edges of a ring cross.
function splitCrossings(ring) {
  const n = ring.length, cuts = ring.map(() => []);
  const edges = ring.map((a, i) => {
    const b = ring[(i + 1) % n];
    return { i, a, b, lo: Math.min(a[0], b[0]), hi: Math.max(a[0], b[0]) };
  }).sort((p, q) => p.lo - q.lo);
  for (let x = 0; x < edges.length; x++) {
    const e = edges[x];
    for (let y = x + 1; y < edges.length && edges[y].lo <= e.hi; y++) {
      const f = edges[y];
      const rx = e.b[0] - e.a[0], ry = e.b[1] - e.a[1], sx = f.b[0] - f.a[0], sy = f.b[1] - f.a[1];
      const den = rx * sy - ry * sx;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((f.a[0] - e.a[0]) * sy - (f.a[1] - e.a[1]) * sx) / den, u = ((f.a[0] - e.a[0]) * ry - (f.a[1] - e.a[1]) * rx) / den;
      if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) continue;
      const point = [e.a[0] + rx * t, e.a[1] + ry * t];
      if (t > 1e-6 && t < 1 - 1e-6) cuts[e.i].push([t, point]);
      if (u > 1e-6 && u < 1 - 1e-6) cuts[f.i].push([u, point]);
    }
  }
  return ring.flatMap((a, i) => [a, ...cuts[i].sort((p, q) => p[0] - q[0]).map((c) => c[1])]);
}

// offsetRings offsets a closed polyline. Where the offset folds over itself,
// the pieces closer to the source than the offset are dropped and what is
// left is joined into rings.
function offsetRings(poly, d, join, miterLimit) {
  const ring = splitCrossings(clean(side(poly, true, () => d, join, miterLimit)));
  // Round joins are drawn as chords, which sit slightly inside the arc.
  const want = Math.abs(d) * Math.cos(0.13) - 0.02;
  const key = (p) => Math.round(p[0] * 200) + "," + Math.round(p[1] * 200);
  const from = new Map(), kept = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    if (key(a) === key(b)) continue;
    const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2;
    let near = false;
    for (let k = 0; k < poly.length && !near; k++) near = segmentDistance(x, y, poly[k], poly[(k + 1) % poly.length]) < want;
    if (near) continue;
    const edge = { a, b, used: false };
    kept.push(edge);
    (from.get(key(a)) || from.set(key(a), []).get(key(a))).push(edge);
  }
  const rings = [];
  for (const start of kept) {
    if (start.used) continue;
    const out = [];
    for (let edge = start; edge && !edge.used; edge = from.get(key(edge.b))?.find((e) => !e.used)) {
      edge.used = true;
      out.push(edge.a);
    }
    if (out.length > 2 && Math.abs(ringArea(out)) > 0.5) rings.push(out);
  }
  return rings;
}

// smoothSide offsets along the normal at each vertex, so a width that depends
// on the direction changes gradually.
function smoothSide(poly, closed, widthAt) {
  const lengths = polyLength(closed ? [...poly, poly[0]] : poly), n = poly.length;
  const out = poly.map((p, i) => {
    const a = poly[closed ? (i - 1 + n) % n : Math.max(0, i - 1)], b = poly[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]), w = widthAt(lengths[i], angle);
    return [p[0] + Math.sin(angle) * w, p[1] - Math.cos(angle) * w];
  });
  if (closed) out.push(out[0]);
  return out;
}

export function ringArea(poly) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  return a / 2;
}

const openPoly = (sub, tol) => {
  const poly = clean(flatten(sub, tol));
  if (sub.closed && poly.length > 2 && dist(...poly[0], ...poly[poly.length - 1]) < 0.02) poly.pop();
  return poly;
};

// offsetSubs moves a closed outline out (d > 0) or in (d < 0).
export function offsetSubs(subs, d, join = "round", miterLimit = 10) {
  const out = [];
  for (const sub of subs) {
    const poly = openPoly(sub, 0.1);
    if (poly.length < 2) continue;
    if (!sub.closed) {
      out.push(...strokeOutline([sub], { width: Math.abs(d) * 2, cap: "round", join }));
      continue;
    }
    // Positive d must grow the shape whichever way it winds.
    const turn = Math.sign(ringArea(poly) || 1);
    for (const ring of offsetRings(poly, d * turn, join, miterLimit)) {
      if (Math.sign(ringArea(ring)) === turn) out.push(fit(ring, 0.15, true, 25));
    }
  }
  return out;
}

// widthProfile turns stops [[position 0..1, factor]] into a function.
export function profileAt(stops, t) {
  if (!stops?.length) return 1;
  if (t <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [a, va] = stops[i - 1], [b, vb] = stops[i];
    if (t <= b) return va + (vb - va) * ((t - a) / ((b - a) || 1));
  }
  return stops[stops.length - 1][1];
}

// strokeOutline returns the area a stroke covers, to be filled nonzero.
// options: width, cap, join, miter, profile (stops), brush (calligraphic).
export function strokeOutline(subs, options) {
  const { width, cap = "butt", join = "miter", miter = 10, profile, brush } = options;
  const out = [];
  for (const sub of subs) {
    // A width that follows the direction needs the curve very finely cut.
    const poly = openPoly(sub, brush ? 0.004 : 0.1);
    if (poly.length < 2) continue;
    const closed = sub.closed && poly.length > 2;
    const total = polyLength(closed ? [...poly, poly[0]] : poly).at(-1) || 1;
    const varying = profile || brush;
    // A varying width needs points along straight runs too.
    let dense = poly;
    if (varying) {
      dense = [];
      const count = closed ? poly.length : poly.length - 1, step = Math.max(1, total / 400);
      for (let i = 0; i < count; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length], parts = Math.max(1, Math.ceil(dist(...a, ...b) / step));
        for (let k = 0; k < parts; k++) dense.push([a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts]);
      }
      if (!closed) dense.push(poly[poly.length - 1]);
    }
    const half = (at, angle) => {
      let w = (width / 2) * profileAt(profile, at / total);
      if (brush) {
        const a = angle - (brush.angle * Math.PI) / 180;
        w *= Math.max(brush.roundness, Math.abs(Math.sin(a)));
      }
      return w;
    };
    const edge = (points, widthAt) => (varying ? smoothSide(points, closed, widthAt) : side(points, closed, widthAt, join, miter));
    const left = edge(dense, half);
    const back = [...dense].reverse();
    const rightHalf = (at, angle) => half(total - at, angle + Math.PI);
    if (closed && !varying) {
      const turn = Math.sign(ringArea(poly) || 1), r = width / 2;
      for (const ring of offsetRings(poly, r * turn, join, miter)) if (Math.sign(ringArea(ring)) === turn) out.push(polySub(ring));
      for (const ring of offsetRings(poly, -r * turn, join, miter)) if (Math.sign(ringArea(ring)) === turn) out.push(polySub(ring.reverse()));
      continue;
    }
    const right = edge(back, rightHalf);
    if (closed) { out.push(polySub(clean(left)), polySub(clean(right))); continue; }
    const capAt = (centre, from, w) => {
      if (cap === "butt" || w <= 0) return [];
      const a = Math.atan2(from[1] - centre[1], from[0] - centre[0]);
      if (cap === "square") {
        const dx = Math.cos(a + Math.PI / 2) * w, dy = Math.sin(a + Math.PI / 2) * w;
        return [[from[0] + dx, from[1] + dy], [centre[0] - Math.cos(a) * w + dx, centre[1] - Math.sin(a) * w + dy]];
      }
      return Array.from({ length: 11 }, (_, k) => {
        const t = a + ((k + 1) * Math.PI) / 12;
        return [centre[0] + Math.cos(t) * w, centre[1] + Math.sin(t) * w];
      });
    };
    const end = left[left.length - 1], tip = dense[dense.length - 1], start = right[right.length - 1], tail = dense[0];
    out.push(polySub(clean([...left, ...capAt(tip, end, dist(...tip, ...end)), ...right, ...capAt(tail, start, dist(...tail, ...start))])));
  }
  return out;
}

export const polySub = (poly, closed = true) => ({ closed, pts: poly.map((p) => pt(p[0], p[1])) });

// dashPoly cuts a polyline by a dash pattern, for writers that have none.
export function dashSubs(subs, pattern, offset = 0) {
  const total = pattern.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return subs;
  const out = [];
  for (const sub of subs) {
    const poly = flatten(sub, 0.1);
    if (sub.closed) poly.push(poly[0]);
    const lengths = polyLength(poly), end = lengths.at(-1);
    let at = -(((offset % total) + total) % total), i = 0;
    while (at < end && out.length < 5000) {
      const len = pattern[i % pattern.length], on = i % 2 === 0, a = Math.max(0, at), b = Math.min(end, at + len);
      if (on && b > a) {
        const piece = [along(poly, lengths, a)].map((p) => [p.x, p.y]);
        for (let k = 0; k < poly.length; k++) if (lengths[k] > a && lengths[k] < b) piece.push(poly[k]);
        const q = along(poly, lengths, b);
        piece.push([q.x, q.y]);
        out.push(polySub(piece, false));
      }
      at += len;
      i++;
    }
  }
  return out;
}

// homography maps the unit square of box onto four corners (clockwise from
// the top left), for free and perspective distortion.
export function homography(box, quad) {
  const [x0, y0] = quad[0], [x1, y1] = quad[1], [x2, y2] = quad[2], [x3, y3] = quad[3];
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  const det = dx1 * dy2 - dx2 * dy1 || 1e-9;
  const g = (dx3 * dy2 - dx2 * dy3) / det, h = (dx1 * dy3 - dx3 * dy1) / det;
  const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, d = y1 - y0 + g * y1, e = y3 - y0 + h * y3;
  const w = box[2] - box[0] || 1, t = box[3] - box[1] || 1;
  return (x, y) => {
    const u = (x - box[0]) / w, v = (y - box[1]) / t, k = g * u + h * v + 1 || 1e-9;
    return [(a * u + b * v + x0) / k, (d * u + e * v + y0) / k];
  };
}

export const WARPS = ["arc", "arch", "bulge", "flag", "wave", "fish", "rise", "twist"];
export function warp(box, style, amount) {
  const w = box[2] - box[0] || 1, h = box[3] - box[1] || 1, cx = box[0] + w / 2, cy = box[1] + h / 2;
  const k = amount / 100;
  return (x, y) => {
    const u = (x - cx) / (w / 2), v = (y - cy) / (h / 2);
    if (style === "arc") return [x + u * v * k * w * -0.15, y - (1 - u * u) * k * h * 0.5];
    if (style === "arch") return [x, y - (1 - u * u) * k * h * 0.5];
    if (style === "bulge") return [x, y + v * (1 - u * u) * k * h * 0.5];
    if (style === "flag") return [x, y + Math.sin(u * Math.PI) * k * h * 0.4];
    if (style === "wave") return [x, y + Math.sin(u * Math.PI + v) * k * h * 0.25];
    if (style === "fish") return [x, y + v * Math.sin(u * Math.PI) * k * h * 0.4];
    if (style === "rise") return [x, y - u * k * h * 0.5];
    const r = Math.hypot(u, v), a = Math.max(0, 1 - r / Math.SQRT2) * k * Math.PI;
    const dx = x - cx, dy = y - cy;
    return [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)];
  };
}

// distort applies a non-affine mapping after adding points, so curves follow.
export function distort(subs, fn, pieces = 4) {
  const dense = copySubs(subs);
  for (const s of dense) {
    for (let i = (s.closed ? s.pts.length : s.pts.length - 1) - 1; i >= 0; i--) {
      for (let k = pieces; k > 1; k--) insertPoint(s, i, 1 - 1 / k);
    }
    for (const [i, p] of s.pts.entries()) {
      // Straight sides get handles on the line, so they can bend.
      const next = s.pts[(i + 1) % s.pts.length];
      if ((s.closed || i < s.pts.length - 1) && !hasOut(p) && !hasIn(next)) {
        p.ox = p.x + (next.x - p.x) / 3; p.oy = p.y + (next.y - p.y) / 3;
        next.ix = next.x - (next.x - p.x) / 3; next.iy = next.y - (next.y - p.y) / 3;
      }
    }
  }
  return mapSubs(dense, fn);
}

// The tools. Each may have down(ed, p) returning {move, up}, hover, double,
// overlay, enter, escape, undo and leave.
import * as g from "./core.js";
import * as model from "./model.js";
import * as ir from "./ir.js";
import * as boolean from "./boolean.js";
import * as text from "./text.js";
import { el, button, toast } from "./ui.js";
import { num, choose, check, field } from "./forms.js";
import { dialog } from "./dialog.js";

const near = (ed, ax, ay, bx, by, pixels = 7) => g.dist(ax, ay, bx, by) * ed.zoom <= pixels;
const boxFrom = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
const insideBox = (inner, outer) => inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
const newStyle = (ed, open = false) => {
  const s = model.copyStyle(ed.style);
  if (open) {
    for (const f of s.fills) f.paint = null;
    if (!s.strokes.some((x) => x.paint)) s.strokes[0] = model.strokeOf(model.solid("#14161a"), 1);
  }
  return s;
};

// editable lists the paths under a node.
const pathsIn = (nodes) => nodes.flatMap(model.leaves).filter((n) => n.type === "path");

function marquee(ed, p, done) {
  const from = [p.x, p.y];
  let to = from;
  ed.overlay = () => {
    const b = boxFrom(from, to);
    ed.pathOutline(g.rect(b[0], b[1], b[2] - b[0], b[3] - b[1]));
  };
  return {
    move: (q) => { to = [q.x, q.y]; },
    up: (q) => { ed.overlay = null; done(boxFrom(from, [q.x, q.y]), q); },
  };
}

// ---- Selection and transforms --------------------------------------------

const HANDLES = [[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5]];
const handleAt = (b, [u, v]) => [b[0] + (b[2] - b[0]) * u, b[1] + (b[3] - b[1]) * v];

function handleUnder(ed, p, box) {
  for (const [i, h] of HANDLES.entries()) if (near(ed, p.x, p.y, ...handleAt(box, h), 8)) return { kind: "scale", i };
  for (const [i, h] of HANDLES.entries()) {
    if (i % 2) continue;
    const [x, y] = handleAt(box, h);
    const outside = p.x < box[0] || p.x > box[2] || p.y < box[1] || p.y > box[3];
    if (outside && near(ed, p.x, p.y, x, y, 24)) return { kind: "rotate", i };
  }
  return null;
}

// transforming applies a changing matrix to a copy of the original nodes.
function transforming(ed, nodes) {
  const originals = nodes.map((n) => structuredClone(n));
  return (matrixOrMap) => {
    nodes.forEach((n, i) => {
      for (const key of Object.keys(n)) delete n[key];
      Object.assign(n, structuredClone(originals[i]));
      if (typeof matrixOrMap === "function") model.mapNode(n, matrixOrMap, ed.doc, ed.env);
      else model.transformNode(n, matrixOrMap, !!ed.settings.scaleStrokes);
    });
    ed.touch(nodes);
  };
}

function scaleGesture(ed, handle, box) {
  const nodes = ed.selected(), update = transforming(ed, nodes);
  const [u, v] = HANDLES[handle];
  const targets = ed.snapTargets(ed.sel);
  let matrix = null;
  return {
    move: (p) => {
      let [x, y] = ed.snap(p.x, p.y, targets);
      if (p.ctrl && handle % 2 === 0) {
        // Free distortion by one corner; with Shift, in perspective.
        const quad = model.boxCorners(box);
        const corner = handle / 2;
        if (p.shift) {
          const other = corner ^ 1;
          const dx = x - quad[corner][0];
          quad[other] = [quad[other][0] - dx, quad[other][1]];
        }
        quad[corner] = [x, y];
        update(g.homography(box, quad));
        matrix = "distort";
        return;
      }
      const anchor = p.alt ? [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2] : handleAt(box, [1 - u, 1 - v]);
      const from = handleAt(box, [u, v]);
      let sx = u === 0.5 ? 1 : (x - anchor[0]) / (from[0] - anchor[0] || 1);
      let sy = v === 0.5 ? 1 : (y - anchor[1]) / (from[1] - anchor[1] || 1);
      if (p.shift) {
        const k = u === 0.5 ? sy : v === 0.5 ? sx : Math.abs(sx) > Math.abs(sy) ? sx : sy;
        sx = u === 0.5 ? Math.abs(k) : Math.sign(sx || 1) * Math.abs(k);
        sy = v === 0.5 ? Math.abs(k) : Math.sign(sy || 1) * Math.abs(k);
      }
      matrix = g.scaling(sx || 0.001, sy || 0.001, ...anchor);
      update(matrix);
    },
    up: () => { if (matrix) { if (matrix !== "distort") ed.lastTransform = { matrix, copy: false }; ed.commit(matrix === "distort" ? "Distort" : "Scale"); } },
  };
}

function rotateGesture(ed, p, box) {
  const update = transforming(ed, ed.selected());
  const c = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const start = Math.atan2(p.y - c[1], p.x - c[0]);
  let angle = 0;
  return {
    move: (q) => {
      angle = ((Math.atan2(q.y - c[1], q.x - c[0]) - start) * 180) / Math.PI;
      if (q.shift) angle = Math.round(angle / 15) * 15;
      update(g.rotation(angle, ...c));
      ed.overlay = () => ed.label(q.x, q.y, Math.round(angle * 10) / 10 + "°");
    },
    up: () => {
      ed.overlay = null;
      if (angle) { ed.lastTransform = { matrix: g.rotation(angle, ...c), copy: false }; ed.commit("Rotate"); }
    },
  };
}

function moveGesture(ed, p) {
  let nodes = ed.selected(), originals = null, box = null, targets = null, moved = null;
  return {
    move: (q) => {
      if (!originals) {
        if (g.dist(p.sx, p.sy, q.sx, q.sy) < 3) return;
        if (q.alt) {
          const copies = nodes.map((n) => model.clone(n));
          nodes.forEach((n, i) => { const f = model.find(ed.doc, n.id); f.list.splice(f.index + 1, 0, copies[i]); });
          nodes = copies;
          ed.sel = new Set(copies.map((n) => n.id));
        }
        box = model.boundsOfAll(nodes, ed.doc, ed.env);
        targets = ed.snapTargets(ed.sel);
        originals = transforming(ed, nodes);
      }
      let dx = q.x - p.x, dy = q.y - p.y;
      if (q.shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      const [sx, sy] = ed.snapValues([box[0] + dx, (box[0] + box[2]) / 2 + dx, box[2] + dx], [box[1] + dy, (box[1] + box[3]) / 2 + dy, box[3] + dy], targets);
      moved = g.translation(dx + sx, dy + sy);
      originals(moved);
    },
    up: (q) => {
      if (moved) { ed.lastTransform = { matrix: moved, copy: q.alt }; ed.commit(q.alt ? "Duplicate" : "Move"); ed.select([...ed.sel]); }
    },
  };
}

function selectionOverlay(ed) {
  const nodes = ed.selected();
  for (const n of nodes.slice(0, 300)) {
    const subs = n.type === "text" && !n.path ? [g.polySub(model.boxCorners(ed.env.textBox(n)).map(([x, y]) => g.apply(n.m, x, y)))] : ir.geometry(n, ed.env);
    ed.pathOutline(subs);
    if (n.type === "text" && n.next) {
      const other = model.find(ed.doc, n.next);
      if (other) {
        const a = model.bounds(n, ed.doc, ed.env), b = model.bounds(other.node, ed.doc, ed.env);
        ed.lineDoc(a[2], a[3], b[0], b[1]);
      }
    }
  }
  if (nodes.length) {
    const b = model.boundsOfAll(nodes, ed.doc, ed.env);
    ed.pathOutline(g.rect(b[0], b[1], b[2] - b[0], b[3] - b[1]));
    for (const h of HANDLES) ed.dot(...handleAt(b, h), false, false, 7);
  }
}

const select = {
  label: "Selection", key: "v",
  down(ed, p) {
    const box = ed.selectionBox();
    if (box) {
      const handle = handleUnder(ed, p, box);
      if (handle) return handle.kind === "scale" ? scaleGesture(ed, handle.i, box) : rotateGesture(ed, p, box);
    }
    const hit = ed.hit(p.x, p.y);
    if (hit) {
      if (p.shift) {
        const next = new Set(ed.sel);
        next.has(hit.id) ? next.delete(hit.id) : next.add(hit.id);
        ed.select([...next]);
        return null;
      }
      if (!ed.sel.has(hit.id)) ed.select([hit.id]);
      return moveGesture(ed, p);
    }
    if (!p.shift) ed.select([]);
    const at = ed.doc.artboards.findIndex((a) => p.x >= a.x && p.x <= a.x + a.w && p.y >= a.y && p.y <= a.y + a.h);
    if (at >= 0) ed.artboard = at;
    return marquee(ed, p, (area) => {
      if ((area[2] - area[0]) * ed.zoom < 3 && (area[3] - area[1]) * ed.zoom < 3) return ed.refresh();
      const found = ed.units().filter((n) => g.overlaps(model.bounds(n, ed.doc, ed.env), area)
        && (insideBox(model.bounds(n, ed.doc, ed.env), area) || ir.geometry(n, ed.env).some((s) => g.flatten(s, 1).some(([x, y]) => x >= area[0] && x <= area[2] && y >= area[1] && y <= area[3]))));
      ed.select([...(p.shift ? ed.sel : []), ...found.map((n) => n.id)]);
    });
  },
  hover(ed, p) {
    const box = ed.selectionBox();
    const handle = box && handleUnder(ed, p, box);
    ed.screen.style.cursor = handle ? (handle.kind === "rotate" ? "grab" : ["nwse-resize", "ns-resize", "nesw-resize", "ew-resize"][handle.i % 4]) : "";
  },
  double(ed, p) {
    const hit = ed.hit(p.x, p.y);
    if (hit?.type === "group") { ed.isolate = hit.id; ed.select([]); }
    else if (hit?.type === "text") editText(ed, hit);
    else if (hit?.type === "path") { ed.setTool("direct"); ed.select([hit.id]); }
  },
  overlay(ed) { selectionOverlay(ed); ed.overlay?.(); },
  leave(ed) { ed.screen.style.cursor = ""; },
};

const lasso = {
  label: "Lasso", key: "q",
  down(ed, p) {
    const points = [[p.x, p.y]];
    ed.overlay = () => ed.pathOutline([g.polySub(points, false)]);
    return {
      move: (q) => points.push([q.x, q.y]),
      up: (q) => {
        ed.overlay = null;
        const within = ([x, y]) => g.inside([points], x, y);
        const found = [], chosen = new Set();
        for (const unit of ed.units()) {
          const subs = ir.geometry(unit, ed.env);
          if (subs.some((s) => s.pts.some((a) => within([a.x, a.y])))) {
            found.push(unit.id);
            if (unit.type === "path") unit.subs.forEach((s, si) => s.pts.forEach((a, i) => { if (within([a.x, a.y])) chosen.add(`${unit.id}:${si}:${i}`); }));
          }
        }
        ed.points = chosen;
        ed.select([...(q.shift ? ed.sel : []), ...found], true);
      },
    };
  },
  overlay(ed) { selectionOverlay(ed); ed.overlay?.(); },
};

// ---- Points ---------------------------------------------------------------

function pointUnder(ed, p, nodes) {
  for (const n of [...nodes].reverse()) {
    for (let s = 0; s < n.subs.length; s++) {
      for (let i = 0; i < n.subs[s].pts.length; i++) {
        const a = n.subs[s].pts[i];
        if (near(ed, p.x, p.y, a.x, a.y)) return { node: n, s, i, part: "anchor" };
        if (ed.points.has(`${n.id}:${s}:${i}`)) {
          if (g.hasOut(a) && near(ed, p.x, p.y, a.ox, a.oy)) return { node: n, s, i, part: "out" };
          if (g.hasIn(a) && near(ed, p.x, p.y, a.ix, a.iy)) return { node: n, s, i, part: "in" };
        }
      }
    }
  }
  return null;
}

function pointsOverlay(ed, nodes) {
  for (const n of nodes) {
    ed.pathOutline(n.subs);
    n.subs.forEach((s, si) => s.pts.forEach((a, i) => {
      const on = ed.points.has(`${n.id}:${si}:${i}`);
      if (on) {
        for (const [has, x, y] of [[g.hasIn(a), a.ix, a.iy], [g.hasOut(a), a.ox, a.oy]]) {
          if (has) { ed.lineDoc(a.x, a.y, x, y); ed.dot(x, y, false, true, 6); }
        }
      }
      ed.dot(a.x, a.y, on, false, 6);
    }));
  }
}

const smoothHandles = (a) => {
  const x1 = a.x - a.ix, y1 = a.y - a.iy, x2 = a.ox - a.x, y2 = a.oy - a.y;
  const l = Math.hypot(x1, y1) * Math.hypot(x2, y2);
  return l > 0 && (x1 * x2 + y1 * y2) / l > 0.999;
};

function moveHandle(point, part, x, y, mirror) {
  const other = part === "out" ? "i" : "o", own = part === "out" ? "o" : "i";
  const length = g.dist(point.x, point.y, point[other + "x"], point[other + "y"]);
  point[own + "x"] = x;
  point[own + "y"] = y;
  if (mirror && length) {
    const d = g.dist(point.x, point.y, x, y) || 1;
    point[other + "x"] = point.x - ((x - point.x) / d) * length;
    point[other + "y"] = point.y - ((y - point.y) / d) * length;
  }
}

function dragPoints(ed, p, keys) {
  const picked = [...keys].map((k) => {
    const [id, s, i] = k.split(":");
    const node = model.find(ed.doc, id)?.node;
    return node && { node, point: node.subs[+s]?.pts[+i] };
  }).filter((x) => x?.point);
  const originals = picked.map((x) => ({ ...x.point }));
  const targets = ed.snapTargets(ed.sel);
  let moved = false;
  return {
    move: (q) => {
      if (!moved && g.dist(p.sx, p.sy, q.sx, q.sy) < 3) return;
      moved = true;
      let dx = q.x - p.x, dy = q.y - p.y;
      if (q.shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      if (originals.length) {
        const [sx, sy] = ed.snapValues([originals[0].x + dx], [originals[0].y + dy], targets);
        dx += sx; dy += sy;
      }
      picked.forEach(({ node, point }, k) => {
        Object.assign(point, g.mapPoint(originals[k], (x, y) => [x + dx, y + dy]));
        model.expandShape(node);
      });
      ed.touch(picked.map((x) => x.node));
    },
    up: () => { if (moved) ed.commit("Move points"); else ed.refresh(); },
  };
}

const direct = {
  label: "Direct selection", key: "a",
  down(ed, p) {
    const nodes = pathsIn(ed.selected());
    const found = pointUnder(ed, p, nodes);
    if (found?.part === "anchor") {
      const key = `${found.node.id}:${found.s}:${found.i}`;
      if (p.shift) { ed.points.has(key) ? ed.points.delete(key) : ed.points.add(key); }
      else if (!ed.points.has(key)) ed.points = new Set([key]);
      ed.refresh();
      return dragPoints(ed, p, ed.points);
    }
    if (found) {
      const point = found.node.subs[found.s].pts[found.i];
      const mirror = smoothHandles(point);
      return {
        move: (q) => { moveHandle(point, found.part, q.x, q.y, mirror && !q.alt); model.expandShape(found.node); ed.touch([found.node]); },
        up: () => ed.commit("Move handle"),
      };
    }
    const hit = ed.deepHit(p.x, p.y);
    if (hit?.type === "path") {
      const at = g.nearest(hit.subs, p.x, p.y);
      if (!ed.sel.has(hit.id)) ed.select(p.shift ? [...ed.sel, hit.id] : [hit.id]);
      if (at.d * ed.zoom <= 6) {
        const s = hit.subs[at.sub];
        ed.points = new Set([`${hit.id}:${at.sub}:${at.seg}`, `${hit.id}:${at.sub}:${(at.seg + 1) % s.pts.length}`]);
      } else ed.points = new Set(hit.subs.flatMap((s, si) => s.pts.map((_, i) => `${hit.id}:${si}:${i}`)));
      ed.refresh();
      return dragPoints(ed, p, ed.points);
    }
    if (hit) { ed.select([hit.id]); return moveGesture(ed, p); }
    if (!p.shift) ed.select([]);
    return marquee(ed, p, (area) => {
      const ids = new Set(p.shift ? ed.sel : []), keys = new Set(p.shift ? ed.points : []);
      for (const n of pathsIn(ed.units())) {
        n.subs.forEach((s, si) => s.pts.forEach((a, i) => {
          if (a.x >= area[0] && a.x <= area[2] && a.y >= area[1] && a.y <= area[3]) { keys.add(`${n.id}:${si}:${i}`); ids.add(n.id); }
        }));
      }
      ed.points = keys;
      ed.select([...ids], true);
    });
  },
  overlay(ed) { pointsOverlay(ed, pathsIn(ed.selected())); ed.overlay?.(); },
};

// ---- Pen and curvature ----------------------------------------------------

const draft = (ed) => {
  const found = ed.drawing && model.find(ed.doc, ed.drawing);
  if (!found || found.node.type !== "path") ed.drawing = null;
  return found?.node.type === "path" ? found.node : null;
};
function finishDraft(ed) {
  const node = draft(ed);
  ed.drawing = null;
  if (node && node.subs[0].pts.length < 2) { ed.removeNodes(new Set([node.id])); ed.commit("Remove point"); }
  ed.refresh();
}

// endOf finds an open end of a selected path to continue from.
function endOf(ed, p) {
  for (const n of pathsIn(ed.selected())) {
    for (let s = 0; s < n.subs.length; s++) {
      const sub = n.subs[s];
      if (sub.closed) continue;
      const first = sub.pts[0], last = sub.pts.at(-1);
      if (near(ed, p.x, p.y, last.x, last.y)) return { node: n, s, reverse: false };
      if (near(ed, p.x, p.y, first.x, first.y)) return { node: n, s, reverse: true };
    }
  }
  return null;
}

function startPath(ed, x, y) {
  const node = model.path([{ closed: false, pts: [g.pt(x, y)] }], newStyle(ed));
  ed.add(node);
  ed.drawing = node.id;
  ed.sel = new Set([node.id]);
  return node;
}
function continuePath(ed, end) {
  const sub = end.node.subs[end.s];
  if (end.reverse) end.node.subs[end.s] = g.reverseSub(sub);
  end.node.subs.push(...end.node.subs.splice(end.s, 1));
  model.expandShape(end.node);
  ed.drawing = end.node.id;
}

const pen = {
  label: "Pen", key: "p",
  down(ed, p) {
    let node = draft(ed);
    if (!node) {
      // Editing an existing path: add, remove or convert points.
      const selected = pathsIn(ed.selected());
      const end = endOf(ed, p);
      if (end && !p.alt) { continuePath(ed, end); ed.refresh(); return null; }
      const found = pointUnder(ed, p, selected);
      if (found?.part === "anchor") {
        const sub = found.node.subs[found.s], point = sub.pts[found.i];
        model.expandShape(found.node);
        if (p.alt) {
          const from = [p.sx, p.sy];
          let dragged = false;
          return {
            move: (q) => { if (g.dist(...from, q.sx, q.sy) > 3) { dragged = true; point.ox = q.x; point.oy = q.y; point.ix = 2 * point.x - q.x; point.iy = 2 * point.y - q.y; ed.touch([found.node]); } },
            up: () => {
              if (!dragged) { if (g.hasIn(point) || g.hasOut(point)) g.cornerPoint(point); else g.smoothPoint(sub, found.i); }
              ed.commit("Convert point");
            },
          };
        }
        sub.pts.splice(found.i, 1);
        if (sub.pts.length < 2) found.node.subs.splice(found.s, 1);
        if (!found.node.subs.length) ed.removeNodes(new Set([found.node.id]));
        ed.points.clear();
        ed.commit("Delete point");
        return null;
      }
      for (const n of selected) {
        const at = g.nearest(n.subs, p.x, p.y);
        if (at.d * ed.zoom <= 5) {
          model.expandShape(n);
          const i = g.insertPoint(n.subs[at.sub], at.seg, at.t);
          ed.points = new Set([`${n.id}:${at.sub}:${i}`]);
          ed.commit("Add point");
          return null;
        }
      }
    }
    const targets = ed.snapTargets();
    let [x, y] = ed.snap(p.x, p.y, targets);
    if (node && p.shift) {
      const last = node.subs.at(-1).pts.at(-1);
      const angle = Math.round(Math.atan2(y - last.y, x - last.x) / (Math.PI / 4)) * (Math.PI / 4), d = g.dist(last.x, last.y, x, y);
      x = last.x + Math.cos(angle) * d; y = last.y + Math.sin(angle) * d;
    }
    let point, closing = false;
    if (node) {
      const sub = node.subs.at(-1);
      if (sub.pts.length > 1 && near(ed, p.x, p.y, sub.pts[0].x, sub.pts[0].y)) {
        point = sub.pts[0];
        closing = true;
      } else if (near(ed, p.x, p.y, sub.pts.at(-1).x, sub.pts.at(-1).y, 4)) {
        // Clicking the last point drops its outgoing handle, for a corner.
        const last = sub.pts.at(-1);
        last.ox = last.x; last.oy = last.y;
        ed.commit("Corner point");
        return null;
      } else sub.pts.push((point = g.pt(x, y)));
    } else {
      node = startPath(ed, x, y);
      point = node.subs[0].pts[0];
    }
    ed.touch([node]);
    return {
      move: (q) => {
        if (g.dist(p.sx, p.sy, q.sx, q.sy) < 3) return;
        let ox = q.x, oy = q.y;
        if (q.shift) {
          const angle = Math.round(Math.atan2(oy - point.y, ox - point.x) / (Math.PI / 4)) * (Math.PI / 4), d = g.dist(point.x, point.y, ox, oy);
          ox = point.x + Math.cos(angle) * d; oy = point.y + Math.sin(angle) * d;
        }
        if (closing) { point.ix = 2 * point.x - ox; point.iy = 2 * point.y - oy; }
        else {
          point.ox = ox; point.oy = oy;
          if (!q.alt) { point.ix = 2 * point.x - ox; point.iy = 2 * point.y - oy; }
        }
        ed.touch([node]);
      },
      up: () => {
        if (closing) { node.subs.at(-1).closed = true; ed.drawing = null; }
        ed.commit(closing ? "Close path" : "Pen point");
      },
    };
  },
  overlay(ed) {
    const node = draft(ed);
    pointsOverlay(ed, pathsIn(ed.selected()));
    if (node && ed.pointer) {
      const last = node.subs.at(-1).pts.at(-1);
      ed.pathOutline([{ closed: false, pts: [{ ...last }, g.pt(ed.pointer.x, ed.pointer.y)] }]);
      if (g.hasOut(last)) { ed.lineDoc(last.x, last.y, last.ox, last.oy); ed.dot(last.ox, last.oy, false, true); }
    }
  },
  enter: finishDraft,
  escape(ed) { if (!ed.drawing) return false; finishDraft(ed); return true; },
  leave: finishDraft,
};

const curvature = {
  label: "Curvature", key: "shift+`",
  down(ed, p) {
    let node = draft(ed);
    const [x, y] = ed.snap(p.x, p.y);
    if (!node) {
      node = startPath(ed, x, y);
      node.corners = [false];
    } else {
      const sub = node.subs.at(-1);
      node.corners ||= sub.pts.map(() => false);
      const at = sub.pts.findIndex((a) => near(ed, p.x, p.y, a.x, a.y));
      if (at === 0 && sub.pts.length > 2) sub.closed = true;
      else if (at >= 0) node.corners[at] = !node.corners[at];
      else { sub.pts.push(g.pt(x, y)); node.corners.push(p.alt); }
    }
    const sub = node.subs.at(-1);
    const smooth = () => sub.pts.forEach((a, i) => {
      if (node.corners[i] || (!sub.closed && (i === 0 || i === sub.pts.length - 1))) g.cornerPoint(a);
      else g.smoothPoint(sub, i);
    });
    smooth();
    ed.touch([node]);
    const dragged = sub.pts.findIndex((a) => near(ed, p.x, p.y, a.x, a.y));
    return {
      move: (q) => {
        if (dragged < 0) return;
        sub.pts[dragged] = g.pt(q.x, q.y);
        smooth();
        ed.touch([node]);
      },
      up: () => { if (sub.closed) ed.drawing = null; ed.commit("Curvature point"); },
    };
  },
  overlay(ed) { pointsOverlay(ed, pathsIn(ed.selected())); },
  enter: finishDraft,
  escape(ed) { if (!ed.drawing) return false; finishDraft(ed); return true; },
  leave: finishDraft,
};

// ---- Freehand -------------------------------------------------------------

function freehand(ed, p, done, preview) {
  const points = [[p.x, p.y]], pressure = [p.pressure];
  let pen = p.pen;
  ed.overlay = () => preview ? preview(points) : ed.pathOutline([g.polySub(points, false)]);
  return {
    move: (q) => {
      const last = points.at(-1);
      if (g.dist(...last, q.x, q.y) * ed.zoom < 2) return;
      points.push([q.x, q.y]);
      pressure.push(q.pressure);
      pen ||= q.pen;
    },
    up: (q) => {
      ed.overlay = null;
      if (points.length > 1) done(points, pen ? pressure : null, q);
      ed.refresh();
    },
  };
}
const fitFreehand = (ed, points, closed = false) => g.fit(points, Math.max(0.3, ed.options.smoothing) / ed.zoom, closed);

const pencil = {
  label: "Pencil", key: "n",
  down(ed, p) {
    const end = endOf(ed, p);
    return freehand(ed, p, (points) => {
      if (end) {
        const sub = end.node.subs[end.s];
        const base = end.reverse ? g.reverseSub(sub) : sub;
        const more = fitFreehand(ed, [[base.pts.at(-1).x, base.pts.at(-1).y], ...points.slice(1)]);
        base.pts.at(-1).ox = more.pts[0].ox;
        base.pts.at(-1).oy = more.pts[0].oy;
        base.pts.push(...more.pts.slice(1));
        if (near(ed, base.pts[0].x, base.pts[0].y, ...points.at(-1), 10)) g.closeSub(base);
        end.node.subs[end.s] = base;
        model.expandShape(end.node);
      } else {
        const closed = points.length > 8 && near(ed, ...points[0], ...points.at(-1), 10);
        const node = ed.add(model.path([fitFreehand(ed, points, closed)], newStyle(ed, !closed)));
        ed.sel = new Set([node.id]);
      }
      ed.commit("Pencil");
    });
  },
  overlay: (ed) => ed.overlay?.(),
};

const brush = {
  label: "Brush", key: "b",
  down(ed, p) {
    return freehand(ed, p, (points, pressure) => {
      const style = newStyle(ed, true);
      const stroke = style.strokes.find((s) => s.paint) || style.strokes[0];
      stroke.width = ed.options.brushSize;
      stroke.cap = "round";
      stroke.join = "round";
      stroke.align = "center";
      delete stroke.profile;
      delete stroke.brush;
      if (ed.options.brush === "calligraphic") stroke.brush = { angle: ed.options.angle, roundness: ed.options.roundness };
      if (ed.options.brush === "pattern" && ed.doc.symbols[ed.options.pattern]) stroke.brush = { type: "pattern", symbol: ed.options.pattern, spacing: 1.1 };
      if (pressure) {
        const lengths = g.polyLength(points), total = lengths.at(-1) || 1, step = Math.max(1, Math.floor(points.length / 24));
        stroke.profile = points.map((_, i) => [lengths[i] / total, Math.round(Math.max(0.1, pressure[i] * 2) * 100) / 100]).filter((_, i) => i % step === 0 || i === points.length - 1);
      }
      const node = ed.add(model.path([fitFreehand(ed, points)], style));
      ed.sel = new Set([node.id]);
      ed.commit("Brush");
    });
  },
  overlay: (ed) => ed.overlay?.(),
};

const round = (ed, points, width) => g.strokeOutline([g.polySub(points.length > 1 ? points : [points[0], [points[0][0] + 0.01, points[0][1]]], false)], { width, cap: "round", join: "round" });

const brushPreview = (ed, points, size) => ed.pathOutline(round(ed, points, size));

// The area a round tool covered, as one clean shape.
const swept = (ed, points, width) => boolean.combine("unite", [{ subs: round(ed, g.flatten(fitFreehand(ed, points), 0.5), width) }]);

const blob = {
  label: "Blob brush", key: "shift+b",
  down(ed, p) {
    return freehand(ed, p, (points) => {
      let area = swept(ed, points, ed.options.brushSize);
      const color = (ed.style.fills.find((f) => f.paint) || {}).paint || model.solid("#14161a");
      const merged = new Set();
      for (const n of ed.units()) {
        const paint = n.type === "path" && n.style.fills[0]?.paint;
        if (paint?.type !== "solid" || color.type !== "solid" || paint.color !== color.color || n.style.strokes.some((s) => s.paint)) continue;
        if (!g.overlaps(g.boundsOf(n.subs), g.boundsOf(area))) continue;
        if (!boolean.combine("intersect", [{ subs: area }, { subs: n.subs, rule: n.rule }]).length) continue;
        area = boolean.combine("unite", [{ subs: n.subs, rule: n.rule }, { subs: area }]);
        merged.add(n.id);
      }
      const style = model.style(null, null);
      style.fills[0].paint = structuredClone(color);
      ed.removeNodes(merged);
      const node = ed.add(model.path(area, style));
      ed.sel = new Set([node.id]);
      ed.commit("Blob brush");
    }, (points) => brushPreview(ed, points, ed.options.brushSize));
  },
  overlay: (ed) => ed.overlay?.(),
};

// targetsFor are the selected paths, or every path when none is selected.
const targetsFor = (ed) => pathsIn(ed.selected().length ? ed.selected() : ed.units());

function replacePath(ed, node, shapes) {
  const found = model.find(ed.doc, node.id);
  if (!found) return [];
  const made = shapes.map((subs) => {
    const copy = model.clone(node);
    copy.subs = subs;
    delete copy.shape;
    delete copy.corners;
    return copy;
  });
  found.list.splice(found.index, 1, ...made);
  return made;
}

const eraser = {
  label: "Eraser", key: "shift+e",
  down(ed, p) {
    const targets = targetsFor(ed);
    return freehand(ed, p, (points) => {
      const area = swept(ed, points, ed.options.eraserSize);
      const bounds = g.boundsOf(area);
      let changed = false;
      for (const n of targets) {
        if (!g.overlaps(g.boundsOf(n.subs), bounds)) continue;
        if (n.subs.every((s) => s.closed) || n.style.fills.some((f) => f.paint)) {
          if (!boolean.combine("intersect", [{ subs: n.subs, rule: n.rule }, { subs: area }]).length) continue;
          replacePath(ed, n, boolean.pieces(boolean.combine("subtract", [{ subs: n.subs, rule: n.rule }, { subs: area }])));
          changed = true;
        } else {
          // Open lines lose the stretches under the eraser.
          const rings = area.map((s) => g.flatten(s, 0.2));
          const kept = [];
          for (const sub of n.subs) {
            let run = [];
            const poly = g.flatten(sub, 0.2), lengths = g.polyLength(poly), total = lengths.at(-1);
            for (let d = 0; d <= total; d += Math.max(0.5, ed.options.eraserSize / 8)) {
              const q = g.along(poly, lengths, d);
              if (g.inside(rings, q.x, q.y)) { if (run.length > 1) kept.push(g.fit(run, 0.3)); run = []; changed = true; }
              else run.push([q.x, q.y]);
            }
            if (run.length > 1) kept.push(g.fit(run, 0.3));
          }
          n.subs = kept;
          delete n.shape;
          if (!kept.length) ed.removeNodes(new Set([n.id]));
        }
      }
      if (changed) { ed.sel.clear(); ed.commit("Erase"); }
    }, (points) => brushPreview(ed, points, ed.options.eraserSize));
  },
  overlay: (ed) => ed.overlay?.(),
};

const scissors = {
  label: "Scissors", key: "c",
  down(ed, p) {
    for (const n of targetsFor(ed).reverse()) {
      const at = g.nearest(n.subs, p.x, p.y);
      if (at.d * ed.zoom > 6) continue;
      const sub = g.copySubs([n.subs[at.sub]])[0];
      let i = at.t < 0.02 ? at.seg : at.t > 0.98 ? (at.seg + 1) % sub.pts.length : g.insertPoint(sub, at.seg, at.t);
      const open = (pts) => {
        const out = { closed: false, pts: pts.map((a) => ({ ...a })) };
        const first = out.pts[0], last = out.pts.at(-1);
        first.ix = first.x; first.iy = first.y;
        last.ox = last.x; last.oy = last.y;
        return out;
      };
      let made;
      if (sub.closed) made = [open([...sub.pts.slice(i), ...sub.pts.slice(0, i + 1)])];
      else {
        if (i === 0 || i === sub.pts.length - 1) return null;
        made = [open(sub.pts.slice(0, i + 1)), open(sub.pts.slice(i))];
      }
      const others = n.subs.filter((_, k) => k !== at.sub);
      const result = replacePath(ed, n, made.map((s, k) => (k ? [s] : [...others, s])));
      ed.sel = new Set(result.map((r) => r.id));
      ed.points.clear();
      ed.commit("Cut path");
      return null;
    }
    toast("Click on a path to cut it");
    return null;
  },
};

const knife = {
  label: "Knife", key: "shift+k",
  down(ed, p) {
    const targets = targetsFor(ed);
    return freehand(ed, p, (points) => {
      const cut = fitFreehand(ed, points);
      const ids = [];
      let changed = false;
      for (const n of targets) {
        if (!g.overlaps(g.boundsOf(n.subs), g.boundsOf([cut]))) continue;
        const shapes = boolean.knifeCut({ subs: n.subs, rule: n.rule }, cut);
        if (shapes.length > 1) {
          ids.push(...replacePath(ed, n, shapes).map((r) => r.id));
          changed = true;
        }
      }
      if (changed) { ed.sel = new Set(ids); ed.commit("Knife"); }
    });
  },
  overlay: (ed) => ed.overlay?.(),
};

// ---- Shape builder --------------------------------------------------------

function facesOf(ed) {
  const nodes = ed.selected().filter((n) => n.type === "path");
  const key = nodes.map((n) => n.id + g.toD(n.subs, 1)).join();
  if (ed.faces?.key !== key) {
    ed.faces = { key, nodes, list: nodes.length > 1 && nodes.length <= 24 ? boolean.divide(nodes.map((n) => ({ subs: n.subs, rule: n.rule }))) : [] };
    for (const f of ed.faces.list) f.lines = f.subs.map((s) => g.flatten(s, 0.3));
  }
  return ed.faces;
}
const faceAt = (faces, x, y) => faces.list.findIndex((f) => g.inside(f.lines, x, y, "evenodd"));

const builder = {
  label: "Shape builder", key: "shift+m",
  down(ed, p) {
    const faces = facesOf(ed);
    if (!faces.list.length) { toast("Select 2 to 24 overlapping shapes first"); return null; }
    const touched = new Set();
    const touch = (q) => { const i = faceAt(faces, q.x, q.y); if (i >= 0) touched.add(i); ed.touched = touched; };
    touch(p);
    return {
      move: touch,
      up: (q) => {
        ed.touched = null;
        if (!touched.size) return;
        const chosen = [...touched].map((i) => faces.list[i]);
        const rest = faces.list.filter((_, i) => !touched.has(i));
        const styled = (subs, from) => model.path(subs, model.copyStyle(faces.nodes[from].style));
        const made = rest.map((f) => styled(f.subs, f.from));
        if (!(p.alt || q.alt)) made.push(styled(boolean.combine("unite", chosen.map((f) => ({ subs: f.subs, rule: "evenodd" }))), chosen[0].from));
        const first = model.find(ed.doc, faces.nodes[0].id);
        first.list.splice(first.index, 0, ...made);
        ed.removeNodes(new Set(faces.nodes.map((n) => n.id)));
        ed.faces = null;
        ed.sel = new Set(made.map((n) => n.id));
        ed.commit("Shape builder");
      },
    };
  },
  overlay(ed) {
    selectionOverlay(ed);
    const faces = facesOf(ed);
    const hover = ed.pointer ? faceAt(faces, ed.pointer.x, ed.pointer.y) : -1;
    for (const i of new Set([...(ed.touched || []), ...(hover >= 0 ? [hover] : [])])) if (faces.list[i]) ed.pathOutline(faces.list[i].subs, "#e5398f", 3);
  },
  leave(ed) { ed.faces = null; },
};

// ---- Shapes ---------------------------------------------------------------

const SHAPE_NAMES = { rect: "Rectangle", roundrect: "Rounded rectangle", ellipse: "Ellipse", polygon: "Polygon", star: "Star", line: "Line", arc: "Arc", spiral: "Spiral", grid: "Grid" };

function makeShape(ed, kind, a, b) {
  const box = boxFrom(a, b), w = box[2] - box[0], h = box[3] - box[1];
  const o = ed.options;
  if (kind === "rect" || kind === "roundrect") return model.liveShape("rect", box, newStyle(ed), { r: kind === "roundrect" ? o.corner : 0 });
  if (kind === "ellipse") return model.liveShape("ellipse", box, newStyle(ed));
  if (kind === "polygon" || kind === "star") return model.liveShape(kind, box, newStyle(ed), { sides: Math.max(3, Math.min(60, o.sides)), inner: o.inner });
  if (kind === "line") return model.path(g.line(...a, ...b), newStyle(ed, true));
  if (kind === "arc") return model.path(g.arc(...a, ...b), newStyle(ed, true));
  if (kind === "spiral") return model.path(g.spiral(a[0], a[1], g.dist(...a, ...b), o.turns), newStyle(ed, true));
  return model.path(g.grid(box[0], box[1], w, h, Math.max(1, o.columns), Math.max(1, o.rows)), newStyle(ed, true));
}

const shapeTool = (kind, key) => ({
  label: SHAPE_NAMES[kind], key, shape: true,
  down(ed, p) {
    const targets = ed.snapTargets();
    const start = ed.snap(p.x, p.y, targets);
    let node = null;
    return {
      move: (q) => {
        if (!node && g.dist(p.sx, p.sy, q.sx, q.sy) < 3) return;
        let [x, y] = ed.snap(q.x, q.y, targets);
        let a = start;
        const straight = kind === "line" || kind === "arc";
        if (q.shift) {
          if (straight) {
            const angle = Math.round(Math.atan2(y - a[1], x - a[0]) / (Math.PI / 4)) * (Math.PI / 4), d = g.dist(...a, x, y);
            x = a[0] + Math.cos(angle) * d; y = a[1] + Math.sin(angle) * d;
          } else {
            const side = Math.max(Math.abs(x - a[0]), Math.abs(y - a[1]));
            x = a[0] + side * Math.sign(x - a[0] || 1); y = a[1] + side * Math.sign(y - a[1] || 1);
          }
        }
        if ((q.alt || kind === "polygon" || kind === "star") && kind !== "spiral") a = [2 * start[0] - x, 2 * start[1] - y];
        const next = makeShape(ed, kind, a, [x, y]);
        if (node) {
          next.id = node.id;
          const found = model.find(ed.doc, node.id);
          found.list[found.index] = next;
        } else ed.add(next);
        node = next;
        ed.sel = new Set([node.id]);
        ed.overlay = () => { const b = g.boundsOf(node.subs); ed.label(q.x, q.y, `${Math.round(model.toUnit(b[2] - b[0], ed.doc.unit) * 100) / 100} × ${Math.round(model.toUnit(b[3] - b[1], ed.doc.unit) * 100) / 100} ${ed.doc.unit}`); };
      },
      up: () => {
        ed.overlay = null;
        if (node) { ed.commit(SHAPE_NAMES[kind]); ed.select([node.id]); }
        else shapeDialog(ed, kind, start);
      },
    };
  },
  overlay(ed) { selectionOverlay(ed); ed.overlay?.(); },
});

// A click instead of a drag asks for exact sizes.
function shapeDialog(ed, kind, at) {
  const unit = ed.doc.unit;
  const w = num(model.toUnit(100, unit), null, { min: 0 }), h = num(model.toUnit(100, unit), null, { min: 0 });
  dialog(SHAPE_NAMES[kind], [field(`Width (${unit})`, w), field(`Height (${unit})`, h)], "Create", () => {
    const x = model.fromUnit(+w.value, unit), y = model.fromUnit(+h.value, unit);
    if (!(x > 0 || y > 0)) throw new Error("Give a size above zero");
    const centred = kind === "polygon" || kind === "star";
    const node = ed.add(makeShape(ed, kind, centred ? [at[0] - x / 2, at[1] - y / 2] : at, centred ? [at[0] + x / 2, at[1] + y / 2] : [at[0] + x, at[1] + y]));
    ed.commit(SHAPE_NAMES[kind]);
    ed.select([node.id]);
  });
}

// ---- Text -----------------------------------------------------------------

// editText opens a box over the canvas for typing into a text object.
export function editText(ed, node) {
  ed.finishText?.();
  const chain = ed.env.flow(node) !== node.text;
  if (chain) { toast("This box shows the overflow of another one. Edit the first box of the chain."); return; }
  const box = model.bounds(node, ed.doc, ed.env);
  const [x, y] = ed.toScreen(box[0], box[3]);
  const area = el("textarea", { className: "typing", value: node.text, ariaLabel: "Text content", spellcheck: true });
  area.style.left = Math.max(ed.RULER, Math.min(ed.stage.clientWidth - 300, x)) + "px";
  area.style.top = Math.max(ed.RULER, Math.min(ed.stage.clientHeight - 110, y + 8)) + "px";
  const before = node.text;
  area.oninput = () => { node.text = area.value; ed.touch([node]); ed.redraw(); };
  area.onkeydown = (e) => { if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) { e.preventDefault(); ed.finishText(); ed.screen.focus(); } };
  ed.finishText = () => {
    ed.finishText = null;
    area.onblur = null;
    area.remove();
    const found = model.find(ed.doc, node.id);
    if (!found) return;
    if (!node.text.trim() && !node.next) { ed.removeNodes(new Set([node.id])); ed.sel.delete(node.id); ed.commit("Remove empty text"); }
    else if (node.text !== before) ed.commit("Edit text");
  };
  area.onblur = () => ed.finishText?.();
  ed.stage.append(area);
  ed.sel = new Set([node.id]);
  ed.refresh();
  setTimeout(() => { area.focus(); area.select(); });
}

const textDefaults = (ed) => {
  const t = ed.textSettings || {};
  const style = model.copyStyle(ed.style);
  const dark = style.fills.find((f) => f.paint)?.paint;
  return { ...t, style: model.style(dark?.type === "solid" && dark.color !== "#ffffff" && dark.color !== "#d9dde4" ? dark.color : "#14161a", null) };
};

const type = {
  label: "Type", key: "t",
  down(ed, p) {
    const hit = ed.deepHit(p.x, p.y);
    if (hit?.type === "text") { editText(ed, hit); return null; }
    if (hit?.type === "path" && g.nearest(hit.subs, p.x, p.y).d * ed.zoom <= 6) {
      // Type along this path.
      const at = g.nearest(hit.subs, p.x, p.y);
      const node = model.textNode(0, 0, "Text on a path", { ...textDefaults(ed), path: [hit.subs[at.sub]], start: 0 });
      const found = model.find(ed.doc, hit.id);
      found.list[found.index] = node;
      ed.commit("Type on a path");
      editText(ed, node);
      return null;
    }
    let area = null;
    const start = [p.x, p.y];
    ed.overlay = () => area && ed.pathOutline(g.rect(area[0], area[1], area[2] - area[0], area[3] - area[1]));
    return {
      move: (q) => { area = boxFrom(start, [q.x, q.y]); },
      up: () => {
        ed.overlay = null;
        const boxed = area && (area[2] - area[0]) * ed.zoom > 12 && (area[3] - area[1]) * ed.zoom > 12;
        const node = boxed
          ? model.textNode(area[0], area[1], "Area text", { ...textDefaults(ed), width: area[2] - area[0], height: area[3] - area[1] })
          : model.textNode(...start, "Text", textDefaults(ed));
        ed.add(node);
        ed.commit("Add text");
        text.load([node]).then(() => editText(ed, node)).catch((e) => toast(e.message, true));
      },
    };
  },
  overlay(ed) { selectionOverlay(ed); ed.overlay?.(); },
};

// ---- Gradient, eyedropper, measure, artboard, zoom, hand -------------------

const gradientOf = (node) => {
  const s = model.mainStyle(node);
  return s && [...s.fills, ...s.strokes].map((x) => x.paint).find((x) => x?.type === "linear" || x?.type === "radial");
};

const gradient = {
  label: "Gradient", key: "g",
  down(ed, p) {
    const hit = ed.hit(p.x, p.y);
    if (!ed.sel.size && hit) ed.select([hit.id]);
    const nodes = ed.selected().flatMap(model.leaves).filter((n) => n.style);
    if (!nodes.length) return null;
    const current = gradientOf(nodes[0]);
    let end = null;
    if (current && near(ed, p.x, p.y, current.x1, current.y1, 9)) end = 1;
    else if (current && near(ed, p.x, p.y, current.x2, current.y2, 9)) end = 2;
    const base = current || { type: ed.options.gradientType || "linear", stops: [{ o: 0, color: "#ffffff", a: 1 }, { o: 1, color: "#14161a", a: 1 }] };
    let moved = false;
    return {
      move: (q) => {
        if (!moved && g.dist(p.sx, p.sy, q.sx, q.sy) < 3) return;
        moved = true;
        for (const n of nodes) {
          let target = gradientOf(n);
          if (!target) {
            target = structuredClone(base);
            Object.assign(target, { x1: p.x, y1: p.y, x2: p.x, y2: p.y });
            n.style.fills[0] = model.fillOf(target);
          }
          if (end === 1) { target.x1 = q.x; target.y1 = q.y; }
          else if (end === 2) { target.x2 = q.x; target.y2 = q.y; }
          else Object.assign(target, { x1: p.x, y1: p.y, x2: q.x, y2: q.y });
        }
        ed.touch(nodes);
      },
      up: () => { if (moved) { ed.commit("Gradient"); ed.select([...ed.sel]); } },
    };
  },
  overlay(ed) {
    selectionOverlay(ed);
    const node = ed.selected()[0];
    const x = node && gradientOf(node);
    if (x) {
      ed.lineDoc(x.x1, x.y1, x.x2, x.y2);
      ed.dot(x.x1, x.y1, true, true, 10);
      ed.dot(x.x2, x.y2, false, true, 10);
    }
  },
};

const eyedropper = {
  label: "Eyedropper", key: "i",
  down(ed, p) {
    const hit = ed.deepHit(p.x, p.y);
    const style = hit && model.mainStyle(hit);
    if (!style) return null;
    ed.style = model.copyStyle(style);
    const nodes = ed.selected().filter((n) => n.id !== hit.id);
    if (nodes.length) { nodes.forEach((n) => model.applyStyle(n, style)); ed.commit("Copy appearance"); }
    else { toast("Appearance picked up"); ed.refresh(); }
    return null;
  },
  overlay: selectionOverlay,
};

const measure = {
  label: "Measure", key: "shift+i",
  down(ed, p) {
    const targets = ed.snapTargets();
    const from = ed.snap(p.x, p.y, targets);
    let to = from;
    ed.measured = () => {
      const unit = ed.doc.unit, f = (v) => Math.round(model.toUnit(v, unit) * 100) / 100;
      const dx = to[0] - from[0], dy = to[1] - from[1];
      ed.lineDoc(...from, ...to);
      ed.dot(...from, true, true);
      ed.dot(...to, true, true);
      ed.label(...to, `${f(Math.hypot(dx, dy))} ${unit}  ·  Δx ${f(dx)}  Δy ${f(dy)}  ·  ${Math.round((Math.atan2(-dy, dx) * 1800) / Math.PI) / 10}°`);
    };
    return { move: (q) => { to = ed.snap(q.x, q.y, targets); } };
  },
  overlay: (ed) => ed.measured?.(),
  leave(ed) { ed.measured = null; },
};

const artboard = {
  label: "Artboard", key: "shift+o",
  down(ed, p) {
    const current = ed.doc.artboards[ed.artboard];
    const box = ed.artboardBox(current);
    const handle = HANDLES.findIndex((h) => near(ed, p.x, p.y, ...handleAt(box, h), 8));
    if (handle >= 0) {
      const [u, v] = HANDLES[handle];
      return {
        move: (q) => {
          const x = Math.round(q.x), y = Math.round(q.y);
          const b = [...box];
          if (u === 0) b[0] = Math.min(x, b[2] - 1);
          if (u === 1) b[2] = Math.max(x, b[0] + 1);
          if (v === 0) b[1] = Math.min(y, b[3] - 1);
          if (v === 1) b[3] = Math.max(y, b[1] + 1);
          Object.assign(current, { x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] });
        },
        up: () => ed.commit("Resize artboard"),
      };
    }
    const at = ed.doc.artboards.findIndex((a) => p.x >= a.x && p.x <= a.x + a.w && p.y >= a.y && p.y <= a.y + a.h);
    if (at >= 0) {
      ed.artboard = at;
      const a = ed.doc.artboards[at], origin = [a.x, a.y];
      // Objects whose centre is on the artboard travel with it.
      const members = ed.units().filter((n) => {
        const b = model.bounds(n, ed.doc, ed.env), x = (b[0] + b[2]) / 2, y = (b[1] + b[3]) / 2;
        return x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h;
      });
      const update = transforming(ed, members);
      let moved = false;
      ed.refresh();
      return {
        move: (q) => {
          if (!moved && g.dist(p.sx, p.sy, q.sx, q.sy) < 3) return;
          moved = true;
          const dx = Math.round(q.x - p.x), dy = Math.round(q.y - p.y);
          a.x = origin[0] + dx; a.y = origin[1] + dy;
          update(g.translation(dx, dy));
        },
        up: () => { if (moved) ed.commit("Move artboard"); },
      };
    }
    return marquee(ed, p, (area) => {
      const w = Math.round(area[2] - area[0]), h = Math.round(area[3] - area[1]);
      if (w < 4 || h < 4) return;
      ed.doc.artboards.push(model.artboard("Artboard " + (ed.doc.artboards.length + 1), Math.round(area[0]), Math.round(area[1]), w, h));
      ed.artboard = ed.doc.artboards.length - 1;
      ed.commit("New artboard");
    });
  },
  overlay(ed) {
    const box = ed.artboardBox(ed.doc.artboards[ed.artboard]);
    ed.pathOutline(g.rect(box[0], box[1], box[2] - box[0], box[3] - box[1]));
    for (const h of HANDLES) ed.dot(...handleAt(box, h), false, false, 8);
    ed.overlay?.();
  },
};

const zoom = {
  label: "Zoom", key: "z",
  down(ed, p) {
    return marquee(ed, p, (area, q) => {
      if ((area[2] - area[0]) * ed.zoom > 8 && (area[3] - area[1]) * ed.zoom > 8) ed.fit(area);
      else ed.zoomTo(ed.zoom * (q.alt ? 0.5 : 2), [p.sx, p.sy]);
      ed.refresh();
    });
  },
  overlay: (ed) => ed.overlay?.(),
};

const hand = { label: "Hand", key: "h" };

export const TOOLS = {
  select, direct, lasso, pen, curvature, pencil, brush, blob, eraser,
  rect: shapeTool("rect", "m"), roundrect: shapeTool("roundrect"), ellipse: shapeTool("ellipse", "l"), polygon: shapeTool("polygon"), star: shapeTool("star"),
  line: shapeTool("line", "\\"), arc: shapeTool("arc"), spiral: shapeTool("spiral"), grid: shapeTool("grid"),
  type, builder, scissors, knife, gradient, eyedropper, measure, artboard, hand, zoom,
};

// ---- Tool bar and options -------------------------------------------------

// Our own icons, drawn on a 24 grid.
const ICONS = {
  select: "M5 3l13 10-6 1-3 6z", direct: "M5 3l13 10-6 1-3 6zM17 17h4v4h-4z", lasso: "M12 4c5 0 9 2.5 9 5.5S17 15 12 15 3 12.500 3 9.500 7 4 12 4zM7 14c-2 2 0 6 3 6",
  pen: "M12 3l6 9-3 7H9l-3-7zM12 3v9M10 22h4M12 12a1.5 1.5 0 1 0 .01 0", curvature: "M3 18C6 4 14 20 21 6M3 18h.01M12 12h.01M21 6h.01",
  pencil: "M4 20l1-5L16 4l4 4L9 19zM14 6l4 4", brush: "M20 4L10 14M9 14c-3 0-3 4-6 5 3 2 8 1 8-3z", blob: "M7 19c-5-1-3-8 1-7 0-5 8-6 8-1 5 0 5 7 0 7-2 3-7 3-9 1z",
  eraser: "M4 15l9-10 7 7-7 8H9zM9 10l7 7M13 20h8", rect: "M4 6h16v12H4z", roundrect: "M8 6h8a4 4 0 0 1 4 4v4a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4v-4a4 4 0 0 1 4-4z",
  ellipse: "M12 5c5 0 9 3 9 7s-4 7-9 7-9-3-9-7 4-7 9-7z", polygon: "M12 3l8 5v8l-8 5-8-5V8z", star: "M12 3l2.600 6 6.400.600-5 4.400 1.500 6.500-5.500-3.500-5.500 3.500L8 14 3 9.600 9.400 9z",
  line: "M5 19L19 5", arc: "M5 19C5 11 11 5 19 5", spiral: "M12 12c1 0 2 1 1 2s-4 1-4-2 3-5 6-3 3 8-2 9-9-2-8-8 7-8 12-5", grid: "M4 4h16v16H4zM4 12h16M12 4v16",
  type: "M5 6V4h14v2M12 4v16M9 20h6", builder: "M4 9a5.500 5.500 0 1 1 5.500 5.500M9 9h11v11H9zM13 15h4M15 13v4", scissors: "M6 9a3 3 0 1 0-.01 0M6 21a3 3 0 1 0-.01 0M8.500 7.500L20 18M8.500 16.500L20 6",
  knife: "M4 20L15 9l5-5v9l-7 4", gradient: "M4 5h16v14H4zM8 5v14M11 5v14M15.500 5v14", eyedropper: "M14 6l4 4M16 4a2.800 2.800 0 0 1 4 4l-3 3-4-4zM13 7l-8 8-1 5 5-1 8-8",
  measure: "M3 16L16 3l5 5L8 21zM7 12l2 2M10 9l2 2M13 6l2 2", artboard: "M7 2v20M17 2v20M2 7h20M2 17h20", hand: "M8 12V5a1.500 1.500 0 0 1 3 0v5-6a1.500 1.500 0 0 1 3 0v6-5a1.500 1.500 0 0 1 3 0v6-3a1.500 1.500 0 0 1 3 0v7c0 4-3 7-6 7-4 0-5-2-8-7-1-2 1-3 2-1z",
  zoom: "M11 4a7 7 0 1 0 .01 0M16 16l5 5M8 11h6M11 8v6",
};
export function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

const GROUPS = [["select", "direct", "lasso"], ["pen", "curvature"], ["pencil", "brush", "blob", "eraser"], ["rect", "roundrect", "ellipse", "polygon", "star"], ["line", "arc", "spiral", "grid"], ["type"], ["builder", "scissors", "knife"], ["gradient", "eyedropper", "measure"], ["artboard", "hand", "zoom"]];

export function toolButtons(ed) {
  ed.shown ||= GROUPS.map((group) => group[0]);
  const at = GROUPS.findIndex((group) => group.includes(ed.tool));
  ed.shown[at] = ed.tool;
  ed.toolbar.replaceChildren(...GROUPS.flatMap((group, i) => {
    const name = ed.shown[i], tool = TOOLS[name];
    const b = el("button", { type: "button", title: `${tool.label}${tool.key ? ` (${tool.key.toUpperCase()})` : ""}${group.length > 1 ? " — hold or right-click for more" : ""}`, ariaLabel: tool.label, className: ed.tool === name ? "on" : "" }, icon(name));
    b.dataset.tool = name;
    let held = 0, opened = false;
    const flyout = () => {
      opened = true;
      document.querySelector(".flyout")?.remove();
      const r = b.getBoundingClientRect();
      const box = el("div", { className: "menu flyout" }, ...group.map((n) => {
        const item = el("button", { type: "button", onclick: () => { box.remove(); ed.setTool(n); } }, el("span", { className: "row" }, icon(n), TOOLS[n].label), el("kbd", { textContent: TOOLS[n].key?.toUpperCase() || "" }));
        return item;
      }));
      box.style.left = r.right + 4 + "px";
      box.style.top = Math.min(r.top, innerHeight - group.length * 34 - 20) + "px";
      ed.root.append(box);
      setTimeout(() => addEventListener("pointerdown", function away(e) { if (!box.contains(e.target)) { box.remove(); removeEventListener("pointerdown", away); } }));
    };
    if (group.length > 1) {
      b.append(el("i"));
      b.onpointerdown = () => { opened = false; held = setTimeout(flyout, 350); };
      b.onpointerup = b.onpointerleave = () => clearTimeout(held);
      b.oncontextmenu = (e) => { e.preventDefault(); flyout(); };
    }
    b.onclick = () => { if (!opened) ed.setTool(name); };
    return i === 2 || i === 5 || i === 8 ? [el("hr"), b] : [b];
  }));
}

export function toolOptions(ed) {
  const o = ed.options;
  const set = (key) => (v) => { o[key] = v; ed.faces = null; };
  const option = (label, key, props) => field(label, num(o[key], set(key), props));
  const out = [el("strong", { textContent: TOOLS[ed.tool].label })];
  const tool = ed.tool;
  if (tool === "pencil" || tool === "brush" || tool === "blob" || tool === "knife" || tool === "eraser") out.push(option("Smoothing", "smoothing", { min: 0, max: 30 }));
  if (tool === "brush" || tool === "blob") out.push(option("Size", "brushSize", { min: 0.1, max: 500 }));
  if (tool === "brush") {
    out.push(field("Brush", choose([["round", "Round"], ["calligraphic", "Calligraphic"], ["pattern", "Pattern"]], o.brush, (v) => { o.brush = v; ed.refresh(); })));
    if (o.brush === "calligraphic") out.push(option("Angle", "angle"), option("Roundness", "roundness", { min: 0.02, max: 1 }));
    if (o.brush === "pattern") {
      const symbols = Object.entries(ed.doc.symbols);
      if (!symbols.some(([k]) => k === o.pattern)) o.pattern = symbols[0]?.[0] || "";
      out.push(symbols.length ? field("Art", choose(symbols.map(([k, s]) => [k, s.name]), o.pattern, set("pattern"))) : el("span", { className: "hint", textContent: "Make a symbol first (Object menu)" }));
    }
    out.push(el("span", { className: "hint", textContent: "A pen's pressure changes the width." }));
  }
  if (tool === "eraser") out.push(option("Size", "eraserSize", { min: 1, max: 500 }));
  if (tool === "polygon" || tool === "star") out.push(option(tool === "star" ? "Points" : "Sides", "sides", { min: 3, max: 60 }));
  if (tool === "star") out.push(option("Inner radius", "inner", { min: 0.05, max: 1 }));
  if (tool === "roundrect") out.push(option("Corner", "corner", { min: 0 }));
  if (tool === "spiral") out.push(option("Turns", "turns", { min: 0.5, max: 20 }));
  if (tool === "grid") out.push(option("Columns", "columns", { min: 1, max: 100 }), option("Rows", "rows", { min: 1, max: 100 }));
  if (tool === "pen" || tool === "curvature") out.push(el("span", { className: "hint", textContent: tool === "pen" ? "Drag for curves · Enter ends · click a point to delete, a segment to add · Alt converts" : "Click to place · click a point to make it a corner · Enter ends" }), button("Finish path", () => finishDraft(ed)));
  if (tool === "select") out.push(check("Scale strokes and effects", ed.settings.scaleStrokes, (v) => { ed.settings.scaleStrokes = v; ed.saveSettings(); }), el("span", { className: "hint", textContent: "Alt-drag copies · Ctrl-drag a corner distorts" }));
  if (tool === "builder") out.push(el("span", { className: "hint", textContent: "Drag across shapes to join them · Alt-drag removes" }));
  if (tool === "type") out.push(el("span", { className: "hint", textContent: "Click for a line · drag for a box · click a path to type along it" }));
  if (tool === "gradient") out.push(field("New gradient", choose([["linear", "Linear"], ["radial", "Radial"]], o.gradientType || "linear", set("gradientType"))));
  out.push(check("Snap to pixels", o.pixelSnap, set("pixelSnap")));
  ed.optionsBar.replaceChildren(...out);
}

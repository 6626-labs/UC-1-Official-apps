// The editor: document state, the view, selection, snapping, undo and saving.
// Tools, menus and panels work through the object made here.
import * as api from "./api.js";
import * as g from "./core.js";
import * as model from "./model.js";
import * as ir from "./ir.js";
import * as text from "./text.js";
import * as io from "./io.js";
import { combine } from "./boolean.js";
import { draw } from "./draw.js";
import { el, button, toast } from "./ui.js";
import { TOOLS, toolButtons, toolOptions } from "./tools.js";
import { menus, runKey, closeMenu, commandSearch } from "./commands.js";
import { panels } from "./panels.js";

const RULER = 20;
const MAX_HISTORY_BYTES = 60e6;

// Export, with the shared upward arrow.
function exportButton(onclick) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg"), path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "uc-i");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", "M8 10V2M4.5 5.5 8 2l3.5 3.5M3 13.5h10");
  svg.append(path);
  const b = button("Export", onclick, "primary");
  b.prepend(svg);
  return b;
}

export async function editor(app, id) {
  const project = await api.get(id);
  const ed = {
    id, name: project.name, revision: project.revision, settings: await api.settings().catch(() => ({})),
    doc: project.content ? model.parse(project.content) : model.newDoc(),
    sel: new Set(), points: new Set(), tool: "select", layerId: null, isolate: null, editingText: null,
    zoom: 1, panX: 40, panY: 40, artboard: 0,
    show: { rulers: true, grid: false, guides: true, outline: false, pixels: false, snap: true, smart: true },
    options: { smoothing: 3, brushSize: 8, brush: "round", angle: 30, roundness: 0.25, pattern: "", sides: 6, inner: 0.5, corner: 12, turns: 3, columns: 4, rows: 4, pixelSnap: false, knifeWidth: 12, eraserSize: 20 },
    style: model.style("#d9dde4", "#14161a", 1),
    images: new Map(), overlay: null, guidesNow: [], hover: null, dirty: false, saving: null, closed: false,
  };
  ed.layerId = ed.doc.layers.at(-1).id;

  // ---- Drawing environment ---------------------------------------------
  let booleans = new Map();
  ed.env = {
    get doc() { return ed.doc; },
    cache: new WeakMap(),
    boolean: (op, shapes) => {
      const key = op + JSON.stringify(shapes);
      if (!booleans.has(key)) {
        if (booleans.size > 60) booleans = new Map();
        booleans.set(key, combine(op, shapes));
      }
      return booleans.get(key);
    },
    flow: null,
    textBox: (node) => text.layout(node, ed.env.flow(node)).box,
  };
  ed.env.flow = ir.flowFor(ed.doc);
  ed.invalidate = () => {
    ed.env.cache = new WeakMap();
    ed.env.flow = ir.flowFor(ed.doc);
  };
  // touch forgets the drawings of nodes being dragged or edited.
  ed.touch = (nodes) => {
    model.walk(nodes, (n) => { ed.env.cache.delete(n); });
    ed.env.flow = ir.flowFor(ed.doc);
  };
  ed.loadAssets = async () => {
    const texts = [];
    model.walk(model.allRoots(ed.doc), (n) => { if (n.type === "text") texts.push(n); });
    const wanted = [];
    model.walk(model.allRoots(ed.doc), (n) => { if (n.type === "image" && !ed.images.has(n.parts.join())) wanted.push(n); });
    let changed = false;
    try { changed = await text.load([model.textNode(0, 0, ""), ...texts]); } catch (e) { toast(e.message, true); }
    await Promise.all(wanted.map(async (n) => {
      try {
        ed.images.set(n.parts.join(), await createImageBitmap(await api.getBlob(id, n.parts, n.mime)));
        changed = true;
      } catch (e) { toast(e.message, true); }
    }));
    if (changed) { ed.invalidate(); ed.redraw(); }
  };

  // ---- Layout -----------------------------------------------------------
  const screen = el("canvas", { className: "screen", tabIndex: 0, ariaLabel: "Drawing canvas" });
  const stage = el("div", { className: "stage" }, screen);
  const options = el("div", { className: "options" });
  const toolbar = el("nav", { className: "tools", ariaLabel: "Tools" });
  const side = el("aside");
  const status = el("div", { className: "status" });
  const title = el("input", { className: "title", value: ed.name, maxLength: 200, ariaLabel: "Drawing name" });
  const saved = el("span", { className: "hint", textContent: "Saved" });
  title.onchange = async () => {
    try { ed.name = (await api.update(id, { name: title.value })).name; } catch (e) { toast(e.message, true); title.value = ed.name; }
  };
  const menuBar = el("div", { className: "menus" });
  const root = el("div", { className: "editor" },
    el("div", { className: "top" }, button("‹ Library", () => { location.hash = ""; }), title, menuBar, el("span", { className: "spacer" }), saved,
      button("Search commands", () => commandSearch(ed)), exportButton(() => io.exportDialog(ed))),
    options, el("div", { className: "body" }, toolbar, stage, side), status);
  app.replaceChildren(root);
  Object.assign(ed, { root, screen, stage, toolbar, optionsBar: options, side, menuBar, status });

  // ---- View -------------------------------------------------------------
  const ctx = screen.getContext("2d");
  let frame = 0;
  ed.redraw = () => { if (!frame && !ed.closed) frame = requestAnimationFrame(render); };
  ed.toScreen = (x, y) => [x * ed.zoom + ed.panX, y * ed.zoom + ed.panY];
  ed.fromScreen = (x, y) => [(x - ed.panX) / ed.zoom, (y - ed.panY) / ed.zoom];
  ed.eventPoint = (e) => {
    const r = screen.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  ed.zoomTo = (zoom, at = [stage.clientWidth / 2, stage.clientHeight / 2]) => {
    const [x, y] = ed.fromScreen(...at);
    ed.zoom = Math.max(0.02, Math.min(256, zoom));
    ed.panX = at[0] - x * ed.zoom;
    ed.panY = at[1] - y * ed.zoom;
    ed.redraw();
  };
  ed.fit = (box) => {
    const b = box || ed.artboardBox(ed.doc.artboards[ed.artboard]);
    const w = stage.clientWidth - RULER - 60, h = stage.clientHeight - RULER - 60;
    ed.zoom = Math.max(0.02, Math.min(64, w / (b[2] - b[0] || 1), h / (b[3] - b[1] || 1)));
    ed.panX = RULER + (stage.clientWidth - RULER) / 2 - ((b[0] + b[2]) / 2) * ed.zoom;
    ed.panY = RULER + (stage.clientHeight - RULER) / 2 - ((b[1] + b[3]) / 2) * ed.zoom;
    ed.redraw();
  };
  ed.artboardBox = (a) => [a.x, a.y, a.x + a.w, a.y + a.h];

  const css = (name) => getComputedStyle(root).getPropertyValue(name).trim();
  let colors = null;
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  const rescheme = () => { colors = null; ed.redraw(); };
  scheme.addEventListener("change", rescheme);
  let pixelCanvas = null;

  function drawArtwork(target, k, visible) {
    const view = { images: (n) => ed.images.get(n.parts.join()), k, visible };
    for (const layer of ed.doc.layers) {
      if (layer.hidden) continue;
      draw(target, ir.build(layer, ed.env), view);
    }
  }

  function render() {
    frame = 0;
    if (ed.closed) return;
    const dpr = devicePixelRatio || 1, w = stage.clientWidth, h = stage.clientHeight;
    if (screen.width !== Math.round(w * dpr) || screen.height !== Math.round(h * dpr)) {
      screen.width = Math.round(w * dpr);
      screen.height = Math.round(h * dpr);
    }
    colors ||= { bg: css("--bg"), accent: css("--accent"), surface: css("--surface"), muted: css("--muted"), border: css("--border"), text: css("--text") };
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, screen.width, screen.height);
    ctx.setTransform(dpr * ed.zoom, 0, 0, dpr * ed.zoom, dpr * ed.panX, dpr * ed.panY);
    const visible = [...ed.fromScreen(0, 0), ...ed.fromScreen(w, h)];
    for (const a of ed.doc.artboards) {
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,.22)";
      ctx.shadowBlur = 12 * dpr;
      ctx.fillStyle = a.bg || "#ffffff";
      ctx.fillRect(a.x, a.y, a.w, a.h);
      ctx.restore();
    }
    if (ed.show.outline) {
      ctx.strokeStyle = "#555";
      ctx.lineWidth = 1 / ed.zoom;
      const trace = (node) => {
        if (node.hidden) return;
        if (node.children && !node.bool) node.children.forEach(trace);
        else ctx.stroke(new Path2D(g.toD(ir.geometry(node, ed.env), 4)));
      };
      ed.doc.layers.forEach(trace);
    } else if (ed.show.pixels && ed.zoom > 1) {
      // What a 1× export would look like, magnified without smoothing.
      pixelCanvas ||= document.createElement("canvas");
      const x0 = Math.floor(visible[0]), y0 = Math.floor(visible[1]);
      pixelCanvas.width = Math.min(4096, Math.ceil(visible[2]) - x0);
      pixelCanvas.height = Math.min(4096, Math.ceil(visible[3]) - y0);
      const small = pixelCanvas.getContext("2d");
      small.setTransform(1, 0, 0, 1, -x0, -y0);
      drawArtwork(small, 1, visible);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(pixelCanvas, x0, y0);
      ctx.imageSmoothingEnabled = true;
    } else drawArtwork(ctx, dpr * ed.zoom, visible);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawOverlay(w, h);
  }

  const lineAt = (x0, y0, x1, y1) => { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); };

  // pathOutline strokes subpaths given in document coordinates.
  ed.pathOutline = (subs, color = colors.accent, width = 1) => {
    const screenSubs = g.mapSubs(subs, (x, y) => ed.toScreen(x, y));
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke(new Path2D(g.toD(screenSubs, 2)));
  };
  ed.dot = (x, y, filled, round, size = 6) => {
    const [sx, sy] = ed.toScreen(x, y);
    ctx.fillStyle = filled ? colors.accent : "#ffffff";
    ctx.strokeStyle = colors.accent;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (round) ctx.arc(sx, sy, size / 2, 0, Math.PI * 2);
    else ctx.rect(sx - size / 2, sy - size / 2, size, size);
    ctx.fill();
    ctx.stroke();
  };
  ed.lineDoc = (x0, y0, x1, y1, color = colors.accent) => { ctx.strokeStyle = color; ctx.lineWidth = 1; lineAt(...ed.toScreen(x0, y0), ...ed.toScreen(x1, y1)); };
  ed.label = (x, y, value) => {
    const [sx, sy] = ed.toScreen(x, y);
    ctx.font = "12px system-ui";
    const wide = ctx.measureText(value).width;
    ctx.fillStyle = colors.accent;
    ctx.fillRect(sx + 10, sy + 10, wide + 10, 18);
    ctx.fillStyle = "#fff";
    ctx.fillText(value, sx + 15, sy + 23);
  };

  function drawOverlay(w, h) {
    ctx.save();
    // Artboard names and bleed.
    ctx.font = "11px system-ui";
    ed.doc.artboards.forEach((a, i) => {
      const [x, y] = ed.toScreen(a.x, a.y);
      ctx.fillStyle = i === ed.artboard ? colors.accent : colors.muted;
      ctx.fillText(a.name, x, y - 5);
      if (ed.doc.bleed) {
        ctx.strokeStyle = "#e0442e";
        ctx.lineWidth = 1;
        ctx.strokeRect(...ed.toScreen(a.x - ed.doc.bleed, a.y - ed.doc.bleed), (a.w + ed.doc.bleed * 2) * ed.zoom, (a.h + ed.doc.bleed * 2) * ed.zoom);
      }
    });
    if (ed.show.grid || (ed.show.pixels && ed.zoom > 6)) {
      const step = ed.show.pixels && ed.zoom > 6 ? 1 : ed.doc.grid;
      if (step * ed.zoom >= 5) {
        const a = ed.doc.artboards[ed.artboard];
        ctx.strokeStyle = "rgba(100,130,200,.28)";
        ctx.lineWidth = 1;
        for (let x = 0; x <= a.w + 1e-6; x += step) lineAt(...ed.toScreen(a.x + x, a.y), ...ed.toScreen(a.x + x, a.y + a.h));
        for (let y = 0; y <= a.h + 1e-6; y += step) lineAt(...ed.toScreen(a.x, a.y + y), ...ed.toScreen(a.x + a.w, a.y + y));
      }
    }
    if (ed.show.guides) {
      ctx.strokeStyle = "#17b5c9";
      ctx.lineWidth = 1;
      for (const guide of ed.doc.guides) {
        const [x, y] = ed.toScreen(guide.pos, guide.pos);
        if (guide.axis === "x") lineAt(x, 0, x, h);
        else lineAt(0, y, w, y);
      }
    }
    // Smart guides.
    ctx.strokeStyle = "#e5398f";
    for (const s of ed.guidesNow) {
      const [x, y] = ed.toScreen(s.pos, s.pos);
      if (s.axis === "x") lineAt(x, 0, x, h);
      else lineAt(0, y, w, y);
    }
    TOOLS[ed.tool].overlay?.(ed);
    ctx.restore();
    if (ed.show.rulers) rulers(w, h);
  }

  function rulers(w, h) {
    const unit = ed.doc.unit, a = ed.doc.artboards[ed.artboard];
    const raw = 60 / ed.zoom / model.UNITS[unit], p = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 5, 10].map((m) => m * p).find((v) => v >= raw) * model.UNITS[unit];
    ctx.fillStyle = colors.surface;
    ctx.fillRect(0, 0, w, RULER);
    ctx.fillRect(0, 0, RULER, h);
    ctx.strokeStyle = colors.border;
    lineAt(0, RULER + 0.5, w, RULER + 0.5);
    lineAt(RULER + 0.5, 0, RULER + 0.5, h);
    ctx.fillStyle = colors.muted;
    ctx.strokeStyle = colors.muted;
    ctx.font = "9px system-ui";
    for (const axis of ["x", "y"]) {
      const origin = axis === "x" ? a.x : a.y, pan = axis === "x" ? ed.panX : ed.panY, size = axis === "x" ? w : h;
      const first = Math.floor((-pan / ed.zoom - origin) / step);
      for (let i = first; ; i++) {
        const value = origin + i * step, s = value * ed.zoom + pan;
        if (s > size) break;
        if (s < RULER) continue;
        const name = String(+((i * step) / model.UNITS[unit]).toFixed(3));
        if (axis === "x") {
          lineAt(s + 0.5, 12, s + 0.5, RULER);
          ctx.fillText(name, s + 3, 10);
        } else {
          lineAt(12, s + 0.5, RULER, s + 0.5);
          ctx.save();
          ctx.translate(10, s + 3);
          ctx.rotate(Math.PI / 2);
          ctx.fillText(name, 0, 0);
          ctx.restore();
        }
      }
    }
    ctx.fillStyle = colors.surface;
    ctx.fillRect(0, 0, RULER, RULER);
  }
  ed.RULER = RULER;

  // ---- Selection --------------------------------------------------------
  const container = () => {
    const found = ed.isolate && model.find(ed.doc, ed.isolate);
    return found ? found.node : null;
  };
  // units are the things a click selects: members of layers, or of the group
  // being edited on its own.
  ed.units = () => {
    const out = [];
    const add = (list) => {
      for (const n of list) {
        if (n.hidden || n.locked) continue;
        if (n.type === "layer") add(n.children);
        else out.push(n);
      }
    };
    const own = container();
    add(own ? own.children : ed.doc.layers);
    return out;
  };
  // selected returns the chosen nodes in drawing order, bottom first.
  ed.selected = () => {
    const out = [];
    model.walk(ed.doc.layers, (n) => {
      if (!ed.sel.has(n.id)) return true;
      out.push(n);
      return false;
    });
    return out;
  };
  ed.select = (ids, keepPoints = false) => {
    ed.sel = new Set(ids);
    if (!keepPoints) ed.points.clear();
    const first = ed.selected()[0];
    if (first) {
      const style = model.mainStyle(first);
      if (style) ed.style = model.copyStyle(style);
      const found = model.find(ed.doc, first.id);
      const layer = found?.parents.filter((p) => p.type === "layer").at(-1);
      if (layer) ed.layerId = layer.id;
    }
    ed.refresh();
  };
  ed.selectionBox = () => {
    const nodes = ed.selected();
    return nodes.length ? model.boundsOfAll(nodes, ed.doc, ed.env) : null;
  };

  ed.hitNode = (node, x, y, tol) => {
    if (node.hidden) return false;
    if (node.children && !node.bool) {
      if (node.clip && node.children.length && !g.inside(ir.geometry(node.children.at(-1), ed.env).map((s) => g.flatten(s, tol)), x, y)) return false;
      return node.children.some((c) => ed.hitNode(c, x, y, tol));
    }
    const subs = ir.geometry(node, ed.env);
    const box = g.boundsOf(subs);
    const wide = Math.max(0, ...(node.style?.strokes || []).map((s) => (s.paint ? s.width : 0)));
    if (node.type === "text" || node.type === "image" || node.type === "use") {
      const b = model.bounds(node, ed.doc, ed.env);
      return x >= b[0] - tol && x <= b[2] + tol && y >= b[1] - tol && y <= b[3] + tol;
    }
    const reach = tol + wide / 2;
    if (x < box[0] - reach || x > box[2] + reach || y < box[1] - reach || y > box[3] + reach) return false;
    const filled = (node.style || model.mainStyle(node))?.fills.some((f) => f.paint);
    if (filled && g.inside(subs.map((s) => g.flatten(s, tol / 2)), x, y, node.rule)) return true;
    return g.nearest(subs, x, y).d <= reach;
  };
  ed.hit = (x, y) => {
    const tol = 4 / ed.zoom, units = ed.units();
    for (let i = units.length - 1; i >= 0; i--) if (ed.hitNode(units[i], x, y, tol)) return units[i];
    return null;
  };
  // deepHit finds the path under the pointer, inside groups too.
  ed.deepHit = (x, y) => {
    const tol = 5 / ed.zoom;
    let found = null;
    const look = (node) => {
      if (node.hidden || node.locked) return;
      if (node.children) node.children.forEach(look);
      else if (ed.hitNode(node, x, y, tol)) found = node;
    };
    ed.units().forEach(look);
    return found;
  };

  // add puts a new node into the active layer or the isolated group.
  ed.add = (node) => {
    let target = container();
    if (!target) {
      const found = model.find(ed.doc, ed.layerId);
      target = found?.node.type === "layer" ? found.node : ed.doc.layers.at(-1);
    }
    if (target.locked || target.hidden) throw new Error("The current layer is locked or hidden");
    target.children.push(node);
    return node;
  };
  ed.removeNodes = (ids) => {
    const prune = (list) => {
      for (let i = list.length - 1; i >= 0; i--) {
        const n = list[i];
        if (ids.has(n.id)) list.splice(i, 1);
        else if (n.children) {
          prune(n.children);
          if (!n.children.length && n.type === "group") list.splice(i, 1);
        }
      }
    };
    prune(ed.doc.layers);
    if (!ed.doc.layers.length) ed.doc.layers.push(model.layer("Layer 1"));
  };

  // ---- Snapping ---------------------------------------------------------
  // targets are the x and y values worth snapping to, excluding some nodes.
  ed.snapTargets = (skip = new Set()) => {
    const xs = [], ys = [];
    const box = (b) => { xs.push(b[0], (b[0] + b[2]) / 2, b[2]); ys.push(b[1], (b[1] + b[3]) / 2, b[3]); };
    if (ed.show.smart) {
      for (const a of ed.doc.artboards) box(ed.artboardBox(a));
      const units = ed.units();
      for (const n of units.slice(-400)) if (!skip.has(n.id)) box(model.bounds(n, ed.doc, ed.env));
    }
    if (ed.show.guides) for (const guide of ed.doc.guides) (guide.axis === "x" ? xs : ys).push(guide.pos);
    return { xs, ys };
  };
  // snap moves a point (or the best of several x and y values) onto targets.
  ed.snapValues = (xs, ys, targets) => {
    ed.guidesNow = [];
    if (!ed.show.snap) return [0, 0];
    const reach = 6 / ed.zoom;
    const one = (values, list, axis) => {
      let best = reach, delta = 0, at = null;
      for (const v of values) {
        for (const t of list) if (Math.abs(t - v) < best) { best = Math.abs(t - v); delta = t - v; at = t; }
      }
      if (at !== null) { ed.guidesNow.push({ axis, pos: at }); return delta; }
      if (ed.options.pixelSnap) return Math.round(values[0]) - values[0];
      if (ed.show.grid) {
        const a = ed.doc.artboards[ed.artboard], origin = axis === "x" ? a.x : a.y, step = ed.doc.grid;
        for (const v of values) {
          const near = origin + Math.round((v - origin) / step) * step;
          if (Math.abs(near - v) < reach) return near - v;
        }
      }
      return 0;
    };
    return [one(xs, targets.xs, "x"), one(ys, targets.ys, "y")];
  };
  ed.snap = (x, y, targets = ed.snapTargets()) => {
    const [dx, dy] = ed.snapValues([x], [y], targets);
    return [x + dx, y + dy];
  };

  // ---- Undo and saving --------------------------------------------------
  const snapshot = (label) => ({ label, json: JSON.stringify(ed.doc), sel: [...ed.sel] });
  let history = [snapshot("Open")], at = 0, saveTimer = 0, change = 0;
  ed.history = () => ({ entries: history, at });
  ed.commit = (label) => {
    ed.invalidate();
    history.length = at + 1;
    history.push(snapshot(label));
    at++;
    let bytes = history.reduce((n, h) => n + h.json.length * 2, 0);
    while (history.length > 2 && (history.length > 200 || bytes > MAX_HISTORY_BYTES)) { bytes -= history.shift().json.length * 2; at--; }
    ed.changed();
  };
  ed.changed = () => {
    change++;
    ed.dirty = true;
    saved.textContent = "Not saved yet";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => ed.save(), 1200);
    ed.loadAssets();
    ed.refresh();
  };
  ed.go = (index) => {
    if (index < 0 || index >= history.length) return;
    at = index;
    ed.doc = JSON.parse(history[at].json);
    ed.sel = new Set(history[at].sel.filter((s) => model.find(ed.doc, s)));
    ed.points.clear();
    if (ed.isolate && !model.find(ed.doc, ed.isolate)) ed.isolate = null;
    if (!model.find(ed.doc, ed.layerId)) ed.layerId = ed.doc.layers.at(-1).id;
    ed.artboard = Math.min(ed.artboard, ed.doc.artboards.length - 1);
    TOOLS[ed.tool].cancel?.(ed);
    ed.invalidate();
    ed.changed();
  };
  ed.undo = () => { if (!TOOLS[ed.tool].undo?.(ed)) ed.go(at - 1); };
  ed.redo = () => ed.go(at + 1);

  const thumbnail = () => {
    const a = ed.doc.artboards[0];
    const k = Math.min(1, 220 / a.w, 140 / a.h);
    const c = io.rasterise(ed, ed.artboardBox(a), k, a.bg || "#ffffff");
    const url = c.toDataURL("image/webp", 0.8);
    return url.length < 150000 ? url : undefined;
  };
  ed.save = async (label) => {
    clearTimeout(saveTimer);
    while (ed.saving) await ed.saving;
    if (!ed.dirty && label === undefined) return;
    const sending = change;
    ed.saving = (async () => {
      try {
        saved.textContent = "Saving…";
        const result = await api.update(id, {
          content: model.serialize(ed.doc), blobs: model.imageParts(ed.doc), revision: ed.revision, thumb: thumbnail(),
          ...(label === undefined ? {} : { version: label }),
        });
        ed.revision = result.revision;
        if (sending === change) { ed.dirty = false; saved.textContent = "Saved"; }
      } catch (e) {
        saved.textContent = "Not saved";
        toast(e.message, true);
        if (label !== undefined) throw e;
      } finally {
        ed.saving = null;
      }
    })();
    await ed.saving;
  };
  ed.saveSettings = () => api.putSettings(ed.settings).catch((e) => toast(e.message, true));

  // ---- Tools and panels -------------------------------------------------
  const side_ = panels(ed);
  ed.refresh = () => {
    side_.refresh();
    toolButtons(ed);
    toolOptions(ed);
    const n = ed.selected().length;
    status.textContent = `${Math.round(ed.zoom * 100)}%  ·  ${ed.doc.artboards[ed.artboard].name}  ·  ${n ? n + " selected" : model.count(ed.doc) - ed.doc.layers.length + " objects"}${ed.isolate ? "  ·  editing a group (Esc to leave)" : ""}`;
    ed.redraw();
  };
  ed.setTool = (name) => {
    if (!TOOLS[name]) return;
    TOOLS[ed.tool].leave?.(ed);
    ed.tool = name;
    ed.guidesNow = [];
    screen.dataset.tool = name;
    ed.refresh();
  };

  // ---- Pointer ----------------------------------------------------------
  let gesture = null, spaceHeld = false;
  const info = (e) => {
    const s = ed.eventPoint(e);
    const [x, y] = ed.fromScreen(...s);
    return { x, y, sx: s[0], sy: s[1], shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, pressure: e.pointerType === "pen" ? e.pressure : 0.5, pen: e.pointerType === "pen", detail: e.detail, event: e };
  };
  const guarded = (fn) => {
    try { fn(); } catch (e) { toast(e.message, true); gesture = null; ed.go(at); }
  };
  screen.onpointerdown = (e) => {
    closeMenu();
    ed.finishText?.();
    screen.focus();
    screen.setPointerCapture(e.pointerId);
    const p = info(e);
    if (e.button === 1 || spaceHeld || ed.tool === "hand") {
      const from = [p.sx - ed.panX, p.sy - ed.panY];
      gesture = { move: (q) => { ed.panX = q.sx - from[0]; ed.panY = q.sy - from[1]; } };
      return;
    }
    if (e.button !== 0) return;
    // Dragging out of a ruler makes a guide.
    if (ed.show.rulers && (p.sx < RULER || p.sy < RULER)) {
      const guide = { axis: p.sx < RULER ? "x" : "y", pos: 0 };
      ed.doc.guides.push(guide);
      gesture = {
        move: (q) => { guide.pos = ed.options.pixelSnap ? Math.round(guide.axis === "x" ? q.x : q.y) : guide.axis === "x" ? q.x : q.y; },
        up: (q) => {
          if ((guide.axis === "x" ? q.sx : q.sy) < RULER) ed.doc.guides.splice(ed.doc.guides.indexOf(guide), 1);
          else ed.commit("Add guide");
        },
      };
      return;
    }
    guarded(() => { gesture = TOOLS[ed.tool].down?.(ed, p) || null; });
    ed.redraw();
  };
  screen.onpointermove = (e) => {
    const p = info(e);
    ed.pointer = p;
    if (gesture) guarded(() => gesture?.move?.(p));
    else TOOLS[ed.tool].hover?.(ed, p);
    ed.redraw();
  };
  screen.onpointerup = (e) => {
    const done = gesture;
    gesture = null;
    if (done) guarded(() => done.up?.(info(e)));
    ed.guidesNow = [];
    ed.redraw();
  };
  screen.onpointercancel = () => { gesture = null; ed.go(at); };
  screen.ondblclick = (e) => guarded(() => TOOLS[ed.tool].double?.(ed, info(e)));
  screen.onwheel = (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) ed.zoomTo(ed.zoom * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0025)), ed.eventPoint(e));
    else {
      const k = e.deltaMode ? 30 : 1;
      ed.panX -= (e.shiftKey ? e.deltaY : e.deltaX) * k;
      ed.panY -= (e.shiftKey ? 0 : e.deltaY) * k;
      ed.redraw();
    }
    ed.finishText?.();
  };

  // ---- Keyboard and clipboard -------------------------------------------
  const typing = (t) => t.closest?.("input, textarea, select, dialog, [contenteditable=true]");
  const keydown = (e) => {
    if (typing(e.target)) return;
    if (e.code === "Space") { spaceHeld = true; e.preventDefault(); return; }
    if (e.key === "Escape") {
      closeMenu();
      if (TOOLS[ed.tool].escape?.(ed)) return;
      if (ed.sel.size) ed.select([]);
      else if (ed.isolate) { const was = ed.isolate; ed.isolate = null; ed.select([was]); }
      return;
    }
    if (e.key === "Enter" && TOOLS[ed.tool].enter) { TOOLS[ed.tool].enter(ed); e.preventDefault(); return; }
    runKey(ed, e);
  };
  const keyup = (e) => { if (e.code === "Space") spaceHeld = false; };
  const paste = (e) => {
    if (typing(e.target)) return;
    e.preventDefault();
    io.paste(ed, e.clipboardData).catch((err) => toast(err.message, true));
  };
  const drop = (e) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) io.place(ed, file, ed.fromScreen(...ed.eventPoint(e))).catch((err) => toast(err.message, true));
  };
  const unload = (e) => { if (ed.dirty) { ed.save(); e.preventDefault(); } };
  addEventListener("keydown", keydown);
  addEventListener("keyup", keyup);
  addEventListener("paste", paste);
  addEventListener("beforeunload", unload);
  stage.addEventListener("drop", drop);
  const observer = new ResizeObserver(() => ed.redraw());
  observer.observe(stage);

  try { await io.loadFonts(); } catch { /* bundled fonts still work */ }
  menus(ed);
  screen.dataset.tool = ed.tool;
  await ed.loadAssets();
  ed.refresh();
  ed.fit();
  ed.refresh();
  window.vectorEditor = ed; // for tests

  return async () => {
    ed.finishText?.();
    TOOLS[ed.tool].leave?.(ed);
    closeMenu();
    removeEventListener("keydown", keydown);
    removeEventListener("keyup", keyup);
    removeEventListener("paste", paste);
    removeEventListener("beforeunload", unload);
    scheme.removeEventListener("change", rescheme);
    observer.disconnect();
    await ed.save();
    ed.closed = true;
    delete window.vectorEditor;
  };
}

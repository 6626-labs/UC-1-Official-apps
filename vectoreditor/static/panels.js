// The panels on the right: properties and type, appearance and colour,
// layers, artboards, swatches, symbols, styles and history.
import * as g from "./core.js";
import * as model from "./model.js";
import * as ir from "./ir.js";
import * as text from "./text.js";
import { draw } from "./draw.js";
import { el, button, toast } from "./ui.js";
import { num, choose, check, colorInput, field, pair, row, heading, small, round } from "./forms.js";
import { align, distribute, pathfinder, makeSymbol, editSymbol, makePattern, effectDialog, effectName, addArtboard } from "./commands.js";
import { editText } from "./tools.js";

const attempt = (fn) => () => { try { fn(); } catch (e) { toast(e.message, true); } };

// ---- Properties -----------------------------------------------------------

function geometryFields(ed, nodes) {
  const unit = ed.doc.unit;
  const a = ed.doc.artboards[ed.artboard];
  const box = ed.selectionBox();
  const w = box[2] - box[0], h = box[3] - box[1];
  const apply = (matrix, label) => {
    for (const n of nodes) model.transformNode(n, matrix, !!ed.settings.scaleStrokes);
    ed.commit(label);
  };
  const keep = ed.options.keepRatio;
  const value = (v) => model.toUnit(v, unit);
  const px = (v) => model.fromUnit(v, unit);
  return [
    pair(
      field("X", num(value(box[0] - a.x), (v) => apply(g.translation(px(v) + a.x - box[0], 0), "Move"))),
      field("Y", num(value(box[1] - a.y), (v) => apply(g.translation(0, px(v) + a.y - box[1]), "Move"))),
      field("Width", num(value(w), (v) => { if (v > 0 && w > 0) apply(g.scaling(px(v) / w, keep ? px(v) / w : 1, box[0], box[1]), "Resize"); })),
      field("Height", num(value(h), (v) => { if (v > 0 && h > 0) apply(g.scaling(keep ? px(v) / h : 1, px(v) / h, box[0], box[1]), "Resize"); })),
    ),
    check("Keep proportions", keep, (v) => { ed.options.keepRatio = v; }),
    field("Rotate by", num(0, (v) => apply(g.rotation(v, box[0] + w / 2, box[1] + h / 2), "Rotate"))),
  ];
}

function shapeFields(ed, node) {
  const s = node.shape;
  const set = (key, v) => { s[key] = v; model.rebuild(node); ed.commit("Edit shape"); };
  const out = [heading({ rect: "Rectangle", ellipse: "Ellipse", polygon: "Polygon", star: "Star" }[s.kind])];
  if (s.kind === "rect") {
    const radii = Array.isArray(s.r) ? s.r : [s.r, s.r, s.r, s.r];
    out.push(field("Corner radius (all)", num(radii[0], (v) => set("r", Math.max(0, v)), { min: 0 })));
    out.push(pair(...["Top left", "Top right", "Bottom right", "Bottom left"].map((name, i) => field(name, num(radii[i], (v) => { const next = [...radii]; next[i] = Math.max(0, v); set("r", next); }, { min: 0 })))));
  }
  if (s.kind === "polygon" || s.kind === "star") out.push(field(s.kind === "star" ? "Points" : "Sides", num(s.sides, (v) => set("sides", Math.round(Math.max(3, Math.min(60, v)))), { min: 3, max: 60 })));
  if (s.kind === "star") out.push(field("Inner radius", num(s.inner, (v) => set("inner", Math.max(0.02, Math.min(1, v))), { min: 0.02, max: 1, step: 0.05 })));
  return out;
}

function textFields(ed, texts) {
  const first = texts[0];
  const set = (key, v) => {
    for (const t of texts) t[key] = v;
    ed.textSettings = { ...ed.textSettings, [key]: v };
    text.load(texts).then(() => ed.commit("Type " + key)).catch((e) => toast(e.message, true));
  };
  if (!["font", "weight", "italic", "size", "leading", "align"].every((k) => ed.textSettings?.[k] !== undefined)) {
    ed.textSettings = { font: first.font, weight: first.weight, italic: first.italic, size: first.size, leading: first.leading, align: first.align };
  }
  const out = [heading("Type")];
  if (texts.length === 1) out.push(button("Edit text", () => editText(ed, first)));
  out.push(
    field("Font", choose(text.families(), first.font, (v) => set("font", v))),
    pair(
      field("Style", choose([["400", "Regular"], ["700", "Bold"], ["400i", "Italic"], ["700i", "Bold italic"]], first.weight + (first.italic ? "i" : ""), (v) => { for (const t of texts) t.italic = v.endsWith("i"); set("weight", parseInt(v, 10)); })),
      field("Size", num(first.size, (v) => set("size", v), { min: 0.1, max: 4000 })),
      field("Leading ×", num(first.leading, (v) => set("leading", v), { min: 0.1, max: 10, step: 0.05 })),
      field("Tracking", num(first.tracking, (v) => set("tracking", v), { min: -500, max: 2000, step: 10 })),
    ),
    field("Align", choose([["left", "Left"], ["center", "Centre"], ["right", "Right"], ["justify", "Justify"]], first.align, (v) => set("align", v))),
    check("Kerning", first.kerning, (v) => set("kerning", v)),
    check("Ligatures", first.ligatures, (v) => set("ligatures", v)),
  );
  if (texts.every((t) => t.path)) out.push(pair(field("Start along path %", num((first.start || 0) * 100, (v) => set("start", v / 100), { min: -100, max: 100 })), field("Raise", num(first.shift || 0, (v) => set("shift", v)))));
  else if (texts.every((t) => t.width)) {
    out.push(pair(field("Box width", num(first.width, (v) => set("width", v), { min: 1 })), field("Box height", num(first.height, (v) => set("height", v), { min: 0 }))));
    if (texts.length === 1 && ir.textSubs(first, ed.env).overflow && !first.next) out.push(el("p", { className: "warn", textContent: "Some text does not fit. Make the box taller or link it to another box." }));
  }
  return out;
}

function multiFields(ed, nodes) {
  const icons = { left: "⇤", center: "↔", right: "⇥", top: "⤒", middle: "↕", bottom: "⤓" };
  const out = [heading("Align"), el("div", { className: "row tight" }, ...Object.entries(icons).map(([how, mark]) => small(mark, attempt(() => align(ed, how)), "Align " + how)))];
  if (nodes.length > 1) {
    out.push(field("Align to", choose([["selection", "Selection"], ["artboard", "Artboard"]], ed.options.alignTo || "selection", (v) => { ed.options.alignTo = v; })));
    out.push(el("div", { className: "row tight" },
      small("Centres ↔", attempt(() => distribute(ed, "x", false)), "Distribute centres across"), small("Centres ↕", attempt(() => distribute(ed, "y", false)), "Distribute centres down"),
      small("Gaps ↔", attempt(() => distribute(ed, "x", true)), "Even gaps across"), small("Gaps ↕", attempt(() => distribute(ed, "y", true)), "Even gaps down")));
    out.push(heading("Pathfinder"), el("div", { className: "row tight" }, ...["unite", "subtract", "intersect", "exclude", "divide", "trim", "merge"].map((op) => small(op[0].toUpperCase() + op.slice(1), attempt(() => pathfinder(ed, op))))));
  }
  return out;
}

function artboardFields(ed) {
  const a = ed.doc.artboards[ed.artboard];
  const unit = ed.doc.unit;
  const set = (key, v) => { a[key] = v; ed.commit("Artboard"); };
  const name = el("input", { value: a.name, maxLength: 80, onchange: () => set("name", name.value.trim() || "Artboard") });
  const preset = choose([["", "Choose a size…"], ...model.PRESETS.map((p, i) => [String(i), p[0]])], "", (v) => {
    if (v === "") return;
    const [, w, h, u] = model.PRESETS[+v];
    a.w = model.fromUnit(w, u); a.h = model.fromUnit(h, u);
    ed.commit("Artboard size");
  });
  return [
    heading("Artboard"), field("Name", name), field("Preset", preset),
    pair(field(`Width (${unit})`, num(model.toUnit(a.w, unit), (v) => set("w", Math.max(1, model.fromUnit(v, unit))), { min: 0 })),
      field(`Height (${unit})`, num(model.toUnit(a.h, unit), (v) => set("h", Math.max(1, model.fromUnit(v, unit))), { min: 0 }))),
    field("Background", colorInput(a.bg || "#ffffff", (v) => set("bg", v))),
    row(button("New artboard", () => addArtboard(ed)), ed.doc.artboards.length > 1 ? button("Remove", () => {
      ed.doc.artboards.splice(ed.artboard, 1);
      ed.artboard = 0;
      ed.commit("Remove artboard");
    }) : null),
  ];
}

function properties(ed) {
  const nodes = ed.selected();
  if (!nodes.length) return artboardFields(ed);
  const out = geometryFields(ed, nodes);
  if (nodes.length === 1 && nodes[0].shape) out.push(...shapeFields(ed, nodes[0]));
  const texts = nodes.flatMap(model.leaves).filter((n) => n.type === "text");
  if (texts.length) out.push(...textFields(ed, texts));
  out.push(...multiFields(ed, nodes));
  return out;
}

// ---- Appearance -----------------------------------------------------------

const KINDS = [["none", "None"], ["solid", "Colour"], ["linear", "Linear gradient"], ["radial", "Radial gradient"], ["pattern", "Pattern"]];

// styledNodes are the nodes whose appearance the panel edits.
const styledNodes = (ed) => ed.selected().flatMap((n) => (n.bool ? [n] : model.leaves(n))).filter((n) => n.style);

// change applies fn to the current style and to every selected object.
function change(ed, label, fn) {
  const nodes = styledNodes(ed);
  fn(ed.style, null);
  for (const n of nodes) fn(n.style, n);
  if (nodes.length) ed.commit(label);
  else ed.refresh();
}

function newPaint(ed, kind, old, node) {
  const colour = old?.color || old?.stops?.[0]?.color || "#1273de";
  if (kind === "none") return null;
  if (kind === "solid") return model.solid(colour, old?.a ?? 1);
  if (kind === "pattern") {
    const first = Object.keys(ed.doc.patterns)[0];
    if (!first) throw new Error("Make a pattern first: Object ▸ New pattern from selection");
    return { type: "pattern", pattern: first, scale: 1, angle: 0 };
  }
  const b = node ? model.bounds(node, ed.doc, ed.env) : [0, 0, 100, 100];
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  const stops = old?.stops ? structuredClone(old.stops) : [{ o: 0, color: colour, a: 1 }, { o: 1, color: "#14161a", a: 1 }];
  return kind === "linear" ? { type: "linear", stops, x1: b[0], y1: cy, x2: b[2], y2: cy }
    : { type: "radial", stops, x1: cx, y1: cy, x2: Math.max(b[2], cx + 1), y2: cy };
}

function paintEditor(ed, key, index, item) {
  const paint = item.paint;
  const label = key === "fills" ? "Fill" : "Stroke";
  // set changes this entry's paint on every object that has such an entry.
  const set = (fn, name = label) => attempt(() => change(ed, name, (style, node) => {
    const entry = style[key][index];
    if (entry) entry.paint = fn(entry.paint, node);
  }))();
  const out = [field(label + " type", choose(KINDS, paint?.type || "none", (kind) => set((old, node) => newPaint(ed, kind, old, node))))];
  if (paint?.type === "solid") {
    const colour = (v) => set(() => model.solid(v, paint.a));
    const hex = el("input", { value: paint.color, maxLength: 7, ariaLabel: label + " hex colour", onchange: () => { const v = hex.value.startsWith("#") ? hex.value : "#" + hex.value; if (/^#[0-9a-fA-F]{6}$/.test(v)) colour(v.toLowerCase()); else toast("Write a colour as #rrggbb", true); } });
    const rgb = model.hexToRgb(paint.color);
    out.push(el("div", { className: "row nowrap" }, colorInput(paint.color, colour, label + " colour"), hex),
      el("div", { className: "row nowrap" }, ...["R", "G", "B"].map((c, i) => { const input = num(rgb[i], (v) => { const next = [...rgb]; next[i] = v; colour(model.rgbToHex(...next)); }, { min: 0, max: 255, step: 1, ariaLabel: c }); input.title = c; return input; })),
      field("Alpha %", num(paint.a * 100, (v) => set((p) => ({ ...p, a: v / 100 })), { min: 0, max: 100 })),
      swatchRow(ed, (s) => set(() => ({ type: "solid", color: s.color, a: 1, ...(s.global ? { global: s.id } : {}) }))));
  } else if (paint?.type === "linear" || paint?.type === "radial") {
    const stops = (fn) => set((p) => {
      const next = structuredClone(p);
      if (next?.stops) { fn(next.stops); next.stops.sort((a, b) => a.o - b.o); }
      return next;
    }, "Gradient");
    const preview = el("div", { className: "gradientpreview" });
    preview.style.background = `linear-gradient(90deg, ${paint.stops.map((s) => `${s.color}${Math.round((s.a ?? 1) * 255).toString(16).padStart(2, "0")} ${s.o * 100}%`).join(", ")})`;
    out.push(preview, ...paint.stops.map((stop, i) => el("div", { className: "row nowrap" },
      colorInput(stop.color, (v) => stops((s) => { s[i].color = v; delete s[i].global; }), "Stop colour"),
      num(Math.round(stop.o * 100), (v) => stops((s) => { s[i].o = v / 100; }), { min: 0, max: 100, ariaLabel: "Stop position", title: "Position %" }),
      num(Math.round((stop.a ?? 1) * 100), (v) => stops((s) => { s[i].a = v / 100; }), { min: 0, max: 100, ariaLabel: "Stop alpha", title: "Alpha %" }),
      small("×", () => stops((s) => { if (s.length > 2) s.splice(i, 1); }), "Remove stop"))),
      row(button("Add stop", () => stops((s) => s.push({ o: 0.5, color: model.mixColor(s[0].color, s.at(-1).color, 0.5), a: 1 }))),
        button("Reverse", () => stops((s) => s.forEach((x) => { x.o = 1 - x.o; })))),
      el("p", { className: "hint", textContent: "Drag on the canvas with the Gradient tool (G)." }));
  } else if (paint?.type === "pattern") {
    out.push(field("Pattern", choose(Object.entries(ed.doc.patterns).map(([k, p]) => [k, p.name]), paint.pattern, (v) => set((p) => ({ ...p, pattern: v })))),
      pair(field("Scale %", num((paint.scale || 1) * 100, (v) => set((p) => ({ ...p, scale: v / 100 })), { min: 1, max: 2000 })),
        field("Angle", num(paint.angle || 0, (v) => set((p) => ({ ...p, angle: v }))))));
  }
  return out;
}

const PROFILES = {
  uniform: null,
  taper: [[0, 0.05], [0.5, 1.4], [1, 0.05]],
  start: [[0, 0.05], [1, 1]],
  end: [[0, 1], [1, 0.05]],
  swell: [[0, 0.4], [0.5, 1.6], [1, 0.4]],
};

function strokeFields(ed, index, s) {
  const set = (key, v) => change(ed, "Stroke " + key, (style) => { const entry = style.strokes[index]; if (entry) { if (v === undefined) delete entry[key]; else entry[key] = v; } });
  const profile = Object.keys(PROFILES).find((k) => JSON.stringify(PROFILES[k]) === JSON.stringify(s.profile || null)) || "custom";
  const dash = el("input", { value: s.dash.join(" "), placeholder: "e.g. 6 3", ariaLabel: "Dash pattern", onchange: () => {
    const parts = dash.value.split(/[\s,]+/).filter(Boolean).map(Number);
    if (parts.some((v) => !(v >= 0)) || (parts.length && !parts.some((v) => v > 0))) return toast("Write dashes as numbers, such as 6 3", true);
    set("dash", parts.length % 2 ? [...parts, ...parts] : parts);
  } });
  return [
    pair(field("Width", num(s.width, (v) => set("width", v), { min: 0, max: 2000, step: 0.5 })),
      field("Position", choose([["center", "Centre"], ["inside", "Inside"], ["outside", "Outside"]], s.align, (v) => set("align", v))),
      field("Ends", choose(["butt", "round", "square"], s.cap, (v) => set("cap", v))),
      field("Corners", choose(["miter", "round", "bevel"], s.join, (v) => set("join", v))),
      field("Start arrow", choose(ir.ARROWS, s.start, (v) => set("start", v))),
      field("End arrow", choose(ir.ARROWS, s.end, (v) => set("end", v)))),
    field("Dashes", dash),
    field("Width profile", choose([...Object.keys(PROFILES), ...(profile === "custom" ? ["custom"] : [])], profile, (v) => { if (v !== "custom") set("profile", PROFILES[v] || undefined); })),
    s.brush ? row(el("span", { className: "hint", textContent: s.brush.type === "pattern" ? "Pattern brush" : "Calligraphic brush" }), button("Remove brush", () => set("brush", undefined))) : null,
  ].filter(Boolean);
}

function appearance(ed) {
  const nodes = ed.selected();
  const styled = styledNodes(ed);
  const style = styled[0]?.style || ed.style;
  const out = [];
  if (nodes.length) {
    const first = nodes[0];
    const set = (key, v) => { for (const n of nodes) n[key] = v; ed.commit("Object " + key); };
    out.push(pair(field("Opacity %", num((first.opacity ?? 1) * 100, (v) => set("opacity", v / 100), { min: 0, max: 100 })),
      field("Blend", choose(model.BLENDS, first.blend || "normal", (v) => set("blend", v)))));
    for (const [i, effect] of (first.effects || []).entries()) {
      out.push(el("div", { className: "row nowrap" },
        check(effectName(effect.type), !effect.off, (v) => { effect.off = !v; ed.commit("Effect"); }),
        el("span", { className: "spacer" }),
        small("Edit", () => effectDialog(ed, effect.type, effect)),
        small("×", () => { first.effects.splice(i, 1); ed.commit("Remove effect"); }, "Remove effect")));
    }
    if (first.type === "path") out.push(check("Even-odd fill", first.rule === "evenodd", (v) => { for (const n of nodes) if (n.type === "path") n.rule = v ? "evenodd" : "nonzero"; ed.commit("Fill rule"); }));
  }
  for (const key of ["fills", "strokes"]) {
    const list = style[key];
    const title = key === "fills" ? "Fill" : "Stroke";
    out.push(el("div", { className: "row between" }, heading(title), small("+", () => change(ed, "Add " + title.toLowerCase(), (s) => {
      s[key].push(key === "fills" ? model.fillOf(model.solid("#1273de", 0.5)) : model.strokeOf(model.solid("#1273de"), 4));
    }), "Add another " + title.toLowerCase())));
    // The entry drawn last (on top) is listed first.
    for (let i = list.length - 1; i >= 0; i--) {
      const item = list[i];
      if (list.length > 1) {
        out.push(el("div", { className: "row between entry" }, el("span", { className: "hint", textContent: `${title} ${i + 1}` }), el("span", { className: "row nowrap" },
          field("Opacity %", num(item.opacity * 100, (v) => change(ed, "Opacity", (s) => { if (s[key][i]) s[key][i].opacity = v / 100; }), { min: 0, max: 100 })),
          small("×", () => change(ed, "Remove " + title.toLowerCase(), (s) => { if (s[key].length > 1) s[key].splice(i, 1); }), "Remove"))));
      }
      out.push(...paintEditor(ed, key, i, item));
      if (key === "strokes" && item.paint) out.push(...strokeFields(ed, i, item));
    }
  }
  return out;
}

// ---- Swatches, symbols, styles --------------------------------------------

function swatchRow(ed, use) {
  return el("div", { className: "swatches" }, ...ed.doc.swatches.map((s) => {
    const b = el("button", { type: "button", title: s.color + (s.global ? " (global)" : ""), ariaLabel: "Swatch " + s.color, className: s.global ? "global" : "", onclick: () => use(s) });
    b.style.background = s.color;
    return b;
  }));
}

function swatches(ed) {
  const apply = (key) => (s) => change(ed, "Swatch", (style) => {
    if (style[key][0]) style[key][0].paint = { type: "solid", color: s.color, a: 1, ...(s.global ? { global: s.id } : {}) };
  });
  const colour = el("input", { type: "color", value: "#1273de", ariaLabel: "New swatch colour" });
  const global = check("Global", false);
  const out = [
    heading("Apply to fill"), swatchRow(ed, apply("fills")),
    heading("Apply to stroke"), swatchRow(ed, apply("strokes")),
    row(colour, global, button("Add swatch", () => { ed.doc.swatches.push({ id: model.uid(), color: colour.value, global: global.input.checked }); ed.commit("Add swatch"); })),
    heading("Edit swatches"),
    ...ed.doc.swatches.map((s) => el("div", { className: "row nowrap" },
      colorInput(s.color, (v) => { model.setGlobal(ed.doc, s.id, v); ed.commit("Change swatch"); }, "Swatch colour"),
      el("span", { className: "hint", textContent: s.color + (s.global ? " · global" : "") }), el("span", { className: "spacer" }),
      small("×", () => { ed.doc.swatches.splice(ed.doc.swatches.indexOf(s), 1); ed.commit("Remove swatch"); }, "Remove swatch"))),
    heading("Patterns"),
    ...Object.entries(ed.doc.patterns).map(([key, p]) => row(button(p.name, () => change(ed, "Pattern fill", (style) => { if (style.fills[0]) style.fills[0].paint = { type: "pattern", pattern: key, scale: 1, angle: 0 }; })),
      small("×", () => {
        model.eachPaint(model.allRoots(ed.doc), (paint) => { if (paint.pattern === key) Object.assign(paint, model.solid("#888888")); });
        delete ed.doc.patterns[key];
        ed.commit("Remove pattern");
      }, "Remove pattern"))),
    button("New pattern from selection", attempt(() => makePattern(ed))),
  ];
  return out;
}

function symbolThumb(ed, node) {
  const c = el("canvas", { width: 48, height: 48 });
  const b = model.bounds(node, ed.doc, ed.env);
  const k = Math.min(44 / (b[2] - b[0] || 1), 44 / (b[3] - b[1] || 1));
  const ctx = c.getContext("2d");
  ctx.setTransform(k, 0, 0, k, 24 - ((b[0] + b[2]) / 2) * k, 24 - ((b[1] + b[3]) / 2) * k);
  draw(ctx, ir.build(node, ed.env, 0, false), { images: (n) => ed.images.get(n.parts.join()), k });
  return c;
}

function symbols(ed) {
  return [
    ...Object.entries(ed.doc.symbols).map(([key, s]) => el("div", { className: "row nowrap symbol" }, symbolThumb(ed, s.node), el("span", { textContent: s.name }), el("span", { className: "spacer" }),
      small("Place", attempt(() => {
        const a = ed.doc.artboards[ed.artboard];
        const node = ed.add({ id: model.uid(), type: "use", symbol: key, m: g.translation(a.x + a.w / 2, a.y + a.h / 2), name: s.name });
        ed.commit("Place symbol");
        ed.setTool("select");
        ed.select([node.id]);
      })),
      small("Edit", attempt(() => editSymbol(ed, key))),
      small("×", () => {
        const uses = new Set();
        model.walk(ed.doc.layers, (n) => { if (n.type === "use" && n.symbol === key) uses.add(n.id); });
        if (uses.size) return toast(`Remove or expand its ${uses.size} copies first`, true);
        delete ed.doc.symbols[key];
        ed.commit("Remove symbol");
      }, "Remove symbol"))),
    button("New symbol from selection", attempt(() => makeSymbol(ed))),
    el("p", { className: "hint", textContent: "Edit a symbol once and every copy changes." }),
  ];
}

function styles(ed) {
  const name = el("input", { placeholder: "Style name", ariaLabel: "Style name", maxLength: 60 });
  return [
    ...ed.doc.styles.map((s, i) => el("div", { className: "row nowrap" },
      button(s.name, () => { ed.style = model.copyStyle(s.style); for (const n of ed.selected()) model.applyStyle(n, s.style); if (ed.sel.size) ed.commit("Apply style"); else ed.refresh(); }),
      el("span", { className: "spacer" }),
      small("×", () => { ed.doc.styles.splice(i, 1); ed.commit("Remove style"); }, "Remove style"))),
    row(name, button("Save style", () => {
      ed.doc.styles.push({ name: name.value.trim() || "Style " + (ed.doc.styles.length + 1), style: model.copyStyle(styledNodes(ed)[0]?.style || ed.style) });
      ed.commit("Save style");
    })),
  ];
}

// ---- Layers ---------------------------------------------------------------

const nameOf = (ed, n) => n.name || (n.type === "path" ? n.shape?.kind || "Path" : n.type === "text" ? `“${n.text.slice(0, 20)}”` : n.type === "image" ? "Picture" : n.type === "use" ? ed.doc.symbols[n.symbol]?.name || "Symbol" : n.type === "group" ? "Group" : "Layer");

function layers(ed, open) {
  const list = el("div", { className: "list", title: "Drag to reorder · Shift-drop to put inside · double-click renames" });
  let shown = 0;
  const addRow = (node, depth, parentList) => {
    if (++shown > 600) return;
    const isLayer = node.type === "layer";
    const expanded = open.has(node.id) ? open.get(node.id) : isLayer;
    const toggle = node.children ? small(expanded ? "▾" : "▸", (e) => { e.stopPropagation(); open.set(node.id, !expanded); ed.refresh(); }, expanded ? "Collapse" : "Expand") : el("span", { className: "indent" });
    const label = el("span", { className: "name", textContent: nameOf(ed, node) });
    const eye = small(node.hidden ? "○" : "●", (e) => { e.stopPropagation(); node.hidden = !node.hidden; ed.commit("Visibility"); }, node.hidden ? "Show" : "Hide");
    const lock = small(node.locked ? "🔒" : "🔓", (e) => { e.stopPropagation(); node.locked = !node.locked; if (node.locked) ed.sel.delete(node.id); ed.commit("Lock"); }, node.locked ? "Unlock" : "Lock");
    lock.className = node.locked ? "" : "faint";
    const item = el("div", { className: "layer" + (ed.sel.has(node.id) ? " on" : "") + (isLayer && node.id === ed.layerId ? " also" : ""), draggable: true }, toggle, eye, lock, label);
    item.style.paddingLeft = 3 + depth * 12 + "px";
    item.onclick = (e) => {
      if (isLayer) { ed.layerId = node.id; ed.refresh(); return; }
      if (node.locked) return;
      if (e.shiftKey || e.ctrlKey) { const next = new Set(ed.sel); next.has(node.id) ? next.delete(node.id) : next.add(node.id); ed.select([...next]); }
      else ed.select([node.id]);
    };
    item.ondblclick = () => {
      const input = el("input", { value: nameOf(ed, node), maxLength: 80, ariaLabel: "Layer name" });
      const done = () => { input.onblur = null; if (input.value.trim()) node.name = input.value.trim(); ed.commit("Rename"); };
      input.onblur = done;
      input.onkeydown = (e) => { if (e.key === "Enter") done(); if (e.key === "Escape") { input.onblur = null; ed.refresh(); } };
      input.onclick = (e) => e.stopPropagation();
      label.replaceWith(input);
      input.focus();
      input.select();
    };
    item.ondragstart = (e) => { e.dataTransfer.setData("text/x-node", node.id); e.stopPropagation(); };
    item.ondragover = (e) => e.preventDefault();
    item.ondrop = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const moving = model.find(ed.doc, e.dataTransfer.getData("text/x-node"));
      if (!moving || moving.node === node || model.find({ layers: [moving.node] }, node.id)) return;
      const into = node.children && (isLayer ? moving.node.type !== "layer" || e.shiftKey : e.shiftKey);
      if (!into && node.type === "layer" && moving.node.type !== "layer") return;
      moving.list.splice(moving.index, 1);
      if (into) node.children.push(moving.node);
      else {
        const at = parentList.indexOf(node);
        parentList.splice(at + 1, 0, moving.node);
      }
      // Only layers may sit at the top.
      ed.doc.layers = ed.doc.layers.map((n) => (n.type === "layer" ? n : model.layer("Layer", [n])));
      ed.commit("Reorder");
    };
    list.append(item);
    if (node.children && expanded) for (let i = node.children.length - 1; i >= 0; i--) addRow(node.children[i], depth + 1, node.children);
  };
  for (let i = ed.doc.layers.length - 1; i >= 0; i--) addRow(ed.doc.layers[i], 0, ed.doc.layers);
  if (shown > 600) list.append(el("p", { className: "hint", textContent: "Only the first 600 rows are listed." }));
  const current = () => model.find(ed.doc, ed.layerId);
  return [
    list,
    el("div", { className: "row tight" },
      small("New layer", () => { const l = model.layer("Layer " + (ed.doc.layers.length + 1)); ed.doc.layers.push(l); ed.layerId = l.id; ed.commit("New layer"); }),
      small("New sublayer", () => { const f = current(); if (!f) return; const l = model.layer("Sublayer"); f.node.children.push(l); open.set(f.node.id, true); ed.layerId = l.id; ed.commit("New sublayer"); }),
      small("Move here", () => {
        const f = current();
        if (!f || !ed.sel.size) return;
        for (const n of ed.selected()) { const at = model.find(ed.doc, n.id); at.list.splice(at.index, 1); f.node.children.push(n); }
        ed.commit("Move to layer");
      }, "Move the selection into the current layer"),
      small("Delete layer", () => {
        const f = current();
        if (!f || (!f.parents.length && ed.doc.layers.length < 2)) return toast("A drawing needs at least one layer", true);
        f.list.splice(f.index, 1);
        ed.layerId = ed.doc.layers.at(-1).id;
        ed.sel = new Set([...ed.sel].filter((id) => model.find(ed.doc, id)));
        ed.commit("Delete layer");
      })),
  ];
}

const history = (ed) => {
  const { entries, at } = ed.history();
  const list = el("div", { className: "list" }, ...entries.map((h, i) => button(h.label, () => ed.go(i), i === at ? "on" : i > at ? "undone" : "")));
  queueMicrotask(() => list.querySelector(".on")?.scrollIntoView({ block: "nearest" }));
  return [list];
};

const artboards = (ed) => [
  ...ed.doc.artboards.map((a, i) => button(`${a.name} · ${round(model.toUnit(a.w, ed.doc.unit))} × ${round(model.toUnit(a.h, ed.doc.unit))} ${ed.doc.unit}`, () => { ed.artboard = i; ed.sel.clear(); ed.fit(); ed.refresh(); }, i === ed.artboard ? "on" : "")),
  button("New artboard", () => addArtboard(ed)),
];

// ---- Stacks ---------------------------------------------------------------

export function panels(ed) {
  const open = new Map();
  const stacks = [
    [["Properties", properties]],
    [["Appearance", appearance], ["Swatches", swatches], ["Symbols", symbols], ["Styles", styles]],
    [["Layers", (e) => layers(e, open)], ["Artboards", artboards], ["History", history]],
  ].map((tabs, n) => {
    const bar = el("div", { className: "tabs", role: "tablist" });
    const body = el("div", { className: "panel" });
    const box = el("section", { className: "stack stack" + n }, bar, body);
    ed.side.append(box);
    return { tabs, bar, body, current: 0 };
  });
  const render = (stack) => {
    stack.bar.replaceChildren(...stack.tabs.map(([name], i) => {
      const b = button(name, () => { stack.current = i; render(stack); }, i === stack.current ? "on" : "");
      b.role = "tab";
      return b;
    }));
    const scroll = stack.body.scrollTop;
    stack.body.replaceChildren(...stack.tabs[stack.current][1](ed).filter(Boolean));
    stack.body.scrollTop = scroll;
  };
  return {
    refresh() {
      for (const stack of stacks) {
        render(stack);
      }
    },
  };
}

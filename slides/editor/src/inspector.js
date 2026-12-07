// The inspector on the right: Format (Style / Text / Arrange, or Slide
// when nothing is selected), Animate (transitions and builds) and
// Document (theme, colours, fonts, slide size).
import { h, icon, popover, closePop, toast, debounce } from "./dom.js";
import { THEMES, FONTS, LAYOUTS, layoutName, resolveColor, applyTheme, applyLayout, deckTheme, resolveFont } from "./themes.js";
import { SHAPE_GROUPS, SHAPE_NAMES } from "./shapes.js";
import { CHART_KINDS } from "./chart.js";
import { renderSlide } from "./render.js";
import * as M from "./model.js";
import { selectionState } from "./textedit.js";
import { IMAGE_TYPES } from "./api.js";

const PALETTE = ["#000000", "#3A3A3C", "#636366", "#8E8E93", "#C7C7CC", "#FFFFFF",
  "#FF3B30", "#FF9500", "#FFCC00", "#34C759", "#00C7BE", "#007AFF", "#5856D6", "#AF52DE", "#FF2D55", "#A2845E",
  "#FFD6D3", "#FFE5C2", "#FFF4C2", "#D4F5DC", "#C9F2EF", "#CCE4FF", "#DEDDF7", "#EFDCF7", "#FFD5DE", "#E9DFD4",
  "#8B1A14", "#8A5100", "#8A6E00", "#1C6B30", "#006B66", "#00418A", "#2E2C7A", "#5E2B76", "#8A1830", "#5A4632"];
const THEME_LABELS = { bg: "Background", bg2: "Background 2", tx: "Text", tx2: "Text 2", a1: "Accent 1", a2: "Accent 2", a3: "Accent 3", a4: "Accent 4", a5: "Accent 5", a6: "Accent 6" };

function seg(options, value, onchange, label) {
  const g = h("div", { class: "seg", role: "radiogroup", "aria-label": label });
  for (const [v, l, ic] of options) {
    g.append(h("button", { type: "button", role: "radio", "aria-checked": String(v === value), class: v === value ? "on" : "", title: l, onclick: () => onchange(v) }, ic ? icon(ic) : l));
  }
  return g;
}

function row(label, ...controls) {
  return h("div", { class: "row" }, h("span", { class: "rl" }, label), h("div", { class: "rc" }, controls));
}

function num(value, onchange, { min = -99999, max = 99999, step = 1, unit = "", label = "" } = {}) {
  const inp = h("input", { type: "number", value: Math.round(value * 100) / 100, min, max, step, "aria-label": label, class: "num" });
  inp.addEventListener("change", () => { const v = parseFloat(inp.value); if (isFinite(v)) onchange(Math.max(min, Math.min(max, v))); });
  return unit ? h("span", { class: "numu" }, inp, h("span", {}, unit)) : inp;
}

function slider(value, onchange, { min = 0, max = 1, step = 0.01, label = "", fmt = (v) => Math.round(v * 100) + "%" } = {}) {
  const out = h("span", { class: "sv" }, fmt(value));
  const live = debounce(onchange, 120);
  const r = h("input", { type: "range", min, max, step, value, "aria-label": label, oninput: () => { out.textContent = fmt(+r.value); live(+r.value); }, onchange: () => live.flush(+r.value) });
  return h("span", { class: "slider" }, r, out);
}

function select(options, value, onchange, label) {
  const s = h("select", { "aria-label": label, onchange: () => onchange(s.value) });
  for (const [v, l] of options) s.append(h("option", { value: v, selected: v === value ? "" : undefined }, l));
  s.value = value;
  return s;
}

function toggle(label, on, onchange) {
  const c = h("input", { type: "checkbox", checked: !!on, onchange: () => onchange(c.checked) });
  return h("label", { class: "tog" }, c, h("span", {}, label));
}

export function colorButton(ed, value, onchange, { none = false, label = "Colour" } = {}) {
  const theme = ed.deck.theme;
  const sw = h("span", { class: "sw" + (!value ? " none" : ""), style: { background: value ? resolveColor(theme, value) : "" } });
  const b = h("button", { type: "button", class: "colorbtn", "aria-label": label, title: value ? (THEME_LABELS[value] || value) : "None" }, sw, icon("chevDown"));
  b.addEventListener("click", () => {
    const pick = (v) => { closePop(); onchange(v); };
    const themeRow = h("div", { class: "swatches theme" }, M.THEME_KEYS.map((k) => h("button", { type: "button", class: "sw" + (k === value ? " on" : ""), title: THEME_LABELS[k], "aria-label": THEME_LABELS[k], style: { background: theme.colors[k] }, onclick: () => pick(k) })));
    const pal = h("div", { class: "swatches" }, PALETTE.map((c) => h("button", { type: "button", class: "sw" + (c === value ? " on" : ""), title: c, "aria-label": c, style: { background: c }, onclick: () => pick(c) })));
    const custom = h("input", { type: "color", value: value ? resolveColor(theme, value) : "#000000", "aria-label": "Custom colour" });
    custom.addEventListener("change", () => pick(custom.value.toUpperCase()));
    popover(b, h("div", { class: "colorpop" },
      h("div", { class: "pop-h" }, "Theme colours"), themeRow,
      h("div", { class: "pop-h" }, "Colours"), pal,
      h("div", { class: "cprow" }, h("label", { class: "inline" }, "Custom ", custom), none ? h("button", { type: "button", class: "quiet small", onclick: () => pick(null) }, "None") : ""),
    ));
  });
  return b;
}

export class Inspector {
  constructor(ed) {
    this.ed = ed;
    this.tab = null;
    this.sub = "style";
    this.el = h("aside", { class: "insp", "aria-label": "Inspector" });
  }

  toggle(tab) {
    this.show(this.tab === tab ? null : tab);
  }

  show(tab, sub) {
    this.tab = tab;
    if (sub) this.sub = sub;
    this.ed.main.classList.toggle("no-insp", !tab);
    for (const [k, b] of Object.entries(this.ed.fmtBtns)) { b.classList.toggle("on", k === tab); b.setAttribute("aria-pressed", String(k === tab)); }
    this.refresh();
    requestAnimationFrame(() => this.ed.canvas.layout());
  }

  refresh() {
    if (!this.tab) { this.el.replaceChildren(); return; }
    const st = this.el.scrollTop;
    const body = this.tab === "format" ? this.format() : this.tab === "animate" ? this.animate() : this.document();
    this.el.replaceChildren(body);
    this.el.scrollTop = st;
  }

  refreshText() {
    if (this.tab === "format" && this.sub === "text") this.refresh();
  }

  // ---- format ---------------------------------------------------------------------

  format() {
    const ed = this.ed;
    const sel = ed.selected();
    if (!sel.length) return this.slidePanel();
    const one = sel.length === 1 ? sel[0] : null;
    const hasText = sel.some((o) => (o.text && (o.type === "text" || o.type === "shape")) || o.type === "table");
    const styleName = one && one.type === "table" ? "Table" : one && one.type === "chart" ? "Chart" : one && one.type === "image" ? "Image" : "Style";
    const subs = [["style", styleName], ...(hasText ? [["text", "Text"]] : []), ["arrange", "Arrange"]];
    if (!subs.some((s) => s[0] === this.sub)) this.sub = "style";
    if (ed.canvas.editing && hasText && this.sub === "style" && this._autoText !== ed.canvas.editing.id) { this.sub = "text"; this._autoText = ed.canvas.editing.id; }
    const head = h("div", { class: "insp-tabs" }, seg(subs, this.sub, (v) => { this.sub = v; this.refresh(); }, "Format"));
    let body;
    if (this.sub === "text") body = this.textPanel(sel);
    else if (this.sub === "arrange") body = this.arrangePanel(sel);
    else body = this.stylePanel(sel);
    return h("div", {}, head, body);
  }

  slidePanel() {
    const ed = this.ed;
    const s = ed.slide();
    const theme = ed.deck.theme;
    const bg = s.bg || null;
    const bgType = !bg ? "theme" : bg.type;
    const setBg = (v) => ed.slideSet("Background", (x) => { if (v) x.bg = M.clone(v); else delete x.bg; });
    const lgrid = h("div", { class: "layouts small" });
    for (const [id, name] of LAYOUTS) {
      const shell = M.newSlideShell(id);
      applyLayout(shell, theme, id, ed.deck.size);
      const el = renderSlide(ed.deck, shell, { mode: "edit", media: () => "" });
      el.style.transform = `scale(${96 / ed.deck.size.w})`;
      el.style.transformOrigin = "0 0";
      lgrid.append(h("button", { type: "button", class: "layout" + (s.layout === id ? " on" : ""), title: name, onclick: () => ed.slideSet("Change layout", (x) => applyLayout(x, theme, id, ed.deck.size)) },
        h("div", { class: "lt", style: { width: "96px", height: (96 * ed.deck.size.h) / ed.deck.size.w + "px" } }, el), h("span", {}, name)));
    }
    const bgControls = [];
    if (bgType === "solid") bgControls.push(row("Colour", colorButton(ed, bg.color, (c) => setBg({ type: "solid", color: c || "bg" }))));
    if (bgType === "grad") {
      bgControls.push(row("Colours", colorButton(ed, bg.stops[0].color, (c) => setBg({ ...bg, stops: [{ ...bg.stops[0], color: c }, bg.stops[bg.stops.length - 1]] })), colorButton(ed, bg.stops[bg.stops.length - 1].color, (c) => setBg({ ...bg, stops: [bg.stops[0], { ...bg.stops[bg.stops.length - 1], color: c }] }))));
      bgControls.push(row("Angle", slider(bg.angle === undefined ? 180 : bg.angle, (v) => setBg({ ...bg, angle: v }), { min: 0, max: 360, step: 5, fmt: (v) => Math.round(v) + "°", label: "Gradient angle" })));
    }
    if (bgType === "image") {
      bgControls.push(row("Picture", h("button", { type: "button", class: "quiet small", onclick: () => this.pickBgImage() }, "Choose…")));
      bgControls.push(row("Scale", select([["cover", "Fill"], ["contain", "Fit"], ["stretch", "Stretch"]], bg.fit || "cover", (v) => setBg({ ...bg, fit: v }), "Picture scale")));
    }
    return h("div", { class: "panel" },
      h("h3", {}, "Slide layout"),
      lgrid,
      h("div", { class: "rowbtns" },
        h("button", { type: "button", class: "quiet small", onclick: () => ed.slideSet("Reset layout", (x) => applyLayout(x, theme, x.layout, ed.deck.size)) }, "Reset placeholders"),
      ),
      h("h3", {}, "Background"),
      row("Fill", select([["theme", "Theme"], ["solid", "Colour"], ["grad", "Gradient"], ["image", "Picture"]], bgType, (v) => {
        if (v === "theme") setBg(null);
        if (v === "solid") setBg({ type: "solid", color: "bg2" });
        if (v === "grad") setBg({ type: "grad", angle: 135, stops: [{ pos: 0, color: "a1" }, { pos: 1, color: "a4" }] });
        if (v === "image") this.pickBgImage();
      }, "Background fill")),
      bgControls,
      h("div", { class: "rowbtns" }, h("button", { type: "button", class: "quiet small", onclick: () => { const b = M.clone(s.bg); ed.slideSet("Background for all", (x) => { if (b) x.bg = M.clone(b); else delete x.bg; }, true); } }, "Use on all slides")),
      h("h3", {}, "Slide"),
      toggle("Skip when presenting", s.hidden, (v) => ed.skipSlides(v)),
      toggle("Theme decorations", !s.noDeco, (v) => ed.slideSet("Decorations", (x) => { if (v) delete x.noDeco; else x.noDeco = true; })),
      s.rehearsed ? h("p", { class: "muted small" }, `Rehearsed time: ${Math.floor(s.rehearsed / 60)}:${String(s.rehearsed % 60).padStart(2, "0")}`) : "",
    );
  }

  async pickBgImage() {
    const { pickFiles } = await import("./dom.js");
    const [f] = await pickFiles(IMAGE_TYPES);
    if (!f) return;
    try {
      const name = await this.ed.uploadFile(f);
      this.ed.slideSet("Background picture", (x) => { x.bg = { type: "image", media: name, fit: "cover" }; });
    } catch (e) { toast(e.message, "bad"); }
  }

  fillControls(sel, label = "Fill") {
    const ed = this.ed;
    const o = sel[0];
    const fill = o.fill || { type: "none" };
    const set = (f) => ed.objSet("Fill", (x) => { x.fill = M.clone(f); });
    const out = [row(label, select([["none", "None"], ["solid", "Colour"], ["grad", "Gradient"]], fill.type === "image" ? "none" : fill.type, (v) => {
      if (v === "none") set({ type: "none" });
      if (v === "solid") set({ type: "solid", color: fill.type === "grad" ? fill.stops[0].color : "a1" });
      if (v === "grad") set({ type: "grad", angle: 180, stops: [{ pos: 0, color: fill.color || "a1" }, { pos: 1, color: "a4" }] });
    }, label))];
    if (fill.type === "solid") {
      out.push(row("Colour", colorButton(ed, fill.color, (c) => set({ ...fill, color: c || "a1" }))));
      out.push(row("Opacity", slider(fill.alpha === undefined ? 1 : fill.alpha, (v) => set({ ...fill, alpha: v }), { label: "Fill opacity" })));
    }
    if (fill.type === "grad") {
      const a = fill.stops[0], b = fill.stops[fill.stops.length - 1];
      out.push(row("Colours", colorButton(ed, a.color, (c) => set({ ...fill, stops: [{ ...a, color: c }, b] })), colorButton(ed, b.color, (c) => set({ ...fill, stops: [a, { ...b, color: c }] })),
        h("button", { type: "button", class: "ib", title: "Swap colours", onclick: () => set({ ...fill, stops: [{ ...b, pos: 0 }, { ...a, pos: 1 }] }) }, icon("replace"))));
      out.push(row("Type", seg([["linear", "Linear"], ["radial", "Radial"]], fill.kind || "linear", (v) => set({ ...fill, kind: v }), "Gradient type")));
      if (fill.kind !== "radial") out.push(row("Angle", slider(fill.angle === undefined ? 180 : fill.angle, (v) => set({ ...fill, angle: v }), { min: 0, max: 360, step: 5, fmt: (v) => Math.round(v) + "°", label: "Gradient angle" })));
    }
    return out;
  }

  lineControls(sel, isLine = false) {
    const ed = this.ed;
    const o = sel[0];
    const ln = o.line || null;
    const set = (l) => ed.objSet("Border", (x) => { x.line = l ? M.clone(l) : null; });
    const base = ln || { color: "tx", w: 2, dash: "solid", head: "none", tail: "none" };
    const out = [];
    if (!isLine) out.push(row("Border", select([["none", "None"], ["solid", "Line"], ["dash", "Dashes"], ["dot", "Dots"]], ln && ln.w ? ln.dash || "solid" : "none", (v) => set(v === "none" ? null : { ...base, dash: v }), "Border")));
    if (ln && ln.w) {
      out.push(row("Colour", colorButton(ed, ln.color, (c) => set({ ...ln, color: c || "tx" }))));
      out.push(row("Width", num(ln.w, (v) => set({ ...ln, w: v }), { min: 0.25, max: 100, step: 0.5, unit: "pt", label: "Line width" })));
      if (isLine) {
        out.push(row("Style", select([["solid", "Solid"], ["dash", "Dashes"], ["dot", "Dots"], ["dashDot", "Dash dot"], ["longDash", "Long dashes"]], ln.dash || "solid", (v) => set({ ...ln, dash: v }), "Line style")));
        const ends = [["none", "None"], ["triangle", "Arrow"], ["arrow", "Open arrow"], ["oval", "Circle"], ["diamond", "Diamond"]];
        out.push(row("Start", select(ends, ln.head || "none", (v) => set({ ...ln, head: v }), "Start of line")));
        out.push(row("End", select(ends, ln.tail || "none", (v) => set({ ...ln, tail: v }), "End of line")));
        out.push(row("Path", seg([["straight", "Straight"], ["elbow", "Elbow"], ["curved", "Curved"]], o.curve || "straight", (v) => ed.objSet("Line path", (x) => { if (v === "straight") delete x.curve; else x.curve = v; }), "Line path")));
      }
    }
    return out;
  }

  effectControls(sel) {
    const ed = this.ed;
    const o = sel[0];
    const sh = o.shadow;
    return [
      toggle("Shadow", !!sh, (v) => ed.objSet("Shadow", (x) => { x.shadow = v ? { x: 0, y: 10, blur: 24, color: "#000000", alpha: 0.3 } : null; })),
      sh ? row("Blur", slider(sh.blur, (v) => ed.objSet("Shadow", (x) => { x.shadow = { ...x.shadow, blur: v }; }), { min: 0, max: 100, step: 1, fmt: (v) => Math.round(v) + "", label: "Shadow blur" })) : "",
      sh ? row("Offset", slider(sh.y, (v) => ed.objSet("Shadow", (x) => { x.shadow = { ...x.shadow, y: v }; }), { min: 0, max: 60, step: 1, fmt: (v) => Math.round(v) + "", label: "Shadow offset" })) : "",
      sh ? row("Strength", slider(sh.alpha, (v) => ed.objSet("Shadow", (x) => { x.shadow = { ...x.shadow, alpha: v }; }), { label: "Shadow strength" })) : "",
      row("Opacity", slider(o.opacity === undefined ? 1 : o.opacity, (v) => ed.objSet("Opacity", (x) => { if (v >= 1) delete x.opacity; else x.opacity = v; }), { label: "Opacity" })),
    ];
  }

  stylePanel(sel) {
    const ed = this.ed;
    const one = sel.length === 1 ? sel[0] : null;
    const o = sel[0];
    const parts = [];
    const types = new Set(sel.map((x) => x.type));
    if (one && one.type === "image") return this.imagePanel(one);
    if (one && one.type === "table") return this.tablePanel(one);
    if (one && one.type === "chart") return this.chartPanel(one);
    if (one && one.type === "video") return this.videoPanel(one);
    if (types.size === 1 && types.has("line")) {
      parts.push(h("h3", {}, "Line"), this.lineControls(sel, true), h("h3", {}, "Effects"), this.effectControls(sel));
      return h("div", { class: "panel" }, parts);
    }
    if (types.size === 1 && types.has("icon")) {
      parts.push(h("h3", {}, "Icon"),
        row("Colour", colorButton(ed, o.color || "a1", (c) => ed.objSet("Icon colour", (x) => { x.color = c || "a1"; }))),
        row("Stroke", slider(o.strokeW || 1.7, (v) => ed.objSet("Icon stroke", (x) => { x.strokeW = v; }), { min: 0.5, max: 4, step: 0.1, fmt: (v) => v.toFixed(1), label: "Stroke width" })),
        toggle("Filled", !!o.filled, (v) => ed.objSet("Icon fill", (x) => { x.filled = v; })),
        h("h3", {}, "Effects"), this.effectControls(sel));
      return h("div", { class: "panel" }, parts);
    }
    if (sel.every((x) => x.type === "shape" || x.type === "text")) {
      if (one && one.type === "shape") {
        const shapes = SHAPE_GROUPS.flatMap(([, l]) => l);
        parts.push(row("Shape", select(shapes.map((k) => [k, SHAPE_NAMES[k]]), o.shape, (v) => ed.objSet("Change shape", (x) => { x.shape = v; delete x.prst; }), "Shape")));
      }
      parts.push(h("h3", {}, "Fill"), this.fillControls(sel), h("h3", {}, "Border"), this.lineControls(sel));
      if (one && (one.shape === "roundRect")) parts.push(row("Corners", slider(o.radius === undefined ? Math.min(o.w, o.h) * 0.16 : o.radius, (v) => ed.objSet("Corner radius", (x) => { x.radius = v; }), { min: 0, max: Math.min(o.w, o.h) / 2, step: 1, fmt: (v) => Math.round(v / 2) + " pt", label: "Corner radius" })));
      if (one && one.shape && one.shape.includes("Callout")) {
        parts.push(row("Tail", slider(o.adj && o.adj.tx !== undefined ? o.adj.tx : 0.2, (v) => ed.objSet("Callout tail", (x) => { x.adj = { ...(x.adj || {}), tx: v }; }), { min: -0.5, max: 1.5, step: 0.05, fmt: (v) => Math.round(v * 100) + "%", label: "Tail position" })));
      }
      parts.push(h("h3", {}, "Effects"), this.effectControls(sel));
      return h("div", { class: "panel" }, parts);
    }
    parts.push(h("p", { class: "muted small" }, `${sel.length} objects selected.`), h("h3", {}, "Effects"), row("Opacity", slider(o.opacity === undefined ? 1 : o.opacity, (v) => ed.objSet("Opacity", (x) => { if (v >= 1) delete x.opacity; else x.opacity = v; }), { label: "Opacity" })));
    return h("div", { class: "panel" }, parts);
  }

  imagePanel(o) {
    const ed = this.ed;
    const crop = o.crop || { l: 0, t: 0, r: 0, b: 0 };
    const setCrop = (k, v) => ed.objSet("Crop", (x) => {
      const c = { ...(x.crop || { l: 0, t: 0, r: 0, b: 0 }) };
      const old = c[k];
      c[k] = Math.max(0, Math.min(0.9 - (k === "l" ? c.r : k === "r" ? c.l : k === "t" ? c.b : c.t), v));
      // The visible part keeps its size on screen: the box shrinks.
      const fw = x.w / (1 - (x.crop ? x.crop.l + x.crop.r : 0)), fh = x.h / (1 - (x.crop ? x.crop.t + x.crop.b : 0));
      if (k === "l") { x.x += (c.l - old) * fw; x.w -= (c.l - old) * fw; }
      if (k === "r") x.w -= (c.r - old) * fw;
      if (k === "t") { x.y += (c.t - old) * fh; x.h -= (c.t - old) * fh; }
      if (k === "b") x.h -= (c.b - old) * fh;
      x.crop = c;
    });
    const shapes = ["rect", "roundRect", "ellipse", "triangle", "diamond", "hexagon", "pentagon", "star5", "heart", "cloud", "wedgeRoundRectCallout"];
    return h("div", { class: "panel" },
      h("h3", {}, "Picture"),
      h("div", { class: "rowbtns" }, h("button", { type: "button", class: "quiet small", onclick: () => ed.pickImage(o) }, o.media ? "Replace…" : "Choose picture…")),
      o.media ? [
        row("Mask", select(shapes.map((k) => [k, k === "rect" ? "None" : SHAPE_NAMES[k]]), o.mask || "rect", (v) => ed.objSet("Mask", (x) => { if (v === "rect") delete x.mask; else x.mask = v; }), "Mask with shape")),
        o.mask === "roundRect" || (!o.mask && o.radius) ? row("Corners", slider(o.radius || 0, (v) => ed.objSet("Corner radius", (x) => { x.radius = v; }), { min: 0, max: Math.min(o.w, o.h) / 2, step: 1, fmt: (v) => Math.round(v / 2) + " pt", label: "Corner radius" })) : "",
        !o.mask ? row("Corners", slider(o.radius || 0, (v) => ed.objSet("Corner radius", (x) => { x.radius = v; }), { min: 0, max: Math.min(o.w, o.h) / 2, step: 1, fmt: (v) => Math.round(v / 2) + " pt", label: "Corner radius" })) : "",
        h("h3", {}, "Crop"),
        row("Left", slider(crop.l, (v) => setCrop("l", v), { max: 0.9, label: "Crop left" })),
        row("Right", slider(crop.r, (v) => setCrop("r", v), { max: 0.9, label: "Crop right" })),
        row("Top", slider(crop.t, (v) => setCrop("t", v), { max: 0.9, label: "Crop top" })),
        row("Bottom", slider(crop.b, (v) => setCrop("b", v), { max: 0.9, label: "Crop bottom" })),
        h("div", { class: "rowbtns" }, h("button", { type: "button", class: "quiet small", onclick: () => ed.objSet("Reset crop", (x) => {
          const c = x.crop || { l: 0, t: 0, r: 0, b: 0 };
          const fw = x.w / (1 - c.l - c.r), fh = x.h / (1 - c.t - c.b);
          x.x -= c.l * fw; x.y -= c.t * fh; x.w = fw; x.h = fh; delete x.crop;
        }) }, "Reset crop"), o.natural ? h("button", { type: "button", class: "quiet small", onclick: () => ed.objSet("Original size", (x) => {
          const k = Math.min(1, ed.deck.size.w / x.natural.w, ed.deck.size.h / x.natural.h);
          x.w = x.natural.w * k; x.h = x.natural.h * k; delete x.crop;
        }) }, "Original ratio") : ""),
        o.ph ? row("Scale", select([["cover", "Fill"], ["contain", "Fit"]], o.fit || "cover", (v) => ed.objSet("Picture scale", (x) => { x.fit = v; }), "Picture scale")) : "",
        row("Description", (() => { const i = h("input", { type: "text", value: o.alt || "", placeholder: "For screen readers", "aria-label": "Picture description" }); i.addEventListener("change", () => ed.objSet("Description", (x) => { x.alt = i.value.slice(0, 500); })); return i; })()),
        h("h3", {}, "Border"), this.lineControls([o]),
        h("h3", {}, "Effects"), this.effectControls([o]),
      ] : "",
    );
  }

  videoPanel(o) {
    const ed = this.ed;
    return h("div", { class: "panel" },
      h("h3", {}, "Video"),
      toggle("Start automatically", o.autoplay, (v) => ed.objSet("Video", (x) => { x.autoplay = v; })),
      toggle("Loop", o.loop, (v) => ed.objSet("Video", (x) => { x.loop = v; })),
      toggle("Mute", o.muted, (v) => ed.objSet("Video", (x) => { x.muted = v; })),
      row("Scale", select([["contain", "Fit"], ["cover", "Fill"]], o.fit || "contain", (v) => ed.objSet("Video", (x) => { x.fit = v; }), "Video scale")),
      h("p", { class: "muted small" }, "Videos play when you present. Click a video during the show to pause it."),
      h("h3", {}, "Effects"), this.effectControls([o]),
    );
  }

  tablePanel(o) {
    const ed = this.ed;
    const st = o.style || {};
    const E = ed.canvas.editing;
    const cell = E && E.id === o.id && E.cell ? E.cell : [0, 0];
    const setSt = (k, v) => ed.objSet("Table style", (x) => { x.style = { ...x.style, [k]: v }; });
    const c = o.cells[cell[0]][cell[1]];
    const merge = (dr, dc) => ed.objSet("Merge cells", (x) => {
      const cc = x.cells[cell[0]][cell[1]];
      const [rs, cs] = cc.span || [1, 1];
      const nr = rs + dr, nc = cs + dc;
      if (cell[0] + nr > x.rows.length || cell[1] + nc > x.cols.length) return;
      for (let r = cell[0]; r < cell[0] + nr; r++) for (let k = cell[1]; k < cell[1] + nc; k++) {
        if (r === cell[0] && k === cell[1]) continue;
        const t = x.cells[r][k];
        if (!t.merged && M.plainText(t.paras)) cc.paras.push(...t.paras);
        t.merged = true;
        t.paras = [M.para("")];
      }
      cc.span = [nr, nc];
    });
    return h("div", { class: "panel" },
      h("h3", {}, "Table style"),
      h("div", { class: "swatches theme" }, ["a1", "a2", "a3", "a4", "a5", "a6", "tx2"].map((k) => h("button", { type: "button", class: "sw" + (st.accent === k ? " on" : ""), title: "Table colour", "aria-label": THEME_LABELS[k] || k, style: { background: resolveColor(ed.deck.theme, k) }, onclick: () => setSt("accent", k) }))),
      toggle("Header row", st.header, (v) => setSt("header", v)),
      toggle("Banded rows", st.band, (v) => setSt("band", v)),
      toggle("First column", st.firstCol, (v) => setSt("firstCol", v)),
      row("Borders", num(st.borderW === undefined ? 1 : st.borderW, (v) => setSt("borderW", v), { min: 0, max: 12, step: 0.5, unit: "pt", label: "Border width" })),
      row("Text size", num(st.size || 18, (v) => setSt("size", v), { min: 6, max: 96, unit: "pt", label: "Table text size" })),
      h("h3", {}, E && E.cell ? `Cell (row ${cell[0] + 1}, column ${cell[1] + 1})` : "Rows and columns"),
      h("p", { class: "muted small" }, E && E.cell ? "" : "Double-click a cell to edit it. Changes below apply at the cell being edited (or the first cell)."),
      h("div", { class: "rowbtns wrap" },
        ...[["rowAbove", "Row above"], ["rowBelow", "Row below"], ["colLeft", "Column left"], ["colRight", "Column right"], ["delRow", "Delete row"], ["delCol", "Delete column"]].map(([op, l]) =>
          h("button", { type: "button", class: "quiet small", onclick: () => { if (ed.canvas.editing) ed.canvas.finishEdit(); ed.tableOp(o, op, cell); } }, l)),
      ),
      h("div", { class: "rowbtns wrap" },
        h("button", { type: "button", class: "quiet small", onclick: () => merge(0, 1) }, "Merge right"),
        h("button", { type: "button", class: "quiet small", onclick: () => merge(1, 0) }, "Merge down"),
        c.span ? h("button", { type: "button", class: "quiet small", onclick: () => ed.objSet("Unmerge", (x) => {
          const cc = x.cells[cell[0]][cell[1]];
          const [rs, cs] = cc.span;
          for (let r = cell[0]; r < cell[0] + rs; r++) for (let k = cell[1]; k < cell[1] + cs; k++) delete x.cells[r][k].merged;
          delete cc.span;
        }) }, "Unmerge") : "",
      ),
      row("Cell fill", colorButton(ed, c.fill && c.fill.color, (v) => ed.objSet("Cell fill", (x) => { const cc = x.cells[cell[0]][cell[1]]; if (v) cc.fill = { type: "solid", color: v }; else delete cc.fill; }), { none: true, label: "Cell fill" })),
      row("Distribute", h("button", { type: "button", class: "quiet small", onclick: () => ed.objSet("Even rows", (x) => { const t = x.rows.reduce((a, b) => a + b, 0); x.rows = x.rows.map(() => t / x.rows.length); }) }, "Rows evenly"),
        h("button", { type: "button", class: "quiet small", onclick: () => ed.objSet("Even columns", (x) => { const t = x.cols.reduce((a, b) => a + b, 0); x.cols = x.cols.map(() => t / x.cols.length); }) }, "Columns evenly")),
    );
  }

  chartPanel(o) {
    const ed = this.ed;
    const set = (k, v) => ed.objSet("Chart", (x) => { x[k] = v; });
    const title = h("input", { type: "text", value: o.title || "", placeholder: "No title", "aria-label": "Chart title" });
    title.addEventListener("change", () => set("title", title.value.slice(0, 200)));
    const pie = o.chart === "pie" || o.chart === "donut";
    return h("div", { class: "panel" },
      h("h3", {}, "Chart"),
      h("div", { class: "charttypes" }, CHART_KINDS.map(([k, l]) => h("button", { type: "button", class: "quiet small" + (o.chart === k ? " on" : ""), onclick: () => set("chart", k) }, l))),
      h("div", { class: "rowbtns" }, h("button", { type: "button", onclick: () => ed.editChartData(o) }, "Edit data…")),
      row("Title", title),
      row("Legend", select([["none", "None"], ["b", "Bottom"], ["r", "Right"]], o.legend || "none", (v) => set("legend", v), "Legend")),
      toggle("Value labels", o.labels, (v) => set("labels", v)),
      !pie ? toggle("Gridlines", o.grid !== false, (v) => set("grid", v)) : "",
      !pie && o.chart !== "line" ? toggle("Stacked", o.stacked, (v) => set("stacked", v)) : "",
      row("Text", slider(o.fontScale || 1, (v) => set("fontScale", v), { min: 0.5, max: 2, step: 0.05, label: "Chart text size" })),
      h("h3", {}, pie ? "Slice colours" : "Series colours"),
      pie ? o.data.cats.map((c, i) => row(String(c).slice(0, 16) || `Slice ${i + 1}`, colorButton(ed, (o.pointColors && o.pointColors[i]) || "a" + ((i % 6) + 1), (v) => ed.objSet("Chart colour", (x) => { x.pointColors = x.pointColors || []; x.pointColors[i] = v || undefined; }))))
        : o.data.series.map((s, i) => row(String(s.name).slice(0, 16) || `Series ${i + 1}`, colorButton(ed, s.color || "a" + ((i % 6) + 1), (v) => ed.objSet("Chart colour", (x) => { x.data.series[i].color = v || undefined; })))),
    );
  }

  textPanel(sel) {
    const ed = this.ed;
    const o = sel.find((x) => x.text) || sel[0];
    const E = ed.canvas.editing;
    const t = o.text || { defaults: { size: (o.style && o.style.size) || 18 }, paras: [] };
    const def = t.defaults || {};
    const firstRun = (t.paras[0] && t.paras[0].runs[0]) || {};
    const theme = ed.deck.theme;
    const font = firstRun.font || def.font || "+b";
    const size = firstRun.size || def.size || 24;
    const stt = E ? selectionState() : { b: !!(firstRun.b !== undefined ? firstRun.b : def.b), i: !!(firstRun.i !== undefined ? firstRun.i : def.i), u: !!firstRun.u, s: !!firstRun.s };
    const p0 = (t.paras[0]) || {};
    const fontSel = select([["+h", `Heading (${theme.fonts.h})`], ["+b", `Body (${theme.fonts.b})`], ...FONTS.map(([n]) => [n, n]), ...(FONTS.some(([n]) => n === font) || font[0] === "+" ? [] : [[font, font]])], font, (v) => ed.runSet({ font: v }), "Font");
    fontSel.addEventListener("mousedown", () => { this._keepSel = saveRange(); });
    const sizeIn = num(size, (v) => ed.runSet({ size: v }), { min: 4, max: 400, step: 1, label: "Font size", unit: "pt" });
    const tbtn = (k, ic, label) => h("button", { type: "button", class: "ib" + (stt[k] ? " on" : ""), "aria-pressed": String(!!stt[k]), title: label, onmousedown: (e) => e.preventDefault(), onclick: () => ed.runToggle(k) }, icon(ic));
    const step = (d) => h("button", { type: "button", class: "ib", title: d > 0 ? "Bigger" : "Smaller", onmousedown: (e) => e.preventDefault(), onclick: () => ed.runSet({ size: Math.max(4, Math.round(size + d * Math.max(1, size * 0.1))) }) }, icon(d > 0 ? "plus" : "minus"));
    const listV = p0.list || "none";
    const out = [
      h("h3", {}, "Font"),
      fontSel,
      h("div", { class: "rowc" }, sizeIn, step(-1), step(1)),
      h("div", { class: "rowc" }, tbtn("b", "bold", "Bold"), tbtn("i", "italic", "Italic"), tbtn("u", "underline", "Underline"), tbtn("s", "strike", "Strikethrough"),
        colorButton(ed, firstRun.color || def.color || "tx", (c) => ed.runSet({ color: c || "tx" }), { label: "Text colour" }),
        h("span", { class: "hlwrap", title: "Highlight" }, icon("format"), colorButton(ed, firstRun.hl || null, (c) => ed.runSet({ hl: c }), { none: true, label: "Highlight" }))),
      h("h3", {}, "Paragraph"),
      seg([["l", "Left", "alignL"], ["c", "Centre", "alignC"], ["r", "Right", "alignR"], ["j", "Justify", "alignJ"]], p0.align || def.align || "l", (v) => ed.paraSet({ align: v }), "Alignment"),
    ];
    if (o.text) {
      out.push(
        seg([["t", "Top", "vTop"], ["m", "Middle", "vMid"], ["b", "Bottom", "vBot"]], t.valign || "t", (v) => ed.objSet("Vertical alignment", (x) => { if (x.text) x.text.valign = v; }), "Vertical alignment"),
        h("div", { class: "rowc" },
          seg([["none", "No list", "alignL"], ["bullet", "Bullets", "bullets"], ["number", "Numbers", "numbers"]], listV, (v) => ed.paraSet({ list: v === "none" ? undefined : v }), "List"),
          h("button", { type: "button", class: "ib", title: "Decrease indent (Shift+Tab)", onmousedown: (e) => e.preventDefault(), onclick: () => ed.paraOp("outdent") }, icon("outdent")),
          h("button", { type: "button", class: "ib", title: "Increase indent (Tab)", onmousedown: (e) => e.preventDefault(), onclick: () => ed.paraOp("indent") }, icon("indent"))),
        row("Spacing", select([["0.9", "0.9"], ["1", "1.0"], ["1.15", "1.15"], ["1.3", "1.3"], ["1.5", "1.5"], ["2", "2.0"]], String(p0.lh || def.lh || 1), (v) => ed.paraSet({ lh: +v }), "Line spacing")),
        row("Before", num(p0.sb || 0, (v) => ed.paraSet({ sb: v }), { min: 0, max: 200, unit: "pt", label: "Space before paragraph" })),
        h("h3", {}, "Text box"),
        row("Fit", select([["none", "Do not fit"], ["shrink", "Shrink text"], ["grow", "Resize box"]], t.fit || "none", (v) => { ed.objSet("Fit text", (x) => { if (x.text) { x.text.fit = v; delete x.text.scale; } }); for (const x of ed.selected()) ed.canvas.afterTextChange(x); }, "Fit text")),
        row("Margins", num((t.inset || [14])[0] / 2, (v) => ed.objSet("Text margins", (x) => { if (x.text) x.text.inset = [v * 2, v * 1.4, v * 2, v * 1.4]; }), { min: 0, max: 100, unit: "pt", label: "Text margins" })),
        t.scale ? h("p", { class: "muted small" }, `Text is shrunk to ${Math.round(t.scale * 100)}% to fit.`) : "",
      );
    }
    void resolveFont;
    return h("div", { class: "panel" }, out);
  }

  arrangePanel(sel) {
    const ed = this.ed;
    const one = sel.length === 1 ? sel[0] : null;
    const o = sel[0];
    const b = one ? o : union(sel);
    const setBox = (k, v) => ed.objSet("Arrange", (x) => {
      if (one && x.type === "line" && (k === "w" || k === "h")) { M.resizeObject(x, { ...x, [k]: v }); return; }
      if (k === "x" || k === "y") { M.moveObject(x, k === "x" ? v - b.x : 0, k === "y" ? v - b.y : 0); return; }
      const nb = { x: x.x, y: x.y, w: x.w, h: x.h, [k]: Math.max(1, v) };
      if (this._lockRatio && one) { if (k === "w") nb.h = (v * x.h) / x.w; else nb.w = (v * x.w) / x.h; }
      M.resizeObject(x, nb);
      if (x.type === "table") M.tableTotals(x);
    });
    const btn = (ic, label, fn, dis) => h("button", { type: "button", class: "ib", title: label, "aria-label": label, onclick: fn, disabled: dis }, icon(ic));
    return h("div", { class: "panel" },
      h("h3", {}, "Position and size"),
      h("div", { class: "grid2s" },
        h("label", {}, "X", num(b.x / 2, (v) => setBox("x", v * 2), { unit: "pt", label: "X" })),
        h("label", {}, "Y", num(b.y / 2, (v) => setBox("y", v * 2), { unit: "pt", label: "Y" })),
        one ? h("label", {}, "Width", num(o.w / 2, (v) => setBox("w", v * 2), { min: 0.5, unit: "pt", label: "Width" })) : "",
        one ? h("label", {}, "Height", num(o.h / 2, (v) => setBox("h", v * 2), { min: 0.5, unit: "pt", label: "Height" })) : "",
      ),
      one ? toggle("Keep proportions", this._lockRatio, (v) => { this._lockRatio = v; }) : "",
      one && o.type !== "line" && o.type !== "group" && o.type !== "table" ? row("Rotate", num(o.rot || 0, (v) => ed.objSet("Rotate", (x) => { x.rot = ((v % 360) + 360) % 360; }), { min: -360, max: 360, unit: "°", label: "Rotation" }),
        btn("flipH", "Flip horizontally", () => ed.objSet("Flip", (x) => { x.flipH = !x.flipH; })), btn("flipV", "Flip vertically", () => ed.objSet("Flip", (x) => { x.flipV = !x.flipV; }))) : "",
      h("h3", {}, sel.length > 1 ? "Align objects" : "Align on slide"),
      h("div", { class: "rowc" }, btn("aL", "Align left", () => ed.align("l")), btn("aC", "Align centre", () => ed.align("c")), btn("aR", "Align right", () => ed.align("r")),
        btn("aT", "Align top", () => ed.align("t")), btn("aM", "Align middle", () => ed.align("m")), btn("aB", "Align bottom", () => ed.align("b"))),
      sel.length > 2 ? h("div", { class: "rowc" }, btn("distH", "Distribute horizontally", () => ed.distribute("h")), btn("distV", "Distribute vertically", () => ed.distribute("v")), h("span", { class: "muted small" }, "Distribute evenly")) : "",
      h("h3", {}, "Layer"),
      h("div", { class: "rowc" }, btn("front", "Bring to front", () => ed.zorder("front")), btn("chevDown", "Bring forward", () => ed.zorder("forward")), btn("chevDown", "Send backward", () => ed.zorder("backward")), btn("backward", "Send to back", () => ed.zorder("back"))),
      h("h3", {}, "Group and lock"),
      h("div", { class: "rowbtns" },
        sel.length > 1 ? h("button", { type: "button", class: "quiet small", onclick: () => ed.group() }, "Group") : "",
        one && one.type === "group" ? h("button", { type: "button", class: "quiet small", onclick: () => ed.ungroup() }, "Ungroup") : "",
        h("button", { type: "button", class: "quiet small", onclick: () => ed.toggleLock() }, sel.every((x) => x.locked) ? "Unlock" : "Lock"),
      ),
    );
  }

  // ---- animate --------------------------------------------------------------------

  animate() {
    const ed = this.ed;
    const sel = ed.selected();
    const s = ed.slide();
    if (!sel.length) {
      const tr = s.transition || { type: "none", dur: 0.6 };
      const set = (k, v) => ed.slideSet("Transition", (x) => { x.transition = { ...(x.transition || { type: "none", dur: 0.6 }), [k]: v }; });
      const types = [["none", "None"], ["fade", "Fade"], ["dissolve", "Dissolve"], ["push", "Push"], ["move", "Move in"], ["zoom", "Zoom"]];
      return h("div", { class: "panel" },
        h("h3", {}, "Transition"),
        h("p", { class: "muted small" }, "How this slide appears when you present."),
        h("div", { class: "trgrid" }, types.map(([k, l]) => h("button", { type: "button", class: "trbtn" + (tr.type === k ? " on" : ""), "aria-pressed": String(tr.type === k), onclick: () => set("type", k) }, h("span", { class: "trico " + k }), l))),
        tr.type !== "none" ? [
          row("Duration", slider(tr.dur || 0.6, (v) => set("dur", v), { min: 0.2, max: 3, step: 0.1, fmt: (v) => v.toFixed(1) + " s", label: "Transition duration" })),
          tr.type === "push" || tr.type === "move" ? row("From", seg([["r", "Right", "chevLeft"], ["l", "Left", "chevRight"], ["b", "Bottom", "chevDown"], ["t", "Top", "chevDown"]], tr.dir || "r", (v) => set("dir", v), "Direction")) : "",
          h("div", { class: "rowbtns" },
            h("button", { type: "button", class: "quiet small", onclick: () => this.preview(true) }, "Preview"),
            h("button", { type: "button", class: "quiet small", onclick: () => { const t = M.clone(tr); ed.slideSet("Transition for all", (x) => { x.transition = M.clone(t); }, true); toast("Transition applied to every slide."); } }, "Apply to all slides")),
        ] : "",
        this.buildOrder(s),
      );
    }
    const builds = s.builds || [];
    const one = sel[0];
    const panel = (kind) => {
      const b = builds.find((x) => x.obj === one.id && x.kind === kind);
      const set = (k, v) => ed.slideSet("Build", (x) => {
        x.builds = x.builds || [];
        for (const o of sel) {
          let bb = x.builds.find((y) => y.obj === o.id && y.kind === kind);
          if (k === "fx" && v === "none") { x.builds = x.builds.filter((y) => y !== bb); continue; }
          if (!bb) { bb = { id: M.newId(), obj: o.id, kind, fx: "fade", start: "click", dur: 0.5, delay: 0, dir: "b" }; x.builds.push(bb); }
          bb[k] = v;
        }
      });
      return [
        h("h3", {}, kind === "in" ? "Build in" : "Build out"),
        h("div", { class: "trgrid" }, [["none", "None"], ["appear", kind === "in" ? "Appear" : "Disappear"], ["fade", "Fade"], ["fly", kind === "in" ? "Fly in" : "Fly out"], ["scale", "Scale"]].map(([k, l]) =>
          h("button", { type: "button", class: "trbtn" + ((b ? b.fx : "none") === k ? " on" : ""), onclick: () => set("fx", k) }, h("span", { class: "trico b" + k }), l))),
        b ? [
          row("Start", select([["click", "On click"], ["with", "With previous"], ["after", "After previous"]], b.start, (v) => set("start", v), "Start")),
          b.fx !== "appear" ? row("Duration", slider(b.dur || 0.5, (v) => set("dur", v), { min: 0.1, max: 3, step: 0.1, fmt: (v) => v.toFixed(1) + " s", label: "Build duration" })) : "",
          row("Delay", slider(b.delay || 0, (v) => set("delay", v), { min: 0, max: 5, step: 0.1, fmt: (v) => v.toFixed(1) + " s", label: "Delay" })),
          b.fx === "fly" ? row("From", select([["b", "Bottom"], ["t", "Top"], ["l", "Left"], ["r", "Right"]], b.dir || "b", (v) => set("dir", v), "Direction")) : "",
        ] : "",
      ];
    };
    return h("div", { class: "panel" },
      panel("in"), panel("out"),
      h("div", { class: "rowbtns" }, h("button", { type: "button", class: "quiet small", onclick: () => this.preview(false) }, "Preview")),
      this.buildOrder(s),
    );
  }

  buildOrder(s) {
    const ed = this.ed;
    const builds = s.builds || [];
    if (!builds.length) return "";
    const name = (b) => {
      const f = M.findObject(s, b.obj);
      if (!f) return "Missing object";
      const o = f.obj;
      const t = o.text ? M.plainText(o.text.paras).trim().slice(0, 28) : "";
      return t || ({ text: "Text", shape: SHAPE_NAMES[o.shape] || "Shape", image: "Picture", line: "Line", table: "Table", chart: "Chart", icon: "Icon", group: "Group", video: "Video" }[o.type] || o.type);
    };
    const move = (i, d) => ed.slideSet("Build order", (x) => { const j = i + d; if (j < 0 || j >= x.builds.length) return; [x.builds[i], x.builds[j]] = [x.builds[j], x.builds[i]]; });
    return h("div", {},
      h("h3", {}, "Build order"),
      h("ol", { class: "builds" }, builds.map((b, i) => h("li", { class: ed.sel.has(b.obj) ? "on" : "" },
        h("button", { type: "button", class: "bname", onclick: () => ed.select([b.obj]) }, h("b", {}, name(b)), h("span", { class: "muted small" }, `${b.kind === "in" ? "In" : "Out"} · ${b.fx} · ${{ click: "on click", with: "with previous", after: "after previous" }[b.start]}`)),
        h("button", { type: "button", class: "ib sm", title: "Earlier", onclick: () => move(i, -1), disabled: i === 0 }, icon("chevDown", "up")),
        h("button", { type: "button", class: "ib sm", title: "Later", onclick: () => move(i, 1), disabled: i === builds.length - 1 }, icon("chevDown")),
        h("button", { type: "button", class: "ib sm", title: "Remove build", onclick: () => ed.slideSet("Remove build", (x) => { x.builds.splice(i, 1); }) }, icon("close")),
      ))),
    );
  }

  async preview(transition) {
    const ed = this.ed;
    const { previewSlide } = await import("./present.js");
    previewSlide(ed, transition);
  }

  // ---- document ---------------------------------------------------------------------

  document() {
    const ed = this.ed;
    const d = ed.deck;
    const tgrid = h("div", { class: "themes" });
    for (const t of THEMES) {
      const td = { ...d, theme: deckTheme(t.id) };
      const s = M.newSlideShell("title");
      applyLayout(s, td.theme, "title", d.size);
      s.objects[0].text.paras = [M.para(t.name)];
      s.objects[1].text.paras = [M.para("Subtitle")];
      const el = renderSlide(td, s, { mode: "thumb", media: () => "" });
      el.style.transform = `scale(${120 / d.size.w})`;
      el.style.transformOrigin = "0 0";
      tgrid.append(h("button", { type: "button", class: "theme" + (d.theme.id === t.id ? " on" : ""), title: t.name, "aria-label": "Theme " + t.name, onclick: () => {
        applyTheme(ed.deck, t.id);
        ed.commit("Change theme", { all: true });
        for (const sl of ed.deck.slides) for (const o of sl.objects) if (o.text && sl === ed.slide()) ed.canvas.afterTextChange(o);
      } }, h("div", { class: "lt", style: { width: "120px", height: (120 * d.size.h) / d.size.w + "px" } }, el), h("span", {}, t.name)));
    }
    const setColor = (k, v) => { ed.deck.theme.colors[k] = v; ed.commit("Theme colour", { all: true }); };
    const sizeKey = d.size.w === 1920 && d.size.h === 1080 ? "wide" : d.size.w === 1440 && d.size.h === 1080 ? "standard" : "custom";
    const title = h("input", { type: "text", value: d.title, "aria-label": "Deck title", maxlength: 200 });
    title.addEventListener("change", () => { if (!title.value.trim()) return; ed.deck.title = title.value.trim(); ed.titleEl.textContent = ed.deck.title; document.title = ed.deck.title + " — Slides"; ed.commit("Rename", { meta: true }); });
    const visible = d.slides.filter((s) => !s.hidden).length;
    return h("div", { class: "panel" },
      h("h3", {}, "Deck"),
      title,
      h("p", { class: "muted small" }, `${d.slides.length} slides${visible !== d.slides.length ? `, ${d.slides.length - visible} skipped` : ""}. Saved on this UC-1.`),
      h("h3", {}, "Theme"),
      tgrid,
      h("h3", {}, "Theme colours"),
      h("div", { class: "tcolors" }, M.THEME_KEYS.map((k) => {
        const inp = h("input", { type: "color", value: d.theme.colors[k], "aria-label": THEME_LABELS[k], title: THEME_LABELS[k] });
        inp.addEventListener("change", () => setColor(k, inp.value.toUpperCase()));
        return h("label", { class: "tc" }, inp, h("span", {}, THEME_LABELS[k]));
      })),
      h("h3", {}, "Theme fonts"),
      row("Headings", select(FONTS.map(([n]) => [n, n]).concat(FONTS.some(([n]) => n === d.theme.fonts.h) ? [] : [[d.theme.fonts.h, d.theme.fonts.h]]), d.theme.fonts.h, (v) => { ed.deck.theme.fonts.h = v; ed.commit("Theme font", { all: true }); }, "Heading font")),
      row("Body", select(FONTS.map(([n]) => [n, n]).concat(FONTS.some(([n]) => n === d.theme.fonts.b) ? [] : [[d.theme.fonts.b, d.theme.fonts.b]]), d.theme.fonts.b, (v) => { ed.deck.theme.fonts.b = v; ed.commit("Theme font", { all: true }); }, "Body font")),
      h("div", { class: "rowbtns" }, h("button", { type: "button", class: "quiet small", onclick: () => { const t = deckTheme(d.theme.id === "custom" ? "white" : d.theme.id); ed.deck.theme.colors = t.colors; ed.deck.theme.fonts = t.fonts; ed.commit("Reset theme", { all: true }); } }, "Reset colours and fonts")),
      h("h3", {}, "Slide size"),
      seg([["wide", "16:9"], ["standard", "4:3"], ["custom", "Custom"]], sizeKey, (v) => { if (v === "custom") { this._custom = true; this.refresh(); return; } this.resize(M.SIZES[v]); }, "Slide size"),
      sizeKey === "custom" || this._custom ? h("div", { class: "grid2s" },
        h("label", {}, "Width", num(d.size.w / 144, (v) => this.resize({ w: Math.round(v * 144), h: d.size.h }), { min: 1, max: 56, step: 0.01, unit: "in", label: "Slide width" })),
        h("label", {}, "Height", num(d.size.h / 144, (v) => this.resize({ w: d.size.w, h: Math.round(v * 144) }), { min: 1, max: 56, step: 0.01, unit: "in", label: "Slide height" }))) : "",
      h("h3", {}, "History"),
      h("div", { class: "rowbtns" }, h("button", { type: "button", class: "quiet small", onclick: async () => (await import("./panels.js")).versions(ed) }, "Versions…")),
    );
  }

  resize(size) {
    const ed = this.ed;
    const d = ed.deck;
    const sx = size.w / d.size.w, sy = size.h / d.size.h;
    if (sx === 1 && sy === 1) return;
    const k = Math.min(sx, sy);
    for (const s of d.slides) {
      for (const o of s.objects) {
        if (o.ph) continue;
        const cx = (o.x + o.w / 2) * sx, cy = (o.y + o.h / 2) * sy;
        M.resizeObject(o, { x: cx - (o.w * k) / 2, y: cy - (o.h * k) / 2, w: o.w * k, h: o.h * k });
        if (o.type === "table") M.tableTotals(o);
      }
    }
    d.size = { w: size.w, h: size.h };
    for (const s of d.slides) if (LAYOUTS.some((l) => l[0] === s.layout)) applyLayout(s, d.theme, s.layout, d.size);
    ed.commit("Slide size", { all: true });
    ed.canvas.layout();
  }
}

function union(objs) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const o of objs) {
    const b = M.rotatedBox(o);
    x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w); y2 = Math.max(y2, b.y + b.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

function saveRange() {
  const s = getSelection();
  return s.rangeCount ? s.getRangeAt(0).cloneRange() : null;
}

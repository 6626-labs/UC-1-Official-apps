// Built-in themes, their layouts and the fonts Slides knows. Pure: runs in
// node for tests.
import { newId, para, clone, isEmptyText, makeShape, makeLine } from "./model.js";

// Fonts: a display name (also what .pptx files get) and a CSS stack of
// close local fallbacks. Nothing is downloaded.
export const FONTS = [
  ["Helvetica Neue", '"Helvetica Neue", Helvetica, "Segoe UI", Arial, sans-serif'],
  ["Avenir Next", '"Avenir Next", Avenir, "Segoe UI", "Helvetica Neue", Arial, sans-serif'],
  ["Futura", 'Futura, "Century Gothic", "Avenir Next", "Trebuchet MS", sans-serif'],
  ["Gill Sans", '"Gill Sans", "Gill Sans MT", Calibri, "Trebuchet MS", sans-serif'],
  ["Segoe UI", '"Segoe UI", -apple-system, "Helvetica Neue", Ubuntu, Arial, sans-serif'],
  ["Arial", 'Arial, "Helvetica Neue", Helvetica, "Liberation Sans", sans-serif'],
  ["Calibri", 'Calibri, Carlito, "Segoe UI", "Helvetica Neue", Arial, sans-serif'],
  ["Verdana", 'Verdana, "DejaVu Sans", Geneva, sans-serif'],
  ["Trebuchet MS", '"Trebuchet MS", "Lucida Grande", "Segoe UI", sans-serif'],
  ["Georgia", 'Georgia, "Times New Roman", "DejaVu Serif", serif'],
  ["Baskerville", 'Baskerville, "Baskerville Old Face", "Libre Baskerville", Georgia, serif'],
  ["Palatino", 'Palatino, "Palatino Linotype", "Book Antiqua", "URW Palladio L", Georgia, serif'],
  ["Garamond", 'Garamond, "EB Garamond", "Adobe Garamond Pro", Georgia, serif'],
  ["Times New Roman", '"Times New Roman", Times, "Liberation Serif", serif'],
  ["Cambria", 'Cambria, Caladea, Georgia, serif'],
  ["Rockwell", 'Rockwell, "Rockwell Nova", "Roboto Slab", "Courier New", serif'],
  ["Menlo", 'Menlo, "SF Mono", Consolas, "DejaVu Sans Mono", monospace'],
  ["Courier New", '"Courier New", Courier, "Liberation Mono", monospace'],
  ["Impact", 'Impact, "Haettenschweiler", "Arial Narrow Bold", sans-serif'],
];
const FONT_CSS = new Map(FONTS);

export function fontCss(name) {
  if (!name) return FONT_CSS.get("Helvetica Neue");
  return FONT_CSS.get(name) || `"${String(name).replace(/["\\]/g, "")}", "Helvetica Neue", Arial, sans-serif`;
}

// resolveFont turns "+h" / "+b" (theme heading/body) into a font name.
export function resolveFont(theme, f) {
  if (f === "+h") return theme.fonts.h;
  if (f === "+b" || !f) return theme.fonts.b;
  return f;
}

export function resolveColor(theme, c, fallback = "#000000") {
  if (!c) return fallback;
  if (c[0] === "#") return c;
  return (theme.colors && theme.colors[c]) || fallback;
}

// ---- themes ------------------------------------------------------------------

const solid = (color) => ({ type: "solid", color });
const grad = (a, b, angle = 135) => ({ type: "grad", angle, stops: [{ pos: 0, color: a }, { pos: 1, color: b }] });

export const THEMES = [
  {
    id: "white", name: "White",
    colors: { bg: "#FFFFFF", bg2: "#F2F2F7", tx: "#1D1D1F", tx2: "#6E6E73", a1: "#0071E3", a2: "#34C759", a3: "#FF9500", a4: "#AF52DE", a5: "#FF3B30", a6: "#5AC8FA" },
    fonts: { h: "Helvetica Neue", b: "Helvetica Neue" },
    style: { align: "l", titleSize: 44, heroSize: 72, bodySize: 26, titleBold: true, titleColor: "tx" },
    bg: solid("bg"),
  },
  {
    id: "black", name: "Black",
    colors: { bg: "#000000", bg2: "#1C1C1E", tx: "#F5F5F7", tx2: "#A1A1A6", a1: "#0A84FF", a2: "#30D158", a3: "#FF9F0A", a4: "#BF5AF2", a5: "#FF453A", a6: "#64D2FF" },
    fonts: { h: "Helvetica Neue", b: "Helvetica Neue" },
    style: { align: "c", titleSize: 44, heroSize: 80, bodySize: 26, titleBold: true, titleColor: "tx" },
    bg: solid("bg"),
  },
  {
    id: "gradient", name: "Gradient",
    colors: { bg: "#4338CA", bg2: "#DB2777", tx: "#FFFFFF", tx2: "#E0E7FF", a1: "#FDE047", a2: "#5EEAD4", a3: "#F9A8D4", a4: "#A5B4FC", a5: "#FDBA74", a6: "#FFFFFF" },
    fonts: { h: "Avenir Next", b: "Avenir Next" },
    style: { align: "l", titleSize: 46, heroSize: 76, bodySize: 26, titleBold: true, titleColor: "tx" },
    bg: grad("bg", "bg2", 135),
  },
  {
    id: "serif", name: "Minimal serif",
    colors: { bg: "#FAF7F2", bg2: "#EFE9DF", tx: "#262422", tx2: "#77706A", a1: "#8C5A3C", a2: "#3E6B5A", a3: "#B08D57", a4: "#4F5D75", a5: "#A23B3B", a6: "#6B8F71" },
    fonts: { h: "Baskerville", b: "Helvetica Neue" },
    style: { align: "l", titleSize: 46, heroSize: 72, bodySize: 24, titleBold: false, titleColor: "tx", rule: true },
    bg: solid("bg"),
  },
  {
    id: "bold", name: "Bold colour",
    colors: { bg: "#1F3BFF", bg2: "#1530D8", tx: "#FFFFFF", tx2: "#D6DCFF", a1: "#FFD60A", a2: "#FF6B6B", a3: "#7CF5C4", a4: "#FFFFFF", a5: "#FF9F1C", a6: "#C3B5FF" },
    fonts: { h: "Futura", b: "Avenir Next" },
    style: { align: "l", titleSize: 52, heroSize: 96, bodySize: 26, titleBold: true, titleColor: "tx", upper: false },
    bg: solid("bg"),
  },
  {
    id: "corporate", name: "Corporate blue",
    colors: { bg: "#FFFFFF", bg2: "#EEF3F9", tx: "#1B2A3A", tx2: "#5B6B7C", a1: "#0B3D91", a2: "#1F8FFF", a3: "#00A3A1", a4: "#F2A900", a5: "#D64545", a6: "#7A8CA3" },
    fonts: { h: "Segoe UI", b: "Segoe UI" },
    style: { align: "l", titleSize: 40, heroSize: 60, bodySize: 24, titleBold: true, titleColor: "a1" },
    bg: solid("bg"),
  },
  {
    id: "warm", name: "Warm",
    colors: { bg: "#FFF6EC", bg2: "#FBE7D3", tx: "#3B2A20", tx2: "#87705F", a1: "#D9653B", a2: "#E9A23B", a3: "#7A9E7E", a4: "#B5523B", a5: "#5C7AA6", a6: "#C98B6B" },
    fonts: { h: "Palatino", b: "Gill Sans" },
    style: { align: "l", titleSize: 46, heroSize: 72, bodySize: 26, titleBold: true, titleColor: "tx" },
    bg: solid("bg"),
  },
  {
    id: "tech", name: "Dark tech",
    colors: { bg: "#0D1117", bg2: "#161B22", tx: "#E6EDF3", tx2: "#8B949E", a1: "#3FB950", a2: "#58A6FF", a3: "#D29922", a4: "#BC8CFF", a5: "#F85149", a6: "#39C5CF" },
    fonts: { h: "Menlo", b: "Helvetica Neue" },
    style: { align: "l", titleSize: 40, heroSize: 64, bodySize: 24, titleBold: true, titleColor: "tx", bar: true },
    bg: solid("bg"),
  },
  {
    id: "slate", name: "Slate",
    colors: { bg: "#1E293B", bg2: "#0F172A", tx: "#F8FAFC", tx2: "#94A3B8", a1: "#38BDF8", a2: "#F472B6", a3: "#A3E635", a4: "#FBBF24", a5: "#F87171", a6: "#C084FC" },
    fonts: { h: "Avenir Next", b: "Avenir Next" },
    style: { align: "c", titleSize: 44, heroSize: 76, bodySize: 26, titleBold: true, titleColor: "tx" },
    bg: grad("bg", "bg2", 160),
  },
  {
    id: "mint", name: "Fresh",
    colors: { bg: "#F3FBF7", bg2: "#DDF3E8", tx: "#123B2E", tx2: "#5A7A6D", a1: "#0E9F6E", a2: "#2563EB", a3: "#F59E0B", a4: "#EC4899", a5: "#14B8A6", a6: "#84CC16" },
    fonts: { h: "Gill Sans", b: "Gill Sans" },
    style: { align: "l", titleSize: 46, heroSize: 72, bodySize: 26, titleBold: true, titleColor: "a1", blob: true },
    bg: solid("bg"),
  },
];

export const themeById = (id) => THEMES.find((t) => t.id === id);

// deckTheme is what a deck stores: a copy, so editing colours and fonts
// changes only that deck.
export function deckTheme(id) {
  const t = themeById(id) || THEMES[0];
  return { id: t.id, name: t.name, colors: { ...t.colors }, fonts: { ...t.fonts }, style: { ...t.style }, bg: clone(t.bg) };
}

// ---- layouts -----------------------------------------------------------------

export const LAYOUTS = [
  ["title", "Title"],
  ["titleContent", "Title and content"],
  ["section", "Section header"],
  ["twoContent", "Two content"],
  ["comparison", "Comparison"],
  ["titleOnly", "Title only"],
  ["bigNumber", "Big number"],
  ["quote", "Quote"],
  ["pictureCaption", "Picture with caption"],
  ["blank", "Blank"],
];
export const layoutName = (id) => (LAYOUTS.find((l) => l[0] === id) || [id, id])[1];

export const PROMPTS = {
  title: "Add title", subtitle: "Add subtitle", body: "Add text", body2: "Add text", sub1: "Add heading", sub2: "Add heading",
  num: "100%", caption: "Add caption", quote: "Add quote", attrib: "Name, title", pic: "Add picture",
};

const style = (theme) => ({ align: "l", titleSize: 44, heroSize: 72, bodySize: 26, titleBold: true, titleColor: "tx", ...(theme.style || {}) });

// layoutSpec returns the placeholders of a layout for a theme and slide
// size: [{ph, x, y, w, h, defaults, valign, fit, list}]
export function layoutSpec(theme, layout, size) {
  const st = style(theme);
  const W = size.w, H = size.h;
  const M = Math.round(W * 0.0625);
  const iw = W - 2 * M;
  const ta = st.align === "c" ? "c" : "l";
  const title = (y, h, sz, extra = {}) => ({ ph: "title", x: M, y, w: iw, h, valign: "b", fit: "shrink", defaults: { size: sz, font: "+h", color: st.titleColor, b: st.titleBold ? 1 : 0, align: ta }, ...extra });
  const body = (ph, x, y, w, h, extra = {}) => ({ ph, x, y, w, h, valign: "t", fit: "shrink", list: "bullet", defaults: { size: st.bodySize, font: "+b", color: "tx", align: "l" }, ...extra });
  const top = Math.round(H * 0.065), th = Math.round(H * 0.15);
  const by = top + th + Math.round(H * 0.045), bh = H - by - Math.round(H * 0.09);
  const gap = Math.round(W * 0.03), half = (iw - gap) / 2;
  switch (layout) {
    case "title":
      return [
        title(Math.round(H * 0.2), Math.round(H * 0.34), st.heroSize),
        { ph: "subtitle", x: M, y: Math.round(H * 0.57), w: iw, h: Math.round(H * 0.14), valign: "t", fit: "shrink", defaults: { size: 28, font: "+b", color: "tx2", align: ta } },
      ];
    case "section":
      return [
        title(Math.round(H * 0.3), Math.round(H * 0.26), Math.round(st.heroSize * 0.85)),
        { ph: "subtitle", x: M, y: Math.round(H * 0.58), w: iw, h: Math.round(H * 0.1), valign: "t", fit: "shrink", defaults: { size: 26, font: "+b", color: "tx2", align: ta } },
      ];
    case "titleContent":
      return [title(top, th, st.titleSize), body("body", M, by, iw, bh)];
    case "twoContent":
      return [title(top, th, st.titleSize), body("body", M, by, half, bh), body("body2", M + half + gap, by, half, bh)];
    case "comparison": {
      const hh = Math.round(H * 0.08);
      const sub = (ph, x) => ({ ph, x, y: by, w: half, h: hh, valign: "b", fit: "shrink", defaults: { size: Math.round(st.bodySize * 1.08), font: "+h", color: "a1", b: 1, align: "l" } });
      return [
        title(top, th, st.titleSize),
        sub("sub1", M), body("body", M, by + hh + 12, half, bh - hh - 12),
        sub("sub2", M + half + gap), body("body2", M + half + gap, by + hh + 12, half, bh - hh - 12),
      ];
    }
    case "titleOnly":
      return [title(top, th, st.titleSize)];
    case "bigNumber":
      return [
        { ph: "num", x: M, y: Math.round(H * 0.16), w: iw, h: Math.round(H * 0.42), valign: "b", fit: "shrink", defaults: { size: Math.round(st.heroSize * 2.2), font: "+h", color: "a1", b: 1, align: ta } },
        { ph: "caption", x: M, y: Math.round(H * 0.62), w: iw, h: Math.round(H * 0.16), valign: "t", fit: "shrink", defaults: { size: 30, font: "+b", color: "tx2", align: ta } },
      ];
    case "quote":
      return [
        { ph: "quote", x: M + Math.round(W * 0.04), y: Math.round(H * 0.18), w: iw - Math.round(W * 0.08), h: Math.round(H * 0.46), valign: "m", fit: "shrink", defaults: { size: 44, font: "+h", color: "tx", i: 1, align: ta } },
        { ph: "attrib", x: M + Math.round(W * 0.04), y: Math.round(H * 0.68), w: iw - Math.round(W * 0.08), h: Math.round(H * 0.1), valign: "t", fit: "shrink", defaults: { size: 24, font: "+b", color: "tx2", align: ta } },
      ];
    case "pictureCaption": {
      const pw = Math.round(iw * 0.58);
      return [
        { ph: "pic", kind: "image", x: M, y: Math.round(H * 0.11), w: pw, h: Math.round(H * 0.78) },
        title(Math.round(H * 0.2), Math.round(H * 0.24), st.titleSize, { x: M + pw + gap, w: iw - pw - gap, defaults: { size: st.titleSize, font: "+h", color: st.titleColor, b: st.titleBold ? 1 : 0, align: "l" } }),
        { ph: "caption", x: M + pw + gap, y: Math.round(H * 0.47), w: iw - pw - gap, h: Math.round(H * 0.38), valign: "t", fit: "shrink", defaults: { size: 22, font: "+b", color: "tx2", align: "l" } },
      ];
    }
    default:
      return [];
  }
}

function placeholderObject(spec) {
  if (spec.kind === "image") {
    return { id: newId(), type: "image", ph: spec.ph, x: spec.x, y: spec.y, w: spec.w, h: spec.h, rot: 0, media: null, fit: "cover" };
  }
  return {
    id: newId(), type: "text", ph: spec.ph, x: spec.x, y: spec.y, w: spec.w, h: spec.h, rot: 0,
    text: {
      paras: [para("", spec.list ? { list: spec.list } : {})],
      valign: spec.valign || "t", fit: spec.fit || "shrink", inset: [14, 10, 14, 10],
      defaults: { ...spec.defaults },
    },
  };
}

// applyLayout gives a slide the placeholders of a layout. Placeholders that
// already exist keep their text and move into the new places; empty ones
// the layout does not have are removed, filled ones become text boxes.
export function applyLayout(slide, theme, layout, size) {
  const specs = layoutSpec(theme, layout, size);
  const byPh = new Map();
  for (const o of slide.objects) if (o.ph) byPh.set(o.ph, o);
  // A body can stand in for another body-like placeholder.
  const alias = { body2: ["body"], caption: ["body", "subtitle"], subtitle: ["caption", "body"], quote: ["body", "title"], num: ["title"], attrib: ["subtitle", "caption"] };
  const used = new Set();
  const out = [];
  for (const spec of specs) {
    let o = byPh.get(spec.ph);
    if (!o) for (const a of alias[spec.ph] || []) if (byPh.get(a) && !used.has(a) && !specs.some((s) => s.ph === a)) { o = byPh.get(a); break; }
    if (o && (spec.kind === "image") !== (o.type === "image")) o = null;
    if (o) {
      used.add(o.ph);
      o.ph = spec.ph;
      Object.assign(o, { x: spec.x, y: spec.y, w: spec.w, h: spec.h, rot: 0 });
      if (o.text) {
        o.text.defaults = { ...spec.defaults };
        o.text.valign = spec.valign || o.text.valign;
        o.text.fit = spec.fit || o.text.fit;
        delete o.text.scale;
        if (spec.list) for (const p of o.text.paras) if (p.list === undefined) p.list = spec.list;
      }
    } else o = placeholderObject(spec);
    out.push(o);
  }
  const placed = new Set(out.map((o) => o.id));
  const rest = [];
  for (const o of slide.objects) {
    if (placed.has(o.id)) continue;
    if (o.ph) {
      const empty = o.type === "image" ? !o.media : isEmptyText(o.text);
      if (empty) continue;
      delete o.ph;
    }
    rest.push(o);
  }
  // Placeholders stay at the back, in layout order, like in Keynote.
  slide.objects = [...out, ...rest];
  slide.layout = layout;
  return slide;
}

export function applyTheme(deck, themeId) {
  const old = deck.theme;
  const t = deckTheme(themeId);
  deck.theme = t;
  for (const s of deck.slides) {
    if (s.bg && old && JSON.stringify(s.bg) === JSON.stringify(old.bg)) delete s.bg;
    if (LAYOUTS.some((l) => l[0] === s.layout)) applyLayout(s, t, s.layout, deck.size);
  }
  return deck;
}

// decorations: the theme's master shapes behind every slide of a layout.
// They are drawn, not stored on slides.
export function decorations(theme, layout, size) {
  const st = style(theme);
  const W = size.w, H = size.h;
  const M = Math.round(W * 0.0625);
  const hero = layout === "title" || layout === "section";
  const out = [];
  const box = (x, y, w, h, color, extra = {}) => {
    const s = makeShape(extra.shape || "rect", x, y, w, h, { fill: { type: "solid", color, alpha: extra.alpha }, ...extra });
    delete s.text;
    s.id = "deco-" + out.length;
    out.push(s);
  };
  switch (theme.id) {
    case "serif":
      if (hero) box(M, Math.round(H * 0.17), 90, 4, "a1");
      else if (layout !== "blank" && layout !== "bigNumber" && layout !== "quote" && layout !== "pictureCaption") {
        const l = makeLine(M, Math.round(H * 0.235), W - M, Math.round(H * 0.235), { line: { color: "tx2", w: 1, dash: "solid", head: "none", tail: "none" } });
        l.id = "deco-l";
        out.push(l);
      }
      if (layout === "quote") box(M, Math.round(H * 0.12), 8, Math.round(H * 0.66), "a1");
      break;
    case "bold":
      if (hero) box(W - Math.round(W * 0.28), H - Math.round(W * 0.2), Math.round(W * 0.4), Math.round(W * 0.4), "a1", { shape: "ellipse" });
      else if (layout !== "blank") box(M, Math.round(H * 0.05), 96, 14, "a1");
      break;
    case "corporate":
      if (hero) {
        box(0, 0, Math.round(W * 0.025), H, "a1");
        box(Math.round(W * 0.025), 0, 10, H, "a2");
      } else if (layout !== "blank") {
        box(0, 0, W, 14, "a1");
        box(M, H - Math.round(H * 0.055), W - 2 * M, 2, "bg2");
      }
      break;
    case "warm":
      if (hero) {
        box(W - Math.round(W * 0.22), -Math.round(W * 0.12), Math.round(W * 0.36), Math.round(W * 0.36), "a2", { shape: "ellipse", alpha: 0.35 });
        box(W - Math.round(W * 0.12), Math.round(H * 0.55), Math.round(W * 0.2), Math.round(W * 0.2), "a1", { shape: "ellipse", alpha: 0.25 });
      }
      break;
    case "tech":
      if (layout !== "blank") box(M - 34, hero ? Math.round(H * 0.32) : Math.round(H * 0.1), 8, hero ? Math.round(H * 0.2) : Math.round(H * 0.1), "a1");
      if (hero) box(0, H - 10, W, 10, "a2", { alpha: 0.8 });
      break;
    case "mint":
      if (hero) box(-Math.round(W * 0.08), H - Math.round(H * 0.22), Math.round(W * 0.5), Math.round(H * 0.44), "bg2", { shape: "ellipse" });
      break;
  }
  if (st.align === "c" && layout === "quote") {
    // nothing extra
  }
  return out;
}

export function slideBackground(theme, slide) {
  return slide.bg || theme.bg || { type: "solid", color: "bg" };
}

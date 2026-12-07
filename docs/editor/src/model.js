// The document envelope (format 1) and the tables every part of the editor
// shares: page sizes, paragraph styles, fonts and colours.

export const FORMAT = 1;

// Page sizes in points (1/72 in).
export const PAGE_SIZES = {
  letter: { name: "US Letter", w: 612, h: 792 },
  a4: { name: "A4", w: 595.28, h: 841.89 },
  legal: { name: "US Legal", w: 612, h: 1008 },
  a5: { name: "A5", w: 419.53, h: 595.28 },
};

export const PX = 96 / 72; // CSS pixels per point
// Line spacing is stored as Word's "multiple" (1 = single, 2 = double);
// CSS line-height is that times LINE_CSS.
export const LINE_CSS = 1.2;

// Paragraph styles: name, run defaults and spacing (points). Body text
// takes the document's font and size.
export const STYLES = {
  title: { name: "Title", size: 26, bold: true, before: 0, after: 4, line: 1.0, keep: true },
  subtitle: { name: "Subtitle", size: 14, color: "#6e6e73", before: 0, after: 12, line: 1.0, keep: true },
  h1: { name: "Heading 1", size: 20, bold: true, before: 18, after: 6, line: 1.0, keep: true, level: 1 },
  h2: { name: "Heading 2", size: 16, bold: true, before: 14, after: 4, line: 1.0, keep: true, level: 2 },
  h3: { name: "Heading 3", size: 13, bold: true, before: 12, after: 3, line: 1.0, keep: true, level: 3 },
  h4: { name: "Heading 4", size: 11, bold: true, italic: true, before: 10, after: 2, line: 1.0, keep: true, level: 4 },
  body: { name: "Body", before: 0, after: 8, line: 1.1 },
  quote: { name: "Quote", italic: true, color: "#555555", indent: 24, before: 4, after: 10, line: 1.1 },
  code: { name: "Code", font: "Menlo", size: 10, before: 0, after: 0, line: 1.05, shade: "#f3f3f5" },
  caption: { name: "Caption", size: 9, italic: true, color: "#6e6e73", before: 2, after: 10, line: 1.05 },
};
export const STYLE_ORDER = ["title", "subtitle", "h1", "h2", "h3", "h4", "body", "quote", "code", "caption"];

// Fonts people can pick: names that exist on most systems, each with CSS
// fallbacks for the others and the name written into .docx files.
export const FONTS = {
  "Helvetica Neue": `"Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif`,
  Arial: `Arial, "Liberation Sans", Helvetica, sans-serif`,
  Calibri: `Calibri, Carlito, "Segoe UI", sans-serif`,
  Verdana: `Verdana, "DejaVu Sans", sans-serif`,
  "Trebuchet MS": `"Trebuchet MS", "Lucida Grande", sans-serif`,
  "Gill Sans": `"Gill Sans", "Gill Sans MT", Calibri, sans-serif`,
  "Avenir Next": `"Avenir Next", Avenir, "Segoe UI", sans-serif`,
  Georgia: `Georgia, "DejaVu Serif", serif`,
  "Times New Roman": `"Times New Roman", Times, "Liberation Serif", serif`,
  Palatino: `Palatino, "Palatino Linotype", "Book Antiqua", "URW Palladio L", serif`,
  Garamond: `Garamond, "EB Garamond", "Adobe Garamond Pro", serif`,
  Baskerville: `Baskerville, "Baskerville Old Face", "Libre Baskerville", serif`,
  Cambria: `Cambria, Caladea, Georgia, serif`,
  "Courier New": `"Courier New", Courier, "Liberation Mono", monospace`,
  Menlo: `Menlo, Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace`,
};

export function fontStack(name) {
  return FONTS[name] || `"${String(name).replace(/["\\]/g, "")}", sans-serif`;
}

// fontFromCSS picks a known font from a CSS font-family list, or the first
// named family.
export function fontFromCSS(v) {
  if (!v) return null;
  const names = v.split(",").map((s) => s.trim().replace(/^["']|["']$/g, ""));
  for (const n of names) {
    const hit = Object.keys(FONTS).find((f) => f.toLowerCase() === n.toLowerCase());
    if (hit) return hit;
  }
  const first = names[0];
  if (!first || /^(inherit|initial|serif|sans-serif|monospace|system-ui|-apple-system)$/i.test(first)) return null;
  return first.slice(0, 60);
}

// cssColor normalises a CSS colour to #rrggbb, or null.
export function cssColor(v) {
  if (!v) return null;
  v = String(v).trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(v);
  if (m) return "#" + m[1].split("").map((c) => c + c).join("");
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+%?))?\s*\)$/.exec(v);
  if (m) {
    if (m[4] !== undefined && parseFloat(m[4]) === 0) return null;
    return "#" + [m[1], m[2], m[3]].map((x) => Math.min(255, +x).toString(16).padStart(2, "0")).join("");
  }
  const named = { black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000", blue: "#0000ff", yellow: "#ffff00", gray: "#808080", grey: "#808080", orange: "#ffa500", purple: "#800080" };
  return named[v] || null;
}

export const TEXT_COLORS = ["#000000", "#434343", "#6e6e73", "#a1a1a6", "#d70015", "#c93400", "#b25000", "#248a3d", "#0071e3", "#3634a3", "#8944ab", "#c41e6a"];
export const HIGHLIGHTS = ["#fff59d", "#c5f2c7", "#bde3ff", "#ffd2e6", "#ffd8a8", "#e5d4ff", "#e0e0e0"];
export const SHADES = ["#f2f2f7", "#e5f1ff", "#e8f7ea", "#fff6d6", "#ffe8e5", "#efe7ff", "#d9d9de"];

export function emptyDoc() {
  return { type: "doc", content: [{ type: "paragraph", attrs: { style: "body" } }] };
}

export function newEnvelope(content) {
  return {
    format: FORMAT,
    page: { size: "letter", orientation: "portrait", margins: { top: 72, right: 72, bottom: 72, left: 72 } },
    font: "Helvetica Neue",
    fontSize: 11,
    header: { left: "", center: "", right: "" },
    footer: { left: "", center: "", right: "" },
    firstPage: { different: false, header: { left: "", center: "", right: "" }, footer: { left: "", center: "", right: "" } },
    comments: {},
    settings: { smartQuotes: true, autoTitle: true },
    content: content || emptyDoc(),
  };
}

const zone = () => ({ left: "", center: "", right: "" });

// normalize fills in anything an older or imported envelope lacks, so the
// editor can rely on every field.
export function normalize(env) {
  const base = newEnvelope();
  const out = Object.assign({}, base, env || {});
  out.format = FORMAT;
  out.page = Object.assign({}, base.page, out.page || {});
  out.page.margins = Object.assign({}, base.page.margins, (env && env.page && env.page.margins) || {});
  if (!PAGE_SIZES[out.page.size] && !(out.page.size === "custom" && out.page.width > 0 && out.page.height > 0)) out.page.size = "letter";
  for (const k of ["top", "right", "bottom", "left"]) {
    const v = +out.page.margins[k];
    out.page.margins[k] = Number.isFinite(v) ? Math.min(216, Math.max(0, v)) : 72;
  }
  out.header = Object.assign(zone(), out.header || {});
  out.footer = Object.assign(zone(), out.footer || {});
  out.firstPage = Object.assign({ different: false }, out.firstPage || {});
  out.firstPage.header = Object.assign(zone(), out.firstPage.header || {});
  out.firstPage.footer = Object.assign(zone(), out.firstPage.footer || {});
  out.comments = out.comments && typeof out.comments === "object" ? out.comments : {};
  out.settings = Object.assign({}, base.settings, out.settings || {});
  if (!out.content || out.content.type !== "doc") out.content = emptyDoc();
  if (!(+out.fontSize >= 6 && +out.fontSize <= 72)) out.fontSize = 11;
  if (!out.font) out.font = "Helvetica Neue";
  return out;
}

// pageBox returns the page geometry in CSS pixels.
export function pageBox(env) {
  const p = env.page;
  let w, h;
  if (p.size === "custom") { w = p.width; h = p.height; } else { ({ w, h } = PAGE_SIZES[p.size] || PAGE_SIZES.letter); }
  if (p.orientation === "landscape") [w, h] = [h, w];
  const m = p.margins;
  return {
    w: w * PX, h: h * PX,
    top: m.top * PX, right: m.right * PX, bottom: m.bottom * PX, left: m.left * PX,
    wPt: w, hPt: h,
  };
}

export function pageKey(env) {
  return `${env.page.size}-${env.page.orientation}`;
}

// List items are indented one step per level; the marker hangs in the step.
export const LIST_STEP = 22;

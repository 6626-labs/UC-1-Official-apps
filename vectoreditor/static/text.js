// Text layout and outlines. Every glyph becomes a path, so the canvas, SVG
// and PDF all draw the same shapes. `opentype` is the vendored global.
import * as g from "./core.js";

export const BUNDLED = {
  "Noto Sans": { 400: "NotoSans-Regular", 700: "NotoSans-Bold", "400i": "NotoSans-Italic", "700i": "NotoSans-BoldItalic" },
  "Noto Serif": { 400: "NotoSerif-Regular", 700: "NotoSerif-Bold", "400i": "NotoSerif-Italic", "700i": "NotoSerif-BoldItalic" },
  "Noto Sans Mono": { 400: "NotoSansMono-Regular", 700: "NotoSansMono-Bold" },
};
const MAX_CHARS = 20000;

const uploaded = new Map(); // family → url
const loaded = new Map(); // url → font
const loading = new Map(); // url → promise

export const families = () => [...Object.keys(BUNDLED), ...uploaded.keys()];
export const addUploaded = (family, url) => uploaded.set(family, url);
export const removeUploaded = (family) => uploaded.delete(family);

export function urlOf(node) {
  const faces = BUNDLED[node.font];
  if (faces) {
    const key = (node.weight >= 600 ? "700" : "400") + (node.italic ? "i" : "");
    return `static/faces/${faces[key] || faces[node.weight >= 600 ? "700" : "400"]}.ttf`;
  }
  return uploaded.get(node.font) || `static/faces/${BUNDLED["Noto Sans"][400]}.ttf`;
}

export function register(url, buffer) {
  loaded.set(url, opentype.parse(buffer));
}

// load fetches the fonts the nodes need; true when something new arrived.
export async function load(nodes) {
  const urls = [...new Set(nodes.map(urlOf))].filter((u) => !loaded.has(u));
  await Promise.all(urls.map((url) => {
    if (!loading.has(url)) {
      loading.set(url, fetch(url).then(async (r) => {
        if (!r.ok) throw new Error("A font is missing on the device");
        register(url, await r.arrayBuffer());
      }).catch((e) => { loading.delete(url); throw e; }));
    }
    return loading.get(url);
  }));
  return urls.length > 0;
}

function glyphsOf(font, text, ligatures) {
  if (ligatures) {
    try { return font.stringToGlyphs(text); } catch { /* unsupported tables */ }
  }
  return Array.from(text, (c) => font.charToGlyph(c));
}

// shape returns the glyphs of a run with their x positions.
function shape(font, node, text) {
  const glyphs = glyphsOf(font, text, node.ligatures && !node.tracking);
  const unit = node.size / font.unitsPerEm, items = [];
  let x = 0;
  glyphs.forEach((glyph, i) => {
    items.push({ glyph, x, advance: (glyph.advanceWidth || 0) * unit });
    x += (glyph.advanceWidth || 0) * unit + node.tracking * node.size / 1000;
    if (node.kerning && i + 1 < glyphs.length) {
      try { x += (font.getKerningValue(glyph, glyphs[i + 1]) || 0) * unit; } catch { /* no kerning table */ }
    }
  });
  return { items, width: glyphs.length ? x - node.tracking * node.size / 1000 : 0 };
}

// breakLines wraps one paragraph to a width. Each line keeps its source span.
function breakLines(font, node, paragraph, offset, width) {
  if (!width) return [{ text: paragraph, start: offset, last: true }];
  const words = paragraph.match(/\s*\S+\s*|\s+/g) || [""];
  const lines = [];
  let line = "", start = offset;
  const push = () => { lines.push({ text: line, start }); start += line.length; line = ""; };
  const fits = (s) => shape(font, node, s.trimEnd()).width <= width;
  for (let word of words) {
    if (line && !fits(line + word)) push();
    while (word.trimEnd().length > 1 && !fits(line + word)) {
      let n = word.length - 1;
      while (n > 1 && !fits(word.slice(0, n))) n--;
      line = word.slice(0, n);
      word = word.slice(n);
      push();
    }
    line += word;
  }
  push();
  lines.at(-1).last = true;
  return lines;
}

function outline(glyph, x, y, size) {
  const subs = [];
  let sub = null;
  for (const c of glyph.getPath(x, y, size).commands) {
    if (c.type === "M") subs.push((sub = { closed: false, pts: [g.pt(c.x, c.y)] }));
    else if (!sub) continue;
    else if (c.type === "L") sub.pts.push(g.pt(c.x, c.y));
    else if (c.type === "Q" || c.type === "C") {
      const last = sub.pts.at(-1);
      if (c.type === "C") { last.ox = c.x1; last.oy = c.y1; sub.pts.push(g.pt(c.x, c.y, c.x2, c.y2)); }
      else {
        last.ox = last.x + (2 / 3) * (c.x1 - last.x); last.oy = last.y + (2 / 3) * (c.y1 - last.y);
        sub.pts.push(g.pt(c.x, c.y, c.x + (2 / 3) * (c.x1 - c.x), c.y + (2 / 3) * (c.y1 - c.y)));
      }
    } else if (c.type === "Z") g.closeSub(sub);
  }
  return subs.filter((s) => s.pts.length > 1);
}

// layout places text. subs are in the node's local coordinates, except for
// text on a path, where they are already in document coordinates. overflow
// is what did not fit (for linked boxes).
export function layout(node, text = node.text) {
  const font = loaded.get(urlOf(node));
  const empty = { subs: [], box: [0, -node.size, Math.max(1, node.width || node.size), node.size * 0.3], overflow: "", lines: [] };
  if (!font) return empty;
  const source = String(text).slice(0, MAX_CHARS);
  const ascent = (font.ascender / font.unitsPerEm) * node.size;
  const descent = (-font.descender / font.unitsPerEm) * node.size;
  const step = node.size * node.leading;
  if (node.path) return onPath(font, node, source.replace(/\n/g, " "));

  const lines = [];
  let offset = 0;
  for (const paragraph of source.split("\n")) {
    lines.push(...breakLines(font, node, paragraph, offset, node.width));
    offset += paragraph.length + 1;
  }
  const subs = [], placed = [];
  const box = g.emptyBox();
  let overflow = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], y = i * step + (node.width ? ascent : 0);
    if (node.height && y + descent > node.height + 0.01) { overflow = source.slice(line.start); break; }
    const content = node.width ? line.text.trimEnd() : line.text;
    const { items, width } = shape(font, node, content);
    let x = 0, extra = 0;
    const room = node.width || 0;
    if (node.align === "center") x = (room - width) / 2;
    else if (node.align === "right") x = room - width;
    else if (node.align === "justify" && room && !line.last) {
      const gaps = items.filter((it) => it.glyph.unicode === 32).length;
      extra = gaps ? (room - width) / gaps : 0;
    }
    let shift = 0;
    for (const item of items) {
      subs.push(...outline(item.glyph, x + item.x + shift, y, node.size));
      if (item.glyph.unicode === 32) shift += extra;
    }
    placed.push({ x, y, width: width + shift });
    g.grow(box, x, y - ascent);
    g.grow(box, x + width + shift, y + descent);
  }
  if (node.width) {
    box[0] = 0; box[1] = 0; box[2] = node.width;
    box[3] = node.height || Math.max(box[3], step);
  }
  return { subs, box: g.valid(box) ? box : empty.box, overflow, lines: placed };
}

function onPath(font, node, text) {
  const poly = g.flatten(node.path[0], 0.05);
  if (node.path[0].closed) poly.push(poly[0]);
  const lengths = g.polyLength(poly), total = lengths.at(-1);
  const { items, width } = shape(font, node, text);
  let from = (node.start || 0) * total;
  if (node.align === "center") from += (total - width) / 2;
  else if (node.align === "right") from += total - width;
  const subs = [];
  let overflow = "";
  for (let i = 0; i < items.length; i++) {
    const item = items[i], middle = from + item.x + item.advance / 2;
    if (middle < 0) continue;
    if (middle > total) { overflow = text.slice(i); break; }
    const p = g.along(poly, lengths, middle), cos = Math.cos(p.angle), sin = Math.sin(p.angle);
    const m = [cos, sin, -sin, cos, p.x, p.y];
    subs.push(...g.transformSubs(outline(item.glyph, -item.advance / 2, -(node.shift || 0), node.size), m));
  }
  return { subs, box: g.boundsOf(node.path), overflow, lines: [] };
}

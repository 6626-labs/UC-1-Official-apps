// Things made from data: charts from CSV, traced pictures, templates, and
// the ZIP and ICO files that exports need. No DOM.
import * as g from "./core.js";
import * as model from "./model.js";

// ---- CSV and charts -----------------------------------------------------

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const first = text.split("\n")[0] || "";
  const sep = ["\t", ";", ","].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  for (let i = 0; i < text.length && rows.length < 1000; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows.filter((r) => r.some((c) => c.trim()));
}

const SERIES = ["#1273de", "#e0442e", "#2f9e57", "#f2a31b", "#7048c4", "#0f8f99", "#c4387a", "#6b7280"];

function niceStep(span) {
  const raw = span / 5 || 1, p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((v) => v >= raw);
}

// chart returns a group of editable shapes. The first column holds labels and
// the first row series names.
export function chart(rows, kind, x, y, w, h) {
  if (rows.length < 2 || rows[0].length < 2) throw new Error("The CSV needs a header row, a label column and at least one number column");
  const names = rows[0].slice(1, 9);
  const labels = rows.slice(1, 101).map((r) => String(r[0] ?? ""));
  const values = rows.slice(1, 101).map((r) => names.map((_, i) => { const v = parseFloat(String(r[i + 1] ?? "").replace(/[\s%$€£]/g, "").replace(/,(?=\d{3}\b)/g, "")); return Number.isFinite(v) ? v : 0; }));
  const parts = [];
  const label = (tx, ty, text, align = "center", size = 12) => parts.push(model.textNode(tx, ty, text, { size, align }));
  const shape = (subs, fill, stroke, width = 1) => parts.push(model.path(subs, model.style(fill, stroke, width)));
  if (kind === "pie") {
    const data = values.map((v) => Math.max(0, v[0])), total = data.reduce((a, b) => a + b, 0);
    if (!total) throw new Error("A pie chart needs positive numbers");
    const r = Math.min(w * 0.35, h / 2), cx = x + r, cy = y + h / 2;
    let from = -Math.PI / 2;
    data.forEach((v, i) => {
      const to = from + (v / total) * Math.PI * 2, at = (a) => `${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}`;
      const d = v === total ? null : `M${cx} ${cy}L${at(from)}A${r} ${r} 0 ${to - from > Math.PI ? 1 : 0} 1 ${at(to)}Z`;
      shape(d ? g.parseD(d) : g.ellipse(cx, cy, r, r), SERIES[i % SERIES.length], "#ffffff");
      shape(g.rect(x + r * 2 + 24, y + i * 20 + 4, 12, 12), SERIES[i % SERIES.length], null);
      label(x + r * 2 + 42, y + i * 20 + 14, `${labels[i]} (${Math.round((v / total) * 100)}%)`, "left");
      from = to;
    });
  } else {
    const all = values.flat(), max = Math.max(0, ...all), min = Math.min(0, ...all);
    const step = niceStep(max - min), top = Math.ceil(max / step) * step || step, bottom = Math.floor(min / step) * step;
    const left = x + 46, base = y + h - 24, tall = h - 48;
    const py = (v) => base - ((v - bottom) / (top - bottom)) * tall;
    for (let v = bottom; v <= top + step / 2; v += step) {
      shape(g.line(left, py(v), x + w, py(v)), null, Math.abs(v) < step / 2 ? "#555b66" : "#d8dae0");
      label(left - 6, py(v) + 4, String(+v.toPrecision(10)), "right", 11);
    }
    const slot = (x + w - left) / labels.length;
    labels.forEach((text, i) => label(left + slot * (i + 0.5), base + 16, text, "center", 11));
    names.forEach((name, s) => {
      const fill = SERIES[s % SERIES.length];
      if (kind === "line") {
        const points = values.map((v, i) => [left + slot * (i + 0.5), py(v[s])]);
        if (points.length > 1) shape([g.polySub(points, false)], null, fill, 2.5);
        for (const p of points) shape(g.ellipse(p[0], p[1], 3, 3), fill, null);
      } else {
        const bar = (slot * 0.8) / names.length;
        values.forEach((v, i) => {
          const a = py(Math.max(0, bottom)), b = py(v[s]);
          if (a !== b) shape(g.rect(left + slot * i + slot * 0.1 + bar * s, Math.min(a, b), bar, Math.abs(b - a)), fill, null);
        });
      }
      shape(g.rect(left + s * 110, y + 4, 12, 12), fill, null);
      label(left + s * 110 + 18, y + 14, name, "left");
    });
  }
  return model.group(parts, { name: "Chart" });
}

// ---- Image trace --------------------------------------------------------

// outlines finds the borders of the true pixels of a mask, as rings that run
// clockwise round areas and anticlockwise round holes.
function outlines(mask, w, h) {
  const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x];
  const edges = new Map(); // start corner → end corners
  const key = (x, y) => y * (w + 1) + x;
  const add = (x0, y0, x1, y1) => { const k = key(x0, y0); (edges.get(k) || edges.set(k, []).get(k)).push([x1, y1]); };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!at(x, y)) continue;
      if (!at(x, y - 1)) add(x, y, x + 1, y);
      if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1);
      if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1);
      if (!at(x - 1, y)) add(x, y + 1, x, y);
    }
  }
  const rings = [];
  for (const [start, list] of edges) {
    while (list.length) {
      let x = start % (w + 1), y = Math.floor(start / (w + 1));
      const ring = [[x, y]];
      let next = list.pop();
      while (next && !(next[0] === ring[0][0] && next[1] === ring[0][1]) && ring.length < 1e6) {
        ring.push(next);
        next = edges.get(key(next[0], next[1]))?.pop();
      }
      rings.push(ring);
    }
  }
  return rings;
}

// Midpoints turn the pixel staircase into a line that curves can follow.
const midpoints = (ring) => ring.map((p, i) => { const q = ring[(i + 1) % ring.length]; return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; });

function quantise(data, n) {
  const buckets = new Map();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const k = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    const b = buckets.get(k) || buckets.set(k, [0, 0, 0, 0]).get(k);
    b[0] += data[i]; b[1] += data[i + 1]; b[2] += data[i + 2]; b[3]++;
  }
  const sorted = [...buckets.values()].sort((a, b) => b[3] - a[3]).map((b) => [b[0] / b[3], b[1] / b[3], b[2] / b[3], b[3]]);
  const far = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const picked = [];
  for (let gap = 48; picked.length < n && gap >= 6; gap /= 2) {
    for (const c of sorted) if (picked.length < n && picked.every((p) => far(p, c) > gap * gap)) picked.push(c);
  }
  return picked;
}

// trace turns pixels into filled paths. options: mode "bw" or "colour",
// threshold, colours, detail (smaller is closer), speckle (smallest area).
export function trace({ data, width, height }, options = {}) {
  const { mode = "bw", threshold = 128, colours = 6, detail = 1.2, speckle = 8 } = options;
  let layers;
  if (mode === "bw") {
    const mask = new Uint8Array(width * height);
    for (let i = 0; i < mask.length; i++) mask[i] = data[i * 4 + 3] >= 128 && 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2] < threshold ? 1 : 0;
    layers = [{ colour: "#000000", mask }];
  } else {
    const palette = quantise(data, Math.max(2, Math.min(32, colours)));
    layers = palette.map((c) => ({ colour: model.rgbToHex(c[0], c[1], c[2]), mask: new Uint8Array(width * height), area: 0 }));
    for (let i = 0; i < width * height; i++) {
      if (data[i * 4 + 3] < 128) continue;
      let best = 0, d = Infinity;
      palette.forEach((c, k) => {
        const q = (c[0] - data[i * 4]) ** 2 + (c[1] - data[i * 4 + 1]) ** 2 + (c[2] - data[i * 4 + 2]) ** 2;
        if (q < d) { d = q; best = k; }
      });
      layers[best].mask[i] = 1;
      layers[best].area++;
    }
    layers.sort((a, b) => b.area - a.area);
  }
  const out = [];
  let total = 0;
  for (const layer of layers) {
    const subs = [];
    for (const ring of outlines(layer.mask, width, height)) {
      if (Math.abs(g.ringArea(ring)) < speckle || total > 4000) continue;
      total++;
      subs.push(g.fit(midpoints(ring), detail, true, 60, 4));
    }
    if (subs.length) out.push(model.path(subs, model.style(layer.colour, null)));
  }
  return out;
}

// ---- Templates ----------------------------------------------------------

export const TEMPLATES = ["Logo", "Icon set", "Business card", "Poster"];

export function template(name) {
  const say = (x, y, text, size, extra = {}) => model.textNode(x, y, text, { size, align: "center", ...extra });
  const fill = (subs, c) => model.path(subs, model.style(c, null));
  let doc;
  if (name === "Logo") {
    doc = model.newDoc(800, 600);
    doc.layers[0].children = [fill(g.ellipse(400, 240, 110, 110), "#1273de"), fill(g.polygon(400, 240, 70, 6), "#ffffff"),
      say(400, 440, "Company name", 56, { weight: 700 }), say(400, 482, "A short line about what you do", 20)];
  } else if (name === "Icon set") {
    doc = model.newDoc(24, 24);
    doc.artboards = [];
    ["home", "search", "settings", "user", "mail", "star", "folder", "bell"].forEach((n, i) => doc.artboards.push(model.artboard(n, (i % 4) * 32, Math.floor(i / 4) * 32, 24, 24)));
    doc.grid = 1;
  } else if (name === "Business card") {
    const unit = model.UNITS.mm, w = 85 * unit, h = 55 * unit;
    doc = model.newDoc(w, h, "mm");
    doc.bleed = 3 * unit;
    doc.artboards = [model.artboard("Front", 0, 0, w, h), model.artboard("Back", w + 40, 0, w, h)];
    doc.layers[0].children = [fill(g.rect(-doc.bleed, -doc.bleed, 24, h + doc.bleed * 2), "#e0442e"),
      say(44, 60, "Your Name", 22, { align: "left", weight: 700 }), say(44, 82, "Role", 13, { align: "left" }),
      say(44, h - 30, "hello@example.com", 11, { align: "left" }),
      fill(g.rect(w + 40 - doc.bleed, -doc.bleed, w + doc.bleed * 2, h + doc.bleed * 2), "#14161a"),
      say(w + 40 + w / 2, h / 2 + 8, "Company", 26, { weight: 700, style: model.style("#ffffff", null) })];
  } else {
    const w = 18 * 96, h = 24 * 96;
    doc = model.newDoc(w, h, "in");
    doc.bleed = 12;
    doc.layers[0].children = [fill(g.rect(-12, -12, w + 24, h + 24), "#14161a"), fill(g.ellipse(w / 2, h * 0.38, w * 0.3, w * 0.3), "#f2a31b"),
      say(w / 2, h * 0.72, "EVENT TITLE", 170, { weight: 700, style: model.style("#ffffff", null) }),
      say(w / 2, h * 0.8, "Date · Place", 60, { style: model.style("#ffffff", null) })];
  }
  return doc;
}

// ---- ZIP and ICO --------------------------------------------------------

function concat(chunks) {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
const le = (...fields) => concat(fields.map(([v, size]) => Uint8Array.from({ length: size }, (_, i) => (v >>> (8 * i)) & 255)));

// A store-only ZIP.
export function writeZip(files) {
  const table = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const crc = (d) => { let c = 0xffffffff; for (const b of d) c = table[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const body = [], central = [];
  let at = 0;
  for (const { name, data } of files) {
    const n = new TextEncoder().encode(name), sum = crc(data);
    const common = [[20, 2], [0x800, 2], [0, 2], [0, 4], [sum, 4], [data.length, 4], [data.length, 4], [n.length, 2], [0, 2]];
    const local = concat([le([0x04034b50, 4], ...common), n, data]);
    central.push(concat([le([0x02014b50, 4], [20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [at, 4]), n]));
    body.push(local);
    at += local.length;
  }
  const dir = concat(central);
  return concat([...body, dir, le([0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [dir.length, 4], [at, 4], [0, 2])]);
}

// An ICO holding PNG pictures: [{size, data}].
export function writeIco(images) {
  let at = 6 + images.length * 16;
  const entries = images.map(({ size, data }) => {
    const entry = le([size >= 256 ? 0 : size, 1], [size >= 256 ? 0 : size, 1], [0, 1], [0, 1], [1, 2], [32, 2], [data.length, 4], [at, 4]);
    at += data.length;
    return entry;
  });
  return concat([le([0, 2], [1, 2], [images.length, 2]), ...entries, ...images.map((i) => i.data)]);
}

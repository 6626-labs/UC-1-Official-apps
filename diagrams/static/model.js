// The canvas document: shapes joined by links. Everything read from storage
// or a file passes through clean(), and drawing is built as plain data that
// is turned into DOM nodes or an escaped SVG string.
export const COLOURS = { blue: ["#e8f1fd", "#0071e3"], green: ["#e7f6ec", "#248a3d"], red: ["#fdeaea", "#c9001a"], orange: ["#fdf0e3", "#b35c00"], purple: ["#f1ebfb", "#6b3fc4"], grey: ["#f0f0f2", "#55565a"], white: ["#ffffff", "#1d1d1f"] };
export const SHAPES = { rect: "Rectangle", rounded: "Rounded", ellipse: "Ellipse", diamond: "Decision", parallelogram: "Input / output", cylinder: "Database", document: "Document", note: "Note", cloud: "Cloud", server: "Server", firewall: "Firewall", person: "Person", text: "Text only" };

const num = (v, fallback, min = -100000, max = 100000) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);
const str = (v, max = 500) => (typeof v === "string" ? v.slice(0, max) : "");
const id = (v) => (typeof v === "string" && /^[\w-]{1,40}$/.test(v) ? v : "");

export function clean(raw) {
  const doc = typeof raw === "string" ? JSON.parse(raw || "{}") : raw || {};
  const seen = new Set();
  const shapes = (Array.isArray(doc.shapes) ? doc.shapes : []).slice(0, 2000).filter((s) => id(s?.id) && !seen.has(s.id) && seen.add(s.id)).map((s) => ({
    id: s.id, shape: Object.hasOwn(SHAPES, s.shape) ? s.shape : "rect", x: num(s.x, 0), y: num(s.y, 0), w: num(s.w, 120, 20, 4000), h: num(s.h, 60, 20, 4000),
    label: str(s.label), color: Object.hasOwn(COLOURS, s.color) ? s.color : "blue",
  }));
  const links = (Array.isArray(doc.links) ? doc.links : []).slice(0, 4000).filter((l) => id(l?.id) && seen.has(l.from) && seen.has(l.to) && l.from !== l.to).map((l) => ({
    id: l.id, from: l.from, to: l.to, label: str(l.label, 200), arrow: l.arrow !== false, dashed: !!l.dashed,
  }));
  return { shapes, links };
}

export const newID = (prefix = "s") => prefix + Math.random().toString(36).slice(2, 10);

// Where the line from the middle of a shape towards (x, y) leaves its box.
export function edge(s, x, y) {
  const cx = s.x + s.w / 2, cy = s.y + s.h / 2, dx = x - cx, dy = y - cy;
  if (!dx && !dy) return [cx, cy];
  let k;
  if (s.shape === "ellipse") k = 1 / Math.hypot(dx / (s.w / 2), dy / (s.h / 2));
  else if (s.shape === "diamond") k = 1 / (Math.abs(dx) / (s.w / 2) + Math.abs(dy) / (s.h / 2));
  else k = Math.min(dx ? s.w / 2 / Math.abs(dx) : Infinity, dy ? s.h / 2 / Math.abs(dy) : Infinity);
  k = Math.min(1, k);
  return [cx + dx * k, cy + dy * k];
}

export function wrap(label, width) {
  const perLine = Math.max(4, Math.floor((width - 12) / 7.2));
  const out = [];
  for (const paragraph of label.split("\n")) {
    let line = "";
    for (let word of paragraph.split(/\s+/).filter(Boolean)) {
      while (word.length > perLine) {
        if (line) { out.push(line); line = ""; }
        out.push(word.slice(0, perLine));
        word = word.slice(perLine);
      }
      if (line && line.length + 1 + word.length > perLine) { out.push(line); line = ""; }
      line += (line ? " " : "") + word;
    }
    out.push(line);
  }
  return out.slice(0, 40);
}

const r = (n) => Math.round(n * 10) / 10;

// A drawing node is [tag, attributes, children or text].
export function shapeNodes(s) {
  const [fill, stroke] = COLOURS[s.color];
  const look = { fill, stroke, "stroke-width": 1.5 };
  const { x, y, w, h } = s;
  const path = (d, extra = {}) => ["path", { d, ...look, ...extra }];
  const body = {
    rect: () => [["rect", { x, y, width: w, height: h, rx: 3, ...look }]],
    rounded: () => [["rect", { x, y, width: w, height: h, rx: Math.min(18, h / 2), ...look }]],
    ellipse: () => [["ellipse", { cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2, ...look }]],
    diamond: () => [path(`M${x + w / 2} ${y}L${x + w} ${y + h / 2}L${x + w / 2} ${y + h}L${x} ${y + h / 2}Z`)],
    parallelogram: () => [path(`M${x + w * 0.15} ${y}H${x + w}L${x + w * 0.85} ${y + h}H${x}Z`)],
    cylinder: () => { const e = Math.min(14, h / 5); return [path(`M${x} ${y + e}C${x} ${y - e / 3} ${x + w} ${y - e / 3} ${x + w} ${y + e}V${y + h - e}C${x + w} ${y + h + e / 3} ${x} ${y + h + e / 3} ${x} ${y + h - e}Z`), path(`M${x} ${y + e}C${x} ${y + e * 2.3} ${x + w} ${y + e * 2.3} ${x + w} ${y + e}`, { fill: "none" })]; },
    document: () => [path(`M${x} ${y}H${x + w}V${y + h - 10}C${x + w * 0.7} ${y + h - 22} ${x + w * 0.35} ${y + h + 10} ${x} ${y + h - 6}Z`)],
    note: () => [path(`M${x} ${y}H${x + w - 16}L${x + w} ${y + 16}V${y + h}H${x}Z`, { fill: "#fff6c2", stroke: "#a68a00" }), path(`M${x + w - 16} ${y}V${y + 16}H${x + w}`, { fill: "none", stroke: "#a68a00" })],
    cloud: () => [path(`M${x + w * 0.25} ${y + h * 0.82}C${x - w * 0.05} ${y + h * 0.85} ${x - w * 0.02} ${y + h * 0.35} ${x + w * 0.22} ${y + h * 0.38}C${x + w * 0.2} ${y} ${x + w * 0.62} ${y - h * 0.05} ${x + w * 0.68} ${y + h * 0.25}C${x + w * 1.05} ${y + h * 0.2} ${x + w * 1.06} ${y + h * 0.82} ${x + w * 0.75} ${y + h * 0.82}C${x + w * 0.65} ${y + h * 1.05} ${x + w * 0.38} ${y + h * 1.05} ${x + w * 0.25} ${y + h * 0.82}Z`)],
    server: () => [["rect", { x, y, width: w, height: h * 0.72, rx: 4, ...look }], ...[0.14, 0.34, 0.54].map((f) => path(`M${x + 8} ${y + h * f}H${x + w - 8}`, { fill: "none" }))],
    firewall: () => [["rect", { x, y, width: w, height: h, ...look }], path(`M${x} ${y + h / 3}H${x + w}M${x} ${y + (2 * h) / 3}H${x + w}M${x + w / 2} ${y}V${y + h / 3}M${x + w / 4} ${y + h / 3}V${y + (2 * h) / 3}M${x + (3 * w) / 4} ${y + h / 3}V${y + (2 * h) / 3}M${x + w / 2} ${y + (2 * h) / 3}V${y + h}`, { fill: "none" })],
    person: () => [["circle", { cx: x + w / 2, cy: y + h * 0.18, r: Math.min(w, h) * 0.16, ...look }], path(`M${x + w * 0.12} ${y + h * 0.72}C${x + w * 0.12} ${y + h * 0.3} ${x + w * 0.88} ${y + h * 0.3} ${x + w * 0.88} ${y + h * 0.72}Z`)],
    text: () => [["rect", { x, y, width: w, height: h, fill: "transparent", stroke: "none" }]],
  }[s.shape]();
  // Pictorial shapes carry their label underneath.
  const below = s.shape === "person" || s.shape === "server" || s.shape === "firewall";
  const text = wrap(s.label, below ? Math.max(w, 140) : w);
  const top = below ? y + h * (s.shape === "firewall" ? 1 : 0.76) + 14 : y + h / 2 - ((text.length - 1) * 16) / 2 + 4.5;
  return [...body, ["text", { x: x + w / 2, y: r(top), "text-anchor": "middle", "font-family": "Helvetica, Arial, sans-serif", "font-size": 13, fill: s.shape === "text" ? stroke : "#1d1d1f" },
    text.map((line, i) => ["tspan", { x: x + w / 2, dy: i ? 16 : 0 }, line || " "])]];
}

export function linkNodes(l, shapes) {
  const a = shapes.get(l.from), b = shapes.get(l.to);
  if (!a || !b) return [];
  const [x1, y1] = edge(a, b.x + b.w / 2, b.y + b.h / 2), [x2, y2] = edge(b, a.x + a.w / 2, a.y + a.h / 2);
  const out = [["line", { x1: r(x1), y1: r(y1), x2: r(x2), y2: r(y2), stroke: "#55565a", "stroke-width": 1.5, ...(l.dashed ? { "stroke-dasharray": "6 5" } : {}) }]];
  if (l.arrow) {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const wing = (d) => `${r(x2 - 11 * Math.cos(angle + d))} ${r(y2 - 11 * Math.sin(angle + d))}`;
    out.push(["path", { d: `M${r(x2)} ${r(y2)}L${wing(0.42)}L${wing(-0.42)}Z`, fill: "#55565a" }]);
  }
  if (l.label) {
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, width = l.label.length * 7 + 10;
    out.push(["rect", { x: r(mx - width / 2), y: r(my - 10), width, height: 20, rx: 4, fill: "#ffffff", opacity: 0.92 }]);
    out.push(["text", { x: r(mx), y: r(my + 4), "text-anchor": "middle", "font-family": "Helvetica, Arial, sans-serif", "font-size": 12, fill: "#1d1d1f" }, l.label]);
  }
  return out;
}

export function bounds(doc, pad = 30) {
  if (!doc.shapes.length) return { x: 0, y: 0, w: 600, h: 400 };
  const x = Math.min(...doc.shapes.map((s) => s.x)) - pad, y = Math.min(...doc.shapes.map((s) => s.y)) - pad;
  return { x, y, w: Math.max(...doc.shapes.map((s) => s.x + s.w)) + pad - x, h: Math.max(...doc.shapes.map((s) => s.y + s.h)) + pad + 24 - y };
}

export const escape = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const serialise = ([tag, attrs, kids]) => {
  const head = `<${tag}${Object.entries(attrs).map(([k, v]) => ` ${k}="${escape(v)}"`).join("")}`;
  if (kids === undefined) return head + "/>";
  return `${head}>${Array.isArray(kids) ? kids.map(serialise).join("") : escape(kids)}</${tag}>`;
};

export function toSVG(doc) {
  const b = bounds(doc), shapes = new Map(doc.shapes.map((s) => [s.id, s]));
  const nodes = [...doc.links.flatMap((l) => linkNodes(l, shapes)), ...doc.shapes.flatMap(shapeNodes)];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${r(b.w)}" height="${r(b.h)}" viewBox="${r(b.x)} ${r(b.y)} ${r(b.w)} ${r(b.h)}"><rect x="${r(b.x)}" y="${r(b.y)}" width="${r(b.w)}" height="${r(b.h)}" fill="#ffffff"/>${nodes.map(serialise).join("")}</svg>`;
}

// Mermaid flowchart from a canvas, for people who want it as text.
export function toMermaid(doc) {
  const q = (s) => '"' + String(s).replace(/"/g, "'").replace(/\n/g, " ") + '"';
  const wrapShape = { diamond: ["{", "}"], ellipse: ["([", "])"], rounded: ["(", ")"], cylinder: ["[(", ")]"] };
  const name = new Map(doc.shapes.map((s, i) => [s.id, "n" + i]));
  return ["flowchart TD", ...doc.shapes.map((s) => { const [a, b] = wrapShape[s.shape] || ["[", "]"]; return `    ${name.get(s.id)}${a}${q(s.label || " ")}${b}`; }),
    ...doc.links.map((l) => {
      const line = l.dashed ? (l.arrow ? "-.->" : "-.-") : l.arrow ? "-->" : "---";
      return `    ${name.get(l.from)} ${line}${l.label ? "|" + q(l.label) + "|" : ""} ${name.get(l.to)}`;
    })].join("\n");
}

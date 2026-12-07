// The slide model: a deck is plain JSON (format 1), documented in
// slides/README.md. Everything here is pure and runs in node for tests.
//
// Units: positions and sizes are stage units, 144 per inch (a 16:9 slide
// is 1920 × 1080 = 13.333 × 7.5 in). Font sizes and line widths are points
// (2 units each). Colours are "#rrggbb" or a theme key (bg, bg2, tx, tx2,
// a1–a6) so a theme change recolours the deck.

export const FORMAT = 1;
export const UNITS_PER_INCH = 144;
export const PT = 2; // stage units per point

export const SIZES = {
  wide: { w: 1920, h: 1080, label: "Widescreen 16:9" },
  standard: { w: 1440, h: 1080, label: "Standard 4:3" },
};

const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export function newId(n = 10) {
  let s = "";
  const buf = new Uint8Array(n);
  globalThis.crypto.getRandomValues(buf);
  for (const b of buf) s += ALPHA[b % 62];
  return s;
}

export const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

export const THEME_KEYS = ["bg", "bg2", "tx", "tx2", "a1", "a2", "a3", "a4", "a5", "a6"];

// ---- text ------------------------------------------------------------------

export function para(text = "", props = {}) {
  return { runs: text === "" ? [] : [{ t: text }], ...props };
}

export function paras(lines, props = {}) {
  return (Array.isArray(lines) ? lines : String(lines).split("\n")).map((l) =>
    typeof l === "string" ? para(l, props) : l,
  );
}

export function paraText(p) {
  return (p.runs || []).map((r) => r.t).join("");
}

export function plainText(ps) {
  return (ps || []).map(paraText).join("\n");
}

export function isEmptyText(t) {
  return !t || !t.paras || t.paras.every((p) => !paraText(p).trim());
}

// ---- objects ---------------------------------------------------------------

export function makeText(x, y, w, h, lines, defaults = {}, extra = {}) {
  return {
    id: newId(),
    type: "text",
    x, y, w, h, rot: 0,
    text: { paras: paras(lines), valign: "t", fit: "grow", inset: [14, 10, 14, 10], defaults: { size: 24, font: "+b", color: "tx", ...defaults } },
    ...extra,
  };
}

export function makeShape(shape, x, y, w, h, extra = {}) {
  return {
    id: newId(), type: "shape", shape, x, y, w, h, rot: 0,
    fill: { type: "solid", color: "a1" }, line: null, shadow: null,
    text: { paras: [], valign: "m", fit: "none", inset: [14, 10, 14, 10], defaults: { size: 20, font: "+b", color: "#ffffff", align: "c" } },
    ...extra,
  };
}

export function makeLine(x1, y1, x2, y2, extra = {}) {
  const o = { id: newId(), type: "line", a: { x: x1, y: y1 }, b: { x: x2, y: y2 }, line: { color: "tx", w: 3, dash: "solid", head: "none", tail: "none" }, ...extra };
  return syncLine(o);
}

// syncLine keeps a line's box (x, y, w, h) around its two end points.
export function syncLine(o) {
  o.x = Math.min(o.a.x, o.b.x);
  o.y = Math.min(o.a.y, o.b.y);
  o.w = Math.abs(o.b.x - o.a.x);
  o.h = Math.abs(o.b.y - o.a.y);
  o.rot = 0;
  return o;
}

export function makeTable(x, y, w, h, rows = 3, cols = 3) {
  const cw = w / cols, rh = h / rows;
  return {
    id: newId(), type: "table", x, y, w, h, rot: 0,
    cols: Array(cols).fill(cw), rows: Array(rows).fill(rh),
    cells: Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ paras: [para("")] }))),
    style: { header: true, band: true, firstCol: false, accent: "a1", size: 18 },
  };
}

export function makeChart(kind, x, y, w, h) {
  return {
    id: newId(), type: "chart", chart: kind, x, y, w, h, rot: 0,
    data: {
      cats: ["Q1", "Q2", "Q3", "Q4"],
      series: [
        { name: "Revenue", values: [12, 19, 24, 31] },
        { name: "Costs", values: [9, 11, 14, 16] },
      ],
    },
    title: "", legend: "b", labels: false, grid: true, stacked: false,
  };
}

export function tableTotals(t) {
  t.w = t.cols.reduce((a, b) => a + b, 0);
  t.h = t.rows.reduce((a, b) => a + b, 0);
  return t;
}

// ---- walking -----------------------------------------------------------------

export function walk(objects, fn, parent = null) {
  for (const o of objects || []) {
    fn(o, parent);
    if (o.type === "group") walk(o.children, fn, o);
  }
}

export function findObject(slide, id) {
  let found = null;
  const visit = (list) => {
    for (let i = 0; i < list.length && !found; i++) {
      const o = list[i];
      if (o.id === id) found = { obj: o, list, index: i };
      else if (o.type === "group") visit(o.children);
    }
  };
  visit(slide.objects);
  return found;
}

export function groupBox(g) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const c of g.children) {
    const b = rotatedBox(c);
    x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w); y2 = Math.max(y2, b.y + b.h);
  }
  Object.assign(g, { x: x1, y: y1, w: x2 - x1, h: y2 - y1, rot: 0 });
  return g;
}

// rotatedBox is the axis-aligned box around a (possibly rotated) object.
export function rotatedBox(o) {
  const r = ((o.rot || 0) * Math.PI) / 180;
  if (!r) return { x: o.x, y: o.y, w: o.w, h: o.h };
  const c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r));
  const w = o.w * c + o.h * s, h = o.w * s + o.h * c;
  return { x: o.x + o.w / 2 - w / 2, y: o.y + o.h / 2 - h / 2, w, h };
}

export function moveObject(o, dx, dy) {
  o.x += dx; o.y += dy;
  if (o.type === "line") { o.a.x += dx; o.a.y += dy; o.b.x += dx; o.b.y += dy; }
  if (o.type === "group") for (const c of o.children) moveObject(c, dx, dy);
}

// resizeObject maps an object from its old box to a new one (groups scale
// their children; lines scale their end points).
export function resizeObject(o, nb) {
  const ob = { x: o.x, y: o.y, w: o.w || 1, h: o.h || 1 };
  const sx = nb.w / ob.w, sy = nb.h / ob.h;
  const map = (p) => ({ x: nb.x + (p.x - ob.x) * (o.w ? sx : 1), y: nb.y + (p.y - ob.y) * (o.h ? sy : 1) });
  if (o.type === "line") {
    o.a = map(o.a); o.b = map(o.b);
    if (!o.w) { o.a.x = o.b.x = nb.x + nb.w / 2; }
    if (!o.h) { o.a.y = o.b.y = nb.y + nb.h / 2; }
    return syncLine(o);
  }
  if (o.type === "group") {
    for (const c of o.children) {
      const p = map({ x: c.x, y: c.y });
      resizeObject(c, { x: p.x, y: p.y, w: c.w * sx, h: c.h * sy });
    }
  }
  if (o.type === "table") {
    o.cols = o.cols.map((c) => c * sx);
    o.rows = o.rows.map((r) => r * sy);
  }
  Object.assign(o, nb);
  return o;
}

// withNewIds copies objects (for paste and duplicate) with fresh ids, and
// returns the id map so builds can follow.
export function withNewIds(objs, map = {}) {
  const out = clone(objs);
  walk(out, (o) => {
    const id = newId();
    map[o.id] = id;
    o.id = id;
    delete o.ph;
  });
  return out;
}

export function duplicateSlide(slide) {
  const s = clone(slide);
  s.id = newId();
  const map = {};
  walk(s.objects, (o) => {
    map[o.id] = newId();
    o.id = map[o.id];
  });
  s.builds = (s.builds || []).filter((b) => map[b.obj]).map((b) => ({ ...b, id: newId(), obj: map[b.obj] }));
  delete s.section;
  return s;
}

// ---- deck ------------------------------------------------------------------

export function newSlideShell(layout = "blank") {
  return { id: newId(), layout, objects: [], notes: "", builds: [], transition: { type: "none", dur: 0.6 } };
}

export function mediaRefs(deck) {
  const out = new Set();
  for (const s of deck.slides) {
    if (s.bg && s.bg.media) out.add(s.bg.media);
    walk(s.objects, (o) => {
      if (o.media) out.add(o.media);
      if (o.poster) out.add(o.poster);
    });
  }
  return out;
}

// deckText is the text the library searches: titles first.
export function deckText(deck, limit = 2000) {
  let out = "";
  for (const s of deck.slides) {
    walk(s.objects, (o) => {
      if (out.length > limit) return;
      if (o.text) out += plainText(o.text.paras) + " ";
      if (o.type === "table") for (const row of o.cells) for (const c of row) out += plainText(c.paras) + " ";
    });
    if (out.length > limit) break;
  }
  return out.replace(/\s+/g, " ").trim().slice(0, limit);
}

const num = (v, d) => (typeof v === "number" && isFinite(v) ? v : d);

// normalizeDeck accepts what an older or a hand-edited file holds and fills
// in defaults, so the editor can rely on every field.
export function normalizeDeck(d) {
  if (!d || typeof d !== "object") throw new Error("This is not a Slides deck.");
  if (d.format > FORMAT) throw new Error("This deck was made by a newer version of Slides. Update the app to open it.");
  d.format = FORMAT;
  d.title = typeof d.title === "string" && d.title.trim() ? d.title : "Untitled";
  d.size = d.size && d.size.w > 0 && d.size.h > 0 ? { w: num(d.size.w, 1920), h: num(d.size.h, 1080) } : { ...SIZES.wide };
  if (!Array.isArray(d.slides)) d.slides = [];
  if (!d.theme || !d.theme.colors) throw new Error("The deck has no theme.");
  d.theme.fonts = d.theme.fonts || { h: "Helvetica Neue", b: "Helvetica Neue" };
  for (const s of d.slides) {
    s.id = s.id || newId();
    s.objects = Array.isArray(s.objects) ? s.objects : [];
    s.builds = Array.isArray(s.builds) ? s.builds : [];
    s.notes = typeof s.notes === "string" ? s.notes : "";
    s.transition = s.transition && s.transition.type ? s.transition : { type: "none", dur: 0.6 };
    s.layout = s.layout || "blank";
    walk(s.objects, (o) => {
      o.id = o.id || newId();
      o.x = num(o.x, 0); o.y = num(o.y, 0); o.w = num(o.w, 0); o.h = num(o.h, 0); o.rot = num(o.rot, 0);
      if (o.type === "line") {
        o.a = o.a || { x: o.x, y: o.y };
        o.b = o.b || { x: o.x + o.w, y: o.y + o.h };
        syncLine(o);
      }
      if (o.text) o.text.paras = Array.isArray(o.text.paras) ? o.text.paras : [];
    });
  }
  if (!d.slides.length) d.slides.push(newSlideShell("blank"));
  return d;
}

// Build steps for presenting: each click starts a step; "with" and
// "after" builds join the step before them.
export function buildSteps(slide) {
  const steps = [];
  for (const b of slide.builds || []) {
    if (!findObject(slide, b.obj)) continue;
    if (b.start === "click" || !steps.length) steps.push([b]);
    else steps[steps.length - 1].push(b);
  }
  return steps;
}

// initiallyHidden: objects whose first build is a build-in start hidden.
export function initiallyHidden(slide) {
  const seen = new Set(), hidden = new Set();
  for (const b of slide.builds || []) {
    if (seen.has(b.obj)) continue;
    seen.add(b.obj);
    if (b.kind === "in") hidden.add(b.obj);
  }
  return hidden;
}

// visibleSlides skips slides marked "Skip".
export function visibleSlides(deck) {
  return deck.slides.filter((s) => !s.hidden);
}

// Find text across a deck: returns {slide, obj, cell?, para, start, end}.
export function findAll(deck, query, { matchCase = false, words = false } = {}) {
  if (!query) return [];
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(words ? `\\b${esc}\\b` : esc, matchCase ? "g" : "gi");
  const out = [];
  const scan = (s, o, ps, cell, kind) => {
    ps.forEach((p, pi) => {
      const t = paraText(p);
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(t))) {
        out.push({ slide: s.id, obj: o && o.id, cell, para: pi, start: m.index, end: m.index + m[0].length, kind });
        if (!m[0].length) re.lastIndex++;
      }
    });
  };
  for (const s of deck.slides) {
    walk(s.objects, (o) => {
      if (o.text) scan(s, o, o.text.paras, null, "text");
      if (o.type === "table") o.cells.forEach((row, r) => row.forEach((c, ci) => scan(s, o, c.paras, [r, ci], "cell")));
    });
    if (s.notes) scan(s, null, s.notes.split("\n").map((l) => para(l)), null, "notes");
  }
  return out;
}

// replaceInRuns replaces [start, end) of a paragraph's text, keeping the
// formatting of the run where the match starts.
export function replaceInPara(p, start, end, repl) {
  let pos = 0;
  const runs = [];
  let placed = false;
  for (const r of p.runs) {
    const a = pos, b = pos + r.t.length;
    pos = b;
    if (b <= start || a >= end) { runs.push(r); continue; }
    const before = r.t.slice(0, Math.max(0, start - a));
    const after = r.t.slice(Math.max(0, end - a));
    let t = before;
    if (!placed) { t += repl; placed = true; }
    t += after;
    if (t) runs.push({ ...r, t });
  }
  p.runs = runs;
}

export function replaceAll(deck, query, repl, opts = {}) {
  const hits = findAll(deck, query, opts);
  // Replace from the end of each paragraph so offsets stay valid.
  hits.sort((x, y) => y.start - x.start);
  for (const h of hits) {
    const s = deck.slides.find((x) => x.id === h.slide);
    if (h.kind === "notes") continue;
    const o = findObject(s, h.obj).obj;
    const ps = h.kind === "cell" ? o.cells[h.cell[0]][h.cell[1]].paras : o.text.paras;
    replaceInPara(ps[h.para], h.start, h.end, repl);
  }
  // Notes are plain text.
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(opts.words ? `\\b${esc}\\b` : esc, opts.matchCase ? "g" : "gi");
  for (const s of deck.slides) if (s.notes) s.notes = s.notes.replace(re, () => repl);
  return hits.length;
}

// Draws the figure the engine sends (see engine/shim/__mdfig__.m) as SVG.
// Text stays one size at any panel width: the drawing is laid out in real
// pixels and redrawn when the panel changes size.
const NS = "http://www.w3.org/2000/svg";

const make = (tag, attrs = {}, ...kids) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) n.setAttribute(k, v);
  n.append(...kids);
  return n;
};
const text = (s, attrs) => { const t = make("text", attrs); t.textContent = s; return t; };

const LETTERS = { r: "--plot-4", g: "--plot-3", b: "--plot-1", c: "--plot-c", m: "--plot-5", y: "--plot-2", k: "--text", w: "--muted" };
const FONT = "var(--sans)";
const rgbText = (r, g, b) => `rgb(${r}, ${g}, ${b})`;

// Colour of a series: letter, [r g b] in 0..1, or the next in the cycle.
function colourOf(s, index) {
  const c = s.color;
  if (Array.isArray(c) && c.length === 3) return rgbText(...c.map((v) => Math.round(255 * Math.min(1, Math.max(0, v)))));
  if (typeof c === "string" && LETTERS[c]) return `var(${LETTERS[c]})`;
  if (typeof c === "string" && /^[a-z]+$/.test(c) && LETTERS[c[0]] && c.length > 1) return `var(${LETTERS[{ red: "r", green: "g", blue: "b", cyan: "c", magenta: "m", yellow: "y", black: "k", white: "w" }[c] || c[0]]})`;
  return `var(--plot-${(index % 7) + 1})`;
}

export function niceTicks(lo, hi, count = 6) {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const out = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toPrecision(12));
  return out;
}

export function formatTick(v) {
  if (v === 0) return "0";
  const a = Math.abs(v);
  if (a >= 1e5 || a < 1e-3) return v.toExponential(1).replace("e+", "e");
  return String(+v.toPrecision(4));
}

// Level curves of a grid by marching squares. X, Y, Z are equal-sized
// matrices (arrays of rows). Returns segments [x1, y1, x2, y2].
export function contourSegments(X, Y, Z, level) {
  const out = [];
  const at = (a, b, i, j, k, l) => {
    const za = Z[i][j], zb = Z[k][l];
    const t = za === zb ? 0.5 : (level - za) / (zb - za);
    return [X[i][j] + t * (X[k][l] - X[i][j]), Y[i][j] + t * (Y[k][l] - Y[i][j])];
  };
  for (let i = 0; i + 1 < Z.length; i++) {
    for (let j = 0; j + 1 < Z[i].length; j++) {
      const c = [Z[i][j], Z[i][j + 1], Z[i + 1][j + 1], Z[i + 1][j]];
      if (c.some((v) => v === null || Number.isNaN(v))) continue;
      const code = (c[0] > level ? 1 : 0) | (c[1] > level ? 2 : 0) | (c[2] > level ? 4 : 0) | (c[3] > level ? 8 : 0);
      const e = {
        T: () => at(0, 0, i, j, i, j + 1), R: () => at(0, 0, i, j + 1, i + 1, j + 1),
        B: () => at(0, 0, i + 1, j, i + 1, j + 1), L: () => at(0, 0, i, j, i + 1, j),
      };
      const centre = (c[0] + c[1] + c[2] + c[3]) / 4 > level;
      const pairs = {
        1: ["LT"], 2: ["TR"], 3: ["LR"], 4: ["RB"], 5: centre ? ["TR", "LB"] : ["LT", "RB"], 6: ["TB"], 7: ["LB"],
        8: ["LB"], 9: ["TB"], 10: centre ? ["LT", "RB"] : ["TR", "LB"], 11: ["RB"], 12: ["LR"], 13: ["TR"], 14: ["LT"],
      }[code] || [];
      for (const p of pairs) out.push([...e[p[0]](), ...e[p[1]]()]);
    }
  }
  return out;
}

// getComputedStyle gives colour tokens in more than one notation.
export function toRgb(css) {
  const m = css.match(/^rgba?\(([^)]+)\)/);
  if (m) return m[1].split(/[ ,/]+/).slice(0, 3).map(Number);
  const c = css.match(/^color\(srgb ([^)]+)\)/);
  if (c) return c[1].split(/[ /]+/).slice(0, 3).map((v) => Math.round(+v * 255));
  return [0, 0, 0];
}

export class PlotView {
  constructor(box) {
    this.box = box;
    this.fig = null;
    this.zoomMode = false;
    this.view = null; // {x0, x1, y0, y1} while zoomed
    this.az = -37.5;
    this.el = 30;
    this.scales = null;
    new ResizeObserver(() => this.draw()).observe(box);
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.draw());
  }

  set(fig) {
    this.fig = fig && fig.series ? fig : null;
    this.view = null;
    this.draw();
  }

  setZoom(on) { this.zoomMode = on; this.box.dataset.zoom = on ? "1" : ""; }
  reset() { this.view = null; this.az = -37.5; this.el = 30; this.draw(); }
  get empty() { return !this.fig || !this.fig.series.length; }
  get is3d() { return !this.empty && this.fig.series.some((s) => s.type === "surf" || s.type === "mesh"); }

  draw() {
    rampEnds = null;
    const W = this.box.clientWidth;
    if (!W) return;
    if (this.empty) {
      this.box.replaceChildren(Object.assign(document.createElement("p"), { className: "none", textContent: "Nothing plotted yet. Try plot(1:10)." }));
      return;
    }
    const H = Math.round(Math.min(560, Math.max(200, W * 0.66)));
    const svg = make("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img", "aria-label": this.fig.title || "Plot", style: `font: 11px ${FONT}` });
    if (this.is3d) this.draw3d(svg, W, H);
    else this.draw2d(svg, W, H);
    this.box.replaceChildren(svg);
    this.attach(svg);
  }

  // ---- 2-D ----
  bounds() {
    const f = this.fig;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const lx = f.xscale === "log", ly = f.yscale === "log";
    const add = (x, y) => {
      if (Number.isFinite(x) && (!lx || x > 0)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
      if (Number.isFinite(y) && (!ly || y > 0)) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    };
    for (const s of f.series) {
      if (s.type === "contour") { s.x.flat().forEach((v) => add(v, NaN)); s.y.flat().forEach((v) => add(NaN, v)); continue; }
      const half = s.type === "hist" ? s.width / 2 : s.type === "bar" ? 0.4 : 0;
      s.x.forEach((x, i) => {
        add(x - half, s.y[i]);
        add(x + half, s.y[i]);
        if (s.type === "bar" || s.type === "hist") add(x, 0);
      });
    }
    if (!Number.isFinite(x0)) { x0 = 0; x1 = 1; }
    if (!Number.isFinite(y0)) { y0 = 0; y1 = 1; }
    if (x0 === x1) { x0 -= 0.5; x1 += 0.5; }
    if (y0 === y1) { y0 -= 0.5; y1 += 0.5; }
    if (f.xlim.length === 2) [x0, x1] = f.xlim;
    else if (!lx) { const p = (x1 - x0) * 0.02; if (!f.series.some((s) => s.type === "bar" || s.type === "hist")) { x0 -= p; x1 += p; } }
    if (f.ylim.length === 2) [y0, y1] = f.ylim;
    else if (!ly) { const p = (y1 - y0) * 0.05; y1 += p; if (!f.series.some((s) => s.type === "bar" || s.type === "hist")) y0 -= p; }
    if (this.view) ({ x0, x1, y0, y1 } = this.view);
    return { x0, x1, y0, y1 };
  }

  draw2d(svg, W, H) {
    const f = this.fig;
    const m = { l: 52, r: 14, t: f.title ? 30 : 12, b: f.xlabel ? 42 : 28 };
    const w = W - m.l - m.r, h = H - m.t - m.b;
    let { x0, x1, y0, y1 } = this.bounds();
    const lx = f.xscale === "log", ly = f.yscale === "log";
    if (f.equal) {
      const k = Math.max((x1 - x0) / w, (y1 - y0) / h);
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      x0 = cx - (k * w) / 2; x1 = cx + (k * w) / 2; y0 = cy - (k * h) / 2; y1 = cy + (k * h) / 2;
    }
    const tx = lx ? Math.log10 : (v) => v, ty = ly ? Math.log10 : (v) => v;
    const sx = (v) => m.l + ((tx(v) - tx(Math.max(x0, lx ? 1e-300 : -Infinity))) / (tx(x1) - tx(Math.max(x0, lx ? 1e-300 : -Infinity)))) * w;
    const sy = (v) => m.t + h - ((ty(v) - ty(Math.max(y0, ly ? 1e-300 : -Infinity))) / (ty(y1) - ty(Math.max(y0, ly ? 1e-300 : -Infinity)))) * h;
    this.scales = { m, w, h, x0, x1, y0, y1, lx, ly, sx, sy };

    const ticks = (lo, hi, log) => {
      if (!log) return niceTicks(lo, hi, w > 300 ? 6 : 4);
      const out = [];
      for (let k = Math.ceil(Math.log10(lo)); k <= Math.floor(Math.log10(hi)); k++) out.push(10 ** k);
      return out.length ? out : [lo, hi];
    };
    const xt = ticks(x0, x1, lx), yt = ticks(y0, y1, ly);
    const clip = "clip" + Math.random().toString(36).slice(2);
    svg.append(make("clipPath", { id: clip }, make("rect", { x: m.l, y: m.t, width: w, height: h })));
    if (f.grid) {
      for (const v of xt) svg.append(make("line", { x1: sx(v), x2: sx(v), y1: m.t, y2: m.t + h, stroke: "var(--separator)" }));
      for (const v of yt) svg.append(make("line", { y1: sy(v), y2: sy(v), x1: m.l, x2: m.l + w, stroke: "var(--separator)" }));
    }
    svg.append(make("rect", { x: m.l, y: m.t, width: w, height: h, fill: "none", stroke: "var(--border)" }));
    for (const v of xt) {
      svg.append(make("line", { x1: sx(v), x2: sx(v), y1: m.t + h, y2: m.t + h + 4, stroke: "var(--muted)" }));
      svg.append(text(formatTick(v), { x: sx(v), y: m.t + h + 16, "text-anchor": "middle", fill: "var(--muted)" }));
    }
    for (const v of yt) {
      svg.append(make("line", { y1: sy(v), y2: sy(v), x1: m.l - 4, x2: m.l, stroke: "var(--muted)" }));
      svg.append(text(formatTick(v), { x: m.l - 8, y: sy(v) + 4, "text-anchor": "end", fill: "var(--muted)" }));
    }
    if (f.title) svg.append(text(f.title, { x: m.l + w / 2, y: 18, "text-anchor": "middle", fill: "var(--text)", "font-weight": 600, "font-size": 13 }));
    if (f.xlabel) svg.append(text(f.xlabel, { x: m.l + w / 2, y: H - 6, "text-anchor": "middle", fill: "var(--text)", "font-size": 12 }));
    if (f.ylabel) svg.append(text(f.ylabel, { x: 12, y: m.t + h / 2, "text-anchor": "middle", fill: "var(--text)", "font-size": 12, transform: `rotate(-90 12 ${m.t + h / 2})` }));

    const body = make("g", { "clip-path": `url(#${clip})` });
    svg.append(body);
    const ok = (x, y) => Number.isFinite(x) && Number.isFinite(y) && (!lx || x > 0) && (!ly || y > 0);
    f.series.forEach((s, i) => {
      const colour = colourOf(s, s.index ?? i);
      if (s.type === "line") {
        const dash = { "--": "7 4", ":": "2 3", "-.": "7 3 2 3" }[s.line];
        if (s.line !== "none") {
          let d = "", pen = false;
          s.x.forEach((x, k) => {
            const y = s.y[k];
            if (!ok(x, y)) { pen = false; return; }
            d += `${pen ? "L" : "M"}${sx(x).toFixed(1)} ${sy(y).toFixed(1)}`;
            pen = true;
          });
          body.append(make("path", { d, fill: "none", stroke: colour, "stroke-width": s.width || 1.5, "stroke-dasharray": dash, "stroke-linejoin": "round" }));
        }
        if (s.marker && s.x.length <= 1000) s.x.forEach((x, k) => ok(x, s.y[k]) && body.append(marker(s.marker, sx(x), sy(s.y[k]), colour)));
      } else if (s.type === "scatter") {
        const r = Math.max(1.5, Math.sqrt((s.size || 36) / Math.PI));
        s.x.forEach((x, k) => ok(x, s.y[k]) && body.append(make("circle", { cx: sx(x), cy: sy(s.y[k]), r, fill: colour, "fill-opacity": 0.8 })));
      } else if (s.type === "bar" || s.type === "hist") {
        const step = s.type === "hist" ? s.width : s.x.length > 1 ? Math.min(...s.x.slice(1).map((v, k) => Math.abs(v - s.x[k]))) : 1;
        const bw = step * (s.type === "hist" ? 1 : 0.8);
        const base = Math.max(y0, 0);
        s.x.forEach((x, k) => {
          const a = sx(x - bw / 2), b = sx(x + bw / 2), top = sy(s.y[k]), zero = sy(base);
          body.append(make("rect", { x: Math.min(a, b), y: Math.min(top, zero), width: Math.max(1, Math.abs(b - a) - 1), height: Math.abs(zero - top), fill: colour, "fill-opacity": 0.85 }));
        });
      } else if (s.type === "contour") {
        const lo = Math.min(...s.levels), hi = Math.max(...s.levels);
        for (const level of s.levels) {
          const segs = contourSegments(s.x, s.y, s.z, level);
          const t = hi === lo ? 0 : (level - lo) / (hi - lo);
          body.append(make("path", { d: segs.map(([a, b, c, d]) => `M${sx(a).toFixed(1)} ${sy(b).toFixed(1)}L${sx(c).toFixed(1)} ${sy(d).toFixed(1)}`).join(""), fill: "none", stroke: ramp(t), "stroke-width": 1.2 }));
        }
      }
    });
    this.legend(svg, m.l + w - 8, m.t + 8);
  }

  legend(svg, right, top) {
    const f = this.fig;
    const items = f.series.map((s, i) => [f.legend[i] || s.name, s, i]).filter(([n]) => n);
    if (!items.length) return;
    const width = Math.max(...items.map(([n]) => n.length)) * 6.6 + 40;
    const g = make("g");
    g.append(make("rect", { x: right - width, y: top, width, height: items.length * 18 + 8, rx: 6, fill: "var(--surface)", "fill-opacity": 0.9, stroke: "var(--border)" }));
    items.forEach(([name, s, i], k) => {
      const y = top + 17 + k * 18;
      g.append(make("line", { x1: right - width + 8, x2: right - width + 26, y1: y - 4, y2: y - 4, stroke: colourOf(s, s.index ?? i), "stroke-width": 2 }));
      g.append(text(name, { x: right - width + 32, y, fill: "var(--text)" }));
    });
    svg.append(g);
  }

  // ---- 3-D surfaces: drag to turn ----
  draw3d(svg, W, H) {
    const f = this.fig;
    const surf = f.series.find((s) => s.type === "surf" || s.type === "mesh");
    const flat = (a) => a.flat().filter(Number.isFinite);
    const range = (a) => { const v = flat(a); const lo = Math.min(...v), hi = Math.max(...v); return [lo, hi === lo ? lo + 1 : hi]; };
    const [xl, xh] = range(surf.x), [yl, yh] = range(surf.y), [zl, zh] = range(surf.z);
    const norm = (v, l, h) => (2 * (v - l)) / (h - l) - 1;
    const az = (this.az * Math.PI) / 180, el = (this.el * Math.PI) / 180;
    const ca = Math.cos(az), sa = Math.sin(az), ce = Math.cos(el), se = Math.sin(el);
    const top = f.title ? 30 : 12;
    const scale = Math.min(W - 40, H - top - 24) / 2.9;
    const cx = W / 2, cy = top + (H - top - 12) / 2;
    const proj = (x, y, z) => {
      const X = norm(x, xl, xh), Y = norm(y, yl, yh), Z = norm(z, zl, zh);
      const u = X * ca - Y * sa, v = X * sa + Y * ca;
      return [cx + u * scale, cy - (Z * ce - v * se) * scale * 0.9, v * ce + Z * se];
    };
    this.scales = null;
    if (f.title) svg.append(text(f.title, { x: W / 2, y: 18, "text-anchor": "middle", fill: "var(--text)", "font-weight": 600, "font-size": 13 }));
    // floor frame and range labels
    const corners = [[xl, yl], [xh, yl], [xh, yh], [xl, yh]].map(([x, y]) => proj(x, y, zl));
    svg.append(make("path", { d: "M" + corners.map((c) => `${c[0].toFixed(1)} ${c[1].toFixed(1)}`).join("L") + "Z", fill: "none", stroke: "var(--border)" }));
    const zb = proj(xl, yl, zh);
    [`x: ${formatTick(xl)} to ${formatTick(xh)}`, `y: ${formatTick(yl)} to ${formatTick(yh)}`, `z: ${formatTick(zl)} to ${formatTick(zh)}`].forEach((t, k) => {
      const names = [f.xlabel, f.ylabel, f.zlabel];
      svg.append(text(names[k] ? t.replace(/^./, names[k]) : t, { x: 10, y: H - 8 - (2 - k) * 14, fill: "var(--muted)" }));
    });
    svg.append(make("line", { x1: corners[0][0], y1: corners[0][1], x2: zb[0], y2: zb[1], stroke: "var(--border)" }));

    const quads = [];
    for (let i = 0; i + 1 < surf.z.length; i++) {
      for (let j = 0; j + 1 < surf.z[i].length; j++) {
        const pts = [[i, j], [i, j + 1], [i + 1, j + 1], [i + 1, j]].map(([a, b]) => proj(surf.x[a][b], surf.y[a][b], surf.z[a][b]));
        const zs = [[i, j], [i, j + 1], [i + 1, j + 1], [i + 1, j]].map(([a, b]) => surf.z[a][b]);
        if (zs.some((v) => !Number.isFinite(v))) continue;
        quads.push({ pts, depth: pts.reduce((a, p) => a + p[2], 0) / 4, t: (zs.reduce((a, b) => a + b, 0) / 4 - zl) / (zh - zl) });
      }
    }
    quads.sort((a, b) => a.depth - b.depth);
    const wire = surf.type === "mesh";
    for (const q of quads) {
      const colour = ramp(q.t);
      svg.append(make("path", { d: "M" + q.pts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join("L") + "Z", fill: wire ? "var(--surface)" : colour, stroke: wire ? colour : "var(--surface)", "stroke-width": wire ? 1 : 0.4, "stroke-opacity": wire ? 1 : 0.6 }));
    }
  }

  // ---- pointer: zoom box in 2-D, turn in 3-D ----
  attach(svg) {
    let start = null, rect = null;
    const local = (e) => { const r = svg.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    svg.addEventListener("pointerdown", (e) => {
      if (!this.is3d && !this.zoomMode) return;
      svg.setPointerCapture(e.pointerId);
      start = { p: local(e), az: this.az, el: this.el };
    });
    svg.addEventListener("pointermove", (e) => {
      if (!start) return;
      const p = local(e);
      if (this.is3d) {
        this.az = start.az + (p[0] - start.p[0]) * 0.5;
        this.el = Math.max(-90, Math.min(90, start.el + (p[1] - start.p[1]) * 0.5));
        this.draw();
        return;
      }
      rect?.remove();
      rect = make("rect", { x: Math.min(p[0], start.p[0]), y: Math.min(p[1], start.p[1]), width: Math.abs(p[0] - start.p[0]), height: Math.abs(p[1] - start.p[1]), fill: "var(--tint)", stroke: "var(--accent)" });
      svg.append(rect);
    });
    svg.addEventListener("pointerup", (e) => {
      if (!start) return;
      const p = local(e), s = start.p;
      start = null;
      rect?.remove();
      rect = null;
      if (this.is3d || !this.scales || Math.abs(p[0] - s[0]) < 6 || Math.abs(p[1] - s[1]) < 6) return;
      const { m, w, h, x0, x1, y0, y1, lx, ly } = this.scales;
      const back = (px, lo, hi, log, size, origin, flip) => {
        const t = flip ? 1 - (px - origin) / size : (px - origin) / size;
        return log ? 10 ** (Math.log10(lo) + t * (Math.log10(hi) - Math.log10(lo))) : lo + t * (hi - lo);
      };
      const xa = back(Math.min(p[0], s[0]), x0, x1, lx, w, m.l, false), xb = back(Math.max(p[0], s[0]), x0, x1, lx, w, m.l, false);
      const ya = back(Math.max(p[1], s[1]), y0, y1, ly, h, m.t, true), yb = back(Math.min(p[1], s[1]), y0, y1, ly, h, m.t, true);
      this.view = { x0: xa, x1: xb, y0: ya, y1: yb };
      this.draw();
    });
    svg.addEventListener("dblclick", () => this.reset());
  }

  // ---- export ----
  markup() {
    const svg = this.box.querySelector("svg");
    if (!svg) return null;
    const probe = document.createElement("span");
    document.body.append(probe);
    const root = getComputedStyle(document.documentElement);
    const colourCache = new Map();
    const resolve = (name) => {
      if (name === "--sans") return root.getPropertyValue("--sans").replace(/"/g, "'");
      if (!colourCache.has(name)) {
        probe.style.color = `var(${name})`;
        const [r, g, b] = toRgb(getComputedStyle(probe).color);
        colourCache.set(name, rgbText(r, g, b));
      }
      return colourCache.get(name);
    };
    const clone = svg.cloneNode(true);
    clone.setAttribute("xmlns", NS);
    const bgProbe = document.createElement("span");
    document.body.append(bgProbe);
    bgProbe.style.color = "var(--surface)";
    const [br, bgc, bb] = toRgb(getComputedStyle(bgProbe).color);
    bgProbe.remove();
    const bg = rgbText(br, bgc, bb);
    clone.style.background = bg;
    let out = new XMLSerializer().serializeToString(clone);
    out = out.replace(/var\((--[a-z0-9-]+)\)/g, (_, name) => resolve(name));
    probe.remove();
    return { svg: out, width: svg.viewBox.baseVal.width, height: svg.viewBox.baseVal.height, bg };
  }

  async png() {
    const m = this.markup();
    if (!m) return null;
    const img = new Image();
    const url = URL.createObjectURL(new Blob([m.svg], { type: "image/svg+xml" }));
    await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error("could not draw the plot")); img.src = url; });
    const k = 2;
    const canvas = Object.assign(document.createElement("canvas"), { width: m.width * k, height: m.height * k });
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = m.bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(url);
    return new Promise((ok) => canvas.toBlob(ok, "image/png"));
  }

  // A small picture for the library card: the plot as an image.
  thumb() {
    const m = this.markup();
    return m ? "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(m.svg))) : null;
  }
}

// Blue to warm, for height and level. Interpolated from the colour tokens, so
// it follows light and dark. The two end colours are read once per drawing.
let rampEnds = null;
function ramp(t) {
  if (!rampEnds) {
    const probe = document.createElement("span");
    document.body.append(probe);
    const pick = (name) => { probe.style.color = `var(${name})`; return toRgb(getComputedStyle(probe).color); };
    rampEnds = [pick("--plot-1"), pick("--plot-2")];
    probe.remove();
  }
  const [a, b] = rampEnds;
  return rgbText(...a.map((v, i) => Math.round(v + (b[i] - v) * Math.min(1, Math.max(0, t)))));
}

function marker(kind, x, y, colour) {
  const r = 3.5;
  const common = { stroke: colour, fill: "none", "stroke-width": 1.4 };
  switch (kind) {
    case "o": return make("circle", { cx: x, cy: y, r, ...common });
    case ".": return make("circle", { cx: x, cy: y, r: 2, fill: colour });
    case "+": return make("path", { d: `M${x - r} ${y}H${x + r}M${x} ${y - r}V${y + r}`, ...common });
    case "x": return make("path", { d: `M${x - r} ${y - r}L${x + r} ${y + r}M${x - r} ${y + r}L${x + r} ${y - r}`, ...common });
    case "*": return make("path", { d: `M${x - r} ${y}H${x + r}M${x} ${y - r}V${y + r}M${x - r} ${y - r}L${x + r} ${y + r}M${x - r} ${y + r}L${x + r} ${y - r}`, ...common });
    case "s": return make("rect", { x: x - r, y: y - r, width: 2 * r, height: 2 * r, ...common });
    case "d": return make("path", { d: `M${x} ${y - r - 1}L${x + r + 1} ${y}L${x} ${y + r + 1}L${x - r - 1} ${y}Z`, ...common });
    case "v": return make("path", { d: `M${x - r} ${y - r}L${x + r} ${y - r}L${x} ${y + r}Z`, ...common });
    case "^": return make("path", { d: `M${x - r} ${y + r}L${x + r} ${y + r}L${x} ${y - r}Z`, ...common });
    default: return make("circle", { cx: x, cy: y, r: 3, ...common });
  }
}

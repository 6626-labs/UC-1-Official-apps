// Charts drawn as SVG: column, bar, line, area, pie, donut, scatter and
// combo, with titles, legends and axis options. They sit on the sheet, can
// be moved and resized, and redraw whenever the data changes.
import { h, toast, confirmDialog } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { parse } from '../engine/parser.js';
import { evaluate, toArr } from '../engine/eval.js';
import { rangeName, quoteSheet, isErr, toStr, MAXR } from '../engine/core.js';
import { formatText } from '../engine/numfmt.js';
import { layout } from '../grid/layout.js';
import { CH } from '../grid/grid.js';

export const PALETTE = ['#0a84ff', '#34c759', '#ff9f0a', '#ff375f', '#af52de', '#5ac8fa', '#ffcc00', '#a2845e', '#30b0c7', '#ff6482'];
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...kids) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) e.setAttribute(k, v); for (const k of kids) if (k != null) e.append(k); return e; };
const TYPES = [['column', 'Column'], ['bar', 'Bar'], ['line', 'Line'], ['area', 'Area'], ['pie', 'Pie'], ['donut', 'Donut'], ['scatter', 'Scatter'], ['combo', 'Column and line']];

function niceScale(min, max, ticks = 5) {
  if (min === max) { if (min === 0) return { lo: 0, hi: 1, step: 0.2 }; min = min > 0 ? 0 : min; max = max > 0 ? max : 0; }
  const span = max - min;
  const raw = span / ticks;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag;
  return { lo: Math.floor(min / step) * step, hi: Math.ceil(max / step) * step, step };
}
function compact(v, fmt) {
  if (fmt && fmt !== 'General' && !/[ymd]/i.test(fmt.replace(/"[^"]*"/g, ''))) return formatText(v, fmt);
  if (fmt && /[ymd]/i.test(fmt.replace(/"[^"]*"/g, ''))) return formatText(v, fmt);
  const a = Math.abs(v);
  if (a >= 1e9) return +(v / 1e9).toFixed(1) + 'B';
  if (a >= 1e6) return +(v / 1e6).toFixed(1) + 'M';
  if (a >= 1e4) return +(v / 1e3).toFixed(1) + 'K';
  return String(+v.toFixed(6));
}

// Resolves a chart's data from its references.
export function chartData(book, sheet, ch) {
  const ev = (text) => {
    if (!text) return null;
    try { const ctx = { book, sheet, r: 0, c: 0, needs: [], locals: null }; return toArr(evaluate(parse(text.replace(/^=/, '')), ctx), ctx); } catch { return null; }
  };
  const fmtOf = (text) => {
    try { const ast = parse(text.replace(/^=/, '')); if (ast.t !== 'ref') return null; const t = ast.ref; const sh = t.sheet ? book.sheetByName(t.sheet) : sheet; const c = sh && sh.get(Math.min(t.r1, t.r2), Math.min(t.c1, t.c2)); return c ? book.style(c.s).nf : null; } catch { return null; }
  };
  const catsArr = ev(ch.cats);
  const cats = catsArr ? catsArr.data.slice(0, 5000).map((v) => (v === null ? '' : isErr(v) ? v.code : v)) : null;
  const catFmt = ch.cats ? fmtOf(ch.cats) : null;
  const series = ch.series.map((s, i) => {
    const a = ev(s.ref);
    const vals = a ? a.data.slice(0, 5000).map((v) => (typeof v === 'number' ? v : null)) : [];
    let name = s.name || 'Series ' + (i + 1);
    if (s.name && /^=|^'?[A-Za-z0-9 _.]+'?![$A-Z]/.test(s.name)) { const n = ev(s.name); if (n) name = toStr(n.data[0] ?? '') || 'Series ' + (i + 1); }
    return { name, vals, color: s.color || PALETTE[i % PALETTE.length], type: s.type, fmt: fmtOf(s.ref || '') };
  });
  const n = Math.max(0, ...series.map((s) => s.vals.length));
  const labels = Array.from({ length: n }, (_, i) => (cats && cats[i] !== undefined ? (typeof cats[i] === 'number' && catFmt ? formatText(cats[i], catFmt) : String(cats[i])) : String(i + 1)));
  return { series, labels, cats: cats || labels.map((_, i) => i + 1) };
}

export function renderChart(book, sheet, ch, W, H, dark = false) {
  const { series, labels, cats } = chartData(book, sheet, ch);
  const text = dark ? '#f5f5f7' : '#1d1d1f', muted = dark ? '#98989d' : '#6e6e73', gridC = dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.08)';
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': ch.title || 'Chart', 'font-family': '-apple-system, BlinkMacSystemFont, system-ui, sans-serif' });
  let top = 12, bottom = H - 10, left = 14, right = W - 14;
  if (ch.title) { root.append(svg('text', { x: W / 2, y: 26, 'text-anchor': 'middle', 'font-size': 15, 'font-weight': 600, fill: text }, ch.title)); top = 40; }
  const pie = ch.type === 'pie' || ch.type === 'donut';
  const legendItems = pie ? labels.map((l, i) => [l, (ch.series[0]?.colors || [])[i] || PALETTE[i % PALETTE.length]]) : series.map((s) => [s.name, s.color]);
  const legend = ch.legend || 'bottom';
  if (legend !== 'none' && legendItems.length && (legendItems.length > 1 || pie)) {
    const g = svg('g', { 'font-size': 12, fill: text });
    if (legend === 'right') {
      const lw = Math.min(160, W * 0.3);
      legendItems.slice(0, 20).forEach(([n, c], i) => { g.append(svg('rect', { x: W - lw, y: top + 8 + i * 20, width: 10, height: 10, rx: 2, fill: c }), svg('text', { x: W - lw + 16, y: top + 17 + i * 20 }, clip(n, 20))); });
      right = W - lw - 14;
    } else {
      let x = 0; const items = [];
      for (const [n, c] of legendItems.slice(0, 30)) { const t = clip(n, 24); const w = 18 + t.length * 6.6 + 14; items.push([t, c, x]); x += w; }
      const y = legend === 'top' ? top + 6 : H - 16;
      const off = Math.max(14, (W - x) / 2);
      for (const [t, c, xx] of items) { if (off + xx > W - 40) break; g.append(svg('rect', { x: off + xx, y: y - 9, width: 10, height: 10, rx: 2, fill: c }), svg('text', { x: off + xx + 16, y: y }, t)); }
      if (legend === 'top') top += 24; else bottom = H - 34;
    }
    root.append(g);
  }
  if (!series.length || !series.some((s) => s.vals.some((v) => v !== null))) {
    root.append(svg('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', 'font-size': 13, fill: muted }, 'No numbers to chart. Select data with numbers.'));
    return root;
  }
  if (pie) return drawPie(root, ch, series[0], labels, { top, bottom, left, right, text, muted }), root;
  // Axes.
  const horiz = ch.type === 'bar';
  const stacked = ch.stacked && ['column', 'bar', 'area'].includes(ch.type);
  let min = Infinity, max = -Infinity;
  const n = labels.length;
  if (stacked) {
    for (let i = 0; i < n; i++) { let p = 0, q = 0; for (const s of series) { const v = s.vals[i] || 0; if (v >= 0) p += v; else q += v; } max = Math.max(max, p); min = Math.min(min, q); }
  } else for (const s of series) for (const v of s.vals) if (v !== null) { if (v < min) min = v; if (v > max) max = v; }
  if (ch.type !== 'scatter' && ch.type !== 'line') { min = Math.min(0, min); max = Math.max(0, max); }
  if (ch.yMin !== undefined && ch.yMin !== null && ch.yMin !== '') min = +ch.yMin;
  if (ch.yMax !== undefined && ch.yMax !== null && ch.yMax !== '') max = +ch.yMax;
  const sc = niceScale(min, max);
  const lo = ch.yMin !== undefined && ch.yMin !== '' && ch.yMin !== null ? +ch.yMin : sc.lo, hi = ch.yMax !== undefined && ch.yMax !== '' && ch.yMax !== null ? +ch.yMax : sc.hi;
  const fmt = series[0].fmt;
  const ticks = [];
  for (let v = lo; v <= hi + sc.step / 1e6; v += sc.step) ticks.push(+v.toPrecision(12));
  const tickW = Math.max(...ticks.map((t) => compact(t, fmt).length)) * 6.8 + 8;
  if (ch.yTitle) left += 18;
  if (ch.xTitle) bottom -= 18;
  const plot = horiz ? { x0: left + Math.min(140, Math.max(...labels.map((l) => clip(l, 18).length)) * 6.6 + 8), x1: right, y0: top + 4, y1: bottom - 20 } : { x0: left + tickW, x1: right, y0: top + 6, y1: bottom - 22 };
  const val = (v) => (horiz ? plot.x0 + ((v - lo) / (hi - lo)) * (plot.x1 - plot.x0) : plot.y1 - ((v - lo) / (hi - lo)) * (plot.y1 - plot.y0));
  const g = svg('g', { 'font-size': 11, fill: muted });
  for (const t of ticks) {
    const p = val(t);
    if (ch.grid !== false) g.append(horiz ? svg('line', { x1: p, x2: p, y1: plot.y0, y2: plot.y1, stroke: gridC }) : svg('line', { x1: plot.x0, x2: plot.x1, y1: p, y2: p, stroke: gridC }));
    g.append(horiz ? svg('text', { x: p, y: plot.y1 + 15, 'text-anchor': 'middle' }, compact(t, fmt)) : svg('text', { x: plot.x0 - 6, y: p + 4, 'text-anchor': 'end' }, compact(t, fmt)));
  }
  root.append(g);
  if (ch.yTitle) root.append(svg('text', { x: 14, y: (plot.y0 + plot.y1) / 2, transform: `rotate(-90 14 ${(plot.y0 + plot.y1) / 2})`, 'text-anchor': 'middle', 'font-size': 12, fill: muted }, ch.yTitle));
  if (ch.xTitle) root.append(svg('text', { x: (plot.x0 + plot.x1) / 2, y: bottom + 12, 'text-anchor': 'middle', 'font-size': 12, fill: muted }, ch.xTitle));
  if (ch.type === 'scatter') {
    const xs = cats.map((v) => (typeof v === 'number' ? v : null));
    const xmin = Math.min(...xs.filter((v) => v !== null)), xmax = Math.max(...xs.filter((v) => v !== null));
    const xs2 = niceScale(isFinite(xmin) ? xmin : 0, isFinite(xmax) ? xmax : 1);
    const xp = (v) => plot.x0 + ((v - xs2.lo) / (xs2.hi - xs2.lo)) * (plot.x1 - plot.x0);
    const ag = svg('g', { 'font-size': 11, fill: muted });
    for (let v = xs2.lo; v <= xs2.hi + xs2.step / 1e6; v += xs2.step) ag.append(svg('text', { x: xp(v), y: plot.y1 + 15, 'text-anchor': 'middle' }, compact(+v.toPrecision(12))));
    root.append(ag);
    series.forEach((s) => s.vals.forEach((v, i) => { if (v === null || xs[i] === null) return; root.append(svg('circle', { cx: xp(xs[i]), cy: val(v), r: 3.5, fill: s.color }, svg('title', {}, `${s.name}: (${xs[i]}, ${v})`))); }));
    if (ch.trend) series.forEach((s) => { const pts = s.vals.map((v, i) => [xs[i], v]).filter(([x, y]) => x !== null && y !== null); if (pts.length < 2) return; const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length, my = pts.reduce((a, p) => a + p[1], 0) / pts.length; let sxy = 0, sxx = 0; for (const [x, y] of pts) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; } const b = sxy / sxx, a = my - b * mx; root.append(svg('line', { x1: xp(xs2.lo), y1: val(a + b * xs2.lo), x2: xp(xs2.hi), y2: val(a + b * xs2.hi), stroke: s.color, 'stroke-dasharray': '4 3', 'stroke-width': 1.5 })); });
    root.append(svg('line', { x1: plot.x0, x2: plot.x1, y1: plot.y1, y2: plot.y1, stroke: muted, 'stroke-opacity': 0.5 }));
    return root;
  }
  // Category labels.
  const band = (horiz ? plot.y1 - plot.y0 : plot.x1 - plot.x0) / Math.max(1, n);
  const every = Math.max(1, Math.ceil((horiz ? 16 : 7 * Math.min(12, Math.max(...labels.map((l) => l.length)) + 2)) / band));
  const cg = svg('g', { 'font-size': 11, fill: muted });
  labels.forEach((l, i) => {
    if (i % every) return;
    const c = (horiz ? plot.y0 : plot.x0) + band * (i + 0.5);
    cg.append(horiz ? svg('text', { x: plot.x0 - 6, y: c + 4, 'text-anchor': 'end' }, clip(l, 18)) : svg('text', { x: c, y: plot.y1 + 15, 'text-anchor': 'middle' }, clip(l, Math.max(4, Math.floor((band * every) / 6.5)))));
  });
  root.append(cg);
  const zero = val(Math.max(lo, Math.min(hi, 0)));
  root.append(horiz ? svg('line', { x1: zero, x2: zero, y1: plot.y0, y2: plot.y1, stroke: muted, 'stroke-opacity': 0.5 }) : svg('line', { x1: plot.x0, x2: plot.x1, y1: zero, y2: zero, stroke: muted, 'stroke-opacity': 0.5 }));
  const barSeries = series.filter((s, i) => ch.type === 'column' || ch.type === 'bar' || (ch.type === 'combo' && (s.type || (i === 0 ? 'column' : 'line')) === 'column'));
  const lineSeries = series.filter((s) => !barSeries.includes(s));
  // Bars.
  const gap = band * 0.2, inner = band - gap * 2;
  const bw = stacked ? inner : inner / Math.max(1, barSeries.length);
  const pos = new Array(n).fill(0), neg = new Array(n).fill(0);
  barSeries.forEach((s, k) => {
    const g2 = svg('g', { fill: s.color });
    s.vals.forEach((v, i) => {
      if (v === null) return;
      const c0 = (horiz ? plot.y0 : plot.x0) + band * i + gap + (stacked ? 0 : bw * k);
      let a, b;
      if (stacked) { const base = v >= 0 ? pos[i] : neg[i]; a = val(base); b = val(base + v); if (v >= 0) pos[i] += v; else neg[i] += v; }
      else { a = zero; b = val(v); }
      const r = horiz ? svg('rect', { x: Math.min(a, b), y: c0 + 1, width: Math.abs(b - a), height: Math.max(1, bw - 2), rx: 2 }) : svg('rect', { x: c0 + 1, y: Math.min(a, b), width: Math.max(1, bw - 2), height: Math.abs(b - a), rx: 2 });
      r.append(svg('title', {}, `${s.name} · ${labels[i]}: ${compact(v, s.fmt)}`));
      g2.append(r);
      if (ch.labels) g2.append(horiz ? svg('text', { x: Math.max(a, b) + 4, y: c0 + bw / 2 + 4, 'font-size': 10, fill: text }, compact(v, s.fmt)) : svg('text', { x: c0 + bw / 2, y: Math.min(a, b) - 4, 'text-anchor': 'middle', 'font-size': 10, fill: text }, compact(v, s.fmt)));
    });
    root.append(g2);
  });
  // Lines and areas.
  const acc = new Array(n).fill(0);
  for (const s of (ch.type === 'line' || ch.type === 'area' ? series : lineSeries)) {
    const pts = [];
    s.vals.forEach((v, i) => {
      if (v === null) { pts.push(null); return; }
      const x = plot.x0 + band * (i + 0.5);
      const y = stacked ? val(acc[i] + v) : val(v);
      pts.push([x, y, v, i]);
    });
    const segs = []; let cur = [];
    for (const p of pts) { if (p) cur.push(p); else if (cur.length) { segs.push(cur); cur = []; } }
    if (cur.length) segs.push(cur);
    for (const sg of segs) {
      const d = sg.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('');
      if (ch.type === 'area') {
        const base = sg.map((p) => [p[0], stacked ? val(acc[p[3]]) : zero]).reverse();
        root.append(svg('path', { d: d + base.map((p) => 'L' + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('') + 'Z', fill: s.color, 'fill-opacity': 0.3, stroke: 'none' }));
      }
      root.append(svg('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2.2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      if (sg.length <= 60) for (const p of sg) root.append(svg('circle', { cx: p[0], cy: p[1], r: 3, fill: s.color }, svg('title', {}, `${s.name} · ${labels[p[3]]}: ${compact(p[2], s.fmt)}`)));
      if (ch.labels) for (const p of sg) root.append(svg('text', { x: p[0], y: p[1] - 7, 'text-anchor': 'middle', 'font-size': 10, fill: text }, compact(p[2], s.fmt)));
    }
    if (stacked) s.vals.forEach((v, i) => { acc[i] += v || 0; });
  }
  return root;
}

function drawPie(root, ch, s, labels, box) {
  const cx = (box.left + box.right) / 2, cy = (box.top + box.bottom) / 2;
  const R = Math.max(10, Math.min(box.right - box.left, box.bottom - box.top) / 2 - 6);
  const vals = s.vals.map((v) => (v && v > 0 ? v : 0));
  const total = vals.reduce((a, b) => a + b, 0) || 1;
  let a0 = -Math.PI / 2;
  const inner = ch.type === 'donut' ? R * 0.58 : 0;
  vals.forEach((v, i) => {
    if (!v) return;
    const a1 = a0 + (v / total) * Math.PI * 2;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const p = (r, a) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
    const full = v / total > 0.9999;
    const d = full ? `M${p(R, 0)}A${R} ${R} 0 1 1 ${p(R, Math.PI)}A${R} ${R} 0 1 1 ${p(R, 0)}` + (inner ? `M${p(inner, 0)}A${inner} ${inner} 0 1 0 ${p(inner, Math.PI)}A${inner} ${inner} 0 1 0 ${p(inner, 0)}` : '')
      : inner ? `M${p(R, a0)}A${R} ${R} 0 ${large} 1 ${p(R, a1)}L${p(inner, a1)}A${inner} ${inner} 0 ${large} 0 ${p(inner, a0)}Z` : `M${cx} ${cy}L${p(R, a0)}A${R} ${R} 0 ${large} 1 ${p(R, a1)}Z`;
    const color = (ch.series[0]?.colors || [])[i] || PALETTE[i % PALETTE.length];
    root.append(svg('path', { d, fill: color, stroke: 'var(--paper, #fff)', 'stroke-width': 1.5, 'fill-rule': 'evenodd' }, svg('title', {}, `${labels[i]}: ${compact(v, s.fmt)} (${((v / total) * 100).toFixed(1)}%)`)));
    if (ch.labels !== false && v / total > 0.04) {
      const am = (a0 + a1) / 2, rr = inner ? (R + inner) / 2 : R * 0.65;
      root.append(svg('text', { x: cx + rr * Math.cos(am), y: cy + rr * Math.sin(am) + 4, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 600, fill: '#fff' }, Math.round((v / total) * 100) + '%'));
    }
    a0 = a1;
  });
}
function clip(s, n) { s = String(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

// ---- on the sheet ----
export function buildCharts(ed) {
  const api = {
    selected: null,
    els: new Map(),
    refresh() {
      const sh = ed.sheet, layer = ed.grid.layer, z = ed.zoom;
      const dark = matchMedia('(prefers-color-scheme: dark)').matches;
      const keep = new Set();
      for (const ch of sh.charts) {
        keep.add(ch.id);
        let el = api.els.get(ch.id);
        if (!el) { el = makeEl(ch.id); api.els.set(ch.id, el); }
        if (el.parentNode !== layer) layer.append(el);
        const W = Math.max(120, ch.w), H = Math.max(90, ch.h);
        place(el, ch.x, ch.y, W, H);
        el.classList.toggle('on', api.selected === ch.id);
        const key = JSON.stringify(ch) + ed.book.calcCount + dark;
        if (el._key !== key) {
          el._key = key;
          let s;
          try { s = renderChart(ed.book, sh, ch, W, H, dark); } catch (e) { console.error(e); s = h('div.chart-err', 'This chart cannot be drawn.'); }
          s.classList && s.classList.add('chart-svg');
          el.querySelector('.chart-body').replaceChildren(s);
        }
      }
      for (const [id, el] of api.els) if (!keep.has(id)) { el.remove(); api.els.delete(id); }
      if (api.selected && !sh.charts.some((c) => c.id === api.selected)) { api.selected = null; ed.inspector.refresh(); }
    },
    scroll() {},
    get(id) { return ed.sheet.charts.find((c) => c.id === id); },
    update(id, patch, label = 'Chart') {
      const sh = ed.sheet;
      ed.tx(label, () => ed.book.setProp(sh, 'charts', sh.charts.map((c) => (c.id === id ? { ...c, ...patch } : c))));
      ed.inspector.refresh();
    },
    remove(id) {
      const sh = ed.sheet;
      ed.tx('Delete chart', () => ed.book.setProp(sh, 'charts', sh.charts.filter((c) => c.id !== id)));
      api.selected = null; ed.inspector.refresh(); ed.focusGrid();
    },
    insert(type) {
      let rg = ed.range;
      if (rg.r1 === rg.r2 && rg.c1 === rg.c2) rg = ed.currentRegion();
      rg = ed.clipped(rg);
      const sh = ed.sheet;
      const spec = fromRange(ed.book, sh, rg, false);
      if (!spec.series.length) { toast('Select cells with numbers first, with labels in the first row or column.', 'warn'); return; }
      const L = layout(sh);
      const ch = { id: 'c' + Date.now().toString(36), type, x: Math.max(L.cols.pos(rg.c2 + 1) + 16, L.cols.pos(sh.frozen.c) + 8), y: Math.max(L.rows.pos(rg.r1), L.rows.pos(sh.frozen.r) + 8), w: 480, h: 300, title: spec.title || '', legend: 'bottom', grid: true, ...spec };
      delete ch.title_;
      ed.tx('Insert chart', () => ed.book.setProp(sh, 'charts', sh.charts.concat([ch])));
      api.selected = ch.id;
      ed.toggleInspector(true);
      ed.inspector.show('chart');
      api.refresh();
    },
    inspector() { return chartInspector(ed, api); },
  };
  // Position inside the clipped chart layer (origin at the first
  // scrolling row and column).
  function place(el, x, y, w, hh) {
    const L = layout(ed.sheet), z = ed.zoom, fw = L.cols.pos(ed.sheet.frozen.c), fh = L.rows.pos(ed.sheet.frozen.r);
    Object.assign(el.style, { left: (x - fw) * z + 'px', top: (y - fh) * z + 'px', width: w * z + 'px', height: hh * z + 'px' });
  }
  function makeEl(id) {
    const el = h('div.chart', { tabindex: 0, role: 'figure', 'aria-label': 'Chart. Press Delete to remove it.' }, h('div.chart-body'), ...['nw', 'ne', 'sw', 'se'].map((k) => h('div.chart-handle.' + k, { 'data-h': k })));
    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (ed.ce.active) ed.ce.commit();
      api.selected = id;
      for (const [k, x] of api.els) x.classList.toggle('on', k === id);
      ed.toggleInspector(true); ed.inspector.show('chart');
      el.focus({ preventScroll: true });
      const ch = api.get(id);
      const z = ed.zoom, start = { x: e.clientX, y: e.clientY, ...ch };
      const handle = e.target.dataset.h;
      el.setPointerCapture(e.pointerId);
      let moved = false;
      const mv = (ev) => {
        const dx = (ev.clientX - start.x) / z, dy = (ev.clientY - start.y) / z;
        if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;
        let { x, y, w, h: hh } = start;
        if (!handle) { x = Math.max(0, x + dx); y = Math.max(0, y + dy); }
        else {
          if (handle.includes('e')) w = Math.max(160, w + dx);
          if (handle.includes('s')) hh = Math.max(120, hh + dy);
          if (handle.includes('w')) { w = Math.max(160, w - dx); x = start.x + start.w - w; }
          if (handle.includes('n')) { hh = Math.max(120, hh - dy); y = start.y + start.h - hh; }
        }
        el._geom = { x, y, w, h: hh };
        place(el, x, y, w, hh);
      };
      const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); if (moved && el._geom) api.update(id, el._geom, handle ? 'Resize chart' : 'Move chart'); el._geom = null; };
      el.addEventListener('pointermove', mv);
      el.addEventListener('pointerup', up);
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); api.remove(id); }
      if (e.key === 'Escape') { api.selected = null; el.classList.remove('on'); ed.inspector.refresh(); ed.focusGrid(); }
    });
    el.addEventListener('wheel', (e) => { ed.grid.scroller.scrollBy(e.deltaX, e.deltaY); e.preventDefault(); }, { passive: false });
    el.addEventListener('dblclick', () => { ed.toggleInspector(true); ed.inspector.show('chart'); });
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); import('../ui/dom.js').then(({ menu }) => menu([{ label: 'Chart options', action: () => { ed.toggleInspector(true); ed.inspector.show('chart'); } }, { label: 'Delete chart', danger: true, action: () => api.remove(id) }], e.clientX, e.clientY)); });
    return el;
  }
  return api;
}

// Series from a range: first row names, first column categories when they
// are not numbers.
export function fromRange(book, sh, rg, byRow) {
  const q = quoteSheet(sh.name) + '!';
  const abs = (r1, c1, r2, c2) => q + rangeName(r1, c1, r2, c2).replace(/([A-Z]+)(\d+)/g, '$$$1$$$2');
  const v = (r, c) => sh.get(r, c)?.v ?? null;
  const isNum = (x) => typeof x === 'number';
  const out = { series: [], cats: null, source: abs(rg.r1, rg.c1, rg.r2, rg.c2), byRow };
  const rows = rg.r2 - rg.r1 + 1, cols = rg.c2 - rg.c1 + 1;
  if (!byRow) {
    let hasHead = false;
    for (let c = rg.c1; c <= rg.c2; c++) if (v(rg.r1, c) !== null && !isNum(v(rg.r1, c))) hasHead = true;
    if (rows === 1) hasHead = false;
    let catCol = false;
    const d0 = hasHead ? rg.r1 + 1 : rg.r1;
    for (let r = d0; r <= rg.r2; r++) if (v(r, rg.c1) !== null && !isNum(v(r, rg.c1))) catCol = true;
    const fmt0 = book.style(sh.get(d0, rg.c1)?.s || 0).nf || '';
    if (!catCol && cols > 1 && /[ymd]/i.test(fmt0.replace(/"[^"]*"/g, ''))) catCol = true;
    if (!catCol && cols > 1 && hasHead && v(rg.r1, rg.c1) === null) catCol = true;
    if (catCol) out.cats = abs(d0, rg.c1, rg.r2, rg.c1);
    for (let c = catCol ? rg.c1 + 1 : rg.c1; c <= rg.c2; c++) out.series.push({ name: hasHead ? abs(rg.r1, c, rg.r1, c) : '', ref: abs(d0, c, rg.r2, c) });
  } else {
    let hasHead = false;
    for (let r = rg.r1; r <= rg.r2; r++) if (v(r, rg.c1) !== null && !isNum(v(r, rg.c1))) hasHead = true;
    let catRow = false;
    const d0 = hasHead ? rg.c1 + 1 : rg.c1;
    for (let c = d0; c <= rg.c2; c++) if (v(rg.r1, c) !== null && !isNum(v(rg.r1, c))) catRow = true;
    if (catRow) out.cats = abs(rg.r1, d0, rg.r1, rg.c2);
    for (let r = catRow ? rg.r1 + 1 : rg.r1; r <= rg.r2; r++) out.series.push({ name: hasHead ? abs(r, rg.c1, r, rg.c1) : '', ref: abs(r, d0, r, rg.c2) });
  }
  out.series = out.series.slice(0, 50);
  return out;
}

function chartInspector(ed, api) {
  const ch = api.get(api.selected);
  if (!ch) return h('p.muted', 'Select a chart to change it.');
  const up = (patch, label) => api.update(ch.id, patch, label);
  const sec = (t, ...k) => h('section.insp-sec', h('h3', t), ...k);
  const row = (l, c) => h('label.insp-row', h('span', l), c);
  const types = h('div.chart-types', TYPES.map(([t, n]) => h('button' + (ch.type === t ? '.on' : ''), { type: 'button', 'aria-pressed': String(ch.type === t), on: { click: () => up({ type: t }, 'Chart type') } }, n)));
  const title = h('input', { value: ch.title || '', 'aria-label': 'Chart title', on: { change: (e) => up({ title: e.target.value }, 'Chart title') } });
  const legend = h('select', { 'aria-label': 'Legend', on: { change: (e) => up({ legend: e.target.value }) } }, [['bottom', 'Bottom'], ['top', 'Top'], ['right', 'Right'], ['none', 'None']].map(([v, n]) => h('option', { value: v, selected: (ch.legend || 'bottom') === v }, n)));
  const cb = (label, key, def = false) => row(label, h('input', { type: 'checkbox', checked: ch[key] ?? def, on: { change: (e) => up({ [key]: e.target.checked }) } }));
  const num = (label, key) => row(label, h('input', { type: 'number', value: ch[key] ?? '', placeholder: 'Auto', on: { change: (e) => up({ [key]: e.target.value === '' ? null : +e.target.value }) } }));
  const txt = (label, key) => row(label, h('input', { value: ch[key] || '', on: { change: (e) => up({ [key]: e.target.value }) } }));
  const source = h('input.mono', { value: ch.source || '', 'aria-label': 'Data range', spellcheck: false });
  const applySource = (byRow) => {
    try {
      const ast = parse(source.value.replace(/^=/, ''));
      if (ast.t !== 'ref') throw new Error();
      const t = ast.ref, sh = t.sheet ? ed.book.sheetByName(t.sheet) : ed.sheet;
      const spec = fromRange(ed.book, sh, { r1: Math.min(t.r1, t.r2), c1: Math.min(t.c1, t.c2), r2: Math.max(t.r1, t.r2), c2: Math.max(t.c1, t.c2) }, byRow);
      up({ ...spec }, 'Chart data');
    } catch { toast('Type a range such as Sheet 1!A1:D12.', 'warn'); }
  };
  const series = ch.series.map((s, i) => h('div.series-row',
    h('input', { type: 'color', value: s.color || PALETTE[i % PALETTE.length], 'aria-label': 'Series colour', on: { change: (e) => up({ series: ch.series.map((x, j) => (j === i ? { ...x, color: e.target.value } : x)) }, 'Series colour') } }),
    h('span.series-name', chartData(ed.book, ed.sheet, ch).series[i]?.name || 'Series ' + (i + 1)),
    ch.type === 'combo' ? h('select', { 'aria-label': 'Series type', on: { change: (e) => up({ series: ch.series.map((x, j) => (j === i ? { ...x, type: e.target.value } : x)) }) } }, [['column', 'Column'], ['line', 'Line']].map(([v, n]) => h('option', { value: v, selected: (s.type || (i === 0 ? 'column' : 'line')) === v }, n))) : null));
  return h('div',
    sec('Chart type', types),
    sec('Chart', row('Title', title), row('Legend', legend), cb('Data labels', 'labels', ch.type === 'pie' || ch.type === 'donut'), ['column', 'bar', 'area'].includes(ch.type) ? cb('Stacked', 'stacked') : null, ch.type === 'scatter' ? cb('Trendline', 'trend') : null),
    ch.type === 'pie' || ch.type === 'donut' ? null : sec('Axes', cb('Gridlines', 'grid', true), num('Minimum', 'yMin'), num('Maximum', 'yMax'), txt('Value axis title', 'yTitle'), txt('Category axis title', 'xTitle')),
    sec('Data', row('Range', source), h('div.seg-row', h('button.quiet.small-btn', { type: 'button', on: { click: () => applySource(!!ch.byRow) } }, 'Use range'), h('button.quiet.small-btn', { type: 'button', on: { click: () => applySource(!ch.byRow) } }, 'Switch rows and columns')), ...series),
    sec('', h('button.danger.small-btn', { type: 'button', on: { click: () => api.remove(ch.id) } }, 'Delete chart')),
  );
}

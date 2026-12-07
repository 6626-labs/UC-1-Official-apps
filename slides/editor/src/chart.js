// Charts drawn as SVG from a chart object's small data table: column, bar,
// line, area, pie and doughnut, optionally stacked. Pure (returns markup).
import { resolveColor, fontCss } from "./themes.js";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const r1 = (n) => Math.round(n * 10) / 10;

export const CHART_KINDS = [
  ["column", "Column"], ["bar", "Bar"], ["line", "Line"], ["area", "Area"], ["pie", "Pie"], ["donut", "Doughnut"],
];

function niceStep(range, ticks) {
  const raw = range / Math.max(1, ticks);
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

export function fmt(n) {
  if (!isFinite(n)) return "";
  const a = Math.abs(n);
  if (a >= 1e9) return r1(n / 1e9) + "B";
  if (a >= 1e6) return r1(n / 1e6) + "M";
  if (a >= 1e4) return r1(n / 1e3) + "k";
  return String(Math.round(n * 100) / 100);
}

export function seriesColor(theme, o, i) {
  const s = o.data.series[i];
  return resolveColor(theme, (s && s.color) || "a" + ((i % 6) + 1));
}

export function renderChart(o, theme) {
  const W = Math.max(40, o.w), H = Math.max(40, o.h);
  const font = fontCss(theme.fonts.b);
  const tx = resolveColor(theme, o.textColor || "tx");
  const tx2 = resolveColor(theme, "tx2");
  const fs = Math.max(16, Math.min(30, Math.min(W, H) / 18)) * (o.fontScale || 1);
  const data = o.data || { cats: [], series: [] };
  const cats = data.cats || [];
  const series = (data.series || []).filter((s) => s && Array.isArray(s.values));
  let out = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r1(W)} ${r1(H)}" width="100%" height="100%" preserveAspectRatio="none" font-family='${esc(font)}' font-size="${r1(fs)}" fill="${tx}">`;
  let top = fs * 0.4, bottom = H - fs * 0.4, left = fs * 0.4, right = W - fs * 0.4;
  if (o.title) {
    out += `<text x="${r1(W / 2)}" y="${r1(fs * 1.3)}" text-anchor="middle" font-size="${r1(fs * 1.25)}" font-weight="600">${esc(o.title)}</text>`;
    top += fs * 2;
  }
  const pie = o.chart === "pie" || o.chart === "donut";
  const legendItems = pie ? cats.map((c, i) => [c, resolveColor(theme, (o.pointColors && o.pointColors[i]) || "a" + ((i % 6) + 1))]) : series.map((s, i) => [s.name, seriesColor(theme, o, i)]);
  if (o.legend && o.legend !== "none" && legendItems.length) {
    if (o.legend === "r") {
      const lw = Math.min(W * 0.3, fs * 8);
      legendItems.forEach(([name, c], i) => {
        const y = top + fs * 1.6 * i + fs;
        out += `<rect x="${r1(right - lw)}" y="${r1(y - fs * 0.75)}" width="${r1(fs * 0.8)}" height="${r1(fs * 0.8)}" rx="${r1(fs * 0.15)}" fill="${c}"/><text x="${r1(right - lw + fs * 1.2)}" y="${r1(y)}" fill="${tx2}">${esc(name || "")}</text>`;
      });
      right -= lw + fs;
    } else {
      const widths = legendItems.map(([n]) => fs * 1.4 + String(n || "").length * fs * 0.58 + fs);
      const total = widths.reduce((a, b) => a + b, 0);
      let x = W / 2 - total / 2;
      const y = bottom - fs * 0.3;
      legendItems.forEach(([name, c], i) => {
        out += `<rect x="${r1(x)}" y="${r1(y - fs * 0.75)}" width="${r1(fs * 0.8)}" height="${r1(fs * 0.8)}" rx="${r1(fs * 0.15)}" fill="${c}"/><text x="${r1(x + fs * 1.2)}" y="${r1(y)}" fill="${tx2}">${esc(name || "")}</text>`;
        x += widths[i];
      });
      bottom -= fs * 2;
    }
  }
  if (pie) {
    const vals = (series[0] ? series[0].values : []).map((v) => Math.max(0, +v || 0));
    const sum = vals.reduce((a, b) => a + b, 0) || 1;
    const cx = (left + right) / 2, cy = (top + bottom) / 2;
    const rad = Math.max(4, Math.min(right - left, bottom - top) / 2);
    const inner = o.chart === "donut" ? rad * 0.56 : 0;
    let a = -Math.PI / 2;
    const bg = resolveColor(theme, "bg");
    vals.forEach((v, i) => {
      const da = (v / sum) * Math.PI * 2;
      const c = legendItems[i] ? legendItems[i][1] : resolveColor(theme, "a1");
      if (da >= Math.PI * 2 - 1e-6) {
        out += `<circle cx="${r1(cx)}" cy="${r1(cy)}" r="${r1(rad)}" fill="${c}"/>`;
      } else if (da > 0) {
        const p = (ang, rr) => `${r1(cx + Math.cos(ang) * rr)},${r1(cy + Math.sin(ang) * rr)}`;
        const large = da > Math.PI ? 1 : 0;
        let d = `M${p(a, rad)}A${r1(rad)},${r1(rad)} 0 ${large} 1 ${p(a + da, rad)}`;
        d += inner ? `L${p(a + da, inner)}A${r1(inner)},${r1(inner)} 0 ${large} 0 ${p(a, inner)}Z` : `L${r1(cx)},${r1(cy)}Z`;
        out += `<path d="${d}" fill="${c}" stroke="${bg}" stroke-width="${r1(Math.max(1, rad / 120))}"/>`;
      }
      if (o.labels && v > 0) {
        const mid = a + da / 2, lr = inner ? (rad + inner) / 2 : rad * 0.64;
        out += `<text x="${r1(cx + Math.cos(mid) * lr)}" y="${r1(cy + Math.sin(mid) * lr + fs * 0.35)}" text-anchor="middle" fill="#fff" font-weight="600">${Math.round((v / sum) * 100)}%</text>`;
      }
      a += da;
    });
    if (inner) out += `<circle cx="${r1(cx)}" cy="${r1(cy)}" r="${r1(inner)}" fill="${bg}" fill-opacity="0"/>`;
    return out + "</svg>";
  }
  const stacked = !!o.stacked && o.chart !== "line";
  const n = cats.length || Math.max(0, ...series.map((s) => s.values.length));
  let lo = 0, hi = 0;
  for (let i = 0; i < n; i++) {
    if (stacked) {
      let pos = 0, neg = 0;
      for (const s of series) { const v = +s.values[i] || 0; if (v >= 0) pos += v; else neg += v; }
      hi = Math.max(hi, pos); lo = Math.min(lo, neg);
    } else for (const s of series) { const v = +s.values[i] || 0; hi = Math.max(hi, v); lo = Math.min(lo, v); }
  }
  if (hi === lo) hi = lo + 1;
  const step = niceStep(hi - lo, 5);
  hi = Math.ceil(hi / step) * step;
  lo = Math.floor(lo / step) * step;
  const horizontal = o.chart === "bar";
  const labelW = Math.max(...[lo, hi].map((v) => fmt(v).length)) * fs * 0.6 + fs * 0.6;
  const catW = horizontal ? Math.min(W * 0.3, Math.max(0, ...cats.map((c) => String(c).length)) * fs * 0.58 + fs * 0.6) : 0;
  if (horizontal) { left += catW; bottom -= fs * 1.6; } else { left += labelW; bottom -= fs * 1.6; }
  const pw = Math.max(1, right - left), ph = Math.max(1, bottom - top);
  const val = (v) => (horizontal ? left + ((v - lo) / (hi - lo)) * pw : bottom - ((v - lo) / (hi - lo)) * ph);
  const grid = resolveColor(theme, "tx2");
  for (let v = lo; v <= hi + step / 2; v += step) {
    const p = val(v);
    if (horizontal) {
      if (o.grid !== false) out += `<line x1="${r1(p)}" y1="${r1(top)}" x2="${r1(p)}" y2="${r1(bottom)}" stroke="${grid}" stroke-opacity="${v === 0 ? 0.6 : 0.2}" stroke-width="1.5"/>`;
      out += `<text x="${r1(p)}" y="${r1(bottom + fs * 1.3)}" text-anchor="middle" fill="${tx2}">${fmt(v)}</text>`;
    } else {
      if (o.grid !== false) out += `<line x1="${r1(left)}" y1="${r1(p)}" x2="${r1(right)}" y2="${r1(p)}" stroke="${grid}" stroke-opacity="${v === 0 ? 0.6 : 0.2}" stroke-width="1.5"/>`;
      out += `<text x="${r1(left - fs * 0.4)}" y="${r1(p + fs * 0.35)}" text-anchor="end" fill="${tx2}">${fmt(v)}</text>`;
    }
  }
  const band = (horizontal ? ph : pw) / Math.max(1, n);
  for (let i = 0; i < n; i++) {
    const c = cats[i] !== undefined ? cats[i] : "";
    if (horizontal) out += `<text x="${r1(left - fs * 0.4)}" y="${r1(top + band * (i + 0.5) + fs * 0.35)}" text-anchor="end" fill="${tx2}">${esc(c)}</text>`;
    else out += `<text x="${r1(left + band * (i + 0.5))}" y="${r1(bottom + fs * 1.3)}" text-anchor="middle" fill="${tx2}">${esc(c)}</text>`;
  }
  if (o.chart === "line" || o.chart === "area") {
    const acc = Array(n).fill(0);
    const paths = [];
    series.forEach((s, si) => {
      const color = seriesColor(theme, o, si);
      const pts = [];
      for (let i = 0; i < n; i++) {
        const v = +s.values[i] || 0;
        const base = stacked ? acc[i] : 0;
        pts.push([left + band * (i + 0.5), val(base + v), val(base)]);
        if (stacked) acc[i] += v;
      }
      const line = pts.map((p, i) => (i ? "L" : "M") + r1(p[0]) + "," + r1(p[1])).join("");
      let el = "";
      if (o.chart === "area" && pts.length) {
        const back = pts.slice().reverse().map((p) => "L" + r1(p[0]) + "," + r1(p[2])).join("");
        el += `<path d="${line}${back}Z" fill="${color}" fill-opacity="${stacked ? 0.85 : 0.35}"/>`;
      }
      el += `<path d="${line}" fill="none" stroke="${color}" stroke-width="${r1(Math.max(3, fs * 0.22))}" stroke-linejoin="round" stroke-linecap="round"/>`;
      if (o.chart === "line") for (const p of pts) el += `<circle cx="${r1(p[0])}" cy="${r1(p[1])}" r="${r1(fs * 0.28)}" fill="${color}"/>`;
      if (o.labels) pts.forEach((p, i) => (el += `<text x="${r1(p[0])}" y="${r1(p[1] - fs * 0.6)}" text-anchor="middle" fill="${tx}">${fmt(+s.values[i] || 0)}</text>`));
      paths.push(el);
    });
    out += paths.join("");
  } else {
    const k = stacked ? 1 : Math.max(1, series.length);
    const inner = band * 0.72, bw = inner / k;
    const pos = Array(n).fill(0), neg = Array(n).fill(0);
    series.forEach((s, si) => {
      const color = seriesColor(theme, o, si);
      for (let i = 0; i < n; i++) {
        const v = +s.values[i] || 0;
        let a, b;
        if (stacked) {
          const base = v >= 0 ? pos[i] : neg[i];
          a = val(base); b = val(base + v);
          if (v >= 0) pos[i] += v; else neg[i] += v;
        } else { a = val(0); b = val(v); }
        const off = band * i + (band - inner) / 2 + (stacked ? 0 : bw * si);
        const rr = Math.min(bw * 0.12, 6);
        if (horizontal) {
          const y = top + off;
          out += `<rect x="${r1(Math.min(a, b))}" y="${r1(y + bw * 0.06)}" width="${r1(Math.abs(b - a))}" height="${r1(bw * 0.88)}" rx="${r1(rr)}" fill="${color}"/>`;
          if (o.labels) out += `<text x="${r1(Math.max(a, b) + fs * 0.3)}" y="${r1(y + bw / 2 + fs * 0.35)}" fill="${tx}">${fmt(v)}</text>`;
        } else {
          const x = left + off;
          out += `<rect x="${r1(x + bw * 0.06)}" y="${r1(Math.min(a, b))}" width="${r1(bw * 0.88)}" height="${r1(Math.abs(b - a))}" rx="${r1(rr)}" fill="${color}"/>`;
          if (o.labels) out += `<text x="${r1(x + bw / 2)}" y="${r1(Math.min(a, b) - fs * 0.35)}" text-anchor="middle" fill="${tx}">${fmt(v)}</text>`;
        }
      }
    });
  }
  return out + "</svg>";
}

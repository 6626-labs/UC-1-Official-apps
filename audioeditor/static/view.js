// Drawing the waveform, spectrogram, ruler, markers and overview.
import { spectrum, hann } from "./dsp.js";

export const RULER = 26;

export function colours() {
  const s = getComputedStyle(document.body);
  const v = (k) => s.getPropertyValue(k).trim();
  return { bg: v("--bg"), surface: v("--surface"), surface2: v("--surface-2"), text: v("--text"), muted: v("--muted"), border: v("--border"), accent: v("--accent"), wave: v("--wave"), waveSel: v("--wave-sel"), sel: v("--sel"), warn: v("--warn-dot"), bad: v("--bad-dot"), good: v("--good-dot"), mono: v("--mono") || "monospace" };
}

// Time as text in the chosen format.
export function formatTime(frames, rate, fmt = "time") {
  if (!Number.isFinite(frames)) return "–";
  if (fmt === "samples") return String(Math.round(frames));
  const secs = frames / rate;
  if (fmt === "seconds") return secs.toFixed(3);
  const neg = secs < 0 ? "-" : "", t = Math.abs(secs);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  if (fmt.startsWith("smpte")) {
    const fps = +fmt.slice(5);
    const fr = Math.floor((t - Math.floor(t)) * fps);
    return `${neg}${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(Math.floor(s)).padStart(2, "0")}:${String(fr).padStart(2, "0")}`;
  }
  const ss = s.toFixed(3).padStart(6, "0");
  return h ? `${neg}${h}:${String(m).padStart(2, "0")}:${ss}` : `${neg}${m}:${ss}`;
}

export function parseTime(text, rate, fmt = "time") {
  text = String(text).trim();
  if (fmt === "samples" || /^\d+$/.test(text) && fmt === "samples") return Math.round(+text);
  if (fmt === "seconds") return Math.round(+text * rate);
  const parts = text.split(":").map(Number);
  if (parts.some((p) => !Number.isFinite(p))) throw new Error("Type a time like 1:23.456");
  if (fmt.startsWith("smpte")) {
    const fps = +fmt.slice(5), [h = 0, m = 0, s = 0, f = 0] = parts.length === 4 ? parts : [0, ...parts];
    return Math.round((h * 3600 + m * 60 + s + f / fps) * rate);
  }
  let secs = 0;
  for (const p of parts) secs = secs * 60 + p;
  return Math.round(secs * rate);
}

// A pleasant step for ruler ticks given seconds per pixel.
function tickStep(spp, rate) {
  const secPerPx = spp / rate, want = secPerPx * 90;
  const steps = [0.0001, 0.0002, 0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  return steps.find((s) => s >= want) || 7200;
}

// Inferno-like colour ramp for the spectrogram.
const RAMP = (() => {
  const stops = [[0, 0, 0, 4], [0.15, 31, 12, 72], [0.35, 120, 28, 109], [0.55, 200, 60, 70], [0.75, 245, 125, 21], [0.9, 250, 200, 50], [1, 252, 255, 164]];
  const out = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 1;
    while (stops[k][0] < t) k++;
    const [t0, ...a] = stops[k - 1], [t1, ...b] = stops[k];
    const f = (t - t0) / (t1 - t0);
    for (let c = 0; c < 3; c++) out[i * 3 + c] = a[c] + (b[c] - a[c]) * f;
  }
  return out;
})();

export class WaveView {
  constructor(canvas, overview) {
    this.canvas = canvas;
    this.overview = overview;
    this.spectralCache = null;
  }
  size() {
    const r = this.canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    return { w, h, dpr, cssW: r.width, cssH: r.height };
  }
  // Lanes for each channel in CSS pixels.
  lanes(st, cssH) {
    const n = st.audio.channels, h = (cssH - RULER) / n;
    return Array.from({ length: n }, (_, c) => ({ top: RULER + c * h, h }));
  }
  draw(st) {
    const { w, h, dpr, cssW, cssH } = this.size();
    const g = this.canvas.getContext("2d");
    const col = st.colours;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = col.bg; g.fillRect(0, 0, cssW, cssH);
    const { audio, start, spp } = st;
    const X = (f) => (f - start) / spp;
    const lanes = this.lanes(st, cssH);
    const selA = st.sel ? X(st.sel[0]) : 0, selB = st.sel ? X(st.sel[1]) : 0;
    const endX = X(audio.length);

    // Background of the selection and of past-the-end.
    if (st.sel) { g.fillStyle = col.sel; g.fillRect(selA, RULER, Math.max(1, selB - selA), cssH - RULER); }
    g.fillStyle = col.surface2;
    if (endX < cssW) g.fillRect(Math.max(0, endX), RULER, cssW - endX, cssH - RULER);

    if (st.spectral) {
      this.drawSpectral(g, st, lanes, cssW, dpr);
      if (st.sel) { g.fillStyle = "rgba(255,255,255,.16)"; g.fillRect(selA, RULER, Math.max(1, selB - selA), cssH - RULER); }
    } else this.drawWave(g, st, lanes, cssW, selA, selB);

    // Lane dividers and labels.
    g.font = `600 10px ${col.mono}`;
    lanes.forEach((l, c) => {
      g.strokeStyle = col.border; g.lineWidth = 1;
      if (c) { g.beginPath(); g.moveTo(0, l.top + 0.5); g.lineTo(cssW, l.top + 0.5); g.stroke(); }
      g.fillStyle = col.muted;
      g.fillText(audio.channels === 1 ? "M" : c ? "R" : "L", 6, l.top + 14);
      if (st.muted?.[c]) { g.fillStyle = "rgba(128,128,128,.35)"; g.fillRect(0, l.top, cssW, l.h); }
    });
    if (st.spectralSel && st.spectral) {
      const [a, b, f0, f1] = st.spectralSel;
      for (const l of lanes) {
        const y0 = this.freqY(f1, l, st), y1 = this.freqY(f0, l, st);
        g.strokeStyle = col.accent; g.lineWidth = 1.5; g.setLineDash([4, 3]);
        g.strokeRect(X(a), y0, X(b) - X(a), y1 - y0);
        g.setLineDash([]);
      }
    }

    // Ruler.
    g.fillStyle = col.surface; g.fillRect(0, 0, cssW, RULER);
    g.strokeStyle = col.border; g.beginPath(); g.moveTo(0, RULER - 0.5); g.lineTo(cssW, RULER - 0.5); g.stroke();
    const step = tickStep(spp, audio.rate) * audio.rate;
    const first = Math.floor(start / step) * step;
    g.fillStyle = col.muted; g.font = `11px ${col.mono}`;
    for (let f = first; X(f) < cssW; f += step) {
      const x = Math.round(X(f)) + 0.5;
      g.strokeStyle = col.border; g.beginPath(); g.moveTo(x, RULER - 8); g.lineTo(x, RULER); g.stroke();
      for (let k = 1; k < 5; k++) { const xm = Math.round(X(f + (step * k) / 5)) + 0.5; g.beginPath(); g.moveTo(xm, RULER - 4); g.lineTo(xm, RULER); g.stroke(); }
      if (f >= 0) g.fillText(formatTime(f, audio.rate, st.timeFormat), x + 3, 12);
    }

    // Markers.
    for (const m of st.markers || []) {
      const x = X(m.start);
      if (m.end > m.start) {
        const x2 = X(m.end);
        if (x2 < 0 || x > cssW) continue;
        g.fillStyle = m.id === st.activeMarker ? "rgba(255,149,0,.30)" : "rgba(255,149,0,.16)";
        g.fillRect(x, RULER - 7, x2 - x, 7);
      }
      if (x < -200 || x > cssW) continue;
      g.strokeStyle = m.type === "chapter" ? col.good : col.warn; g.lineWidth = m.id === st.activeMarker ? 2 : 1;
      g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(Math.round(x) + 0.5, RULER); g.lineTo(Math.round(x) + 0.5, cssH); g.stroke();
      if (m.end > m.start) { const x2 = Math.round(X(m.end)) + 0.5; g.beginPath(); g.moveTo(x2, RULER); g.lineTo(x2, cssH); g.stroke(); }
      g.setLineDash([]);
      g.fillStyle = m.type === "chapter" ? col.good : col.warn;
      g.beginPath(); g.moveTo(x, RULER); g.lineTo(x + 7, RULER - 7); g.lineTo(x - 7 < x ? x : x, RULER - 7); g.lineTo(x - 0, RULER); g.fill();
      g.fillRect(x, RULER - 18, Math.min(140, g.measureText(m.name).width + 8), 12);
      g.fillStyle = "#1d1d1f"; g.font = `600 10px ${col.mono}`;
      g.fillText(m.name, x + 4, RULER - 9);
      g.font = `11px ${col.mono}`;
    }

    // Selection edges, cursor and play head.
    if (st.sel) {
      g.strokeStyle = col.accent; g.lineWidth = 1;
      for (const x of [selA, selB]) { g.beginPath(); g.moveTo(Math.round(x) + 0.5, RULER); g.lineTo(Math.round(x) + 0.5, cssH); g.stroke(); }
    }
    const cx = Math.round(X(st.cursor)) + 0.5;
    g.strokeStyle = col.accent; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(cx, 0); g.lineTo(cx, cssH); g.stroke();
    g.fillStyle = col.accent; g.beginPath(); g.moveTo(cx - 5, 0); g.lineTo(cx + 5, 0); g.lineTo(cx, 7); g.fill();
    if (st.playhead != null) {
      const px = Math.round(X(st.playhead)) + 0.5;
      g.strokeStyle = col.bad; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(px, 0); g.lineTo(px, cssH); g.stroke();
    }
    this.drawOverview(st);
  }
  drawWave(g, st, lanes, cssW, selA, selB) {
    const { audio, start, spp, colours: col } = st;
    const vz = st.vzoom || 1;
    lanes.forEach((l, c) => {
      const mid = l.top + l.h / 2, amp = (l.h / 2 - 4) * vz;
      // 0 dB and -6 dB guides
      g.strokeStyle = col.border; g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, Math.round(mid) + 0.5); g.lineTo(cssW, Math.round(mid) + 0.5); g.stroke();
      g.setLineDash([2, 4]);
      for (const v of [0.5, -0.5]) { const y = Math.round(mid - v * amp) + 0.5; g.beginPath(); g.moveTo(0, y); g.lineTo(cssW, y); g.stroke(); }
      g.setLineDash([]);
      g.save();
      g.beginPath(); g.rect(0, l.top + 1, cssW, l.h - 2); g.clip();
      if (spp < 1.2) {
        // Individual samples.
        const a = Math.max(0, Math.floor(start) - 1), b = Math.min(audio.length, Math.ceil(start + cssW * spp) + 2);
        const x = audio.read(a, b - a)[c];
        g.strokeStyle = col.wave; g.lineWidth = 1.5; g.beginPath();
        for (let i = 0; i < x.length; i++) { const px = (a + i - start) / spp, py = mid - x[i] * amp; if (i) g.lineTo(px, py); else g.moveTo(px, py); }
        g.stroke();
        if (spp < 0.15) { g.fillStyle = col.wave; for (let i = 0; i < x.length; i++) { const px = (a + i - start) / spp, py = mid - x[i] * amp; g.fillRect(px - 2, py - 2, 4, 4); } }
      } else {
        const count = Math.ceil(cssW);
        const { min, max } = audio.columns(c, start, spp, count);
        for (let x = 0; x < count; x++) {
          if (Number.isNaN(min[x])) continue;
          const y0 = mid - max[x] * amp, y1 = mid - min[x] * amp;
          g.fillStyle = x >= selA && x < selB ? col.waveSel : col.wave;
          g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
          if (max[x] >= 0.999 || min[x] <= -0.999) { g.fillStyle = col.bad; g.fillRect(x, l.top + 1, 1, 3); g.fillRect(x, l.top + l.h - 4, 1, 3); }
        }
      }
      g.restore();
    });
  }
  freqY(f, l, st) {
    const nyq = st.audio.rate / 2;
    if (st.logFreq) { const lo = Math.log10(20), hi = Math.log10(nyq); return l.top + l.h - ((Math.log10(Math.max(20, f)) - lo) / (hi - lo)) * l.h; }
    return l.top + l.h - (f / nyq) * l.h;
  }
  yFreq(y, l, st) {
    const nyq = st.audio.rate / 2, t = (l.top + l.h - y) / l.h;
    if (st.logFreq) { const lo = Math.log10(20), hi = Math.log10(nyq); return 10 ** (lo + t * (hi - lo)); }
    return t * nyq;
  }
  drawSpectral(g, st, lanes, cssW, dpr) {
    const { audio, start, spp } = st;
    const cols = Math.ceil(cssW), size = st.fftSize || 2048, half = size / 2;
    const key = [start, spp, cols, audio.list, size, st.logFreq, lanes[0].h, st.version].join("|");
    let cache = this.spectralCache;
    if (!cache || cache.key !== key) {
      const win = hann(size), images = [];
      const spec = new Float32Array(half);
      for (const [c, l] of lanes.entries()) {
        const H = Math.max(1, Math.round(l.h));
        const img = new ImageData(cols, H);
        const rowBin = new Float32Array(H);
        for (let y = 0; y < H; y++) rowBin[y] = Math.min(half - 1, (this.yFreq(l.top + y, l, st) / (audio.rate / 2)) * half);
        for (let x = 0; x < cols; x++) {
          const centre = Math.floor(start + (x + 0.5) * spp);
          if (centre < 0 || centre >= audio.length) continue;
          const buf = audio.read(centre - half, size)[c];
          spectrum(buf, 0, size, win, spec);
          for (let y = 0; y < H; y++) {
            const db = spec[Math.round(rowBin[y])];
            const v = Math.max(0, Math.min(255, Math.round(((db + 110) / 110) * 255)));
            const o = (y * cols + x) * 4;
            img.data[o] = RAMP[v * 3]; img.data[o + 1] = RAMP[v * 3 + 1]; img.data[o + 2] = RAMP[v * 3 + 2]; img.data[o + 3] = 255;
          }
        }
        images.push(img);
      }
      cache = this.spectralCache = { key, images };
    }
    lanes.forEach((l, c) => {
      const tmp = new OffscreenCanvas(cache.images[c].width, cache.images[c].height);
      tmp.getContext("2d").putImageData(cache.images[c], 0, 0);
      g.drawImage(tmp, 0, l.top);
      // frequency labels
      g.fillStyle = "rgba(255,255,255,.75)"; g.font = `10px ${st.colours.mono}`;
      for (const f of [100, 1000, 5000, 10000, 20000]) {
        if (f > audio.rate / 2) continue;
        const y = this.freqY(f, l, st);
        if (y < l.top + 20 || y > l.top + l.h - 4) continue;
        g.fillText(f >= 1000 ? f / 1000 + "k" : String(f), cssW - 30, y);
      }
    });
  }
  drawOverview(st) {
    const c = this.overview;
    if (!c) return;
    const r = c.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const g = c.getContext("2d"), col = st.colours, W = r.width, H = r.height;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = col.surface2; g.fillRect(0, 0, W, H);
    const { audio } = st;
    if (!audio.length) return;
    const spp = audio.length / W;
    const key = [audio.list, W, H].join("|");
    if (this.ovKey !== key) {
      this.ovKey = key;
      this.ov = Array.from({ length: audio.channels }, (_, ch) => audio.columns(ch, 0, spp, Math.ceil(W)));
    }
    const mid = H / 2;
    g.fillStyle = col.muted;
    for (let x = 0; x < W; x++) {
      let lo = 0, hi = 0;
      for (const o of this.ov) { if (o.min[x] < lo) lo = o.min[x]; if (o.max[x] > hi) hi = o.max[x]; }
      g.fillRect(x, mid - hi * (mid - 2), 1, Math.max(1, (hi - lo) * (mid - 2)));
    }
    const a = st.start / spp, b = (st.start + st.width * st.spp) / spp;
    g.fillStyle = "rgba(10,132,255,.18)"; g.fillRect(a, 0, Math.max(3, b - a), H);
    g.strokeStyle = col.accent; g.lineWidth = 1; g.strokeRect(a + 0.5, 0.5, Math.max(3, b - a) - 1, H - 1);
    if (st.sel) { g.fillStyle = col.accent; g.fillRect(st.sel[0] / spp, H - 3, Math.max(1, (st.sel[1] - st.sel[0]) / spp), 3); }
    const px = (st.playhead ?? st.cursor) / spp;
    g.fillStyle = st.playhead != null ? col.bad : col.accent; g.fillRect(px, 0, 1.5, H);
  }
}

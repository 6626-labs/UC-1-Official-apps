// Effects. Each is either streaming (create() returns a processor fed
// consecutive blocks, keeping its own state) or whole (gets the whole
// selection at once, may change its length). No DOM.
import { biquad, butterworth, Cascade, response, dbToGain, gainToDb, clamp, fft, hann, fadeCurve, stretch, resample } from "./dsp.js";

const n = (key, label, min, max, value, step = 1, unit = "") => ({ key, label, min, max, value, step, unit, type: "number" });
const sel = (key, label, options, value) => ({ key, label, options, value: value ?? options[0][0], type: "select" });
const chk = (key, label, value = false) => ({ key, label, value, type: "check" });
const ms = (v, rate) => Math.max(1, Math.round((v / 1000) * rate));
const coef = (msv, rate) => (msv <= 0 ? 0 : Math.exp(-1 / ((msv / 1000) * rate)));

// Per-sample processor over all channels; fn(sample, channel) with state kept by caller.
const perSample = (fn) => ({ process(chs) { for (let c = 0; c < chs.length; c++) { const x = chs[c]; for (let i = 0; i < x.length; i++) x[i] = fn(x[i], c, i); } return chs; } });
const filters = (make) => (p, info) => {
  const cas = new Cascade(make(p, info), info.channels);
  return { process(chs) { chs.forEach((x, c) => cas.run(x, c)); return chs; } };
};

// ---------------------------------------------------------------- Dynamics core
// Feed-forward gain computer; detector peak or RMS; linked channels.
function dynamics(info, curve, attackMs, releaseMs, { rms = false, lookahead = 0, makeup = 0 } = {}) {
  const at = coef(attackMs, info.rate), rel = coef(releaseMs, info.rate);
  const rmsC = coef(10, info.rate);
  let env = 0, gdb = 0, ms2 = 0;
  const L = ms(lookahead, info.rate) * (lookahead > 0 ? 1 : 0);
  const delay = Array.from({ length: info.channels }, () => new Float32Array(L + 1));
  let w = 0;
  const mk = dbToGain(makeup);
  return {
    latency: L,
    process(chs) {
      const len = chs[0].length;
      for (let i = 0; i < len; i++) {
        let peak = 0;
        for (const x of chs) { const a = Math.abs(x[i]); if (a > peak) peak = a; }
        let level;
        if (rms) { ms2 = rmsC * ms2 + (1 - rmsC) * peak * peak; level = Math.sqrt(ms2); } else level = peak;
        const ldb = gainToDb(level + 1e-12);
        const target = curve(ldb) - ldb; // gain change in dB (<= 0 compresses)
        const k = target < gdb ? at : rel;
        gdb = k * gdb + (1 - k) * target;
        env = dbToGain(gdb) * mk;
        for (let c = 0; c < chs.length; c++) {
          if (L) { const d = delay[c]; d[w] = chs[c][i]; chs[c][i] = d[(w + 1) % (L + 1)] * env; }
          else chs[c][i] *= env;
        }
        if (L) w = (w + 1) % (L + 1);
      }
      return chs;
    },
  };
}
const kneeCurve = (thr, ratio, knee) => (x) => {
  const over = x - thr;
  if (knee > 0 && Math.abs(over) <= knee / 2) return x + ((1 / ratio - 1) * (over + knee / 2) ** 2) / (2 * knee);
  return over > knee / 2 ? thr + over / ratio : x;
};

// Lookahead brickwall limiter: sliding minimum of the needed gain, smoothed
// so the ceiling is never passed.
function limiter(info, ceilingDb, boostDb, lookMs, releaseMs) {
  const L = Math.max(1, ms(lookMs, info.rate)), size = L + 1;
  const ceil = dbToGain(ceilingDb), boost = dbToGain(boostDb), rel = 1 - coef(releaseMs, info.rate);
  const vals = new Float64Array(size), avg = new Float64Array(size).fill(1);
  const delay = Array.from({ length: info.channels }, () => new Float32Array(size));
  const dq = new Float64Array(size + 1); // indices of a monotonic queue (ring)
  let head = 0, count = 0, t = 0, w = 0, mr = 1, sum = size;
  return {
    latency: L,
    process(chs) {
      const len = chs[0].length;
      for (let i = 0; i < len; i++, t++) {
        let peak = 0;
        for (const x of chs) { const a = Math.abs(x[i] * boost); if (a > peak) peak = a; }
        const req = peak > ceil ? ceil / peak : 1;
        vals[t % size] = req;
        // sliding minimum of req over the last size samples
        while (count && vals[dq[(head + count - 1) % (size + 1)] % size] >= req) count--;
        dq[(head + count) % (size + 1)] = t; count++;
        while (dq[head] <= t - size) { head = (head + 1) % (size + 1); count--; }
        const mn = vals[dq[head] % size];
        mr = Math.min(mn, mr + (1 - mr) * rel);
        sum += mr - avg[w];
        avg[w] = mr;
        const g = sum / size; // never above the gain any delayed sample needs
        for (let c = 0; c < chs.length; c++) {
          const d = delay[c];
          d[w] = chs[c][i] * boost;
          const out = d[(w + 1) % size] * g;
          chs[c][i] = out > ceil ? ceil : out < -ceil ? -ceil : out;
        }
        w = (w + 1) % size;
      }
      return chs;
    },
  };
}

// ---------------------------------------------------------------- STFT core
// Runs fn(re, im, ch, frame) on Hann-windowed frames at 75 % overlap and
// overlap-adds the result. Whole-buffer.
async function stft(chs, size, fn, progress) {
  const hop = size / 4, win = hann(size), len = chs[0].length;
  const frames = Math.ceil((len + size) / hop);
  const out = chs.map(() => new Float32Array(len));
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let c = 0; c < chs.length; c++) {
    const x = chs[c], y = out[c];
    for (let f = 0; f < frames; f++) {
      const at = f * hop - size;
      for (let i = 0; i < size; i++) { const k = at + i; re[i] = k >= 0 && k < len ? x[k] * win[i] : 0; im[i] = 0; }
      fft(re, im);
      fn(re, im, c, f);
      fft(re, im, true);
      for (let i = 0; i < size; i++) { const k = at + i; if (k >= 0 && k < len) y[k] += (re[i] * win[i]) / 1.5; }
      if (progress && f % 256 === 0) await progress((c + f / frames) / chs.length);
    }
  }
  return out;
}
const binFreq = (k, size, rate) => (k * rate) / size;
// Applies a real gain to bin k and its mirror.
const scaleBin = (re, im, k, g, size) => {
  re[k] *= g; im[k] *= g;
  if (k > 0 && k < size / 2) { re[size - k] *= g; im[size - k] *= g; }
};

// Spectral gate shared by the noise reducers. floor(c, k, power) gives the
// noise power of a bin; gains are smoothed over time and neighbour bins.
async function spectralGate(chs, info, p, floorOf, progress, track = null) {
  const size = 2048, half = size / 2, red = dbToGain(-p.reduction), over = 10 ** (p.sensitivity / 10);
  const lo = Math.floor((p.from || 0) / (info.rate / size));
  const prev = chs.map(() => new Float64Array(half + 1).fill(1));
  const attack = 0.3, release = clamp(p.smoothing / 100, 0, 0.98);
  const g = new Float64Array(half + 1), s = new Float64Array(half + 1);
  return stft(chs, size, (re, im, c, f) => {
    if (track) track(re, im, c, f);
    for (let k = 0; k <= half; k++) {
      const pow = re[k] * re[k] + im[k] * im[k];
      g[k] = k < lo || pow > floorOf(c, k) * over ? 1 : red;
    }
    for (let k = 0; k <= half; k++) s[k] = (g[Math.max(0, k - 1)] + g[k] * 2 + g[Math.min(half, k + 1)]) / 4;
    const pv = prev[c];
    for (let k = 0; k <= half; k++) {
      const v = s[k] < pv[k] ? attack * pv[k] + (1 - attack) * s[k] : release * pv[k] + (1 - release) * s[k];
      pv[k] = v;
      const gain = p.noiseOnly ? 1 - v : v;
      scaleBin(re, im, k, gain, size);
    }
  }, progress);
}

// Average power per bin of a stretch of audio: the noise print.
export function noisePrint(chs) {
  const size = 2048, half = size / 2, win = hann(size), re = new Float64Array(size), im = new Float64Array(size);
  const out = chs.map(() => new Float64Array(half + 1));
  let frames = 0;
  for (let at = 0; at + size <= chs[0].length; at += size / 2) {
    frames++;
    chs.forEach((x, c) => {
      for (let i = 0; i < size; i++) { re[i] = x[at + i] * win[i]; im[i] = 0; }
      fft(re, im);
      for (let k = 0; k <= half; k++) out[c][k] += re[k] * re[k] + im[k] * im[k];
    });
  }
  if (!frames) throw new Error("Select at least 50 ms of noise on its own");
  return out.map((x) => Array.from(x, (v) => v / frames));
}

// ---------------------------------------------------------------- Restoration helpers
// Replaces x[a..b) by a cubic through two samples on either side.
function bridge(x, a, b) {
  const p0 = x[a - 2] ?? 0, p1 = x[a - 1] ?? 0, q0 = x[b] ?? 0, q1 = x[b + 1] ?? 0;
  const len = b - a + 1, m0 = p1 - p0, m1 = q1 - q0;
  for (let i = a; i < b; i++) {
    const t = (i - a + 1) / len, t2 = t * t, t3 = t2 * t;
    x[i] = (2 * t3 - 3 * t2 + 1) * p1 + (t3 - 2 * t2 + t) * m0 * len + (-2 * t3 + 3 * t2) * q0 + (t3 - t2) * m1 * len;
  }
}

// Clicks: samples whose third difference stands far above the local level.
export function findClicks(x, rate, sensitivity = 50, maxMs = 2) {
  const n = x.length, e = new Float32Array(n);
  for (let i = 3; i < n; i++) e[i] = Math.abs(x[i] - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3]);
  const win = Math.round(rate * 0.01), thr = 2 + (100 - sensitivity) / 6, max = ms(maxMs, rate);
  const out = [];
  let sum = 0;
  for (let i = 0; i < Math.min(n, win); i++) sum += e[i];
  for (let i = 0; i < n; i++) {
    const lo = i - win, hi = i + win;
    if (hi < n) sum += e[hi];
    if (lo >= 0) sum -= e[lo];
    const local = sum / (2 * win) + 1e-4;
    if (e[i] > local * thr * 3) {
      let j = i;
      while (j < n && j - i < max && e[j] > local * thr) j++;
      if (j - i < max) out.push([Math.max(0, i - 2), Math.min(n, j + 2)]);
      i = j;
    }
  }
  return out;
}

// Clipped runs: at least 3 samples in a row near the file's peak.
export function findClipping(x, threshold = 0.99) {
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  const lim = peak * threshold, out = [];
  if (peak < 0.05) return out;
  for (let i = 0; i < x.length; i++) {
    if (Math.abs(x[i]) >= lim) {
      let j = i;
      while (j < x.length && Math.abs(x[j]) >= lim && Math.sign(x[j]) === Math.sign(x[i])) j++;
      if (j - i >= 3) out.push([i, j]);
      i = j;
    }
  }
  return out;
}

// Stretches under threshold for at least minMs.
export function findSilence(chs, rate, thresholdDb = -50, minMs = 500) {
  const thr = dbToGain(thresholdDb), min = ms(minMs, rate), out = [];
  let start = -1;
  const n = chs[0].length;
  for (let i = 0; i <= n; i++) {
    let quiet = i < n;
    if (quiet) for (const x of chs) if (Math.abs(x[i]) > thr) { quiet = false; break; }
    if (quiet && start < 0) start = i;
    if (!quiet && start >= 0) { if (i - start >= min) out.push([start, i]); start = -1; }
  }
  return out;
}

// ---------------------------------------------------------------- Modulation helpers
function delayLine(size) {
  const buf = new Float32Array(size);
  let w = 0;
  return {
    write(v) { buf[w] = v; w = (w + 1) % size; },
    read(d) { // fractional delay in samples, d >= 1
      const p = w - d, i = Math.floor(p), f = p - i;
      const a = buf[((i % size) + size) % size], b = buf[(((i + 1) % size) + size) % size];
      return a + (b - a) * f;
    },
  };
}

// Freeverb-style reverb: 8 combs and 4 allpasses per channel.
function reverb(p, info) {
  const scale = info.rate / 44100;
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617], aps = [556, 441, 341, 225];
  const room = 0.7 + (p.size / 100) * 0.28, damp = p.damping / 100;
  const pre = ms(p.predelay, info.rate) + 1;
  const ch = Array.from({ length: Math.max(2, info.channels) }, (_, c) => ({
    combs: combs.map((l) => ({ buf: new Float32Array(Math.round((l + c * 23) * scale)), i: 0, store: 0 })),
    aps: aps.map((l) => ({ buf: new Float32Array(Math.round((l + c * 23) * scale)), i: 0 })),
    pre: delayLine(pre + 2),
  }));
  const wet = dbToGain(p.wet), dry = dbToGain(p.dry), width = p.width / 100;
  return {
    process(chs) {
      const len = chs[0].length, outs = [new Float32Array(len), new Float32Array(len)];
      for (let i = 0; i < len; i++) {
        let input = 0;
        for (const x of chs) input += x[i];
        input = (input / chs.length) * 0.015;
        for (let c = 0; c < 2; c++) {
          const s = ch[c];
          s.pre.write(input);
          const v = s.pre.read(pre);
          let o = 0;
          for (const cb of s.combs) {
            const y = cb.buf[cb.i];
            cb.store = y * (1 - damp) + cb.store * damp;
            cb.buf[cb.i] = v + cb.store * room;
            cb.i = (cb.i + 1) % cb.buf.length;
            o += y;
          }
          for (const ap of s.aps) {
            const b = ap.buf[ap.i];
            ap.buf[ap.i] = o + b * 0.5;
            ap.i = (ap.i + 1) % ap.buf.length;
            o = b - o;
          }
          outs[c][i] = o;
        }
      }
      const w1 = wet * (width / 2 + 0.5), w2 = wet * ((1 - width) / 2);
      for (let c = 0; c < chs.length; c++) {
        const x = chs[c], a = outs[c % 2], b = outs[(c + 1) % 2];
        for (let i = 0; i < len; i++) x[i] = x[i] * dry + (chs.length === 1 ? (a[i] + b[i]) * wet * 0.5 : a[i] * w1 + b[i] * w2);
      }
      return chs;
    },
  };
}

// ---------------------------------------------------------------- Equaliser helpers
export const GRAPHIC = {
  10: [31, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000],
  20: [31, 44, 63, 88, 125, 177, 250, 355, 500, 710, 1000, 1400, 2000, 2800, 4000, 5600, 8000, 11300, 16000, 20000],
  30: [25, 31, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000],
};
const graphicSections = (p, rate) => {
  const freqs = GRAPHIC[p.bands], q = { 10: 1.4, 20: 2.9, 30: 4.3 }[p.bands];
  return freqs.map((f, i) => [f, p.gains?.[i] || 0]).filter(([f, g]) => g && f < rate * 0.45).map(([f, g]) => biquad("peak", f, rate, q, g));
};
const bandSections = (bands, rate) => (bands || []).filter((b) => b.on !== false).flatMap((b) => {
  if (b.type === "lowcut") return butterworth("highpass", b.freq, rate, 2);
  if (b.type === "highcut") return butterworth("lowpass", b.freq, rate, 2);
  if (b.type === "notch") return [biquad("notch", b.freq, rate, b.q)];
  return [biquad(b.type, b.freq, rate, b.q, b.gain)];
});
const scientific = (p, rate) => {
  const order = +p.order;
  if (p.kind === "bandpass") return [...butterworth("highpass", p.freq, rate, order), ...butterworth("lowpass", p.freq2, rate, order)];
  if (p.kind === "bandstop") {
    const c = Math.sqrt(p.freq * p.freq2), q = c / Math.max(1, p.freq2 - p.freq);
    return Array.from({ length: Math.max(1, order / 2) }, () => biquad("notch", c, rate, q));
  }
  return butterworth(p.kind, p.freq, rate, order);
};
const humSections = (p, rate) => Array.from({ length: p.harmonics }, (_, i) => (i + 1) * p.base).filter((f) => f < rate * 0.45).map((f) => biquad("peak", f, rate, p.q, -p.depth));
// Interpolates a curve of [x, y] points (sorted by x) at x.
export function curveAt(points, x) {
  if (!points.length) return 0;
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    if (x <= points[i][0]) {
      const [x0, y0] = points[i - 1], [x1, y1] = points[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0 || 1);
    }
  }
  return points[points.length - 1][1];
}
// FFT filter curves: x is log10(frequency), y is dB.
const fftGain = (points, f) => curveAt(points, Math.log10(Math.max(10, f)));

// ---------------------------------------------------------------- The list
export const EFFECTS = [
  // Amplitude
  { id: "amplify", name: "Amplify", group: "Amplitude", params: [n("left", "Left gain", -40, 40, 0, 0.1, "dB"), n("right", "Right gain", -40, 40, 0, 0.1, "dB"), chk("link", "Link channels", true)],
    presets: { "+3 dB": { left: 3, right: 3 }, "+6 dB": { left: 6, right: 6 }, "−3 dB": { left: -3, right: -3 }, "−6 dB": { left: -6, right: -6 } },
    create: (p) => { const g = [dbToGain(p.left), dbToGain(p.link ? p.left : p.right)]; return perSample((v, c) => v * g[c % 2]); } },
  { id: "normalize", name: "Normalise", group: "Amplitude", params: [n("target", "Peak", -40, 0, -0.1, 0.1, "dBFS"), chk("together", "Normalise all channels equally", true), chk("dc", "Remove DC offset", false)],
    analyse: async (read, len, p, info) => {
      const peaks = new Float64Array(info.channels), sums = new Float64Array(info.channels);
      for (let at = 0; at < len; at += 1 << 16) {
        const chs = read(at, Math.min(1 << 16, len - at));
        chs.forEach((x, c) => { for (const v of x) sums[c] += v; });
      }
      const dc = p.dc ? Array.from(sums, (s) => s / Math.max(1, len)) : Array(info.channels).fill(0);
      for (let at = 0; at < len; at += 1 << 16) {
        const chs = read(at, Math.min(1 << 16, len - at));
        chs.forEach((x, c) => { for (const v of x) peaks[c] = Math.max(peaks[c], Math.abs(v - dc[c])); });
      }
      return { peaks, dc };
    },
    create: (p, info) => {
      const { peaks, dc } = info.analysis, all = Math.max(...peaks), t = dbToGain(p.target);
      const g = Array.from(peaks, (pk) => { const ref = p.together ? all : pk; return ref > 0 ? t / ref : 1; });
      return perSample((v, c) => (v - dc[c]) * g[c]);
    } },
  { id: "limiter", name: "Hard limiter", group: "Amplitude", params: [n("ceiling", "Maximum amplitude", -30, 0, -1, 0.1, "dBFS"), n("boost", "Input boost", 0, 30, 0, 0.1, "dB"), n("look", "Look-ahead", 1, 20, 5, 0.5, "ms"), n("release", "Release", 1, 1000, 80, 1, "ms")],
    presets: { "Broadcast −1 dBTP": { ceiling: -1 }, "Loud +6 dB": { boost: 6, ceiling: -0.3 } },
    create: (p, info) => limiter(info, p.ceiling, p.boost, p.look, p.release) },
  { id: "channelmixer", name: "Channel mixer", group: "Amplitude", stereo: true, params: [n("ll", "Left from left", -200, 200, 100, 1, "%"), n("lr", "Left from right", -200, 200, 0, 1, "%"), n("rl", "Right from left", -200, 200, 0, 1, "%"), n("rr", "Right from right", -200, 200, 100, 1, "%")],
    presets: { "Swap channels": { ll: 0, lr: 100, rl: 100, rr: 0 }, "Mono (sum)": { ll: 50, lr: 50, rl: 50, rr: 50 }, "Left to both": { ll: 100, lr: 0, rl: 100, rr: 0 }, "Right to both": { ll: 0, lr: 100, rl: 0, rr: 100 }, "Invert right": { rr: -100 } },
    create: (p) => ({ process(chs) {
      const [l, r] = chs;
      for (let i = 0; i < l.length; i++) { const a = l[i], b = r[i]; l[i] = (a * p.ll + b * p.lr) / 100; r[i] = (a * p.rl + b * p.rr) / 100; }
      return chs;
    } }) },
  { id: "fade", name: "Fade envelope", group: "Amplitude", params: [sel("direction", "Direction", [["in", "Fade in"], ["out", "Fade out"]]), sel("shape", "Shape", [["linear", "Linear"], ["log", "Logarithmic"], ["cosine", "Cosine (S-curve)"], ["equal", "Equal power"], ["exp", "Exponential"]])],
    create: (p, info) => { let t = 0; const len = info.length; return { process(chs) {
      const k = chs[0].length;
      for (let i = 0; i < k; i++, t++) { const pos = len > 1 ? t / (len - 1) : 1; const g = fadeCurve(p.shape, p.direction === "in" ? pos : 1 - pos); for (const x of chs) x[i] *= g; }
      return chs;
    } }; } },
  { id: "envelope", name: "Gain envelope", group: "Amplitude", params: [{ key: "points", label: "Envelope", type: "curve", value: [[0, 0], [1, 0]], x: [0, 1], y: [-48, 12], xLabel: "time", unit: "dB" }],
    create: (p, info) => { let t = 0; const len = info.length, pts = [...p.points].sort((a, b) => a[0] - b[0]); return { process(chs) {
      for (let i = 0; i < chs[0].length; i++, t++) { const g = dbToGain(curveAt(pts, len > 1 ? t / (len - 1) : 0)); for (const x of chs) x[i] *= g; }
      return chs;
    } }; } },
  { id: "invert", name: "Invert", group: "Amplitude", params: [], create: () => perSample((v) => -v) },
  { id: "reverse", name: "Reverse", group: "Amplitude", params: [], whole: (chs) => chs.map((x) => x.slice().reverse()) },

  // Dynamics
  { id: "compressor", name: "Compressor", group: "Dynamics", params: [n("threshold", "Threshold", -60, 0, -18, 0.5, "dB"), n("ratio", "Ratio", 1, 30, 4, 0.1, ":1"), n("knee", "Knee", 0, 24, 6, 0.5, "dB"), n("attack", "Attack", 0.1, 200, 10, 0.1, "ms"), n("release", "Release", 5, 2000, 150, 1, "ms"), n("makeup", "Make-up gain", 0, 30, 0, 0.1, "dB"), sel("detector", "Detector", [["peak", "Peak"], ["rms", "RMS"]])],
    presets: { "Voice gentle": { threshold: -20, ratio: 3, attack: 5, release: 120, makeup: 4 }, "Voice firm": { threshold: -24, ratio: 6, attack: 3, release: 100, makeup: 8 }, "Music glue": { threshold: -12, ratio: 2, attack: 30, release: 300, makeup: 2, detector: "rms" } },
    curve: (p) => kneeCurve(p.threshold, p.ratio, p.knee),
    create: (p, info) => dynamics(info, kneeCurve(p.threshold, p.ratio, p.knee), p.attack, p.release, { rms: p.detector === "rms", makeup: p.makeup }) },
  { id: "expander", name: "Expander", group: "Dynamics", params: [n("threshold", "Threshold", -80, 0, -40, 0.5, "dB"), n("ratio", "Ratio", 1, 10, 2, 0.1, ":1"), n("range", "Maximum reduction", 0, 80, 20, 1, "dB"), n("attack", "Attack", 0.1, 100, 2, 0.1, "ms"), n("release", "Release", 5, 2000, 100, 1, "ms")],
    curve: (p) => (x) => (x < p.threshold ? Math.max(x - p.range, p.threshold + (x - p.threshold) * p.ratio) : x),
    create: (p, info) => dynamics(info, (x) => (x < p.threshold ? Math.max(x - p.range, p.threshold + (x - p.threshold) * p.ratio) : x), p.attack, p.release, { rms: true }) },
  { id: "gate", name: "Noise gate", group: "Dynamics", params: [n("threshold", "Open above", -90, 0, -45, 0.5, "dB"), n("range", "Closed attenuation", 0, 90, 40, 1, "dB"), n("attack", "Attack", 0.1, 50, 1, 0.1, "ms"), n("hold", "Hold", 0, 1000, 50, 1, "ms"), n("release", "Release", 5, 2000, 120, 1, "ms")],
    create: (p, info) => {
      const thr = dbToGain(p.threshold), floor = dbToGain(-p.range), hold = ms(p.hold, info.rate);
      const a = 1 - coef(p.attack, info.rate), r = 1 - coef(p.release, info.rate);
      let g = floor, held = 0;
      return { process(chs) {
        for (let i = 0; i < chs[0].length; i++) {
          let peak = 0;
          for (const x of chs) peak = Math.max(peak, Math.abs(x[i]));
          if (peak >= thr) held = hold;
          const open = held-- > 0 || peak >= thr;
          g += ((open ? 1 : floor) - g) * (open ? a : r);
          for (const x of chs) x[i] *= g;
        }
        return chs;
      } };
    } },
  { id: "dynlimiter", name: "Limiter", group: "Dynamics", params: [n("threshold", "Threshold", -40, 0, -6, 0.5, "dB"), n("attack", "Attack", 0.1, 20, 1, 0.1, "ms"), n("release", "Release", 5, 1000, 60, 1, "ms"), n("makeup", "Make-up gain", 0, 20, 0, 0.1, "dB")],
    create: (p, info) => dynamics(info, kneeCurve(p.threshold, 50, 1), p.attack, p.release, { lookahead: 2, makeup: p.makeup }) },
  { id: "leveller", name: "Speech volume leveller", group: "Dynamics", params: [n("target", "Target level", -40, -6, -20, 0.5, "dB RMS"), n("max", "Maximum boost", 0, 30, 12, 0.5, "dB"), n("floor", "Leave alone below", -90, -30, -55, 1, "dB"), n("speed", "Response", 0.1, 5, 1, 0.1, "s")],
    create: (p, info) => {
      const c = coef(p.speed * 1000, info.rate), fl = dbToGain(p.floor);
      let pow = dbToGain(p.target) ** 2, g = 1;
      return { process(chs) {
        for (let i = 0; i < chs[0].length; i++) {
          let s = 0;
          for (const x of chs) s += x[i] * x[i];
          s /= chs.length;
          if (s > fl * fl) pow = c * pow + (1 - c) * s;
          const want = clamp(p.target - gainToDb(Math.sqrt(pow) + 1e-9), -30, p.max);
          g = c * g + (1 - c) * dbToGain(want);
          for (const x of chs) x[i] *= g;
        }
        return chs;
      } };
    } },
  { id: "deesser", name: "De-esser", group: "Dynamics", params: [n("freq", "Sibilance from", 2000, 12000, 5500, 50, "Hz"), n("threshold", "Threshold", -60, 0, -28, 0.5, "dB"), n("max", "Maximum reduction", 0, 30, 10, 0.5, "dB"), sel("mode", "Mode", [["split", "Reduce only the highs"], ["wide", "Reduce the whole signal"]])],
    create: (p, info) => {
      const det = new Cascade(butterworth("highpass", p.freq, info.rate, 4), 1);
      const split = new Cascade(butterworth("highpass", p.freq, info.rate, 2), info.channels);
      const a = coef(1, info.rate), r = coef(60, info.rate);
      let env = 0;
      return { process(chs) {
        const len = chs[0].length, side = new Float32Array(len);
        for (const x of chs) for (let i = 0; i < len; i++) side[i] += x[i] / chs.length;
        det.run(side, 0);
        const highs = p.mode === "split" ? chs.map((x, c) => split.run(Float32Array.from(x), c)) : null;
        for (let i = 0; i < len; i++) {
          const lv = gainToDb(Math.abs(side[i]) + 1e-9);
          const want = Math.max(-p.max, Math.min(0, p.threshold - lv));
          env = want < env ? a * env + (1 - a) * want : r * env + (1 - r) * want;
          const g = dbToGain(env);
          chs.forEach((x, c) => { if (highs) x[i] = x[i] - highs[c][i] + highs[c][i] * g; else x[i] *= g; });
        }
        return chs;
      } };
    } },

  // Equaliser
  { id: "parametric", name: "Parametric equaliser", group: "Equaliser", params: [{ key: "bands", label: "Bands", type: "bands", value: [
      { type: "lowcut", freq: 60, q: 0.7, gain: 0, on: false }, { type: "lowshelf", freq: 150, q: 0.7, gain: 0, on: true }, { type: "peak", freq: 400, q: 1, gain: 0, on: true },
      { type: "peak", freq: 1500, q: 1, gain: 0, on: true }, { type: "peak", freq: 4000, q: 1, gain: 0, on: true }, { type: "highshelf", freq: 9000, q: 0.7, gain: 0, on: true }, { type: "highcut", freq: 18000, q: 0.7, gain: 0, on: false }] }],
    presets: { "Voice clarity": { bands: [{ type: "lowcut", freq: 80, q: 0.7, gain: 0, on: true }, { type: "peak", freq: 250, q: 1.2, gain: -3, on: true }, { type: "peak", freq: 3000, q: 1, gain: 3, on: true }, { type: "highshelf", freq: 10000, q: 0.7, gain: 2, on: true }] },
      "Telephone": { bands: [{ type: "lowcut", freq: 400, q: 0.7, gain: 0, on: true }, { type: "highcut", freq: 3400, q: 0.7, gain: 0, on: true }, { type: "peak", freq: 1500, q: 1, gain: 4, on: true }] },
      "Rumble cut": { bands: [{ type: "lowcut", freq: 70, q: 0.7, gain: 0, on: true }] } },
    response: (p, rate) => { const s = bandSections(p.bands, rate); return (f) => response(s, f, rate); },
    create: filters((p, info) => bandSections(p.bands, info.rate)) },
  { id: "graphic", name: "Graphic equaliser", group: "Equaliser", params: [sel("bands", "Bands", [[10, "10 (octaves)"], [20, "20 (half octaves)"], [30, "30 (third octaves)"]], 10), { key: "gains", label: "Gains", type: "sliders", value: [], range: 18 }],
    response: (p, rate) => { const s = graphicSections(p, rate); return (f) => response(s, f, rate); },
    create: filters((p, info) => graphicSections(p, info.rate)) },
  { id: "filter", name: "Scientific filter", group: "Equaliser", params: [sel("kind", "Type", [["highpass", "High pass"], ["lowpass", "Low pass"], ["bandpass", "Band pass"], ["bandstop", "Band stop"]]), sel("order", "Order (Butterworth)", [[2, "2 (12 dB/oct)"], [4, "4 (24 dB/oct)"], [6, "6 (36 dB/oct)"], [8, "8 (48 dB/oct)"]], 4), n("freq", "Cut-off / low edge", 10, 22000, 100, 1, "Hz"), n("freq2", "High edge", 10, 22000, 4000, 1, "Hz")],
    presets: { "Rumble 80 Hz": { kind: "highpass", freq: 80, order: 4 }, "Phone band": { kind: "bandpass", freq: 300, freq2: 3400, order: 4 }, "Hiss 12 kHz": { kind: "lowpass", freq: 12000, order: 4 } },
    response: (p, rate) => { const s = scientific(p, rate); return (f) => response(s, f, rate); },
    create: filters((p, info) => scientific(p, info.rate)) },
  { id: "notch", name: "Notch filter", group: "Equaliser", params: [{ key: "freqs", label: "Frequencies (Hz, comma separated)", type: "text", value: "1000" }, n("q", "Narrowness (Q)", 1, 100, 30, 1), n("depth", "Depth", 3, 60, 30, 1, "dB")],
    response: (p, rate) => { const s = String(p.freqs).split(/[\s,;]+/).map(Number).filter((f) => f > 0).map((f) => biquad("peak", f, rate, p.q, -p.depth)); return (f) => response(s, f, rate); },
    create: filters((p, info) => String(p.freqs).split(/[\s,;]+/).map(Number).filter((f) => f > 0 && f < info.rate / 2).map((f) => biquad("peak", f, info.rate, p.q, -p.depth))) },
  { id: "fftfilter", name: "FFT filter", group: "Equaliser", params: [{ key: "points", label: "Curve", type: "curve", value: [[1.3, 0], [4.3, 0]], x: [1.3, 4.34], y: [-60, 20], xLabel: "frequency", log: true, unit: "dB" }],
    presets: { "Remove under 100 Hz": { points: [[1.3, -60], [1.9, -60], [2.05, 0], [4.3, 0]] }, "Air +6 dB": { points: [[1.3, 0], [3.8, 0], [4.1, 6], [4.3, 6]] } },
    response: (p) => (f) => fftGain(p.points, f),
    whole: (chs, p, info, progress) => stft(chs, 4096, (re, im) => { for (let k = 0; k <= 2048; k++) scaleBin(re, im, k, dbToGain(fftGain(p.points, binFreq(k, 4096, info.rate))), 4096); }, progress) },

  // Restoration
  { id: "noisereduction", name: "Noise reduction (noise print)", group: "Restoration", needsPrint: true, params: [n("reduction", "Reduce by", 0, 60, 18, 0.5, "dB"), n("sensitivity", "Sensitivity (above print)", 0, 24, 6, 0.5, "dB"), n("smoothing", "Smoothing", 0, 95, 60, 1, "%"), chk("noiseOnly", "Output noise only")],
    whole: (chs, p, info, progress) => {
      if (!info.print) throw new Error("Capture a noise print first: select noise on its own, then Restore › Capture noise print");
      return spectralGate(chs, info, p, (c, k) => info.print[Math.min(c, info.print.length - 1)][k] ?? 0, progress);
    } },
  { id: "adaptive", name: "Adaptive noise reduction", group: "Restoration", params: [n("reduction", "Reduce by", 0, 40, 12, 0.5, "dB"), n("sensitivity", "Sensitivity", 0, 20, 8, 0.5, "dB"), n("smoothing", "Smoothing", 0, 95, 70, 1, "%"), n("learn", "Noise floor tracking", 0.5, 10, 2, 0.1, "s"), chk("noiseOnly", "Output noise only")],
    whole: (chs, p, info, progress) => minTracked(chs, p, info, progress) },
  { id: "hiss", name: "Hiss reduction", group: "Restoration", params: [n("from", "Only above", 500, 12000, 3000, 50, "Hz"), n("reduction", "Reduce by", 0, 40, 10, 0.5, "dB"), n("sensitivity", "Sensitivity", 0, 20, 6, 0.5, "dB"), n("smoothing", "Smoothing", 0, 95, 70, 1, "%"), n("learn", "Noise floor tracking", 0.5, 10, 3, 0.1, "s"), chk("noiseOnly", "Output noise only")],
    whole: (chs, p, info, progress) => minTracked(chs, p, info, progress) },
  { id: "dehum", name: "De-hummer", group: "Restoration", params: [sel("base", "Mains frequency", [[50, "50 Hz (Europe, Asia, Africa)"], [60, "60 Hz (Americas)"]]), n("harmonics", "Harmonics", 1, 12, 5), n("q", "Narrowness (Q)", 5, 100, 30, 1), n("depth", "Depth", 6, 60, 36, 1, "dB")],
    response: (p, rate) => { const s = humSections(p, rate); return (f) => response(s, f, rate); },
    create: filters((p, info) => humSections(p, info.rate)) },
  { id: "declick", name: "Click and pop removal", group: "Restoration", params: [n("sensitivity", "Sensitivity", 1, 100, 50, 1, "%"), n("max", "Longest click", 0.1, 10, 2, 0.1, "ms")],
    whole: (chs, p, info) => chs.map((x) => { const y = x.slice(); for (const [a, b] of findClicks(y, info.rate, p.sensitivity, p.max)) bridge(y, a, b); return y; }) },
  { id: "declip", name: "Declipper", group: "Restoration", params: [n("threshold", "Clipped at (of peak)", 90, 100, 99, 0.1, "%"), n("headroom", "Then lower by", 0, 12, 3, 0.5, "dB")],
    whole: (chs, p) => {
      const g = dbToGain(-p.headroom);
      return chs.map((x) => {
        const y = x.slice();
        for (const [a, b] of findClipping(y, p.threshold / 100)) {
          if (a < 2 || b + 2 > y.length) continue;
          // Continue the slopes on either side into a parabola-like peak.
          const s0 = y[a] - y[a - 1], s1 = y[b] - y[b - 1], len = b - a;
          for (let i = a; i < b; i++) {
            const t = (i - a) / len;
            const up = y[a - 1] + s0 * (i - a + 1), down = y[b] - s1 * (b - i);
            y[i] = up * (1 - t) + down * t;
          }
        }
        for (let i = 0; i < y.length; i++) y[i] *= g;
        return y;
      });
    } },
  { id: "dc", name: "Remove DC offset", group: "Restoration", params: [], create: (p, info) => filters(() => [biquad("highpass", 5, info.rate, Math.SQRT1_2)])(p, info) },

  // Delay and echo
  { id: "delay", name: "Delay", group: "Delay and echo", params: [n("left", "Left delay", 0, 2000, 250, 1, "ms"), n("right", "Right delay", 0, 2000, 375, 1, "ms"), n("feedback", "Feedback", 0, 95, 30, 1, "%"), n("wet", "Delayed level", -40, 0, -6, 0.5, "dB")],
    tail: (p) => Math.max(p.left, p.right) / 1000 * (1 + 10 * p.feedback / 100),
    create: (p, info) => {
      const lines = Array.from({ length: info.channels }, () => delayLine(ms(2100, info.rate)));
      const d = [ms(p.left, info.rate), ms(p.right, info.rate)], fb = p.feedback / 100, wet = dbToGain(p.wet);
      return perSample((v, c) => { const y = lines[c].read(d[c % 2]); lines[c].write(v + y * fb); return v + y * wet; });
    } },
  { id: "echo", name: "Echo", group: "Delay and echo", params: [n("time", "Echo time", 20, 3000, 400, 1, "ms"), n("decay", "Each echo", -40, -1, -6, 0.5, "dB"), n("bounce", "Ping-pong", 0, 100, 0, 1, "%")],
    tail: (p) => (p.time / 1000) * Math.min(40, 60 / -p.decay),
    create: (p, info) => {
      const lines = Array.from({ length: info.channels }, () => delayLine(ms(3100, info.rate)));
      const d = ms(p.time, info.rate), g = dbToGain(p.decay), b = p.bounce / 100;
      return { process(chs) {
        for (let i = 0; i < chs[0].length; i++) {
          const ys = lines.map((l) => l.read(d));
          chs.forEach((x, c) => {
            const other = ys[(c + 1) % ys.length];
            const y = ys[c] * (1 - b) + other * b;
            lines[c].write(x[i] + y * g);
            x[i] += y * g;
          });
        }
        return chs;
      } };
    } },

  // Modulation
  { id: "chorus", name: "Chorus", group: "Modulation", params: [n("voices", "Voices", 1, 6, 3), n("rate", "Rate", 0.05, 5, 0.8, 0.05, "Hz"), n("depth", "Depth", 0.5, 20, 6, 0.5, "ms"), n("delay", "Delay", 5, 40, 18, 0.5, "ms"), n("wet", "Wet", 0, 100, 50, 1, "%")],
    create: (p, info) => {
      const lines = Array.from({ length: info.channels }, () => delayLine(ms(80, info.rate)));
      let t = 0;
      const w = p.wet / 100;
      return { process(chs) {
        for (let i = 0; i < chs[0].length; i++, t++) {
          chs.forEach((x, c) => {
            const l = lines[c];
            l.write(x[i]);
            let s = 0;
            for (let v = 0; v < p.voices; v++) s += l.read(((p.delay + p.depth * 0.5 * (1 + Math.sin(2 * Math.PI * p.rate * (t / info.rate) + v * 2.1 + c * 1.3))) / 1000) * info.rate);
            x[i] = x[i] * (1 - w * 0.5) + (s / p.voices) * w;
          });
        }
        return chs;
      } };
    } },
  { id: "flanger", name: "Flanger", group: "Modulation", params: [n("rate", "Rate", 0.05, 5, 0.3, 0.05, "Hz"), n("depth", "Depth", 0.1, 10, 3, 0.1, "ms"), n("feedback", "Feedback", -95, 95, 50, 1, "%"), n("wet", "Wet", 0, 100, 50, 1, "%")],
    create: (p, info) => {
      const lines = Array.from({ length: info.channels }, () => delayLine(ms(30, info.rate)));
      let t = 0;
      const fb = p.feedback / 100, w = p.wet / 100;
      return { process(chs) {
        for (let i = 0; i < chs[0].length; i++, t++) {
          chs.forEach((x, c) => {
            const d = 1 + ((p.depth * 0.5 * (1 + Math.sin(2 * Math.PI * p.rate * (t / info.rate) + c * 0.5))) / 1000) * info.rate;
            const y = lines[c].read(d);
            lines[c].write(x[i] + y * fb);
            x[i] = x[i] * (1 - w * 0.5) + y * w;
          });
        }
        return chs;
      } };
    } },
  { id: "phaser", name: "Phaser", group: "Modulation", params: [n("stages", "Stages", 2, 12, 6, 2), n("rate", "Rate", 0.05, 5, 0.5, 0.05, "Hz"), n("low", "Lowest", 50, 2000, 300, 10, "Hz"), n("high", "Highest", 500, 10000, 3000, 10, "Hz"), n("feedback", "Feedback", 0, 90, 40, 1, "%"), n("wet", "Wet", 0, 100, 50, 1, "%")],
    create: (p, info) => {
      const st = Array.from({ length: info.channels }, () => ({ z: new Float64Array(p.stages), fb: 0 }));
      let t = 0;
      const w = p.wet / 100;
      return { process(chs) {
        for (let i = 0; i < chs[0].length; i++, t++) {
          const lfo = 0.5 + 0.5 * Math.sin((2 * Math.PI * p.rate * t) / info.rate);
          const f = p.low * (p.high / p.low) ** lfo, tn = Math.tan((Math.PI * f) / info.rate), a = (tn - 1) / (tn + 1);
          chs.forEach((x, c) => {
            const s = st[c];
            let y = x[i] + s.fb * (p.feedback / 100);
            for (let k = 0; k < p.stages; k++) { const out = a * y + s.z[k]; s.z[k] = y - a * out; y = out; }
            s.fb = y;
            x[i] = x[i] * (1 - w * 0.5) + y * w;
          });
        }
        return chs;
      } };
    } },

  // Reverb
  { id: "reverb", name: "Studio reverb", group: "Reverb", params: [n("size", "Room size", 0, 100, 60, 1, "%"), n("damping", "High damping", 0, 100, 40, 1, "%"), n("predelay", "Pre-delay", 0, 200, 15, 1, "ms"), n("width", "Width", 0, 100, 100, 1, "%"), n("dry", "Dry", -60, 0, 0, 0.5, "dB"), n("wet", "Wet", -60, 0, -10, 0.5, "dB")],
    presets: { "Small room": { size: 30, damping: 50, predelay: 5, wet: -14 }, "Hall": { size: 85, damping: 30, predelay: 30, wet: -8 }, "Vocal plate": { size: 60, damping: 20, predelay: 10, wet: -12 } },
    tail: (p) => 0.5 + (p.size / 100) * 4,
    create: reverb },

  // Stereo
  { id: "width", name: "Stereo width", group: "Stereo", stereo: true, params: [n("width", "Width", 0, 300, 100, 1, "%")],
    presets: { Mono: { width: 0 }, Wider: { width: 150 } },
    create: (p) => ({ process([l, r]) { const w = p.width / 100; for (let i = 0; i < l.length; i++) { const m = (l[i] + r[i]) / 2, s = ((l[i] - r[i]) / 2) * w; l[i] = m + s; r[i] = m - s; } return [l, r]; } }) },
  { id: "centre", name: "Centre channel", group: "Stereo", stereo: true, params: [sel("mode", "Action", [["remove", "Remove the centre (karaoke-style)"], ["extract", "Keep only the centre"]]), n("amount", "Amount", 0, 100, 100, 1, "%")],
    create: (p) => ({ process([l, r]) {
      const a = p.amount / 100;
      for (let i = 0; i < l.length; i++) {
        const m = (l[i] + r[i]) / 2, s = (l[i] - r[i]) / 2;
        const nm = p.mode === "remove" ? m * (1 - a) : m, ns = p.mode === "extract" ? s * (1 - a) : s;
        l[i] = nm + ns; r[i] = nm - ns;
      }
      return [l, r];
    } }) },
  { id: "phase", name: "Phase shift (right channel)", group: "Stereo", stereo: true, params: [n("samples", "Delay right by", -2000, 2000, 0, 1, "samples")],
    whole: ([l, r], p) => {
      const d = Math.round(p.samples), out = new Float32Array(r.length);
      for (let i = 0; i < r.length; i++) { const j = i - d; out[i] = j >= 0 && j < r.length ? r[j] : 0; }
      return [l.slice(), out];
    } },

  // Time and pitch
  { id: "stretch", name: "Stretch and pitch", group: "Time and pitch", params: [n("tempo", "Speed", 25, 400, 100, 1, "%"), n("pitch", "Pitch", -12, 12, 0, 0.1, "semitones")],
    presets: { "Slower 80 %": { tempo: 80 }, "Faster 125 %": { tempo: 125 }, "Up a tone": { pitch: 2 }, "Down an octave": { pitch: -12 } },
    lengthChanging: true,
    whole: (chs, p, info) => {
      const s = p.tempo / 100, P = 2 ** (p.pitch / 12);
      let out = Math.abs(s / P - 1) > 1e-6 ? stretch(chs, info.rate, s / P) : chs.map((x) => x.slice());
      if (Math.abs(P - 1) > 1e-6) out = out.map((x) => resample(x, P));
      return out;
    } },
  { id: "varispeed", name: "Change speed (pitch follows)", group: "Time and pitch", lengthChanging: true, params: [n("speed", "Speed", 25, 400, 100, 0.5, "%")],
    whole: (chs, p) => chs.map((x) => resample(x, p.speed / 100)) },

  // Special
  { id: "distortion", name: "Distortion", group: "Special", params: [n("drive", "Drive", 0, 40, 12, 0.5, "dB"), sel("curve", "Curve", [["soft", "Soft (tanh)"], ["hard", "Hard clip"], ["fold", "Wave folding"]]), n("output", "Output", -30, 0, -6, 0.5, "dB")],
    create: (p) => {
      const d = dbToGain(p.drive), o = dbToGain(p.output);
      const f = p.curve === "hard" ? (v) => clamp(v, -1, 1) : p.curve === "fold" ? (v) => Math.sin(v) : Math.tanh;
      return perSample((v) => f(v * d) * o);
    } },
];

export const byId = Object.fromEntries(EFFECTS.map((e) => [e.id, e]));
export const defaults = (e) => Object.fromEntries(e.params.map((p) => [p.key, structuredClone(p.value)]));

// Noise floor by minimum statistics: the smallest smoothed power of each bin
// over the last few seconds, kept as eight sub-window minimums so each frame
// costs little.
function minTracked(chs, p, info, progress) {
  const size = 2048, half = size / 2, hopS = size / 4 / info.rate;
  const sub = Math.max(1, Math.round(p.learn / hopS / 8));
  const state = chs.map(() => ({ smooth: null, cur: new Float64Array(half + 1).fill(Infinity), mins: [], floor: new Float64Array(half + 1).fill(Infinity), count: 0 }));
  const track = (re, im, c) => {
    const s = state[c];
    if (!s.smooth) s.smooth = new Float64Array(half + 1);
    for (let k = 0; k <= half; k++) {
      const pw = re[k] * re[k] + im[k] * im[k];
      s.smooth[k] = s.count ? 0.8 * s.smooth[k] + 0.2 * pw : pw;
      if (s.smooth[k] < s.cur[k]) s.cur[k] = s.smooth[k];
    }
    if (++s.count % sub === 0 || s.count === 1) {
      s.mins.push(s.cur);
      if (s.mins.length > 8) s.mins.shift();
      s.cur = new Float64Array(half + 1).fill(Infinity);
      for (let k = 0; k <= half; k++) { let m = Infinity; for (const x of s.mins) if (x[k] < m) m = x[k]; s.floor[k] = m * 1.5; }
    }
  };
  return spectralGate(chs, info, p, (c, k) => Math.min(state[c].floor[k], state[c].cur[k] * 1.5), progress, track);
}

// Runs an effect over src (read(at, n) gives frames at selection-relative
// positions, zeros past the end). Returns the new audio for the selection.
const BLOCK = 1 << 15;
export async function render(effect, params, src, info, progress = async () => {}) {
  const p = { ...defaults(effect), ...params };
  const len = src.length;
  info = { ...info, length: len };
  if (effect.stereo && info.channels !== 2) throw new Error(effect.name + " needs a stereo file");
  if (effect.analyse) info.analysis = await effect.analyse(src.read, len, p, info);
  let out;
  if (effect.whole) {
    out = await effect.whole(src.read(0, len), p, info, progress);
  } else {
    const proc = effect.create(p, info), L = proc.latency || 0;
    out = Array.from({ length: info.channels }, () => new Float32Array(len));
    for (let at = 0; at < len + L; at += BLOCK) {
      const k = Math.min(BLOCK, len + L - at);
      const y = proc.process(src.read(at, k));
      for (let c = 0; c < info.channels; c++) {
        const from = at - L;
        const skip = Math.max(0, -from), dest = Math.max(0, from), take = Math.min(k - skip, len - dest);
        if (take > 0) out[c].set(y[c].subarray(skip, skip + take), dest);
      }
      if ((at / BLOCK) % 8 === 7) await progress(at / (len + L));
    }
  }
  const mix = (params.mix ?? 100) / 100;
  if (mix < 1 && !effect.lengthChanging) {
    for (let at = 0; at < len; at += BLOCK) {
      const k = Math.min(BLOCK, len - at), dry = src.read(at, k);
      out.forEach((y, c) => { for (let i = 0; i < k; i++) y[at + i] = y[at + i] * mix + dry[c][i] * (1 - mix); });
    }
  }
  return out;
}

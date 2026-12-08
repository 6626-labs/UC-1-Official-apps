// Signal processing building blocks. No DOM: also used by the tests in Node.

export const dbToGain = (db) => (db <= -144 ? 0 : 10 ** (db / 20));
export const gainToDb = (g) => (g <= 0 ? -Infinity : 20 * Math.log10(g));
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ---------------------------------------------------------------- FFT
const tables = new Map();
function table(n) {
  let t = tables.get(n);
  if (!t) {
    const rev = new Uint32Array(n), bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      rev[i] = r;
    }
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
    tables.set(n, (t = { rev, cos, sin }));
  }
  return t;
}

// In-place complex FFT of size n (a power of two). inverse scales by 1/n.
export function fft(re, im, inverse = false) {
  const n = re.length, { rev, cos, sin } = table(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  const sign = inverse ? -1 : 1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step], wi = sign * sin[k * step];
        const a = start + k, b = a + half;
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

export const hann = (n) => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));

// Magnitude spectrum in dB of one windowed frame, n/2 bins.
export function spectrum(samples, at, n, window, out) {
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) { const s = samples[at + i]; re[i] = (s === undefined ? 0 : s) * window[i]; }
  fft(re, im);
  out ||= new Float32Array(n / 2);
  const norm = 2 / (n / 2);
  for (let i = 0; i < n / 2; i++) out[i] = 10 * Math.log10((re[i] * re[i] + im[i] * im[i]) * norm * norm + 1e-20);
  return out;
}

// ---------------------------------------------------------------- Biquads
// Coefficients from the audio EQ cookbook (R. Bristow-Johnson).
export function biquad(type, f, rate, q = Math.SQRT1_2, gainDb = 0) {
  f = clamp(f, 1, rate * 0.4999);
  const w = (2 * Math.PI * f) / rate, cw = Math.cos(w), sw = Math.sin(w);
  const alpha = sw / (2 * q), A = 10 ** (gainDb / 40);
  let b0, b1, b2, a0, a1, a2;
  switch (type) {
    case "lowpass": b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case "highpass": b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case "bandpass": b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case "notch": b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case "allpass": b0 = 1 - alpha; b1 = -2 * cw; b2 = 1 + alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case "peak": b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A; break;
    case "lowshelf": {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 - (A - 1) * cw + s); b1 = 2 * A * (A - 1 - (A + 1) * cw); b2 = A * (A + 1 - (A - 1) * cw - s);
      a0 = A + 1 + (A - 1) * cw + s; a1 = -2 * (A - 1 + (A + 1) * cw); a2 = A + 1 + (A - 1) * cw - s; break;
    }
    case "highshelf": {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cw + s); b1 = -2 * A * (A - 1 + (A + 1) * cw); b2 = A * (A + 1 + (A - 1) * cw - s);
      a0 = A + 1 - (A - 1) * cw + s; a1 = 2 * (A - 1 - (A + 1) * cw); a2 = A + 1 - (A - 1) * cw - s; break;
    }
    default: throw new Error("unknown filter " + type);
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

// Butterworth of even order as a cascade of second-order sections.
export function butterworth(type, f, rate, order) {
  const out = [], pairs = Math.max(1, Math.round(order / 2));
  for (let k = 0; k < pairs; k++) out.push(biquad(type, f, rate, 1 / (2 * Math.sin(((2 * k + 1) * Math.PI) / (4 * pairs)))));
  return out;
}

// |H| in dB of a cascade at frequency f.
export function response(sections, f, rate) {
  const w = (2 * Math.PI * f) / rate;
  let db = 0;
  for (const [b0, b1, b2, a1, a2] of sections) {
    const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    const nr = b0 + b1 * c1 + b2 * c2, ni = -(b1 * s1 + b2 * s2);
    const dr = 1 + a1 * c1 + a2 * c2, di = -(a1 * s1 + a2 * s2);
    db += 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di) + 1e-30);
  }
  return db;
}

// A cascade of sections run over channels, keeping state between blocks.
export class Cascade {
  constructor(sections, channels) {
    this.s = sections;
    this.z = Array.from({ length: channels }, () => new Float64Array(sections.length * 2));
  }
  run(x, ch) {
    const z = this.z[ch];
    for (let k = 0; k < this.s.length; k++) {
      const [b0, b1, b2, a1, a2] = this.s[k];
      let z1 = z[2 * k], z2 = z[2 * k + 1];
      for (let i = 0; i < x.length; i++) {
        const v = x[i], y = b0 * v + z1;
        z1 = b1 * v - a1 * y + z2;
        z2 = b2 * v - a2 * y;
        x[i] = y;
      }
      z[2 * k] = z1; z[2 * k + 1] = z2;
    }
    return x;
  }
}

// ---------------------------------------------------------------- Generators
export function noise(colour, frames, amp, seed = 1) {
  let s = seed >>> 0 || 1;
  const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296 * 2 - 1; };
  const out = new Float32Array(frames);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
  for (let i = 0; i < frames; i++) {
    const w = rnd();
    let v = w;
    if (colour === "pink" || colour === "grey") {
      // Paul Kellet's refined pink filter.
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      v = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
    } else if (colour === "brown") {
      last = (last + 0.02 * w) / 1.02; v = last * 3.5;
    }
    out[i] = v * amp;
  }
  if (colour === "grey") {
    // Roughly the inverse of equal loudness: lift lows and the top.
    const c = new Cascade([biquad("lowshelf", 200, 48000, 0.7, 12), biquad("peak", 3500, 48000, 1, -8), biquad("highshelf", 10000, 48000, 0.7, 6)], 1);
    c.run(out, 0);
    let peak = 0;
    for (const v of out) peak = Math.max(peak, Math.abs(v));
    if (peak > 0) for (let i = 0; i < frames; i++) out[i] *= amp / peak;
  }
  return out;
}

export function tone({ wave = "sine", freq = 440, to = 0, amp = 0.5, log = true }, frames, rate) {
  const out = new Float32Array(frames);
  let phase = 0;
  const end = to > 0 ? to : freq;
  for (let i = 0; i < frames; i++) {
    const t = frames > 1 ? i / (frames - 1) : 0;
    const f = log && end !== freq ? freq * (end / freq) ** t : freq + (end - freq) * t;
    const p = phase - Math.floor(phase);
    let v;
    if (wave === "square") v = p < 0.5 ? 1 : -1;
    else if (wave === "sawtooth") v = 2 * p - 1;
    else if (wave === "triangle") v = 1 - 4 * Math.abs(p - 0.5);
    else v = Math.sin(2 * Math.PI * p);
    out[i] = v * amp;
    phase += f / rate;
  }
  return out;
}

const DTMF = { 1: [697, 1209], 2: [697, 1336], 3: [697, 1477], A: [697, 1633], 4: [770, 1209], 5: [770, 1336], 6: [770, 1477], B: [770, 1633],
  7: [852, 1209], 8: [852, 1336], 9: [852, 1477], C: [852, 1633], "*": [941, 1209], 0: [941, 1336], "#": [941, 1477], D: [941, 1633] };
export function dtmf(digits, toneMs, gapMs, amp, rate) {
  const keys = [...digits.toUpperCase()].filter((c) => DTMF[c]);
  if (!keys.length) throw new Error("Type digits 0–9, *, # or A–D");
  const t = Math.round((toneMs / 1000) * rate), g = Math.round((gapMs / 1000) * rate);
  const out = new Float32Array(keys.length * (t + g));
  keys.forEach((k, n) => {
    const [lo, hi] = DTMF[k], at = n * (t + g), ramp = Math.min(t / 2, rate * 0.003);
    for (let i = 0; i < t; i++) {
      const env = Math.min(1, i / ramp, (t - i) / ramp);
      out[at + i] = (amp / 2) * env * (Math.sin((2 * Math.PI * lo * i) / rate) + Math.sin((2 * Math.PI * hi * i) / rate));
    }
  });
  return out;
}

// ---------------------------------------------------------------- Fades
export function fadeCurve(shape, t) {
  t = clamp(t, 0, 1);
  if (shape === "log") return t <= 0 ? 0 : 10 ** (-3 * (1 - t)); // straight in dB, from -60 dB
  if (shape === "exp") return t * t * t;
  if (shape === "cosine") return 0.5 - 0.5 * Math.cos(Math.PI * t);
  if (shape === "equal") return Math.sin((Math.PI / 2) * t);
  return t;
}

// ---------------------------------------------------------------- Dither
// TPDF dither of ±1 LSB, with optional error-feedback noise shaping.
export class Ditherer {
  constructor(bits, mode, channels) {
    this.scale = 2 ** (bits - 1);
    this.mode = mode;
    this.err = Array.from({ length: channels }, () => new Float64Array(3));
    this.s = 0x2545f491;
  }
  rnd() { let s = this.s; s ^= s << 13; s ^= s >>> 17; s ^= s << 5; this.s = s; return (s >>> 0) / 4294967296; }
  // Returns an integer sample.
  q(v, ch) {
    const { scale } = this;
    let x = v * scale;
    const e = this.err[ch];
    if (this.mode === "shaped") x -= 1.623 * e[0] - 0.982 * e[1] + 0.109 * e[2];
    const d = this.mode === "none" ? 0 : this.rnd() - this.rnd();
    const out = clamp(Math.round(x + d), -scale, scale - 1);
    if (this.mode === "shaped") { e[2] = e[1]; e[1] = e[0]; e[0] = out - x; }
    return out;
  }
}

// ---------------------------------------------------------------- Time stretch
// WSOLA: frames of ~40 ms overlap-added at half a frame, each moved by up to
// 10 ms to line up with the natural continuation of the previous one. speed
// above 1 plays faster. Keeps pitch; meant for speech and moderate changes.
export class Stretch {
  constructor(channels, rate, speed = 1) {
    this.nch = channels;
    this.N = 2 * Math.round(rate * 0.02);
    this.H = this.N / 2;
    this.delta = Math.round(rate * 0.01);
    this.win = hann(this.N);
    this.speed = speed;
    this.reset();
  }
  reset() {
    this.buf = Array.from({ length: this.nch }, () => new Float32Array(0));
    this.base = 0; // absolute frame of buf[0]
    this.pos = 0; // ideal analysis position
    this.prev = -1;
    this.ola = Array.from({ length: this.nch }, () => new Float64Array(this.N));
  }
  push(chs) {
    for (let c = 0; c < this.nch; c++) {
      const old = this.buf[c], add = chs[Math.min(c, chs.length - 1)];
      const next = new Float32Array(old.length + add.length);
      next.set(old); next.set(add, old.length);
      this.buf[c] = next;
    }
  }
  // Produces as many output frames as the buffered input allows.
  pull(final = false) {
    const { N, H, delta, win } = this;
    const out = Array.from({ length: this.nch }, () => []);
    const end = () => this.base + this.buf[0].length;
    const at = (c, abs) => this.buf[c][abs - this.base] || 0;
    for (;;) {
      const p = Math.round(this.pos);
      if (p + delta + N + H > end() && !final) break;
      if (p >= end()) break;
      let chosen = p;
      if (this.prev >= 0) {
        const nat = this.prev + H;
        let best = -Infinity;
        const lo = Math.max(this.base, p - delta), hi = p + delta;
        for (let k = lo; k <= hi; k += 2) {
          let sum = 0;
          for (let i = 0; i < N; i += 4) {
            let a = 0, b = 0;
            for (let c = 0; c < this.nch; c++) { a += at(c, k + i); b += at(c, nat + i); }
            sum += a * b;
          }
          if (sum > best) { best = sum; chosen = k; }
        }
      }
      for (let c = 0; c < this.nch; c++) {
        const o = this.ola[c];
        for (let i = 0; i < N; i++) o[i] += at(c, chosen + i) * win[i];
        const block = o.slice(0, H);
        o.copyWithin(0, H); o.fill(0, N - H);
        out[c].push(block);
      }
      this.prev = chosen;
      this.pos += H * this.speed;
      // Drop input nobody will read again.
      const keep = Math.max(this.base, Math.min(this.prev, Math.round(this.pos) - delta) - 1);
      if (keep - this.base > 65536) {
        for (let c = 0; c < this.nch; c++) this.buf[c] = this.buf[c].slice(keep - this.base);
        this.base = keep;
      }
    }
    return out.map((blocks) => {
      const r = new Float32Array(blocks.length * H);
      blocks.forEach((b, i) => r.set(b, i * H));
      return r;
    });
  }
}

export function stretch(chs, rate, speed) {
  const s = new Stretch(chs.length, rate, speed);
  s.push(chs);
  const out = s.pull(true);
  const want = Math.round(chs[0].length / speed);
  return out.map((o) => {
    const r = new Float32Array(want);
    r.set(o.length > want ? o.subarray(0, want) : o);
    return r;
  });
}

// Windowed-sinc resampler (16 taps a side) for pitch shifting and varispeed;
// ratio above 1 shortens. Lowpasses when shortening so nothing aliases.
export function resample(x, ratio) {
  const n = Math.max(1, Math.floor(x.length / ratio)), out = new Float32Array(n);
  const taps = 16, cut = Math.min(1, 1 / ratio);
  for (let i = 0; i < n; i++) {
    const p = i * ratio, j = Math.floor(p);
    let sum = 0, norm = 0;
    for (let k = j - taps + 1; k <= j + taps; k++) {
      const t = p - k;
      const w = 0.5 + 0.5 * Math.cos((Math.PI * t) / taps);
      const s = t === 0 ? 1 : Math.sin(Math.PI * t * cut) / (Math.PI * t * cut);
      const h = s * w;
      norm += h;
      if (k >= 0 && k < x.length) sum += x[k] * h;
    }
    out[i] = sum / norm;
  }
  return out;
}

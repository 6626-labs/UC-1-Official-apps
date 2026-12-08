// Loudness after ITU-R BS.1770-4 and EBU R128 / Tech 3341-3342: K-weighting,
// 100 ms sub-blocks, gated integrated loudness, loudness range and an
// approximate 4x-oversampled true peak. No DOM.

// K-weighting coefficients for any sample rate (same derivation as libebur128).
function kWeighting(rate) {
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / rate);
  const Vh = 10 ** (G / 20), Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const shelf = [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0];
  f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan((Math.PI * f0) / rate);
  a0 = 1 + K / Q + K * K;
  const high = [1, -2, 1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0];
  return [shelf, high];
}

// 48-tap lowpass split into four phases for 4x oversampling.
const PHASES = (() => {
  const taps = 48, h = [];
  for (let n = 0; n < taps; n++) {
    const t = (n - (taps - 1) / 2) / 4;
    const s = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
    h.push(s * (0.42 - 0.5 * Math.cos((2 * Math.PI * n) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * n) / (taps - 1))));
  }
  return [0, 1, 2, 3].map((p) => h.filter((_, n) => n % 4 === p));
})();

const energyToLufs = (e) => (e <= 0 ? -Infinity : -0.691 + 10 * Math.log10(e));

export class Loudness {
  constructor(rate, channels, truePeak = true) {
    this.truePeakOn = truePeak;
    this.ring = new Array(channels).fill(0);
    this.rate = rate;
    this.nch = channels;
    this.filters = kWeighting(rate);
    this.z = Array.from({ length: channels }, () => new Float64Array(4));
    this.sub = Math.round(rate / 10);
    this.acc = 0; this.count = 0;
    this.blocks = []; // mean square of each 100 ms sub-block, channels summed
    this.samplePeak = 0;
    this.truePeak = 0;
    this.hist = Array.from({ length: channels }, () => new Float64Array(12));
  }
  push(chs) {
    const n = chs[0].length, [s, h] = this.filters;
    const weighted = new Float64Array(n);
    for (let c = 0; c < this.nch; c++) {
      const x = chs[Math.min(c, chs.length - 1)], z = this.z[c], hist = this.hist[c];
      let [z1, z2, z3, z4] = z;
      let sp = this.samplePeak, tp = this.truePeak;
      for (let i = 0; i < n; i++) {
        const v = x[i];
        const y1 = s[0] * v + z1; z1 = s[1] * v - s[3] * y1 + z2; z2 = s[2] * v - s[4] * y1;
        const y2 = h[0] * y1 + z3; z3 = h[1] * y1 - h[3] * y2 + z4; z4 = h[2] * y1 - h[4] * y2;
        weighted[i] += y2 * y2;
        const a = v < 0 ? -v : v;
        if (a > sp) sp = a;
        // hist is a ring of the last 12 samples; each phase has unity gain.
        const at = (this.ring[c] = (this.ring[c] + 1) % 12);
        hist[at] = v;
        if (this.truePeakOn) for (let p = 0; p < 4; p++) {
          const ph = PHASES[p];
          let o = 0;
          for (let k = 0; k < 12; k++) o += ph[k] * hist[(at - k + 12) % 12];
          if (o > tp) tp = o; else if (-o > tp) tp = -o;
        }
      }
      z[0] = z1; z[1] = z2; z[2] = z3; z[3] = z4;
      this.samplePeak = sp; this.truePeak = Math.max(tp, sp);
    }
    for (let i = 0; i < n; i++) {
      this.acc += weighted[i];
      if (++this.count === this.sub) { this.blocks.push(this.acc / this.sub); this.acc = 0; this.count = 0; }
    }
  }
  windowed(size) {
    const out = [], b = this.blocks;
    let sum = 0;
    for (let i = 0; i < b.length; i++) {
      sum += b[i];
      if (i >= size) sum -= b[i - size];
      if (i >= size - 1) out.push(sum / size);
    }
    return out;
  }
  momentary() { return energyToLufs(this.recent(4)); }
  shortTerm() { return energyToLufs(this.recent(30)); }
  recent(n) {
    const b = this.blocks;
    if (b.length < n) return 0;
    let s = 0;
    for (let i = b.length - n; i < b.length; i++) s += b[i];
    return s / n;
  }
  integrated() {
    const m = this.windowed(4).filter((e) => energyToLufs(e) > -70);
    if (!m.length) return -Infinity;
    const rel = energyToLufs(m.reduce((a, b) => a + b, 0) / m.length) - 10;
    const g = m.filter((e) => energyToLufs(e) > rel);
    return g.length ? energyToLufs(g.reduce((a, b) => a + b, 0) / g.length) : -Infinity;
  }
  range() {
    const st = this.windowed(30).filter((e) => energyToLufs(e) > -70);
    if (st.length < 2) return 0;
    const rel = energyToLufs(st.reduce((a, b) => a + b, 0) / st.length) - 20;
    const g = st.map(energyToLufs).filter((l) => l > rel).sort((a, b) => a - b);
    if (g.length < 2) return 0;
    const pick = (p) => g[Math.min(g.length - 1, Math.round(p * (g.length - 1)))];
    return pick(0.95) - pick(0.1);
  }
  maxMomentary() { return Math.max(-Infinity, ...this.windowed(4).map(energyToLufs)); }
  maxShortTerm() { return Math.max(-Infinity, ...this.windowed(30).map(energyToLufs)); }
  history() { return this.windowed(30).map(energyToLufs); }
  result() {
    const db = (v) => (v > 0 ? 20 * Math.log10(v) : -Infinity);
    return { integrated: this.integrated(), range: this.range(), momentary: this.maxMomentary(), shortTerm: this.maxShortTerm(), truePeak: db(this.truePeak), samplePeak: db(this.samplePeak) };
  }
}

export const TARGETS = [
  { name: "EBU R128 broadcast", lufs: -23, peak: -1 },
  { name: "ATSC A/85 (US TV)", lufs: -24, peak: -2 },
  { name: "Podcast, stereo", lufs: -16, peak: -1 },
  { name: "Podcast, mono", lufs: -19, peak: -1 },
  { name: "Music streaming", lufs: -14, peak: -1 },
  { name: "Audiobook (ACX-style RMS)", lufs: -20, peak: -3 },
];

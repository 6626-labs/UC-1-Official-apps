// The audio of a project is an edit list: segments that each point into a
// source (an imported original, a stretch of audio rendered by an edit or an
// effect, or the built-in silence source "0"). Sources never change, so undo
// only has to keep old lists. No DOM.

export const SILENCE = "0";
const PEAK = 256; // frames per level-0 peak
const FAN = 8; // each further level covers 8 of the one below

export class Source {
  constructor(id, data, info = {}) {
    this.id = id;
    this.data = data; // Float32Array per channel
    this.frames = data[0].length;
    this.info = info; // stored description: kind, name, parts, sha256…
    this.peaks = null;
  }
  // min/max pyramids per channel, built on first use.
  levels() {
    if (this.peaks) return this.peaks;
    this.peaks = this.data.map((x) => {
      const out = [];
      let n = Math.ceil(x.length / PEAK);
      let min = new Float32Array(n), max = new Float32Array(n);
      for (let b = 0; b < n; b++) {
        let lo = Infinity, hi = -Infinity;
        const end = Math.min(x.length, (b + 1) * PEAK);
        for (let i = b * PEAK; i < end; i++) { const v = x[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
        min[b] = lo; max[b] = hi;
      }
      out.push({ size: PEAK, min, max });
      while (n > 1) {
        const m = Math.ceil(n / FAN), nmin = new Float32Array(m), nmax = new Float32Array(m);
        for (let b = 0; b < m; b++) {
          let lo = Infinity, hi = -Infinity;
          for (let i = b * FAN; i < Math.min(n, (b + 1) * FAN); i++) { if (min[i] < lo) lo = min[i]; if (max[i] > hi) hi = max[i]; }
          nmin[b] = lo; nmax[b] = hi;
        }
        out.push({ size: out[out.length - 1].size * FAN, min: nmin, max: nmax });
        min = nmin; max = nmax; n = m;
      }
      return out;
    });
    return this.peaks;
  }
  // Min and max of channel ch over [a, b) in source frames.
  range(ch, a, b, into) {
    const x = this.data[Math.min(ch, this.data.length - 1)];
    if (b - a < PEAK * 2) {
      for (let i = a; i < b; i++) { const v = x[i]; if (v < into[0]) into[0] = v; if (v > into[1]) into[1] = v; }
      return;
    }
    const lv = this.levels()[Math.min(ch, this.data.length - 1)];
    let l = 0;
    while (l + 1 < lv.length && lv[l + 1].size * 2 <= b - a) l++;
    const { size, min, max } = lv[l];
    const first = Math.ceil(a / size), last = Math.floor(b / size);
    for (let i = a; i < Math.min(b, first * size); i++) { const v = x[i]; if (v < into[0]) into[0] = v; if (v > into[1]) into[1] = v; }
    for (let k = first; k < last; k++) { if (min[k] < into[0]) into[0] = min[k]; if (max[k] > into[1]) into[1] = max[k]; }
    for (let i = Math.max(a, last * size); i < b; i++) { const v = x[i]; if (v < into[0]) into[0] = v; if (v > into[1]) into[1] = v; }
  }
}

// A segment is { s: source id, o: offset in the source, n: frames }.
export const length = (list) => list.reduce((t, g) => t + g.n, 0);

function merge(list) {
  const out = [];
  for (const g of list) {
    if (g.n <= 0) continue;
    const last = out[out.length - 1];
    if (last && last.s === g.s && (g.s === SILENCE || last.o + last.n === g.o)) out[out.length - 1] = { s: last.s, o: last.o, n: last.n + g.n };
    else out.push(g);
  }
  return out;
}

// The segments covering [a, b).
export function slice(list, a, b) {
  const out = [];
  let t = 0;
  for (const g of list) {
    const end = t + g.n;
    if (end > a && t < b) {
      const from = Math.max(a, t), to = Math.min(b, end);
      out.push({ s: g.s, o: g.o + (from - t), n: to - from });
    }
    t = end;
    if (t >= b) break;
  }
  return out;
}

// Replaces [a, b) with the segments in insert.
export function splice(list, a, b, insert = []) {
  const total = length(list);
  return merge([...slice(list, 0, a), ...insert, ...slice(list, b, total)]);
}

export const silence = (n) => ({ s: SILENCE, o: 0, n });

export class Audio {
  constructor(rate, channels) {
    this.rate = rate;
    this.channels = channels;
    this.sources = new Map();
    this.list = [];
    this.starts = [0];
    this.total = 0;
  }
  add(source) { this.sources.set(source.id, source); return source; }
  set(list) {
    this.list = list;
    this.starts = [];
    let t = 0;
    for (const g of list) { this.starts.push(t); t += g.n; }
    this.total = t;
  }
  get length() { return this.total; }
  // Index of the segment holding frame t.
  find(t) {
    let lo = 0, hi = this.list.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= t) lo = mid; else hi = mid - 1;
    }
    return lo;
  }
  // Copies [start, start + n) into new arrays (zeros past the end).
  read(start, n, chs = null) {
    const out = chs || Array.from({ length: this.channels }, () => new Float32Array(n));
    if (!this.list.length || n <= 0) return out;
    let i = this.find(Math.max(0, start)), at = 0;
    if (start < 0) at = Math.min(n, -start);
    while (at < n && i < this.list.length) {
      const g = this.list[i], t0 = this.starts[i];
      const from = Math.max(start + at, t0) - t0, take = Math.min(g.n - from, n - at);
      if (take > 0 && g.s !== SILENCE) {
        const src = this.sources.get(g.s);
        for (let c = 0; c < this.channels; c++) {
          const x = src.data[Math.min(c, src.data.length - 1)];
          out[c].set(x.subarray(g.o + from, g.o + from + take), at);
        }
      }
      if (take > 0) at += take;
      i++;
    }
    return out;
  }
  // Min/max per pixel column for channel ch: columns of spp frames from start.
  columns(ch, start, spp, count) {
    const min = new Float32Array(count), max = new Float32Array(count);
    const into = [0, 0];
    let i = this.find(Math.max(0, Math.floor(start)));
    for (let x = 0; x < count; x++) {
      const a = Math.floor(start + x * spp), b = Math.max(a + 1, Math.floor(start + (x + 1) * spp));
      into[0] = Infinity; into[1] = -Infinity;
      if (a >= this.total || b <= 0) { min[x] = max[x] = NaN; continue; }
      while (i > 0 && this.starts[i] > a) i--;
      while (i + 1 < this.list.length && this.starts[i + 1] <= a) i++;
      for (let k = i; k < this.list.length && this.starts[k] < b; k++) {
        const g = this.list[k], t0 = this.starts[k];
        const from = Math.max(a, t0) - t0, to = Math.min(b, t0 + g.n) - t0;
        if (to <= from) continue;
        if (g.s === SILENCE) { if (0 < into[0]) into[0] = 0; if (0 > into[1]) into[1] = 0; }
        else this.sources.get(g.s).range(ch, g.o + from, g.o + to, into);
      }
      min[x] = into[0]; max[x] = into[1];
    }
    return { min, max };
  }
  // Ids of the sources the list uses.
  used(list = this.list) {
    return new Set(list.filter((g) => g.s !== SILENCE).map((g) => g.s));
  }
}

// Snaps t to the nearest zero crossing within reach frames (first channel
// that has one).
export function zeroCrossing(audio, t, reach = 2048) {
  const from = Math.max(0, t - reach), n = Math.min(audio.length, t + reach) - from;
  if (n < 2) return t;
  const chs = audio.read(from, n);
  let best = t, dist = Infinity;
  for (let i = 1; i < n; i++) {
    let cross = true;
    for (const x of chs) if (!((x[i - 1] <= 0 && x[i] >= 0) || (x[i - 1] >= 0 && x[i] <= 0))) cross = false;
    if (cross && Math.abs(from + i - t) < dist) { dist = Math.abs(from + i - t); best = from + i; }
  }
  return best;
}

// Streaming SHA-256 in the browser: crypto.subtle is missing over plain HTTP
// and cannot hash a file in pieces. Tested against Node's implementation.
const primes = [];
for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p)) primes.push(n);
const frac = (x) => ((x - Math.floor(x)) * 2 ** 32) >>> 0;
const K = primes.map((p) => frac(Math.cbrt(p)));
const rot = (x, n) => (x >>> n) | (x << (32 - n));

export class Sha256 {
  h = Uint32Array.from(primes.slice(0, 8), (p) => frac(Math.sqrt(p)));
  block = new Uint8Array(64);
  w = new Uint32Array(64);
  used = 0;
  length = 0;

  update(data) {
    this.length += data.length;
    for (let i = 0; i < data.length; ) {
      const n = Math.min(64 - this.used, data.length - i);
      this.block.set(data.subarray(i, i + n), this.used);
      this.used += n;
      i += n;
      if (this.used === 64) this.compress();
    }
    return this;
  }

  compress() {
    const w = this.w, view = new DataView(this.block.buffer);
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(i * 4);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      w[i] = (rot(x, 7) ^ rot(x, 18) ^ (x >>> 3)) + w[i - 16] + (rot(y, 17) ^ rot(y, 19) ^ (y >>> 10)) + w[i - 7];
    }
    let [a, b, c, d, e, f, g, h] = this.h;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((v, i) => (this.h[i] += v));
    this.used = 0;
  }

  // Finishes the hash; the object cannot be updated afterwards.
  hex() {
    const bits = this.length * 8;
    const pad = new Uint8Array(((this.used < 56 ? 56 : 120) - this.used) + 8);
    pad[0] = 0x80;
    const view = new DataView(pad.buffer);
    view.setUint32(pad.length - 8, Math.floor(bits / 2 ** 32));
    view.setUint32(pad.length - 4, bits >>> 0);
    this.update(pad);
    return [...this.h].map((x) => x.toString(16).padStart(8, "0")).join("");
  }
}

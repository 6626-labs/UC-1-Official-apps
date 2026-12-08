// Audio file formats the browser cannot read or write itself, metadata, ZIP
// and SHA-256. No DOM: also used by the tests in Node.
import { Ditherer } from "./dsp.js";

class Writer {
  constructor() { this.chunks = []; this.length = 0; }
  bytes(b) { this.chunks.push(b); this.length += b.length; return this; }
  text(s) { return this.bytes(new TextEncoder().encode(s)); }
  latin(s) { return this.bytes(Uint8Array.from(s, (c) => c.charCodeAt(0) & 255)); }
  u8(v) { return this.bytes(Uint8Array.of(v)); }
  le16(v) { return this.bytes(Uint8Array.of(v, v >> 8)); }
  le32(v) { return this.bytes(Uint8Array.of(v, v >> 8, v >> 16, v >>> 24)); }
  be16(v) { return this.bytes(Uint8Array.of(v >> 8, v)); }
  be32(v) { return this.bytes(Uint8Array.of(v >>> 24, v >> 16, v >> 8, v)); }
  blob(type) { return new Blob(this.chunks, { type }); }
  done() {
    const out = new Uint8Array(this.length);
    let at = 0;
    for (const c of this.chunks) { out.set(c, at); at += c.length; }
    return out;
  }
}

const ascii = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n));
const cstr = (b, at, n) => { let s = ""; for (let i = at; i < at + n && b[i]; i++) s += String.fromCharCode(b[i]); return s.trim(); };
const utf8 = (b) => new TextDecoder().decode(b).replace(/\0+$/, "").trim();

// ---------------------------------------------------------------- PCM
// Decode interleaved PCM to planar float. enc: u8, s16, s24, s32, f32, f64.
export function pcmToFloat(bytes, enc, channels, little = true) {
  const size = { u8: 1, s8: 1, s16: 2, s24: 3, s32: 4, f32: 4, f64: 8 }[enc];
  const frames = Math.floor(bytes.length / (size * channels));
  const out = Array.from({ length: channels }, () => new Float32Array(frames));
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++, at += size) {
      let s;
      switch (enc) {
        case "u8": s = (bytes[at] - 128) / 128; break;
        case "s8": s = v.getInt8(at) / 128; break;
        case "s16": s = v.getInt16(at, little) / 32768; break;
        case "s24": {
          const b0 = bytes[at], b1 = bytes[at + 1], b2 = bytes[at + 2];
          const n = little ? b0 | (b1 << 8) | (b2 << 16) : b2 | (b1 << 8) | (b0 << 16);
          s = ((n << 8) >> 8) / 8388608; break;
        }
        case "s32": s = v.getInt32(at, little) / 2147483648; break;
        case "f32": s = v.getFloat32(at, little); break;
        default: s = v.getFloat64(at, little);
      }
      out[c][i] = s;
    }
  }
  return out;
}

// ---------------------------------------------------------------- WAV
const INFO = { INAM: "title", IART: "artist", IPRD: "album", ICRD: "date", IGNR: "genre", ICMT: "comment", ITRK: "track", ICOP: "copyright", IENG: "engineer", ISFT: "software" };

export function readWav(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WAVE") throw new Error("Not a WAV file");
  let fmt = null, data = null;
  const meta = {}, chunks = [];
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = ascii(bytes, at, 4);
    let size = v.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "data" && body + size > bytes.length) size = bytes.length - body; // streamed files
    chunks.push(id.trim());
    if (id === "fmt ") {
      let tag = v.getUint16(body, true);
      if (tag === 0xfffe && size >= 26) tag = v.getUint16(body + 24, true);
      fmt = { tag, channels: v.getUint16(body + 2, true), rate: v.getUint32(body + 4, true), bits: v.getUint16(body + 14, true), align: v.getUint16(body + 12, true) };
    } else if (id === "data") data = bytes.subarray(body, body + size);
    else if (id === "LIST" && ascii(bytes, body, 4) === "INFO") {
      for (let p = body + 4; p + 8 <= body + size;) {
        const key = ascii(bytes, p, 4), n = v.getUint32(p + 4, true);
        if (INFO[key]) meta[INFO[key]] = utf8(bytes.subarray(p + 8, p + 8 + n));
        p += 8 + n + (n & 1);
      }
    } else if (id === "bext" && size >= 348) {
      meta.description ||= cstr(bytes, body, 256);
      meta.originator = cstr(bytes, body + 256, 32);
      meta.originatorRef = cstr(bytes, body + 288, 32);
      meta.originationDate = cstr(bytes, body + 320, 10);
      meta.originationTime = cstr(bytes, body + 330, 8);
      meta.timeReference = String(v.getUint32(body + 338, true) + v.getUint32(body + 342, true) * 2 ** 32);
    } else if (id === "iXML") meta.ixml = utf8(bytes.subarray(body, body + size));
    else if (id === "cart") meta.cart = "present (kept only in the original)";
    at = body + size + (size & 1);
  }
  if (!fmt || !data) throw new Error("This WAV file has no audio");
  const enc = fmt.tag === 3 ? (fmt.bits === 64 ? "f64" : "f32") : fmt.tag === 1 ? { 8: "u8", 16: "s16", 24: "s24", 32: "s32" }[fmt.bits] : null;
  if (!enc) throw new Error(`WAV encoding ${fmt.tag}/${fmt.bits}-bit is not supported`);
  return { rate: fmt.rate, data: pcmToFloat(data, enc, fmt.channels), meta, format: `WAV ${fmt.tag === 3 ? fmt.bits + "-bit float" : fmt.bits + "-bit"}`, bits: fmt.bits, chunks };
}

// Interleaves planar float to integer or float PCM bytes.
function encodePcm(chs, bits, float, little, dither) {
  const n = chs[0].length, nch = chs.length, size = bits / 8;
  const out = new Uint8Array(n * nch * size);
  const v = new DataView(out.buffer);
  const d = float ? null : new Ditherer(bits, dither || "none", nch);
  let at = 0;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nch; c++, at += size) {
      const s = chs[c][i];
      if (float) { if (bits === 64) v.setFloat64(at, s, little); else v.setFloat32(at, s, little); continue; }
      const q = d.q(s, c);
      if (bits === 8) out[at] = little ? q + 128 : q & 255; // WAV 8-bit is unsigned, AIFF signed
      else if (bits === 16) v.setInt16(at, q, little);
      else if (bits === 24) {
        if (little) { out[at] = q; out[at + 1] = q >> 8; out[at + 2] = q >> 16; } else { out[at] = q >> 16; out[at + 1] = q >> 8; out[at + 2] = q; }
      } else v.setInt32(at, q, little);
    }
  }
  return out;
}

export function writeWav(chs, rate, { bits = 24, float = false, dither = "tpdf", meta = null } = {}) {
  const nch = chs.length, size = bits / 8;
  const dataLen = chs[0].length * nch * size;
  if (dataLen > 0xffffffff - 1000) throw new Error("WAV files are limited to 4 GB; export a shorter range or use FLAC");
  const w = new Writer();
  const info = new Writer();
  if (meta) {
    for (const [key, name] of Object.entries(INFO)) {
      const value = meta[name];
      if (!value) continue;
      const b = new TextEncoder().encode(value + "\0");
      info.latin(key).le32(b.length).bytes(b);
      if (b.length & 1) info.u8(0);
    }
  }
  const infoBytes = info.length ? info.done() : null;
  const bext = meta && (meta.description || meta.originator) ? writeBext(meta) : null;
  const fmtSize = 16;
  const total = 4 + 8 + fmtSize + (infoBytes ? 12 + infoBytes.length : 0) + (bext ? 8 + bext.length : 0) + 8 + dataLen + (dataLen & 1);
  w.latin("RIFF").le32(total).latin("WAVE");
  w.latin("fmt ").le32(fmtSize).le16(float ? 3 : 1).le16(nch).le32(rate).le32(rate * nch * size).le16(nch * size).le16(bits);
  if (bext) w.latin("bext").le32(bext.length).bytes(bext);
  if (infoBytes) w.latin("LIST").le32(4 + infoBytes.length).latin("INFO").bytes(infoBytes);
  w.latin("data").le32(dataLen);
  // Encode in slices so a long file does not need one huge array.
  const step = 1 << 18;
  for (let at = 0; at < chs[0].length; at += step) w.bytes(encodePcm(chs.map((c) => c.subarray(at, at + step)), bits, float, true, dither));
  if (dataLen & 1) w.u8(0);
  return w.blob("audio/wav");
}

function writeBext(meta) {
  const b = new Uint8Array(602);
  const put = (s, at, n) => { for (let i = 0; i < Math.min(n, (s || "").length); i++) b[at + i] = s.charCodeAt(i) & 255; };
  put(meta.description, 0, 256); put(meta.originator, 256, 32); put(meta.originatorRef, 288, 32);
  put(meta.originationDate, 320, 10); put(meta.originationTime, 330, 8);
  const ref = +meta.timeReference || 0;
  new DataView(b.buffer).setUint32(338, ref % 2 ** 32, true);
  new DataView(b.buffer).setUint32(342, Math.floor(ref / 2 ** 32), true);
  new DataView(b.buffer).setUint16(346, 1, true); // version
  return b;
}

// ---------------------------------------------------------------- AIFF
function readExtended(v, at) {
  const exp = v.getUint16(at) & 0x7fff, hi = v.getUint32(at + 2), lo = v.getUint32(at + 6);
  if (!exp && !hi && !lo) return 0;
  return (hi * 2 ** 32 + lo) * 2 ** (exp - 16383 - 63);
}
function writeExtended(rate) {
  const out = new Uint8Array(10);
  let exp = Math.floor(Math.log2(rate));
  const mant = rate / 2 ** exp; // 1 <= mant < 2
  const hi = Math.floor(mant * 2 ** 31), lo = Math.round((mant * 2 ** 31 - hi) * 2 ** 32);
  exp += 16383;
  const v = new DataView(out.buffer);
  v.setUint16(0, exp); v.setUint32(2, hi); v.setUint32(6, lo);
  return out;
}

export function readAiff(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const form = ascii(bytes, 8, 4);
  if (ascii(bytes, 0, 4) !== "FORM" || (form !== "AIFF" && form !== "AIFC")) throw new Error("Not an AIFF file");
  let comm = null, data = null;
  const meta = {};
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = ascii(bytes, at, 4), size = v.getUint32(at + 4), body = at + 8;
    if (id === "COMM") {
      comm = { channels: v.getUint16(body), bits: v.getUint16(body + 6), rate: readExtended(v, body + 8), comp: form === "AIFC" ? ascii(bytes, body + 18, 4) : "NONE" };
    } else if (id === "SSND") {
      const offset = v.getUint32(body);
      data = bytes.subarray(body + 8 + offset, Math.min(bytes.length, body + size));
    } else if (id === "NAME") meta.title = utf8(bytes.subarray(body, body + size));
    else if (id === "AUTH") meta.artist = utf8(bytes.subarray(body, body + size));
    else if (id === "ANNO") meta.comment = utf8(bytes.subarray(body, body + size));
    else if (id === "(c) ") meta.copyright = utf8(bytes.subarray(body, body + size));
    at = body + size + (size & 1);
  }
  if (!comm || !data) throw new Error("This AIFF file has no audio");
  const c = comm.comp.toLowerCase();
  let enc, little = false;
  if (c === "none" || c === "twos" || c === "sowt") { enc = comm.bits <= 8 ? "s8" : comm.bits <= 16 ? "s16" : comm.bits <= 24 ? "s24" : "s32"; little = c === "sowt"; }
  else if (c === "fl32") enc = "f32";
  else if (c === "fl64") enc = "f64";
  else throw new Error(`AIFF compression ${comm.comp} is not supported`);
  return { rate: Math.round(comm.rate), data: pcmToFloat(data, enc, comm.channels, little), meta, format: `AIFF ${comm.bits}-bit`, bits: comm.bits };
}

export function writeAiff(chs, rate, { bits = 24, dither = "tpdf", meta = null } = {}) {
  const nch = chs.length, frames = chs[0].length, size = bits / 8;
  const dataLen = frames * nch * size;
  const text = [];
  if (meta) for (const [id, key] of [["NAME", "title"], ["AUTH", "artist"], ["ANNO", "comment"], ["(c) ", "copyright"]]) if (meta[key]) text.push([id, new TextEncoder().encode(meta[key])]);
  const textLen = text.reduce((n, [, b]) => n + 8 + b.length + (b.length & 1), 0);
  const w = new Writer();
  w.latin("FORM").be32(4 + 26 + textLen + 16 + dataLen + (dataLen & 1)).latin("AIFF");
  w.latin("COMM").be32(18).be16(nch).be32(frames).be16(bits).bytes(writeExtended(rate));
  for (const [id, b] of text) { w.latin(id).be32(b.length).bytes(b); if (b.length & 1) w.u8(0); }
  w.latin("SSND").be32(8 + dataLen).be32(0).be32(0);
  const step = 1 << 18;
  for (let at = 0; at < frames; at += step) w.bytes(encodePcm(chs.map((c) => c.subarray(at, at + step)), bits, false, false, dither));
  if (dataLen & 1) w.u8(0);
  return w.blob("audio/aiff");
}

// ---------------------------------------------------------------- FLAC
class Bits {
  constructor(cap = 1 << 16) { this.buf = new Uint8Array(cap); this.pos = 0; this.acc = 0; this.n = 0; }
  push(byte) {
    if (this.pos >= this.buf.length) { const b = new Uint8Array(this.buf.length * 2); b.set(this.buf); this.buf = b; }
    this.buf[this.pos++] = byte;
  }
  // value is non-negative and below 2^bits; bits <= 32. The accumulator
  // never holds more than 31 bits.
  write(value, bits) {
    if (bits > 24) { this.write(Math.floor(value / 16777216), bits - 24); value &= 0xffffff; bits = 24; }
    this.acc = (this.acc << bits) | value;
    this.n += bits;
    while (this.n >= 8) { this.n -= 8; this.push((this.acc >>> this.n) & 255); }
    this.acc &= (1 << this.n) - 1;
  }
  signed(v, bits) { this.write(v < 0 ? v + 2 ** bits : v, bits); }
  unary(q) { // q zeros then a one
    while (q >= 24) { this.write(0, 24); q -= 24; }
    this.write(1, q + 1);
  }
  align() { if (this.n) this.write(0, 8 - this.n); }
  bytes() { return this.buf.subarray(0, this.pos); }
}

const CRC8 = Uint8Array.from({ length: 256 }, (_, i) => { let c = i; for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 255 : (c << 1) & 255; return c; });
const CRC16 = Uint16Array.from({ length: 256 }, (_, i) => { let c = i << 8; for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x8005) & 0xffff : (c << 1) & 0xffff; return c; });
const crc8 = (b) => { let c = 0; for (const x of b) c = CRC8[c ^ x]; return c; };
const crc16 = (b) => { let c = 0; for (const x of b) c = ((c << 8) & 0xffff) ^ CRC16[(c >> 8) ^ x]; return c; };

function utf8Number(n) {
  if (n < 0x80) return [n];
  const limits = [0x800, 0x10000, 0x200000, 0x4000000, 0x80000000];
  const count = limits.findIndex((l) => n < l) + 1; // continuation bytes
  const out = [];
  for (let i = 0; i < count; i++) { out.unshift(0x80 | (n & 0x3f)); n = Math.floor(n / 64); }
  out.unshift(((0xff00 >> (count + 1)) & 0xff) | n);
  return out;
}

// Residual coding: Rice, choosing the parameter per partition from the
// mean (estimated cost: n(k+1) + sum(u) / 2^k).
function riceParam(sum, n) {
  const mean = sum / Math.max(1, n);
  return Math.min(30, mean > 1 ? Math.floor(Math.log2(mean)) : 0);
}
const riceCost = (sum, n, k) => n * (k + 1) + sum / 2 ** k;
function writeResidual(bw, res, order, n) {
  const u = new Float64Array(n);
  for (let i = order; i < n; i++) u[i] = res[i] >= 0 ? res[i] * 2 : -res[i] * 2 - 1;
  // Sums for the finest usable partitioning, merged for coarser ones.
  let max = 0;
  while (max < 8 && n % (1 << (max + 1)) === 0 && n / (1 << (max + 1)) > order) max++;
  let sums = new Float64Array(1 << max);
  const fine = n >> max;
  for (let p = 0; p < sums.length; p++) { let s = 0; for (let i = Math.max(order, p * fine); i < (p + 1) * fine; i++) s += u[i]; sums[p] = s; }
  let choice = null;
  for (let po = max; po >= 0; po--) {
    const parts = 1 << po, size = n / parts, ks = [];
    let bits = 0;
    for (let p = 0; p < parts; p++) {
      const count = size - (p === 0 ? order : 0), k = riceParam(sums[p], count);
      ks.push(k); bits += riceCost(sums[p], count, k) + 4;
    }
    if (!choice || bits < choice.bits) choice = { po, ks, bits };
    if (po) { const next = new Float64Array(parts / 2); for (let p = 0; p < parts / 2; p++) next[p] = sums[2 * p] + sums[2 * p + 1]; sums = next; }
  }
  const escape = choice.ks.some((k) => k > 14);
  bw.write(escape ? 1 : 0, 2);
  bw.write(choice.po, 4);
  const parts = 1 << choice.po, size = n / parts;
  for (let p = 0; p < parts; p++) {
    const k = choice.ks[p], div = 2 ** k;
    bw.write(k, escape ? 5 : 4);
    for (let i = p === 0 ? order : p * size; i < (p + 1) * size; i++) {
      const q = Math.floor(u[i] / div);
      bw.unary(q);
      if (k) bw.write(u[i] - q * div, k);
    }
  }
}

const FIXED = [
  (x, i) => x[i],
  (x, i) => x[i] - x[i - 1],
  (x, i) => x[i] - 2 * x[i - 1] + x[i - 2],
  (x, i) => x[i] - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3],
  (x, i) => x[i] - 4 * x[i - 1] + 6 * x[i - 2] - 4 * x[i - 3] + x[i - 4],
];

function writeSubframe(bw, x, bps) {
  const n = x.length;
  let constant = true;
  for (let i = 1; i < n; i++) if (x[i] !== x[0]) { constant = false; break; }
  if (constant) { bw.write(0, 8); bw.signed(x[0], bps); return; }
  let best = -1, bestSum = Infinity;
  for (let o = 0; o <= 4 && o < n; o++) {
    let s = 0;
    for (let i = o; i < n; i++) s += Math.abs(FIXED[o](x, i));
    if (s < bestSum) { bestSum = s; best = o; }
  }
  const res = new Float64Array(n);
  for (let i = best; i < n; i++) res[i] = FIXED[best](x, i);
  bw.write(0x10 | (best << 1), 8); // SUBFRAME_FIXED, no wasted bits
  for (let i = 0; i < best; i++) bw.signed(x[i], bps);
  writeResidual(bw, res, best, n);
}

export function writeFlac(chs, rate, { bits = 16, dither = "tpdf", meta = null } = {}) {
  if (bits !== 16 && bits !== 24) throw new Error("FLAC export is 16 or 24-bit");
  const nch = chs.length, frames = chs[0].length, block = 4096;
  const d = new Ditherer(bits, dither, nch);
  const w = new Writer();
  w.latin("fLaC");
  // STREAMINFO (MD5 left zero: allowed, means "not computed").
  const si = new Bits(64);
  si.write(block, 16); si.write(block, 16); si.write(0, 24); si.write(0, 24);
  si.write(rate, 20); si.write(nch - 1, 3); si.write(bits - 1, 5);
  si.write(Math.floor(frames / 2 ** 32), 4); si.write(frames % 2 ** 32, 32);
  for (let i = 0; i < 16; i++) si.write(0, 8);
  const tags = Object.entries(meta || {}).filter(([k, v]) => v && VORBIS[k]).map(([k, v]) => `${VORBIS[k]}=${v}`);
  w.u8(tags.length ? 0 : 0x80).bytes(Uint8Array.of(0, 0, 34)).bytes(si.bytes());
  if (tags.length) {
    const vc = new Writer(), vendor = new TextEncoder().encode("UC-1 Audio Editor");
    vc.le32(vendor.length).bytes(vendor).le32(tags.length);
    for (const t of tags) { const b = new TextEncoder().encode(t); vc.le32(b.length).bytes(b); }
    const body = vc.done();
    w.u8(0x84).bytes(Uint8Array.of(body.length >> 16, body.length >> 8, body.length)).bytes(body);
  }
  const rateCode = { 88200: 1, 176400: 2, 192000: 3, 8000: 4, 16000: 5, 22050: 6, 24000: 7, 32000: 8, 44100: 9, 48000: 10, 96000: 11 }[rate];
  const ints = Array.from({ length: nch }, () => new Int32Array(block));
  for (let at = 0, index = 0; at < frames; at += block, index++) {
    const n = Math.min(block, frames - at);
    for (let c = 0; c < nch; c++) for (let i = 0; i < n; i++) ints[c][i] = d.q(chs[c][at + i], c);
    const bw = new Bits(n * nch * 4 + 64);
    bw.write(0x3ffe, 14); bw.write(0, 1); bw.write(0, 1);
    const sizeCode = n === block ? 12 : 7; // 4096 = 2^12 -> code 12; else 16-bit n-1 at end
    bw.write(sizeCode, 4);
    bw.write(rateCode ?? (rate % 10 === 0 && rate / 10 < 65536 ? 14 : rate < 65536 ? 13 : 12), 4);
    // Stereo: choose between independent and mid/side by a quick estimate.
    let assign = nch - 1, data = ints.map((x) => x.subarray(0, n)), sbits = data.map(() => bits);
    if (nch === 2) {
      const l = data[0], r = data[1], side = new Int32Array(n), mid = new Int32Array(n);
      for (let i = 0; i < n; i++) { side[i] = l[i] - r[i]; mid[i] = (l[i] + r[i]) >> 1; }
      const cost = (x) => { let s = 0; for (let i = 2; i < x.length; i++) s += Math.abs(x[i] - 2 * x[i - 1] + x[i - 2]); return s; };
      const cl = cost(l), cr = cost(r), cs = cost(side), cm = cost(mid);
      const options = [[1, cl + cr, [l, r], [bits, bits]], [8, cl + cs, [l, side], [bits, bits + 1]], [9, cs + cr, [side, r], [bits + 1, bits]], [10, cm + cs, [mid, side], [bits, bits + 1]]];
      options.sort((a, b) => a[1] - b[1]);
      [assign, , data, sbits] = options[0];
    }
    bw.write(assign, 4);
    bw.write(bits === 16 ? 4 : 6, 3); bw.write(0, 1);
    for (const b of utf8Number(index)) bw.write(b, 8);
    if (sizeCode === 7) bw.write(n - 1, 16);
    if (rateCode === undefined) {
      if (rate % 10 === 0 && rate / 10 < 65536) bw.write(rate / 10, 16);
      else if (rate < 65536) bw.write(rate, 16);
      else bw.write(Math.round(rate / 1000), 8);
    }
    bw.write(crc8(bw.bytes()), 8);
    data.forEach((x, c) => writeSubframe(bw, x, sbits[c]));
    bw.align();
    const crc = crc16(bw.bytes());
    bw.write(crc, 16);
    w.bytes(bw.bytes().slice());
  }
  return w.blob("audio/flac");
}
const VORBIS = { title: "TITLE", artist: "ARTIST", album: "ALBUM", date: "DATE", genre: "GENRE", comment: "COMMENT", track: "TRACKNUMBER", copyright: "COPYRIGHT" };

// ---------------------------------------------------------------- Probing
// What the browser decodes itself: find the sample rate (decoding happens at
// it, so frame counts stay true) and any tags.
export function probe(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const head = ascii(bytes, 0, 4);
  const meta = {};
  if (head === "fLaC") {
    let at = 4, rate = 0, channels = 0, bits = 0;
    for (;;) {
      const type = bytes[at] & 0x7f, last = bytes[at] & 0x80, len = (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3];
      const b = at + 4;
      if (type === 0) { rate = (bytes[b + 10] << 12) | (bytes[b + 11] << 4) | (bytes[b + 12] >> 4); channels = ((bytes[b + 12] >> 1) & 7) + 1; bits = (((bytes[b + 12] & 1) << 4) | (bytes[b + 13] >> 4)) + 1; }
      if (type === 4) Object.assign(meta, vorbisComments(bytes, b));
      at = b + len;
      if (last || at >= bytes.length) break;
    }
    return { kind: "FLAC", rate, channels, bits, meta };
  }
  if (head === "OggS") {
    const opus = ascii(bytes, 28, 8) === "OpusHead";
    const rate = opus ? 48000 : v.getUint32(28 + 12, true);
    // Comments are in the second packet; look for the vorbis/opus tag header.
    for (let i = 28; i < Math.min(bytes.length - 8, 65536); i++) {
      if ((bytes[i] === 3 && ascii(bytes, i + 1, 6) === "vorbis") || ascii(bytes, i, 8) === "OpusTags") {
        Object.assign(meta, vorbisComments(bytes, i + (bytes[i] === 3 ? 7 : 8)));
        break;
      }
    }
    return { kind: opus ? "Opus" : "Ogg Vorbis", rate, meta };
  }
  if (head.startsWith("ID3") || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) {
    let at = 0;
    if (head.startsWith("ID3")) {
      const size = (bytes[6] << 21) | (bytes[7] << 14) | (bytes[8] << 7) | bytes[9];
      Object.assign(meta, id3(bytes.subarray(10, 10 + size), bytes[3]));
      at = 10 + size;
    }
    for (; at < Math.min(bytes.length - 4, 1 << 20); at++) {
      if (bytes[at] === 0xff && (bytes[at + 1] & 0xe0) === 0xe0) {
        const ver = (bytes[at + 1] >> 3) & 3, ri = (bytes[at + 2] >> 2) & 3;
        if (ri === 3 || ver === 1) continue;
        const base = [44100, 48000, 32000][ri];
        return { kind: "MP3", rate: ver === 3 ? base : ver === 2 ? base / 2 : base / 4, meta };
      }
    }
    return { kind: "MP3", rate: 44100, meta };
  }
  if (ascii(bytes, 4, 4) === "ftyp") {
    // MP4/M4A: the audio track's mdhd timescale is its sample rate.
    let rate = 48000;
    for (let i = 0; i < bytes.length - 24; i++) {
      if (bytes[i] === 0x6d && ascii(bytes, i, 4) === "mdhd") {
        const ts = bytes[i + 4] === 1 ? v.getUint32(i + 4 + 20) : v.getUint32(i + 4 + 12);
        if (ts >= 8000 && ts <= 192000) { rate = ts; }
      }
      if (bytes[i] === 0x73 && ascii(bytes, i, 4) === "soun") break;
    }
    return { kind: "MPEG-4", rate, meta };
  }
  if (ascii(bytes, 0, 4) === "\x1aE\xdf\xa3") return { kind: "WebM", rate: 48000, meta };
  return { kind: "audio", rate: 48000, meta };
}

function vorbisComments(b, at) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), out = {};
  const back = Object.fromEntries(Object.entries(VORBIS).map(([k, x]) => [x, k]));
  try {
    at += 4 + v.getUint32(at, true);
    const n = v.getUint32(at, true);
    at += 4;
    for (let i = 0; i < n && i < 200; i++) {
      const len = v.getUint32(at, true), s = utf8(b.subarray(at + 4, at + 4 + len));
      at += 4 + len;
      const eq = s.indexOf("=");
      const key = back[s.slice(0, eq).toUpperCase()];
      if (key) out[key] = s.slice(eq + 1);
    }
  } catch { /* truncated tags are ignored */ }
  return out;
}

function id3(b, version) {
  const out = {}, map = { TIT2: "title", TPE1: "artist", TALB: "album", TYER: "date", TDRC: "date", TCON: "genre", TRCK: "track", COMM: "comment", TCOP: "copyright", TENC: "engineer", TSSE: "software" };
  const text = (enc, d) => {
    if (enc === 0) return String.fromCharCode(...d).replace(/\0.*$/s, "");
    if (enc === 3) return utf8(d).replace(/\0.*$/s, "");
    return new TextDecoder(enc === 2 ? "utf-16be" : "utf-16").decode(d).replace(/\0.*$/s, "");
  };
  for (let at = 0; at + 10 <= b.length;) {
    const id = ascii(b, at, 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const size = version === 4 ? (b[at + 4] << 21) | (b[at + 5] << 14) | (b[at + 6] << 7) | b[at + 7] : new DataView(b.buffer, b.byteOffset).getUint32(at + 4);
    const d = b.subarray(at + 10, at + 10 + size);
    if (map[id] && d.length) {
      try {
        if (id === "COMM") { const body = d.subarray(4); const z = d[0] === 0 || d[0] === 3 ? body.indexOf(0) + 1 : body.findIndex((x, i) => i % 2 === 0 && !x && !body[i + 1]) + 2; out.comment = text(d[0], body.subarray(z)); }
        else out[map[id]] = text(d[0], d.subarray(1));
      } catch { /* bad frame */ }
    }
    at += 10 + size;
  }
  return out;
}

// ---------------------------------------------------------------- ZIP, hash
export function writeZip(files) {
  const crcTable = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const crc = (d) => { let c = 0xffffffff; for (const b of d) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const w = new Writer(), central = new Writer();
  for (const { name, data } of files) {
    const n = new TextEncoder().encode(name), sum = crc(data), at = w.length;
    w.le32(0x04034b50).le16(20).le16(0x800).le16(0).le32(0).le32(sum).le32(data.length).le32(data.length).le16(n.length).le16(0).bytes(n).bytes(data);
    central.le32(0x02014b50).le16(20).le16(20).le16(0x800).le16(0).le32(0).le32(sum).le32(data.length).le32(data.length).le16(n.length).le16(0).le16(0).le16(0).le16(0).le32(0).le32(at).bytes(n);
  }
  const dir = central.done(), start = w.length;
  w.bytes(dir).le32(0x06054b50).le16(0).le16(0).le16(files.length).le16(files.length).le32(dir.length).le32(start).le16(0);
  return w.blob("application/zip");
}

// SHA-256, because crypto.subtle is not available over plain HTTP. Streams:
// update() can be called with pieces of any size.
export class Sha256 {
  constructor() {
    const K = [], H = [];
    for (let n = 2; K.length < 64; n++) {
      let prime = true;
      for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
      if (!prime) continue;
      if (H.length < 8) H.push(((Math.sqrt(n) % 1) * 2 ** 32) | 0);
      K.push(((Math.cbrt(n) % 1) * 2 ** 32) | 0);
    }
    this.K = K; this.H = H; this.W = new Int32Array(64);
    this.pending = new Uint8Array(64); this.fill = 0; this.total = 0;
  }
  block(b, off) {
    const { K, H, W } = this, rot = (v, n) => (v >>> n) | (v << (32 - n));
    for (let i = 0; i < 16; i++) W[i] = (b[off + i * 4] << 24) | (b[off + i * 4 + 1] << 16) | (b[off + i * 4 + 2] << 8) | b[off + i * 4 + 3];
    for (let i = 16; i < 64; i++) W[i] = (W[i - 16] + (rot(W[i - 15], 7) ^ rot(W[i - 15], 18) ^ (W[i - 15] >>> 3)) + W[i - 7] + (rot(W[i - 2], 17) ^ rot(W[i - 2], 19) ^ (W[i - 2] >>> 10))) | 0;
    let [a, bb, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & bb) ^ (a & c) ^ (bb & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
    }
    [a, bb, c, d, e, f, g, h].forEach((v, i) => { H[i] = (H[i] + v) | 0; });
  }
  update(data) {
    let i = 0;
    this.total += data.length;
    if (this.fill) {
      while (this.fill < 64 && i < data.length) this.pending[this.fill++] = data[i++];
      if (this.fill < 64) return this;
      this.block(this.pending, 0); this.fill = 0;
    }
    for (; i + 64 <= data.length; i += 64) this.block(data, i);
    while (i < data.length) this.pending[this.fill++] = data[i++];
    return this;
  }
  hex() {
    const len = this.total;
    const pad = new Uint8Array(((this.fill + 9 + 63) >> 6) * 64 - this.fill);
    pad[0] = 0x80;
    const v = new DataView(pad.buffer);
    v.setUint32(pad.length - 4, (len * 8) >>> 0);
    v.setUint32(pad.length - 8, Math.floor(len / 2 ** 29));
    this.total -= pad.length; // update() adds it back
    this.update(pad);
    return this.H.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
  }
}
export const sha256 = (bytes) => new Sha256().update(bytes).hex();
export async function hashBlob(blob) {
  const h = new Sha256(), step = 8 << 20;
  for (let at = 0; at < blob.size; at += step) h.update(new Uint8Array(await blob.slice(at, at + step).arrayBuffer()));
  return h.hex();
}

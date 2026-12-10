// Animation encoders, written in plain JavaScript: GIF89a and APNG. Both take
// the frames as RGBA bytes (already scaled) and return the file as bytes.
// Compression uses CompressionStream('deflate') when the browser has it; the
// fallback writes stored (uncompressed) deflate blocks, which is larger but
// valid.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function adler32(bytes) {
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// zlib stream of the bytes: header, deflate data, Adler-32 checksum.
export async function zlib(bytes) {
  if (typeof CompressionStream === 'function') {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const blocks = [];
  let pos = 0;
  do {
    const n = Math.min(65535, bytes.length - pos);
    const last = pos + n >= bytes.length ? 1 : 0;
    const head = new Uint8Array([last, n & 255, n >> 8, (~n) & 255, ((~n) >> 8) & 255]);
    blocks.push(head, bytes.subarray(pos, pos + n));
    pos += n;
  } while (pos < bytes.length);
  const sum = adler32(bytes);
  const tail = new Uint8Array([sum >>> 24, (sum >> 16) & 255, (sum >> 8) & 255, sum & 255]);
  return concat([new Uint8Array([0x78, 0x01]), ...blocks, tail]);
}

export function concat(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

function u32(v) {
  return new Uint8Array([v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255]);
}

function u16le(v) {
  return new Uint8Array([v & 255, (v >> 8) & 255]);
}

const ascii = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));

function chunk(type, data) {
  const t = ascii(type);
  const body = concat([t, data]);
  return concat([u32(data.length), body, u32(crc32(body))]);
}

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

// Each frame as filtered scanlines (filter 0), ready for zlib.
function scanlines(rgba, w, h) {
  const out = new Uint8Array((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    out[y * (w * 4 + 1)] = 0;
    out.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
  }
  return out;
}

// APNG: an animated PNG. delays in milliseconds; loops 0 = forever, 1 = once.
export async function encodeApng({ frames, w, h, delays, loopOnce }) {
  const parts = [PNG_SIG];
  const ihdr = concat([u32(w), u32(h), new Uint8Array([8, 6, 0, 0, 0])]);
  parts.push(chunk('IHDR', ihdr));
  parts.push(chunk('acTL', concat([u32(frames.length), u32(loopOnce ? 1 : 0)])));
  let seq = 0;
  for (let i = 0; i < frames.length; i++) {
    const fctl = concat([
      u32(seq++), u32(w), u32(h), u32(0), u32(0),
      u16le(Math.max(1, Math.round(delays[i]))), u16le(1000), new Uint8Array([0, 0]),
    ]);
    parts.push(chunk('fcTL', fctl));
    const data = await zlib(scanlines(frames[i], w, h));
    if (i === 0) {
      parts.push(chunk('IDAT', data));
    } else {
      parts.push(chunk('fdAT', concat([u32(seq++), data])));
    }
  }
  parts.push(chunk('IEND', new Uint8Array(0)));
  return concat(parts);
}

// A single PNG of one RGBA image (used for the sprite sheet).
export async function encodePng(rgba, w, h) {
  const ihdr = concat([u32(w), u32(h), new Uint8Array([8, 6, 0, 0, 0])]);
  return concat([
    PNG_SIG, chunk('IHDR', ihdr), chunk('IDAT', await zlib(scanlines(rgba, w, h))), chunk('IEND', new Uint8Array(0)),
  ]);
}

// --- GIF ---------------------------------------------------------------

// Colour index 0 is transparency. Colours come from the frames; when there
// are more than 255 of them, the precision is lowered until they fit.
export function buildPalette(frames) {
  const colours = (shift) => {
    const map = new Map();
    for (const f of frames) {
      for (let i = 0; i < f.length; i += 4) {
        if (f[i + 3] < 128) continue;
        const key = ((f[i] >> shift) << 16) | ((f[i + 1] >> shift) << 8) | (f[i + 2] >> shift);
        if (!map.has(key)) map.set(key, map.size);
        if (map.size > 255) return null;
      }
    }
    return map;
  };
  let shift = 0, map = colours(0);
  while (!map && shift < 7) { shift++; map = colours(shift); }
  // Entry k is the colour of its key, scaled back to 8 bits.
  const table = new Uint8Array(256 * 3);
  const index = new Map();
  let n = 1;
  for (const key of map.keys()) {
    const r = (key >> 16) & 255, g = (key >> 8) & 255, b = key & 255;
    table[n * 3] = (r << shift) | (shift ? (1 << shift) >> 1 : 0);
    table[n * 3 + 1] = (g << shift) | (shift ? (1 << shift) >> 1 : 0);
    table[n * 3 + 2] = (b << shift) | (shift ? (1 << shift) >> 1 : 0);
    index.set(key, n++);
  }
  return { table, index, shift };
}

function indexFrame(rgba, pal) {
  const n = rgba.length / 4;
  const out = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    if (rgba[i + 3] < 128) { out[p] = 0; continue; }
    const key = ((rgba[i] >> pal.shift) << 16) | ((rgba[i + 1] >> pal.shift) << 8) | (rgba[i + 2] >> pal.shift);
    out[p] = pal.index.get(key) ?? 0;
  }
  return out;
}

// GIF LZW, minimum code size 8, with codes packed least significant bit first.
export function lzw(indices) {
  const CLEAR = 256, END = 257;
  const out = [];
  let acc = 0, bits = 0;
  const emit = (code, size) => {
    acc |= code << bits;
    bits += size;
    while (bits >= 8) { out.push(acc & 255); acc >>>= 8; bits -= 8; }
  };
  let size = 9, next = 258;
  let dict = new Map();
  emit(CLEAR, size);
  if (indices.length === 0) { emit(END, size); if (bits) out.push(acc & 255); return Uint8Array.from(out); }
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const c = indices[i];
    const key = prefix * 256 + c;
    const found = dict.get(key);
    if (found !== undefined) { prefix = found; continue; }
    emit(prefix, size);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > (1 << size) && size < 12) size++;
    } else {
      emit(CLEAR, size);
      dict = new Map();
      next = 258;
      size = 9;
    }
    prefix = c;
  }
  emit(prefix, size);
  emit(END, size);
  if (bits) out.push(acc & 255);
  return Uint8Array.from(out);
}

function subBlocks(data) {
  const parts = [];
  for (let p = 0; p < data.length; p += 255) {
    const piece = data.subarray(p, p + 255);
    parts.push(new Uint8Array([piece.length]), piece);
  }
  parts.push(new Uint8Array([0]));
  return concat(parts);
}

// GIF89a. delays in hundredths of a second; loopOnce plays the animation once.
export function encodeGif({ frames, w, h, delays, loopOnce }) {
  const pal = buildPalette(frames);
  const parts = [ascii('GIF89a'), u16le(w), u16le(h), new Uint8Array([0xf7, 0, 0]), pal.table];
  if (frames.length > 1) {
    const loops = loopOnce ? 1 : 0;
    parts.push(new Uint8Array([0x21, 0xff, 0x0b]), ascii('NETSCAPE2.0'), new Uint8Array([3, 1, loops & 255, loops >> 8, 0]));
  }
  for (let i = 0; i < frames.length; i++) {
    const d = Math.max(1, Math.round(delays[i] / 10));
    // Graphic control: disposal 1 (leave as is), transparency on index 0.
    parts.push(new Uint8Array([0x21, 0xf9, 4, 0x05]), u16le(d), new Uint8Array([0, 0]));
    parts.push(new Uint8Array([0x2c]), u16le(0), u16le(0), u16le(w), u16le(h), new Uint8Array([0]));
    parts.push(new Uint8Array([8]), subBlocks(lzw(indexFrame(frames[i], pal))));
  }
  parts.push(new Uint8Array([0x3b]));
  return concat(parts);
}

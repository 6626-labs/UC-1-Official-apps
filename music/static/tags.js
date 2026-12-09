// Reads song details in the browser. The device never parses a media file,
// so everything here is bounded: every length is checked against the bytes
// actually present, every loop has a limit, and a malformed file yields no
// details rather than an error. Only the start and end of a file are read,
// except a cover picture or a tag block that is needed in full.

const MAX_TAG = 4 << 20;      // largest tag block read in full
const MAX_SCAN = 64 << 10;    // largest scan for an Ogg comment packet
const MAX_BOXES = 512;        // most MP4 boxes looked at in one level
const MAX_ENTRIES = 256;      // most Vorbis or INFO entries
const MAX_COVER = 6 << 20;    // largest picture read before it is redrawn

const decoderCache = {};
function decode(bytes, enc) {
  try {
    if (!decoderCache[enc]) decoderCache[enc] = new TextDecoder(enc);
    return decoderCache[enc].decode(bytes);
  } catch {
    return "";
  }
}

function text(bytes) {
  return bytes.length ? decode(bytes, "utf-8").replace(/\0+/g, " ").trim() : "";
}

function readStr(view, start, end) {
  return new Uint8Array(view.buffer, view.byteOffset + start, Math.max(0, end - start));
}

// ID3v2 text: the first byte says how the rest is encoded.
function id3Text(bytes) {
  if (!bytes.length) return "";
  const enc = bytes[0];
  const body = bytes.subarray(1);
  let s;
  if (enc === 0) s = decode(body, "windows-1252");
  else if (enc === 1) {
    if (body[0] === 0xff && body[1] === 0xfe) s = decode(body.subarray(2), "utf-16le");
    else if (body[0] === 0xfe && body[1] === 0xff) s = decode(body.subarray(2), "utf-16be");
    else s = decode(body, "utf-16le");
  } else if (enc === 2) s = decode(body, "utf-16be");
  else s = decode(body, "utf-8");
  return s.split("\0")[0].replace(/\0/g, "").trim();
}

function syncsafe(b0, b1, b2, b3) {
  return ((b0 & 0x7f) << 21) | ((b1 & 0x7f) << 14) | ((b2 & 0x7f) << 7) | (b3 & 0x7f);
}

function leInt(b, i, n) {
  let v = 0;
  for (let k = n - 1; k >= 0; k--) v = v * 256 + (b[i + k] || 0);
  return v;
}

function beInt(b, i, n) {
  let v = 0;
  for (let k = 0; k < n; k++) v = v * 256 + (b[i + k] || 0);
  return v;
}

// Numbers such as "3/12" or "2" become the first number.
function firstNumber(s) {
  const n = parseInt(String(s).split("/")[0], 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function year(s) {
  const m = /(\d{4})/.exec(String(s));
  return m ? parseInt(m[1], 10) : 0;
}

// Genre may be written "(17)" for an ID3v1 number, or "17" alone.
const ID3V1_GENRES = ["Blues", "Classic Rock", "Country", "Dance", "Disco", "Funk", "Grunge", "Hip-Hop", "Jazz", "Metal", "New Age", "Oldies", "Other", "Pop", "R&B", "Rap", "Reggae", "Rock", "Techno", "Industrial", "Alternative", "Ska", "Death Metal", "Pranks", "Soundtrack", "Euro-Techno", "Ambient", "Trip-Hop", "Vocal", "Jazz+Funk", "Fusion", "Trance", "Classical", "Instrumental", "Acid", "House", "Game", "Sound Clip", "Gospel", "Noise", "AlternRock", "Bass", "Soul", "Punk", "Space", "Meditative", "Instrumental Pop", "Instrumental Rock", "Ethnic", "Gothic", "Darkwave", "Techno-Industrial", "Electronic", "Pop-Folk", "Eurodance", "Dream", "Southern Rock", "Comedy", "Cult", "Gangsta", "Top 40", "Christian Rap", "Pop/Funk", "Jungle", "Native American", "Cabaret", "New Wave", "Psychadelic", "Rave", "Showtunes", "Trailer", "Lo-Fi", "Tribal", "Acid Punk", "Acid Jazz", "Polka", "Retro", "Musical", "Rock & Roll", "Hard Rock"];

export function cleanGenre(s) {
  const t = String(s).trim().replace(/^\((\d+)\)$/, "$1");
  if (/^\d+$/.test(t)) return ID3V1_GENRES[parseInt(t, 10)] || "";
  return t.replace(/^\(\d+\)/, "").trim();
}

const EMPTY = Object.freeze({ title: "", artist: "", albumArtist: "", album: "", track: 0, disc: 0, year: 0, genre: "", cover: null });

// id3v2 parses a whole ID3v2 tag from bytes that start with "ID3".
export function parseID3v2(b) {
  const out = { ...EMPTY };
  if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return out;
  const major = b[3];
  if (major < 2 || major > 4) return out;
  const size = syncsafe(b[6], b[7], b[8], b[9]);
  const end = Math.min(b.length, 10 + size);
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 10;
  const idLen = major === 2 ? 3 : 4;
  const hdr = major === 2 ? 6 : 10;
  for (let n = 0; n < MAX_ENTRIES && p + hdr <= end; n++) {
    const id = String.fromCharCode(...b.subarray(p, p + idLen));
    if (!/^[A-Z0-9]{3,4}$/.test(id)) break;
    let len;
    if (major === 2) len = beInt(b, p + 3, 3);
    else if (major === 4) len = syncsafe(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    else len = beInt(b, p + 4, 4);
    const start = p + hdr;
    const stop = Math.min(end, start + len);
    if (len <= 0 || stop <= start) { p = stop; continue; }
    const body = readStr(view, start, stop);
    switch (id) {
      case "TIT2": case "TT2": out.title = out.title || id3Text(body); break;
      case "TPE1": case "TP1": out.artist = out.artist || id3Text(body); break;
      case "TPE2": case "TP2": out.albumArtist = out.albumArtist || id3Text(body); break;
      case "TALB": case "TAL": out.album = out.album || id3Text(body); break;
      case "TRCK": case "TRK": out.track = firstNumber(id3Text(body)); break;
      case "TPOS": case "TPA": out.disc = firstNumber(id3Text(body)); break;
      case "TYER": case "TYE": case "TDRC": out.year = out.year || year(id3Text(body)); break;
      case "TCON": case "TCO": out.genre = out.genre || cleanGenre(id3Text(body)); break;
      case "APIC": case "PIC": if (!out.cover) out.cover = id3Picture(body, major); break;
    }
    p = stop;
  }
  return out;
}

// A picture frame: encoding, MIME (or 3 letters in v2.2), picture type,
// description, then the image bytes.
function id3Picture(b, major) {
  if (b.length < 4) return null;
  let p = 1;
  if (major === 2) {
    p += 3 + 1;
  } else {
    while (p < b.length && b[p] !== 0) p++;
    p += 1;
  }
  p += 1; // picture type
  // Skip the description up to its terminator; UTF-16 uses two zero bytes.
  if (b[0] === 1 || b[0] === 2) {
    while (p + 1 < b.length && !(b[p] === 0 && b[p + 1] === 0)) p += 2;
    p += 2;
  } else {
    while (p < b.length && b[p] !== 0) p++;
    p += 1;
  }
  if (p >= b.length) return null;
  return pictureOf(b.subarray(p, Math.min(b.length, p + MAX_COVER)));
}

// Only JPEG and PNG are kept, and only by their first bytes.
function pictureOf(bytes) {
  if (bytes.length < 8) return null;
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (!jpeg && !png) return null;
  return { type: jpeg ? "image/jpeg" : "image/png", bytes };
}

// ID3v1 is the 128-byte block at the end of the file.
export function parseID3v1(b) {
  const out = { ...EMPTY };
  if (b.length < 128) return out;
  const t = b.subarray(b.length - 128);
  if (t[0] !== 0x54 || t[1] !== 0x41 || t[2] !== 0x47) return out;
  out.title = text(t.subarray(3, 33));
  out.artist = text(t.subarray(33, 63));
  out.album = text(t.subarray(63, 93));
  out.year = year(text(t.subarray(93, 97)));
  out.genre = cleanGenre(String(t[127]));
  return out;
}

// Vorbis comments: little-endian counts and lengths, then "KEY=value" lines.
// Used by FLAC, Ogg Vorbis and Opus.
export function parseVorbisComments(b, start) {
  const out = { ...EMPTY };
  if (start + 4 > b.length) return out;
  const vlen = leInt(b, start, 4);
  let p = start + 4 + vlen;
  if (p + 4 > b.length) return out;
  const count = Math.min(leInt(b, p, 4), MAX_ENTRIES);
  p += 4;
  for (let n = 0; n < count && p + 4 <= b.length; n++) {
    const len = leInt(b, p, 4);
    p += 4;
    if (p + len > b.length) break;
    const line = decode(b.subarray(p, p + len), "utf-8");
    p += len;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).toUpperCase();
    const value = line.slice(eq + 1).replace(/\0/g, "").trim();
    if (!value) continue;
    switch (key) {
      case "TITLE": out.title = out.title || value; break;
      case "ARTIST": out.artist = out.artist || value; break;
      case "ALBUMARTIST": case "ALBUM ARTIST": out.albumArtist = out.albumArtist || value; break;
      case "ALBUM": out.album = out.album || value; break;
      case "TRACKNUMBER": out.track = out.track || firstNumber(value); break;
      case "DISCNUMBER": out.disc = out.disc || firstNumber(value); break;
      case "DATE": case "YEAR": out.year = out.year || year(value); break;
      case "GENRE": out.genre = out.genre || cleanGenre(value); break;
    }
  }
  return out;
}

// FLAC: "fLaC", then metadata blocks until the one marked last.
export function parseFlac(b) {
  const out = { ...EMPTY };
  if (b.length < 4 || String.fromCharCode(...b.subarray(0, 4)) !== "fLaC") return out;
  let p = 4;
  for (let n = 0; n < 64 && p + 4 <= b.length; n++) {
    const last = (b[p] & 0x80) !== 0;
    const type = b[p] & 0x7f;
    const len = beInt(b, p + 1, 3);
    const body = p + 4;
    if (body + len > b.length) break;
    if (type === 4) Object.assign(out, pick(out, parseVorbisComments(b, body)));
    if (type === 6 && !out.cover) out.cover = flacPicture(b.subarray(body, body + len));
    p = body + len;
    if (last) break;
  }
  return out;
}

function pick(base, add) {
  const out = { ...base };
  for (const k of Object.keys(add)) if (add[k] && !base[k]) out[k] = add[k];
  return out;
}

function flacPicture(b) {
  let p = 4;
  if (p + 4 > b.length) return null;
  const mlen = beInt(b, p, 4);
  p += 4 + mlen;
  if (p + 4 > b.length) return null;
  const dlen = beInt(b, p, 4);
  p += 4 + dlen + 16; // description, then width, height, depth, colours
  if (p + 4 > b.length) return null;
  const len = beInt(b, p, 4);
  p += 4;
  if (len > MAX_COVER || p + len > b.length) return null;
  return pictureOf(b.subarray(p, p + len));
}

// Ogg: look for the Vorbis or Opus comment packet in the first pages.
export function parseOgg(b) {
  const scan = b.subarray(0, Math.min(b.length, MAX_SCAN));
  for (let i = 0; i + 8 <= scan.length; i++) {
    if (scan[i] === 0x03 && scan[i + 1] === 0x76 && scan[i + 2] === 0x6f && scan[i + 3] === 0x72 && scan[i + 4] === 0x62 && scan[i + 5] === 0x69 && scan[i + 6] === 0x73) {
      return parseVorbisComments(scan, i + 7);
    }
    if (scan[i] === 0x4f && scan[i + 1] === 0x70 && scan[i + 2] === 0x75 && scan[i + 3] === 0x73 && scan[i + 4] === 0x54 && scan[i + 5] === 0x61 && scan[i + 6] === 0x67 && scan[i + 7] === 0x73) {
      return parseVorbisComments(scan, i + 8);
    }
  }
  return { ...EMPTY };
}

// RIFF WAVE: a LIST chunk of type INFO with INAM, IART, IPRD.
export function parseWav(b) {
  const out = { ...EMPTY };
  if (b.length < 12 || String.fromCharCode(...b.subarray(0, 4)) !== "RIFF") return out;
  let p = 12;
  for (let n = 0; n < MAX_BOXES && p + 8 <= b.length; n++) {
    const id = String.fromCharCode(...b.subarray(p, p + 4));
    const len = leInt(b, p + 4, 4);
    const body = p + 8;
    if (id === "LIST" && body + 4 <= b.length && String.fromCharCode(...b.subarray(body, body + 4)) === "INFO") {
      let q = body + 4;
      const stop = Math.min(b.length, body + len);
      for (let m = 0; m < MAX_ENTRIES && q + 8 <= stop; m++) {
        const key = String.fromCharCode(...b.subarray(q, q + 4));
        const sz = leInt(b, q + 4, 4);
        const val = text(b.subarray(q + 8, Math.min(stop, q + 8 + sz)));
        if (key === "INAM") out.title = val;
        if (key === "IART") out.artist = val;
        if (key === "IPRD") out.album = val;
        q += 8 + sz + (sz & 1);
      }
    }
    p = body + len + (len & 1);
  }
  return out;
}

// MP4 / M4A: boxes. Details live in moov > udta > meta > ilst.
// parseMP4 gets the bytes of the whole moov box (or the file's first part).
export function parseMP4(b) {
  const out = { ...EMPTY };
  const moov = findBox(b, 0, b.length, "moov");
  if (!moov) return out;
  const udta = findBox(b, moov.body, moov.end, "udta");
  if (!udta) return out;
  const meta = findBox(b, udta.body, udta.end, "meta");
  if (!meta) return out;
  // meta is a full box: four bytes of version and flags before its children.
  const ilst = findBox(b, meta.body + 4, meta.end, "ilst");
  if (!ilst) return out;
  let p = ilst.body;
  for (let n = 0; n < MAX_BOXES && p + 8 <= ilst.end; n++) {
    const item = readBox(b, p, ilst.end);
    if (!item) break;
    const data = findBox(b, item.body, item.end, "data");
    if (data && data.end - data.body > 8) {
      const payload = b.subarray(data.body + 8, data.end);
      switch (item.type) {
        case "©nam": out.title = out.title || text(payload); break;
        case "©ART": out.artist = out.artist || text(payload); break;
        case "aART": out.albumArtist = out.albumArtist || text(payload); break;
        case "©alb": out.album = out.album || text(payload); break;
        case "trkn": out.track = out.track || beInt(payload, 2, 2); break;
        case "disk": out.disc = out.disc || beInt(payload, 2, 2); break;
        case "©day": out.year = out.year || year(text(payload)); break;
        case "©gen": out.genre = out.genre || cleanGenre(text(payload)); break;
        case "gnre": out.genre = out.genre || cleanGenre(String(beInt(payload, 0, 2))); break;
        case "covr": if (!out.cover) out.cover = pictureOf(payload.subarray(0, MAX_COVER)); break;
      }
    }
    p = item.end;
  }
  return out;
}

// readBox reads one box header at p and returns its type, body start and end.
function readBox(b, p, limit) {
  if (p + 8 > limit) return null;
  let size = beInt(b, p, 4);
  const type = String.fromCharCode(...b.subarray(p + 4, p + 8));
  let body = p + 8;
  if (size === 1) {
    if (p + 16 > limit) return null;
    size = beInt(b, p + 8, 8);
    body = p + 16;
  } else if (size === 0) {
    size = limit - p;
  }
  if (size < body - p) return null;
  const end = Math.min(limit, p + size);
  if (end < body) return null;
  return { type, body, end };
}

function findBox(b, start, limit, type) {
  let p = start;
  for (let n = 0; n < MAX_BOXES && p + 8 <= limit; n++) {
    const box = readBox(b, p, limit);
    if (!box) return null;
    if (box.type === type) return box;
    p = box.end;
  }
  return null;
}

// Redraws a picture as a small JPEG so no original bytes reach the device.
// Returns a Blob or null. Needs a browser with canvas.
export async function redrawCover(pic, maxSide = 512, maxBytes = 150 << 10) {
  if (!pic) return null;
  const blob = new Blob([pic.bytes], { type: pic.type });
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    return null;
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  for (const q of [0.85, 0.7, 0.5]) {
    const out = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", q));
    if (out && out.size <= maxBytes) return out;
  }
  return null;
}

// readTags reads the details of one file. It reads at most a few megabytes
// and never throws: a file that cannot be read has no details.
export async function readTags(file) {
  const name = file.name || "";
  let out = { ...EMPTY };
  try {
    const head = new Uint8Array(await file.slice(0, Math.min(file.size, MAX_TAG)).arrayBuffer());
    const kind = sniffKind(head);
    if (kind === "id3") {
      const size = syncsafe(head[6], head[7], head[8], head[9]);
      const tag = size > 0 && 10 + size <= MAX_TAG ? new Uint8Array(await file.slice(0, 10 + size).arrayBuffer()) : head;
      out = pickAll(out, parseID3v2(tag));
    } else if (kind === "flac") {
      out = pickAll(out, parseFlac(head));
    } else if (kind === "ogg") {
      out = pickAll(out, parseOgg(head));
    } else if (kind === "wav") {
      out = pickAll(out, parseWav(head));
    } else if (kind === "mp4") {
      out = pickAll(out, parseMP4(await mp4Moov(file, head)));
    }
    if (!out.title && file.size >= 128) {
      const tail = new Uint8Array(await file.slice(file.size - 128).arrayBuffer());
      out = pickAll(out, parseID3v1(tail));
    }
  } catch {
    // A hostile or damaged file loses its details, not the batch.
  }
  if (!out.title) out.title = fallbackTitle(name);
  if (!out.album && out.title === undefined) out.album = "";
  return out;
}

function pickAll(base, add) {
  return pick(base, add);
}

function sniffKind(h) {
  if (h.length >= 3 && h[0] === 0x49 && h[1] === 0x44 && h[2] === 0x33) return "id3";
  if (h.length >= 4 && String.fromCharCode(...h.subarray(0, 4)) === "fLaC") return "flac";
  if (h.length >= 4 && String.fromCharCode(...h.subarray(0, 4)) === "OggS") return "ogg";
  if (h.length >= 12 && String.fromCharCode(...h.subarray(0, 4)) === "RIFF") return "wav";
  if (h.length >= 8 && String.fromCharCode(...h.subarray(4, 8)) === "ftyp") return "mp4";
  return "";
}

// MP4: the moov box may sit at the end of the file. Read it in full when it
// is small enough; otherwise there are no details.
async function mp4Moov(file, head) {
  let p = 0;
  for (let n = 0; n < MAX_BOXES && p + 8 <= file.size; n++) {
    const hdr = p + 16 <= head.length ? head.subarray(p, p + 16) : new Uint8Array(await file.slice(p, p + 16).arrayBuffer());
    if (hdr.length < 8) break;
    let size = beInt(hdr, 0, 4);
    const type = String.fromCharCode(...hdr.subarray(4, 8));
    if (size === 1 && hdr.length >= 16) size = beInt(hdr, 8, 8);
    else if (size === 0) size = file.size - p;
    if (size < 8) break;
    if (type === "moov") {
      if (size > MAX_TAG) return new Uint8Array(0);
      return new Uint8Array(await file.slice(p, p + size).arrayBuffer());
    }
    p += size;
  }
  return new Uint8Array(0);
}

function fallbackTitle(name) {
  const base = name.replace(/^.*[\\/]/, "");
  const dot = base.lastIndexOf(".");
  return (dot > 0 ? base.slice(0, dot) : base).slice(0, 300);
}

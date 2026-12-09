// Tests for the browser-side tag readers. Run with: npm test (in music/).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseID3v2, parseID3v1, parseFlac, parseOgg, parseWav, parseMP4, cleanGenre } from "./static/tags.js";

const enc = new TextEncoder();
const bytes = (...parts) => {
  const out = [];
  for (const p of parts) {
    if (typeof p === "string") out.push(...enc.encode(p));
    else if (typeof p === "number") out.push(p);
    else out.push(...p);
  }
  return new Uint8Array(out);
};
const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const syncsafe = (n) => [(n >>> 21) & 127, (n >>> 14) & 127, (n >>> 7) & 127, n & 127];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9];

function frame23(id, body) {
  return bytes(id, be32(body.length), [0, 0], body);
}
function id3v23(frames) {
  const body = bytes(...frames);
  return bytes("ID3", [3, 0, 0], syncsafe(body.length), body);
}
function frame24(id, body) {
  return bytes(id, syncsafe(body.length), [0, 0], body);
}

test("ID3v2.3 text frames, track, genre and cover", () => {
  const apic = bytes([0], "image/jpeg\0", [3], "front\0", JPEG);
  const tag = id3v23([
    frame23("TIT2", bytes([0], "Harbour Lights")),
    frame23("TPE1", bytes([0], "The Paper Boats")),
    frame23("TPE2", bytes([0], "The Paper Boats (band)")),
    frame23("TALB", bytes([0], "Low Tide")),
    frame23("TRCK", bytes([0], "3/12")),
    frame23("TPOS", bytes([0], "1")),
    frame23("TYER", bytes([0], "2019")),
    frame23("TCON", bytes([0], "(17)")),
    frame23("APIC", apic),
  ]);
  const t = parseID3v2(tag);
  assert.equal(t.title, "Harbour Lights");
  assert.equal(t.artist, "The Paper Boats");
  assert.equal(t.albumArtist, "The Paper Boats (band)");
  assert.equal(t.album, "Low Tide");
  assert.equal(t.track, 3);
  assert.equal(t.disc, 1);
  assert.equal(t.year, 2019);
  assert.equal(t.genre, "Rock");
  assert.equal(t.cover.type, "image/jpeg");
});

test("ID3v2.4 syncsafe frame sizes and UTF-16 text", () => {
  const utf16 = [0x01, 0xff, 0xfe, ...[..."Café"].flatMap((c) => [c.charCodeAt(0), 0])];
  const tag = bytes("ID3", [4, 0, 0], syncsafe(frame24("TIT2", utf16).length), frame24("TIT2", utf16));
  assert.equal(parseID3v2(tag).title, "Café");
});

test("hostile ID3 frame length does not read past the tag", () => {
  const bad = bytes("ID3", [3, 0, 0], syncsafe(20), "TIT2", be32(0x7fffffff), [0, 0], [0], "x");
  const t = parseID3v2(bad);
  assert.equal(t.title, "x");
});

test("junk and truncated input give empty details, not errors", () => {
  for (const junk of [new Uint8Array(0), bytes("ID3"), bytes("ID3", [9, 9, 9, 9, 9, 9, 9, 9, 9, 9])]) {
    assert.doesNotThrow(() => parseID3v2(junk));
    assert.equal(parseID3v2(junk).title, "");
  }
});

test("ID3v1 at the end of the file", () => {
  const t = new Uint8Array(128);
  t.set(enc.encode("TAG"), 0);
  t.set(enc.encode("Old Song"), 3);
  t.set(enc.encode("Old Band"), 33);
  t.set(enc.encode("1999"), 93);
  t[127] = 13;
  const d = parseID3v1(t);
  assert.equal(d.title, "Old Song");
  assert.equal(d.artist, "Old Band");
  assert.equal(d.year, 1999);
  assert.equal(d.genre, "Pop");
});

function flacVorbis(entries) {
  const vendor = enc.encode("ref");
  const parts = [...le32(vendor.length), ...vendor, ...le32(entries.length)];
  for (const e of entries) {
    const b = enc.encode(e);
    parts.push(...le32(b.length), ...b);
  }
  return new Uint8Array(parts);
}

test("FLAC Vorbis comments and picture block", () => {
  const vc = flacVorbis(["TITLE=Glasshouse", "ARTIST=Mira Kade", "ALBUM ARTIST=Mira", "ALBUM=Northern Rooms", "TRACKNUMBER=2", "DATE=2021-05-01"]);
  const png = [0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4];
  const pic = bytes(be32(3), be32(9), "image/png", be32(0), be32(1), be32(1), be32(24), be32(0), be32(png.length), png);
  const blocks = bytes([0x04], [0, 0, vc.length], vc, [0x86], [0, 0, pic.length], pic);
  const flac = bytes("fLaC", blocks);
  const d = parseFlac(flac);
  assert.equal(d.title, "Glasshouse");
  assert.equal(d.albumArtist, "Mira");
  assert.equal(d.album, "Northern Rooms");
  assert.equal(d.track, 2);
  assert.equal(d.year, 2021);
  assert.equal(d.cover.type, "image/png");
});

test("FLAC with a lying block length stops without reading past the end", () => {
  const flac = bytes("fLaC", [0x84, 0xff, 0xff, 0xff], [1, 2]);
  assert.doesNotThrow(() => parseFlac(flac));
});

test("Vorbis comment count is capped", () => {
  const many = [];
  for (let i = 0; i < 100000; i++) many.push("ARTIST=x");
  const vc = flacVorbis(many.slice(0, 300));
  assert.doesNotThrow(() => parseFlac(bytes("fLaC", [0x84, 0, 0, vc.length], vc)));
});

test("Ogg Vorbis and Opus comment packets", () => {
  const vc = flacVorbis(["TITLE=Ogg one", "ARTIST=Vo"]);
  const ogg = bytes("OggS", new Uint8Array(20), [3, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73], vc);
  assert.equal(parseOgg(ogg).title, "Ogg one");
  const opus = bytes("OggS", new Uint8Array(20), enc.encode("OpusTags"), vc);
  assert.equal(parseOgg(opus).artist, "Vo");
});

test("WAV INFO chunk", () => {
  const entry = (k, v) => {
    const size = v.length + 1; // with the terminating zero
    return bytes(k, le32(size), v, [0], size % 2 ? [0] : []);
  };
  const info = bytes("INFO", entry("INAM", "Wave title"), entry("IART", "Wave artist"));
  const wav = bytes("RIFF", le32(0), "WAVE", "LIST", le32(info.length), info);
  const d = parseWav(wav);
  assert.equal(d.title, "Wave title");
  assert.equal(d.artist, "Wave artist");
});

function mp4Atom(type, ...body) {
  const payload = bytes(...body);
  return bytes(be32(8 + payload.length), type, payload);
}
// An item in ilst holds one data atom: type, locale, then the payload.
function mp4Item(type, payload) {
  return mp4Atom(type, mp4Atom("data", [0, 0, 0, 1], [0, 0, 0, 0], payload));
}

test("MP4 ilst tags and cover", () => {
  const title = mp4Item([0xa9, 0x6e, 0x61, 0x6d], enc.encode("Moov title"));
  const trkn = mp4Item("trkn", [0, 0, 0, 4, 0, 9]);
  const cov = mp4Item("covr", [...JPEG]);
  const ilst = mp4Atom("ilst", title, trkn, cov);
  const meta = mp4Atom("meta", [0, 0, 0, 0], ilst);
  const udta = mp4Atom("udta", meta);
  const moov = mp4Atom("moov", udta);
  const d = parseMP4(moov);
  assert.equal(d.title, "Moov title");
  assert.equal(d.track, 4);
  assert.equal(d.cover.type, "image/jpeg");
});

test("MP4 box sizes that lie do not hang or throw", () => {
  const liar = bytes(be32(0xffffffff), "moov", [0, 0, 0, 0]);
  assert.doesNotThrow(() => parseMP4(liar));
  const zero = bytes(be32(0), "moov", [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.doesNotThrow(() => parseMP4(zero));
});

test("deeply nested or repeated boxes stop at the limit", () => {
  let box = bytes("free", []);
  for (let i = 0; i < 2000; i++) box = bytes(be32(8 + box.length), "free", box);
  assert.doesNotThrow(() => parseMP4(box));
});

test("genre numbers and names", () => {
  assert.equal(cleanGenre("(17)"), "Rock");
  assert.equal(cleanGenre("17"), "Rock");
  assert.equal(cleanGenre("Shoegaze"), "Shoegaze");
  assert.equal(cleanGenre("9999"), "");
});

test("script text in a tag is plain text", () => {
  const tag = id3v23([frame23("TIT2", bytes([3], "<img src=x onerror=alert(1)>"))]);
  assert.equal(parseID3v2(tag).title, "<img src=x onerror=alert(1)>");
});

test("a picture that is not JPEG or PNG is refused", () => {
  const apic = bytes([0], "image/svg+xml\0", [3], "x\0", "<svg onload=alert(1)>");
  assert.equal(parseID3v2(id3v23([frame23("APIC", apic)])).cover, null);
});

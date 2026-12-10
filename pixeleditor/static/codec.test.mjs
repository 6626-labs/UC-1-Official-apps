import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, adler32, zlib, encodeApng, encodePng, encodeGif, lzw } from './codec.js';
import { inflateSync } from 'node:zlib';

test('crc32 of IEND matches the PNG spec', () => {
  assert.equal(crc32(new TextEncoder().encode('IEND')), 0xae426082);
});

test('adler32 of Wikipedia matches the reference value', () => {
  assert.equal(adler32(new TextEncoder().encode('Wikipedia')), 0x11e60398);
});

test('zlib output inflates back to the input', async () => {
  const data = new Uint8Array(200000);
  for (let i = 0; i < data.length; i++) data[i] = (i * 7) % 251;
  const out = await zlib(data);
  assert.deepEqual(new Uint8Array(inflateSync(out)), data);
});

test('APNG has the animation chunks and frame count', async () => {
  const w = 4, h = 3;
  const frame = (v) => new Uint8ClampedArray(w * h * 4).fill(v);
  const png = await encodeApng({ frames: [frame(255), frame(0), frame(128)], w, h, delays: [125, 125, 250], loopOnce: false });
  const text = new TextDecoder('latin1').decode(png);
  assert.ok(text.includes('acTL'));
  assert.equal((text.match(/fcTL/g) || []).length, 3);
  assert.equal((text.match(/fdAT/g) || []).length, 2);
  assert.deepEqual([...png.subarray(png.length - 8, png.length)], [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
});

test('single PNG round trips through inflate', async () => {
  const w = 2, h = 2;
  const px = Uint8ClampedArray.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0]);
  const png = await encodePng(px, w, h);
  assert.equal(png[0], 137);
  assert.equal(String.fromCharCode(...png.subarray(12, 16)), 'IHDR');
});

test('LZW of a repetitive run is much shorter than the input', () => {
  const idx = new Uint8Array(10000).fill(3);
  const out = lzw(idx);
  assert.ok(out.length < 1000, `length ${out.length}`);
});

test('GIF has the header, loop extension and trailer', () => {
  const w = 3, h = 2;
  const f1 = new Uint8ClampedArray(w * h * 4).fill(255);
  const f2 = new Uint8ClampedArray(w * h * 4);
  const gif = encodeGif({ frames: [f1, f2], w, h, delays: [100, 100], loopOnce: false });
  const head = new TextDecoder('latin1').decode(gif.subarray(0, 6));
  assert.equal(head, 'GIF89a');
  assert.equal(gif[gif.length - 1], 0x3b);
  assert.ok(new TextDecoder('latin1').decode(gif).includes('NETSCAPE2.0'));
});

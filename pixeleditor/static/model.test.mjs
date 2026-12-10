import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from './model.js';

const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];

test('line from corner to corner draws the diagonal', () => {
  const pts = M.linePoints(0, 0, 3, 3);
  assert.deepEqual(pts, [[0, 0], [1, 1], [2, 2], [3, 3]]);
});

test('flood fill stops at a wall and fills only its area', () => {
  const w = 5, h = 5;
  const cel = M.newCel(w, h);
  M.drawRect(cel, w, h, 0, 0, 4, 4, RED); // outline
  const n = M.floodFill(cel, w, h, 2, 2, BLUE);
  assert.equal(n, 9); // the 3 x 3 inside
  assert.deepEqual(M.pixelAt(cel, w, 0, 0), RED);
  assert.deepEqual(M.pixelAt(cel, w, 2, 2), BLUE);
  assert.deepEqual(M.pixelAt(cel, w, 4, 4), RED);
});

test('flood fill of the same colour changes nothing', () => {
  const cel = M.newCel(3, 3);
  assert.equal(M.floodFill(cel, 3, 3, 1, 1, M.CLEAR), 0);
});

test('ellipse outline is closed and stays inside its box', () => {
  const pts = M.ellipsePoints(0, 0, 9, 9);
  assert.ok(pts.length > 20);
  for (const [x, y] of pts) {
    assert.ok(x >= 0 && x <= 9 && y >= 0 && y <= 9, `${x},${y} outside`);
  }
  // Each of the four extreme points is on the outline.
  for (const p of [[0, 4], [9, 4], [4, 0], [4, 9]]) {
    assert.ok(pts.some(([x, y]) => x === p[0] && y === p[1]) || pts.some(([x, y]) => Math.abs(x - p[0]) <= 1 && Math.abs(y - p[1]) <= 1 && (x === p[0] || y === p[1])), `missing ${p}`);
  }
});

test('selection moves its pixels and leaves the rest', () => {
  const w = 6, h = 6;
  const cel = M.newCel(w, h);
  M.drawRect(cel, w, h, 0, 0, 1, 1, RED);
  const sel = { x: 0, y: 0, w: 2, h: 2 };
  const block = M.copyRect(cel, w, sel);
  M.clearRect(cel, w, sel);
  M.pasteBlock(cel, w, h, block, 2, 2, 3, 3);
  assert.deepEqual(M.pixelAt(cel, w, 3, 3), RED);
  assert.deepEqual(M.pixelAt(cel, w, 0, 0), [0, 0, 0, 0]);
});

test('composite puts the top layer over the bottom and skips hidden layers', () => {
  const w = 2, h = 1;
  const bottom = M.newCel(w, h);
  bottom.set([0, 0, 255, 255, 0, 0, 255, 255]);
  const top = M.newCel(w, h); top.set([255, 0, 0, 255, 0, 0, 0, 0]);
  const layers = [{ visible: true }, { visible: true }];
  const out = M.composite([bottom, top], layers, w, h);
  assert.deepEqual([...out.subarray(0, 4)], [255, 0, 0, 255]);
  assert.deepEqual([...out.subarray(4, 8)], [0, 0, 255, 255]);
  const hidden = M.composite([bottom, top], [{ visible: true }, { visible: false }], w, h);
  assert.deepEqual([...hidden.subarray(0, 4)], [0, 0, 255, 255]);
});

test('scale repeats each pixel as a block', () => {
  const src = Uint8ClampedArray.from([1, 2, 3, 255]);
  const out = M.scaleRgba(src, 1, 1, 3);
  assert.equal(out.length, 3 * 3 * 4);
  for (let i = 0; i < out.length; i += 4) assert.deepEqual([...out.subarray(i, i + 4)], [1, 2, 3, 255]);
});

test('flatten lays transparent pixels over the background colour', () => {
  const src = Uint8ClampedArray.from([255, 0, 0, 0]);
  assert.deepEqual([...M.flatten(src, [255, 255, 255])], [255, 255, 255, 255]);
  assert.equal(M.flatten(src, null), src);
});

test('base64 round trip keeps every byte', () => {
  const a = Uint8ClampedArray.from({ length: 1000 }, (_, i) => (i * 37) & 255);
  assert.deepEqual(M.fromBase64(M.toBase64(a)), a);
});

test('hex and rgba convert both ways', () => {
  assert.deepEqual(M.hexToRgba('#ef476f'), [239, 71, 111, 255]);
  assert.equal(M.rgbaToHex([239, 71, 111, 255]), '#ef476f');
});

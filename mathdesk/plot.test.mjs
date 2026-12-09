// node --test plot.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { niceTicks, formatTick, contourSegments, toRgb } from "./static/plotview.js";

test("ticks are round numbers inside the range", () => {
  assert.deepEqual(niceTicks(0, 10, 5), [0, 2, 4, 6, 8, 10]);
  assert.deepEqual(niceTicks(-1, 1, 4), [-1, -0.5, 0, 0.5, 1]);
  assert.deepEqual(niceTicks(3, 3), [3]);
  for (const t of niceTicks(0.013, 0.071, 6)) assert.ok(t >= 0.013 - 1e-9 && t <= 0.071 + 1e-9);
});

test("tick labels stay short", () => {
  assert.equal(formatTick(0), "0");
  assert.equal(formatTick(0.30000000000000004), "0.3");
  assert.equal(formatTick(1234567), "1.2e6");
  assert.equal(formatTick(0.00001), "1.0e-5");
});

test("a level curve of a cone is a closed ring", () => {
  const n = 21, X = [], Y = [], Z = [];
  for (let i = 0; i < n; i++) {
    X.push([]); Y.push([]); Z.push([]);
    for (let j = 0; j < n; j++) {
      const x = j - 10, y = i - 10;
      X[i].push(x); Y[i].push(y); Z[i].push(Math.hypot(x, y));
    }
  }
  const segs = contourSegments(X, Y, Z, 5);
  assert.ok(segs.length > 20);
  for (const [a, b, c, d] of segs) {
    assert.ok(Math.abs(Math.hypot(a, b) - 5) < 0.2, "point near the level");
    assert.ok(Math.abs(Math.hypot(c, d) - 5) < 0.2);
  }
  assert.equal(contourSegments(X, Y, Z, 100).length, 0);
});

test("saddle cells draw two segments", () => {
  const X = [[0, 1], [0, 1]], Y = [[0, 0], [1, 1]];
  assert.equal(contourSegments(X, Y, [[1, 0], [0, 1]], 0.5).length, 2);
});

test("colours are read in both notations", () => {
  assert.deepEqual(toRgb("rgb(0, 113, 227)"), [0, 113, 227]);
  assert.deepEqual(toRgb("color(srgb 0 0.5 1)"), [0, 128, 255]);
});

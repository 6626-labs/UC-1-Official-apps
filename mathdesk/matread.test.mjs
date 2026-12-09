// node --test matread.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { readMat, octaveScript, isMat } from "./static/matread.js";

// A MAT v7 file: a 128-byte header, then one zlib-compressed element.
function el(type, data) {
  const pad = (8 - (data.length % 8)) % 8;
  const b = Buffer.alloc(8 + data.length + pad);
  b.writeUInt32LE(type, 0); b.writeUInt32LE(data.length, 4); data.copy(b, 8);
  return b;
}
function matrixEl(name, dims, cls, values, { logical = false, type = 9, bytes = null } = {}) {
  const flags = Buffer.alloc(8); flags.writeUInt32LE((logical ? 0x200 : 0) | cls, 0);
  const dimsB = Buffer.alloc(dims.length * 4); dims.forEach((d, i) => dimsB.writeInt32LE(d, i * 4));
  const data = bytes ?? Buffer.from(new Float64Array(values).buffer);
  const body = Buffer.concat([el(6, flags), el(5, dimsB), el(1, Buffer.from(name)), el(type, data)]);
  return el(14, body);
}
function v7(elements) {
  const header = Buffer.alloc(128, 0x20);
  header.write("MATLAB 5.0 MAT-file, made for this test", 0);
  header.writeUInt16LE(0x0100, 124); header.write("IM", 126);
  const comp = deflateSync(Buffer.concat(elements));
  const wrapped = el(15, comp);
  return new Uint8Array(Buffer.concat([header, wrapped]));
}

test("detects a MAT file", () => {
  assert.equal(isMat(v7([matrixEl("a", [1, 1], 6, [1])])), true);
  assert.equal(isMat(new Uint8Array(200)), false);
});

test("reads a compressed numeric vector, a scalar and a logical", async () => {
  const bytes = v7([
    matrixEl("x", [1, 4], 6, [1.5, 2.5, 3.5, 4.5]),
    matrixEl("n", [1, 1], 12, [42], { type: 5, bytes: Buffer.from(Int32Array.of(42).buffer) }),
    matrixEl("ok", [1, 2], 9, [1, 0], { logical: true, type: 2, bytes: Buffer.from([1, 0]) }),
  ]);
  const { vars, skipped } = await readMat(bytes);
  assert.deepEqual(skipped, []);
  assert.deepEqual(vars.map((v) => v.name), ["x", "n", "ok"]);
  const script = octaveScript(vars);
  assert.match(script, /x = double\(reshape\(\[1.5 2.5 3.5 4.5\], \[1 4\]\)\);/);
  assert.match(script, /n = int32\(42\);/);
  assert.match(script, /ok = logical\(reshape\(\[1 0\], \[1 2\]\)\);/);
});

test("reads text and a column matrix in column order", async () => {
  const text = Buffer.from(Uint16Array.from([..."hi"].map((c) => c.charCodeAt(0))).buffer);
  const bytes = v7([
    matrixEl("s", [1, 2], 4, null, { type: 4, bytes: text }),
    matrixEl("m", [2, 2], 6, [1, 2, 3, 4]),
  ]);
  const { vars } = await readMat(bytes);
  const script = octaveScript(vars);
  assert.match(script, /s = 'hi';/);
  // Column-major: the second column is 3 and 4.
  assert.match(script, /m = double\(reshape\(\[1 2 3 4\], \[2 2\]\)\);/);
});

test("lists what it cannot read", async () => {
  const cell = matrixEl("c", [1, 1], 1, []);
  const { vars, skipped } = await readMat(v7([cell, matrixEl("z", [1, 1], 6, [3])]));
  assert.equal(vars.length, 1);
  assert.match(skipped[0], /^c \(cells/);
});

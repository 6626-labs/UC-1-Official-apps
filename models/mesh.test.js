// Tests for the model maths in static/mesh.js and static/render.js.
// Run from the repository root: node --test models/mesh.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const M = require('./static/mesh.js');
const R = require('./static/render.js');

const near = (a, b, tol = 1e-3) => assert.ok(Math.abs(a - b) <= tol, `${a} is not near ${b}`);

// A unit cube, twelve triangles, outward winding.
function cube(s = 1) {
  const v = [[0,0,0],[s,0,0],[s,s,0],[0,s,0],[0,0,s],[s,0,s],[s,s,s],[0,s,s]];
  const f = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]];
  const out = [];
  f.forEach(t => t.forEach(i => out.push(...v[i])));
  return Float32Array.from(out);
}

function binarySTL(positions) {
  const n = positions.length / 9;
  const buf = Buffer.alloc(84 + 50 * n);
  buf.writeUInt32LE(n, 80);
  for (let t = 0; t < n; t++) {
    const o = 84 + 50 * t + 12;
    for (let k = 0; k < 9; k++) buf.writeFloatLE(positions[t * 9 + k], o + 4 * k);
  }
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
}

function zip(name, data, method = 8) {
  const body = method === 8 ? zlib.deflateRawSync(data) : data;
  const nameBuf = Buffer.from(name);
  const loc = Buffer.alloc(30);
  loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(method, 8);
  loc.writeUInt32LE(body.length, 18); loc.writeUInt32LE(data.length, 22); loc.writeUInt16LE(nameBuf.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(method, 10);
  cd.writeUInt32LE(body.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(nameBuf.length, 28);
  cd.writeUInt32LE(0, 42);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length + nameBuf.length, 12); eocd.writeUInt32LE(loc.length + nameBuf.length + body.length, 16);
  const all = Buffer.concat([loc, nameBuf, body, cd, nameBuf, eocd]);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.length);
}

const MODEL = (unit, verts, tris) =>
  `<?xml version="1.0"?><model unit="${unit}" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>` +
  `<object id="1" type="model"><mesh><vertices>${verts.map(v => `<vertex x="${v[0]}" y="${v[1]}" z="${v[2]}"/>`).join('')}</vertices>` +
  `<triangles>${tris.map(t => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join('')}</triangles></mesh></object></resources>` +
  `<build><item objectid="1"/></build></model>`;

test('a closed cube measures and checks clean', () => {
  const s = M.analyse(cube(2));
  near(s.volume, 8); near(s.area, 24); near(s.size[0], 2);
  assert.equal(s.openEdges, 0); assert.equal(s.nonManifoldEdges, 0); assert.equal(s.inconsistentEdges, 0);
  assert.ok(s.signedVolume > 0);
  assert.equal(s.triangles, 12); assert.equal(s.vertices, 8);
});

test('a missing triangle leaves open edges', () => {
  const p = cube(1).slice(0, 9 * 11);
  assert.ok(M.analyse(p).openEdges > 0);
});

test('a flipped triangle is reported as inconsistent', () => {
  const p = cube(1);
  // swap two vertices of the first triangle
  const a = [p[0], p[1], p[2]], b = [p[3], p[4], p[5]];
  p.set(b, 0); p.set(a, 3);
  const s = M.analyse(p);
  assert.ok(s.inconsistentEdges > 0);
  const checks = M.checks(s, { unitsFromFile: false, unitName: null }, M.BEDS[0]);
  assert.equal(checks.find(c => c.id === 'direction').status, 'bad');
});

test('an inside-out cube says its faces point inward', () => {
  const p = cube(1);
  for (let t = 0; t < p.length / 9; t++) {
    const b = [p[t * 9 + 3], p[t * 9 + 4], p[t * 9 + 5]];
    const c = [p[t * 9 + 6], p[t * 9 + 7], p[t * 9 + 8]];
    p.set(c, t * 9 + 3); p.set(b, t * 9 + 6);
  }
  const s = M.analyse(p);
  assert.equal(s.inconsistentEdges, 0);
  assert.ok(s.signedVolume < 0);
  const d = M.checks(s, { unitsFromFile: false }, M.BEDS[0]).find(c => c.id === 'direction');
  assert.equal(d.title, 'Faces point inward');
});

test('binary and ASCII STL read the same triangles', () => {
  const p = cube(3);
  const bin = M.parseSTL(binarySTL(p));
  assert.equal(bin.format, 'STL, binary');
  assert.deepEqual(Array.from(bin.positions), Array.from(p));
  let ascii = 'solid c\n';
  for (let t = 0; t < p.length / 9; t++) {
    ascii += 'facet normal 0 0 0\nouter loop\n';
    for (let k = 0; k < 3; k++) ascii += `vertex ${p[t * 9 + k * 3]} ${p[t * 9 + k * 3 + 1]} ${p[t * 9 + k * 3 + 2]}\n`;
    ascii += 'endloop\nendfacet\n';
  }
  ascii += 'endsolid c\n';
  const a = M.parseSTL(new TextEncoder().encode(ascii).buffer);
  assert.equal(a.format, 'STL, ASCII');
  near(M.analyse(a.positions).volume, 27, 1e-3);
});

test('garbage is refused', () => {
  assert.throws(() => M.parseSTL(new TextEncoder().encode('just words, no model').buffer), /not a valid STL/);
});

test('3MF: millimetres, inches and a stored entry', async () => {
  const xml = Buffer.from(MODEL('millimeter', [[0,0,0],[1,0,0],[0,1,0]], [[0,1,2]]));
  const mm = await M.parse3MF(zip('3D/3dmodel.model', xml));
  near(M.analyse(mm.positions).area, 0.5);
  assert.equal(mm.unitsFromFile, true);

  const inch = Buffer.from(MODEL('inch', [[0,0,0],[1,0,0],[0,1,0]], [[0,1,2]]));
  const inchParsed = await M.parse3MF(zip('3D/3dmodel.model', inch, 0));
  near(M.analyse(inchParsed.positions).area, 0.5 * 25.4 * 25.4, 0.01);
  assert.equal(inchParsed.unitName, 'inch');
});

test('3MF build transforms move the object', async () => {
  const xml = Buffer.from(MODEL('millimeter', [[0,0,0],[1,0,0],[0,1,0]], [[0,1,2]]).replace(
    '<item objectid="1"/>', '<item objectid="1" transform="1 0 0 0 1 0 0 0 1 10 20 30"/>'));
  const r = await M.parse3MF(zip('3D/3dmodel.model', xml));
  near(r.positions[0], 10); near(r.positions[1], 20); near(r.positions[2], 30);
});

test('3MF without the model part is refused', async () => {
  await assert.rejects(M.parse3MF(zip('other.txt', Buffer.from('nope'))), /no model/);
});

test('fit uses the bed in either flat orientation and checks height', () => {
  assert.equal(M.fits([42, 31, 18], M.BEDS[0]).ok, true);
  assert.equal(M.fits([300, 10, 10], M.BEDS[0]).ok, false);
  assert.equal(M.fits([200, 240, 10], M.BEDS[0]).ok, true);
  assert.equal(M.fits([10, 10, 230], M.BEDS[0]).ok, false);
});

test('units check says assumed for STL', () => {
  const s = M.analyse(cube(1));
  const u = M.checks(s, { unitsFromFile: false }, M.BEDS[0]).find(c => c.id === 'units');
  assert.equal(u.status, 'warn');
});

test('ray picks the nearest surface', () => {
  const hit = M.rayHit(cube(1), [0.5, 0.5, 5], [0, 0, -1]);
  near(hit.point[2], 1);
  assert.equal(M.rayHit(cube(1), [5, 5, 5], [0, 0, -1]), null);
});

test('report lists checks and measurements', () => {
  const s = M.analyse(cube(1));
  const parsed = { format: 'STL, binary', unitsFromFile: false };
  const checks = M.checks(s, parsed, M.BEDS[0]);
  const text = M.report('cube.stl', parsed, s, checks, [{ distance: 1, d: [1, 0, 0] }], M.BEDS[0]);
  assert.match(text, /Model Library report/);
  assert.match(text, /Measurements/);
  assert.match(text, /\[GOOD\] Watertight/);
});

test('projection and unprojection agree', () => {
  const cam = R.lookAt([3, -4, 2], [0, 0, 0], [0, 0, 1]);
  const vp = R.multiply(R.perspective(0.6, 1.5, 0.1, 100), cam);
  const inv = R.invert(vp);
  assert.ok(inv);
  const p = [0.4, -0.2, 0.7];
  const s = R.project(vp, p, 300, 200);
  const ray = R.ray(inv, s[0], s[1], 300, 200);
  // The click's ray passes through the point it was projected from.
  const to = [0, 1, 2].map(i => p[i] - ray.o[i]);
  const cross = [to[1] * ray.d[2] - to[2] * ray.d[1], to[2] * ray.d[0] - to[0] * ray.d[2], to[0] * ray.d[1] - to[1] * ray.d[0]];
  near(Math.hypot(...cross), 0, 1e-6);
});

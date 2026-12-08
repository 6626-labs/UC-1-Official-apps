import test from "node:test";
import assert from "node:assert/strict";
import * as g from "./static/core.js";
import * as m from "./static/model.js";
import * as gen from "./static/generate.js";
import { writeSvg } from "./static/svgout.js";
import { writePdf } from "./static/pdfout.js";
import { readPdf } from "./static/pdfin.js";
import { writeDxf, readDxf } from "./static/dxf.js";

const close = (a, b, tol = 0.5) => assert.ok(Math.abs(a - b) <= tol, `${a} is not near ${b}`);
const area = (subs) => subs.reduce((n, s) => n + g.ringArea(g.flatten(s, 0.05)), 0);
const boxIs = (box, want, tol) => want.forEach((v, i) => close(box[i], v, tol));

test("path data round trip, arcs and bounds", () => {
  const subs = g.parseD("M10 10h80v80H10z M0 50a25 25 0 1 1 50 0");
  assert.equal(subs.length, 2);
  assert.ok(subs[0].closed);
  boxIs(g.boundsOf(subs), [0, 10, 90, 90]);
  close(g.boundsOf([subs[1]])[1], 25);
  boxIs(g.boundsOf(g.parseD(g.toD(subs))), g.boundsOf(subs), 0.01);
  assert.deepEqual(g.parseD("M0 0 L 5 nonsense"), []);
});

test("shapes keep their size through transforms", () => {
  const n = m.liveShape("rect", [0, 0, 100, 50], m.style(), { r: 10 });
  m.transformNode(n, g.scaling(2, 2), true);
  boxIs(g.boundsOf(n.subs), [0, 0, 200, 100]);
  assert.equal(n.style.strokes[0].width, 2);
  n.shape.r = 0;
  m.rebuild(n);
  boxIs(g.boundsOf(n.subs), [0, 0, 200, 100]);
});

test("inserting a point does not move the curve", () => {
  const [s] = g.ellipse(0, 0, 50, 50);
  const before = g.boundsOf([s]);
  g.insertPoint(s, 0, 0.3);
  boxIs(g.boundsOf([s]), before, 0.01);
  assert.equal(s.pts.length, 5);
});

test("fitting a circle of points gives a few smooth curves", () => {
  const points = Array.from({ length: 200 }, (_, i) => [50 * Math.cos(i / 31.83), 50 * Math.sin(i / 31.83)]);
  const sub = g.fit(points, 1, true);
  assert.ok(sub.closed && sub.pts.length < 12, String(sub.pts.length));
  close(Math.abs(area([sub])), Math.PI * 2500, 150);
});

test("offsets and stroke outlines, including sharp concave shapes", () => {
  const square = g.rect(0, 0, 100, 100);
  boxIs(g.boundsOf(g.offsetSubs(square, 10)), [-10, -10, 110, 110]);
  boxIs(g.boundsOf(g.offsetSubs(square, -10)), [10, 10, 90, 90]);
  assert.equal(g.offsetSubs(square, -60).length, 0);
  close(area(g.strokeOutline(square, { width: 10 })), 4000, 20);
  const star = g.star(0, 0, 45, 5, 0.5);
  const outline = g.strokeOutline(star, { width: 8 });
  assert.equal(outline.length, 2);
  const lines = outline.map((s) => g.flatten(s, 0.1));
  assert.ok(!g.inside(lines, 0, 0), "the middle stays empty");
  for (const p of star[0].pts) assert.ok(g.inside(lines, p.x * 0.999, p.y * 0.999), "every corner is covered");
  const inner = g.offsetSubs(star, -4);
  assert.equal(inner.length, 1);
  assert.ok(Math.abs(area(inner)) < Math.abs(area(star)));
});

test("distortion maps the corners of a box", () => {
  const quad = [[0, 0], [100, 10], [90, 100], [10, 90]];
  const map = g.homography([0, 0, 10, 10], quad);
  [[0, 0], [10, 0], [10, 10], [0, 10]].forEach(([x, y], i) => map(x, y).forEach((v, k) => close(v, quad[i][k], 0.001)));
});

test("global colours and blends", () => {
  const doc = m.newDoc();
  const swatch = doc.swatches[2];
  swatch.global = true;
  const a = m.path(g.rect(0, 0, 10, 10), m.style(swatch.color, null));
  a.style.fills[0].paint.global = swatch.id;
  doc.layers[0].children.push(a);
  m.setGlobal(doc, swatch.id, "#123456");
  assert.equal(a.style.fills[0].paint.color, "#123456");
  const b = m.path(g.rect(100, 0, 10, 10), m.style("#000000", null));
  const steps = m.blend(a, b, 3);
  assert.equal(steps.length, 3);
  close(g.boundsOf(steps[1].subs)[0], 50);
});

test("documents are checked when read", () => {
  assert.throws(() => m.parse('{"x":1}'));
  assert.equal(m.parse(m.serialize(m.newDoc())).artboards.length, 1);
});

const sample = [
  { t: "fill", subs: g.rect(10, 10, 80, 40), paint: m.solid("#ff0000"), alpha: 1, rule: "nonzero" },
  { t: "stroke", subs: g.ellipse(50, 50, 20, 20), paint: m.solid("#0000ff"), alpha: 0.5, width: 3, cap: "round", join: "round", miter: 4, dash: [4, 2] },
  { t: "group", clip: [{ subs: g.rect(0, 0, 50, 50), rule: "nonzero" }], ops: [{ t: "fill", subs: g.rect(0, 0, 99, 99), paint: { type: "linear", x1: 0, y1: 0, x2: 99, y2: 0, stops: [{ o: 0, color: "#000000" }, { o: 1, color: "#ffffff" }] }, alpha: 1 }] },
];

test("SVG output is clean and escapes text", () => {
  const svg = writeSvg(sample, [0, 0, 100, 100], { title: "<script>&" });
  assert.ok(svg.includes("&lt;script&gt;&amp;") && !svg.includes("<script"));
  assert.ok(svg.includes("linearGradient") && svg.includes("clipPath") && svg.includes("stroke-dasharray"));
  assert.ok(!/NaN|undefined/.test(svg));
});

test("PDF written here can be read back", async () => {
  const bytes = await writePdf([{ ops: sample, x: 0, y: 0, w: 100, h: 100 }], { title: "t" });
  const { pages } = await readPdf(bytes);
  assert.equal(pages.length, 1);
  close(pages[0].width, 100);
  boxIs(g.boundsOf(pages[0].nodes.find((n) => n.style.fills[0].paint?.color === "#ff0000").subs), [10, 10, 90, 50]);
  await assert.rejects(readPdf(new TextEncoder().encode("%!PS-Adobe EPSF")));
});

test("DXF round trip and bulges", () => {
  const out = writeDxf([{ layer: "a b", subs: g.rect(0, 0, 100, 50) }], 50);
  const back = readDxf(out);
  boxIs([0, 0, back.width, back.height], [0, 0, 120, 70]);
  const arc = readDxf("0\nSECTION\n2\nENTITIES\n0\nLWPOLYLINE\n70\n0\n10\n0\n20\n0\n42\n1\n10\n10\n20\n0\n0\nENDSEC\n0\nEOF\n");
  close(arc.height - 20, 5);
});

test("CSV charts", () => {
  assert.deepEqual(gen.parseCsv('a;b\n"x;y";2\n'), [["a", "b"], ["x;y", "2"]]);
  const chart = gen.chart(gen.parseCsv("m,v\nJan,1\nFeb,2"), "bar", 0, 0, 300, 200);
  assert.ok(chart.children.length > 5);
  assert.throws(() => gen.chart([["a"]], "bar", 0, 0, 1, 1));
});

test("tracing a square with a hole", () => {
  const width = 40, height = 40, data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 5; y < 35; y++) {
    for (let x = 5; x < 35; x++) if (x < 15 || x >= 25 || y < 15 || y >= 25) data.set([0, 0, 0], (y * width + x) * 4);
  }
  const [path] = gen.trace({ data, width, height }, {});
  assert.equal(path.subs.length, 2);
  close(Math.abs(area(path.subs)), 800, 40);
});

test("ZIP and ICO headers", () => {
  assert.equal(new DataView(gen.writeZip([{ name: "a", data: new Uint8Array(3) }]).buffer).getUint32(0, true), 0x04034b50);
  const ico = gen.writeIco([{ size: 16, data: new Uint8Array(4) }]);
  assert.deepEqual([...ico.slice(0, 8)], [0, 0, 1, 0, 1, 0, 16, 16]);
});

test("hostile colours and keywords are cleaned", () => {
  const clean = m.sanitise(JSON.parse('{"color":"\\"><script>","cap":"x\\"","blend":"multiply","__proto__":{"a":1},"n":1e999,"name":"<b>"}'));
  assert.deepEqual(clean, { color: "#000000", cap: "butt", blend: "multiply", n: 0, name: "<b>" });
});

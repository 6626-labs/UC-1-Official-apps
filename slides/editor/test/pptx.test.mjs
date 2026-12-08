import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import * as M from "../src/model.js";
import { emptyDeck, addSlide } from "../src/templates.js";
import { exportPptx, fixParagraphs } from "../src/pptx-export.js";
import { importPptx } from "../src/pptx-import.js";
import { parseXml, all } from "../src/xml.js";

// A 2 × 2 PNG.
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64"));

function sampleDeck() {
  const d = emptyDeck("corporate", "wide", "Round trip");
  const s1 = addSlide(d, "title", { title: "Quarterly review", subtitle: "Team Blue" });
  s1.transition = { type: "fade", dur: 0.7 };
  s1.section = "Intro";
  const s2 = addSlide(d, "titleContent", { title: "Highlights", body: ["Revenue up", "  Mostly in EMEA", "Costs flat"], notes: "Mention the EMEA team.\nThank finance." });
  s2.objects[1].text.paras[0].runs = [{ t: "Revenue " }, { t: "up", b: 1, color: "#C00000", i: 1 }, { t: " 24%", u: 1, s: 1, size: 30, font: "Georgia", hl: "#FFFF00" }];
  s2.objects[1].text.paras[2].list = "number";
  s2.objects[1].text.paras[2].align = "c";
  s2.objects[1].text.paras[2].lh = 1.5;
  s2.transition = { type: "push", dur: 0.5, dir: "r" };
  const s3 = addSlide(d, "blank", {});
  s3.section = "Details";
  s3.hidden = true;
  s3.bg = { type: "grad", angle: 90, stops: [{ pos: 0, color: "a1" }, { pos: 1, color: "#112233" }] };
  const sh = M.makeShape("roundRect", 100, 120, 400, 200, { radius: 30, line: { color: "a2", w: 3, dash: "dash", head: "none", tail: "none" }, shadow: { x: 0, y: 8, blur: 18, color: "#000000", alpha: 0.35 } });
  sh.text.paras = [M.para("In a shape")];
  const star = M.makeShape("star5", 600, 120, 200, 200, { fill: { type: "grad", angle: 180, stops: [{ pos: 0, color: "a3" }, { pos: 1, color: "a4" }] } });
  const ln = M.makeLine(100, 500, 700, 600, { line: { color: "tx", w: 4, dash: "solid", head: "oval", tail: "triangle" } });
  const back = M.makeLine(900, 600, 1000, 500);
  const img = { id: M.newId(), type: "image", media: "abcdefgh12.png", x: 900, y: 120, w: 300, h: 300, rot: 15, crop: { l: 0.1, t: 0, r: 0.1, b: 0.2 }, mask: "ellipse" };
  const tbl = M.makeTable(100, 700, 900, 240, 3, 3);
  tbl.cells[0][0].paras = [M.para("Name")];
  tbl.cells[1][1].paras = [M.para("42")];
  tbl.cells[2][0].span = [1, 2];
  tbl.cells[2][1].merged = true;
  const chart = M.makeChart("bar", 1100, 500, 700, 500);
  chart.title = "Sales";
  chart.stacked = true;
  const pie = M.makeChart("donut", 1100, 50, 400, 400);
  pie.legend = "r";
  s3.objects.push(sh, star, ln, back, img, tbl, chart, pie);
  return d;
}

async function roundTrip(d) {
  const bytes = await exportPptx(d, { getMedia: async (name) => (name === "abcdefgh12.png" ? { bytes: PNG, type: "image/png" } : null) });
  assert.ok(bytes.length > 1000);
  const back = await importPptx(bytes, { title: "x" });
  return { bytes, back };
}

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1.5, `${msg}: ${a} vs ${b}`);

test("export writes valid OOXML: one pPr per paragraph, transitions, theme", async () => {
  const { bytes } = await roundTrip(sampleDeck());
  const zip = await JSZip.loadAsync(bytes);
  for (let i = 1; i <= 3; i++) {
    const x = await zip.file(`ppt/slides/slide${i}.xml`).async("string");
    parseXml(x);
    for (const p of x.match(/<a:p>[\s\S]*?<\/a:p>/g) || []) assert.ok((p.match(/<a:pPr\b/g) || []).length <= 1, p.slice(0, 300));
  }
  const s1 = await zip.file("ppt/slides/slide1.xml").async("string");
  assert.match(s1, /<p:transition spd="med"><p:fade\/><\/p:transition><\/p:sld>/);
  const th = await zip.file("ppt/theme/theme1.xml").async("string");
  assert.match(th, /<a:clrScheme name="UC-1 corporate"><a:dk1><a:srgbClr val="1B2A3A"\/>/);
  const pres = await zip.file("ppt/presentation.xml").async("string");
  assert.match(pres, /cx="12192000" cy="6858000"/);
});

test("fixParagraphs drops later pPr elements only", () => {
  assert.equal(fixParagraphs('<a:p><a:pPr algn="l"/><a:r/><a:pPr><a:buNone/></a:pPr><a:r/></a:p>'), '<a:p><a:pPr algn="l"/><a:r/><a:r/></a:p>');
});

test("round trip keeps structure, text, formatting and slide properties", async () => {
  const d = sampleDeck();
  const { back, } = await roundTrip(d);
  const b = back.deck;
  assert.deepEqual(b.size, d.size);
  assert.equal(b.theme.id, "corporate");
  assert.equal(b.theme.colors.a1, d.theme.colors.a1);
  assert.equal(b.slides.length, 3);
  assert.deepEqual(b.slides.map((s) => s.layout), ["title", "titleContent", "blank"]);
  assert.deepEqual(b.slides.map((s) => !!s.hidden), [false, false, true]);
  assert.deepEqual(b.slides.map((s) => s.section || null), ["Intro", null, "Details"]);
  assert.equal(b.slides[0].transition.type, "fade");
  assert.equal(b.slides[1].transition.type, "push");
  assert.equal(b.slides[1].transition.dir, "r");
  assert.equal(b.slides[1].notes, "Mention the EMEA team.\nThank finance.");

  // Placeholders and text.
  const [t1, st1] = b.slides[0].objects;
  assert.equal(t1.ph, "title");
  assert.equal(M.plainText(t1.text.paras), "Quarterly review");
  assert.equal(st1.ph, "subtitle");
  const o1 = d.slides[0].objects[0];
  near(t1.x, o1.x, "x"); near(t1.y, o1.y, "y"); near(t1.w, o1.w, "w"); near(t1.h, o1.h, "h");
  assert.equal(t1.text.defaults.size, o1.text.defaults.size);
  assert.equal(t1.text.defaults.color, "a1");
  assert.equal(t1.text.defaults.b, 1);
  assert.equal(t1.text.valign, "b");
  assert.equal(t1.text.fit, "shrink");

  const body = b.slides[1].objects.find((o) => o.ph === "body");
  assert.equal(M.plainText(body.text.paras), "Revenue up 24%\nMostly in EMEA\nCosts flat");
  const runs = body.text.paras[0].runs;
  assert.deepEqual(runs.map((r) => r.t), ["Revenue ", "up", " 24%"]);
  assert.equal(runs[1].b, 1); assert.equal(runs[1].i, 1); assert.equal(runs[1].color, "#C00000");
  assert.equal(runs[2].u, 1); assert.equal(runs[2].s, 1); assert.equal(runs[2].size, 30); assert.equal(runs[2].font, "Georgia"); assert.equal(runs[2].hl, "#FFFF00");
  assert.equal(body.text.paras[0].list, "bullet");
  assert.equal(body.text.paras[1].lvl, 1);
  assert.equal(body.text.paras[2].list, "number");
  assert.equal(body.text.paras[2].align, "c");
  assert.equal(body.text.paras[2].lh, 1.5);

  // Objects on slide 3.
  const objs = b.slides[2].objects;
  const types = objs.map((o) => o.type);
  assert.deepEqual(types, ["shape", "shape", "line", "line", "image", "table", "chart", "chart"]);
  assert.equal(b.slides[2].bg.type, "grad");
  assert.deepEqual(b.slides[2].bg.stops.map((s) => s.color), ["a1", "#112233"]);
  assert.equal(b.slides[2].bg.angle, 90);
  const [sh, star, ln, back2, img, tbl, chart, pie] = objs;
  assert.equal(sh.shape, "roundRect");
  near(sh.radius, 30, "radius");
  assert.equal(sh.line.color, "a2"); assert.equal(sh.line.w, 3); assert.equal(sh.line.dash, "dash");
  assert.ok(sh.shadow && Math.abs(sh.shadow.y - 8) <= 1);
  assert.equal(M.plainText(sh.text.paras), "In a shape");
  assert.equal(sh.fill.color, "a1");
  assert.equal(star.shape, "star5");
  assert.equal(star.fill.type, "grad");
  assert.equal(star.fill.angle, 180);
  assert.deepEqual(star.fill.stops.map((s) => s.color), ["a3", "a4"]);
  assert.deepEqual([ln.a, ln.b], [{ x: 100, y: 500 }, { x: 700, y: 600 }]);
  assert.equal(ln.line.head, "oval"); assert.equal(ln.line.tail, "triangle"); assert.equal(ln.line.w, 4);
  assert.deepEqual([back2.a, back2.b], [{ x: 900, y: 600 }, { x: 1000, y: 500 }]);
  assert.equal(img.mask, "ellipse");
  assert.equal(img.rot, 15);
  assert.deepEqual(img.crop, { l: 0.1, t: 0, r: 0.1, b: 0.2 });
  assert.ok(back.media.get(img.media).bytes.length === PNG.length);
  assert.equal(tbl.rows.length, 3); assert.equal(tbl.cols.length, 3);
  assert.equal(M.plainText(tbl.cells[0][0].paras), "Name");
  assert.equal(M.plainText(tbl.cells[1][1].paras), "42");
  assert.deepEqual(tbl.cells[2][0].span, [1, 2]);
  assert.equal(tbl.cells[2][1].merged, true);
  assert.equal(tbl.style.header, true);
  assert.equal(chart.chart, "bar");
  assert.equal(chart.stacked, true);
  assert.equal(chart.title, "Sales");
  assert.deepEqual(chart.data, d.slides[2].objects[6].data);
  assert.equal(pie.chart, "donut");
  assert.equal(pie.legend, "r");
  // The re-imported deck is a valid deck.
  M.normalizeDeck(b);
});

test("import ignores junk gracefully", async () => {
  await assert.rejects(importPptx(new Uint8Array([1, 2, 3])));
  const z = new JSZip();
  z.file("hello.txt", "x");
  await assert.rejects(importPptx(await z.generateAsync({ type: "uint8array" })), /not a PowerPoint/);
});

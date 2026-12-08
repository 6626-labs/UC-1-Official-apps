import test from "node:test";
import assert from "node:assert/strict";
import * as M from "../src/model.js";
import { THEMES, applyLayout, applyTheme, layoutSpec, LAYOUTS, deckTheme, decorations, resolveColor, fontCss } from "../src/themes.js";
import { fromTemplate, TEMPLATES, emptyDeck, addSlide } from "../src/templates.js";
import { shapePath, SHAPE_GROUPS } from "../src/shapes.js";
import { renderChart } from "../src/chart.js";

test("at least eight themes, each complete", () => {
  assert.ok(THEMES.length >= 8);
  for (const t of THEMES) {
    for (const k of M.THEME_KEYS) assert.match(t.colors[k], /^#[0-9A-F]{6}$/i, `${t.id}.${k}`);
    assert.ok(t.fonts.h && t.fonts.b);
    assert.ok(fontCss(t.fonts.h).includes(","));
  }
});

test("every layout fits on the slide for every theme and size", () => {
  for (const t of THEMES) for (const size of [M.SIZES.wide, M.SIZES.standard, { w: 1080, h: 1920 }]) {
    for (const [id] of LAYOUTS) {
      for (const p of layoutSpec(deckTheme(t.id), id, size)) {
        assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= size.w + 1 && p.y + p.h <= size.h + 1, `${t.id}/${id}/${p.ph}`);
      }
    }
  }
});

test("applyLayout keeps text, moves placeholders and drops empty ones", () => {
  const d = emptyDeck("white");
  const s = addSlide(d, "titleContent", { title: "Hello", body: ["One", "Two"] });
  assert.deepEqual(s.objects.map((o) => o.ph), ["title", "body"]);
  applyLayout(s, d.theme, "twoContent", d.size);
  assert.deepEqual(s.objects.map((o) => o.ph), ["title", "body", "body2"]);
  assert.equal(M.plainText(s.objects[1].text.paras), "One\nTwo");
  applyLayout(s, d.theme, "title", d.size);
  // The body's text moves into the subtitle; the empty second body goes.
  assert.equal(s.objects.length, 2);
  assert.equal(M.plainText(s.objects.find((o) => o.ph === "subtitle").text.paras), "One\nTwo");
  assert.equal(M.plainText(s.objects.find((o) => o.ph === "title").text.paras), "Hello");
  applyLayout(s, d.theme, "blank", d.size);
  // Filled placeholders survive as ordinary text boxes.
  assert.equal(s.objects.filter((o) => o.ph).length, 0);
  assert.equal(s.objects.length, 2);
});

test("applyTheme restyles placeholders and keeps content", () => {
  const d = fromTemplate("qbr");
  const before = d.slides.map((s) => s.objects.length);
  applyTheme(d, "serif");
  assert.equal(d.theme.id, "serif");
  assert.deepEqual(d.slides.map((s) => s.objects.length), before);
  const t = d.slides[0].objects.find((o) => o.ph === "title");
  assert.equal(t.text.defaults.font, "+h");
  assert.equal(resolveColor(d.theme, "bg"), "#FAF7F2");
  assert.ok(decorations(d.theme, "titleContent", d.size).length >= 1);
});

test("templates build valid decks", () => {
  for (const t of TEMPLATES) {
    const d = M.normalizeDeck(JSON.parse(JSON.stringify(fromTemplate(t.id))));
    assert.ok(d.slides.length >= 1, t.id);
    assert.ok(M.deckText(d).length > 0 || t.id === "blank");
  }
});

test("normalize rejects newer formats and fills defaults", () => {
  assert.throws(() => M.normalizeDeck({ format: 99, theme: deckTheme("white"), slides: [] }), /newer/);
  const d = M.normalizeDeck({ format: 1, theme: deckTheme("white"), slides: [{ objects: [{ type: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 20 } }] }] });
  assert.equal(d.slides[0].objects[0].h, 20);
  assert.equal(d.title, "Untitled");
});

test("move, resize and groups", () => {
  const a = M.makeShape("rect", 0, 0, 100, 100), b = M.makeShape("rect", 200, 0, 100, 100);
  const g = M.groupBox({ id: "g", type: "group", children: [a, b] });
  assert.deepEqual([g.x, g.w], [0, 300]);
  M.resizeObject(g, { x: 0, y: 0, w: 600, h: 200 });
  assert.deepEqual([b.x, b.w, b.h], [400, 200, 200]);
  M.moveObject(g, 10, 5);
  assert.deepEqual([a.x, a.y], [10, 5]);
  const l = M.makeLine(0, 0, 100, 50);
  M.resizeObject(l, { x: 0, y: 0, w: 200, h: 100 });
  assert.deepEqual(l.b, { x: 200, y: 100 });
});

test("find and replace across the deck keeps formatting", () => {
  const d = emptyDeck("white");
  const s = addSlide(d, "titleContent", { title: "Acme report", body: ["Acme sells", "ACME buys"] });
  s.objects[0].text.paras[0].runs = [{ t: "Ac", b: 1 }, { t: "me report" }];
  s.notes = "Talk about Acme";
  assert.equal(M.findAll(d, "acme").length, 4);
  assert.equal(M.findAll(d, "acme", { matchCase: true }).length, 0);
  M.replaceAll(d, "Acme", "Zenith");
  assert.equal(M.plainText(s.objects[0].text.paras), "Zenith report");
  assert.equal(s.objects[0].text.paras[0].runs[0].b, 1);
  assert.equal(M.plainText(s.objects[1].text.paras), "Zenith sells\nZenith buys");
  assert.equal(s.notes, "Talk about Zenith");
});

test("build steps group with and after builds", () => {
  const s = M.newSlideShell();
  s.objects = [M.makeShape("rect", 0, 0, 1, 1), M.makeShape("rect", 0, 0, 1, 1), M.makeShape("rect", 0, 0, 1, 1)];
  const [a, b, c] = s.objects.map((o) => o.id);
  s.builds = [{ obj: a, kind: "in", start: "click" }, { obj: b, kind: "in", start: "with" }, { obj: c, kind: "in", start: "click" }, { obj: a, kind: "out", start: "after" }];
  const steps = M.buildSteps(s);
  assert.equal(steps.length, 2);
  assert.equal(steps[1].length, 2);
  assert.deepEqual([...M.initiallyHidden(s)].sort(), [a, b, c].sort());
});

test("duplicateSlide gives new ids and remaps builds", () => {
  const s = M.newSlideShell();
  s.objects = [M.makeShape("rect", 0, 0, 1, 1)];
  s.builds = [{ id: "x", obj: s.objects[0].id, kind: "in", start: "click" }];
  const d = M.duplicateSlide(s);
  assert.notEqual(d.id, s.id);
  assert.notEqual(d.objects[0].id, s.objects[0].id);
  assert.equal(d.builds[0].obj, d.objects[0].id);
});

test("every library shape has geometry", () => {
  for (const [, list] of SHAPE_GROUPS) for (const k of list) assert.match(shapePath(k, 200, 100), /^M/, k);
});

test("charts render for every kind", () => {
  const th = deckTheme("white");
  for (const kind of ["column", "bar", "line", "area", "pie", "donut"]) {
    const c = M.makeChart(kind, 0, 0, 1000, 600);
    c.stacked = kind === "column";
    c.labels = true;
    const svg = renderChart(c, th);
    assert.match(svg, /^<svg/);
    assert.ok(svg.includes(kind === "pie" || kind === "donut" ? "<path" : kind === "line" || kind === "area" ? "<path" : "<rect"));
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { clean, toSVG, toMermaid, edge, wrap, SHAPES } from "./static/model.js";
import * as templates from "./static/templates.js";

test("hostile canvas files are cleaned", () => {
  const doc = clean(JSON.stringify({
    shapes: [{ id: "a", shape: "__proto__", x: "9", w: 1e99, label: '<script>x()</script>"&', color: "url(x)" }, { id: "a" }, { id: "../x" }, { id: "b" }],
    links: [{ id: "l", from: "a", to: "nope" }, { id: "m", from: "a", to: "b", label: "</text><image href=x>" }],
  }));
  assert.equal(doc.shapes.length, 2);
  assert.deepEqual([doc.shapes[0].shape, doc.shapes[0].color, doc.shapes[0].x, doc.shapes[0].w], ["rect", "blue", 0, 4000]);
  assert.equal(doc.links.length, 1);
  const svg = toSVG(doc);
  assert.doesNotMatch(svg, /<script|<image|url\(/);
  assert.match(svg, /&lt;script/);
});

test("every shape draws and every canvas template is valid", () => {
  const all = clean({ shapes: Object.keys(SHAPES).map((shape, i) => ({ id: "s" + i, shape, x: i * 10, y: 0, w: 100, h: 80, label: shape })) });
  assert.doesNotMatch(toSVG(all), /NaN|undefined|Infinity/);
  for (const [name, , content] of templates.canvas) {
    const doc = clean(content);
    assert.equal(doc.shapes.length, content.shapes.length, name);
    assert.equal(doc.links.length, content.links.length, name);
    assert.doesNotMatch(toSVG(doc), /NaN|undefined/, name);
  }
});

test("geometry, wrapping and Mermaid export", () => {
  assert.deepEqual(edge({ x: 0, y: 0, w: 100, h: 50, shape: "rect" }, 500, 25), [100, 25]);
  assert.deepEqual(wrap("alpha beta gamma", 60), ["alpha", "beta", "gamma"]);
  assert.ok(wrap("x".repeat(40), 60).every((l) => l.length <= 7));
  const out = toMermaid(clean({ shapes: [{ id: "a", shape: "diamond", label: 'Is "it"?' }, { id: "b", label: "Yes" }], links: [{ id: "l", from: "a", to: "b", label: "ok" }] }));
  assert.equal(out, 'flowchart TD\n    n0{"Is \'it\'?"}\n    n1["Yes"]\n    n0 -->|"ok"| n1');
});

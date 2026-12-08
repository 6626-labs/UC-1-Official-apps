import { test } from "node:test";
import assert from "node:assert/strict";
import { tools, search } from "./static/core.js";

const run = (id, values) => {
  const t = tools.find((t) => t.id === id);
  assert.ok(t, "no tool " + id);
  return t.run(values);
};
const check = (cases) => {
  for (const [id, values, want] of cases) assert.equal(run(id, values), want, id + " " + JSON.stringify(values));
};

test("ids are unique and search finds tools", () => {
  assert.equal(new Set(tools.map((t) => t.id)).size, tools.length);
  assert.ok(search("json pretty").some((t) => t.id === "json-format"));
});

test("data and text", () => {
  check([
    ["json-format", { in: '{"a":1}', indent: "2" }, '{\n  "a": 1\n}'],
    ["json-minify", { in: '{ "a": [1, 2] }' }, '{"a":[1,2]}'],
    ["json-sort", { in: '{"b":1,"a":2}' }, '{\n  "a": 2,\n  "b": 1\n}'],
    ["csv-json", { in: 'a,b\n"x,""y""",2\n', sep: "," }, JSON.stringify([{ a: 'x,"y"', b: "2" }], null, 2)],
    ["json-csv", { in: '[{"a":"x,y"},{"b":2}]', sep: "," }, 'a,b\n"x,y",\n,2'],
    ["sort-lines", { in: "a10\na9", order: "ascending" }, "a9\na10"],
    ["unique-lines", { in: "a\nb\na\n" }, "a\nb"],
    ["case", { in: "helloWorld foo", to: "snake_case" }, "hello_world_foo"],
  ]);
  assert.throws(() => run("json-format", { in: "{", indent: "2" }), /Not valid JSON/);
});

test("encodings", () => {
  check([
    ["base64", { in: "é✓", dir: "encode" }, "w6ninJM="],
    ["base64", { in: "w6ninJM", dir: "decode" }, "é✓"],
    ["base64url", { in: "~~?", dir: "encode" }, "fn4_"],
    ["url", { in: "a b&c", dir: "encode" }, "a%20b%26c"],
    ["hex", { in: "hi", dir: "encode" }, "6869"],
    ["hex", { in: "68:69", dir: "decode" }, "hi"],
    ["html", { in: "&lt;a&#x41;&gt;", dir: "decode" }, "<aA>"],
    ["rot13", { in: "Hello, World" }, "Uryyb, Jbeyq"],
  ]);
  assert.throws(() => run("base64", { in: "a", dir: "decode" }), /Base64/);
  assert.throws(() => run("hex", { in: "abc", dir: "decode" }), /hex/);
});

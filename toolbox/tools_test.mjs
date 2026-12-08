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

test("time", () => {
  assert.match(run("unix-time", { in: "0" }), /1970-01-01T00:00:00.000Z/);
  assert.match(run("unix-time", { in: "1700000000000" }), /Unix seconds: 1700000000\n/);
  assert.equal(run("date-diff", { from: "2026-01-02", to: "2026-01-05" }), "Calendar days: 3\nWeekdays (holidays not removed): 1");
  assert.equal(run("date-add", { from: "2024-02-28", days: "1" }), "2024-02-29 (Thursday)");
  assert.throws(() => run("date-add", { from: "2026-02-30", days: "1" }), /YYYY-MM-DD/);
});

test("numbers and accounting", () => {
  assert.match(run("base", { in: "0xff", from: "hex" }), /decimal: 255/);
  assert.equal(run("tape", { in: "0.1\n0.2\n(1,000.00)" }), "Entries: 3\nTotal: -999.70");
  assert.equal(run("gaps", { in: "1 2 2 4 8" }), "Range: 1-8\nMissing: 3, 5-7\nDuplicated: 2");
  assert.match(run("iban", { in: "GB82 WEST 1234 5698 7654 32" }), /correct/);
  assert.match(run("iban", { in: "GB82 WEST 1234 5698 7654 33" }), /WRONG/);
  assert.match(run("luhn", { in: "4111 1111 1111 1111" }), /Passes/);
});

test("network", () => {
  const out = run("subnet", { in: "192.168.1.10/24" });
  assert.match(out, /Network: 192.168.1.0\/24/);
  assert.match(out, /Usable addresses: 254/);
  assert.match(run("subnet", { in: "10.0.0.1/0" }), /Broadcast: 255.255.255.255/);
  assert.throws(() => run("subnet", { in: "10.0.0.256/8" }), /IPv4/);
  assert.match(run("chmod", { in: "640" }), /^rw-r-----/);
});

test("random and tokens", () => {
  assert.match(run("password", { length: "30", set: "digits" }), /^\d{30}\n/);
  assert.match(run("uuid", { n: "1" }), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(run("dice", { lo: "7", hi: "7" }), 7);
  assert.match(run("jwt-decode", { in: "eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjB9.x" }), /NOT CHECKED[\s\S]*exp: 1970/);
});

test("compare, patterns and detection", () => {
  assert.equal(run("diff", { a: "a\nb\nc", b: "a\nc\nd" }), "  a\n- b\n  c\n+ d");
  assert.match(run("lists", { a: "1\n2", b: "2\n3" }), /Only in first \(1\):\n1[\s\S]*In both \(1\):\n2/);
  assert.equal(run("extract", { in: "to a@b.co and a@b.co", kind: "email addresses" }), "a@b.co");
  assert.equal(run("defang", { in: "https://evil.example.com", dir: "defang" }), "hxxps://evil[.]example[.]com");
  assert.equal(run("detect", { in: "10.0.0.0/8" }), "IPv4 network");
  assert.equal(run("detect", { in: '{"a":1}' }), "JSON");
  assert.equal(run("detect", { in: "hello there" }), "Not recognised");
  const detect = tools.find((t) => t.id === "detect");
  for (const s of ["10.0.0.1", "1700000000", "aGVsbG8gd29ybGQ="])
    for (const link of detect.links({ in: s })) assert.ok(tools.some((t) => t.id === link.id));
});

test("legal, accounting, web and reference", () => {
  check([
    ["number-lines", { prefix: "EX-", start: "9", width: "3", in: "a\nb" }, "EX-009  a\nEX-010  b"],
    ["tax", { amount: "100", rate: "14.975", mode: "before tax" }, "Before tax: 100.00\nTax: 14.98\nTotal: 114.98"],
    ["tax", { amount: "114.98", rate: "14.975", mode: "amount includes tax" }, "Before tax: 100.00\nTax: 14.98\nTotal: 114.98"],
    ["percent", { a: "80", b: "100" }, "Difference: 20.00\nChange: 25.00%"],
    ["trim", { in: "  a   b \n\n c " }, "a b\nc"],
    ["http-status", { q: "404" }, "404 Not Found"],
  ]);
  assert.match(run("bytes", { in: "1", unit: "MiB" }), /KiB: 1024\n/);
  assert.match(run("colour", { in: "#000000" }), /white: 21.00:1/);
  assert.match(run("url-parts", { in: "https://u@x.test/p?a=1" }), /Query a = 1[\s\S]*user name/);
});

test("streaming SHA-256 agrees with Node", async () => {
  const { createHash, randomBytes } = await import("node:crypto");
  const { Sha256 } = await import("./static/sha256.js");
  for (const n of [0, 1, 55, 56, 63, 64, 65, 1000, 3 * (1 << 20) + 7]) {
    const data = randomBytes(n);
    const sum = new Sha256();
    for (let i = 0; i < n; i += 4093) sum.update(data.subarray(i, i + 4093));
    assert.equal(sum.hex(), createHash("sha256").update(data).digest("hex"), "length " + n);
  }
  const file = Object.assign(new Blob(["abc"]), { name: "a.txt" });
  assert.match(await run("file-hash", { file, expected: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  a.txt" }), /\nMATCHES/);
  assert.match(await run("file-hash", { file, expected: "0".repeat(64) }), /DOES NOT MATCH/);
});

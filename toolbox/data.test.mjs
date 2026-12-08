import { test } from "node:test";
import assert from "node:assert/strict";
import { check, run } from "./tests_helper.mjs";
import { parseTOML, jsonPath, decodeBinary } from "./static/g-data.js";

test("data tools", async () => {
  await check([
    ["json-repair", { in: "{a: 'x', // c\n b: True,}" }, /"a": "x",\s+"b": true[\s\S]*trailing commas/],
    ["json-path", { in: '{"s":{"b":[{"t":1},{"t":2}]}}', path: "$.s.b[-1].t" }, "[\n  2\n]"],
    ["json-types", { in: '{"a":1,"b":[{"c":"x"}]}', lang: "TypeScript" }, /interface BItem[\s\S]*b: BItem\[\];/],
    ["json-types", { in: '{"a":1.5}', lang: "Go" }, /A float64 `json:"a"`/],
    ["jsonl", { in: '{"a":1}\n{"a":2}', filter: "2", to: "JSON Lines" }, '{"a":2}'],
    ["csv-doctor", { in: "a,b\n=1+1,2\n3" }, /formula[\s\S]*Row 3: 1 columns/],
    ["csv-columns", { in: "a,b\n1,2", columns: "b,a" }, "b,a\n2,1"],
    ["csv-merge", { in: "a\n1", other: "b\n2", mode: "merge by column name" }, "a,b\n1,\n,2"],
    ["sql-format", { in: "select a, b from t where x = 'a  b' and y=1" }, "SELECT a, b\nFROM t\nWHERE x = 'a  b'\n  AND y = 1"],
    ["beautify", { in: "a{color:red;}", lang: "CSS", mode: "beautify" }, "a{\n  color:red;\n}"],
    ["protobuf", { in: "08 96 01 12 02 68 69" }, '1: varint 150\n2: string "hi"'],
    ["config-json", { in: "[s]\nk = v", kind: "INI" }, /"s": \{\s+"k": "v"/],
  ]);
  assert.deepEqual(parseTOML('t = 1_000\n[a.b]\nc = ["x", { d = true }] # n\n[[e]]\nf = 1979-05-27\n[[e]]\nf = """\nhi"""'),
    { t: 1000, a: { b: { c: ["x", { d: true }] } }, e: [{ f: "1979-05-27" }, { f: "hi" }] });
  assert.throws(() => parseTOML("a=1\na=2"), /defined twice/);
  parseTOML("[__proto__]\npolluted = 1");
  assert.equal({}.polluted, undefined);
  assert.deepEqual(jsonPath({ a: { n: 1, b: { n: 2 } } }, "$..n"), [1, 2]);
  assert.match(decodeBinary("a161610 1".replace(" ", ""), "CBOR"), /"a": 1/);
  assert.match(decodeBinary("81a16101", "MessagePack"), /"a": 1/);
});

test("encode and hash tools", async () => {
  await check([
    ["base32", { in: "foobar", dir: "encode" }, "MZXW6YTBOI======"],
    ["base32", { in: "MZXW6YTBOI======", dir: "decode" }, "foobar"],
    ["base58", { in: "hello", dir: "encode" }, "Cn8eVZg"],
    ["base58", { in: "Cn8eVZg", dir: "decode" }, "hello"],
    ["base85", { in: "Man ", dir: "encode" }, "9jqo^"],
    ["base85", { in: "9jqo^", dir: "decode" }, "Man "],
    ["unicode-escape", { in: "\\u00e9 U+2713", dir: "decode" }, "é ✓"],
    ["hex-dump", { in: "AB" }, /^00000000  41 42 +\|AB\|$/],
    ["unwrap-link", { in: "https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.test%2Fa&data=x" }, /^https:\/\/example.test\/a\n/],
    ["cipher", { in: "abc", cipher: "Caesar", key: "3" }, "def"],
    ["hash-id", { in: "d41d8cd98f00b204e9800998ecf8427e" }, /MD5/],
  ]);
  const files = [Object.assign(new Blob(["abc"]), { name: "a" })];
  const manifest = await run("folder-manifest", { files, old: "" });
  assert.match(manifest, /^ba7816bf.*  a$/);
  assert.match(await run("folder-manifest", { files, old: "0".repeat(64) + "  gone" }), /Added \(1\):\na\n\nRemoved \(1\):\ngone/);
});

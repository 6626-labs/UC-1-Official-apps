import { test } from "node:test";
import assert from "node:assert/strict";
import { check } from "./tests_helper.mjs";
import { inWords, slug } from "./static/g-text.js";
import { ignored, patternLibrary } from "./static/g-pattern.js";

test("text tools", async () => {
  await check([
    ["line-tools", { in: "a\nb", op: "add prefix", extra: "- " }, "- a\n- b"],
    ["suspicious", { in: "ab‮c раypal" }, /column 3: U\+202E RTL override\nline 1: "раypal" mixes Latin and Cyrillic/],
    ["pdf-cleanup", { in: "“ﬁne” infor-\nmation\nhere" }, '"fine" information here'],
    ["pseudonymise", { in: "Bob b@x.io 10.0.0.1 b@x.io", names: "Bob", map: "leave out" }, "NAME-1 EMAIL-1 IP-1 EMAIL-1"],
    ["slug", { in: "Été 2026!\nÉté 2026!", kind: "slug" }, "ete-2026\nete-2026-2"],
    ["spelling", { in: "a1" }, "Alfa One"],
    ["quote-check", { quote: "we never agreed", in: "He said: we never, agreed." }, /^FOUND/],
    ["quote-check", { quote: "we never agreed", in: "we always agreed" }, /2 of 3 words/],
  ]);
  const cases = [["0", "English", "zero"], ["1234", "English", "one thousand two hundred thirty-four"],
    ["71", "French", "soixante et onze"], ["80", "French", "quatre-vingts"], ["81", "French", "quatre-vingt-un"],
    ["200", "French", "deux cents"], ["201", "French", "deux cent un"], ["80000", "French", "quatre-vingt mille"], ["1001", "French", "mille un"]];
  for (const [n, lang, want] of cases) assert.equal(inWords(n, lang, "plain"), want, n);
  assert.equal(inWords("1,500.5", "English", "cheque"), "One thousand five hundred dollars and 50/100");
  assert.equal(slug("A/B c"), "a-b-c");
});

test("compare and pattern tools", async () => {
  await check([
    ["word-diff", { a: "the old cat", b: "the new cat", by: "word" }, "the [-old-]{+new+} cat"],
    ["struct-diff", { a: '{"a":1,"b":[1]}', b: '{"b":[2],"a":1}', format: "JSON" }, "changed $.b[0]: 1 → 2"],
    ["clause-diff", { a: "1. Pay now.\n2. Leave.", b: "(a) Pay\nnow. (b) Leave." }, "  Pay now.\n  Leave."],
    ["csv-diff", { a: "id,v\n1,a\n2,b", b: "id,v\n1,z\n3,c", key: "id" }, /Only in first \(1\):\n2[\s\S]*1: v a → z/],
    ["patch", { mode: "apply", a: "a\nb\nc", b: "@@ -2,1 +2,1 @@\n-b\n+B" }, "a\nB\nc"],
    ["regex-explain", { in: "^\\d{2,}$" }, /start[\s\S]*a digit[\s\S]*repeat 2 to any number of times[\s\S]*end/],
    ["re2-check", { in: "(?=a)" }, /lookahead/],
  ]);
  const made = await (await import("./tests_helper.mjs")).run("patch", { mode: "make", a: "x\ny", b: "x\nz" });
  await check([["patch", { mode: "apply", a: "x\ny", b: made }, "x\nz"]]);
  await check([["byte-diff", { a: new Blob(["abc"]), b: new Blob(["abd"]) }, /offset 0x2: 63 \/ 64/]]);
  for (const p of patternLibrary) assert.match(p.example, new RegExp(p.pattern), p.name);
  assert.equal(ignored("*.log\n!keep.log", "a/keep.log").ignored, false);
  assert.equal(ignored("build/", "build/x.o").ignored, true);
  assert.equal(ignored("build/", "build"), null);
  assert.equal(ignored("/a/*.c", "z/a/x.c"), null);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { splitAddresses, parseAddress, formatAddress, complete, formatSize, initials, normalizeURL, chunks, visibleRange, flattenFolders, textToHTML } from "../src/logic.js";

test("address lists split on commas outside quotes", () => {
  assert.deepEqual(splitAddresses('Ada <ada@x.org>, "Doe, Jane" <jane@x.org>; bob@x.org'), ["Ada <ada@x.org>", '"Doe, Jane" <jane@x.org>', "bob@x.org"]);
  assert.deepEqual(splitAddresses(" , "), []);
});

test("addresses parse and format", () => {
  assert.deepEqual(parseAddress('"Doe, Jane" <jane@x.org>'), { name: "Doe, Jane", addr: "jane@x.org" });
  assert.deepEqual(parseAddress("bob@x.org"), { name: "", addr: "bob@x.org" });
  assert.equal(parseAddress("not an address"), null);
  assert.equal(parseAddress("a@b"), null);
  assert.equal(formatAddress({ name: "Doe, Jane", addr: "jane@x.org" }), '"Doe, Jane" <jane@x.org>');
  assert.equal(formatAddress({ name: "Ada", addr: "ada@x.org" }), "Ada <ada@x.org>");
});

test("completion ranks prefix matches and skips chosen ones", () => {
  const cs = [
    { n: "Grace Hopper", a: "grace@navy.mil", c: 1, t: "2026-01-01T00:00:00Z" },
    { n: "Ada Lovelace", a: "ada@example.org", c: 5, t: "2026-02-01T00:00:00Z" },
    { n: "Linus", a: "torvalds@kernel.org", c: 9, t: "2026-03-01T00:00:00Z" },
  ];
  assert.deepEqual(complete(cs, "ho").map((c) => c.a), ["grace@navy.mil"]);
  assert.deepEqual(complete(cs, "a").map((c) => c.a), ["ada@example.org", "torvalds@kernel.org", "grace@navy.mil"]);
  assert.equal(complete(cs, "ada")[0].a, "ada@example.org");
  assert.deepEqual(complete(cs, "ada", ["ada@example.org"]), []);
  assert.deepEqual(complete(cs, ""), []);
});

test("sizes, initials, links, chunks", () => {
  assert.equal(formatSize(512), "512 bytes");
  assert.equal(formatSize(2500), "3 KB");
  assert.equal(formatSize(4_200_000), "4.2 MB");
  assert.equal(initials("Ada Lovelace"), "AL");
  assert.equal(initials("", "bob@x.org"), "BO");
  assert.equal(normalizeURL("example.com"), "https://example.com");
  assert.equal(normalizeURL("javascript:alert(1)"), "");
  assert.equal(normalizeURL("a@b.co"), "mailto:a@b.co");
  assert.deepEqual(chunks(10, 4), [[0, 4], [4, 8], [8, 10]]);
  assert.deepEqual(chunks(0, 4), [[0, 0]]);
});

test("virtual list range and folder flattening", () => {
  assert.deepEqual(visibleRange(0, 300, 60, 100, 2), [0, 7]);
  assert.deepEqual(visibleRange(6000, 300, 60, 100, 2), [98, 100]);
  const flat = flattenFolders([{ path: "A", children: [{ path: "A/B" }] }, { path: "C" }]);
  assert.deepEqual(flat.map((f) => f.path + f.depth), ["A0", "A/B1", "C0"]);
  assert.equal(textToHTML("a <b>\n\nc"), "<div>a &lt;b&gt;</div><div><br></div><div>c</div>");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { check, tools } from "./tests_helper.mjs";
import { minifySVG, calculate } from "./static/g-misc.js";

test("numbers, reference and builders", async () => {
  await check([
    ["bits", { in: "-1", width: "8" }, /1111 ?1111|11111111[\s\S]*Unsigned: 255\nSigned \(two's complement\): -1/],
    ["float", { in: "0.5", size: "32-bit" }, /0x3f000000/],
    ["units", { in: "1 mile", kind: "length" }, /1609.344 m\n1.609344 km/],
    ["units", { in: "212 F", kind: "temperature" }, /^100 °C/],
    ["ratio", { kind: "simplify A:B", a: "1920", b: "1080" }, "16:9"],
    ["calc", { in: "(0xff & 0x0f) << 2" }, /^60\n/],
    ["calc", { in: "2 ** 3 ** 2 - 1" }, /^511\n/],
    ["colour-formats", { in: "#ff0000" }, /hsl\(0, 100%, 50%\)/],
    ["contrast", { a: "#000000", b: "#ffffff" }, /21.00:1/],
    ["ascii", { q: "0x41" }, / 65  0x41  A/],
    ["mask-table", { q: "/24 " }, /255.255.255.0/],
    ["connection", { in: "postgresql://u:p@h:5/db", kind: "PostgreSQL" }, /Password: \(present, hidden\)/],
    ["auth-header", { in: "", user: "a", password: "b" }, "Authorization: Basic YTpi"],
    ["robots", { kind: "robots.txt", in: "Disallow: /" }, /before any User-agent[\s\S]*whole site/],
    ["openssl-explain", { in: "openssl req -x509 -nodes" }, /do NOT encrypt/],
  ]);
  assert.throws(() => calculate("constructor"), /Unexpected/);
  assert.doesNotMatch(minifySVG('<svg onload="x()"><script>y()</script><!--c--><g/></svg>'), /script|onload|<!--/);
});

test("every tool is well formed", () => {
  for (const t of tools) {
    assert.match(t.id, /^[a-z0-9-]{1,40}$/, t.id);
    assert.ok(t.group && t.name, t.id);
    assert.ok(typeof t.render === "function" || (typeof t.run === "function" && Array.isArray(t.inputs)), t.id);
  }
  assert.equal(new Set(tools.map((t) => t.id)).size, tools.length, "duplicate ids");
});

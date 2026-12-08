import { test } from "node:test";
import assert from "node:assert/strict";
import { check } from "./tests_helper.mjs";
import { cronNext, zoned } from "./static/g-time.js";
import { parseIP, formatIP } from "./static/g-network.js";

test("time tools", async () => {
  assert.equal(zoned("2026-07-01 12:00", "America/Montreal").toISOString(), "2026-07-01T16:00:00.000Z");
  assert.equal(zoned("2026-01-01 12:00", "America/Montreal").toISOString(), "2026-01-01T17:00:00.000Z");
  const next = (e) => cronNext(e, new Date("2026-12-08T10:00:00Z"), 2).map((d) => d.toISOString().slice(0, 16));
  assert.deepEqual(next("*/15 9-10 * * mon-fri"), ["2026-12-08T10:15", "2026-12-08T10:30"]);
  assert.deepEqual(next("0 0 1 1 *"), ["2027-01-01T00:00", "2028-01-01T00:00"]);
  assert.deepEqual(next("0 0 13 * fri"), ["2026-12-11T00:00", "2026-12-13T00:00"]);
  assert.deepEqual(next("0 0 30 2 *"), []);
  await check([
    ["forensic-time", { in: "133800000000000000" }, /Windows FILETIME: 2024-/],
    ["deadline", { start: "2026-12-23", days: "2", kind: "business days", holidays: "2026-12-25", rule: "keep it as counted" }, /^Deadline: 2026-12-28 \(Monday\)/],
    ["deadline", { start: "2026-12-04", days: "1", kind: "calendar days", holidays: "", rule: "if it falls on a closed day, move to the next open day" }, /^Deadline: 2026-12-07/],
    ["retention", { in: "C, 2024-02-29, 1 year" }, "C: 2024-02-29 + 1 year = 2025-02-28"],
    ["duration", { in: "PT1H30M", start: "2026-01-01T00:00:00Z" }, /5400\nEnds: 2026-01-01T01:30:00.000Z/],
    ["log-timeline", { a: "2026-01-01 00:00:05 b", b: "1.2.3.4 - - [01/Jan/2026:00:00:01 +0000] \"GET /\" 200 1", c: "", zone: "assume UTC" }, /^2026-01-01T00:00:01.000Z  \[2\][^\n]*\n2026-01-01T00:00:05.000Z  \[1\]/],
    ["ics", { in: "BEGIN:VEVENT\nSUMMARY:Lunch\\, then\n  work\nEND:VEVENT" }, "VEVENT\n  SUMMARY: Lunch, then work"],
  ]);
});

test("network tools", async () => {
  for (const [a, b] of [["2001:0db8:0000:0000:0000:ff00:0042:8329", "2001:db8::ff00:42:8329"], ["::", "::"], ["::1", "::1"], ["fe80::", "fe80::"], ["::ffff:10.0.0.1", "::ffff:a00:1"]])
    assert.equal(formatIP(6, parseIP(a).n), b);
  assert.throws(() => parseIP("1::2::3"));
  await check([
    ["ipv6", { in: "fe80::1/64" }, /Type: link-local\nNetwork: fe80::\/64/],
    ["cidr-sets", { a: "10.0.0.0/25 10.0.0.128/25", b: "", op: "merge" }, "10.0.0.0/24"],
    ["cidr-sets", { a: "10.0.0.0/24", b: "10.0.0.0/26", op: "subtract B from A" }, "10.0.0.64/26\n10.0.0.128/25"],
    ["cidr-sets", { a: "10.0.0.0/24", b: "10.0.0.5", op: "does A contain B" }, /Everything/],
    ["ip-range", { a: "10.0.0.1", b: "10.0.0.4" }, /^10.0.0.1\/32\n10.0.0.2\/31\n10.0.0.4\/32/],
    ["vlsm", { net: "10.0.0.0/24", in: "b, 20\na, 100" }, /a,100,10.0.0.0\/25[\s\S]*b,20,10.0.0.128\/27/],
    ["mac", { in: "02-00-5E-10-00-00" }, /Locally administered/],
    ["transfer-time", { size: "1", unit: "GB", rate: "8", eff: "100", }, /^0 h 16 min 40 s/],
    ["raid", { disks: "4", size: "4", level: "RAID 5" }, /^Usable: 12 TB/],
    ["dns-record", { in: "v=spf1 include:a.com +all" }, /WARNING/],
    ["dns-record", { in: "v=DMARC1; p=none" }, /monitoring only/],
    ["log-parser", { in: "<11>Jan  2 03:04:05 h app: boom\nplain", filter: "err" }, /1 of 2 lines[\s\S]*h\terr\tapp: boom/],
    ["acl", { in: "10.1.0.0/16" }, /10.1.0.0 0.0.255.255   \(netmask 255.255.0.0\)/],
  ]);
});

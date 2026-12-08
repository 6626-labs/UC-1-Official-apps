import { test } from "node:test";
import assert from "node:assert/strict";
import { check, run } from "./tests_helper.mjs";
import { plusCode, utm, mgrs, distance, sun, toSheets, fromSheets } from "./static/g-journal.js";
import { validate } from "./static/g-office.js";

test("journalism tools", async () => {
  assert.equal(plusCode(47.365590, 8.524997), "8FVC9G8F+6X");
  const u = utm(45.5017, -73.5673);
  assert.equal(u.zone, 18);
  assert.ok(Math.abs(u.easting - 611900) < 200 && Math.abs(u.northing - 5039600) < 300, JSON.stringify(u));
  assert.match(mgrs(u), /^18T XR \d{5} \d{5}$/);
  assert.ok(Math.abs(distance([45.5017, -73.5673], [48.8566, 2.3522]).km - 5500) < 30);
  const noon = sun(new Date("2026-06-21T16:56:00Z"), 45.5, -73.567);
  assert.ok(Math.abs(noon.elevation - 67.9) < 0.5 && Math.abs(noon.azimuth - 180) < 3, JSON.stringify(noon));
  await check([
    ["coords", { in: "45°30'6\"N 73°34'2\"W" }, /Decimal: 45.501667, -73.567222/],
    ["post-time", { in: "https://x.com/u/status/1541815603606036480" }, /Twitter snowflake: 2022-06-28/],
    ["stats", { kind: "margin of error", a: "1000", b: "" }, /±3.10 points/],
    ["captions", { in: "00:00:01,500 --> 00:00:02,000", seconds: "-1" }, "00:00:00,500 --> 00:00:01,000"],
  ]);
  const data = new Uint8Array(2000).map((_, i) => i % 251);
  const parts = await toSheets(data, "a b.bin");
  assert.ok(parts.length > 1);
  assert.deepEqual((await fromSheets([...parts].reverse())).bytes, data);
  await assert.rejects(fromSheets(parts.slice(1)), /missing code 1/);
});

test("legal tools", async () => {
  await check([
    ["defined-terms", { in: 'Acme Inc. (the "Supplier") and ("Unused"). The Supplier ships.' }, /Defined \(2\): Supplier, Unused\nDefined but unused: Unused/],
    ["cross-refs", { in: "1. A\n2. See section 5.\n4. C" }, /4 follows 2[\s\S]*not here: 5/],
    ["leftovers", { in: "Pay [amount] by ____ TBD" }, /bracketed[\s\S]*blank[\s\S]*placeholder/],
    ["billing", { in: "Call 9:00-9:20\nDraft 1h 1m", increment: "6", rate: "100" }, /Total billed: 1.50 h\nAmount: 150.00/],
    ["interest", { principal: "1000", in: "2025-01-01, 10", end: "2027-01-01", method: "simple" }, /Interest: 200.00/],
    ["interest", { principal: "1000", in: "2025-01-01, 10", end: "2027-01-01", method: "compound yearly" }, /Interest: 210.00/],
    ["exhibit-list", { in: "2026-02-01 b\n2026-01-01 a", prefix: "R-", start: "1", order: "by date" }, "exhibit,date,description\nR-1,2026-01-01,a\nR-2,2026-02-01,b"],
  ]);
  assert.match(await run("exhibit-schedule", { files: [Object.assign(new Blob(["abc"]), { name: "a.txt" })], prefix: "P-", start: "1" }), /P-001,a.txt,3,,ba7816bf/);
});

test("accounting tools", async () => {
  for (const [kind, value, ok] of [["ABA routing", "011000015", true], ["ABA routing", "011000016", false], ["SIN", "046 454 286", true], ["LEI", "5493001KJTIIGC8Y1R12", true],
    ["ISIN", "US0378331005", true], ["CUSIP", "037833100", true], ["VIN", "1M8GDM9AXKP042788", true], ["BIC", "DEUTDEFF", true]])
    assert.equal(/^valid/.test(validate(kind, value)), ok, kind + " " + value);
  const data = "date,ref,amount\n2026-12-05,INV-1,5000\n2026-12-07,INV-1,5000\n2026-12-08,X,4900";
  await check([
    ["duplicate-pay", { in: data, amount: "", date: "", ref: "" }, /2,3,5000,same amount and reference/],
    ["journal-flags", { in: data, amount: "", date: "", threshold: "5000" }, /round thousands; weekend[\s\S]*just under 5000/],
    ["foot", { in: "acct,debit,credit\na,10,\nb,,10\nTotal,10,11" }, /debit: 10.00  agrees[\s\S]*DOES NOT AGREE[\s\S]*BALANCES/],
    ["reconcile", { a: "date,amount\n2026-01-01,5\n2026-01-02,7", b: "date,amount\n2026-01-03,5", days: "3" }, /Matched: 1\nUnmatched: 1/],
    ["sampling", { in: data, method: "monetary unit", size: "2", seed: "s", column: "" }, /Selected: 2/],
    ["benford", { in: data, column: "" }, /too few/],
    ["schedules", { kind: "loan (monthly payments)", cost: "1200", rate: "0", periods: "12", salvage: "" }, /12,100.00,0.00,100.00,0.00$/],
    ["schedules", { kind: "straight-line depreciation", cost: "100", rate: "", periods: "3", salvage: "" }, /3,33.34,0.00$/],
    ["phone", { in: "514 555 0100" }, /\+15145550100[\s\S]*\(514\) 555-0100/],
  ]);
  const sample = { in: data, method: "random", size: "2", seed: "abc", column: "" };
  assert.equal(await run("sampling", sample), await run("sampling", sample));
});

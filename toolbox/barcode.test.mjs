import { test } from "node:test";
import assert from "node:assert/strict";
import { check } from "./tests_helper.mjs";
import { wifiPayload, digitalLink, epcPayload, decodePayment, assetTags } from "./static/g-barcode.js";

test("barcode helpers", async () => {
  await check([
    ["check-digit", { in: "4006381333931" }, "EAN-13 / GTIN-13 / ISBN-13: correct"],
    ["check-digit", { in: "400638133393" }, /UPC-A.*WRONG|Add check/],
    ["check-digit", { in: "0-306-40615-2" }, "ISBN-10: correct"],
    ["check-digit", { in: "0317-8471" }, "ISSN: correct"],
    ["gs1", { in: "(01)09506000134352(17)261231(10)AB1" }, /GTIN: 09506000134352\n\(17\) Expiry: 261231   \(2026-12-31\)\n\(10\) Batch or lot: AB1/],
    ["gs1", { in: "]d2010950600013435210AB\x1d21X9" }, /\(10\) Batch or lot: AB\n\(21\) Serial number: X9/],
    ["label-size", { kind: "1D", modules: "95", x: "0.33", dpi: "300" }, /37.95 mm/],
    ["payment-decode", { in: "BCD\n002\n1\nSCT\n\nMe\nDE89370400440532013000\nEUR5" }, /Payee: Me/],
  ]);
  assert.equal(wifiPayload("a;b", "p:w", "WPA"), String.raw`WIFI:T:WPA;S:a\;b;P:p\:w;;`);
  const link = digitalLink("(01)09506000134352(10)AB1(17)261231", "id.example.com");
  assert.equal(link, "https://id.example.com/01/09506000134352/10/AB1?17=261231");
  assert.equal(digitalLink(link), "(01)09506000134352(10)AB1(17)261231");
  assert.match(decodePayment(epcPayload("A", "DE89 3704 0044 0532 0130 00", "1.5", "r")), /EUR1.5/);
  assert.deepEqual(assetTags("A", "1", "2"), ["A0000017", "A0000024"]);
});

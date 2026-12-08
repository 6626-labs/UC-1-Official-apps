import { test } from "node:test";
import { check } from "./tests_helper.mjs";

test("token and password tools", async () => {
  await check([
    ["identify", { in: "-----BEGIN CERTIFICATE-----" }, /Decode certificates/],
    ["identify", { in: "AKIAABCDEFGHIJKLMNOP" }, /AWS access key/],
    ["strength", { in: "password1234" }, /^Weak/],
    ["strength", { in: "v9#Kq!2mZr@8Lw$e5Tn" }, /^Strong/],
    ["saml", { in: "PHNhbWw+PC9zYW1sPg==" }, /NOT CHECKED\n\n<saml>\n<\/saml>/],
  ]);
});

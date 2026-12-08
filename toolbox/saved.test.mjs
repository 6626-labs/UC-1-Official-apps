import { test } from "node:test";
import assert from "node:assert/strict";
import { tools } from "./tests_helper.mjs";
import { runRecipe, chainable } from "./static/tools-saved.js";
import { secretKind } from "./static/secrets.js";

test("recipes chain tools and name the failing step", async () => {
  const out = await runRecipe(tools, [{ id: "base64", options: { dir: "decode" } }, { id: "json-minify" }], "eyAiYSI6IDEgfQ==");
  assert.equal(out, '{"a":1}');
  await assert.rejects(runRecipe(tools, [{ id: "json-minify" }], "{"), /Step 1 \(JSON minify\)/);
  assert.ok(tools.filter(chainable).length > 10);
});

test("secrets are recognised", () => {
  assert.equal(secretKind("-----BEGIN PRIVATE KEY-----"), "private key");
  assert.equal(secretKind("4111 1111 1111 1111"), "card number");
  assert.equal(secretKind("invoice 1234567"), "");
});

test("the page never builds markup from input", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  for (const name of await readdir("static")) {
    if (!name.endsWith(".js")) continue;
    assert.doesNotMatch(await readFile("static/" + name, "utf8"), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|localStorage|sessionStorage|indexedDB/, name);
  }
});

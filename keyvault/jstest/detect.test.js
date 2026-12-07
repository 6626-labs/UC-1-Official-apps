// Tests for static/detect.js: node --test keyvault/jstest/*.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const KV = require("../static/detect.js");

test("recognises common key prefixes", () => {
  const cases = [
    ["sk-ant-api03-" + "a".repeat(40), "anthropic", "ANTHROPIC_API_KEY"],
    ["sk-proj-" + "b".repeat(40), "openai", "OPENAI_API_KEY"],
    ["sk-" + "c".repeat(48), "openai", "OPENAI_API_KEY"],
    ["ghp_" + "d".repeat(36), "github", "GITHUB_TOKEN"],
    ["github_pat_" + "e".repeat(60), "github", "GITHUB_TOKEN"],
    ["glpat-" + "f".repeat(20), "gitlab", "GITLAB_TOKEN"],
    ["AKIAIOSFODNN7EXAMPLE", "aws", "AWS_ACCESS_KEY_ID"],
    ["xoxb-123-456-abcdef", "slack", "SLACK_BOT_TOKEN"],
    ["hf_" + "g".repeat(34), "huggingface", "HF_TOKEN"],
    ["SG." + "h".repeat(22) + "." + "i".repeat(43), "sendgrid", "SENDGRID_API_KEY"],
    ["AIza" + "j".repeat(35), "google-ai", "GEMINI_API_KEY"],
    ["postgres://u:p@host/db", "database", "DATABASE_URL"],
    ["redis://localhost:6379", "database", "REDIS_URL"],
    ["mongodb+srv://u:p@cluster0.example.net", "mongodb", "MONGODB_URI"],
    ["dop_v1_" + "a1".repeat(32), "digitalocean", "DIGITALOCEAN_TOKEN"],
    ["AC" + "0".repeat(32), "twilio", "TWILIO_ACCOUNT_SID"]
  ];
  for (const [v, p, env] of cases) {
    const d = KV.detect(v);
    assert.ok(d, v);
    assert.equal(d.provider, p, v);
    assert.equal(d.env, env, v);
  }
});

test("flags live and test Stripe keys", () => {
  assert.equal(KV.detect("sk_live_" + "x".repeat(24)).mode, "live");
  assert.equal(KV.detect("sk_test_" + "x".repeat(24)).mode, "test");
  const pk = KV.detect("pk_live_" + "x".repeat(24));
  assert.equal(pk.provider, "stripe");
  assert.equal(pk.field, 0);
});

test("spots SSH keys, service accounts and unknown values", () => {
  assert.ok(KV.detect("-----BEGIN OPENSSH PRIVATE KEY-----\nabc").ssh);
  const sa = KV.detect(JSON.stringify({ type: "service_account", project_id: "demo", client_email: "a@b" }));
  assert.equal(sa.provider, "gcp-sa");
  assert.equal(KV.detect("hello world"), null);
  assert.equal(KV.detect(""), null);
});

test("parses .env files", () => {
  const text = [
    "# comment",
    "export OPENAI_API_KEY=sk-proj-abc # trailing",
    'QUOTED="a\\nb \\"c\\" \\$d"',
    "SINGLE='x # not a comment'",
    'MULTI="line1',
    'line2"',
    "EMPTY=",
    "not a line",
    "URL=postgres://u:p@h/db#frag"
  ].join("\r\n");
  const r = KV.parseDotenv(text);
  const m = Object.fromEntries(r.entries.map((e) => [e.key, e.value]));
  assert.equal(m.OPENAI_API_KEY, "sk-proj-abc");
  assert.equal(m.QUOTED, 'a\nb "c" $d');
  assert.equal(m.SINGLE, "x # not a comment");
  assert.equal(m.MULTI, "line1\nline2");
  assert.equal(m.EMPTY, "");
  assert.equal(m.URL, "postgres://u:p@h/db#frag");
  assert.deepEqual(r.skipped, [8]);
  assert.equal(r.entries.find((e) => e.key === "MULTI").line, 5);
});

test("groups multi-value presets", () => {
  const items = KV.groupDotenv(KV.parseDotenv([
    "AWS_SECRET_ACCESS_KEY=secret",
    "PORT=3000",
    "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE",
    "AWS_REGION=eu-west-1",
    "GITHUB_TOKEN=ghp_" + "a".repeat(36),
    "STRIPE_SECRET_KEY=sk_live_" + "b".repeat(24)
  ].join("\n")).entries);
  const aws = items.find((i) => i.provider === "aws");
  assert.deepEqual(aws.fields.map((f) => f.envVar), ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"]);
  assert.equal(aws.fields[1].secret, true);
  assert.equal(aws.fields[0].secret, false);
  const port = items.find((i) => i.name === "PORT");
  assert.equal(port.fields[0].secret, false);
  assert.equal(items.find((i) => i.provider === "github").fields[0].secret, true);
  assert.equal(items.length, 4);
});

test("counts days to expiry", () => {
  const today = new Date(2026, 11, 6);
  assert.equal(KV.daysUntil("2026-12-06", today), 0);
  assert.equal(KV.daysUntil("2027-01-05", today), 30);
  assert.equal(KV.daysUntil("2026-12-01", today), -5);
  assert.equal(KV.daysUntil("nope", today), null);
  assert.equal(KV.envName("my key!"), "MY_KEY");
});

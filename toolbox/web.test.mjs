import { test } from "node:test";
import assert from "node:assert/strict";
import { check } from "./tests_helper.mjs";
import { scrubHAR } from "./static/g-web.js";
import { listArchive } from "./static/g-files.js";

test("web tools", async () => {
  await check([
    ["url-clean", { in: "https://x.test/a?utm_source=z&id=1&fbclid=2" }, "https://x.test/a?id=1"],
    ["headers", { in: "Server: nginx/1.2\nStrict-Transport-Security: max-age=1" }, /present  strict[\s\S]*MISSING  content-security-policy[\s\S]*reveals a version/],
    ["csp", { in: "script-src 'unsafe-inline' *" }, /injected scripts[\s\S]*broad sources/],
    ["cookie", { in: "Set-Cookie: a=1; Secure" }, /no HttpOnly/],
    ["curl-code", { in: "curl -X PUT 'http://x/a' -H \"A: b c\" -d '{\"q\":1}'", lang: "JavaScript fetch" }, /"PUT"[\s\S]*"A": "b c"[\s\S]*body: "\{\\"q\\":1\}"/],
    ["curl-code", { in: "curl -u a:b http://x", lang: "Go" }, /Basic YTpi/],
    ["semver", { a: "1.4.0", b: "1.4.0-rc.1", range: "^1.2.0" }, /newer than[\s\S]*SATISFIES/],
    ["semver", { a: "2.0.0", b: "", range: "^1.2.0 || ~0.3" }, /does NOT satisfy/],
    ["semver", { a: "0.3.0", b: "", range: "^0.2.1" }, /NOT/],
    ["user-agent", { in: "Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari Edg/120.0" }, /Edge 120.0\nSystem: Windows NT 10.0/],
    ["docker-compose", { in: "docker run -d --name web -p 80:80 -e A=b --restart=always nginx:1 -g x" }, /web:\n    image: "nginx:1"\n    restart: "always"\n    ports:\n      - "80:80"[\s\S]*command:\n      - "-g"/],
    ["openapi", { in: '{"openapi":"3.1.0","paths":{"/a":{"get":{"responses":{"200":{}}}}}}' }, /GET     \/a/],
  ]);
  const har = { log: { entries: [{ request: { url: "https://x/?token=s3&a=1", headers: [{ name: "Authorization", value: "s3" }], postData: { text: "s3" } }, response: { content: { text: "s3" }, headers: [] } }] } };
  assert.ok(scrubHAR(har) >= 4);
  assert.doesNotMatch(JSON.stringify(har), /s3/);
});

// A stored (uncompressed) one-file ZIP with the given entry name.
const zip = (name) => {
  const n = Buffer.from(name), local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(n.length, 26);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(n.length, 28);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + n.length, 12);
  end.writeUInt32LE(30 + n.length, 16);
  return new Blob([local, n, central, n, end]);
};

test("file and security tools", async () => {
  const file = (data, name) => Object.assign(new Blob([data]), { name });
  await check([
    ["file-type", { file: file("%PDF-1.7", "photo.jpg") }, /PDF document[\s\S]*does not match/],
    ["file-type", { file: file("MZ\0\0", "invoice.pdf.exe") }, /double extension/],
    ["strings", { file: file("\0\0secret-string\0ab", "a"), min: "6" }, "secret-string"],
    ["doc-risk", { file: file("%PDF-1.4 /Open#41ction /JavaScript", "a.pdf") }, /JavaScript[\s\S]*on opening[\s\S]*NOT a malware/],
    ["email-headers", { in: "From: a@x.com\nReply-To: b@y.com\nReceived: by b; Tue, 8 Dec 2026 10:00:05 +0000\nReceived: by a; Tue, 8 Dec 2026 10:00:00 +0000\nAuthentication-Results: mx; spf=pass dkim=fail" }, /1\. by a\n2\. by b  \+5 s[\s\S]*SPF: pass\nDKIM: fail[\s\S]*different domain/],
    ["eml", { in: "Subject: hi\nContent-Type: multipart/mixed; boundary=b\n\n--b\nContent-Type: text/plain\n\nbody here\n--b\nContent-Type: application/x\nContent-Disposition: attachment; filename=a.bin\nContent-Transfer-Encoding: base64\n\nYWJj\n--b--\n", file: "" }, /body here[\s\S]*a.bin[\s\S]*ba7816bf/],
    ["indicators", { in: "hxxp://evil[.]com/a 10.0.0.1" }, /url,"http:\/\/evil.com\/a"\nipv4,"10.0.0.1"/],
    ["lookalike", { in: "paypal.com" }, /payqal|paypa1\.com/],
    ["secret-scan", { in: "ok\npassword = hunter2222", files: [] }, "line 2: password or secret assignment"],
    ["cvss", { in: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H" }, "Base score: 9.8 (Critical)"],
    ["cvss", { in: "CVSS:3.1/AV:N/AC:L/PR:L/UI:R/S:C/C:L/I:L/A:N" }, "Base score: 5.4 (Medium)"],
  ]);
  assert.match(await listArchive(zip("../evil.sh")), /1 entries[\s\S]*PATH TRAVERSAL, executable/);
  const elf = Buffer.alloc(64);
  elf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
  elf.writeUInt16LE(2, 16);
  elf.writeUInt16LE(183, 18);
  await check([["binary-header", { file: file(elf, "a") }, /Machine: ARM64/]]);
});

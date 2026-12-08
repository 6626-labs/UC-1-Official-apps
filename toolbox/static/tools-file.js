import { tool } from "./util.js";
import { Sha256 } from "./sha256.js";

export async function checksum(file, expected) {
  const want = expected.trim().toLowerCase().split(/\s+/)[0] || "";
  if (want && !/^[0-9a-f]{64}$/.test(want)) throw new Error("The expected value is not a SHA-256 (64 hex characters)");
  const sum = new Sha256();
  for (let at = 0; at < file.size; at += 1 << 20)
    sum.update(new Uint8Array(await file.slice(at, at + (1 << 20)).arrayBuffer()));
  const got = sum.hex();
  const verdict = !want ? "" : got === want ? "\nMATCHES the expected value." : "\nDOES NOT MATCH the expected value.";
  return `${file.name}\n${file.size} bytes\nSHA-256: ${got}${verdict}`;
}

export default [
  tool("Hashes", "file-hash", "Verify a download (file checksum)",
    (v) => (v.file ? checksum(v.file, v.expected) : ""),
    [{ id: "file", label: "File (stays in this browser; large files take a while)", file: true, raw: true },
      { id: "expected", label: "Expected SHA-256 (optional)", line: true }],
    { keywords: "sha256 checksum integrity iso" }),
];

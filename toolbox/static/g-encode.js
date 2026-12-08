import { tool, text, choice, lines, onDevice } from "./util.js";

const line = (id, label, value) => ({ id, label, value, line: true });
const utf8 = new TextEncoder();
const fromUTF8 = (b) => {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { throw new Error("The result is not UTF-8 text"); }
};
const dir = choice("dir", "Direction", ["encode", "decode"]);

const A32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const A58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base32(bytes) {
  let bits = 0, n = 0, out = "";
  for (const b of bytes) {
    n = ((n << 8) | b) & 0xfff;
    for (bits += 8; bits >= 5; bits -= 5) out += A32[(n >> (bits - 5)) & 31];
  }
  if (bits) out += A32[(n << (5 - bits)) & 31];
  return out + "=".repeat((8 - (out.length % 8)) % 8);
}

export function unbase32(s) {
  const t = s.toUpperCase().replace(/[\s=]/g, "");
  let bits = 0, n = 0;
  const out = [];
  for (const c of t) {
    const v = A32.indexOf(c);
    if (v < 0) throw new Error("Not valid Base32");
    n = ((n << 5) | v) & 0xfff;
    bits += 5;
    if (bits >= 8) { bits -= 8; out.push((n >> bits) & 255); }
  }
  return Uint8Array.from(out);
}

function base58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  for (; n; n /= 58n) out = A58[Number(n % 58n)] + out;
  let zeros = 0;
  while (bytes[zeros] === 0) zeros++;
  return "1".repeat(zeros) + out;
}

function unbase58(s) {
  const t = s.trim();
  let n = 0n;
  for (const c of t) {
    const v = A58.indexOf(c);
    if (v < 0) throw new Error("Not valid Base58");
    n = n * 58n + BigInt(v);
  }
  const out = [];
  for (; n; n >>= 8n) out.unshift(Number(n & 255n));
  for (let i = 0; t[i] === "1"; i++) out.unshift(0);
  return Uint8Array.from(out);
}

export function base85(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 4) {
    const chunk = [0, 1, 2, 3].map((k) => bytes[i + k] ?? 0);
    let n = chunk.reduce((v, b) => v * 256 + b, 0);
    const pad = Math.max(0, i + 4 - bytes.length);
    if (!n && !pad) { out += "z"; continue; }
    let group = "";
    for (let k = 0; k < 5; k++) { group = String.fromCharCode(33 + (n % 85)) + group; n = Math.floor(n / 85); }
    out += group.slice(0, 5 - pad);
  }
  return out;
}

export function unbase85(s) {
  const t = s.replace(/^\s*<~|~>\s*$/g, "").replace(/\s/g, "").replace(/z/g, "!!!!!");
  const out = [];
  for (let i = 0; i < t.length; i += 5) {
    const group = t.slice(i, i + 5), pad = 5 - group.length;
    if (pad === 4 || /[^!-u]/.test(group)) throw new Error("Not valid Ascii85");
    let n = [...group.padEnd(5, "u")].reduce((v, c) => v * 85 + c.charCodeAt(0) - 33, 0);
    if (n > 0xffffffff) throw new Error("Not valid Ascii85");
    out.push(...[24, 16, 8, 0].map((sh) => (n >>> sh) & 255).slice(0, 4 - pad));
  }
  return Uint8Array.from(out);
}

export function hexDump(bytes) {
  const out = [];
  for (let i = 0; i < Math.min(bytes.length, 65536); i += 16) {
    const row = [...bytes.subarray(i, i + 16)];
    out.push(`${i.toString(16).padStart(8, "0")}  ${row.map((b) => b.toString(16).padStart(2, "0")).join(" ").padEnd(47)}  |${row.map((b) => (b > 31 && b < 127 ? String.fromCharCode(b) : ".")).join("")}|`);
  }
  if (bytes.length > 65536) out.push("… only the first 64 KB are shown");
  return out.join("\n");
}

export function unwrapLink(raw) {
  let url = raw.trim();
  const steps = [];
  for (let i = 0; i < 6; i++) {
    let u;
    try { u = new URL(url); } catch { break; }
    let next = null;
    if (/safelinks\.protection\.outlook\.com$/i.test(u.hostname)) next = u.searchParams.get("url");
    else if (/(^|\.)google\.[a-z.]+$/i.test(u.hostname) && u.pathname === "/url") next = u.searchParams.get("q") || u.searchParams.get("url");
    else if (/^urldefense(\.proofpoint)?\.com$/i.test(u.hostname)) {
      const v3 = /\/v3\/__(.+?)__;/.exec(url);
      next = v3 ? v3[1] : u.searchParams.get("u")?.replace(/_/g, "/").replace(/-([0-9A-F]{2})/g, "%$1");
      if (next && !v3) next = decodeURIComponent(next);
    } else if (/(^|\.)facebook\.com$/i.test(u.hostname) && u.pathname === "/l.php") next = u.searchParams.get("u");
    else next = ["url", "u", "target", "redirect", "dest", "destination", "link"].map((k) => u.searchParams.get(k)).find((v) => /^https?:\/\//i.test(v || ""));
    if (!next) break;
    steps.push("Wrapped by " + u.hostname);
    url = next;
  }
  let host = "";
  try { host = new URL(url).hostname; } catch { throw new Error("Not a full web address"); }
  return [url, "", "Real host: " + host, ...(steps.length ? steps : ["No wrapper recognised"]), host.includes("xn--") ? "WARNING: internationalised host name, check for lookalikes" : ""].join("\n").trim();
}

const shift = (s, n) => s.replace(/[a-z]/gi, (c) => {
  const base = c <= "Z" ? 65 : 97;
  return String.fromCharCode(((c.charCodeAt(0) - base + n + 26) % 26) + base);
});

const pair = (id, name, enc, dec, extra) =>
  tool("Encode", id, name, (v) => (v.dir === "decode" ? fromUTF8(dec(v.in)) : enc(utf8.encode(v.in))), [text(), dir], extra);

export default [
  pair("base32", "Base32", base32, unbase32),
  pair("base58", "Base58", base58, unbase58, { keywords: "bitcoin" }),
  pair("base85", "Base85 (Ascii85)", base85, unbase85),
  tool("Encode", "hex-dump", "Hex dump", (v) => hexDump(utf8.encode(v.in))),
  tool("Encode", "base64-file", "File to Base64 and back", async (v) => {
    if (!v.file) return "";
    return v.file.slice(5, v.file.length).split(",")[1] ?? "";
  }, [{ id: "file", label: "File (up to a few MB)", file: true, accept: "" }]),
  tool("Encode", "unicode-escape", "Unicode escapes and code points", (v) => {
    if (v.dir === "decode") {
      return v.in.replace(/\\u\{([0-9a-f]{1,6})\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|U\+([0-9a-f]{4,6})/gi, (m, a, b, c, d) => {
        const n = parseInt(a || b || c || d, 16);
        return n <= 0x10ffff ? String.fromCodePoint(n) : m;
      });
    }
    return [v.in.split("").map((c) => (c.charCodeAt(0) > 126 || c < " " ? "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0") : c)).join(""),
      [...v.in].map((c) => "U+" + c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")).join(" ")].join("\n\n");
  }, [text(), dir]),
  tool("Encode", "mime", "Quoted-printable and mail headers", onDevice("mime"), [text(), choice("kind", "Kind", ["quoted-printable", "encoded words (=?utf-8?...)"])]),
  tool("Encode", "punycode", "Punycode domain names", onDevice("punycode"), [text("Domain names")], { keywords: "idn xn--" }),
  tool("Encode", "compress", "gzip, zlib and deflate", onDevice("compress"), [text("Text, or Base64 to decompress"), choice("kind", "Format", ["gzip", "zlib", "deflate"]), choice("dir", "Direction", ["compress", "decompress"])]),
  tool("Encode", "charset", "Text encoding and mojibake repair", onDevice("charset"), [text("Garbled text, or bytes as hex"), choice("mode", "Do", ["repair mojibake", "decode hex bytes"]), choice("charset", "Character set", ["Windows-1252", "ISO-8859-1", "ISO-8859-15", "Mac Roman", "UTF-16 LE"])]),
  tool("Encode", "cipher", "Classic ciphers", (v) => {
    if (v.cipher === "Caesar") return shift(v.in, Number(v.key) || 0);
    if (v.cipher === "ROT47") return v.in.replace(/[!-~]/g, (c) => String.fromCharCode(33 + ((c.charCodeAt(0) + 14) % 94)));
    const key = utf8.encode(v.key);
    if (!key.length) throw new Error("XOR needs a key");
    return hexDump(utf8.encode(v.in).map((b, i) => b ^ key[i % key.length]));
  }, [text(), choice("cipher", "Cipher", ["Caesar", "ROT47", "XOR"]), line("key", "Shift or key", "3")], { note: "Puzzles only: these protect nothing" }),
  tool("Encode", "unwrap-link", "Unwrap safe-links and tracking links", (v) => unwrapLink(v.in), [line("in", "Link")], { keywords: "outlook proofpoint redirect" }),
  tool("Hashes", "hash-more", "SHA-3, BLAKE2, CRC and integrity strings", onDevice("hash-more"), [text()], { keywords: "sri subresource crc32 blake" }),
  tool("Hashes", "password-hash", "Password hashes: bcrypt and Argon2", onDevice("password-hash"),
    [line("in", "Password"), line("hash", "Hash to check (blank makes new ones)")], { secret: true }),
  tool("Hashes", "hash-id", "Identify a hash by its shape", (v) => {
    const s = v.in.trim();
    const shapes = [[/^\$2[aby]\$/, "bcrypt"], [/^\$argon2/, "Argon2"], [/^\$6\$/, "SHA-512 crypt"], [/^\$5\$/, "SHA-256 crypt"], [/^\$1\$/, "MD5 crypt"], [/^\$y\$/, "yescrypt"],
      [/^[0-9a-f]{8}$/i, "CRC32"], [/^[0-9a-f]{32}$/i, "MD5, NTLM or MD4"], [/^[0-9a-f]{40}$/i, "SHA-1 or RIPEMD-160"], [/^[0-9a-f]{56}$/i, "SHA-224"],
      [/^[0-9a-f]{64}$/i, "SHA-256, SHA3-256 or BLAKE2b-256"], [/^[0-9a-f]{96}$/i, "SHA-384"], [/^[0-9a-f]{128}$/i, "SHA-512, SHA3-512 or BLAKE2b-512"]];
    return shapes.filter(([re]) => re.test(s)).map(([, n]) => n).join("\n") || "Not recognised";
  }, [line("in", "Hash")], { note: "Shape only: many algorithms look alike" }),
  tool("Hashes", "folder-manifest", "Folder manifest and comparison", async (v) => {
    if (!v.files?.length) return "";
    if (v.files.length > 2000) throw new Error("Up to 2000 files at a time");
    const { Sha256 } = await import("./sha256.js");
    const now = new Map();
    for (const f of v.files) {
      const sum = new Sha256();
      for (let at = 0; at < f.size; at += 1 << 20) sum.update(new Uint8Array(await f.slice(at, at + (1 << 20)).arrayBuffer()));
      now.set(f.webkitRelativePath || f.name, sum.hex());
    }
    const manifest = [...now].sort().map(([n, h]) => `${h}  ${n}`);
    if (!v.old.trim()) return manifest.join("\n");
    const before = new Map(lines(v.old).map((l) => /^([0-9a-f]{64}) [ *](.+)$/.exec(l)).filter(Boolean).map((m) => [m[2], m[1]]));
    const list = (title, names) => `${title} (${names.length}):\n${names.join("\n")}`;
    return [list("Added", [...now.keys()].filter((n) => !before.has(n))), list("Removed", [...before.keys()].filter((n) => !now.has(n))),
      list("Changed", [...now.keys()].filter((n) => before.has(n) && before.get(n) !== now.get(n)))].join("\n\n");
  }, [{ id: "files", label: "Files (choose several, all at once)", file: true, raw: true, multiple: true }, { id: "old", label: "Earlier manifest, to compare (optional)" }], { keywords: "checksum tree changes custody" }),
];

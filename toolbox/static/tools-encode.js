import { tool, text, choice } from "./util.js";

const utf8 = new TextEncoder();
const fromUTF8 = (bytes) => {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error("The result is not UTF-8 text"); }
};

export function b64encode(s) {
  let bin = "";
  for (const b of utf8.encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function b64decode(s) {
  let t = s.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(t) || t.replace(/=+$/, "").length % 4 === 1) throw new Error("Not valid Base64");
  t += "=".repeat((4 - (t.length % 4)) % 4);
  return fromUTF8(Uint8Array.from(atob(t), (c) => c.charCodeAt(0)));
}

const hexDecode = (s) => {
  const t = s.replace(/0x|[\s:,]/gi, "");
  if (t.length % 2 || !/^[0-9a-f]*$/i.test(t)) throw new Error("Not valid hex");
  return fromUTF8(Uint8Array.from(t.match(/../g) || [], (h) => parseInt(h, 16)));
};

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

const direction = choice("dir", "Direction", ["encode", "decode"]);
const pair = (id, name, enc, dec) =>
  tool("Encode", id, name, (v) => (v.dir === "decode" ? dec(v.in) : enc(v.in)), [text(), direction]);

export default [
  pair("base64", "Base64", b64encode, b64decode),
  pair("base64url", "Base64 URL-safe",
    (s) => b64encode(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), b64decode),
  pair("url", "URL encoding", encodeURIComponent, (s) => {
    try { return decodeURIComponent(s); } catch { throw new Error("Bad percent escape"); }
  }),
  pair("hex", "Hex", (s) => [...utf8.encode(s)].map((b) => b.toString(16).padStart(2, "0")).join(""), hexDecode),
  pair("html", "HTML entities",
    (s) => s.replace(/[&<>"']/g, (c) => entities[c]),
    (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] !== "#") return named[e] ?? m;
      const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return n <= 0x10ffff ? String.fromCodePoint(n) : m;
    })),
  tool("Encode", "rot13", "ROT13", (v) =>
    v.in.replace(/[a-z]/gi, (c) => String.fromCharCode(((c.charCodeAt(0) & 31) + 12) % 26 + 1 + (c.charCodeAt(0) & 96)))),
];

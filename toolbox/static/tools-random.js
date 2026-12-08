// getRandomValues works over plain HTTP; randomUUID and subtle do not.
import { tool, choice } from "./util.js";
import { b64decode } from "./tools-encode.js";

const line = (id, label, value) => ({ id, label, value, line: true });

// Unbiased: values past the last whole multiple of n are thrown away.
function below(n) {
  const buf = new Uint32Array(1);
  const limit = 2 ** 32 - (2 ** 32 % n);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % n;
}

const count = (s, max) => {
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`Use a whole number from 1 to ${max}`);
  return n;
};

const alphabets = {
  "letters, digits and symbols": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()-_=+[]{}",
  "letters and digits": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
  "no look-alikes": "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789",
  digits: "0123456789",
  hex: "0123456789abcdef",
};

function uuid() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

export default [
  tool("Passwords", "password", "Password generator", (v) => {
    const set = alphabets[v.set], n = count(v.length, 1024);
    const bits = Math.floor(n * Math.log2(set.length));
    return Array.from({ length: n }, () => set[below(set.length)]).join("") + `\n\nAbout ${bits} bits of randomness.`;
  }, [line("length", "Length", "24"), choice("set", "Characters", Object.keys(alphabets))], { random: true }),
  tool("Passwords", "uuid", "UUID v4", (v) => Array.from({ length: count(v.n, 1000) }, uuid).join("\n"),
    [line("n", "How many", "5")], { random: true, keywords: "guid" }),
  tool("Passwords", "dice", "Random number", (v) => {
    const lo = Number(v.lo), hi = Number(v.hi);
    if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || hi < lo || hi - lo >= 2 ** 32) throw new Error("Use whole numbers, lowest first");
    return lo + below(hi - lo + 1);
  }, [line("lo", "Lowest", "1"), line("hi", "Highest", "100")], { random: true, keywords: "sample draw" }),
  tool("Tokens", "jwt-decode", "Decode a JWT (no verification)", (v) => {
    const parts = v.in.trim().split(".");
    if (parts.length !== 3) throw new Error("A signed JWT has three parts separated by dots");
    const [head, body] = parts.slice(0, 2).map((p) => {
      try { return JSON.parse(b64decode(p)); } catch { throw new Error("Header or payload is not JSON"); }
    });
    const times = ["iat", "nbf", "exp"].filter((k) => Number.isFinite(body?.[k]) && Math.abs(body[k]) < 8e12)
      .map((k) => `${k}: ${new Date(body[k] * 1000).toISOString()}`);
    return ["SIGNATURE NOT CHECKED", "", JSON.stringify(head, null, 2), JSON.stringify(body, null, 2), ...times].join("\n");
  }),
];

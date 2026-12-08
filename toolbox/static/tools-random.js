// getRandomValues works over plain HTTP.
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

export default [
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

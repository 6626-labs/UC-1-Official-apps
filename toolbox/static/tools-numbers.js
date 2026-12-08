import { tool, text, choice, lines } from "./util.js";

const line = (id, label) => ({ id, label, line: true });

const bases = { binary: [2, "0b"], octal: [8, "0o"], decimal: [10, ""], hex: [16, "0x"] };

function toBigInt(s, base) {
  const [radix, prefix] = bases[base];
  let t = s.trim().replace(/_/g, "").toLowerCase();
  if (prefix && t.startsWith(prefix)) t = t.slice(2);
  const digits = "0123456789abcdef".slice(0, radix);
  if (!t || [...t].some((c) => !digits.includes(c))) throw new Error("Not a " + base + " number");
  return [...t].reduce((n, c) => n * BigInt(radix) + BigInt(digits.indexOf(c)), 0n);
}

// Exact decimals: amounts become integers at a shared number of places.
export function sumDecimals(list) {
  const parts = list.map((raw, i) => {
    let s = raw.trim().replace(/[\s,$€£]/g, "");
    if (/^\(.*\)$/.test(s)) s = "-" + s.slice(1, -1);
    const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(s);
    if (!m || !(m[2] + (m[3] || ""))) throw new Error(`Line ${i + 1} is not an amount: ${raw}`);
    return { sign: m[1] === "-" ? -1n : 1n, whole: m[2] || "0", frac: m[3] || "" };
  });
  const places = Math.max(0, ...parts.map((p) => p.frac.length));
  const total = parts.reduce((t, p) => t + p.sign * BigInt(p.whole + p.frac.padEnd(places, "0")), 0n);
  const abs = (total < 0n ? -total : total).toString().padStart(places + 1, "0");
  return (total < 0n ? "-" : "") + abs.slice(0, abs.length - places) + (places ? "." + abs.slice(-places) : "");
}

const mod97 = (s) => [...s].reduce((r, c) => {
  const n = parseInt(c, 36);
  return (r * (n > 9 ? 100 : 10) + n) % 97;
}, 0);

const luhn = (digits) => [...digits].reverse().reduce((sum, c, i) => {
  const n = Number(c) * (i % 2 ? 2 : 1);
  return sum + (n > 9 ? n - 9 : n);
}, 0) % 10 === 0;

export default [
  tool("Numbers", "base", "Number bases", (v) => {
    const n = toBigInt(v.in, v.from);
    return Object.entries(bases).map(([name, [radix]]) => `${name}: ${n.toString(radix)}`).join("\n");
  }, [line("in", "Number"), choice("from", "Written in", ["decimal", "hex", "binary", "octal"])], { keywords: "binary octal hex convert" }),
  tool("Accounting", "tape", "Adding tape (exact decimals)", (v) => {
    const list = lines(v.in).filter((l) => l.trim());
    return `Entries: ${list.length}\nTotal: ${sumDecimals(list)}`;
  }, [text("One amount per line; (5.00) is negative, comma groups thousands")], { keywords: "sum total calculator" }),
  tool("Accounting", "gaps", "Find gaps and duplicates", (v) => {
    const nums = (v.in.match(/\d+/g) || []).map(BigInt).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (!nums.length) throw new Error("No numbers found");
    const gaps = [], dups = new Set();
    for (let i = 1; i < nums.length; i++) {
      const step = nums[i] - nums[i - 1];
      if (step === 0n) dups.add(String(nums[i]));
      else if (step === 2n) gaps.push(String(nums[i] - 1n));
      else if (step > 2n) gaps.push(`${nums[i - 1] + 1n}-${nums[i] - 1n}`);
    }
    return `Range: ${nums[0]}-${nums.at(-1)}\nMissing: ${gaps.join(", ") || "none"}\nDuplicated: ${[...dups].join(", ") || "none"}`;
  }, [text("Invoice or cheque numbers")], { keywords: "sequence audit invoice" }),
  tool("Accounting", "iban", "Check an IBAN", (v) => {
    const s = v.in.replace(/\s/g, "").toUpperCase();
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) throw new Error("Not shaped like an IBAN");
    return mod97(s.slice(4) + s.slice(0, 4)) === 1
      ? "Check digits are correct. This does not prove the account exists."
      : "Check digits are WRONG.";
  }, [line("in", "IBAN")]),
  tool("Accounting", "luhn", "Luhn check digit", (v) => {
    const s = v.in.replace(/[\s-]/g, "");
    if (!/^\d{2,}$/.test(s)) throw new Error("Digits only");
    return luhn(s) ? "Passes the Luhn check." : "FAILS the Luhn check.";
  }, [line("in", "Number")], { keywords: "card imei validate" }),
];

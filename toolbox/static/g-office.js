// Legal and accounting tools.
import { tool, text, choice, lines } from "./util.js";
import { parseCSV } from "./tools-data.js";
import { sumDecimals } from "./tools-numbers.js";
import { checkDigit } from "./g-barcode.js";

const line = (id, label, value) => ({ id, label, value, line: true });
const csvCell = (c) => { let s = String(c); if (/^[=+\-@]/.test(s) && !/^-?[\d.]+$/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s; };
const csv = (rows) => rows.map((r) => r.map(csvCell).join(",")).join("\n");
const num = (s, what) => { const n = Number(String(s).trim().replace(/[,\s$€£]/g, "").replace(/^\((.*)\)$/, "-$1")); if (!String(s).trim() || !Number.isFinite(n)) throw new Error(`Not a number: ${what || s}`); return n; };
const round = (n) => Math.round((n + Math.sign(n) * 1e-9) * 100) / 100;
const money = (n) => round(n).toFixed(2);
const DAY = 86400000;

export function table(s) {
  const first = s.split("\n", 1)[0];
  const sep = [",", ";", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const [head, ...rows] = parseCSV(s, sep);
  if (!head || !rows.length) throw new Error("Paste a CSV with a header row and data");
  if (rows.length > 100000) throw new Error("Up to 100,000 rows");
  const col = (name, fallback) => {
    if (!String(name || "").trim()) {
      const guess = head.findIndex((h) => fallback?.test(h));
      if (guess >= 0) return guess;
      throw new Error(`Name the column. Columns: ${head.join(", ")}`);
    }
    const at = head.findIndex((h) => h.trim().toLowerCase() === name.trim().toLowerCase());
    if (at < 0) throw new Error(`No column "${name}". Columns: ${head.join(", ")}`);
    return at;
  };
  return { head, rows, col };
}

export function definedTerms(s) {
  const defined = new Map();
  for (const m of s.matchAll(/[("“]\s*(?:the |a |an |each, a |collectively, the )?["“]([A-Z][^"”]{1,60})["”]|["“]([A-Z][^"”]{1,60})["”] (?:means|shall mean|has the meaning|refers to)/g)) {
    const term = (m[1] || m[2]).trim();
    defined.set(term, (defined.get(term) || 0) + 1);
  }
  const count = (term) => (s.match(new RegExp(`(?<![\\p{L}])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?(?![\\p{L}])`, "gu")) || []).length;
  const unused = [...defined].filter(([t, n]) => count(t) <= n).map(([t]) => t);
  const twice = [...defined].filter(([, n]) => n > 1).map(([t]) => t);
  const seen = new Map();
  const common = /^(The|This|That|These|Those|A|An|If|In|On|For|Each|Any|All|No|Such|Section|Article|Schedule|Exhibit|January|February|March|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/;
  for (const m of s.matchAll(/(?<=[a-z,;] )((?:[A-Z][a-z]+)(?: [A-Z][a-z]+)*)/g)) if (!common.test(m[1]) && !defined.has(m[1]) && !defined.has(m[1].replace(/s$/, ""))) seen.set(m[1], (seen.get(m[1]) || 0) + 1);
  return [`Defined (${defined.size}): ${[...defined.keys()].join(", ") || "none"}`, `Defined but unused: ${unused.join(", ") || "none"}`, `Defined more than once: ${twice.join(", ") || "none"}`,
    `Capitalised but not defined: ${[...seen].filter(([, n]) => n > 1).map(([t, n]) => `${t} (${n})`).join(", ") || "none"}`].join("\n");
}

export function crossRefs(s) {
  const numbers = [];
  for (const l of lines(s)) {
    const m = /^\s*(?:(?:Section|Article|Clause)\s+)?(\d+(?:\.\d+)*)[.)]?\s+\S/i.exec(l);
    if (m) numbers.push(m[1]);
  }
  const have = new Set(numbers), problems = [];
  const last = new Map();
  for (const n of numbers) {
    const parts = n.split(".").map(Number), key = parts.slice(0, -1).join("."), at = parts.at(-1);
    const before = last.get(key);
    if (before === undefined ? at !== 1 : at !== before + 1) problems.push(at === before ? `${n} appears twice` : `${n} follows ${before === undefined ? "nothing" : [...parts.slice(0, -1), before].join(".")}`);
    last.set(key, at);
  }
  const missing = new Set();
  for (const m of s.matchAll(/\b(?:section|article|clause|paragraph)s?\s+(\d+(?:\.\d+)*)/gi)) if (!have.has(m[1])) missing.add(m[1]);
  return [`Numbered provisions found: ${numbers.length}`, `Numbering problems: ${problems.join("; ") || "none"}`, `References to provisions that are not here: ${[...missing].join(", ") || "none"}`].join("\n");
}

export function leftovers(s) {
  const rules = [[/\[[^\]\n]{0,80}\]/g, "bracketed text"], [/_{3,}/g, "blank"], [/\b(TODO|TBD|TBC|XXX+|FIXME|lorem ipsum)\b/gi, "placeholder"], [/<<[^>\n]*>>|\{\{[^}\n]*\}\}/g, "merge field"],
    [/\b(DRAFT|NTD|Note to draft|privileged and confidential)\b/gi, "drafting note"], [/\?{2,}|\$\s*(?=[,.;)]|$)/g, "unfinished"]];
  const found = [];
  lines(s).forEach((l, i) => { for (const [re, what] of rules) for (const m of l.matchAll(re)) found.push(`line ${i + 1}: ${what}: ${m[0]}`); });
  return found.slice(0, 500).join("\n") || "No leftovers found";
}

export function billing(s, increment, rate) {
  const inc = num(increment, "the increment"), perHour = rate.trim() ? num(rate, "the rate") : 0;
  if (!(inc >= 1 && inc <= 60)) throw new Error("Increment: 1 to 60 minutes");
  let total = 0;
  const rows = lines(s).filter((l) => l.trim()).map((l) => {
    const range = /(\d{1,2}):(\d\d)\s*[-–]\s*(\d{1,2}):(\d\d)/.exec(l), dur = /(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?\s*$/.exec(l);
    let minutes;
    if (range) minutes = (+range[3] * 60 + +range[4] - (+range[1] * 60 + +range[2]) + 1440) % 1440;
    else if (dur && (dur[1] || dur[2])) minutes = (+(dur[1] || 0)) * 60 + +(dur[2] || 0);
    else throw new Error("Each line needs a time range (9:00-9:20) or a duration (1h 20m): " + l);
    const billed = Math.ceil(Math.round(minutes) / inc) * inc;
    total += billed;
    return `${l.trim()}  →  ${(billed / 60).toFixed(2)} h`;
  });
  return [...rows, "", `Total billed: ${(total / 60).toFixed(2)} h`, perHour ? `Amount: ${money(total / 60 * perHour)}` : ""].join("\n").trim();
}

export function interest(principal, changes, end, method) {
  let balance = num(principal, "the principal");
  const day = (s) => { const t = Date.parse(s + "T00:00:00Z"); if (!/^\d{4}-\d\d-\d\d$/.test(s) || Number.isNaN(t)) throw new Error("Dates are YYYY-MM-DD: " + s); return t; };
  const periods = lines(changes).filter((l) => l.trim()).map((l) => { const [d, r] = l.split(/[,\s]+/).filter(Boolean); return [day(d), num(r || "", "the rate")]; }).sort((a, b) => a[0] - b[0]);
  if (!periods.length) throw new Error("Give at least one line: start date, yearly rate");
  const stop = day(end.trim()), rows = [["from", "to", "days", "rate %", "interest", "balance"]];
  let owed = 0;
  for (const [i, [from, rate]] of periods.entries()) {
    let start = from;
    const until = Math.min(periods[i + 1]?.[0] ?? stop, stop);
    while (start < until) {
      // Compounding happens on each anniversary of the first date.
      const first = new Date(periods[0][0]);
      let anniversary = Date.UTC(new Date(start).getUTCFullYear(), first.getUTCMonth(), first.getUTCDate());
      if (anniversary <= start) anniversary = Date.UTC(new Date(start).getUTCFullYear() + 1, first.getUTCMonth(), first.getUTCDate());
      const to = method === "compound yearly" ? Math.min(until, anniversary) : until;
      const days = Math.round((to - start) / DAY);
      const amount = (method === "compound yearly" ? balance : num(principal)) * rate / 100 * days / 365;
      owed += amount;
      rows.push([new Date(start).toISOString().slice(0, 10), new Date(to).toISOString().slice(0, 10), days, rate, money(amount), money(num(principal) + owed)]);
      if (method === "compound yearly" && to === anniversary) balance = num(principal) + owed;
      start = to;
    }
  }
  return `${csv(rows)}\n\nInterest: ${money(owed)}\nTotal: ${money(num(principal) + owed)}\nBasis: actual days over 365`;
}

const weights = (s, w) => [...s].reduce((t, c, i) => t + parseInt(c, 36) * w[i % w.length], 0);
const luhnOK = (d) => [...d].reverse().reduce((s, c, i) => { const n = c * (i % 2 ? 2 : 1); return s + (n > 9 ? n - 9 : n); }, 0) % 10 === 0;
const mod97 = (s) => [...s].reduce((r, c) => { const n = parseInt(c, 36); return (r * (n > 9 ? 100 : 10) + n) % 97; }, 0);
const letters = (s) => [...s].map((c) => parseInt(c, 36)).join("");
const verdict = (ok) => (ok ? "valid format" : "INVALID");

export const validators = {
  IBAN: (s) => verdict(/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s) && mod97(s.slice(4) + s.slice(0, 4)) === 1),
  BIC: (s) => verdict(/^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(s)),
  "ABA routing": (s) => verdict(/^\d{9}$/.test(s) && weights(s, [3, 7, 1]) % 10 === 0),
  "Canadian transit": (s) => verdict(/^(\d{5}\d{3}|0\d{3}\d{5})$/.test(s)),
  SIN: (s) => verdict(/^\d{9}$/.test(s) && luhnOK(s)),
  SSN: (s) => verdict(/^(?!000|666|9\d\d)\d{3}(?!00)\d{2}(?!0000)\d{4}$/.test(s)),
  EIN: (s) => verdict(/^(?!00|07|08|09|17|18|19|28|29|49|69|70|78|79|89|96|97)\d{9}$/.test(s)),
  "Canadian BN": (s) => verdict(/^\d{9}([A-Z]{2}\d{4})?$/.test(s) && luhnOK(s.slice(0, 9))),
  "EU VAT": (s) => verdict(/^(AT|BE|BG|CY|CZ|DE|DK|EE|EL|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK|XI)[A-Z0-9+*]{2,12}$/.test(s)),
  LEI: (s) => verdict(/^[A-Z0-9]{18}\d{2}$/.test(s) && mod97(s) === 1),
  ISIN: (s) => verdict(/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(s) && luhnOK(letters(s))),
  CUSIP: (s) => {
    if (!/^[A-Z0-9*@#]{8}\d$/.test(s)) return "INVALID";
    const value = (c) => (c === "*" ? 36 : c === "@" ? 37 : c === "#" ? 38 : parseInt(c, 36));
    const sum = [...s.slice(0, 8)].reduce((t, c, i) => { const v = value(c) * (i % 2 ? 2 : 1); return t + Math.floor(v / 10) + (v % 10); }, 0);
    return verdict((10 - (sum % 10)) % 10 === +s[8]);
  },
  VIN: (s) => {
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(s)) return "INVALID";
    const map = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9 };
    const sum = [...s].reduce((t, c, i) => t + (map[c] ?? +c) * [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2][i], 0);
    const want = sum % 11 === 10 ? "X" : String(sum % 11);
    return s[8] === want ? "valid check digit" : "check digit does not match (normal for many vehicles built outside North America)";
  },
  "Card number": (s) => {
    if (!/^\d{12,19}$/.test(s) || !luhnOK(s)) return "INVALID";
    const brand = /^4/.test(s) ? "Visa" : /^(5[1-5]|2(2[2-9]|[3-6]|7[01]|720))/.test(s) ? "Mastercard" : /^3[47]/.test(s) ? "American Express" : /^(6011|65|64[4-9])/.test(s) ? "Discover" : /^35/.test(s) ? "JCB" : /^62/.test(s) ? "UnionPay" : "unknown brand";
    return `valid check digit, ${brand}, ends ${s.slice(-4)}`;
  },
  GTIN: (s) => verdict(/^\d{8}$|^\d{12,14}$/.test(s) && checkDigit(s.slice(0, -1)) === +s.at(-1)),
};
export const validate = (kind, raw) => validators[kind](raw.replace(/[\s.\-/]/g, "").toUpperCase());

const dialling = { 1: "North America", 33: "France", 44: "United Kingdom", 49: "Germany", 39: "Italy", 34: "Spain", 31: "Netherlands", 32: "Belgium", 41: "Switzerland", 43: "Austria", 45: "Denmark", 46: "Sweden", 47: "Norway", 48: "Poland", 351: "Portugal", 353: "Ireland", 358: "Finland", 30: "Greece", 7: "Russia or Kazakhstan", 380: "Ukraine", 90: "Turkey", 52: "Mexico", 55: "Brazil", 54: "Argentina", 56: "Chile", 57: "Colombia", 61: "Australia", 64: "New Zealand", 81: "Japan", 82: "South Korea", 86: "China", 852: "Hong Kong", 886: "Taiwan", 91: "India", 92: "Pakistan", 62: "Indonesia", 63: "Philippines", 65: "Singapore", 66: "Thailand", 84: "Vietnam", 971: "United Arab Emirates", 966: "Saudi Arabia", 972: "Israel", 20: "Egypt", 27: "South Africa", 234: "Nigeria", 254: "Kenya", 212: "Morocco" };

export function phone(raw) {
  const digits = raw.replace(/(?!^\+)[^\d]/g, "").replace(/^00/, "+");
  const full = digits.startsWith("+") ? digits.slice(1) : digits.length === 10 ? "1" + digits : digits.length === 11 && digits.startsWith("1") ? digits : "";
  if (!/^\d{7,15}$/.test(full)) throw new Error("Write it with the country code, such as +33 1 23 45 67 89");
  const code = [3, 2, 1].map((n) => full.slice(0, n)).find((c) => dialling[c]);
  const rest = full.slice(code?.length || 0);
  const national = code === "1" && rest.length === 10 ? `(${rest.slice(0, 3)}) ${rest.slice(3, 6)}-${rest.slice(6)}` : rest;
  return `E.164: +${full}\nCountry code: ${code ? "+" + code + " " + dialling[code] : "not in this short list"}\nNational part: ${national}\n\nFormat only: this does not show the number exists.`;
}

function seeded(seed) {
  let a = [...seed].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sample({ in: data, method, size, seed, column }) {
  const t = table(data), n = num(size, "the sample size"), s = seed.trim() || "1";
  if (!Number.isInteger(n) || n < 1 || n > t.rows.length) throw new Error(`Sample size: 1 to ${t.rows.length}`);
  const random = seeded(s);
  let picked = [];
  if (method === "random") {
    const order = t.rows.map((_, i) => i);
    for (let i = 0; i < n; i++) { const j = i + Math.floor(random() * (order.length - i)); [order[i], order[j]] = [order[j], order[i]]; }
    picked = order.slice(0, n).sort((a, b) => a - b);
  } else if (method === "systematic") {
    const step = t.rows.length / n, start = random() * step;
    picked = Array.from({ length: n }, (_, i) => Math.floor(start + i * step));
  } else {
    const c = t.col(column, /amount|montant|value|total/i);
    const values = t.rows.map((r, i) => Math.abs(num(r[c], `row ${i + 2}`)));
    const total = values.reduce((a, b) => a + b, 0);
    if (!total) throw new Error("The amounts add to zero");
    const step = total / n;
    let next = random() * step, running = 0;
    values.forEach((v, i) => { running += v; if (running > next) { picked.push(i); while (running > next) next += step; } });
  }
  const note = [`# Method: ${method}`, `# Seed: ${s} (the same file, seed and size repeat this sample)`, `# Population: ${t.rows.length} rows`, `# Selected: ${picked.length}`].join("\n");
  return `${note}\n${csv([["row", ...t.head], ...picked.map((i) => [i + 2, ...t.rows[i]])])}`;
}

export function benford(data, column) {
  const t = table(data), c = t.col(column, /amount|montant|value|total/i);
  const counts = new Array(10).fill(0);
  let n = 0;
  for (const r of t.rows) {
    const m = /[1-9]/.exec(String(r[c]).replace(/^[^\d]*0*\.?0*/, ""));
    if (m) { counts[+m[0]]++; n++; }
  }
  if (!n) throw new Error("No non-zero amounts");
  let mad = 0;
  const rows = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => {
    const expected = Math.log10(1 + 1 / d), got = counts[d] / n;
    mad += Math.abs(got - expected) / 9;
    return `${d}  seen ${(got * 100).toFixed(1).padStart(5)}%  expected ${(expected * 100).toFixed(1).padStart(5)}%`;
  });
  const reading = mad < 0.006 ? "close conformity" : mad < 0.012 ? "acceptable conformity" : mad < 0.015 ? "marginal conformity" : "nonconformity";
  return [`Amounts tested: ${n}${n < 300 ? "  (too few for a meaningful test)" : ""}`, ...rows, "", `Mean absolute deviation: ${mad.toFixed(4)} (${reading})`, "A deviation is a reason to look, never evidence of fraud. Many honest data sets do not follow Benford's law."].join("\n");
}

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export function duplicates(data, amountCol, dateCol, refCol) {
  const t = table(data);
  const a = t.col(amountCol, /amount|montant/i), r = t.col(refCol, /ref|invoice|number|facture/i);
  const groups = new Map();
  t.rows.forEach((row, i) => {
    const key = Math.round(Math.abs(num(row[a], `row ${i + 2}`)) * 100);
    (groups.get(key) || groups.set(key, []).get(key)).push(i);
  });
  const d = (() => { try { return t.col(dateCol, /date/i); } catch { return -1; } })();
  const out = [];
  for (const ids of groups.values()) {
    for (let i = 0; i < ids.length && out.length < 1000; i++) for (let j = i + 1; j < Math.min(ids.length, i + 200); j++) {
      const x = t.rows[ids[i]], y = t.rows[ids[j]];
      const sameRef = norm(x[r]) === norm(y[r]);
      const nearRef = !sameRef && (norm(x[r]).replace(/^0+|[o]/g, "0") === norm(y[r]).replace(/^0+|[o]/g, "0") || norm(x[r]).includes(norm(y[r])) || norm(y[r]).includes(norm(x[r])));
      const near = d >= 0 && Math.abs(Date.parse(x[d]) - Date.parse(y[d])) <= 7 * DAY;
      if (sameRef || nearRef || near) out.push([ids[i] + 2, ids[j] + 2, x[a], sameRef ? "same amount and reference" : nearRef ? "same amount, similar reference" : "same amount within 7 days"]);
    }
  }
  return out.length ? csv([["row", "row", "amount", "why"], ...out]) : "No likely duplicates found";
}

export function flags(data, amountCol, dateCol, threshold) {
  const t = table(data), a = t.col(amountCol, /amount|montant/i);
  let d = -1;
  try { d = t.col(dateCol, /date/i); } catch { /* no date column */ }
  const limit = threshold.trim() ? num(threshold, "the threshold") : 0;
  const out = [];
  t.rows.forEach((row, i) => {
    const v = Math.abs(num(row[a], `row ${i + 2}`)), why = [];
    if (v >= 1000 && v % 1000 === 0) why.push("round thousands");
    else if (v >= 100 && v % 100 === 0) why.push("round hundreds");
    if (limit && v < limit && v >= limit * 0.95) why.push(`just under ${limit}`);
    const when = d >= 0 ? Date.parse(row[d]) : NaN;
    if (!Number.isNaN(when) && [0, 6].includes(new Date(when).getUTCDay())) why.push("weekend");
    if (why.length) out.push([i + 2, ...row, why.join("; ")]);
  });
  return out.length ? csv([["row", ...t.head, "flag"], ...out.slice(0, 2000)]) : "Nothing flagged";
}

export function totals(data) {
  const t = table(data);
  const numeric = t.head.map((_, c) => t.rows.every((r) => !String(r[c] ?? "").trim() || /^[\s$€£(),.\-+\d]+$/.test(r[c])) && t.rows.some((r) => String(r[c] ?? "").trim()));
  const isTotal = (r) => /^\s*(grand )?totals?\b/i.test(r[0]);
  const body = t.rows.filter((r) => !isTotal(r)), stated = t.rows.find(isTotal);
  const out = [];
  const sums = {};
  t.head.forEach((h, c) => {
    if (!numeric[c] || c === 0) return;
    sums[h] = sumDecimals(body.map((r) => r[c]).filter((x) => String(x ?? "").trim()).concat("0.00"));
    const claim = stated?.[c]?.trim();
    out.push(`${h}: ${sums[h]}${claim ? (Math.abs(num(claim) - Number(sums[h])) < 0.005 ? "  agrees with the total row" : `  DOES NOT AGREE with stated ${claim}`) : ""}`);
  });
  const debit = Object.keys(sums).find((h) => /debit|débit/i.test(h)), credit = Object.keys(sums).find((h) => /credit|crédit/i.test(h));
  if (debit && credit) out.push(Math.abs(sums[debit] - sums[credit]) < 0.005 ? "Trial balance BALANCES" : `Trial balance OUT BY ${money(sums[debit] - sums[credit])}`);
  if (!out.length) throw new Error("No numeric columns found (the first column is treated as a label)");
  return out.join("\n");
}

export function reconcile(left, right, days) {
  const read = (s) => { const t = table(s); const a = t.col("", /amount|montant/i); let d = -1, r = -1; try { d = t.col("", /date/i); } catch {} try { r = t.col("", /ref|invoice|number|desc/i); } catch {} return t.rows.map((row, i) => ({ row: i + 2, cents: Math.round(num(row[a], `row ${i + 2}`) * 100), date: d >= 0 ? Date.parse(row[d]) : NaN, ref: r >= 0 ? norm(row[r]) : "", text: row.join(" | ") })); };
  const a = read(left), b = read(right), window = num(days, "the day window") * DAY;
  const used = new Set(), matched = [], unmatched = [];
  const byAmount = new Map();
  for (const y of b) (byAmount.get(y.cents) || byAmount.set(y.cents, []).get(y.cents)).push(y);
  for (const pass of ["reference", "date"]) {
    for (const x of a) {
      if (x.done) continue;
      const y = (byAmount.get(x.cents) || []).find((y) => !used.has(y) && (pass === "reference" ? x.ref && x.ref === y.ref : Number.isNaN(x.date) || Number.isNaN(y.date) || Math.abs(x.date - y.date) <= window));
      if (y) { used.add(y); x.done = true; matched.push(`${x.row} ↔ ${y.row}  ${money(x.cents / 100)}  by ${pass}`); }
    }
  }
  for (const x of a) if (!x.done) unmatched.push(`first row ${x.row}: ${x.text}`);
  for (const y of b) if (!used.has(y)) unmatched.push(`second row ${y.row}: ${y.text}`);
  return [`Matched: ${matched.length}`, `Unmatched: ${unmatched.length}`, "", ...unmatched, "", "Matches:", ...matched].join("\n");
}

export function schedule(kind, cost, rate, periods, salvage) {
  const c = num(cost, "the amount"), n = num(periods, "the number of periods");
  if (!(c > 0 && Number.isInteger(n) && n >= 1 && n <= 600)) throw new Error("A positive amount and 1 to 600 periods");
  const rows = [];
  if (kind === "loan (monthly payments)") {
    const r = num(rate, "the yearly rate") / 1200, pay = r ? (c * r) / (1 - (1 + r) ** -n) : c / n;
    let left = c;
    rows.push(["month", "payment", "interest", "principal", "balance"]);
    for (let i = 1; i <= n; i++) {
      const int = round(left * r), principal = i === n ? left : round(pay - int);
      left = round(left - principal);
      rows.push([i, money(principal + int), money(int), money(principal), money(left)]);
    }
  } else {
    const s = salvage.trim() ? num(salvage, "the salvage value") : 0;
    let book = c;
    rows.push(["year", "depreciation", "book value"]);
    for (let i = 1; i <= n; i++) {
      let d = kind === "straight-line depreciation" ? round((c - s) / n) : round(book * num(rate, "the declining rate") / 100);
      if (i === n && kind === "straight-line depreciation") d = round(book - s);
      d = Math.min(d, round(book - s));
      book = round(book - d);
      rows.push([i, money(d), money(book)]);
    }
  }
  return csv(rows);
}

async function exhibit(v) {
  if (!v.files?.length) return "";
  const { Sha256 } = await import("./sha256.js");
  const start = Number(v.start) || 1;
  const rows = [["exhibit", "file name", "bytes", "pages", "SHA-256"]];
  for (const [i, f] of v.files.entries()) {
    const sum = new Sha256();
    for (let at = 0; at < f.size; at += 1 << 20) sum.update(new Uint8Array(await f.slice(at, at + (1 << 20)).arrayBuffer()));
    let pages = "";
    if (/\.pdf$/i.test(f.name) && f.size < 30 << 20) {
      const found = (new TextDecoder("latin1").decode(await f.arrayBuffer()).match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length;
      pages = found || "check by hand";
    }
    rows.push([v.prefix + String(start + i).padStart(3, "0"), f.name, f.size, pages, sum.hex()]);
  }
  return csv(rows);
}

const L = "Legal", A = "Accounting";
const csvIn = (label = "CSV with a header row") => text(label);
const col = (id, label) => ({ id, label: label + " column (blank guesses)", value: "", line: true });
export default [
  tool(L, "exhibit-schedule", "Exhibit schedule from files", exhibit, [{ id: "files", label: "Files (they stay in this browser)", file: true, raw: true, multiple: true }, line("prefix", "Exhibit prefix", "P-"), line("start", "First number", "1")], { note: "Page counts from PDFs are estimates: verify them", keywords: "citation hash evidence" }),
  tool(L, "exhibit-list", "Exhibit list builder", (v) => csv([["exhibit", "date", "description"], ...lines(v.in).filter((l) => l.trim()).map((l) => {
    const m = /^(\d{4}-\d\d-\d\d)[\s,;]+(.*)$/.exec(l.trim());
    return [m?.[1] || "", m?.[2] || l.trim()];
  }).sort((a, b) => (v.order === "by date" ? a[0].localeCompare(b[0]) : 0)).map((r, i) => [v.prefix + (Number(v.start) + i), ...r])]),
  [text("One item per line, optionally starting with a date"), line("prefix", "Prefix", "R-"), line("start", "First number", "1"), choice("order", "Order", ["as typed", "by date"])]),
  tool(L, "filing-limits", "Filing word and page limits", (v) => {
    let body = v.in;
    if (v.exclude === "headings, footnote markers and bracketed text") body = body.replace(/^[A-Z0-9 .,'-]{3,}$/gm, "").replace(/\[[^\]]*\]/g, "");
    const words = (body.match(/\S+/g) || []).length, limit = Number(v.limit);
    return [`Words counted: ${words}`, limit > 0 ? (words > limit ? `OVER the ${limit} limit by ${words - limit}` : `Within the limit, ${limit - words} to spare`) : "", `Characters: ${[...body].length}`, `Paragraphs: ${body.split(/\n\s*\n/).filter((p) => p.trim()).length}`].filter(Boolean).join("\n");
  }, [text("Text of the filing"), line("limit", "Word limit", "5000"), choice("exclude", "Leave out", ["nothing", "headings, footnote markers and bracketed text"])], { note: "Courts count differently: check the rule" }),
  tool(L, "defined-terms", "Defined-term checker", (v) => definedTerms(v.in), [text("Contract text")], { note: "A reading aid, not a review" }),
  tool(L, "cross-refs", "Cross-reference and numbering checker", (v) => crossRefs(v.in), [text("Contract text")]),
  tool(L, "leftovers", "Leftover finder (blanks, brackets, TODO)", (v) => leftovers(v.in), [text("Document text")], { keywords: "draft check" }),
  tool(L, "billing", "Billable time", (v) => billing(v.in, v.increment, v.rate), [text("One entry per line, with 9:00-9:20 or 1h 20m"), line("increment", "Increment (minutes)", "6"), line("rate", "Hourly rate (optional)")]),
  tool(L, "interest", "Interest on a claim", (v) => interest(v.principal, v.in, v.end, v.method),
    [line("principal", "Principal"), text("Rate changes: start date, yearly rate — one per line"), line("end", "End date"), choice("method", "Method", ["simple", "compound yearly"])], { note: "Check the legal rate and method that apply" }),
  tool(A, "identifiers", "Validate an identifier", (v) => validate(v.kind, v.in), [choice("kind", "Kind", Object.keys(validators)), line("in", "Value")], { note: "Format and check digits only", keywords: "bic aba transit sin ssn ein vat lei isin cusip vin" }),
  tool(A, "bulk-validate", "Validate a column of identifiers", (v) => {
    const t = table(v.in), c = t.col(v.column);
    const bad = t.rows.map((r, i) => [i + 2, r[c], validate(v.kind, String(r[c]))]).filter(([, , res]) => !/^valid/.test(res));
    return `# ${t.rows.length} checked, ${bad.length} failed\n` + csv([["row", "value", "result"], ...(v.kind === "Card number" || v.kind === "SIN" || v.kind === "SSN" ? bad.map(([row, , res]) => [row, "(hidden)", res]) : bad)]);
  }, [csvIn(), choice("kind", "Kind", Object.keys(validators)), { id: "column", label: "Column name", line: true }]),
  tool(A, "phone", "Phone number format", (v) => phone(v.in), [line("in", "Number")]),
  tool(A, "sampling", "Audit sampling", sample, [csvIn(), choice("method", "Method", ["random", "systematic", "monetary unit"]), line("size", "Sample size", "25"), line("seed", "Seed", "1"), col("column", "Amount")], { keywords: "mus workpaper" }),
  tool(A, "benford", "Benford's law test", (v) => benford(v.in, v.column), [csvIn(), col("column", "Amount")]),
  tool(A, "duplicate-pay", "Duplicate payment finder", (v) => duplicates(v.in, v.amount, v.date, v.ref), [csvIn(), col("amount", "Amount"), col("date", "Date"), col("ref", "Reference")]),
  tool(A, "journal-flags", "Round, weekend and threshold flags", (v) => flags(v.in, v.amount, v.date, v.threshold), [csvIn(), col("amount", "Amount"), col("date", "Date"), line("threshold", "Approval threshold (optional)", "5000")]),
  tool(A, "foot", "Foot, cross-foot and trial balance", (v) => totals(v.in), [csvIn("CSV: a label column, then amounts; a Total row is checked")]),
  tool(A, "reconcile", "Reconcile two lists", (v) => reconcile(v.a, v.b, v.days), [{ id: "a", label: "First CSV (needs an amount column)" }, { id: "b", label: "Second CSV" }, line("days", "Dates may differ by (days)", "3")], { keywords: "bank match" }),
  tool(A, "schedules", "Loan and depreciation schedules", (v) => schedule(v.kind, v.cost, v.rate, v.periods, v.salvage),
    [choice("kind", "Schedule", ["loan (monthly payments)", "straight-line depreciation", "declining balance depreciation"]), line("cost", "Loan amount or cost"), line("rate", "Yearly rate or declining rate (%)", "6"), line("periods", "Months (loan) or years", "60"), line("salvage", "Salvage value")]),
];

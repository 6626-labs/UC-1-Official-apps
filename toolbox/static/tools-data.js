import { tool, text, choice, lines } from "./util.js";

const parseJSON = (s) => {
  try { return JSON.parse(s); } catch (e) { throw new Error("Not valid JSON: " + e.message); }
};

const sortKeys = (v) =>
  Array.isArray(v) ? v.map(sortKeys)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]))
  : v;

export function parseCSV(s, sep = ",") {
  const rows = [[""]];
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i], row = rows[rows.length - 1];
    if (quoted) {
      if (c !== '"') row[row.length - 1] += c;
      else if (s[i + 1] === '"') { row[row.length - 1] += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && row[row.length - 1] === "") quoted = true;
    else if (c === sep) row.push("");
    else if (c === "\n") rows.push([""]);
    else if (c !== "\r") row[row.length - 1] += c;
  }
  if (quoted) throw new Error("Unclosed quote");
  const last = rows[rows.length - 1];
  if (last.length === 1 && last[0] === "") rows.pop();
  return rows;
}

const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
};

const sepInput = choice("sep", "Separator", [",", ";", "tab", "|"]);
const sepOf = (v) => (v === "tab" ? "\t" : v);
const g = "Data";

export default [
  tool(g, "json-format", "JSON format", (v) =>
    JSON.stringify(parseJSON(v.in), null, v.indent === "tab" ? "\t" : Number(v.indent)),
    [text(), choice("indent", "Indent", ["2", "4", "tab"])], { keywords: "pretty validate" }),
  tool(g, "json-minify", "JSON minify", (v) => JSON.stringify(parseJSON(v.in))),
  tool(g, "json-sort", "JSON sort keys", (v) => JSON.stringify(sortKeys(parseJSON(v.in)), null, 2)),
  tool(g, "csv-json", "CSV to JSON", (v) => {
    const [head, ...rows] = parseCSV(v.in, sepOf(v.sep));
    if (!head) return "[]";
    return JSON.stringify(rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""]))), null, 2);
  }, [text("CSV with a header row"), sepInput]),
  tool(g, "json-csv", "JSON to CSV", (v) => {
    const rows = parseJSON(v.in);
    if (!Array.isArray(rows) || rows.some((r) => !r || typeof r !== "object" || Array.isArray(r)))
      throw new Error("Expected an array of objects");
    const head = [...new Set(rows.flatMap(Object.keys))];
    const sep = sepOf(v.sep);
    return [head, ...rows.map((r) => head.map((h) => r[h]))].map((r) => r.map(csvCell).join(sep)).join("\n");
  }, [text("JSON array of objects"), sepInput]),
  tool("Text", "sort-lines", "Sort lines", (v) => {
    const out = lines(v.in).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return (v.order === "descending" ? out.reverse() : out).join("\n");
  }, [text(), choice("order", "Order", ["ascending", "descending"])]),
  tool("Text", "unique-lines", "Remove duplicate lines", (v) => [...new Set(lines(v.in))].join("\n"), undefined, { keywords: "dedupe unique" }),
  tool("Text", "count", "Count characters and words", (v) => [
    "Characters: " + [...v.in].length,
    "Bytes (UTF-8): " + new TextEncoder().encode(v.in).length,
    "Words: " + (v.in.match(/\S+/g) || []).length,
    "Lines: " + (v.in ? lines(v.in).length : 0),
  ].join("\n")),
  tool("Text", "case", "Change case", (v) => {
    const words = v.in.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2").split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => w.toLowerCase());
    const cap = (w) => w[0].toUpperCase() + w.slice(1);
    return {
      UPPER: () => v.in.toUpperCase(),
      lower: () => v.in.toLowerCase(),
      camelCase: () => words.map((w, i) => (i ? cap(w) : w)).join(""),
      PascalCase: () => words.map(cap).join(""),
      snake_case: () => words.join("_"),
      "kebab-case": () => words.join("-"),
    }[v.to]();
  }, [text(), choice("to", "To", ["UPPER", "lower", "camelCase", "PascalCase", "snake_case", "kebab-case"])]),
];

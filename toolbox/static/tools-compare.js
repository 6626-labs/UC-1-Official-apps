import { tool, text, choice, lines, onDevice } from "./util.js";

const two = [{ id: "a", label: "First" }, { id: "b", label: "Second" }];
const MAX_LINES = 3000;

// Longest common subsequence over lines; the cap keeps the table small.
export function diffLines(a, b) {
  const x = lines(a), y = lines(b);
  if (x.length > MAX_LINES || y.length > MAX_LINES) throw new Error(`Up to ${MAX_LINES} lines each`);
  const len = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      len[i][j] = x[i] === y[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const out = [];
  for (let i = 0, j = 0; i < x.length || j < y.length; ) {
    if (i < x.length && j < y.length && x[i] === y[j]) { out.push("  " + x[i++]); j++; }
    else if (i < x.length && (j === y.length || len[i + 1][j] >= len[i][j + 1])) out.push("- " + x[i++]);
    else out.push("+ " + y[j++]);
  }
  return out.join("\n");
}

const set = (s) => new Set(lines(s).map((l) => l.trim()).filter(Boolean));

export default [
  tool("Compare", "diff", "Compare texts line by line", (v) => diffLines(v.a, v.b), two, { keywords: "diff changes" }),
  tool("Compare", "lists", "Compare two lists", (v) => {
    const a = set(v.a), b = set(v.b);
    const show = (title, items) => `${title} (${items.length}):\n${items.join("\n")}`;
    return [show("Only in first", [...a].filter((l) => !b.has(l))), show("Only in second", [...b].filter((l) => !a.has(l))),
      show("In both", [...a].filter((l) => b.has(l)))].join("\n\n");
  }, two, { keywords: "reconcile match missing" }),
  tool("Patterns", "regex", "Test a regular expression", onDevice("regex"),
    [{ id: "pattern", label: "Pattern (RE2 syntax: no lookaround or backreferences)", line: true }, text("Text")], { keywords: "regexp match" }),
  tool("Patterns", "regex-replace", "Replace with a regular expression", onDevice("regex-replace"),
    [{ id: "pattern", label: "Pattern (RE2 syntax)", line: true }, { id: "with", label: "Replace with ($1 for groups)", line: true }, text("Text")]),
  tool("Patterns", "extract", "Extract addresses from text", (v) => {
    const patterns = {
      "email addresses": /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+/g,
      "web addresses": /https?:\/\/[^\s<>"']+/g,
      "IPv4 addresses": /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g,
    };
    const found = [...new Set(v.in.match(patterns[v.kind]) || [])];
    return found.join("\n") || "None found";
  }, [text(), choice("kind", "Find", ["email addresses", "web addresses", "IPv4 addresses"])], { keywords: "email url ip" }),
  tool("Patterns", "defang", "Defang or refang links", (v) =>
    v.dir === "defang"
      ? v.in.replace(/http(s?):\/\//gi, "hxxp$1://").replace(/(?<=[A-Za-z0-9])\.(?=[A-Za-z0-9])/g, "[.]")
      : v.in.replace(/hxxp(s?):\/\//gi, "http$1://").replaceAll("[.]", "."),
    [text(), choice("dir", "Direction", ["defang", "refang"])], { keywords: "ioc security url" }),
];

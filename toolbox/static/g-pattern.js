import { tool, text, choice, lines } from "./util.js";

const line = (id, label, value) => ({ id, label, value, line: true });

export function explain(pattern) {
  const names = { "\\d": "a digit", "\\D": "not a digit", "\\w": "a letter, digit or _", "\\W": "not a word character", "\\s": "white space", "\\S": "not white space",
    "\\b": "a word boundary", "\\B": "not a word boundary", "^": "start", $: "end", ".": "any character", "|": "OR", ")": "end of group", "(": "capture group" };
  const tokens = pattern.match(/\\[pP]\{[^}]*\}|\\k<[^>]*>|\\x[0-9a-fA-F]{2}|\\u[0-9a-fA-F]{4}|\\.|\[\^?(?:\\.|[^\]\\])*\]|\(\?<[=!]|\(\?<[^>]*>|\(\?[:=!]|\{\d*,?\d*\}\??|[*+?]\??|./gsu) || [];
  let depth = 0;
  return tokens.map((t) => {
    if (t === ")") depth = Math.max(0, depth - 1);
    let what = names[t];
    if (!what) {
      if (t.startsWith("[^")) what = "any character except " + t.slice(2, -1);
      else if (t.startsWith("[")) what = "one of " + t.slice(1, -1);
      else if (t === "(?:") what = "group (not captured)";
      else if (t === "(?=") what = "followed by";
      else if (t === "(?!") what = "not followed by";
      else if (t === "(?<=") what = "preceded by";
      else if (t === "(?<!") what = "not preceded by";
      else if (t.startsWith("(?<")) what = "named group " + t.slice(3, -1);
      else if (/^[*+?{]/.test(t)) {
        const m = /\{(\d*)(,?)(\d*)\}/.exec(t);
        what = t[0] === "*" ? "repeat 0 or more times" : t[0] === "+" ? "repeat 1 or more times" : t[0] === "?" ? "optional"
          : m && !m[2] ? `repeat ${m[1]} times` : `repeat ${m?.[1] || 0} to ${m?.[3] || "any number of"} times`;
        if (t.length > 1 && t.endsWith("?")) what += ", as few as possible";
      } else if (/^\\\d/.test(t) || t.startsWith("\\k")) what = "the same text as an earlier group";
      else what = "the text " + JSON.stringify(t.length === 2 && t[0] === "\\" ? t[1] : t);
    }
    const out = "  ".repeat(depth) + t.padEnd(10) + " " + what;
    if (t.startsWith("(")) depth++;
    return out;
  }).join("\n");
}

export function re2Check(pattern) {
  const problems = [];
  if (/\(\?[=!]|\(\?<[=!]/.test(pattern)) problems.push("lookahead and lookbehind are not supported by RE2");
  if (/\\[1-9]|\\k</.test(pattern)) problems.push("backreferences are not supported by RE2");
  if (/\(\?>|[*+?}]\+/.test(pattern)) problems.push("atomic groups and possessive repeats are not supported by RE2");
  if (/\(\?<[A-Za-z]/.test(pattern)) problems.push("write named groups as (?P<name>...) for older Go versions");
  return problems.join("\n") || "No RE2 or Go incompatibility found. Test it with the regular expression tool.";
}

const library = `IPv4 address | \\b(?:(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\b | 10.0.0.1
Email (practical) | [A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,} | a@example.com
Date YYYY-MM-DD | \\b\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])\\b | 2026-12-08
Time 24-hour | \\b(?:[01]\\d|2[0-3]):[0-5]\\d\\b | 23:59
UUID | \\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\\b | 123e4567-e89b-12d3-a456-426614174000
MAC address | \\b(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\\b | 00:1a:2b:3c:4d:5e
Canadian postal code | \\b[A-CEGHJ-NPR-TVXY]\\d[A-CEGHJ-NPR-TV-Z] ?\\d[A-CEGHJ-NPR-TV-Z]\\d\\b | H2X 1Y4
US ZIP code | \\b\\d{5}(?:-\\d{4})?\\b | 94105-1420
Money amount | -?\\$? ?\\d{1,3}(?:,\\d{3})*(?:\\.\\d{2})? | $1,234.50
North American phone | \\(?\\b\\d{3}\\)?[ .-]?\\d{3}[ .-]?\\d{4}\\b | (514) 555-0100
Hex colour | #(?:[0-9a-fA-F]{3}){1,2}\\b | #2f6f6a
Semantic version | \\bv?\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?\\b | 1.2.3-rc.1
URL | https?://[^\\s<>"']+ | https://example.com/a
Invoice number | \\bINV[- ]?\\d{3,}\\b | INV-0042`;

export const patternLibrary = library.split("\n").map((l) => {
  const parts = l.split(" | ");
  return { name: parts[0], pattern: parts.slice(1, -1).join(" | "), example: parts.at(-1) };
});

// gitignore rules, simplified: **, *, ?, [..], leading /, trailing /, and !
export function ignored(rules, path) {
  let result = null;
  for (const raw of lines(rules)) {
    let rule = raw.replace(/(?<!\\)\s+$/, "");
    if (!rule || rule.startsWith("#")) continue;
    const negated = rule.startsWith("!");
    if (negated) rule = rule.slice(1);
    const dirOnly = rule.endsWith("/");
    rule = rule.replace(/\/$/, "");
    const anchored = rule.includes("/");
    rule = rule.replace(/^\//, "");
    const source = rule.replace(/\*\*\/|\/\*\*|\*\*|\*|\?|\[!?[^\]]*\]|[.+^${}()|\\[\]]/g, (m) =>
      m === "**/" ? "(?:.*/)?" : m === "/**" ? "/.*" : m === "**" ? ".*" : m === "*" ? "[^/]*" : m === "?" ? "[^/]" : m.length > 1 && m[0] === "[" ? m.replace("[!", "[^") : "\\" + m);
    const parts = path.replace(/^\.?\//, "").split("/");
    const isDir = path.endsWith("/");
    if (isDir) parts.pop();
    for (let end = 1; end <= parts.length; end++) {
      if (dirOnly && end === parts.length && !isDir) continue;
      const candidate = anchored ? parts.slice(0, end).join("/") : parts[end - 1];
      if (new RegExp("^" + source + "$").test(candidate)) { result = { ignored: !negated, rule: raw }; break; }
    }
  }
  return result;
}

const g = "Patterns";
export default [
  tool(g, "regex-explain", "Explain a regular expression", (v) => explain(v.in), [line("in", "Pattern")]),
  tool(g, "re2-check", "RE2 / Go compatibility check", (v) => re2Check(v.in), [line("in", "Pattern")]),
  tool(g, "regex-library", "Pattern library", (v) => patternLibrary.filter((p) => p.name.toLowerCase().includes(v.q.toLowerCase()))
    .map((p) => `${p.name}\n  ${p.pattern}\n  matches: ${p.example}`).join("\n\n") || "Nothing matches", [line("q", "Search")], { auto: true }),
  tool(g, "gitignore", "Glob and .gitignore tester", (v) => lines(v.in).filter(Boolean).map((p) => {
    const hit = ignored(v.rules, p.trim());
    return `${hit?.ignored ? "ignored " : "kept    "} ${p}${hit ? "   (" + hit.rule + ")" : ""}`;
  }).join("\n"), [{ id: "rules", label: "Rules" }, text("Paths to test, one per line (end folders with /)")]),
];

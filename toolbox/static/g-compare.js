import { tool, text, choice, lines } from "./util.js";
import { diffLines } from "./tools-compare.js";
import { parseJSON } from "./g-data.js";
import { parseTOML } from "./g-data.js";
import { parseCSV } from "./tools-data.js";
import { el, labelled, readFile } from "./ui.js";

const line = (id, label, value) => ({ id, label, value, line: true });
const two = [{ id: "a", label: "First" }, { id: "b", label: "Second" }];
const list = (title, items) => `${title} (${items.length}):\n${items.join("\n")}`;

export function diffTokens(a, b, split) {
  const x = a.match(split) || [], y = b.match(split) || [];
  if (x.length > 3000 || y.length > 3000) throw new Error("Too long for this view; use line mode");
  const len = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--) len[i][j] = x[i] === y[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const out = [];
  const add = (kind, t) => (out.at(-1)?.[0] === kind ? (out.at(-1)[1] += t) : out.push([kind, t]));
  for (let i = 0, j = 0; i < x.length || j < y.length; ) {
    if (i < x.length && j < y.length && x[i] === y[j]) { add(" ", x[i++]); j++; }
    else if (i < x.length && (j === y.length || len[i + 1][j] >= len[i][j + 1])) add("-", x[i++]);
    else add("+", y[j++]);
  }
  return out.map(([k, t]) => (k === " " ? t : k === "-" ? `[-${t}-]` : `{+${t}+}`)).join("");
}

export function structDiff(a, b, path = "$", out = []) {
  const kind = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
  if (kind(a) !== kind(b) || (kind(a) !== "object" && kind(a) !== "array")) {
    if (a !== b) out.push(`changed ${path}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`);
    return out;
  }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const at = Array.isArray(a) ? `${path}[${k}]` : `${path}.${k}`;
    if (!Object.hasOwn(a, k)) out.push(`added ${at}: ${JSON.stringify(b[k])}`);
    else if (!Object.hasOwn(b, k)) out.push(`removed ${at}: ${JSON.stringify(a[k])}`);
    else structDiff(a[k], b[k], at, out);
    if (out.length > 1000) throw new Error("Too many differences to list");
  }
  return out;
}

const clauses = (s) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ")
  .replace(/(?:^| )(?:\(?[0-9]+(?:\.[0-9]+)*[.)]|\([a-z]\)|\([ivx]+\)) /gi, " ")
  .split(/(?<=[.;:])\s+/).map((c) => c.trim()).filter(Boolean).join("\n");

const unified = (a, b) => {
  const body = diffLines(a, b).split("\n");
  const old = body.filter((l) => l[0] !== "+").length, now = body.filter((l) => l[0] !== "-").length;
  return [`--- a`, `+++ b`, `@@ -1,${old} +1,${now} @@`, ...body.map((l) => l[0] + l.slice(2))].join("\n");
};

export function applyPatch(source, patch) {
  const src = lines(source), out = [];
  let at = 0, inHunk = false;
  for (const l of lines(patch)) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+/.exec(l);
    if (hunk) {
      const start = Math.max(0, Number(hunk[1]) - 1);
      if (start < at || start > src.length) throw new Error("The patch does not fit this text");
      out.push(...src.slice(at, start));
      at = start;
      inHunk = true;
    } else if (inHunk && (l[0] === " " || l[0] === "-" || l === "")) {
      if (src[at] !== l.slice(1)) throw new Error(`The patch does not fit at line ${at + 1}`);
      if (l[0] !== "-") out.push(src[at]);
      at++;
    } else if (inHunk && l[0] === "+") out.push(l.slice(1));
  }
  if (!inHunk) throw new Error("No hunk found in the patch");
  return [...out, ...src.slice(at)].join("\n");
}

function csvByKey(v) {
  const read = (s) => {
    const [head = [], ...rows] = parseCSV(s, s.split("\n")[0].includes(";") ? ";" : ",");
    const k = v.key ? head.indexOf(v.key.trim()) : 0;
    if (k < 0) throw new Error(`No column "${v.key}". Columns: ${head.join(", ")}`);
    return { head, map: new Map(rows.map((r) => [r[k], r])) };
  };
  const a = read(v.a), b = read(v.b);
  const changed = [];
  for (const [key, row] of a.map) {
    const other = b.map.get(key);
    if (!other) continue;
    const diffs = a.head.map((h, i) => [h, row[i], other[b.head.indexOf(h)]]).filter(([, x, y]) => y !== undefined && x !== y);
    if (diffs.length) changed.push(`${key}: ${diffs.map(([h, x, y]) => `${h} ${x} → ${y}`).join("; ")}`);
  }
  return [list("Only in first", [...a.map.keys()].filter((k) => !b.map.has(k))), list("Only in second", [...b.map.keys()].filter((k) => !a.map.has(k))), list("Changed", changed)].join("\n\n");
}

async function byteCompare(v) {
  if (!v.a || !v.b) return "";
  const diffs = [];
  let count = 0;
  const size = Math.min(v.a.size, v.b.size);
  for (let at = 0; at < size; at += 1 << 20) {
    const [x, y] = await Promise.all([v.a, v.b].map(async (f) => new Uint8Array(await f.slice(at, at + (1 << 20)).arrayBuffer())));
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      if (x[i] === y[i]) continue;
      count++;
      if (diffs.length < 20) diffs.push(`offset 0x${(at + i).toString(16)}: ${x[i].toString(16).padStart(2, "0")} / ${y[i].toString(16).padStart(2, "0")}`);
    }
  }
  if (!count && v.a.size === v.b.size) return "The files are IDENTICAL.";
  return [`Sizes: ${v.a.size} / ${v.b.size}`, `Differing bytes in the shared length: ${count}`, ...diffs].join("\n");
}

function imageCompare(root, ctx) {
  const inputs = [0, 1].map(() => el("input", { type: "file", accept: "image/*" }));
  const mode = el("select", {}, ...["difference", "overlay", "blink"].map((o) => el("option", { textContent: o })));
  const canvas = el("canvas");
  const note = el("p", { className: "note" });
  let images = [], timer = 0;
  const draw = () => {
    clearInterval(timer);
    if (images.length < 2 || !images[0] || !images[1]) return;
    const w = Math.min(1600, Math.max(images[0].width, images[1].width));
    const scale = w / Math.max(images[0].width, images[1].width);
    canvas.width = w;
    canvas.height = Math.max(images[0].height, images[1].height) * scale;
    const c = canvas.getContext("2d");
    const put = (i) => c.drawImage(images[i], 0, 0, images[i].width * scale, images[i].height * scale);
    c.globalAlpha = 1;
    c.globalCompositeOperation = "source-over";
    c.clearRect(0, 0, canvas.width, canvas.height);
    put(0);
    if (mode.value === "blink") { let n = 0; timer = setInterval(() => put(++n % 2), 600); return; }
    if (mode.value === "overlay") c.globalAlpha = 0.5;
    else c.globalCompositeOperation = "difference";
    put(1);
    note.textContent = mode.value === "difference" ? "Black means identical pixels." : "";
  };
  inputs.forEach((input, i) => {
    input.onchange = async () => {
      try {
        const img = new Image();
        img.src = await readFile(input.files[0]);
        await img.decode();
        images[i] = img;
        ctx.fail("");
        draw();
      } catch { ctx.fail("That file is not a picture this browser can show"); }
    };
    root.append(...labelled(i ? "Second picture" : "First picture", input));
  });
  mode.onchange = draw;
  root.append(...labelled("Show", mode), note, canvas);
  return () => clearInterval(timer);
}

const g = "Compare";
export default [
  tool(g, "word-diff", "Compare by word or character", (v) => diffTokens(v.a, v.b, v.by === "character" ? /[\s\S]/gu : /\s+|[\p{L}\p{N}_]+|./gu),
    [...two, choice("by", "By", ["word", "character"])], { note: "[-removed-] and {+added+}" }),
  tool(g, "side-diff", "Compare side by side", (v) => {
    const rows = diffLines(v.a, v.b).split("\n");
    const cut = (s) => (s.length > 60 ? s.slice(0, 59) + "…" : s);
    return rows.map((r) => (r[0] === " " ? `${cut(r.slice(2)).padEnd(60)}   ${cut(r.slice(2))}` : r[0] === "-" ? `${cut(r.slice(2)).padEnd(60)} < ` : `${"".padEnd(60)} > ${cut(r.slice(2))}`)).join("\n");
  }, two),
  tool(g, "struct-diff", "Compare JSON, YAML or TOML by structure", async (v) => {
    const read = async (s) => {
      if (v.format === "JSON") return parseJSON(s);
      if (v.format === "TOML") return parseTOML(s);
      const { onDevice } = await import("./util.js");
      return JSON.parse((await onDevice("yaml-json")({ in: s })).split("\n\nWarnings:")[0]);
    };
    return structDiff(await read(v.a), await read(v.b)).join("\n") || "Same structure and values";
  }, [...two, choice("format", "Format", ["JSON", "YAML", "TOML"])], { note: "Key order is ignored" }),
  tool(g, "clause-diff", "Compare clauses", (v) => diffLines(clauses(v.a), clauses(v.b)), two, { note: "Ignores wrapping, numbering and quote style", keywords: "contract legal redline" }),
  tool(g, "csv-diff", "Compare CSV files by a key column", csvByKey, [...two, line("key", "Key column name (blank uses the first)")]),
  tool(g, "byte-diff", "Compare two files byte by byte", byteCompare, [{ id: "a", label: "First file", file: true, raw: true }, { id: "b", label: "Second file", file: true, raw: true }]),
  tool(g, "patch", "Make or apply a patch", (v) => (v.mode === "make" ? unified(v.a, v.b) : applyPatch(v.a, v.b)),
    [choice("mode", "Do", ["make", "apply"]), { id: "a", label: "Original text" }, { id: "b", label: "New text, or the patch to apply" }], { keywords: "unified diff" }),
  { group: g, id: "image-diff", name: "Compare two pictures", keywords: "image overlay blink", render: imageCompare },
];

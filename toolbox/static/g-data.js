import { tool, text, choice, lines, onDevice } from "./util.js";
import { parseCSV } from "./tools-data.js";
import { el, area, labelled } from "./ui.js";

const line = (id, label, value) => ({ id, label, value, line: true });

export const parseJSON = (s) => {
  try {
    return JSON.parse(s);
  } catch (e) {
    const at = /position (\d+)/.exec(e.message);
    if (!at) throw new Error("Not valid JSON: " + e.message);
    const before = s.slice(0, Number(at[1])).split("\n");
    throw new Error(`Not valid JSON at line ${before.length}, column ${before.at(-1).length + 1}`);
  }
};

// Walks the text so that strings are never touched.
export function repairJSON(src) {
  const changes = new Set();
  let out = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'") {
      let body = "";
      for (i++; i < src.length && src[i] !== c; i++) {
        if (src[i] === "\\") body += src[i] + (src[++i] ?? "");
        else body += src[i] === '"' ? '\\"' : src[i] === "\n" ? "\\n" : src[i];
      }
      if (c === "'") { changes.add("single quotes became double quotes"); body = body.replace(/\\'/g, "'"); }
      out += '"' + body + '"';
    } else if (c === "/" && src[i + 1] === "/") {
      changes.add("removed comments");
      while (i + 1 < src.length && src[i + 1] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") {
      changes.add("removed comments");
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 1;
    } else if (c === "}" || c === "]") {
      const trimmed = out.replace(/\s*$/, "");
      if (trimmed.endsWith(",")) { changes.add("removed trailing commas"); out = trimmed.slice(0, -1); }
      out += c;
    } else {
      const word = /^[A-Za-z_$][\w$]*/.exec(src.slice(i))?.[0];
      if (!word) { out += c; continue; }
      i += word.length - 1;
      if (/^\s*:/.test(src.slice(i + 1))) { changes.add("quoted bare keys"); out += `"${word}"`; }
      else if (/^(True|False|None|undefined|NaN)$/.test(word)) {
        changes.add("replaced non-JSON words");
        out += { True: "true", False: "false" }[word] ?? "null";
      } else out += word;
    }
  }
  const value = parseJSON(out);
  return JSON.stringify(value, null, 2) + "\n\nChanges: " + ([...changes].join("; ") || "none");
}

// A subset of JSONPath: .name, ['name'], [0], [-1], [*], .* and ..name
export function jsonPath(value, path) {
  const steps = [...path.trim().replace(/^\$/, "").matchAll(/(\.\.|\.)?(?:\[\s*(\*|-?\d+|'[^']*'|"[^"]*")\s*\]|([^.[\]]+))/gy)];
  if (steps.map((m) => m[0]).join("") !== path.trim().replace(/^\$/, "")) throw new Error("Use a path such as $.store.book[0].title, [*] or ..name");
  let found = [value];
  const children = (v) => (v && typeof v === "object" ? Object.values(v) : []);
  const everywhere = (v) => [v, ...children(v).flatMap(everywhere)];
  for (const [, dots, bracket, name] of steps) {
    if (dots === "..") found = found.flatMap(everywhere);
    const key = name ?? bracket.replace(/^['"]|['"]$/g, "");
    found = found.flatMap((v) => {
      if (key === "*") return children(v);
      if (Array.isArray(v) && /^-?\d+$/.test(key)) return v.at(Number(key)) === undefined ? [] : [v.at(Number(key))];
      return v && typeof v === "object" && Object.hasOwn(v, key) ? [v[key]] : [];
    });
    if (found.length > 10000) throw new Error("Too many matches");
  }
  return found;
}

export function typesOf(value, lang) {
  const out = [];
  const pascal = (s) => (s.replace(/[^A-Za-z0-9]+/g, " ").trim().split(" ").map((w) => w[0]?.toUpperCase() + w.slice(1)).join("") || "Field").replace(/^(\d)/, "N$1");
  const names = new Set();
  const names_ = (s) => { let n = pascal(s), i = 2; while (names.has(n)) n = pascal(s) + i++; names.add(n); return n; };
  const kind = (v, hint) => {
    if (v === null) return { TypeScript: "null", Go: "any", Python: "None" }[lang];
    if (Array.isArray(v)) {
      const sample = v.length && v.every((x) => x && typeof x === "object" && !Array.isArray(x)) ? Object.assign({}, ...v) : v[0];
      const inner = v.length ? kind(sample, hint + " item") : { TypeScript: "unknown", Go: "any", Python: "Any" }[lang];
      return { TypeScript: inner + "[]", Go: "[]" + inner, Python: `list[${inner}]` }[lang];
    }
    if (typeof v !== "object") {
      const t = typeof v === "string" ? ["string", "string", "str"] : typeof v === "boolean" ? ["boolean", "bool", "bool"]
        : Number.isInteger(v) ? ["number", "int64", "int"] : ["number", "float64", "float"];
      return t[["TypeScript", "Go", "Python"].indexOf(lang)];
    }
    const name = names_(hint);
    const fields = Object.entries(v).map(([k, val]) => [k, kind(val, k)]);
    out.push({
      TypeScript: `interface ${name} {\n${fields.map(([k, t]) => `  ${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${t};`).join("\n")}\n}`,
      Go: `type ${name} struct {\n${fields.map(([k, t]) => `\t${pascal(k)} ${t} \`json:${JSON.stringify(k.replace(/`/g, ""))}\``).join("\n")}\n}`,
      Python: `class ${name}(TypedDict):\n${fields.map(([k, t]) => `    ${k.replace(/\W/g, "_")}: ${t}`).join("\n") || "    pass"}`,
    }[lang]);
    return name;
  };
  const root = kind(value, "Root");
  return out.length ? out.join("\n\n") : root;
}

// TOML: tables, arrays of tables, dotted keys, strings, numbers, booleans,
// arrays and inline tables. Dates stay as text.
export function parseTOML(src) {
  let i = 0;
  const fail = (m) => { throw new Error(`TOML line ${src.slice(0, i).split("\n").length}: ${m}`); };
  const skip = (newlines) => {
    for (;;) {
      if (/[ \t\r]/.test(src[i] || "") || (newlines && src[i] === "\n")) i++;
      else if (src[i] === "#") while (i < src.length && src[i] !== "\n") i++;
      else return;
    }
  };
  const string = () => {
    const q = src[i], triple = src.startsWith(q.repeat(3), i);
    const end = triple ? q.repeat(3) : q;
    i += end.length;
    if (triple && src[i] === "\n") i++;
    let out = "";
    while (!src.startsWith(end, i)) {
      if (i >= src.length || (!triple && src[i] === "\n")) fail("unclosed string");
      if (q === '"' && src[i] === "\\") {
        const e = src[++i];
        if (e === "u" || e === "U") {
          const n = e === "u" ? 4 : 8;
          out += String.fromCodePoint(parseInt(src.substr(i + 1, n), 16));
          i += n + 1;
        } else if (triple && /\s/.test(e)) { while (/\s/.test(src[i] || "")) i++; }
        else { out += { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" }[e] ?? e; i++; }
      } else out += src[i++];
    }
    i += end.length;
    return out;
  };
  const key = () => {
    const parts = [];
    do {
      skip(false);
      if (src[i] === '"' || src[i] === "'") parts.push(string());
      else {
        const m = /^[\w-]+/.exec(src.slice(i)) || fail("expected a key");
        parts.push(m[0]);
        i += m[0].length;
      }
      skip(false);
    } while (src[i] === "." && ++i);
    return parts;
  };
  const dig = (obj, parts) => parts.reduce((o, k) => {
    if (!Object.hasOwn(o, k)) Object.defineProperty(o, k, { value: {}, writable: true, enumerable: true, configurable: true });
    const v = Array.isArray(o[k]) ? o[k].at(-1) : o[k];
    return v && typeof v === "object" ? v : fail(`"${k}" is already a value`);
  }, obj);
  const assign = (table, parts, value) => {
    const o = dig(table, parts.slice(0, -1)), k = parts.at(-1);
    if (Object.hasOwn(o, k)) fail(`"${k}" is defined twice`);
    Object.defineProperty(o, k, { value, writable: true, enumerable: true, configurable: true });
  };
  let depth = 0;
  const value = () => {
    skip(false);
    if (++depth > 50) fail("nested too deeply");
    let result;
    if (src[i] === '"' || src[i] === "'") result = string();
    else if (src[i] === "[") {
      result = [];
      for (i++; skip(true), src[i] !== "]"; ) {
        result.push(value());
        skip(true);
        if (src[i] === ",") i++;
        else if (src[i] !== "]") fail("expected , or ]");
      }
      i++;
    } else if (src[i] === "{") {
      result = {};
      for (i++; skip(true), src[i] !== "}"; ) {
        const k = key();
        if (src[i++] !== "=") fail("expected =");
        assign(result, k, value());
        skip(true);
        if (src[i] === ",") i++;
        else if (src[i] !== "}") fail("expected , or }");
      }
      i++;
    } else {
      const m = /^(\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?|[^\s,\]}#]+)/.exec(src.slice(i)) || fail("expected a value");
      i += m[0].length;
      const w = m[0], plain = w.replace(/_/g, "");
      if (w === "true" || w === "false") result = w === "true";
      else if (/^\d{4}-|^\d\d:\d\d/.test(w)) result = w;
      else if (/^0[xob][0-9a-f]+$/i.test(plain)) result = Number(plain);
      else if (/^[+-]?(\d+(\.\d+)?([eE][+-]?\d+)?)$/.test(plain)) result = Number(plain);
      else if (/^[+-]?(inf|nan)$/.test(w)) result = w;
      else fail(`"${w}" is not a value`);
    }
    depth--;
    return result;
  };
  const root = {};
  let table = root;
  while (skip(true), i < src.length) {
    if (src[i] === "[") {
      const array = src[i + 1] === "[";
      i += array ? 2 : 1;
      const parts = key();
      if (!src.startsWith(array ? "]]" : "]", i)) fail("expected ]");
      i += array ? 2 : 1;
      if (array) {
        const parent = dig(root, parts.slice(0, -1)), k = parts.at(-1);
        if (!Object.hasOwn(parent, k)) parent[k] = [];
        if (!Array.isArray(parent[k])) fail(`"${k}" is not an array of tables`);
        parent[k].push((table = {}));
      } else table = dig(root, parts);
    } else {
      const k = key();
      if (src[i++] !== "=") fail("expected =");
      assign(table, k, value());
    }
    skip(false);
    if (i < src.length && src[i] !== "\n") fail("unexpected text after the value");
  }
  return root;
}

const csvRow = (r, sep = ",") => r.map((c) => (c.includes(sep) || /["\r\n]/.test(c) ? '"' + c.replaceAll('"', '""') + '"' : c)).join(sep);

const guessSep = (s) => {
  const first = s.split("\n", 1)[0];
  return [",", ";", "\t", "|"].sort((a, b) => first.split(b).length - first.split(a).length)[0];
};

export function csvDoctor(s) {
  const sep = guessSep(s);
  const report = [`Delimiter: ${sep === "\t" ? "tab" : sep}`];
  if (s.charCodeAt(0) === 0xfeff) report.push("Starts with a byte-order mark");
  if (s.includes("\uFFFD")) report.push("Contains replacement characters: the encoding was probably wrong");
  const crlf = (s.match(/\r\n/g) || []).length, lf = (s.match(/\n/g) || []).length;
  if (crlf && crlf !== lf) report.push("Mixed line endings");
  let rows;
  try { rows = parseCSV(s.replace(/^\uFEFF/, ""), sep); } catch (e) { return [...report, "Cannot parse: " + e.message].join("\n"); }
  const width = rows[0]?.length || 0;
  report.push(`Rows: ${rows.length}, columns: ${width}`);
  rows.forEach((r, n) => {
    if (r.length !== width) report.push(`Row ${n + 1}: ${r.length} columns instead of ${width}`);
    r.forEach((c, col) => {
      if (/^[=@\t\r]|^[+-](?![\d.]+$)/.test(c)) report.push(`Row ${n + 1}, column ${col + 1}: could run as a spreadsheet formula: ${c.slice(0, 40)}`);
      else if (c.includes('"') && c.length > 1) report.push(`Row ${n + 1}, column ${col + 1}: contains a quote mark`);
    });
  });
  return report.slice(0, 200).join("\n");
}

const keywords = "select from where group by order having limit offset insert into values update set delete create table alter drop join left right inner outer full cross on and or not null as distinct union all case when then else end in exists between like is".split(" ");

export function formatSQL(sql) {
  const tokens = sql.match(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|--[^\n]*|\/\*[\s\S]*?\*\/|[\w$.]+|<>|<=|>=|!=|\|\||::|\S/g) || [];
  const breakBefore = /^(select|from|where|group|order|having|limit|offset|insert|values|update|set|delete|union|join|left|right|inner|full|cross)$/i;
  let out = "", depth = 0, previous = "";
  for (const t of tokens) {
    const word = keywords.includes(t.toLowerCase()) ? t.toUpperCase() : t;
    const joined = /^(left|right|inner|outer|full|cross)$/i.test(previous) && /^(join|outer)$/i.test(t);
    if (breakBefore.test(t) && !joined && out) out += "\n" + "  ".repeat(depth);
    else if (/^(and|or)$/i.test(t)) out += "\n" + "  ".repeat(depth + 1);
    else if (out && !/^[,);]$/.test(t) && previous !== "(" && !out.endsWith("\n") && !(t === "(" && !keywords.includes(previous.toLowerCase()))) out += " ";
    out += word;
    if (t === "(") depth++;
    if (t === ")") depth = Math.max(0, depth - 1);
    if (t === ";" || t.startsWith("--")) out += "\n";
    previous = t;
  }
  return out.trim();
}

// CBOR and MessagePack, read from hex into plain values.
export function decodeBinary(hexText, format) {
  const clean = hexText.replace(/0x|[\s:,]/g, "");
  if (!clean || clean.length % 2 || /[^0-9a-f]/i.test(clean)) throw new Error("Paste the bytes as hex");
  const bytes = Uint8Array.from(clean.match(/../g), (h) => parseInt(h, 16));
  const view = new DataView(bytes.buffer);
  let at = 0, depth = 0;
  const need = (n) => { if (at + n > bytes.length) throw new Error("The data ends too early"); const s = at; at += n; return s; };
  const uint = (n) => { const s = need(n); let v = 0n; for (let k = 0; k < n; k++) v = (v << 8n) | BigInt(bytes[s + k]); return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString(); };
  const str = (n) => { const s = need(Number(n)); return new TextDecoder().decode(bytes.subarray(s, s + Number(n))); };
  const raw = (n) => { const s = need(Number(n)); return "h'" + [...bytes.subarray(s, s + Number(n))].map((b) => b.toString(16).padStart(2, "0")).join("") + "'"; };
  const many = (n, make) => { const out = []; for (let k = 0; k < n; k++) out.push(make()); return out; };
  const deeper = (fn) => { if (++depth > 64) throw new Error("Nested too deeply"); const v = fn(); depth--; return v; };
  const float = (n) => { const s = need(n); return n === 4 ? view.getFloat32(s) : view.getFloat64(s); };
  const cbor = () => deeper(() => {
    const b = bytes[need(1)], major = b >> 5, info = b & 31;
    if (major === 7) {
      if (info === 20 || info === 21) return info === 21;
      if (info === 22 || info === 23) return null;
      if (info === 26) return float(4);
      if (info === 27) return float(8);
      throw new Error("Unsupported CBOR simple value");
    }
    if (info > 27) throw new Error("Indefinite-length CBOR is not supported");
    const n = info < 24 ? info : uint(1 << (info - 24));
    if (major === 0) return n;
    if (major === 1) return -1 - Number(n);
    if (major === 2) return raw(n);
    if (major === 3) return str(n);
    if (major === 4) return many(n, cbor);
    if (major === 5) return Object.fromEntries(many(n, () => [String(cbor()), cbor()]));
    return { tag: n, value: cbor() };
  });
  const pack = () => deeper(() => {
    const b = bytes[need(1)];
    if (b < 0x80) return b;
    if (b >= 0xe0) return b - 256;
    if (b >> 4 === 8) return Object.fromEntries(many(b & 15, () => [String(pack()), pack()]));
    if (b >> 4 === 9) return many(b & 15, pack);
    if (b >> 5 === 5) return str(b & 31);
    if (b === 0xc0) return null;
    if (b === 0xc2 || b === 0xc3) return b === 0xc3;
    if (b >= 0xc4 && b <= 0xc6) return raw(uint(1 << (b - 0xc4)));
    if (b === 0xca) return float(4);
    if (b === 0xcb) return float(8);
    if (b >= 0xcc && b <= 0xcf) return uint(1 << (b - 0xcc));
    if (b >= 0xd0 && b <= 0xd3) {
      const n = 1 << (b - 0xd0), v = BigInt.asIntN(n * 8, BigInt(uint(n)));
      return Number(v);
    }
    if (b >= 0xd9 && b <= 0xdb) return str(uint(1 << (b - 0xd9)));
    if (b === 0xdc || b === 0xdd) return many(uint(b === 0xdc ? 2 : 4), pack);
    if (b === 0xde || b === 0xdf) return Object.fromEntries(many(uint(b === 0xde ? 2 : 4), () => [String(pack()), pack()]));
    throw new Error("Unsupported MessagePack byte 0x" + b.toString(16));
  });
  const value = format === "CBOR" ? cbor() : pack();
  return JSON.stringify(value, null, 2) + (at < bytes.length ? `\n\n${bytes.length - at} bytes left over` : "");
}

export function protoRaw(bytes, depth = 0) {
  let at = 0;
  const varint = () => {
    let v = 0n, shift = 0n;
    for (;;) {
      if (at >= bytes.length || shift > 63n) throw new Error("not protobuf");
      const b = bytes[at++];
      v |= BigInt(b & 127) << shift;
      if (!(b & 128)) return v;
      shift += 7n;
    }
  };
  const out = [];
  while (at < bytes.length) {
    const key = varint(), field = key >> 3n, wire = Number(key & 7n);
    if (field === 0n) throw new Error("not protobuf");
    const pad = "  ".repeat(depth);
    if (wire === 0) out.push(`${pad}${field}: varint ${varint()}`);
    else if (wire === 1 || wire === 5) {
      const n = wire === 1 ? 8 : 4;
      if (at + n > bytes.length) throw new Error("not protobuf");
      out.push(`${pad}${field}: fixed${n * 8} 0x${[...bytes.subarray(at, (at += n))].reverse().map((b) => b.toString(16).padStart(2, "0")).join("")}`);
    } else if (wire === 2) {
      const n = Number(varint());
      if (at + n > bytes.length) throw new Error("not protobuf");
      const part = bytes.subarray(at, (at += n));
      const asText = new TextDecoder().decode(part);
      let nested = null;
      if (depth < 8 && n && !/^[\x20-\x7e\n\t]*$/.test(asText)) { try { nested = protoRaw(part, depth + 1); } catch { /* bytes */ } }
      if (nested) out.push(`${pad}${field}: message {`, nested, `${pad}}`);
      else if (/^[^\x00-\x08\x0e-\x1f\uFFFD]*$/.test(asText)) out.push(`${pad}${field}: string ${JSON.stringify(asText)}`);
      else out.push(`${pad}${field}: ${n} bytes`);
    } else throw new Error("not protobuf");
  }
  return out.join("\n");
}

export function configToJSON(src, kind) {
  if (kind === "plist (XML)") {
    const doc = new DOMParser().parseFromString(src, "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("Not valid XML");
    const read = (n) => {
      if (n.tagName === "dict") {
        const kids = [...n.children];
        return Object.fromEntries(kids.filter((k) => k.tagName === "key").map((k) => [k.textContent, read(k.nextElementSibling)]));
      }
      if (n.tagName === "array") return [...n.children].map(read);
      if (n.tagName === "true" || n.tagName === "false") return n.tagName === "true";
      return n.tagName === "integer" || n.tagName === "real" ? Number(n.textContent) : n.textContent;
    };
    return JSON.stringify(read(doc.documentElement.firstElementChild), null, 2);
  }
  const root = Object.create(null);
  let section = root;
  for (const raw of lines(src)) {
    const l = raw.trim();
    if (!l || l.startsWith("#") || (kind !== ".env" && (l.startsWith(";") || l.startsWith("!")))) continue;
    if (kind === "INI" && /^\[.*\]$/.test(l)) { section = root[l.slice(1, -1)] ||= Object.create(null); continue; }
    const m = /^(?:export\s+)?([^=:]+?)\s*[=:]\s*(.*)$/.exec(l);
    if (!m) throw new Error("Not a key and value: " + l);
    section[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return JSON.stringify(root, null, 2);
}

const xmlDoc = (s) => {
  const doc = new DOMParser().parseFromString(s, "application/xml");
  const bad = doc.querySelector("parsererror");
  if (bad) throw new Error("Not well-formed XML: " + bad.textContent.slice(0, 200));
  return doc;
};

function xmlLayout(s, indent) {
  xmlDoc(s);
  const tokens = s.match(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]*>|[^<]+/g) || [];
  if (!indent) return tokens.filter((t) => t.trim()).join("");
  let depth = 0, out = "", textLast = false;
  for (const t of tokens) {
    if (!t.trim()) continue;
    const closing = t.startsWith("</"), opening = /^<[^!?/]/.test(t) && !t.endsWith("/>");
    if (closing) depth--;
    if (!t.startsWith("<")) { out += t.trim(); textLast = true; continue; }
    out += closing && textLast ? t : (out ? "\n" : "") + "  ".repeat(Math.max(0, depth)) + t;
    textLast = false;
    if (opening) depth++;
  }
  return out;
}

function xmlToJSON(s) {
  const read = (n) => {
    const out = {};
    for (const a of n.attributes) out["@" + a.name] = a.value;
    for (const c of n.children) {
      const v = read(c);
      if (Object.hasOwn(out, c.tagName)) out[c.tagName] = [].concat(out[c.tagName], [v]);
      else out[c.tagName] = v;
    }
    const own = [...n.childNodes].filter((c) => c.nodeType === 3 || c.nodeType === 4).map((c) => c.textContent).join("").trim();
    if (!Object.keys(out).length) return own;
    if (own) out["#text"] = own;
    return out;
  };
  const root = xmlDoc(s).documentElement;
  return JSON.stringify({ [root.tagName]: read(root) }, null, 2);
}

function xpath(s, expr) {
  const doc = xmlDoc(s);
  const r = doc.evaluate(expr, doc, doc.createNSResolver(doc.documentElement), 0, null);
  if (r.resultType === 1) return String(r.numberValue);
  if (r.resultType === 2) return r.stringValue;
  if (r.resultType === 3) return String(r.booleanValue);
  const out = [];
  for (let n; (n = r.iterateNext()) && out.length < 1000; ) out.push(n.nodeType === 1 ? new XMLSerializer().serializeToString(n) : n.textContent);
  return out.join("\n") || "No match";
}

function jsonTree(root, ctx) {
  const input = area({ value: ctx.values.in || "" });
  const filter = el("input", { placeholder: "Filter by key or value", ariaLabel: "Filter" });
  const path = el("input", { readOnly: true, ariaLabel: "Path of the chosen entry", className: "mono" });
  const tree = el("div", { className: "mono tree" });
  const draw = () => {
    ctx.fail("");
    tree.textContent = "";
    if (!input.value.trim()) return;
    let value;
    try { value = parseJSON(input.value); } catch (e) { return ctx.fail(e); }
    const q = filter.value.toLowerCase();
    let shown = 0;
    const node = (key, v, at) => {
      const nested = v && typeof v === "object";
      const label = el("button", { type: "button", className: "link", textContent: key + (nested ? (Array.isArray(v) ? ` [${v.length}]` : " {}") : ": " + JSON.stringify(v)) });
      label.onclick = () => { path.value = at; path.select(); };
      if (!nested) return !q || (key + JSON.stringify(v)).toLowerCase().includes(q) ? el("div", {}, label) : null;
      if (shown++ > 2000) return el("div", { textContent: "… too large to show more" });
      const kids = Object.entries(v).slice(0, 500).map(([k, c]) => node(k, c, Array.isArray(v) ? `${at}[${k}]` : /^[A-Za-z_]\w*$/.test(k) ? `${at}.${k}` : `${at}[${JSON.stringify(k)}]`)).filter(Boolean);
      if (q && !kids.length && !key.toLowerCase().includes(q)) return null;
      const d = el("details", { open: !!q || at === "$" }, el("summary", {}, label), ...kids);
      return d;
    };
    tree.append(node("$", value, "$") || "Nothing matches");
  };
  input.oninput = filter.oninput = draw;
  root.append(...labelled("JSON", input), filter, ...labelled("Path (select and copy)", path), tree);
  draw();
}

const g = "Data";
export default [
  { group: g, id: "json-tree", name: "JSON tree explorer", keywords: "browse path", render: jsonTree },
  tool(g, "json-repair", "Repair broken JSON", (v) => repairJSON(v.in), undefined, { keywords: "fix trailing comma comments" }),
  tool(g, "json-path", "Query JSON with a path", (v) => JSON.stringify(jsonPath(parseJSON(v.in), v.path), null, 2), [text("JSON"), line("path", "JSONPath", "$..")], { keywords: "jsonpath jq filter" }),
  tool(g, "json-schema", "Validate against a JSON Schema", onDevice("json-schema"), [text("JSON"), { id: "schema", label: "Schema" }]),
  tool(g, "json-types", "JSON to type definitions", (v) => typesOf(parseJSON(v.in), v.lang), [text("JSON"), choice("lang", "Language", ["TypeScript", "Go", "Python"])]),
  tool(g, "jsonl", "JSON Lines", (v) => {
    const rows = lines(v.in).map((l, i) => [l, i]).filter(([l]) => l.trim()).map(([l, i]) => {
      try { return JSON.parse(l); } catch { throw new Error(`Line ${i + 1} is not JSON`); }
    }).filter((r) => !v.filter || JSON.stringify(r).includes(v.filter));
    return v.to === "JSON array" ? JSON.stringify(rows, null, 2) : rows.map((r) => JSON.stringify(r)).join("\n");
  }, [text("One JSON value per line"), line("filter", "Keep lines containing"), choice("to", "Output", ["JSON array", "JSON Lines"])], { keywords: "ndjson" }),
  tool(g, "yaml-json", "YAML to JSON", onDevice("yaml-json"), [text("YAML")]),
  tool(g, "json-yaml", "JSON to YAML", onDevice("json-yaml"), [text("JSON")]),
  tool(g, "toml-json", "TOML to JSON or YAML", async (v) => {
    const json = JSON.stringify(parseTOML(v.in), null, 2);
    return v.to === "JSON" ? json : onDevice("json-yaml")({ in: json });
  }, [text("TOML"), choice("to", "To", ["JSON", "YAML"])]),
  tool(g, "xml-format", "XML format and check", (v) => xmlLayout(v.in, v.mode === "format"), [text("XML"), choice("mode", "Output", ["format", "minify"])], { keywords: "well-formed validate" }),
  tool(g, "xml-json", "XML to JSON", (v) => xmlToJSON(v.in), [text("XML")]),
  tool(g, "xpath", "XPath tester", (v) => xpath(v.in, v.expr), [text("XML"), line("expr", "XPath", "//*")]),
  tool(g, "csv-doctor", "CSV doctor", (v) => csvDoctor(v.in), [text("CSV")], { keywords: "broken delimiter encoding formula injection" }),
  tool(g, "csv-columns", "CSV pick and reorder columns", (v) => {
    const sep = guessSep(v.in), rows = parseCSV(v.in, sep);
    const head = rows[0] || [];
    const wanted = v.columns.split(",").map((c) => c.trim()).filter(Boolean).map((c) => {
      const at = /^\d+$/.test(c) ? Number(c) - 1 : head.indexOf(c);
      if (at < 0 || at >= head.length) throw new Error(`No column "${c}". Columns: ${head.join(", ")}`);
      return at;
    });
    return rows.map((r) => csvRow((wanted.length ? wanted : head.map((_, i) => i)).map((i) => r[i] ?? ""), sep)).join("\n");
  }, [text("CSV with a header row"), line("columns", "Columns to keep, in order (names or numbers)")]),
  tool(g, "csv-merge", "CSV merge or split", (v) => {
    const a = parseCSV(v.in, guessSep(v.in));
    if (v.mode === "split into parts") {
      const n = Number(v.size);
      if (!Number.isInteger(n) || n < 1) throw new Error("Rows per part must be a whole number");
      const [head, ...rows] = a, out = [];
      for (let i = 0; i < rows.length; i += n) out.push(`--- part ${i / n + 1}`, ...[head, ...rows.slice(i, i + n)].map((r) => csvRow(r)));
      return out.join("\n");
    }
    const b = parseCSV(v.other, guessSep(v.other));
    const head = [...new Set([...(a[0] || []), ...(b[0] || [])])];
    const body = (t) => t.slice(1).map((r) => head.map((h) => r[t[0].indexOf(h)] ?? ""));
    return [head, ...body(a), ...body(b)].map((r) => csvRow(r)).join("\n");
  }, [text("First CSV"), { id: "other", label: "Second CSV (for merging)" }, choice("mode", "Do", ["merge by column name", "split into parts"]), line("size", "Rows per part", "100")]),
  tool(g, "sql-format", "SQL formatter", (v) => formatSQL(v.in), [text("SQL")]),
  tool(g, "beautify", "Beautify or minify HTML, CSS, JavaScript", (v) => {
    const src = v.in;
    if (v.lang === "HTML") {
      if (v.mode === "minify") return src.replace(/<!--[\s\S]*?-->/g, "").replace(/>\s+</g, "> <").trim();
      let depth = 0;
      return (src.match(/<(script|style|pre|textarea)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->|<[^>]*>|[^<]+/gi) || []).filter((t) => t.trim()).map((t) => {
        if (t.startsWith("</")) depth = Math.max(0, depth - 1);
        const out = "  ".repeat(depth) + t.trim();
        if (/^<[^!/]/.test(t) && !t.endsWith("/>") && !/^<(br|img|input|meta|link|hr|source|area|base|col|embed|wbr|script|style|pre|textarea)\b/i.test(t)) depth++;
        return out;
      }).join("\n");
    }
    // Strings and comments are kept whole; only space around braces moves.
    const tokens = src.match(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|[{};]|\n|[ \t\r]+|[^\s{};"'`/]+|\//g) || [];
    if (v.mode === "minify") {
      return tokens.filter((t) => !t.startsWith("/*") && !(v.lang === "JavaScript" && t.startsWith("//")))
        .map((t) => (/^[ \t\r]+$/.test(t) ? " " : t)).join("").replace(v.lang === "CSS" ? /\s*\n\s*/g : /\n\s*/g, v.lang === "CSS" ? "" : "\n").trim();
    }
    let depth = 0, parens = 0, out = "", fresh = true;
    for (const t of tokens) {
      if (/^\s+$/.test(t)) { if (!fresh) out += " "; continue; }
      parens += (t.match(/\(/g) || []).length - (t.match(/\)/g) || []).length;
      if (t === "}") { depth = Math.max(0, depth - 1); if (!fresh) out += "\n"; fresh = true; }
      if (fresh) out += "  ".repeat(depth);
      out += t;
      fresh = false;
      if (t === "{") depth++;
      if (t === "{" || t === "}" || (t === ";" && parens <= 0) || t.startsWith("//")) { out = out.replace(/[ \t]+$/, "") + "\n"; fresh = true; }
    }
    return out.trim();
  }, [text("Source"), choice("lang", "Language", ["HTML", "CSS", "JavaScript"]), choice("mode", "Do", ["beautify", "minify"])], { note: "A simple layout pass; check minified output before using it" }),
  tool(g, "binary-decode", "CBOR and MessagePack decode", (v) => decodeBinary(v.in, v.format), [text("Bytes as hex"), choice("format", "Format", ["CBOR", "MessagePack"])]),
  tool(g, "protobuf", "Protobuf decode without a schema", (v) => {
    const clean = v.in.replace(/0x|[\s:,]/g, "");
    if (!clean || clean.length % 2 || /[^0-9a-f]/i.test(clean)) throw new Error("Paste the bytes as hex");
    return protoRaw(Uint8Array.from(clean.match(/../g), (h) => parseInt(h, 16)));
  }, [text("Bytes as hex")], { note: "Field types are guesses" }),
  tool(g, "config-json", "plist, INI, .env and .properties to JSON", (v) => configToJSON(v.in, v.kind), [text("File contents"), choice("kind", "Format", ["INI", ".env", ".properties", "plist (XML)"])]),
];

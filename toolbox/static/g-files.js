import { tool, text, choice, lines } from "./util.js";
import { el, area, button, labelled } from "./ui.js";
import { hexDump } from "./g-encode.js";
import { secretKind } from "./secrets.js";

const line = (id, label, value) => ({ id, label, value, line: true });
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());
const fileIn = (label = "File (stays in this browser)") => ({ id: "file", label, file: true, raw: true });

const magic = [
  ["25504446", "PDF document", ["pdf"]], ["89504e470d0a1a0a", "PNG image", ["png"]], ["ffd8ff", "JPEG image", ["jpg", "jpeg"]], ["47494638", "GIF image", ["gif"]],
  ["504b0304", "ZIP container (also docx, xlsx, pptx, jar, apk)", ["zip", "docx", "xlsx", "pptx", "jar", "apk", "odt", "ods", "odp", "epub"]], ["1f8b", "gzip", ["gz", "tgz"]],
  ["377abcaf271c", "7-Zip", ["7z"]], ["526172211a07", "RAR", ["rar"]], ["d0cf11e0a1b11ae1", "Legacy Office or MSG (OLE)", ["doc", "xls", "ppt", "msg", "msi"]],
  ["4d5a", "Windows executable or DLL", ["exe", "dll", "sys", "scr"]], ["7f454c46", "Linux executable (ELF)", ["", "so", "o", "bin", "elf"]], ["cffaedfe", "macOS executable (Mach-O)", ["", "dylib"]],
  ["53514c69746520666f726d6174203300", "SQLite database", ["db", "sqlite", "sqlite3"]], ["000000..66747970", "MP4 or HEIC family", ["mp4", "m4a", "mov", "heic", "avif"]],
  ["52494646........57454250", "WebP image", ["webp"]], ["52494646........57415645", "WAV audio", ["wav"]], ["494433", "MP3 audio", ["mp3"]], ["fffb", "MP3 audio", ["mp3"]],
  ["664c6143", "FLAC audio", ["flac"]], ["4f676753", "Ogg media", ["ogg", "opus"]], ["1a45dfa3", "Matroska or WebM", ["mkv", "webm"]], ["2321", "Script with a shebang line", ["sh", "py", "pl", ""]],
  ["425a68", "bzip2", ["bz2"]], ["fd377a585a00", "xz", ["xz"]], ["28b52ffd", "Zstandard", ["zst"]], ["4c000000", "Windows shortcut (LNK)", ["lnk"]], ["7b5c727466", "Rich Text", ["rtf"]],
];

export async function fileType(file) {
  const head = await bytesOf(file.slice(0, 600));
  const hex = [...head.subarray(0, 32)].map((b) => b.toString(16).padStart(2, "0")).join("");
  let hit = magic.find(([m]) => new RegExp("^" + m).test(hex));
  if (!hit && String.fromCharCode(...head.subarray(257, 262)) === "ustar") hit = ["", "tar archive", ["tar"]];
  if (!hit && !head.some((b) => b === 0)) hit = ["", "Text", ["txt", "csv", "json", "xml", "html", "md", "log", "js", "py", "yaml", "yml", "svg", "eml", "ini", "css", "sh", ""]];
  const name = file.name || "";
  const ext = name.includes(".") ? name.split(".").at(-1).toLowerCase() : "";
  const out = [`Content: ${hit ? hit[1] : "unknown binary data"}`, `Name ends: ${ext ? "." + ext : "(no extension)"}`, `Size: ${file.size} bytes`];
  if (hit && !hit[2].includes(ext)) out.push("WARNING: the extension does not match the content");
  if (/\.[a-z0-9]{2,4}\.(exe|scr|bat|cmd|com|js|vbs|lnk|ps1|hta)$/i.test(name)) out.push("WARNING: double extension that ends in something that runs");
  if (name.includes("‮")) out.push("WARNING: the name hides its real ending with a right-to-left override");
  return out.join("\n");
}

export function strings(bytes, min) {
  const out = [];
  let ascii = "", wide = "";
  const push = (s) => { if (s.length >= min && out.length < 5000) out.push(s); };
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 32 && b < 127) ascii += String.fromCharCode(b); else { push(ascii); ascii = ""; }
    if (i % 2 === 0) {
      if (b >= 32 && b < 127 && bytes[i + 1] === 0) wide += String.fromCharCode(b); else { push(wide); wide = ""; }
    }
  }
  push(ascii);
  push(wide);
  return out;
}

export function entropy(bytes) {
  const counts = new Array(256).fill(0);
  for (const b of bytes) counts[b]++;
  return counts.reduce((h, c) => (c ? h - (c / bytes.length) * Math.log2(c / bytes.length) : h), 0);
}

export async function listArchive(file) {
  const total = file.size;
  const head = await bytesOf(file.slice(0, 4));
  const entries = [];
  if (head[0] === 0x50 && head[1] === 0x4b) {
    const from = Math.max(0, total - 65557);
    const tail = await bytesOf(file.slice(from));
    let at = tail.length - 22;
    while (at >= 0 && !(tail[at] === 0x50 && tail[at + 1] === 0x4b && tail[at + 2] === 5 && tail[at + 3] === 6)) at--;
    if (at < 0) throw new Error("The ZIP directory is missing or damaged");
    const end = new DataView(tail.buffer, tail.byteOffset + at);
    const count = end.getUint16(10, true), size = end.getUint32(12, true), offset = end.getUint32(16, true);
    if (offset === 0xffffffff || size > 8 << 20) throw new Error("This archive is too large to list here");
    const dir = await bytesOf(file.slice(offset, offset + size));
    const view = new DataView(dir.buffer);
    for (let p = 0, n = 0; n < count && p + 46 <= dir.length; n++) {
      if (view.getUint32(p, true) !== 0x02014b50) throw new Error("The ZIP directory is damaged");
      const flags = view.getUint16(p + 8, true), packed = view.getUint32(p + 20, true), size2 = view.getUint32(p + 24, true);
      const nameLen = view.getUint16(p + 28, true), skip = view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
      const name = new TextDecoder().decode(dir.subarray(p + 46, p + 46 + nameLen));
      entries.push({ name, size: size2, packed, encrypted: !!(flags & 1), link: ((view.getUint32(p + 38, true) >>> 16) & 0xf000) === 0xa000 });
      p += 46 + nameLen + skip;
    }
  } else {
    for (let at = 0; at + 512 <= total && entries.length < 5000; ) {
      const h = await bytesOf(file.slice(at, at + 512));
      if (h.every((b) => b === 0)) break;
      const field = (a, n) => new TextDecoder().decode(h.subarray(a, a + n)).replace(/\0.*$/s, "");
      if (field(257, 5) !== "ustar") throw new Error("Not a ZIP or uncompressed tar file");
      const size = parseInt(field(124, 12).trim() || "0", 8);
      if (!(size >= 0)) throw new Error("The tar file is damaged");
      const name = (field(345, 155) ? field(345, 155) + "/" : "") + field(0, 100);
      entries.push({ name, size, packed: size, link: h[156] === 49 || h[156] === 50 });
      at += 512 + Math.ceil(size / 512) * 512;
    }
  }
  const sum = entries.reduce((s, e) => s + e.size, 0);
  const flags = (e) => [/(^|[\\/])\.\.([\\/]|$)|^[\\/]|^[A-Za-z]:/.test(e.name) && "PATH TRAVERSAL", /\.(exe|dll|scr|bat|cmd|com|js|jse|vbs|ps1|hta|lnk|jar|msi|sh)$/i.test(e.name) && "executable",
    e.packed && e.size / e.packed > 100 && e.size > 1e6 && "very high compression", e.encrypted && "encrypted", e.link && "link"].filter(Boolean).join(", ");
  return [`${entries.length} entries, ${sum} bytes unpacked from ${total}`, sum > 1e9 || (total && sum / total > 100 && sum > 1e8) ? "WARNING: possible decompression bomb" : "",
    "", ...entries.slice(0, 2000).map((e) => `${String(e.size).padStart(10)}  ${e.name}${flags(e) ? "   [" + flags(e) + "]" : ""}`)].join("\n");
}

// Indicators only: compressed parts of a file can hide any of these.
export async function riskIndicators(file) {
  if (file.size > 50 << 20) throw new Error("Up to 50 MB");
  const raw = new TextDecoder("latin1").decode(await bytesOf(file));
  const found = [];
  if (raw.startsWith("%PDF")) {
    const text = raw.replace(/#([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16)));
    for (const [re, what] of [[/\/JavaScript\b|\/JS\b/, "JavaScript"], [/\/OpenAction\b|\/AA\b/, "actions that run on opening"], [/\/Launch\b/, "launches a program"], [/\/EmbeddedFile\b/, "embedded files"], [/\/URI\b/, "web links"], [/\/SubmitForm\b/, "sends form data"], [/\/XFA\b/, "XFA form"], [/\/RichMedia\b/, "rich media"], [/\/Encrypt\b/, "encrypted"], [/\/ObjStm\b/, "compressed objects (their contents were NOT inspected)"]])
      if (re.test(text)) found.push(what);
  } else if (raw.startsWith("PK")) {
    const listing = await listArchive(file);
    for (const [re, what] of [[/vbaProject\.bin/i, "VBA macros"], [/externalLinks?\//i, "external links"], [/embeddings\/|oleObject/i, "embedded objects"], [/activeX/i, "ActiveX controls"], [/customXml/i, "custom XML data"], [/comments\d*\.xml/i, "comments"], [/PATH TRAVERSAL/, "unsafe entry names"]])
      if (re.test(listing)) found.push(what);
  } else if (raw.startsWith("\xd0\xcf\x11\xe0")) {
    if (/V\0B\0A\0|VBA/.test(raw)) found.push("VBA macros");
    if (/O\0l\0e\0|Ole10Native/.test(raw)) found.push("embedded objects");
    found.push("legacy format (inspect with care)");
  } else if (raw.startsWith("{\\rtf")) {
    if (/\\obj(data|emb|autlink)/.test(raw)) found.push("embedded or linked objects");
  } else throw new Error("Choose a PDF, Office or RTF file");
  return (found.length ? "Indicators found:\n- " + found.join("\n- ") : "No indicator found") + "\n\nThis is NOT a malware verdict.";
}

const headerLines = (s) => lines(s.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, " "));

export function emailHeaders(s) {
  const all = headerLines(s).map((l) => /^([A-Za-z0-9-]+):\s*(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1].toLowerCase(), m[2]]);
  if (!all.length) throw new Error("Paste the full message headers");
  const get = (n) => all.find(([k]) => k === n)?.[1] || "";
  const out = ["from", "to", "subject", "date", "reply-to", "return-path", "message-id"].filter(get).map((n) => `${n}: ${get(n)}`);
  const hops = all.filter(([k]) => k === "received").map(([, v]) => v).reverse();
  let previous = null;
  out.push("", "Path (oldest first):");
  hops.forEach((h, i) => {
    const at = Date.parse(h.slice(h.lastIndexOf(";") + 1).replace(/\(.*?\)/g, "").trim());
    const delay = previous && at ? `  +${Math.round((at - previous) / 1000)} s` : "";
    if (at) previous = at;
    out.push(`${i + 1}. ${h.slice(0, h.lastIndexOf(";") > 0 ? h.lastIndexOf(";") : h.length)}${delay}`);
  });
  const auth = all.filter(([k]) => k === "authentication-results" || k === "received-spf").map(([, v]) => v).join("; ");
  out.push("", "Results recorded by servers (not re-checked here):");
  for (const check of ["spf", "dkim", "dmarc"]) out.push(`${check.toUpperCase()}: ${new RegExp(check + "=(\\w+)", "i").exec(auth)?.[1] || (check === "spf" ? /^(\w+)/.exec(get("received-spf"))?.[1] : "") || "not recorded"}`);
  const domain = (v) => /@([\w.-]+)/.exec(v)?.[1]?.toLowerCase();
  const warn = [];
  if (get("reply-to") && domain(get("reply-to")) !== domain(get("from"))) warn.push("replies go to a different domain");
  if (get("return-path") && domain(get("return-path")) && domain(get("return-path")) !== domain(get("from"))) warn.push("the bounce address is on a different domain");
  return [...out, ...(warn.length ? ["", "WARNINGS: " + warn.join("; ")] : [])].join("\n");
}

const qp = (s) => new TextDecoder().decode(Uint8Array.from(s.replace(/=\r?\n/g, "").match(/=[0-9A-F]{2}|[\s\S]/gi) || [], (c) => (c.length === 3 ? parseInt(c.slice(1), 16) : c.charCodeAt(0) & 255)));

export async function readEML(raw) {
  const { Sha256 } = await import("./sha256.js");
  const attachments = [], texts = [];
  let parts = 0;
  const walk = (message, depth) => {
    if (depth > 8 || ++parts > 200) return;
    const split = /\r?\n\r?\n/.exec(message);
    const heads = headerLines(message);
    const body = split ? message.slice(split.index + split[0].length) : "";
    const get = (n) => heads.find((l) => l.toLowerCase().startsWith(n + ":"))?.slice(n.length + 1).trim() || "";
    const type = get("content-type") || "text/plain";
    const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
    if (boundary) {
      for (const piece of body.split("--" + boundary).slice(1)) if (!piece.startsWith("--")) walk(piece.replace(/^\r?\n/, ""), depth + 1);
      return;
    }
    const encoding = get("content-transfer-encoding").toLowerCase();
    const name = /(?:filename|name)\*?="?([^";]+)"?/i.exec(get("content-disposition") + ";" + type)?.[1];
    let data;
    if (encoding === "base64") {
      try { data = Uint8Array.from(atob(body.replace(/[^A-Za-z0-9+/=]/g, "")), (c) => c.charCodeAt(0)); } catch { data = new Uint8Array(); }
    } else data = encoding === "quoted-printable" ? new TextEncoder().encode(qp(body)) : new TextEncoder().encode(body);
    if (name || !type.startsWith("text/")) attachments.push(`${name || "(unnamed)"}  ${type.split(";")[0]}  ${data.length} bytes\n  SHA-256 ${new Sha256().update(data).hex()}`);
    else if (type.startsWith("text/plain") || !texts.length) {
      const text = new TextDecoder().decode(data);
      texts.push(type.startsWith("text/html") ? text.replace(/<(style|script)[\s\S]*?<\/\1>/gi, "").replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n").replace(/<[^>]*>/g, "") : text);
    }
  };
  walk(raw, 0);
  const wanted = headerLines(raw).filter((l) => /^(from|to|cc|subject|date):/i.test(l));
  return [...wanted, "", texts.join("\n---\n").slice(0, 100000), "", `Attachments (${attachments.length}):`, ...attachments].join("\n");
}

export function lookalikes(domain) {
  const d = domain.trim().toLowerCase().replace(/^https?:\/\/|\/.*$/g, "");
  const dot = d.indexOf(".");
  if (dot < 1) throw new Error("Enter a domain such as example.com");
  const name = d.slice(0, dot), rest = d.slice(dot);
  const out = new Map();
  const add = (v, why) => { if (v && v !== name && !out.has(v + rest)) out.set(v + rest, why); };
  const swaps = { o: "0", 0: "o", l: "1", 1: "l", i: "l", m: "rn", rn: "m", e: "3", a: "4", s: "5", g: "q", w: "vv", d: "cl" };
  for (const [from, to] of Object.entries(swaps)) if (name.includes(from)) add(name.replace(from, to), "lookalike characters");
  for (let i = 0; i < name.length; i++) {
    add(name.slice(0, i) + name.slice(i + 1), "missing letter");
    add(name.slice(0, i) + name[i] + name.slice(i), "doubled letter");
    if (i + 1 < name.length) add(name.slice(0, i) + name[i + 1] + name[i] + name.slice(i + 2), "swapped letters");
    if (i) add(name.slice(0, i) + "-" + name.slice(i), "added hyphen");
  }
  for (const [c, cyr] of [["a", "а"], ["e", "е"], ["o", "о"], ["p", "р"], ["c", "с"]]) if (name.includes(c)) add(name.replace(c, cyr), "Cyrillic letter that looks identical");
  for (const tld of [".co", ".net", ".org", ".cm", ".info"]) if (tld !== rest) out.set(name + tld, "other ending");
  return [...out].slice(0, 300).map(([v, why]) => `${v.padEnd(35)} ${why}`).join("\n");
}

export function scanSecrets(s) {
  const rules = [["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/], ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/], ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bgithub_pat_\w{40,}/],
    ["Stripe secret key", /\bsk_live_[A-Za-z0-9]{16,}/], ["Slack token", /\bxox[abpr]-[A-Za-z0-9-]{10,}/], ["Google API key", /\bAIza[\w-]{35}\b/], ["JSON Web Token", /\beyJ[\w-]{8,}\.eyJ[\w-]+\.[\w-]+/],
    ["password in a URL", /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@\/]+:[^\s@\/]+@/i], ["password or secret assignment", /\b(password|passwd|pwd|secret|api[_-]?key|token)\b["']?\s*[:=]\s*["']?[^\s"']{6,}/i]];
  const found = [];
  lines(s).forEach((l, i) => {
    for (const [name, re] of rules) if (re.test(l)) found.push(`line ${i + 1}: ${name}`);
    if (secretKind(l) === "card number") found.push(`line ${i + 1}: card number`);
  });
  return found.slice(0, 500).join("\n") || "No known secret pattern found (that is not proof there is none)";
}

const cvss31 = { AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }, AC: { L: 0.77, H: 0.44 }, UI: { N: 0.85, R: 0.62 }, C: { H: 0.56, L: 0.22, N: 0 }, I: { H: 0.56, L: 0.22, N: 0 }, A: { H: 0.56, L: 0.22, N: 0 } };

export function cvss(vector) {
  const m = Object.fromEntries(vector.trim().replace(/^CVSS:3\.[01]\//i, "").toUpperCase().split("/").map((p) => p.split(":")));
  const need = ["AV", "AC", "PR", "UI", "S", "C", "I", "A"];
  const privileges = m.S === "C" ? { N: 0.85, L: 0.68, H: 0.5 } : { N: 0.85, L: 0.62, H: 0.27 };
  if (need.some((k) => !(k === "PR" ? privileges : k === "S" ? { U: 1, C: 1 } : cvss31[k]).hasOwnProperty(m[k]))) throw new Error("Give all of AV AC PR UI S C I A, for example CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H");
  const iss = 1 - (1 - cvss31.C[m.C]) * (1 - cvss31.I[m.I]) * (1 - cvss31.A[m.A]);
  const impact = m.S === "U" ? 6.42 * iss : 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15;
  const exploit = 8.22 * cvss31.AV[m.AV] * cvss31.AC[m.AC] * privileges[m.PR] * cvss31.UI[m.UI];
  const up = (x) => { const n = Math.round(x * 100000); return n % 10000 === 0 ? n / 100000 : (Math.floor(n / 10000) + 1) / 10; };
  const score = impact <= 0 ? 0 : up(Math.min((m.S === "U" ? 1 : 1.08) * (impact + exploit), 10));
  const rating = score === 0 ? "None" : score < 4 ? "Low" : score < 7 ? "Medium" : score < 9 ? "High" : "Critical";
  return `Base score: ${score.toFixed(1)} (${rating})`;
}

export function binaryHeader(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b[0] === 0x7f && b[1] === 0x45) {
    const wide = b[4] === 2, le = b[5] === 1;
    const machines = { 3: "x86", 62: "x86-64", 40: "ARM", 183: "ARM64", 243: "RISC-V", 8: "MIPS" };
    const types = { 1: "relocatable object", 2: "executable", 3: "shared object or PIE", 4: "core dump" };
    const entry = wide ? v.getBigUint64(24, le) : BigInt(v.getUint32(24, le));
    return `ELF ${wide ? 64 : 32}-bit, ${le ? "little" : "big"}-endian\nType: ${types[v.getUint16(16, le)] || "other"}\nMachine: ${machines[v.getUint16(18, le)] || v.getUint16(18, le)}\nEntry point: 0x${entry.toString(16)}`;
  }
  if (b[0] === 0x4d && b[1] === 0x5a && b.length > 64) {
    const pe = v.getUint32(60, true);
    if (pe + 96 > b.length || v.getUint32(pe, true) !== 0x4550) return "DOS executable (no PE header in the first 64 KB)";
    const machines = { 0x14c: "x86", 0x8664: "x86-64", 0x1c0: "ARM", 0xaa64: "ARM64" };
    const sections = v.getUint16(pe + 6, true), stamp = v.getUint32(pe + 8, true), optSize = v.getUint16(pe + 20, true), chars = v.getUint16(pe + 22, true);
    const opt = pe + 24, subsystem = v.getUint16(opt + 68, true), dll = v.getUint16(opt + 70, true);
    const names = [];
    for (let i = 0; i < Math.min(sections, 32); i++) {
      const at = opt + optSize + i * 40;
      if (at + 40 > b.length) break;
      names.push(new TextDecoder().decode(b.subarray(at, at + 8)).replace(/\0+$/, ""));
    }
    return [`PE ${chars & 0x2000 ? "DLL" : "executable"}`, `Machine: ${machines[v.getUint16(pe + 4, true)] || "other"}`, `Subsystem: ${{ 1: "driver", 2: "Windows GUI", 3: "console" }[subsystem] || subsystem}`,
      `Build time in header: ${new Date(stamp * 1000).toISOString()} (easily faked)`, `ASLR: ${dll & 0x40 ? "yes" : "NO"}   DEP: ${dll & 0x100 ? "yes" : "NO"}`, `Sections: ${names.join(", ")}`].join("\n");
  }
  throw new Error("Not an ELF or PE file");
}

function hexViewer(root, ctx) {
  const file = el("input", { type: "file" });
  const offset = el("input", { value: "0", ariaLabel: "Offset" });
  const out = area({ readOnly: true, id: "out" });
  let at = 0;
  const show = async () => {
    ctx.fail("");
    const f = file.files[0];
    if (!f) return;
    at = Math.max(0, Math.min(at - (at % 16), Math.max(0, f.size - 1)));
    offset.value = "0x" + at.toString(16);
    const part = hexDump(await bytesOf(f.slice(at, at + 4096)));
    out.value = part.split("\n").map((l) => (parseInt(l.slice(0, 8), 16) + at).toString(16).padStart(8, "0") + l.slice(8)).join("\n");
  };
  file.onchange = () => { at = 0; show(); };
  offset.onchange = () => { const n = Number(offset.value); if (Number.isFinite(n)) { at = n; show(); } else ctx.fail("Offset is a number, such as 4096 or 0x1000"); };
  root.append(...labelled("File of any size", file), ...labelled("Offset", offset),
    el("div", { className: "row" }, button("Previous 4 KB", () => { at -= 4096; show(); }), button("Next 4 KB", () => { at += 4096; show(); })), out);
}

const g = "Files and security";
export default [
  tool(g, "file-type", "File type from content", (v) => (v.file ? fileType(v.file) : ""), [fileIn()], { keywords: "magic extension disguise" }),
  { group: g, id: "hex-view", name: "Hex viewer for large files", keywords: "binary", render: hexViewer },
  tool(g, "strings", "Extract strings from a file", async (v) => {
    if (!v.file) return "";
    if (v.file.size > 20 << 20) throw new Error("Up to 20 MB");
    return strings(await bytesOf(v.file), Math.max(3, Number(v.min) || 6)).join("\n");
  }, [fileIn(), line("min", "Shortest string", "6")]),
  tool(g, "entropy", "Entropy map (spot encrypted regions)", async (v) => {
    if (!v.file) return "";
    const size = Math.max(256, Math.ceil(v.file.size / 64));
    if (v.file.size > 100 << 20) throw new Error("Up to 100 MB");
    const out = [];
    for (let at = 0; at < v.file.size; at += size) {
      const h = entropy(await bytesOf(v.file.slice(at, at + size)));
      out.push(`0x${at.toString(16).padStart(8, "0")}  ${h.toFixed(2)}  ${"#".repeat(Math.round(h * 5))}`);
    }
    return "offset      bits/byte (8 = looks random: compressed or encrypted)\n" + out.join("\n");
  }, [fileIn()]),
  tool(g, "archive-list", "List a ZIP or tar without extracting", (v) => (v.file ? listArchive(v.file) : ""), [fileIn()], { keywords: "zip bomb traversal" }),
  tool(g, "doc-risk", "Office and PDF risk indicators", (v) => (v.file ? riskIndicators(v.file) : ""), [fileIn()], { keywords: "macro javascript malicious attachment" }),
  tool(g, "email-headers", "Email header analyser", (v) => emailHeaders(v.in), [text("Full headers")], { keywords: "phishing spf dkim dmarc received" }),
  tool(g, "eml", "Read an .eml message safely", async (v) => (v.in.trim() ? readEML(v.in) : v.file ? readEML(await v.file.text()) : ""),
    [fileIn(".eml file (up to a few MB)"), text("Or paste the source")], { note: "Text only; nothing remote is loaded. .msg files are not supported" }),
  tool(g, "indicators", "Indicator extractor (CSV)", (v) => {
    const s = v.in.replace(/hxxp(s?):/gi, "http$1:").replaceAll("[.]", ".");
    const kinds = [["url", /https?:\/\/[^\s<>"')\]]+/g], ["email", /[\w.+-]{1,64}@[\w-]+(?:\.[\w-]+)+/g], ["ipv4", /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g], ["sha256", /\b[a-f0-9]{64}\b/gi], ["sha1", /\b[a-f0-9]{40}\b/gi], ["md5", /\b[a-f0-9]{32}\b/gi], ["domain", /\b(?:[a-z0-9-]{1,63}\.)+(?:com|net|org|io|ru|cn|info|biz|ca|fr|de|uk|us|xyz|top|app|dev)\b/gi]];
    const rows = kinds.flatMap(([kind, re]) => [...new Set(s.match(re) || [])].map((x) => `${kind},"${x.replaceAll('"', '""')}"`));
    return ["type,value", ...rows].join("\n");
  }, [text()], { keywords: "ioc threat" }),
  tool(g, "lookalike", "Lookalike domain variants", (v) => lookalikes(v.in), [line("in", "Domain")], { note: "A list to check or register; nothing is looked up", keywords: "typosquat homograph" }),
  tool(g, "secret-scan", "Secret scanner before you share", async (v) => {
    const parts = [v.in.trim() ? scanSecrets(v.in) : ""];
    for (const f of v.files || []) {
      if (f.size > 2 << 20) { parts.push(`${f.name}: skipped, over 2 MB`); continue; }
      parts.push(`${f.name}:\n${scanSecrets(await f.text())}`);
    }
    return parts.filter(Boolean).join("\n\n");
  }, [text("Text"), { id: "files", label: "Files (optional)", file: true, raw: true, multiple: true }], { secret: true }),
  tool(g, "cvss", "CVSS 3.1 base score", (v) => cvss(v.in), [line("in", "Vector", "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H")], { note: "CVSS 4.0 is not included" }),
  tool(g, "binary-header", "ELF and PE header summary", async (v) => (v.file ? binaryHeader(await bytesOf(v.file.slice(0, 65536))) : ""), [fileIn()]),
];

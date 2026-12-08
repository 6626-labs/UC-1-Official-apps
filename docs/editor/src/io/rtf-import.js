// RTF import: text, paragraphs, alignment, indents, bold, italic,
// underline, strike, super/subscript, font sizes, fonts and colours.
// Pictures and fields are skipped.
import { newEnvelope } from "../model.js";

const SKIP = new Set(["fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer", "headerl", "headerr", "footerl", "footerr", "headerf", "footerf", "xmlnstbl", "listtable", "listoverridetable", "rsidtbl", "generator", "themedata", "colorschememapping", "datastore", "latentstyles", "fldinst", "pnseclvl", "pntext", "filetbl", "revtbl", "mmathPr", "operator", "author", "title", "company"]);
const CP1252 = { 0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x2c6, 0x89: 0x2030, 0x8a: 0x160, 0x8b: 0x2039, 0x8c: 0x152, 0x8e: 0x17d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014, 0x98: 0x2dc, 0x99: 0x2122, 0x9a: 0x161, 0x9b: 0x203a, 0x9c: 0x153, 0x9e: 0x17e, 0x9f: 0x178 };

export function readRtf(text) {
  if (!/^\s*\{\\rtf/.test(text)) throw new Error("This is not an RTF file.");
  const fonts = {}, colors = [null];
  // Font and colour tables first.
  const ft = /\{\\fonttbl([\s\S]*?)\}\s*(?=\{\\colortbl|\{\\\*|\{\\stylesheet|\\)/.exec(text);
  if (ft) for (const m of ft[1].matchAll(/\\f(\d+)[^ ;]*\s?([^;{}]*);/g)) fonts[m[1]] = m[2].trim();
  const ct = /\{\\colortbl\s*;?([\s\S]*?)\}/.exec(text);
  if (ct) for (const m of ct[1].matchAll(/\\red(\d+)\\green(\d+)\\blue(\d+);?/g)) colors.push("#" + [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, "0")).join(""));

  const blocks = [];
  let para = { attrs: { style: "body" }, content: [] };
  let st = { b: false, i: false, u: false, s: false, sup: false, sub: false, fs: 0, f: null, cf: 0, skip: 0, uc: 1 };
  const stack = [];
  let pa = { align: null, indent: 0, first: 0 };
  let skipChars = 0;
  let defFont = null;
  const dm = /\\deff(\d+)/.exec(text);
  if (dm) defFont = fonts[dm[1]] || null;

  const marks = () => {
    const m = [];
    if (st.b) m.push({ type: "strong" });
    if (st.i) m.push({ type: "em" });
    if (st.u) m.push({ type: "underline" });
    if (st.s) m.push({ type: "strike" });
    if (st.sup) m.push({ type: "sup" });
    if (st.sub) m.push({ type: "sub" });
    if (st.fs && st.fs !== 24) m.push({ type: "size", attrs: { size: st.fs / 2 } });
    if (st.f != null && fonts[st.f] && fonts[st.f] !== defFont) m.push({ type: "font", attrs: { family: fonts[st.f] } });
    if (st.cf && colors[st.cf] && colors[st.cf] !== "#000000") m.push({ type: "color", attrs: { color: colors[st.cf] } });
    return m;
  };
  const put = (s) => {
    if (st.skip || !s) return;
    if (skipChars > 0) { const n = Math.min(skipChars, s.length); s = s.slice(n); skipChars -= n; if (!s) return; }
    const m = marks();
    const key = JSON.stringify(m);
    const last = para.content[para.content.length - 1];
    if (last && last.type === "text" && last._k === key) last.text += s;
    else para.content.push({ type: "text", text: s, marks: m.length ? m : undefined, _k: key });
  };
  const endPara = () => {
    const a = { ...para.attrs };
    if (pa.align) a.align = pa.align;
    if (pa.indent) a.indent = Math.round(pa.indent / 20);
    if (pa.first) a.first = Math.round(pa.first / 20);
    for (const n of para.content) delete n._k;
    blocks.push({ type: "paragraph", attrs: a, content: para.content.length ? para.content : undefined });
    para = { attrs: { style: "body" }, content: [] };
  };

  let i = 0;
  let destFirst = false;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "{") { stack.push({ ...st }); destFirst = true; i++; continue; }
    if (ch === "}") { st = stack.pop() || st; destFirst = false; i++; continue; }
    if (ch === "\\") {
      const nx = text[i + 1];
      if (nx === "\\" || nx === "{" || nx === "}") { put(nx); i += 2; destFirst = false; continue; }
      if (nx === "'") { const code = parseInt(text.substr(i + 2, 2), 16); put(String.fromCharCode(CP1252[code] || code)); i += 4; destFirst = false; continue; }
      if (nx === "*") { st.skip++; i += 2; continue; }
      if (nx === "~") { put("\u00a0"); i += 2; continue; }
      if (nx === "-" || nx === "_") { if (nx === "_") put("\u2011"); i += 2; continue; }
      if (nx === "\n" || nx === "\r") { if (!st.skip) endPara(); i += 2; continue; }
      const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(text.slice(i, i + 40));
      if (!m) { i++; continue; }
      i += m[0].length;
      const word = m[1], arg = m[2] != null ? +m[2] : null;
      if (destFirst && SKIP.has(word)) { st.skip++; destFirst = false; continue; }
      destFirst = false;
      switch (word) {
        case "par": if (!st.skip) endPara(); break;
        case "line": if (!st.skip) para.content.push({ type: "hard_break" }); break;
        case "page": if (!st.skip) { endPara(); blocks.push({ type: "page_break" }); } break;
        case "tab": put("\t"); break;
        case "emdash": put("—"); break;
        case "endash": put("–"); break;
        case "bullet": put("•"); break;
        case "lquote": put("‘"); break;
        case "rquote": put("’"); break;
        case "ldblquote": put("“"); break;
        case "rdblquote": put("”"); break;
        case "b": st.b = arg !== 0; break;
        case "i": st.i = arg !== 0; break;
        case "ul": st.u = arg !== 0; break;
        case "ulnone": st.u = false; break;
        case "strike": st.s = arg !== 0; break;
        case "super": st.sup = true; st.sub = false; break;
        case "sub": st.sub = true; st.sup = false; break;
        case "nosupersub": st.sup = st.sub = false; break;
        case "fs": st.fs = arg || 24; break;
        case "f": st.f = arg; break;
        case "cf": st.cf = arg || 0; break;
        case "plain": Object.assign(st, { b: false, i: false, u: false, s: false, sup: false, sub: false, fs: 0, f: null, cf: 0 }); break;
        case "pard": pa = { align: null, indent: 0, first: 0 }; break;
        case "qc": pa.align = "center"; break;
        case "qr": pa.align = "right"; break;
        case "qj": pa.align = "justify"; break;
        case "ql": pa.align = null; break;
        case "li": pa.indent = arg || 0; break;
        case "fi": pa.first = arg || 0; break;
        case "uc": st.uc = arg || 0; break;
        case "u": { let c = arg; if (c < 0) c += 65536; put(String.fromCharCode(c)); skipChars = st.uc; break; }
        default: break;
      }
      continue;
    }
    if (ch === "\r" || ch === "\n") { i++; continue; }
    destFirst = false;
    // Plain text run up to the next control character.
    let j = i;
    while (j < text.length && !"\\{}\r\n".includes(text[j])) j++;
    put(text.slice(i, j));
    i = j;
  }
  if (para.content.length) endPara();
  while (blocks.length > 1 && blocks[blocks.length - 1].type === "paragraph" && !blocks[blocks.length - 1].content) blocks.pop();
  const env = newEnvelope({ type: "doc", content: blocks.length ? blocks : [{ type: "paragraph", attrs: { style: "body" } }] });
  if (defFont) env.font = defFont;
  env.fontSize = 12;
  return { env, images: [], title: "" };
}

// The document schema. Paragraph styles, lists and indents are paragraph
// attributes (a flat model like Word's), so every list item, heading or
// body paragraph is one top-level block: that keeps pagination, numbering
// and .docx conversion simple.
import { Schema } from "prosemirror-model";
import { tableNodes } from "prosemirror-tables";
import { FONTS, fontStack, fontFromCSS, cssColor, LINE_CSS } from "./model.js";

export const STYLE_TAGS = { title: "p", subtitle: "p", h1: "h1", h2: "h2", h3: "h3", h4: "h4", body: "p", quote: "p", code: "p", caption: "p" };
const HEADINGS = ["h1", "h2", "h3", "h4"];

function num(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}
// CSS length to points.
export function toPt(v) {
  if (v == null || v === "") return null;
  const m = /^(-?[\d.]+)\s*(pt|px|in|cm|mm|em|rem)?$/.exec(String(v).trim());
  if (!m) return null;
  const n = parseFloat(m[1]);
  switch (m[2]) {
    case "px": return n * 0.75;
    case "in": return n * 72;
    case "cm": return n * 72 / 2.54;
    case "mm": return n * 72 / 25.4;
    case "em": case "rem": return n * 11;
    default: return n;
  }
}

function paraAttrsFromDOM(dom, style) {
  const s = dom.style;
  let align = s.textAlign || dom.getAttribute("align") || null;
  if (align === "start") align = "left";
  if (align === "end") align = "right";
  if (!["left", "center", "right", "justify"].includes(align)) align = null;
  const lh = s.lineHeight && /^[\d.]+$/.test(s.lineHeight) ? Math.round(num(s.lineHeight) / LINE_CSS * 100) / 100 : null;
  const list = dom.getAttribute("data-list");
  return {
    style: dom.getAttribute("data-s") || style,
    align,
    indent: Math.max(0, Math.round(toPt(dom.getAttribute("data-indent") ? dom.getAttribute("data-indent") + "pt" : s.marginLeft) || 0)),
    first: Math.round(toPt(s.textIndent) || 0),
    before: dom.hasAttribute("data-before") ? num(dom.getAttribute("data-before")) : null,
    after: dom.hasAttribute("data-after") ? num(dom.getAttribute("data-after")) : null,
    line: lh && lh >= 0.8 && lh <= 4 ? lh : null,
    list: ["bullet", "number", "check"].includes(list) ? list : null,
    level: Math.min(8, Math.max(0, parseInt(dom.getAttribute("data-level") || "0", 10) || 0)),
    checked: dom.getAttribute("data-checked") === "true",
    start: dom.hasAttribute("data-start") ? parseInt(dom.getAttribute("data-start"), 10) : null,
  };
}

export function paraDOMAttrs(node) {
  const a = node.attrs;
  const css = [];
  if (a.align) css.push(`text-align:${a.align}`);
  if (a.indent) css.push(`margin-left:${a.indent}pt`);
  if (a.first) css.push(`text-indent:${a.first}pt`);
  if (a.before != null) css.push(`padding-top:${a.before}pt`);
  if (a.after != null) css.push(`padding-bottom:${a.after}pt`);
  if (a.line != null) css.push(`line-height:${Math.round(a.line * LINE_CSS * 1000) / 1000}`);
  const attrs = { "data-s": a.style };
  if (css.length) attrs.style = css.join(";");
  if (a.indent) attrs["data-indent"] = a.indent;
  if (a.before != null) attrs["data-before"] = a.before;
  if (a.after != null) attrs["data-after"] = a.after;
  if (a.list) {
    attrs["data-list"] = a.list;
    attrs["data-level"] = a.level;
    if (a.list === "check") attrs["data-checked"] = a.checked ? "true" : "false";
    if (a.start != null) attrs["data-start"] = a.start;
  }
  return attrs;
}

const paragraph = {
  attrs: {
    style: { default: "body" },
    align: { default: null },
    indent: { default: 0 },
    first: { default: 0 },
    before: { default: null },
    after: { default: null },
    line: { default: null },
    list: { default: null },
    level: { default: 0 },
    checked: { default: false },
    start: { default: null },
  },
  content: "inline*",
  group: "block",
  parseDOM: [
    ...HEADINGS.map((h) => ({ tag: h, getAttrs: (d) => paraAttrsFromDOM(d, h) })),
    { tag: "h5", getAttrs: (d) => paraAttrsFromDOM(d, "h4") },
    { tag: "h6", getAttrs: (d) => paraAttrsFromDOM(d, "h4") },
    { tag: "p", getAttrs: (d) => paraAttrsFromDOM(d, d.classList.contains("title") ? "title" : d.classList.contains("subtitle") ? "subtitle" : "body") },
    { tag: "figcaption", getAttrs: (d) => paraAttrsFromDOM(d, "caption") },
    { tag: "pre", preserveWhitespace: "full", getAttrs: (d) => paraAttrsFromDOM(d, "code") },
  ],
  toDOM(node) {
    return [STYLE_TAGS[node.attrs.style] || "p", paraDOMAttrs(node), 0];
  },
};

const image = {
  inline: true,
  group: "inline",
  draggable: true,
  attrs: {
    src: {},
    alt: { default: "" },
    width: { default: null },
    height: { default: null },
    align: { default: "inline" },
  },
  parseDOM: [{
    tag: "img[src]",
    getAttrs(dom) {
      const w = num(dom.getAttribute("width")) || num(dom.style.width);
      const h = num(dom.getAttribute("height")) || num(dom.style.height);
      let align = dom.getAttribute("data-align") || "inline";
      const fl = dom.style.cssFloat;
      if (fl === "left" || fl === "right") align = fl;
      return { src: dom.getAttribute("src"), alt: dom.getAttribute("alt") || "", width: w, height: h, align };
    },
  }],
  toDOM(node) {
    const a = node.attrs;
    const attrs = { src: a.src, alt: a.alt, "data-align": a.align };
    if (a.width) attrs.width = Math.round(a.width);
    if (a.height) attrs.height = Math.round(a.height);
    return ["img", attrs];
  },
};

const footnote = {
  inline: true,
  group: "inline",
  atom: true,
  selectable: true,
  attrs: { text: { default: "" } },
  parseDOM: [{ tag: "sup[data-fn]", getAttrs: (d) => ({ text: d.getAttribute("data-fn") || "" }) }],
  toDOM: (node) => ["sup", { class: "fn-ref", "data-fn": node.attrs.text }],
};

const toc = {
  group: "block",
  atom: true,
  selectable: true,
  attrs: { entries: { default: [] }, title: { default: "Contents" } },
  parseDOM: [{
    tag: "nav[data-toc]",
    getAttrs(d) {
      try { return { entries: JSON.parse(d.getAttribute("data-toc")) || [] }; } catch { return { entries: [] }; }
    },
  }],
  toDOM(node) {
    const kids = node.attrs.entries.map((e) => ["div", { class: `toc-e toc-l${e.level}` }, ["span", e.text], ["span", { class: "toc-pg" }, String(e.page || "")]]);
    return ["nav", { "data-toc": JSON.stringify(node.attrs.entries), class: "toc" }, ["div", { class: "toc-title" }, node.attrs.title], ...kids];
  },
};

const tables = tableNodes({
  tableGroup: "block",
  cellContent: "block+",
  cellAttributes: {
    background: {
      default: null,
      getFromDOM: (dom) => cssColor(dom.style.backgroundColor) || dom.getAttribute("data-bg") || null,
      setDOMAttr(value, attrs) {
        if (value) attrs.style = (attrs.style || "") + `background-color:${value};`;
      },
    },
  },
});

const marks = {
  strong: {
    parseDOM: [
      { tag: "strong" },
      { tag: "b", getAttrs: (n) => n.style.fontWeight !== "normal" && null },
      { style: "font-weight=400", clearMark: (m) => m.type.name === "strong" },
      { style: "font-weight", getAttrs: (v) => /^(bold(er)?|[6-9]\d\d)$/.test(v) && null },
    ],
    toDOM: () => ["strong", 0],
  },
  em: {
    parseDOM: [{ tag: "i" }, { tag: "em" }, { style: "font-style=italic" }, { style: "font-style=normal", clearMark: (m) => m.type.name === "em" }],
    toDOM: () => ["em", 0],
  },
  underline: {
    parseDOM: [{ tag: "u" }, { style: "text-decoration", getAttrs: (v) => v.includes("underline") && null }, { style: "text-decoration-line", getAttrs: (v) => v.includes("underline") && null }],
    toDOM: () => ["u", 0],
  },
  strike: {
    parseDOM: [{ tag: "s" }, { tag: "strike" }, { tag: "del:not([data-track])" }, { style: "text-decoration", getAttrs: (v) => v.includes("line-through") && null }, { style: "text-decoration-line", getAttrs: (v) => v.includes("line-through") && null }],
    toDOM: () => ["s", 0],
  },
  sup: {
    excludes: "sup sub",
    parseDOM: [{ tag: "sup:not([data-fn])" }, { style: "vertical-align=super" }],
    toDOM: () => ["sup", 0],
  },
  sub: {
    excludes: "sup sub",
    parseDOM: [{ tag: "sub" }, { style: "vertical-align=sub" }],
    toDOM: () => ["sub", 0],
  },
  code: {
    parseDOM: [{ tag: "code" }],
    toDOM: () => ["code", 0],
  },
  link: {
    attrs: { href: {} },
    inclusive: false,
    parseDOM: [{ tag: "a[href]", getAttrs: (d) => ({ href: d.getAttribute("href") }) }],
    toDOM: (m) => ["a", { href: m.attrs.href, rel: "noopener noreferrer", target: "_blank" }, 0],
  },
  color: {
    attrs: { color: {} },
    parseDOM: [{
      style: "color",
      getAttrs: (v) => { const c = cssColor(v); return c && c !== "#000000" ? { color: c } : false; },
    }, { tag: "font[color]", getAttrs: (d) => { const c = cssColor(d.getAttribute("color")); return c ? { color: c } : false; } }],
    toDOM: (m) => ["span", { style: `color:${m.attrs.color}` }, 0],
  },
  highlight: {
    attrs: { color: { default: "#fff59d" } },
    parseDOM: [{ tag: "mark", getAttrs: (d) => ({ color: cssColor(d.style.backgroundColor) || "#fff59d" }) }, {
      style: "background-color",
      getAttrs: (v) => { const c = cssColor(v); return c && c !== "#ffffff" ? { color: c } : false; },
    }],
    toDOM: (m) => ["mark", { style: `background-color:${m.attrs.color}` }, 0],
  },
  font: {
    attrs: { family: {} },
    parseDOM: [{ style: "font-family", getAttrs: (v) => { const f = fontFromCSS(v); return f ? { family: f } : false; } }],
    toDOM: (m) => ["span", { style: `font-family:${fontStack(m.attrs.family)}`, "data-font": m.attrs.family }, 0],
  },
  size: {
    attrs: { size: {} },
    parseDOM: [{
      style: "font-size",
      getAttrs: (v) => { const pt = toPt(v); return pt && pt >= 4 && pt <= 400 ? { size: Math.round(pt * 2) / 2 } : false; },
    }],
    toDOM: (m) => ["span", { style: `font-size:${m.attrs.size}pt` }, 0],
  },
  comment: {
    attrs: { id: {} },
    inclusive: false,
    excludes: "",
    parseDOM: [{ tag: "span[data-cid]", getAttrs: (d) => ({ id: d.getAttribute("data-cid") }) }],
    toDOM: (m) => ["span", { class: "cmt", "data-cid": m.attrs.id }, 0],
  },
  ins: {
    attrs: { id: {}, author: { default: "" }, time: { default: 0 } },
    inclusive: true,
    excludes: "ins del",
    parseDOM: [{ tag: "ins[data-track]", getAttrs: (d) => ({ id: d.getAttribute("data-id") || "i", author: d.getAttribute("data-author") || "", time: +d.getAttribute("data-time") || 0 }) }],
    toDOM: (m) => ["ins", { "data-track": "", "data-id": m.attrs.id, "data-author": m.attrs.author, "data-time": m.attrs.time, title: `Added by ${m.attrs.author}` }, 0],
  },
  del: {
    attrs: { id: {}, author: { default: "" }, time: { default: 0 } },
    inclusive: false,
    excludes: "ins del",
    parseDOM: [{ tag: "del[data-track]", getAttrs: (d) => ({ id: d.getAttribute("data-id") || "d", author: d.getAttribute("data-author") || "", time: +d.getAttribute("data-time") || 0 }) }],
    toDOM: (m) => ["del", { "data-track": "", "data-id": m.attrs.id, "data-author": m.attrs.author, "data-time": m.attrs.time, title: `Deleted by ${m.attrs.author}` }, 0],
  },
};

export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph,
    text: { group: "inline" },
    hard_break: {
      inline: true, group: "inline", selectable: false,
      parseDOM: [{ tag: "br" }],
      toDOM: () => ["br"],
    },
    image,
    footnote,
    horizontal_rule: {
      group: "block",
      parseDOM: [{ tag: "hr:not(.page-break)" }],
      toDOM: () => ["div", { class: "hr" }, ["hr"]],
    },
    page_break: {
      group: "block",
      parseDOM: [{ tag: "hr.page-break" }, { tag: "div.page-break" }],
      toDOM: () => ["div", { class: "page-break" }, ["hr", { class: "page-break" }]],
    },
    toc,
    ...tables,
  },
  marks,
});

export { FONTS };

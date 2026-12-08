// OpenDocument text (.odt) import: paragraphs, headings, lists, tables,
// pictures, links, footnotes, bold/italic/underline/strike, colours, sizes
// and page setup, from content.xml and styles.xml.
import { unzipSync, strFromU8 } from "fflate";
import { newEnvelope, cssColor, PAGE_SIZES } from "../model.js";
import { toPt } from "../schema.js";

const kids = (el) => { const o = []; for (let c = el && el.firstChild; c; c = c.nextSibling) if (c.nodeType === 1) o.push(c); return o; };
const ln = (el) => el.localName;
const at = (el, name) => {
  if (!el) return null;
  for (const a of el.attributes || []) if (a.localName === name) return a.value;
  return null;
};
const all = (el, name) => (el ? [...el.getElementsByTagNameNS("*", name)] : []);

export function readOdt(bytes, parseXML) {
  let zip;
  try { zip = unzipSync(new Uint8Array(bytes)); } catch { throw new Error("This is not a valid .odt file."); }
  if (!zip["content.xml"]) throw new Error("This .odt file has no content.");
  const content = parseXML(strFromU8(zip["content.xml"]));
  const stylesDoc = zip["styles.xml"] ? parseXML(strFromU8(zip["styles.xml"])) : null;

  const styles = {};
  const collect = (doc) => {
    for (const s of [...all(doc, "style")]) {
      const name = at(s, "name");
      if (!name) continue;
      const tp = all(s, "text-properties")[0];
      const pp = all(s, "paragraph-properties")[0];
      const cp = all(s, "table-cell-properties")[0];
      styles[name] = {
        parent: at(s, "parent-style-name"), display: (at(s, "display-name") || name).toLowerCase(),
        bold: tp && /bold|[6-9]00/.test(at(tp, "font-weight") || ""), italic: tp && at(tp, "font-style") === "italic",
        underline: tp && at(tp, "text-underline-style") && at(tp, "text-underline-style") !== "none",
        strike: tp && at(tp, "text-line-through-style") && at(tp, "text-line-through-style") !== "none",
        sup: tp && /^super/.test(at(tp, "text-position") || ""), sub: tp && /^sub/.test(at(tp, "text-position") || ""),
        color: tp && cssColor(at(tp, "color")), bg: tp && cssColor(at(tp, "background-color")),
        size: tp && toPt(at(tp, "font-size")), font: tp && (at(tp, "font-name") || at(tp, "font-family")),
        align: pp && at(pp, "text-align"), marginLeft: pp && toPt(at(pp, "margin-left")), textIndent: pp && toPt(at(pp, "text-indent")),
        cellBg: cp && cssColor(at(cp, "background-color")),
        breakBefore: pp && at(pp, "break-before") === "page",
      };
    }
    for (const l of all(doc, "list-style")) {
      const name = at(l, "name");
      const levels = {};
      for (const k of kids(l)) levels[+at(k, "level") - 1] = ln(k) === "list-level-style-number" ? "number" : "bullet";
      styles["list:" + name] = levels;
    }
  };
  if (stylesDoc) collect(stylesDoc);
  collect(content);
  const chain = (name) => { const out = []; for (let n = name, i = 0; n && styles[n] && i < 8; i++) { out.push(styles[n]); n = styles[n].parent; } return out; };
  const pick = (name, k) => { for (const s of chain(name)) if (s[k] != null && s[k] !== false && s[k] !== "") return s[k]; return null; };
  const paraStyle = (name) => {
    for (const s of chain(name)) {
      const d = s.display;
      if (d === "title") return "title";
      if (d === "subtitle") return "subtitle";
      const m = /heading[ _]?(\d)/.exec(d);
      if (m) return "h" + Math.min(4, +m[1]);
      if (/quotation|quote/.test(d)) return "quote";
      if (/preformatted|source|code/.test(d)) return "code";
      if (/caption|illustration|figure/.test(d)) return "caption";
    }
    return null;
  };

  const images = [];
  const imgMap = new Map();
  const marksFor = (name) => {
    const m = [];
    if (!name) return m;
    if (pick(name, "bold")) m.push({ type: "strong" });
    if (pick(name, "italic")) m.push({ type: "em" });
    if (pick(name, "underline")) m.push({ type: "underline" });
    if (pick(name, "strike")) m.push({ type: "strike" });
    if (pick(name, "sup")) m.push({ type: "sup" });
    else if (pick(name, "sub")) m.push({ type: "sub" });
    const c = pick(name, "color"); if (c && c !== "#000000") m.push({ type: "color", attrs: { color: c } });
    const b = pick(name, "bg"); if (b && b !== "#ffffff") m.push({ type: "highlight", attrs: { color: b } });
    const sz = pick(name, "size"); if (sz) m.push({ type: "size", attrs: { size: Math.round(sz * 2) / 2 } });
    const f = pick(name, "font"); if (f) m.push({ type: "font", attrs: { family: f } });
    return m;
  };
  const mergeMarks = (a, b) => { const out = [...a]; for (const m of b) { const i = out.findIndex((x) => x.type === m.type); if (i >= 0) out[i] = m; else out.push(m); } return out; };

  const inline = (el, marks, out) => {
    for (let c = el.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) { if (c.nodeValue) out.push({ type: "text", text: c.nodeValue.replace(/\s+/g, " "), marks: marks.length ? marks : undefined }); continue; }
      if (c.nodeType !== 1) continue;
      switch (ln(c)) {
        case "span": inline(c, mergeMarks(marks, marksFor(at(c, "style-name"))), out); break;
        case "a": inline(c, [...marks, { type: "link", attrs: { href: at(c, "href") || "" } }], out); break;
        case "s": out.push({ type: "text", text: " ".repeat(+(at(c, "c") || 1)), marks: marks.length ? marks : undefined }); break;
        case "tab": out.push({ type: "text", text: "\t", marks: marks.length ? marks : undefined }); break;
        case "line-break": out.push({ type: "hard_break" }); break;
        case "note": {
          const body = all(c, "note-body")[0];
          out.push({ type: "footnote", attrs: { text: body ? body.textContent.trim() : "" } });
          break;
        }
        case "frame": {
          const img = all(c, "image")[0];
          const href = img && at(img, "href");
          if (href && zip[href]) {
            if (!imgMap.has(href)) {
              const ext = href.split(".").pop().toLowerCase();
              const type = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", svg: "image/svg+xml", webp: "image/webp" }[ext];
              if (type) { imgMap.set(href, "pending:" + images.length); images.push({ key: "pending:" + images.length, data: zip[href], type }); }
            }
            const src = imgMap.get(href);
            if (src) {
              const w = toPt(at(c, "width")), hh = toPt(at(c, "height"));
              out.push({ type: "image", attrs: { src, alt: (all(c, "desc")[0] || {}).textContent || "", width: w ? Math.round(w / 0.75) : null, height: hh ? Math.round(hh / 0.75) : null, align: "inline" } });
            }
          }
          break;
        }
        case "bookmark": case "bookmark-start": case "bookmark-end": case "soft-page-break": case "annotation": case "annotation-end": break;
        default: inline(c, marks, out);
      }
    }
    return out;
  };

  const para = (el, out, list) => {
    const sname = at(el, "style-name");
    const attrs = { style: ln(el) === "h" ? "h" + Math.min(4, +(at(el, "outline-level") || 1)) : paraStyle(sname) || "body" };
    const align = pick(sname, "align");
    if (align) attrs.align = { center: "center", end: "right", right: "right", justify: "justify" }[align] || null;
    const ml = pick(sname, "marginLeft");
    const ti = pick(sname, "textIndent");
    if (list) { attrs.list = list.kind; attrs.level = Math.min(8, list.level); }
    else { if (ml) attrs.indent = Math.round(ml); if (ti) attrs.first = Math.round(ti); }
    if (pick(sname, "breakBefore")) out.push({ type: "page_break" });
    const content = inline(el, marksFor(sname), []).filter((n) => n.type !== "text" || n.text);
    out.push({ type: "paragraph", attrs, content: content.length ? content : undefined });
  };

  const listKinds = (styleName) => styles["list:" + styleName] || {};
  const block = (el, out, listCtx) => {
    for (const c of kids(el)) {
      switch (ln(c)) {
        case "p": case "h": para(c, out, listCtx && listCtx.item ? { kind: listCtx.kind, level: listCtx.level } : null); if (listCtx) listCtx.item = false; break;
        case "list": {
          const sname = at(c, "style-name") || (listCtx && listCtx.style);
          const level = listCtx ? listCtx.level + 1 : 0;
          const kind = listKinds(sname)[level] || (listCtx ? listCtx.kind : "bullet");
          for (const item of kids(c)) {
            if (ln(item) !== "list-item" && ln(item) !== "list-header") continue;
            const ctx = { style: sname, level, kind, item: true };
            block(item, out, ctx);
          }
          break;
        }
        case "table": {
          const rows = [];
          const colW = all(c, "table-column").map(() => null);
          void colW;
          for (const r of all(c, "table-row")) {
            const cells = [];
            for (const cell of kids(r)) {
              if (ln(cell) !== "table-cell") continue;
              const inner = [];
              block(cell, inner, null);
              const bg = pick(at(cell, "style-name"), "cellBg");
              cells.push({ type: "table_cell", attrs: { colspan: +(at(cell, "number-columns-spanned") || 1), rowspan: +(at(cell, "number-rows-spanned") || 1), colwidth: null, background: bg }, content: inner.length ? inner.filter((b) => b.type !== "page_break") : [{ type: "paragraph", attrs: { style: "body" } }] });
            }
            if (cells.length) rows.push({ type: "table_row", content: cells });
          }
          if (rows.length) out.push({ type: "table", content: rows });
          break;
        }
        case "section": case "table-of-content": case "index-body": block(c, out, listCtx); break;
        case "sequence-decls": case "variable-decls": case "tracked-changes": case "index-title-template": case "table-of-content-source": break;
        default: break;
      }
    }
  };
  const text = all(content, "text").find((t) => t.parentNode && ln(t.parentNode) === "body");
  const blocks = [];
  if (text) block(text, blocks, null);
  if (!blocks.length) blocks.push({ type: "paragraph", attrs: { style: "body" } });
  const env = newEnvelope({ type: "doc", content: blocks });
  // Page layout from styles.xml.
  const pl = stylesDoc && all(stylesDoc, "page-layout-properties")[0];
  if (pl) {
    const w = toPt(at(pl, "page-width")), hh = toPt(at(pl, "page-height"));
    if (w && hh) {
      const land = w > hh;
      const [pw, ph] = land ? [hh, w] : [w, hh];
      const match = Object.entries(PAGE_SIZES).find(([, v]) => Math.abs(v.w - pw) < 4 && Math.abs(v.h - ph) < 4);
      env.page.size = match ? match[0] : "custom";
      if (!match) { env.page.width = pw; env.page.height = ph; }
      env.page.orientation = land ? "landscape" : "portrait";
    }
    for (const k of ["top", "right", "bottom", "left"]) { const v = toPt(at(pl, "margin-" + k)); if (v != null) env.page.margins[k] = Math.round(v); }
  }
  return { env, images, title: "" };
}

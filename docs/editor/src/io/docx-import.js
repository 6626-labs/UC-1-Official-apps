// .docx import: our own reader over the package XML (unzipped with
// fflate). It maps Word's model onto ours: styles to paragraph styles,
// direct formatting to marks, numbering to list attributes, tables with
// merges, pictures, links, footnotes, comments, tracked changes, headers
// and footers, and page setup.
import { unzipSync, strFromU8 } from "fflate";
import { newEnvelope, cssColor, PAGE_SIZES, LIST_STEP } from "../model.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const kids = (el, name) => {
  const out = [];
  if (!el) return out;
  for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 1 && (!name || c.localName === name)) out.push(c);
  return out;
};
const kid = (el, name) => kids(el, name)[0] || null;
const attr = (el, name, ns = W) => {
  if (!el) return null;
  const v = el.getAttributeNS ? el.getAttributeNS(ns, name) : null;
  if (v != null && v !== "") return v;
  const prefix = ns === R ? "r:" : "w:";
  const p = el.getAttribute(prefix + name);
  return p === "" ? null : p;
};
const onOff = (el) => {
  if (!el) return null;
  const v = attr(el, "val");
  return !(v === "0" || v === "false" || v === "off" || v === "none");
};
function descendants(el, name) {
  return el ? [...el.getElementsByTagNameNS("*", name)] : [];
}

const HIGHLIGHT = { yellow: "#fff59d", green: "#c5f2c7", cyan: "#bde3ff", magenta: "#ffd2e6", blue: "#bde3ff", red: "#ffd2e6", darkYellow: "#ffd8a8", lightGray: "#e0e0e0", darkGray: "#c7c7cc" };

export function readDocx(bytes, parseXML) {
  let zip;
  try { zip = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)); } catch { throw new Error("This is not a valid .docx file."); }
  const xml = (path) => (zip[path] ? parseXML(strFromU8(zip[path])) : null);
  const main = xml("word/document.xml");
  if (!main) throw new Error("This .docx file has no document part.");
  const rels = {};
  const relDoc = xml("word/_rels/document.xml.rels");
  for (const r of relDoc ? descendants(relDoc, "Relationship") : []) rels[r.getAttribute("Id")] = { target: r.getAttribute("Target"), mode: r.getAttribute("TargetMode"), type: r.getAttribute("Type") || "" };

  // ---- styles ----
  const styles = {};
  const stylesDoc = xml("word/styles.xml");
  let defFont = null, defSize = null;
  if (stylesDoc) {
    const dd = descendants(stylesDoc, "docDefaults")[0];
    if (dd) {
      const rf = descendants(dd, "rFonts")[0];
      if (rf) defFont = attr(rf, "ascii") || attr(rf, "hAnsi");
      const sz = descendants(dd, "sz")[0];
      if (sz) defSize = +attr(sz, "val") / 2;
    }
    for (const s of descendants(stylesDoc, "style")) {
      const id = attr(s, "styleId");
      const name = (attr(kid(s, "name"), "val") || id || "").toLowerCase();
      const based = attr(kid(s, "basedOn"), "val");
      styles[id] = { name, based, type: attr(s, "type"), rPr: kid(s, "rPr"), pPr: kid(s, "pPr"), isDefault: attr(s, "default") === "1" };
      if (styles[id].isDefault && styles[id].type === "paragraph") {
        const rf = descendants(s, "rFonts")[0];
        if (rf && !defFont) defFont = attr(rf, "ascii");
        const sz = descendants(s, "sz")[0];
        if (sz) defSize = +attr(sz, "val") / 2;
      }
    }
  }
  const mapStyle = (id) => {
    for (let i = 0, cur = id; cur && i < 8; i++) {
      const s = styles[cur];
      const n = s ? s.name : String(cur).toLowerCase();
      if (n === "title") return "title";
      if (n === "subtitle") return "subtitle";
      let m = /^heading\s*(\d)$/.exec(n);
      if (m) return "h" + Math.min(4, +m[1]);
      if (/quote/.test(n)) return "quote";
      if (/^caption$/.test(n)) return "caption";
      if (/code|preformatted|source/.test(n)) return "code";
      if (/^toc heading$/.test(n)) return "h1";
      cur = s && s.based;
    }
    return "body";
  };

  // ---- numbering ----
  const abstract = {}, nums = {};
  const numDoc = xml("word/numbering.xml");
  if (numDoc) {
    for (const a of descendants(numDoc, "abstractNum")) {
      const levels = {};
      for (const l of kids(a, "lvl")) {
        levels[attr(l, "ilvl")] = { fmt: attr(kid(l, "numFmt"), "val") || "decimal", text: attr(kid(l, "lvlText"), "val") || "", start: +(attr(kid(l, "start"), "val") || 1) };
      }
      abstract[attr(a, "abstractNumId")] = levels;
    }
    for (const n of descendants(numDoc, "num")) {
      const overrides = {};
      for (const o of kids(n, "lvlOverride")) { const so = kid(o, "startOverride"); if (so) overrides[attr(o, "ilvl")] = +attr(so, "val"); }
      nums[attr(n, "numId")] = { abs: attr(kid(n, "abstractNumId"), "val"), overrides };
    }
  }
  const numInfo = (numId, lvl) => {
    const n = nums[numId];
    if (!n) return null;
    const l = (abstract[n.abs] || {})[lvl] || { fmt: "decimal", start: 1, text: "" };
    return { ...l, start: n.overrides[lvl] != null ? n.overrides[lvl] : l.start };
  };

  // ---- footnotes and comments ----
  const notes = {};
  const fnDoc = xml("word/footnotes.xml");
  for (const f of fnDoc ? descendants(fnDoc, "footnote") : []) {
    const t = attr(f, "type");
    if (t === "separator" || t === "continuationSeparator") continue;
    notes[attr(f, "id")] = kids(f, "p").map((p) => textOf(p)).join("\n").trim();
  }
  const comments = {};
  const cmDoc = xml("word/comments.xml");
  for (const c of cmDoc ? descendants(cmDoc, "comment") : []) {
    comments[attr(c, "id")] = { author: attr(c, "author") || "", time: Date.parse(attr(c, "date") || "") || Date.now(), text: kids(c, "p").map((p) => textOf(p)).join("\n").trim(), resolved: false, replies: [] };
  }

  const images = [];
  const imageByPath = new Map();
  const addImage = (rid) => {
    const rel = rels[rid];
    if (!rel || rel.mode === "External") return null;
    const path = rel.target.startsWith("/") ? rel.target.slice(1) : "word/" + rel.target.replace(/^\.\//, "");
    const norm = path.replace(/[^/]+\/\.\.\//g, "");
    if (!zip[norm]) return null;
    if (!imageByPath.has(norm)) {
      const ext = norm.split(".").pop().toLowerCase();
      const type = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp" }[ext];
      if (!type) return null;
      imageByPath.set(norm, "pending:" + images.length);
      images.push({ key: "pending:" + (images.length), data: zip[norm], type, path: norm });
    }
    return imageByPath.get(norm);
  };

  // ---- runs ----
  const usedComments = new Set();
  const runMarks = (rPr, extra) => {
    const marks = [];
    const add = (type, attrs) => marks.push(attrs ? { type, attrs } : { type });
    // Character formatting from a run style.
    const rs = rPr && attr(kid(rPr, "rStyle"), "val");
    const chain = [];
    for (let s = rs, i = 0; s && i < 6; i++) { if (styles[s]) { chain.unshift(styles[s].rPr); s = styles[s].based; } else break; }
    const props = {};
    for (const r of [...chain, rPr]) {
      if (!r) continue;
      for (const k of ["b", "i", "u", "strike", "dstrike", "vertAlign", "color", "highlight", "shd", "rFonts", "sz"]) {
        const e = kid(r, k);
        if (e) props[k] = e;
      }
    }
    if (props.b && onOff(props.b)) add("strong");
    if (props.i && onOff(props.i)) add("em");
    if (props.u && attr(props.u, "val") !== "none") add("underline");
    if ((props.strike && onOff(props.strike)) || (props.dstrike && onOff(props.dstrike))) add("strike");
    const va = props.vertAlign && attr(props.vertAlign, "val");
    if (va === "superscript") add("sup");
    if (va === "subscript") add("sub");
    const col = props.color && attr(props.color, "val");
    if (col && col !== "auto" && !/^0{6}$/.test(col)) { const c = cssColor("#" + col); if (c) add("color", { color: c }); }
    const hl = props.highlight && attr(props.highlight, "val");
    const shd = props.shd && attr(props.shd, "fill");
    if (hl && hl !== "none") add("highlight", { color: HIGHLIGHT[hl] || "#fff59d" });
    else if (shd && shd !== "auto" && !/^f{6}$/i.test(shd)) { const c = cssColor("#" + shd); if (c) add("highlight", { color: c }); }
    const font = props.rFonts && (attr(props.rFonts, "ascii") || attr(props.rFonts, "hAnsi"));
    if (font && font !== defFont) add("font", { family: font });
    const sz = props.sz && +attr(props.sz, "val") / 2;
    if (sz && sz !== defSize) add("size", { size: sz });
    for (const m of extra) marks.push(m);
    return marks;
  };

  // inline walks a paragraph's children into text nodes.
  function inline(p, ctx) {
    const out = [];
    const pushText = (text, marks) => {
      if (!text) return;
      const last = out[out.length - 1];
      const key = JSON.stringify(marks);
      if (last && last.type === "text" && last._k === key) last.text += text;
      else out.push({ type: "text", text, marks: marks.length ? marks : undefined, _k: key });
    };
    const ctxMarks = () => {
      const m = [];
      if (ctx.link) m.push({ type: "link", attrs: { href: ctx.link } });
      for (const id of ctx.comments) m.push({ type: "comment", attrs: { id: "w" + id } });
      if (ctx.ins) m.push({ type: "ins", attrs: ctx.ins });
      if (ctx.del) m.push({ type: "del", attrs: ctx.del });
      return m;
    };
    const walk = (el) => {
      for (const c of kids(el)) {
        switch (c.localName) {
          case "r": run(c); break;
          case "hyperlink": {
            const rid = attr(c, "id", R);
            const rel = rid && rels[rid];
            const prev = ctx.link;
            if (rel && rel.mode === "External") ctx.link = rel.target;
            walk(c);
            ctx.link = prev;
            break;
          }
          case "ins": case "del": case "moveTo": case "moveFrom": {
            const kind = c.localName === "ins" || c.localName === "moveTo" ? "ins" : "del";
            const info = { id: "w" + (attr(c, "id") || Math.random().toString(36).slice(2)), author: attr(c, "author") || "", time: Date.parse(attr(c, "date") || "") || 0 };
            ctx[kind] = info;
            walk(c);
            ctx[kind] = null;
            break;
          }
          case "commentRangeStart": { const id = attr(c, "id"); if (comments[id]) { ctx.comments.add(id); usedComments.add(id); } break; }
          case "commentRangeEnd": ctx.comments.delete(attr(c, "id")); break;
          case "fldSimple": {
            const instr = (attr(c, "instr") || "").trim();
            if (/^PAGE\b/.test(instr)) pushText("{page}", []);
            else if (/^NUMPAGES\b/.test(instr)) pushText("{pages}", []);
            else walk(c);
            break;
          }
          case "smartTag": case "customXml": case "sdt": case "sdtContent": case "bdo": case "dir":
            walk(c.localName === "sdt" ? kid(c, "sdtContent") || c : c);
            break;
          case "AlternateContent": walk(kid(c, "Choice") || kid(c, "Fallback")); break;
          default: break;
        }
      }
    };
    const drawing = (c, marks) => {
      const blip = descendants(c, "blip")[0];
      const rid = blip && (attr(blip, "embed", R));
      const src = rid && addImage(rid);
      if (!src) return;
      const ext = descendants(c, "extent")[0];
      const w = ext ? Math.round(+ext.getAttribute("cx") / 9525) : null;
      const hh = ext ? Math.round(+ext.getAttribute("cy") / 9525) : null;
      const anchor = kid(c, "anchor");
      let align = "inline";
      if (anchor) {
        const ph = kid(anchor, "positionH");
        const a = ph && kid(ph, "align") && kid(ph, "align").textContent;
        align = a === "right" ? "right" : a === "center" ? "center" : "left";
      }
      const docPr = descendants(c, "docPr")[0];
      const alt = docPr ? docPr.getAttribute("descr") || "" : "";
      out.push({ type: "image", attrs: { src, alt, width: w, height: hh, align }, marks: marks.length ? marks : undefined });
    };
    const run = (r) => {
      const marks = runMarks(kid(r, "rPr"), ctxMarks());
      for (const c of kids(r)) {
        switch (c.localName) {
          case "t": case "delText":
            if (ctx.field === "instr") break;
            if (ctx.field === "skip") break;
            pushText(c.textContent, marks); break;
          case "tab": case "ptab": pushText("\t", marks); break;
          case "noBreakHyphen": pushText("‑", marks); break;
          case "softHyphen": break;
          case "sym": { const ch = attr(c, "char"); if (ch) pushText(String.fromCharCode(parseInt(ch, 16) > 0xf000 ? parseInt(ch, 16) - 0xf000 : parseInt(ch, 16)), marks); break; }
          case "br":
            if (attr(c, "type") === "page") out.push({ type: "__pagebreak" });
            else out.push({ type: "hard_break" });
            break;
          case "lastRenderedPageBreak": break;
          case "fldChar": {
            const t = attr(c, "fldCharType");
            if (t === "begin") { ctx.field = "instr"; ctx.instr = ""; }
            else if (t === "separate") {
              const instr = ctx.instr.trim();
              if (/^PAGE\b/.test(instr)) { pushText("{page}", []); ctx.field = "skip"; }
              else if (/^NUMPAGES\b/.test(instr)) { pushText("{pages}", []); ctx.field = "skip"; }
              else ctx.field = null;
            } else if (t === "end") ctx.field = null;
            break;
          }
          case "instrText": if (ctx.field === "instr") ctx.instr += c.textContent; break;
          case "footnoteReference": case "endnoteReference": {
            const id = attr(c, "id");
            out.push({ type: "footnote", attrs: { text: notes[id] || "" } });
            break;
          }
          case "drawing": drawing(c, marks); break;
          case "pict": {
            const im = descendants(c, "imagedata")[0];
            const rid = im && (im.getAttributeNS(R, "id") || im.getAttribute("r:id"));
            const src = rid && addImage(rid);
            if (src) out.push({ type: "image", attrs: { src, alt: "", width: null, height: null, align: "inline" } });
            break;
          }
          case "AlternateContent": {
            const ch = kid(c, "Choice") || kid(c, "Fallback");
            for (const d of descendants(ch, "drawing").slice(0, 1)) drawing(d, marks);
            break;
          }
          default: break;
        }
      }
    };
    walk(p);
    for (const n of out) delete n._k;
    return out;
  }

  // ---- paragraphs ----
  const lastNum = {}; // numId -> seen
  const paragraph = (p, ctx, outBlocks) => {
    const pPr = kid(p, "pPr");
    const styleId = attr(kid(pPr, "pStyle"), "val");
    const attrs = { style: mapStyle(styleId) };
    const pp = (k) => kid(pPr, k) || (styleId && styles[styleId] && styles[styleId].pPr && attrs.style === "body" ? kid(styles[styleId].pPr, k) : null);
    const jc = attr(pp("jc"), "val");
    if (jc) attrs.align = { center: "center", right: "right", end: "right", both: "justify", distribute: "justify" }[jc] || null;
    const sp = kid(pPr, "spacing");
    if (sp) {
      if (attr(sp, "before") != null) attrs.before = Math.round(+attr(sp, "before") / 20 * 10) / 10;
      if (attr(sp, "after") != null) attrs.after = Math.round(+attr(sp, "after") / 20 * 10) / 10;
      const line = attr(sp, "line"), rule = attr(sp, "lineRule");
      if (line && (!rule || rule === "auto")) attrs.line = Math.round(+line / 240 * 100) / 100;
    }
    const ind = kid(pPr, "ind");
    let left = 0;
    if (ind) {
      left = +(attr(ind, "left") || attr(ind, "start") || 0) / 20;
      if (attr(ind, "firstLine")) attrs.first = +attr(ind, "firstLine") / 20;
      if (attr(ind, "hanging")) attrs.first = -attr(ind, "hanging") / 20;
    }
    const numPr = kid(pPr, "numPr") || (styleId && styles[styleId] && styles[styleId].pPr && kid(styles[styleId].pPr, "numPr"));
    const numId = numPr && attr(kid(numPr, "numId"), "val");
    if (numId && numId !== "0" && nums[numId]) {
      const lvl = +(attr(kid(numPr, "ilvl"), "val") || 0);
      const info = numInfo(numId, String(lvl));
      attrs.level = Math.min(8, lvl);
      attrs.list = !info || info.fmt === "bullet" ? (/[☐☑☒□]/.test(info && info.text) ? "check" : "bullet") : info.fmt === "none" ? null : "number";
      if (attrs.list === "number" && lvl === 0) {
        if (!lastNum[numId]) {
          lastNum[numId] = true;
          if (info.start !== 1 || ctx.anyNumbered) attrs.start = info.start;
        } else if (!ctx.prevWasList) attrs.start = -1;
        ctx.anyNumbered = true;
      }
      attrs.indent = Math.max(0, Math.round(left - LIST_STEP * (lvl + 1)));
      if (attrs.first && attrs.first < 0) delete attrs.first;
    } else if (left) attrs.indent = Math.round(left);
    if (attrs.style === "quote" && attrs.indent) attrs.indent = Math.max(0, attrs.indent - 24);
    if (onOff(kid(pPr, "pageBreakBefore"))) outBlocks.push({ type: "page_break" });
    let content = inline(p, ctx);
    // A leading check box character makes a checklist item.
    const first = content[0];
    if (!attrs.list && first && first.type === "text" && /^[☐☑☒]\s*/.test(first.text)) {
      attrs.list = "check";
      attrs.checked = first.text[0] !== "☐";
      attrs.level = Math.max(0, Math.round((left - LIST_STEP) / LIST_STEP));
      attrs.indent = 0;
      attrs.first = 0;
      first.text = first.text.replace(/^[☐☑☒]\s*/, "");
      if (!first.text) content.shift();
    }
    // Split at page breaks inside the paragraph.
    let cur = [];
    const flush = (last) => {
      if (cur.length || last) outBlocks.push({ type: "paragraph", attrs: { ...attrs }, content: cur.length ? cur : undefined });
      cur = [];
    };
    if (attrs.list) ctx.prevWasList = true;
    else if (content.some((n) => n.type !== "__pagebreak")) ctx.prevWasList = false;
    for (const n of content) {
      if (n.type === "__pagebreak") { if (cur.length) flush(false); outBlocks.push({ type: "page_break" }); }
      else cur.push(n);
    }
    flush(true);
  };

  const table = (tbl, ctx) => {
    const grid = kids(kid(tbl, "tblGrid"), "gridCol").map((g) => Math.round(+attr(g, "w") / 15));
    const rows = kids(tbl, "tr");
    // Resolve vertical merges into rowspans.
    const matrix = rows.map((tr) => {
      let col = 0;
      return kids(tr, "tc").map((tc) => {
        const tcPr = kid(tc, "tcPr");
        const span = +(attr(kid(tcPr, "gridSpan"), "val") || 1);
        const vm = kid(tcPr, "vMerge");
        const cell = { tc, col, span, vmerge: vm ? (attr(vm, "val") === "restart" ? "restart" : "continue") : null, rowspan: 1 };
        col += span;
        return cell;
      });
    });
    matrix.forEach((row, ri) => row.forEach((cell) => {
      if (cell.vmerge !== "restart") return;
      for (let r = ri + 1; r < matrix.length; r++) {
        const below = matrix[r].find((c) => c.col === cell.col);
        if (below && below.vmerge === "continue") { cell.rowspan++; below.skip = true; } else break;
      }
    }));
    const out = [];
    matrix.forEach((row, ri) => {
      const trPr = kid(rows[ri], "trPr");
      const header = !!kid(trPr, "tblHeader");
      const cells = [];
      for (const c of row) {
        if (c.skip) continue;
        const tcPr = kid(c.tc, "tcPr");
        const shd = attr(kid(tcPr, "shd"), "fill");
        const bg = shd && shd !== "auto" ? cssColor("#" + shd) : null;
        const blocks = [];
        body(c.tc, ctx, blocks);
        if (!blocks.length || blocks[0].type !== "paragraph" && blocks.every((b) => b.type !== "paragraph")) blocks.push({ type: "paragraph", attrs: { style: "body" } });
        const colwidth = grid.length ? grid.slice(c.col, c.col + c.span) : null;
        cells.push({ type: header ? "table_header" : "table_cell", attrs: { colspan: c.span, rowspan: c.rowspan, colwidth: colwidth && colwidth.every(Boolean) ? colwidth : null, background: bg }, content: blocks.filter((b) => b.type !== "page_break") });
      }
      if (cells.length) out.push({ type: "table_row", content: cells });
    });
    return out.length ? { type: "table", content: out } : null;
  };

  function body(el, ctx, out) {
    for (const c of kids(el)) {
      if (c.localName === "p") paragraph(c, ctx, out);
      else if (c.localName === "tbl") { const t = table(c, ctx); if (t) out.push(t); }
      else if (c.localName === "sdt") body(kid(c, "sdtContent"), ctx, out);
      else if (c.localName === "customXml" || c.localName === "ins" || c.localName === "smartTag") body(c, ctx, out);
    }
  }

  const docBody = descendants(main, "body")[0];
  const ctx = { link: null, comments: new Set(), ins: null, del: null, field: null, instr: "", prevNumId: null };
  const blocks = [];
  body(docBody, ctx, blocks);
  if (!blocks.length) blocks.push({ type: "paragraph", attrs: { style: "body" } });

  const env = newEnvelope({ type: "doc", content: blocks });
  if (defFont) env.font = defFont;
  if (defSize) env.fontSize = defSize;
  for (const id of usedComments) env.comments["w" + id] = comments[id];

  // ---- section: page setup, headers, footers ----
  const sect = kids(docBody, "sectPr").pop() || descendants(docBody, "sectPr").pop();
  if (sect) {
    const sz = kid(sect, "pgSz");
    if (sz) {
      let w = +attr(sz, "w") / 20, hh = +attr(sz, "h") / 20;
      const land = attr(sz, "orient") === "landscape" || w > hh;
      if (land) [w, hh] = [hh, w];
      const match = Object.entries(PAGE_SIZES).find(([, v]) => Math.abs(v.w - w) < 4 && Math.abs(v.h - hh) < 4);
      env.page.size = match ? match[0] : "custom";
      if (!match && w > 0 && hh > 0) { env.page.width = w; env.page.height = hh; }
      env.page.orientation = land ? "landscape" : "portrait";
    }
    const mar = kid(sect, "pgMar");
    if (mar) for (const k of ["top", "right", "bottom", "left"]) { const v = attr(mar, k); if (v != null) env.page.margins[k] = Math.max(0, Math.round(Math.abs(+v) / 20)); }
    env.firstPage.different = !!kid(sect, "titlePg") && onOff(kid(sect, "titlePg"));
    const zoneOf = (rid) => {
      const rel = rels[rid];
      if (!rel) return null;
      const part = xml("word/" + rel.target.replace(/^\.\//, ""));
      if (!part) return null;
      const z = { left: "", center: "", right: "" };
      for (const p of descendants(part, "p")) {
        const tmp = [];
        paragraph(p, { link: null, comments: new Set(), ins: null, del: null, field: null, instr: "" }, tmp);
        const para = tmp.find((b) => b.type === "paragraph");
        if (!para || !para.content) continue;
        const text = para.content.map((n) => n.text || "").join("");
        if (!text.trim()) continue;
        const parts = text.split("\t");
        if (parts.length >= 3) { z.left ||= parts[0].trim(); z.center ||= parts[1].trim(); z.right ||= parts.slice(2).join(" ").trim(); }
        else if (parts.length === 2) { z.left ||= parts[0].trim(); z.right ||= parts[1].trim(); }
        else if (para.attrs.align === "center") z.center ||= text.trim();
        else if (para.attrs.align === "right") z.right ||= text.trim();
        else z.left ||= text.trim();
      }
      return z;
    };
    for (const ref of kids(sect, "headerReference")) {
      const z = zoneOf(attr(ref, "id", R));
      if (!z) continue;
      if (attr(ref, "type") === "first") env.firstPage.header = z; else if (attr(ref, "type") !== "even") env.header = z;
    }
    for (const ref of kids(sect, "footerReference")) {
      const z = zoneOf(attr(ref, "id", R));
      if (!z) continue;
      if (attr(ref, "type") === "first") env.firstPage.footer = z; else if (attr(ref, "type") !== "even") env.footer = z;
    }
  }
  // Title from the core properties, else the first line.
  let title = "";
  const core = xml("docProps/core.xml");
  if (core) { const t = descendants(core, "title")[0]; if (t) title = t.textContent.trim(); }
  return { env, images, title };
}

function textOf(el) {
  let s = "";
  const walk = (n) => {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType !== 1) continue;
      if (c.localName === "t") s += c.textContent;
      else if (c.localName === "tab") s += "\t";
      else if (c.localName === "br") s += "\n";
      else walk(c);
    }
  };
  walk(el);
  return s;
}

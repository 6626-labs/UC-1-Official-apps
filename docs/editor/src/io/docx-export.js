// .docx export with the `docx` library: page setup, paragraph styles,
// direct formatting, lists (real Word numbering, restarts included),
// tables with merges, widths and shading, pictures (inline and wrapped),
// links, footnotes, comments, tracked changes, headers and footers with
// page numbers, and a table of contents with page numbers.
import * as D from "docx";
import { Node as PMNode } from "prosemirror-model";
import { schema } from "../schema.js";
import { STYLES, LIST_STEP, pageBox, normalize, PX } from "../model.js";
import { computeNumbers, BULLETS, NUM_FORMATS } from "../lists.js";

const tw = (pt) => Math.round(pt * 20);
const hex = (c) => (c || "").replace(/^#/, "").toUpperCase() || undefined;
const LINE_AUTO = 240;

const STYLE_IDS = { title: "Title", subtitle: "Subtitle", h1: "Heading1", h2: "Heading2", h3: "Heading3", h4: "Heading4", quote: "Quote", code: "Code", caption: "Caption" };

function styleDef(key, st, env) {
  return {
    run: {
      font: st.font || undefined,
      size: st.size ? st.size * 2 : undefined,
      bold: st.bold || undefined,
      italics: st.italic || undefined,
      color: hex(st.color),
    },
    paragraph: {
      spacing: { before: tw(st.before || 0), after: tw(st.after || 0), line: Math.round((st.line || 1) * LINE_AUTO), lineRule: D.LineRuleType.AUTO },
      indent: st.indent ? { left: tw(st.indent) } : undefined,
      keepNext: st.keep || undefined,
      shading: st.shade ? { type: D.ShadingType.CLEAR, color: "auto", fill: hex(st.shade) } : undefined,
    },
  };
}

function numberingConfig(starts) {
  const levels = (fmt) => Array.from({ length: 9 }, (_, l) => ({
    level: l,
    format: fmt === "bullet" ? D.LevelFormat.BULLET : { decimal: D.LevelFormat.DECIMAL, lowerLetter: D.LevelFormat.LOWER_LETTER, lowerRoman: D.LevelFormat.LOWER_ROMAN }[NUM_FORMATS[l % 3]],
    text: fmt === "bullet" ? BULLETS[l % 3] : `%${l + 1}.`,
    alignment: D.AlignmentType.LEFT,
    style: { paragraph: { indent: { left: tw(LIST_STEP * (l + 1)), hanging: tw(LIST_STEP) } } },
  }));
  const config = [{ reference: "bullets", levels: levels("bullet") }, { reference: "numbers", levels: levels("number") }];
  for (const s of starts) {
    const lv = levels("number");
    lv[0] = { ...lv[0], start: s };
    config.push({ reference: "numbers-" + s, levels: lv });
  }
  return { config };
}

// toDocx builds the file. getImage(src) resolves to {data, type, w, h}
// with type png, jpg, gif or bmp, or null when the picture is missing.
export async function toDocx(envIn, getImage, layout) {
  const env = normalize(envIn);
  const doc = PMNode.fromJSON(schema, env.content);
  const box = pageBox(env);
  const contentW = (box.w - box.left - box.right) / PX; // points
  const nums = computeNumbers(doc);
  const starts = new Set();
  nums.forEach((n, pos) => { const a = doc.nodeAt(pos).attrs; if (a.level === 0 && a.start > 1) starts.add(a.start); });

  // Fetch every picture first: the document is built synchronously.
  const images = new Map();
  doc.descendants((n) => { if (n.type.name === "image") images.set(n.attrs.src, null); });
  await Promise.all([...images.keys()].map(async (src) => { try { images.set(src, await getImage(src)); } catch { images.set(src, null); } }));

  const footnotes = {};
  let fnId = 0;
  const comments = [];
  const commentIds = new Map();
  const cid = (id) => { if (!commentIds.has(id)) commentIds.set(id, commentIds.size + 1); return commentIds.get(id); };
  const openComments = new Set();
  let changeId = 1;

  const runOpts = (marks, text) => {
    const o = { text };
    for (const m of marks) {
      switch (m.type.name) {
        case "strong": o.bold = true; break;
        case "em": o.italics = true; break;
        case "underline": o.underline = {}; break;
        case "strike": o.strike = true; break;
        case "sup": o.superScript = true; break;
        case "sub": o.subScript = true; break;
        case "code": o.font = "Menlo"; o.shading = { type: D.ShadingType.CLEAR, color: "auto", fill: "F1F1F3" }; break;
        case "color": o.color = hex(m.attrs.color); break;
        case "highlight": o.shading = { type: D.ShadingType.CLEAR, color: "auto", fill: hex(m.attrs.color) }; break;
        case "font": o.font = m.attrs.family; break;
        case "size": o.size = Math.round(m.attrs.size * 2); break;
        case "link": o.style = "Hyperlink"; break;
      }
    }
    return o;
  };

  const textRuns = (text, marks) => {
    // Tabs become real tab characters in Word.
    const parts = text.split("\t");
    const out = [];
    parts.forEach((p, i) => {
      if (i > 0) out.push(new D.TextRun({ ...runOpts(marks, ""), text: undefined, children: [new D.Tab()] }));
      if (p) out.push(p);
    });
    return out;
  };

  const inlineChildren = (para) => {
    const out = [];
    let link = null; // {href, children}
    const flushLink = () => { if (link) { out.push(new D.ExternalHyperlink({ link: link.href, children: link.children })); link = null; } };
    const push = (x, linkMark) => {
      if (linkMark) {
        if (!link || link.href !== linkMark.attrs.href) { flushLink(); link = { href: linkMark.attrs.href, children: [] }; }
        link.children.push(x);
      } else { flushLink(); out.push(x); }
    };
    para.forEach((n) => {
      const cm = n.marks.filter((m) => m.type.name === "comment").map((m) => m.attrs.id);
      for (const id of cm) if (!openComments.has(id) && env.comments[id]) { openComments.add(id); flushLink(); out.push(new D.CommentRangeStart(cid(id))); }
      for (const id of [...openComments]) if (!cm.includes(id)) closeComment(id, out, flushLink);
      const linkMark = n.marks.find((m) => m.type.name === "link");
      const ins = n.marks.find((m) => m.type.name === "ins");
      const del = n.marks.find((m) => m.type.name === "del");
      if (n.isText) {
        const o = runOpts(n.marks, n.text);
        if (ins || del) {
          const m = ins || del;
          const T = ins ? D.InsertedTextRun : D.DeletedTextRun;
          push(new T({ ...o, id: changeId++, author: m.attrs.author || "UC-1", date: new Date(m.attrs.time || Date.now()).toISOString() }), linkMark);
        } else {
          const parts = textRuns(n.text, n.marks);
          for (const p of parts) push(typeof p === "string" ? new D.TextRun({ ...o, text: p }) : p, linkMark);
        }
      } else if (n.type.name === "hard_break") {
        push(new D.TextRun({ break: 1 }), linkMark);
      } else if (n.type.name === "footnote") {
        const id = ++fnId;
        footnotes[id] = { children: [new D.Paragraph({ children: [new D.TextRun(n.attrs.text || " ")] })] };
        push(new D.FootnoteReferenceRun(id), null);
      } else if (n.type.name === "image") {
        const img = images.get(n.attrs.src);
        if (!img) return;
        let w = n.attrs.width || img.w || 300;
        let hgt = n.attrs.height || (img.w ? (w * img.h) / img.w : w * 0.75);
        const maxW = contentW * PX;
        if (w > maxW) { hgt = (hgt * maxW) / w; w = maxW; }
        const opts = { type: img.type, data: img.data, transformation: { width: Math.round(w), height: Math.round(hgt) }, altText: { name: n.attrs.alt || "Picture", description: n.attrs.alt || "", title: n.attrs.alt || "" } };
        if (n.attrs.align === "left" || n.attrs.align === "right") {
          opts.floating = {
            horizontalPosition: { relative: D.HorizontalPositionRelativeFrom.MARGIN, align: n.attrs.align === "left" ? D.HorizontalPositionAlign.LEFT : D.HorizontalPositionAlign.RIGHT },
            verticalPosition: { relative: D.VerticalPositionRelativeFrom.PARAGRAPH, offset: 0 },
            wrap: { type: D.TextWrappingType.SQUARE, side: D.TextWrappingSide.BOTH_SIDES },
            margins: { left: 114300, right: 114300, top: 0, bottom: 57150 },
          };
        }
        push(new D.ImageRun(opts), linkMark);
      }
    });
    flushLink();
    return out;
  };

  function closeComment(id, out, flushLink) {
    openComments.delete(id);
    flushLink && flushLink();
    const n = cid(id);
    out.push(new D.CommentRangeEnd(n), new D.TextRun({ children: [new D.CommentReference(n)] }));
  }

  const paragraph = (node, pos, inCell) => {
    const a = node.attrs;
    const st = STYLES[a.style] || STYLES.body;
    const o = { children: inlineChildren(node) };
    if (STYLE_IDS[a.style]) o.style = STYLE_IDS[a.style];
    if (a.align) o.alignment = { left: D.AlignmentType.LEFT, center: D.AlignmentType.CENTER, right: D.AlignmentType.RIGHT, justify: D.AlignmentType.JUSTIFIED }[a.align];
    const spacing = {};
    if (a.before != null) spacing.before = tw(a.before);
    if (a.after != null) spacing.after = tw(a.after);
    if (a.line != null) { spacing.line = Math.round(a.line * LINE_AUTO); spacing.lineRule = D.LineRuleType.AUTO; }
    if (Object.keys(spacing).length) o.spacing = spacing;
    const baseIndent = (a.indent || 0) + (st.indent && !a.list ? 0 : 0);
    if (a.list === "bullet" || a.list === "number") {
      const n = nums.get(pos);
      if (a.list === "bullet") o.numbering = { reference: "bullets", level: a.level };
      else {
        const ref = a.level === 0 && a.start > 1 ? "numbers-" + a.start : "numbers";
        o.numbering = { reference: ref, level: a.level, instance: n ? n.run : 0 };
      }
      if (a.indent) o.indent = { left: tw(a.indent + LIST_STEP * (a.level + 1)), hanging: tw(LIST_STEP) };
    } else if (a.list === "check") {
      o.children.unshift(new D.TextRun({ text: (a.checked ? "☒" : "☐") + "\t" }));
      o.indent = { left: tw(baseIndent + LIST_STEP * (a.level + 1)), hanging: tw(LIST_STEP) };
      o.tabStops = [{ type: D.TabStopType.LEFT, position: tw(baseIndent + LIST_STEP * (a.level + 1)) }];
    } else if (baseIndent || a.first) {
      o.indent = {};
      if (baseIndent) o.indent.left = tw(baseIndent + (st.indent || 0));
      if (a.first > 0) o.indent.firstLine = tw(a.first);
      if (a.first < 0) o.indent.hanging = tw(-a.first);
    }
    if (!o.children.length && inCell) o.children = [];
    return new D.Paragraph(o);
  };

  const table = (node, pos) => {
    // Column widths from the first row's colwidth (pixels).
    const firstRow = node.firstChild;
    const colPx = [];
    firstRow.forEach((cell) => {
      const span = cell.attrs.colspan || 1;
      for (let i = 0; i < span; i++) colPx.push((cell.attrs.colwidth && cell.attrs.colwidth[i]) || 0);
    });
    const known = colPx.filter(Boolean).reduce((s, x) => s + x, 0);
    const unknown = colPx.filter((x) => !x).length;
    const totalPx = contentW * PX;
    const fill = unknown ? Math.max(40, (totalPx - known) / unknown) : 0;
    const cols = colPx.map((x) => tw(((x || fill) / PX)));
    const rows = [];
    let rp = pos + 1;
    node.forEach((row, _o, ri) => {
      const cells = [];
      let cp = rp + 1;
      let ci = 0;
      row.forEach((cell) => {
        const span = cell.attrs.colspan || 1;
        const w = cols.slice(ci, ci + span).reduce((s, x) => s + x, 0);
        ci += span;
        const kids = [];
        let kp = cp + 1;
        cell.forEach((k) => { kids.push(...block(k, kp, true)); kp += k.nodeSize; });
        cells.push(new D.TableCell({
          children: kids.length ? kids : [new D.Paragraph("")],
          columnSpan: span > 1 ? span : undefined,
          rowSpan: cell.attrs.rowspan > 1 ? cell.attrs.rowspan : undefined,
          width: { size: w, type: D.WidthType.DXA },
          shading: cell.attrs.background ? { type: D.ShadingType.CLEAR, color: "auto", fill: hex(cell.attrs.background) } : cell.type.name === "table_header" ? { type: D.ShadingType.CLEAR, color: "auto", fill: "F2F2F7" } : undefined,
          margins: { top: 60, bottom: 60, left: 100, right: 100 },
        }));
        cp += cell.nodeSize;
      });
      const header = ri === 0 && row.firstChild && row.firstChild.type.name === "table_header";
      rows.push(new D.TableRow({ children: cells, tableHeader: header || undefined, cantSplit: undefined }));
      rp += row.nodeSize;
    });
    const border = { style: D.BorderStyle.SINGLE, size: 4, color: "C7C7CC" };
    return new D.Table({
      rows,
      columnWidths: cols,
      width: { size: cols.reduce((s, x) => s + x, 0), type: D.WidthType.DXA },
      borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
    });
  };

  const block = (node, pos, inCell) => {
    switch (node.type.name) {
      case "paragraph": return [paragraph(node, pos, inCell)];
      case "horizontal_rule": return [new D.Paragraph({ border: { bottom: { style: D.BorderStyle.SINGLE, size: 6, color: "A1A1A6", space: 1 } }, spacing: { after: 160 } })];
      case "page_break": return [new D.Paragraph({ children: [new D.PageBreak()] })];
      case "toc": {
        const out = [new D.Paragraph({ style: "TOCHeading", children: [new D.TextRun(node.attrs.title || "Contents")] })];
        for (const e of node.attrs.entries) {
          out.push(new D.Paragraph({
            indent: { left: tw((e.level - 1) * 14) },
            tabStops: [{ type: D.TabStopType.RIGHT, position: tw(contentW), leader: D.LeaderType.DOT }],
            spacing: { after: 60 },
            children: [new D.TextRun({ text: e.text, bold: e.level === 1 || undefined }), new D.TextRun({ children: [new D.Tab(), String(e.page || "")] })],
          }));
        }
        return out;
      }
      case "table": return [table(node, pos), new D.Paragraph({ spacing: { after: 0 }, children: [] })];
      default: return [];
    }
  };

  const children = [];
  doc.forEach((node, pos) => children.push(...block(node, pos, false)));
  // A table cannot end a Word document; the spacer paragraph covers that.
  if (openComments.size) {
    const ends = [];
    for (const id of [...openComments]) closeComment(id, ends);
    children.push(new D.Paragraph({ children: ends }));
  }

  for (const [id, n] of commentIds) {
    const c = env.comments[id];
    if (!c) continue;
    const paras = [new D.Paragraph({ children: [new D.TextRun(c.text || " ")] })];
    for (const r of c.replies || []) paras.push(new D.Paragraph({ children: [new D.TextRun({ text: `${r.author}: `, bold: true }), new D.TextRun(r.text)] }));
    comments.push({ id: n, author: c.author || "UC-1", initials: (c.author || "U").slice(0, 2).toUpperCase(), date: new Date(c.time || Date.now()), children: paras });
  }

  const zone = (z, kind) => {
    const fill = (s) => {
      const out = [];
      const re = /\{(page|pages|title|date)\}/g;
      let last = 0, m;
      s = s || "";
      while ((m = re.exec(s))) {
        if (m.index > last) out.push(new D.TextRun(s.slice(last, m.index)));
        if (m[1] === "page") out.push(new D.TextRun({ children: [D.PageNumber.CURRENT] }));
        else if (m[1] === "pages") out.push(new D.TextRun({ children: [D.PageNumber.TOTAL_PAGES] }));
        else if (m[1] === "title") out.push(new D.TextRun(envIn.__title || ""));
        else out.push(new D.TextRun(new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })));
        last = re.lastIndex;
      }
      if (last < s.length) out.push(new D.TextRun(s.slice(last)));
      return out;
    };
    const kids = [...fill(z.left), new D.TextRun({ children: [new D.Tab()] }), ...fill(z.center), new D.TextRun({ children: [new D.Tab()] }), ...fill(z.right)];
    const para = new D.Paragraph({
      style: kind === "header" ? "Header" : "Footer",
      tabStops: [{ type: D.TabStopType.CENTER, position: tw(contentW / 2) }, { type: D.TabStopType.RIGHT, position: tw(contentW) }],
      children: kids,
    });
    return kind === "header" ? new D.Header({ children: [para] }) : new D.Footer({ children: [para] });
  };
  const empty = (z) => !z.left && !z.center && !z.right;

  const portrait = env.page.orientation !== "landscape";
  const section = {
    properties: {
      page: {
        size: { width: tw(portrait ? box.wPt : box.hPt), height: tw(portrait ? box.hPt : box.wPt), orientation: portrait ? D.PageOrientation.PORTRAIT : D.PageOrientation.LANDSCAPE },
        margin: { top: tw(env.page.margins.top), right: tw(env.page.margins.right), bottom: tw(env.page.margins.bottom), left: tw(env.page.margins.left), header: tw(Math.min(36, env.page.margins.top / 2)), footer: tw(Math.min(36, env.page.margins.bottom / 2)) },
      },
      titlePage: env.firstPage.different || undefined,
    },
    headers: {}, footers: {},
    children,
  };
  if (!empty(env.header)) section.headers.default = zone(env.header, "header");
  if (!empty(env.footer)) section.footers.default = zone(env.footer, "footer");
  if (env.firstPage.different) {
    section.headers.first = zone(env.firstPage.header, "header");
    section.footers.first = zone(env.firstPage.footer, "footer");
  }

  const S = (k) => styleDef(k, STYLES[k], env);
  const file = new D.Document({
    creator: "UC-1 Docs",
    title: envIn.__title || "",
    description: "Written with Docs on a UC-1",
    features: {},
    styles: {
      default: {
        document: { run: { font: env.font, size: Math.round(env.fontSize * 2) }, paragraph: { spacing: { after: tw(STYLES.body.after), line: Math.round(STYLES.body.line * LINE_AUTO), lineRule: D.LineRuleType.AUTO } } },
        title: S("title"), heading1: S("h1"), heading2: S("h2"), heading3: S("h3"), heading4: S("h4"),
        hyperlink: { run: { color: "0563C1", underline: { type: D.UnderlineType.SINGLE } } },
      },
      paragraphStyles: [
        { id: "Subtitle", name: "Subtitle", basedOn: "Normal", next: "Normal", quickFormat: true, ...S("subtitle") },
        { id: "Quote", name: "Quote", basedOn: "Normal", next: "Normal", quickFormat: true, ...S("quote") },
        { id: "Code", name: "Code", basedOn: "Normal", quickFormat: true, ...S("code") },
        { id: "Caption", name: "caption", basedOn: "Normal", next: "Normal", quickFormat: true, ...S("caption") },
        { id: "TOCHeading", name: "TOC Heading", basedOn: "Normal", next: "Normal", run: { size: 32, bold: true }, paragraph: { spacing: { after: 160 } } },
      ],
    },
    numbering: numberingConfig([...starts]),
    footnotes,
    comments: { children: comments },
    sections: [section],
  });
  return D.Packer.pack(file, "uint8array");
}

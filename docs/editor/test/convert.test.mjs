// Converter tests: run with `npm test` (node --test). Not part of the bundle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DOMParser } from "@xmldom/xmldom";
import * as D from "docx";
import { EditorState, TextSelection } from "prosemirror-state";
import { Node as PMNode } from "prosemirror-model";
import { toDocx } from "../src/io/docx-export.js";
import { readDocx } from "../src/io/docx-import.js";
import { readRtf } from "../src/io/rtf-import.js";
import { toMarkdown, toText, toHTML } from "../src/io/formats.js";
import { newEnvelope } from "../src/model.js";
import { schema } from "../src/schema.js";
import { computeNumbers } from "../src/lists.js";
import { track, listChanges, resolveChanges } from "../src/track.js";
import { buildRegex, findMatches } from "../src/find.js";

const parseXML = (s) => new DOMParser().parseFromString(s, "application/xml");
// A 2×1 red PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAEElEQVR4nGP4z8DAwMDAAAAHAAH1+ZnHAAAAAElFTkSuQmCC", "base64");

const t = (text, ...marks) => ({ type: "text", text, ...(marks.length ? { marks } : {}) });
const p = (style, content, attrs = {}) => ({ type: "paragraph", attrs: { style, ...attrs }, ...(content ? { content: Array.isArray(content) ? content : [t(content)] } : {}) });
const cell = (text, attrs = {}, header) => ({ type: header ? "table_header" : "table_cell", attrs: { colspan: 1, rowspan: 1, colwidth: [150], background: null, ...attrs }, content: [p("body", text)] });

function richEnvelope() {
  const env = newEnvelope({
    type: "doc",
    content: [
      p("title", "Annual report"),
      p("subtitle", "Prepared for the board"),
      p("h1", "Overview"),
      p("body", [t("Bold", { type: "strong" }), t(" and "), t("italic", { type: "em" }), t(" and "), t("under", { type: "underline" }), t(" "), t("struck", { type: "strike" }), t(" H"), t("2", { type: "sub" }), t("O x"), t("2", { type: "sup" })], { align: "justify", line: 1.5, before: 6, after: 12 }),
      p("body", [t("Red", { type: "color", attrs: { color: "#d70015" } }), t(" big ", { type: "size", attrs: { size: 18 } }), t("Georgia", { type: "font", attrs: { family: "Georgia" } }), t(" marked", { type: "highlight", attrs: { color: "#fff59d" } })], { align: "center" }),
      p("body", [t("Visit "), t("the site", { type: "link", attrs: { href: "https://example.com/" } }), t(".")], { indent: 36, first: 18 }),
      p("body", "First", { list: "number" }),
      p("body", "First a", { list: "number", level: 1 }),
      p("body", "Second", { list: "number" }),
      p("body", "Between"),
      p("body", "Restarted at five", { list: "number", start: 5 }),
      p("body", "Bullet", { list: "bullet" }),
      p("body", "Nested bullet", { list: "bullet", level: 1 }),
      p("body", "Done task", { list: "check", checked: true }),
      p("body", "Open task", { list: "check" }),
      p("quote", "A quotation."),
      p("code", "let x = 1;"),
      { type: "page_break" },
      p("h2", "Figures"),
      p("body", [t("Picture: "), { type: "image", attrs: { src: "img/a.png", alt: "Red pixels", width: 120, height: 60, align: "inline" } }]),
      p("body", [{ type: "image", attrs: { src: "img/a.png", alt: "Floating", width: 80, height: 40, align: "right" } }, t("Text wraps around the picture.")]),
      p("caption", "Figure 1."),
      { type: "table", content: [
        { type: "table_row", content: [cell("Name", {}, true), cell("Q1", {}, true), cell("Q2", {}, true)] },
        { type: "table_row", content: [cell("Merged across", { colspan: 2, colwidth: [150, 150] }), cell("Tall", { rowspan: 2, background: "#e5f1ff" })] },
        { type: "table_row", content: [cell("a"), cell("b")] },
      ] },
      p("body", [t("Note"), { type: "footnote", attrs: { text: "A footnote." } }, t(" and "), t("commented", { type: "comment", attrs: { id: "c1" } }), t(" text.")]),
      p("body", [t("Kept "), t("added", { type: "ins", attrs: { id: "i1", author: "Ann", time: 1700000000000 } }), t(" "), t("removed", { type: "del", attrs: { id: "d1", author: "Ann", time: 1700000000000 } })]),
      p("body", "Tab\there"),
    ],
  });
  env.page = { size: "a4", orientation: "landscape", margins: { top: 54, right: 60, bottom: 54, left: 60 } };
  env.font = "Georgia";
  env.fontSize = 12;
  env.header = { left: "Report", center: "", right: "{date}" };
  env.footer = { left: "", center: "Page {page} of {pages}", right: "" };
  env.firstPage = { different: true, header: { left: "", center: "Cover", right: "" }, footer: { left: "", center: "", right: "" } };
  env.comments = { c1: { author: "Bob", time: 1700000000000, text: "Check this.", resolved: false, replies: [] } };
  return env;
}

const getImage = async () => ({ data: new Uint8Array(PNG), type: "png", w: 2, h: 1 });
const blocks = (env) => env.content.content;
const findPara = (env, text) => blocks(env).find((b) => b.type === "paragraph" && (b.content || []).map((c) => c.text || "").join("").includes(text));
const marksOf = (para, text) => {
  const n = (para.content || []).find((c) => c.text && c.text.includes(text));
  return n ? (n.marks || []).map((m) => m.type + (m.attrs ? ":" + Object.values(m.attrs)[0] : "")) : null;
};

test("docx export then import keeps the document", async () => {
  const env = richEnvelope();
  const bytes = await toDocx({ ...env, __title: "Annual report" }, getImage);
  assert.ok(bytes.length > 5000);
  const { env: back, images } = readDocx(bytes, parseXML);
  PMNode.fromJSON(schema, back.content).check();

  // Page setup, fonts, header and footer
  assert.equal(back.page.size, "a4");
  assert.equal(back.page.orientation, "landscape");
  assert.deepEqual(back.page.margins, { top: 54, right: 60, bottom: 54, left: 60 });
  assert.equal(back.font, "Georgia");
  assert.equal(back.fontSize, 12);
  assert.equal(back.footer.center, "Page {page} of {pages}");
  assert.equal(back.header.left, "Report");
  assert.equal(back.firstPage.different, true);
  assert.equal(back.firstPage.header.center, "Cover");

  // Styles
  for (const [text, style] of [["Annual report", "title"], ["Prepared", "subtitle"], ["Overview", "h1"], ["Figures", "h2"], ["A quotation", "quote"], ["let x", "code"], ["Figure 1", "caption"]]) {
    assert.equal(findPara(back, text).attrs.style, style, text);
  }
  // Direct formatting
  const fmt = findPara(back, "Bold");
  assert.deepEqual(marksOf(fmt, "Bold"), ["strong"]);
  assert.deepEqual(marksOf(fmt, "italic"), ["em"]);
  assert.deepEqual(marksOf(fmt, "under"), ["underline"]);
  assert.deepEqual(marksOf(fmt, "struck"), ["strike"]);
  assert.equal(fmt.attrs.align, "justify");
  assert.equal(fmt.attrs.line, 1.5);
  assert.equal(fmt.attrs.before, 6);
  assert.equal(fmt.attrs.after, 12);
  const sub = fmt.content.find((c) => c.text === "2");
  assert.ok(sub.marks.some((m) => m.type === "sub"));
  const col = findPara(back, "Red");
  assert.deepEqual(marksOf(col, "Red"), ["color:#d70015"]);
  assert.deepEqual(marksOf(col, "big"), ["size:18"]);
  assert.ok(marksOf(col, "Georgia") === null || !marksOf(col, "Georgia").length, "document font is not repeated as a mark");
  assert.deepEqual(marksOf(col, "marked"), ["highlight:#fff59d"]);
  assert.equal(col.attrs.align, "center");
  const link = findPara(back, "Visit");
  assert.ok(marksOf(link, "the site").includes("link:https://example.com/"));
  assert.equal(link.attrs.indent, 36);
  assert.equal(link.attrs.first, 18);

  // Lists
  assert.equal(findPara(back, "First").attrs.list, "number");
  assert.equal(findPara(back, "First a").attrs.level, 1);
  assert.equal(findPara(back, "Second").attrs.list, "number");
  assert.equal(findPara(back, "Restarted").attrs.start, 5);
  assert.equal(findPara(back, "Nested bullet").attrs.list, "bullet");
  assert.equal(findPara(back, "Nested bullet").attrs.level, 1);
  const done = findPara(back, "Done task");
  assert.equal(done.attrs.list, "check");
  assert.equal(done.attrs.checked, true);
  assert.equal(findPara(back, "Open task").attrs.checked, false);
  const nums = computeNumbers(PMNode.fromJSON(schema, back.content));
  const labels = [...nums.values()].map((n) => n.label);
  assert.deepEqual(labels, ["1.", "a.", "2.", "5."]);

  // Page break, pictures, table
  assert.ok(blocks(back).some((b) => b.type === "page_break"));
  assert.equal(images.length, 1, "the same picture is stored once");
  const pic = findPara(back, "Picture").content.find((c) => c.type === "image");
  assert.equal(pic.attrs.width, 120);
  assert.equal(pic.attrs.height, 60);
  assert.equal(pic.attrs.alt, "Red pixels");
  const float = blocks(back).flatMap((b) => b.content || []).find((c) => c.type === "image" && c.attrs.alt === "Floating");
  assert.equal(float.attrs.align, "right");
  const table = blocks(back).find((b) => b.type === "table");
  assert.equal(table.content.length, 3);
  assert.equal(table.content[0].content[0].type, "table_header");
  assert.equal(table.content[1].content[0].attrs.colspan, 2);
  assert.equal(table.content[1].content[1].attrs.rowspan, 2);
  assert.equal(table.content[1].content[1].attrs.background, "#e5f1ff");
  assert.equal(table.content[2].content.length, 2);

  // Footnote, comment, tracked changes, tab
  const note = findPara(back, "Note");
  assert.equal(note.content.find((c) => c.type === "footnote").attrs.text, "A footnote.");
  const cm = note.content.find((c) => c.text && c.text.includes("commented"));
  const cid = cm.marks.find((m) => m.type === "comment").attrs.id;
  assert.equal(back.comments[cid].text, "Check this.");
  assert.equal(back.comments[cid].author, "Bob");
  const tr = findPara(back, "Kept");
  assert.ok(marksOf(tr, "added").some((m) => m.startsWith("ins")));
  assert.ok(marksOf(tr, "removed").some((m) => m.startsWith("del")));
  assert.ok(findPara(back, "Tab").content.map((c) => c.text).join("").includes("Tab\there"));
});

test("import a hand-made .docx built with the docx library", async () => {
  const doc = new D.Document({
    styles: { default: { document: { run: { font: "Calibri", size: 22 } } } },
    numbering: { config: [{ reference: "num", levels: [{ level: 0, format: D.LevelFormat.UPPER_ROMAN, text: "%1.", alignment: D.AlignmentType.LEFT }, { level: 1, format: D.LevelFormat.DECIMAL, text: "%2)", alignment: D.AlignmentType.LEFT }] }] },
    footnotes: { 1: { children: [new D.Paragraph("Footnote text")] } },
    comments: { children: [{ id: 0, author: "Carol", date: new Date(0), children: [new D.Paragraph("Comment body")] }] },
    sections: [{
      properties: { page: { size: { width: 12240, height: 20160 }, margin: { top: 1440, right: 1080, bottom: 1440, left: 1080 } } },
      headers: { default: new D.Header({ children: [new D.Paragraph({ alignment: D.AlignmentType.RIGHT, children: [new D.TextRun("Confidential")] })] }) },
      footers: { default: new D.Footer({ children: [new D.Paragraph({ alignment: D.AlignmentType.CENTER, children: [new D.TextRun({ children: ["Page ", D.PageNumber.CURRENT, " of ", D.PageNumber.TOTAL_PAGES] })] })] }) },
      children: [
        new D.Paragraph({ heading: D.HeadingLevel.TITLE, children: [new D.TextRun("Contract")] }),
        new D.Paragraph({ heading: D.HeadingLevel.HEADING_1, children: [new D.TextRun("1. Parties")] }),
        new D.Paragraph({ heading: D.HeadingLevel.HEADING_3, children: [new D.TextRun("Deep heading")] }),
        new D.Paragraph({ heading: D.HeadingLevel.HEADING_6, children: [new D.TextRun("Very deep")] }),
        new D.Paragraph({ alignment: D.AlignmentType.JUSTIFIED, children: [
          new D.TextRun({ text: "Bold", bold: true }), new D.TextRun(" "), new D.TextRun({ text: "Ital", italics: true }), new D.TextRun(" "),
          new D.TextRun({ text: "Under", underline: {} }), new D.TextRun(" "), new D.TextRun({ text: "Dstrike", doubleStrike: true }), new D.TextRun(" "),
          new D.TextRun({ text: "Blue", color: "0000FF" }), new D.TextRun(" "), new D.TextRun({ text: "Yellow", highlight: "yellow" }), new D.TextRun(" "),
          new D.TextRun({ text: "Big", size: 40 }), new D.TextRun(" "), new D.TextRun({ text: "Mono", font: "Courier New" }),
          new D.TextRun({ text: "sup", superScript: true }), new D.FootnoteReferenceRun(1),
        ] }),
        new D.Paragraph({ numbering: { reference: "num", level: 0 }, children: [new D.TextRun("Roman one")] }),
        new D.Paragraph({ numbering: { reference: "num", level: 1 }, children: [new D.TextRun("Sub one")] }),
        new D.Paragraph({ numbering: { reference: "num", level: 0 }, children: [new D.TextRun("Roman two")] }),
        new D.Paragraph({ bullet: { level: 0 }, children: [new D.TextRun("Plain bullet")] }),
        new D.Paragraph({ children: [new D.ExternalHyperlink({ link: "https://uc1.example/", children: [new D.TextRun({ text: "a link", style: "Hyperlink" })] })] }),
        new D.Paragraph({ children: [new D.CommentRangeStart(0), new D.TextRun("commented words"), new D.CommentRangeEnd(0), new D.TextRun({ children: [new D.CommentReference(0)] })] }),
        new D.Paragraph({ children: [new D.InsertedTextRun({ text: "inserted", id: 1, author: "Dan", date: "2026-01-01T00:00:00Z" }), new D.DeletedTextRun({ text: "deleted", id: 2, author: "Dan", date: "2026-01-01T00:00:00Z" })] }),
        new D.Paragraph({ children: [new D.TextRun("Before break"), new D.PageBreak(), new D.TextRun("After break")] }),
        new D.Paragraph({ indent: { left: 720, hanging: 360 }, spacing: { before: 240, after: 120, line: 480 }, children: [new D.TextRun("Indented double")] }),
        new D.Table({ rows: [
          new D.TableRow({ tableHeader: true, children: [new D.TableCell({ children: [new D.Paragraph("H1")] }), new D.TableCell({ children: [new D.Paragraph("H2")] })] }),
          new D.TableRow({ children: [new D.TableCell({ columnSpan: 2, shading: { fill: "FFD2E6", type: D.ShadingType.CLEAR, color: "auto" }, children: [new D.Paragraph("Wide")] })] }),
        ] }),
        new D.Paragraph({ children: [new D.ImageRun({ type: "png", data: PNG, transformation: { width: 50, height: 25 }, altText: { name: "x", description: "Logo", title: "Logo" } })] }),
      ],
    }],
  });
  const bytes = await D.Packer.pack(doc, "uint8array");
  const { env, images } = readDocx(bytes, parseXML);
  PMNode.fromJSON(schema, env.content).check();
  assert.equal(env.page.size, "legal");
  assert.equal(env.page.margins.left, 54);
  assert.equal(env.font, "Calibri");
  assert.equal(env.header.right, "Confidential");
  assert.equal(env.footer.center, "Page {page} of {pages}");
  assert.equal(findPara(env, "Contract").attrs.style, "title");
  assert.equal(findPara(env, "1. Parties").attrs.style, "h1");
  assert.equal(findPara(env, "Deep heading").attrs.style, "h3");
  assert.equal(findPara(env, "Very deep").attrs.style, "h4");
  const f = findPara(env, "Bold");
  assert.equal(f.attrs.align, "justify");
  assert.deepEqual(marksOf(f, "Bold"), ["strong"]);
  assert.deepEqual(marksOf(f, "Ital"), ["em"]);
  assert.deepEqual(marksOf(f, "Under"), ["underline"]);
  assert.deepEqual(marksOf(f, "Dstrike"), ["strike"]);
  assert.deepEqual(marksOf(f, "Blue"), ["color:#0000ff"]);
  assert.deepEqual(marksOf(f, "Yellow"), ["highlight:#fff59d"]);
  assert.deepEqual(marksOf(f, "Big"), ["size:20"]);
  assert.deepEqual(marksOf(f, "Mono"), ["font:Courier New"]);
  assert.deepEqual(marksOf(f, "sup"), ["sup"]);
  assert.equal(f.content.find((c) => c.type === "footnote").attrs.text, "Footnote text");
  assert.equal(findPara(env, "Roman one").attrs.list, "number");
  assert.equal(findPara(env, "Sub one").attrs.level, 1);
  assert.equal(findPara(env, "Plain bullet").attrs.list, "bullet");
  assert.ok(marksOf(findPara(env, "a link"), "a link").includes("link:https://uc1.example/"));
  const c = findPara(env, "commented");
  const id = c.content[0].marks.find((m) => m.type === "comment").attrs.id;
  assert.equal(env.comments[id].text, "Comment body");
  assert.equal(env.comments[id].author, "Carol");
  const tr = findPara(env, "inserted");
  assert.ok(marksOf(tr, "inserted").some((m) => m.startsWith("ins")));
  assert.ok(marksOf(tr, "deleted").some((m) => m.startsWith("del")));
  const i = blocks(env).findIndex((b) => b.type === "page_break");
  assert.ok(i > 0 && findPara(env, "After break") === blocks(env)[i + 1]);
  const ind = findPara(env, "Indented double");
  assert.equal(ind.attrs.indent, 36);
  assert.equal(ind.attrs.first, -18);
  assert.equal(ind.attrs.line, 2);
  assert.equal(ind.attrs.before, 12);
  const table = blocks(env).find((b) => b.type === "table");
  assert.equal(table.content[0].content[0].type, "table_header");
  assert.equal(table.content[1].content[0].attrs.colspan, 2);
  assert.equal(table.content[1].content[0].attrs.background, "#ffd2e6");
  assert.equal(images.length, 1);
  assert.equal(blocks(env).flatMap((b) => b.content || []).find((n) => n.type === "image").attrs.alt, "Logo");
});

test("markdown, text and html export", () => {
  const env = richEnvelope();
  const md = toMarkdown(env);
  assert.match(md, /^# Annual report/m);
  assert.match(md, /^# Overview/m);
  assert.match(md, /\*\*Bold\*\* and \*italic\*/);
  assert.match(md, /\[the site\]\(https:\/\/example.com\/\)/);
  assert.match(md, /^1\. First$/m);
  assert.match(md, /^   1\. First a$/m);
  assert.match(md, /^5\. Restarted at five$/m);
  assert.match(md, /^- \[x\] Done task$/m);
  assert.match(md, /^> A quotation\.$/m);
  assert.match(md, /\| Name \| Q1 \| Q2 \|/);
  assert.match(md, /\[\^1\]: A footnote\./);
  assert.doesNotMatch(md, /removed/, "deleted suggestions are left out");
  const txt = toText(env);
  assert.match(txt, /2\. Second/);
  assert.match(txt, /\[x\] Done task/);
  const html = toHTML(env, "Annual report", () => "data:image/png;base64,AAAA");
  assert.match(html, /<h1 data-s="h1">Overview<\/h1>/);
  assert.match(html, /<td colspan="2"/);
  assert.match(html, /<img src="data:image\/png;base64,AAAA" alt="Red pixels" width="120" height="60">/);
  assert.match(html, /<title>Annual report<\/title>/);
});

test("rtf import", () => {
  const rtf = [
    "{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Times New Roman;}{\\f1 Arial;}}{\\colortbl;\\red255\\green0\\blue0;}",
    "\\pard\\qc\\b Title line\\b0\\par",
    "\\pard Plain {\\i italic} and {\\cf1 red} and {\\f1 arial} caf\\'e9 \\u8364? end\\par",
    "\\pard\\li720\\fi-360 Indented\\line next\\par}",
  ].join("\n");
  const { env } = readRtf(rtf);
  PMNode.fromJSON(schema, env.content).check();
  const [a, b, c] = blocks(env);
  assert.equal(a.attrs.align, "center");
  assert.deepEqual(marksOf(a, "Title line"), ["strong"]);
  assert.deepEqual(marksOf(b, "italic"), ["em"]);
  assert.deepEqual(marksOf(b, "red"), ["color:#ff0000"]);
  assert.deepEqual(marksOf(b, "arial"), ["font:Arial"]);
  assert.ok(b.content.map((n) => n.text).join("").includes("café € end"));
  assert.equal(c.attrs.indent, 36);
  assert.equal(c.attrs.first, -18);
  assert.equal(c.content[1].type, "hard_break");
});

test("track changes rewrite edits as suggestions", () => {
  const doc = schema.node("doc", null, [schema.node("paragraph", null, [schema.text("hello world")])]);
  let state = EditorState.create({ doc, selection: TextSelection.create(doc, 6) });
  const apply = (tr) => { state = state.apply(track(tr, state, "me")); };
  apply(state.tr.insertText(" big"));
  assert.equal(state.doc.textContent, "hello big world");
  apply(state.tr.delete(11, 16)); // "world" → marked deleted
  assert.equal(state.doc.textContent, "hello big world");
  let ch = listChanges(state.doc);
  assert.deepEqual(ch.map((c) => c.kind + ":" + c.text), ["ins: big", "del:world"]);
  // Deleting your own insertion removes it for real.
  apply(state.tr.delete(6, 10)); // " big", my own insertion
  assert.equal(state.doc.textContent, "hello world");
  ch = listChanges(state.doc);
  assert.deepEqual(ch.map((c) => c.kind), ["del"]);
  state = state.apply(resolveChanges(state, true, null));
  assert.equal(state.doc.textContent, "hello ");
});

test("find with regex and whole words", () => {
  const doc = PMNode.fromJSON(schema, { type: "doc", content: [p("body", "Cat catalog cat. CAT")] });
  assert.equal(findMatches(doc, buildRegex({ text: "cat" })).length, 4);
  assert.equal(findMatches(doc, buildRegex({ text: "cat", word: true })).length, 3);
  assert.equal(findMatches(doc, buildRegex({ text: "cat", word: true, matchCase: true })).length, 1);
  assert.equal(findMatches(doc, buildRegex({ text: "c[a-z]+g", regex: true })).length, 1);
  assert.equal(buildRegex({ text: "(", regex: true }), undefined);
});

test("odt import", async () => {
  const { zipSync, strToU8 } = await import("fflate");
  const { readOdt } = await import("../src/io/odt-import.js");
  const ns = `xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"`;
  const content = `<?xml version="1.0"?><office:document-content ${ns}><office:automatic-styles>
<style:style style:name="T1" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
<style:style style:name="T2" style:family="text"><style:text-properties fo:font-style="italic" fo:color="#ff0000"/></style:style>
<style:style style:name="P1" style:family="paragraph"><style:paragraph-properties fo:text-align="center"/></style:style>
<text:list-style style:name="L1"><text:list-level-style-number text:level="1"/><text:list-level-style-bullet text:level="2"/></text:list-style>
</office:automatic-styles><office:body><office:text>
<text:h text:outline-level="2">Heading two</text:h>
<text:p text:style-name="P1">Centered <text:span text:style-name="T1">bold</text:span> and <text:span text:style-name="T2">red italic</text:span><text:s text:c="2"/>end<text:note><text:note-body><text:p>Note text</text:p></text:note-body></text:note></text:p>
<text:p>A <text:a xlink:href="https://example.org/">link</text:a><text:tab/>tab<text:line-break/>next</text:p>
<text:list text:style-name="L1"><text:list-item><text:p>One</text:p><text:list><text:list-item><text:p>Inner</text:p></text:list-item></text:list></text:list-item><text:list-item><text:p>Two</text:p></text:list-item></text:list>
<table:table><table:table-column/><table:table-column/><table:table-row><table:table-cell table:number-columns-spanned="2"><text:p>Wide</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>a</text:p></table:table-cell><table:table-cell><text:p>b</text:p></table:table-cell></table:table-row></table:table>
<text:p><draw:frame svg:width="2in" svg:height="1in"><draw:image xlink:href="Pictures/x.png"/></draw:frame></text:p>
</office:text></office:body></office:document-content>`;
  const styles = `<?xml version="1.0"?><office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="21cm" fo:page-height="29.7cm" fo:margin-top="2cm" fo:margin-bottom="2cm" fo:margin-left="2.5cm" fo:margin-right="2.5cm"/></style:page-layout></office:automatic-styles></office:document-styles>`;
  const bytes = zipSync({ "mimetype": strToU8("application/vnd.oasis.opendocument.text"), "content.xml": strToU8(content), "styles.xml": strToU8(styles), "Pictures/x.png": new Uint8Array(PNG) });
  const { env, images } = readOdt(bytes, parseXML);
  PMNode.fromJSON(schema, env.content).check();
  assert.equal(env.page.size, "a4");
  assert.equal(env.page.margins.left, 71);
  assert.equal(findPara(env, "Heading two").attrs.style, "h2");
  const c = findPara(env, "Centered");
  assert.equal(c.attrs.align, "center");
  assert.deepEqual(marksOf(c, "bold"), ["strong"]);
  assert.deepEqual(marksOf(c, "red italic").sort(), ["color:#ff0000", "em"]);
  assert.equal(c.content.find((n) => n.type === "footnote").attrs.text, "Note text");
  const l = findPara(env, "link");
  assert.ok(marksOf(l, "link").includes("link:https://example.org/"));
  assert.ok(l.content.some((n) => n.type === "hard_break"));
  assert.equal(findPara(env, "One").attrs.list, "number");
  assert.equal(findPara(env, "Inner").attrs.list, "bullet");
  assert.equal(findPara(env, "Inner").attrs.level, 1);
  assert.equal(findPara(env, "Two").attrs.list, "number");
  const table = blocks(env).find((b) => b.type === "table");
  assert.equal(table.content[0].content[0].attrs.colspan, 2);
  assert.equal(images.length, 1);
  const img = blocks(env).flatMap((b) => b.content || []).find((n) => n.type === "image");
  assert.equal(img.attrs.width, 192);
});

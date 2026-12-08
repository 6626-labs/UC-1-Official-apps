import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load, PDF } from "./static/engine.js";
import { stamp } from "./static/stamps.js";

before(() => load(readFileSync("static/engine/pdfium.wasm")));

// A document with one line of text on each of the given pages.
const make = (...words) => {
  const pdf = PDF.blank();
  words.forEach((w, i) => {
    if (i) pdf.insertBlank(i);
    pdf.addText(i, w, { x: 72, y: 100, size: 20 });
  });
  return pdf;
};
const reopen = (pdf, password) => PDF.open(pdf.save(), password);
const pages = (pdf) => Array.from({ length: pdf.pageCount }, (_, i) => pdf.text(i).trim());

test("save, reopen, search and render", () => {
  const pdf = reopen(make("Alpha secret", "Bravo"));
  assert.deepEqual(pages(pdf), ["Alpha secret", "Bravo"]);
  const [hit] = pdf.search("secret");
  assert.equal(hit.page, 0);
  const r = hit.rects[0];
  assert.ok(r.x > 100 && r.y > 75 && r.y < 105 && r.w > 40, JSON.stringify(r));
  const img = pdf.render(0, 1);
  assert.equal(img.data.length, img.width * img.height * 4);
  assert.ok(img.data.some((v, i) => i % 4 === 0 && v < 100), "nothing was drawn");
  assert.throws(() => PDF.open(new TextEncoder().encode("hello")), /not a PDF/);
});

test("pages: rotate, move, delete, insert, extract", () => {
  const pdf = make("one", "two", "three");
  pdf.move([2], 0);
  assert.deepEqual(pages(pdf), ["three", "one", "two"]);
  pdf.rotate(0, 1);
  assert.deepEqual(pdf.size(0), { width: 792, height: 612 });
  pdf.remove([1]);
  assert.deepEqual(pages(pdf), ["three", "two"]);
  pdf.insert(make("four").save(), 1);
  assert.deepEqual(pages(pdf), ["three", "four", "two"]);
  assert.deepEqual(pages(PDF.open(pdf.extract([2, 0]))), ["two", "three"]);
  assert.throws(() => pdf.remove([0, 1, 2]), /at least one page/);
});

test("text stays where it was asked on a rotated page", () => {
  const pdf = PDF.blank();
  pdf.rotate(0, 1);
  pdf.addText(0, "upright", { x: 100, y: 200, size: 24 });
  const r = reopen(pdf).search("upright")[0].rects[0];
  assert.ok(Math.abs(r.x - 100) < 4 && r.y > 175 && r.y < 205 && r.w > r.h, JSON.stringify(r));
});

test("comments are added, listed and removed", () => {
  const pdf = make("Some words to mark");
  pdf.markup(0, pdf.search("words")[0].rects, 9, [255, 214, 10], "check this");
  pdf.note(0, 300, 300, "a note é");
  pdf.box(0, { x: 10, y: 10, w: 50, h: 50 });
  pdf.ink(0, [[10, 400], [60, 420], [90, 400]]);
  const again = reopen(pdf);
  const list = again.annotations(0);
  assert.deepEqual(list.map((a) => a.kind), ["Highlight", "Note", "Rectangle", "Ink"]);
  assert.equal(list[1].contents, "a note é");
  assert.ok(Math.abs(list[2].rect.x - 10) < 2 && Math.abs(list[2].rect.h - 50) < 3, JSON.stringify(list[2].rect));
  again.removeAnnotation(0, list[0].index);
  assert.equal(again.annotations(0).length, 3);
});

test("redaction removes the words from the file", () => {
  const pdf = make("Public TOPSECRET end");
  const rects = pdf.search("TOPSECRET")[0].rects;
  pdf.note(0, rects[0].x, rects[0].y, "TOPSECRET is the code");
  pdf.redact(0, rects);
  const again = reopen(pdf);
  assert.equal(again.textInside(0, rects), "");
  assert.doesNotMatch(again.text(0), /TOPSECRET/);
  assert.match(again.text(0), /Public/);
  assert.equal(again.annotations(0).length, 0);
});

test("selection follows the text", () => {
  const pdf = make("Select these words please");
  const [r] = pdf.search("these words")[0].rects;
  const got = pdf.selection(0, { x: r.x + 1, y: r.y + r.h / 2, w: r.w - 2, h: 0 });
  assert.match(got.text, /these word/);
  assert.equal(got.rects.length, 1);
  assert.match(pdf.selection(0, { x: r.x + 1, y: r.y + r.h / 2, w: 400, h: 0 }).text, /these words please/);
  assert.equal(pdf.selection(0, { x: 400, y: 600, w: 50, h: 0 }).rects.length, 0);
});

test("stamps, metadata and passwords", () => {
  const pdf = make("a", "b", "c");
  assert.equal(stamp(pdf, { text: "{bates} page {page}/{pages}", batesPrefix: "ABC", batesStart: 7, from: 2 }), 2);
  stamp(pdf, { text: "DRAFT", position: "watermark" });
  pdf.setMeta("Title", "Réport");
  const again = reopen(pdf);
  assert.match(again.text(1), /ABC000007 page 2\/3/);
  assert.match(again.text(2), /ABC000008/);
  assert.match(again.text(0), /DRAFT/);
  assert.equal(again.meta().Title, "Réport");
  assert.equal(again.encrypted, false);
  again.setPassword("hunter2");
  const locked = again.save();
  assert.throws(() => PDF.open(locked), (e) => e.password === true);
  const open = PDF.open(locked, "hunter2");
  assert.match(open.text(0), /a/);
  assert.equal(open.encrypted, true);
  open.removePassword();
  assert.equal(PDF.open(open.save()).encrypted, false);
});

// A hand-written form: one text field and one checkbox.
const formPDF = () => {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R] /DR << /Font << /Helv 6 0 R >> >> /DA (/Helv 12 Tf 0 g) /NeedAppearances true >> >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R 5 0 R] >>",
    "<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /Rect [72 700 300 720] /P 3 0 R /F 4 >>",
    "<< /Type /Annot /Subtype /Widget /FT /Btn /T (agree) /Rect [72 660 90 678] /P 3 0 R /F 4 /V /Off /AS /Off /AP << /N << /Yes 7 0 R /Off 7 0 R >> >> >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /XObject /Subtype /Form /BBox [0 0 18 18] /Length 0 >>\nstream\n\nendstream",
  ];
  let out = "%PDF-1.7\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
};

test("forms are listed, filled and kept", () => {
  const pdf = PDF.open(formPDF());
  const [name, agree] = pdf.fields();
  assert.deepEqual([name.name, name.type, agree.name, agree.type], ["name", "text", "agree", "checkbox"]);
  pdf.fill(name, "Marie Curie");
  pdf.fill(agree, true);
  const [n2, a2] = reopen(pdf).fields();
  assert.equal(n2.value, "Marie Curie");
  assert.equal(a2.checked, true);
});

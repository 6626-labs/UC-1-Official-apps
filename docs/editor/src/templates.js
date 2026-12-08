// Templates for New document. Each builds an envelope; the gallery draws
// its card from the same preview lines the library uses.
import { newEnvelope } from "./model.js";

const t = (text, ...marks) => ({ type: "text", text, ...(marks.length ? { marks: marks.map((m) => (typeof m === "string" ? { type: m } : m)) } : {}) });
const p = (style, content, attrs = {}) => ({
  type: "paragraph",
  attrs: { style, ...attrs },
  ...(content == null || content === "" ? {} : { content: (Array.isArray(content) ? content : [content]).map((c) => (typeof c === "string" ? t(c) : c)) }),
});
const body = (c, a) => p("body", c, a);
const li = (c, list = "bullet", level = 0, extra = {}) => p("body", c, { list, level, ...extra });
const cell = (c, header, bg) => ({ type: header ? "table_header" : "table_cell", attrs: { colspan: 1, rowspan: 1, colwidth: null, background: bg || null }, content: [p("body", c, { after: 0 })] });
const table = (rows, header = true) => ({ type: "table", content: rows.map((r, i) => ({ type: "table_row", content: r.map((c) => cell(c, header && i === 0, header && i === 0 ? "#f2f2f7" : null)) })) });
const date = () => new Date().toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" });

function env(content, patch = {}) {
  const e = newEnvelope({ type: "doc", content });
  return Object.assign(e, patch);
}

export const TEMPLATES = [
  { id: "blank", name: "Blank", build: () => env([body("")]) },
  {
    id: "letter", name: "Letter",
    build: () => env([
      body([t("Your Name", "strong")], { after: 0 }),
      body("123 Main Street", { after: 0 }), body("City, State 00000", { after: 0 }), body("you@example.com", { after: 18 }),
      body(date(), { after: 18 }),
      body("Recipient Name", { after: 0 }), body("Company", { after: 0 }), body("Street address", { after: 0 }), body("City, State 00000", { after: 18 }),
      body("Dear Recipient,"),
      body("Start with why you are writing. Keep the first paragraph short and to the point, so the reader knows what the letter is about."),
      body("Add details in the following paragraphs. Each paragraph should cover one idea."),
      body("Close by saying what you would like to happen next, and thank the reader for their time."),
      body("Sincerely,", { before: 12, after: 36 }),
      body("Your Name"),
    ]),
  },
  {
    id: "resume", name: "Resume",
    build: () => env([
      p("title", "Your Name", { align: "left" }),
      p("subtitle", "Role you are looking for · City · you@example.com · 555-0100"),
      p("h2", "Experience"),
      body([t("Job title", "strong"), t(", Company — 2022 to now")], { after: 2 }),
      li("What you achieved, with a number if you can."), li("A second result that matters for the job you want."),
      body([t("Previous job title", "strong"), t(", Company — 2018 to 2022")], { before: 8, after: 2 }),
      li("Responsibility or result."), li("Another responsibility or result."),
      p("h2", "Education"),
      body([t("Degree", "strong"), t(", School — Year")]),
      p("h2", "Skills"),
      body("Skill one · Skill two · Skill three · Language"),
    ], { page: { size: "letter", orientation: "portrait", margins: { top: 54, right: 54, bottom: 54, left: 54 } } }),
  },
  {
    id: "report", name: "Report",
    build: () => env([
      p("title", "Report title", { align: "center", before: 160 }),
      p("subtitle", "A short description of the report", { align: "center" }),
      body("Author name · " + date(), { align: "center", after: 0 }),
      { type: "page_break" },
      { type: "toc", attrs: { title: "Contents", entries: [{ level: 1, text: "Summary", page: 2 }, { level: 1, text: "Background", page: 2 }, { level: 1, text: "Findings", page: 2 }, { level: 2, text: "First finding", page: 2 }, { level: 1, text: "Recommendations", page: 2 }] } },
      p("h1", "Summary"),
      body("State the purpose, the most important findings and what you recommend, in a few sentences."),
      p("h1", "Background"),
      body("Explain the context the reader needs."),
      p("h1", "Findings"),
      p("h2", "First finding"),
      body("Describe the finding and the evidence for it."),
      table([["Measure", "Before", "After"], ["Response time", "4.2 s", "1.1 s"], ["Satisfaction", "62%", "88%"]]),
      p("caption", "Table 1. Results before and after the change."),
      p("h1", "Recommendations"),
      li("First recommendation.", "number"), li("Second recommendation.", "number"),
    ], { footer: { left: "{title}", center: "", right: "Page {page} of {pages}" }, firstPage: { different: true, header: { left: "", center: "", right: "" }, footer: { left: "", center: "", right: "" } } }),
  },
  {
    id: "memo", name: "Memo",
    build: () => env([
      p("title", "Memo"),
      body([t("To: ", "strong"), t("Name")], { after: 2 }),
      body([t("From: ", "strong"), t("Your name")], { after: 2 }),
      body([t("Date: ", "strong"), t(date())], { after: 2 }),
      body([t("Subject: ", "strong"), t("What this memo is about")], { after: 12 }),
      { type: "horizontal_rule" },
      body("Open with the main point or the decision you need."),
      body("Give the background and the details in short paragraphs."),
      p("h3", "Next steps"),
      li("Action, owner, date."), li("Action, owner, date."),
    ]),
  },
  {
    id: "meeting", name: "Meeting notes",
    build: () => env([
      p("title", "Meeting notes"),
      p("subtitle", date()),
      body([t("Attendees: ", "strong"), t("Names")]),
      p("h2", "Agenda"),
      li("Topic one", "number"), li("Topic two", "number"), li("Topic three", "number"),
      p("h2", "Notes"),
      li("Discussion point"), li("Detail", "bullet", 1),
      p("h2", "Decisions"),
      li("Decision"),
      p("h2", "Action items"),
      li("Task — owner — due date", "check"), li("Task — owner — due date", "check"),
    ]),
  },
  {
    id: "essay", name: "Essay (MLA)",
    build: () => {
      const dbl = { line: 2, after: 0 };
      return env([
        body("Your Name", dbl), body("Instructor Name", dbl), body("Course", dbl), body(date(), dbl),
        body("Title of the Essay", { ...dbl, align: "center" }),
        body("Begin your essay here. The first line of each paragraph is indented half an inch, and the whole essay is double-spaced, in a readable 12-point font.", { ...dbl, first: 36 }),
        body("Each body paragraph develops one point that supports the thesis, with evidence and citations in parentheses (Author 23).", { ...dbl, first: 36 }),
        { type: "page_break" },
        body("Works Cited", { ...dbl, align: "center" }),
        body("Author, First. Title of the Source. Publisher, Year.", { ...dbl, indent: 36, first: -36 }),
      ], { font: "Times New Roman", fontSize: 12, header: { left: "", center: "", right: "Surname {page}" } });
    },
  },
  {
    id: "invoice", name: "Invoice",
    build: () => env([
      p("title", "Invoice", { align: "right" }),
      body([t("Invoice number: ", "strong"), t("0001")], { align: "right", after: 0 }),
      body([t("Date: ", "strong"), t(date())], { align: "right", after: 0 }),
      body([t("Due: ", "strong"), t("30 days")], { align: "right", after: 18 }),
      body([t("Your company", "strong")], { after: 0 }), body("Street address", { after: 0 }), body("City, State 00000", { after: 12 }),
      body([t("Bill to", "strong")], { after: 0 }), body("Client name", { after: 0 }), body("Client address", { after: 18 }),
      table([["Description", "Quantity", "Rate", "Amount"], ["Design work", "10", "$80.00", "$800.00"], ["Development", "20", "$95.00", "$1,900.00"], ["", "", "Total", "$2,700.00"]]),
      body("", { after: 12 }),
      body("Payment by bank transfer. Thank you for your business!", { align: "center" }),
    ]),
  },
];

// previewOf makes card preview lines from a template envelope.
export function previewOf(envelope) {
  const out = [];
  for (const n of envelope.content.content || []) {
    if (out.length >= 14) break;
    if (n.type === "paragraph") out.push({ s: n.attrs.style, t: (n.content || []).map((c) => c.text || "").join("").slice(0, 90), a: n.attrs.align || undefined, l: n.attrs.list || undefined });
    else if (n.type === "table") out.push({ s: "table", t: "" });
    else if (n.type === "horizontal_rule") out.push({ s: "hr", t: "" });
  }
  return out;
}

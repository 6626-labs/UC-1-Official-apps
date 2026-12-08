// Templates for New deck. Each builds a deck from a theme's layouts with
// sample content to replace. Pure.
import { FORMAT, SIZES, newSlideShell, paras, para, makeChart, makeTable, makeShape, makeText, newId } from "./model.js";
import { deckTheme, applyLayout } from "./themes.js";

export const TEMPLATES = [
  { id: "blank", name: "Blank", desc: "A title slide in the theme you pick.", theme: null },
  { id: "pitch", name: "Pitch deck", desc: "Problem, solution, market, traction and the ask.", theme: "bold" },
  { id: "update", name: "Project update", desc: "Status, milestones, risks and next steps.", theme: "corporate" },
  { id: "qbr", name: "Quarterly business review", desc: "Results, metrics, wins, misses and the plan.", theme: "slate" },
  { id: "lesson", name: "Lesson", desc: "Objectives, key ideas, an activity and a recap.", theme: "warm" },
  { id: "portfolio", name: "Portfolio", desc: "Projects with large pictures and captions.", theme: "black" },
  { id: "report", name: "Report", desc: "Summary, findings with data and recommendations.", theme: "serif" },
];

export function emptyDeck(themeId = "white", sizeKey = "wide", title = "Untitled") {
  const now = Date.now();
  return { format: FORMAT, title, size: { w: SIZES[sizeKey].w, h: SIZES[sizeKey].h }, theme: deckTheme(themeId), slides: [], created: now };
}

// add appends a slide with a layout and fills its placeholders.
export function addSlide(deck, layout, fill = {}, extra = []) {
  const s = newSlideShell(layout);
  applyLayout(s, deck.theme, layout, deck.size);
  for (const o of s.objects) {
    if (!o.ph || !(o.ph in fill) || !o.text) continue;
    const v = fill[o.ph];
    const list = o.text.paras[0] && o.text.paras[0].list;
    o.text.paras = paras(Array.isArray(v) ? v : [v], list ? { list } : {}).map((p) => {
      if (typeof p.runs !== "undefined" && Array.isArray(v)) {
        const t = p.runs[0] ? p.runs[0].t : "";
        const m = t.match(/^(\s+)/);
        if (m) { p.lvl = Math.min(4, Math.floor(m[1].length / 2)); p.runs[0].t = t.trimStart(); }
      }
      return p;
    });
  }
  if (fill.notes) s.notes = fill.notes;
  for (const x of extra) {
    if (typeof x === "function") x(s, deck);
    else s.objects.push(x);
  }
  deck.slides.push(s);
  return s;
}

const W = (d) => d.size.w, H = (d) => d.size.h;
const M = (d) => Math.round(W(d) * 0.0625);

function body(s) { return s.objects.find((o) => o.ph === "body"); }
function dropBody(s) { s.objects = s.objects.filter((o) => o.ph !== "body"); }

export function fromTemplate(id, themeId, sizeKey = "wide") {
  const t = TEMPLATES.find((x) => x.id === id) || TEMPLATES[0];
  const d = emptyDeck(themeId || t.theme || "white", sizeKey, id === "blank" ? "Untitled" : t.name);
  const by = Math.round(H(d) * 0.3), bh = Math.round(H(d) * 0.6);
  const chartAt = (kind, data, extra = {}) => (s) => {
    dropBody(s);
    const c = makeChart(kind, M(d), by, W(d) - 2 * M(d), bh);
    if (data) c.data = data;
    Object.assign(c, extra);
    s.objects.push(c);
  };
  const tableAt = (rows) => (s) => {
    dropBody(s);
    const tb = makeTable(M(d), by, W(d) - 2 * M(d), Math.min(bh, rows.length * 90), rows.length, rows[0].length);
    tb.cells = rows.map((r) => r.map((v) => ({ paras: [para(String(v))] })));
    s.objects.push(tb);
  };
  switch (t.id) {
    case "blank":
      addSlide(d, "title", { title: "", subtitle: "" });
      break;
    case "pitch":
      d.title = "Pitch deck";
      addSlide(d, "title", { title: "Company name", subtitle: "One line that says what you do and for whom" }, []);
      addSlide(d, "titleContent", { title: "The problem", body: ["Who has the problem, and how often", "What it costs them today", "Why current solutions fall short"] });
      addSlide(d, "titleContent", { title: "Our solution", body: ["What the product does, in plain words", "The moment a customer sees the value", "Why now"] });
      addSlide(d, "bigNumber", { num: "$4.2B", caption: "Serviceable market in our first three regions" });
      addSlide(d, "titleOnly", { title: "Traction" }, [chartAt("column", { cats: ["Jan", "Feb", "Mar", "Apr", "May", "Jun"], series: [{ name: "Monthly revenue (k$)", values: [8, 12, 17, 25, 33, 46] }] }, { legend: "none", labels: true })]);
      addSlide(d, "comparison", { title: "Business model", sub1: "How we charge", body: ["Subscription per team", "Annual plans with a discount"], sub2: "Unit economics", body2: ["Gross margin 78%", "Payback under 9 months"] });
      addSlide(d, "twoContent", { title: "Team", body: ["Founder name — CEO", "  Previously led product at …"], body2: ["Founder name — CTO", "  Built systems used by …"] });
      addSlide(d, "section", { title: "The ask", subtitle: "Raising $1.5M to reach 1,000 paying teams in 18 months" });
      break;
    case "update":
      d.title = "Project update";
      addSlide(d, "title", { title: "Project name", subtitle: "Status update — " + new Date().toLocaleDateString("en", { month: "long", year: "numeric" }) });
      addSlide(d, "titleContent", { title: "Summary", body: ["Overall status: on track", "Budget: 62% spent, 58% complete", "Next milestone: beta release"] }, [(s) => {
        const b = body(s);
        b.w = Math.round(b.w * 0.62);
        const x = b.x + b.w + 40, y = b.y + 10;
        const pill = makeShape("roundRect", x, y, W(d) - M(d) - x, 120, { fill: { type: "solid", color: "a2" } });
        pill.text.paras = [para("On track")];
        pill.text.defaults.size = 30; pill.text.defaults.b = 1;
        s.objects.push(pill);
      }]);
      addSlide(d, "titleOnly", { title: "Milestones" }, [tableAt([["Milestone", "Owner", "Date", "Status"], ["Design complete", "Alex", "Mar 3", "Done"], ["Beta release", "Sam", "Apr 14", "On track"], ["Launch", "Jordan", "Jun 2", "Planned"]])]);
      addSlide(d, "twoContent", { title: "Risks and decisions", body: ["Risk: vendor delay", "  Mitigation: second supplier"], body2: ["Decision needed: scope of v1", "  Options and a recommendation"] });
      addSlide(d, "titleContent", { title: "Next steps", body: ["Finish integration tests", "Run the pilot with two teams", "Review results on the next update"] });
      break;
    case "qbr":
      d.title = "Quarterly business review";
      addSlide(d, "title", { title: "Q3 business review", subtitle: "Team name · Results and plan" });
      addSlide(d, "bigNumber", { num: "+24%", caption: "Revenue growth quarter over quarter" });
      addSlide(d, "titleOnly", { title: "Revenue by month" }, [chartAt("line", { cats: ["Jul", "Aug", "Sep"], series: [{ name: "This year", values: [410, 452, 506] }, { name: "Last year", values: [340, 362, 381] }] })]);
      addSlide(d, "titleOnly", { title: "Key metrics" }, [tableAt([["Metric", "Target", "Actual", "Trend"], ["New customers", "120", "134", "Up"], ["Churn", "2.0%", "1.6%", "Down"], ["NPS", "45", "52", "Up"]])]);
      addSlide(d, "comparison", { title: "Wins and misses", sub1: "Wins", body: ["Closed two enterprise deals", "Shipped self-serve onboarding"], sub2: "Misses", body2: ["Hiring behind plan", "EMEA pipeline below target"] });
      addSlide(d, "titleOnly", { title: "Where revenue comes from" }, [chartAt("donut", { cats: ["Subscriptions", "Services", "Partners"], series: [{ name: "Share", values: [64, 22, 14] }] }, { legend: "r", labels: true })]);
      addSlide(d, "titleContent", { title: "Plan for next quarter", body: ["Grow EMEA pipeline by 40%", "Hire four account executives", "Launch the partner program"] });
      break;
    case "lesson":
      d.title = "Lesson";
      addSlide(d, "title", { title: "Lesson title", subtitle: "Course name · Week 1" });
      addSlide(d, "titleContent", { title: "By the end of this lesson you can", body: ["Explain the main idea in your own words", "Apply it to a simple example", "Spot it in everyday life"] });
      addSlide(d, "section", { title: "Key idea", subtitle: "One sentence to remember" });
      addSlide(d, "twoContent", { title: "Example", body: ["Step 1", "Step 2", "Step 3"], body2: ["What to notice", "  Common mistake", "  How to check your answer"] });
      addSlide(d, "quote", { quote: "“Tell me and I forget, teach me and I may remember, involve me and I learn.”", attrib: "Attributed to Benjamin Franklin" });
      addSlide(d, "titleContent", { title: "Activity (10 minutes)", body: ["Work in pairs", "Solve the three problems on the handout", "Be ready to share one answer"] });
      addSlide(d, "titleContent", { title: "Recap", body: ["Main idea", "Example", "What comes next week"], notes: "Ask two students to summarise the lesson." });
      break;
    case "portfolio":
      d.title = "Portfolio";
      addSlide(d, "title", { title: "Your name", subtitle: "Selected work 2024–2026" });
      addSlide(d, "pictureCaption", { title: "Project one", caption: "What it was, your role and the result. Double-click the picture area to add a photo." });
      addSlide(d, "pictureCaption", { title: "Project two", caption: "Client, brief and what changed because of your work." });
      addSlide(d, "pictureCaption", { title: "Project three", caption: "Process, constraints and outcome." });
      addSlide(d, "titleContent", { title: "Contact", body: ["name@example.com", "example.com", "Available for new projects"] });
      break;
    case "report":
      d.title = "Report";
      addSlide(d, "title", { title: "Report title", subtitle: "Prepared by · Date" });
      addSlide(d, "titleContent", { title: "Executive summary", body: ["The question we set out to answer", "What we found, in one line per finding", "What we recommend"] });
      addSlide(d, "titleOnly", { title: "Finding 1: adoption is growing" }, [chartAt("bar", { cats: ["North", "South", "East", "West"], series: [{ name: "2025", values: [32, 45, 28, 51] }, { name: "2026", values: [41, 52, 39, 60] }] })]);
      addSlide(d, "bigNumber", { num: "3 in 4", caption: "people surveyed would recommend the service" });
      addSlide(d, "titleContent", { title: "Recommendations", body: ["Expand to the East region first", "Fund the support team for growth", "Measure again in six months"] });
      addSlide(d, "titleContent", { title: "Method and sources", body: ["Survey of 1,200 customers, March 2026", "Usage data from the last 12 months"] });
      break;
  }
  return d;
}

// imagesDeck makes one slide per picture ("Import pictures as slides").
export function imageSlide(deck, media, nw, nh) {
  const s = newSlideShell("blank");
  const { w, h } = deck.size;
  const r = Math.min(w / nw, h / nh);
  s.objects.push({ id: newId(), type: "image", media, x: (w - nw * r) / 2, y: (h - nh * r) / 2, w: nw * r, h: nh * r, rot: 0, natural: { w: nw, h: nh } });
  return s;
}

export { makeText };

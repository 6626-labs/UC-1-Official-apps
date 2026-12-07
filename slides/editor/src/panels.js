// Popovers and sheets used by the editor: table, chart, shape, icon and
// emoji pickers, the chart data editor, find and replace, versions, PDF
// printing options and the keyboard shortcuts list.
import { h, icon, popover, closePop, sheet, toast, confirmSheet, kbd, fmtDate, ask } from "./dom.js";
import { SHAPE_GROUPS, SHAPE_NAMES, shapePath } from "./shapes.js";
import { CHART_KINDS, renderChart } from "./chart.js";
import { SLIDE_ICONS, EMOJI } from "./icons.js";
import { api } from "./api.js";
import * as M from "./model.js";
import { deckTheme } from "./themes.js";

export function tablePicker(ed, anchor) {
  const grid = h("div", { class: "tpick", role: "grid", "aria-label": "Table size" });
  const label = h("div", { class: "pop-h" }, "Insert table");
  const cells = [];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    const b = h("button", { type: "button", class: "tc", "aria-label": `${r + 1} by ${c + 1}`, onmouseenter: () => mark(r, c), onfocus: () => mark(r, c), onclick: () => { closePop(); ed.insertTable(r + 1, c + 1); } });
    cells.push([r, c, b]);
    grid.append(b);
  }
  const mark = (r, c) => {
    for (const [rr, cc, b] of cells) b.classList.toggle("on", rr <= r && cc <= c);
    label.textContent = `${r + 1} × ${c + 1} table`;
  };
  popover(anchor, h("div", {}, label, grid));
  mark(2, 2);
}

export function chartPicker(ed, anchor) {
  const th = ed.deck.theme;
  const list = h("div", { class: "cpick" });
  for (const [k, l] of CHART_KINDS) {
    const o = M.makeChart(k, 0, 0, 240, 160);
    if (k === "pie" || k === "donut") o.data.series = [o.data.series[0]];
    o.legend = "none";
    o.grid = false;
    const d = h("div", { class: "cprev" });
    d.innerHTML = renderChart(o, { ...th, colors: { ...th.colors, bg: "#FFFFFF", tx: "#333333", tx2: "#888888" } });
    list.append(h("button", { type: "button", onclick: () => { closePop(); ed.insertChart(k); } }, d, h("span", {}, l)));
  }
  popover(anchor, h("div", {}, h("div", { class: "pop-h" }, "Insert chart"), list), { cls: "wide" });
}

export function shapePicker(ed, anchor) {
  const body = h("div", { class: "spick" });
  const lines = [["line", "Line", "line"], ["arrow", "Arrow", "arrow"], ["double", "Double arrow", "arrow"], ["elbow", "Elbow connector", "chevRight"], ["curved", "Curved connector", "replace"]];
  body.append(h("div", { class: "pop-h" }, "Lines"), h("div", { class: "sgrid" }, lines.map(([k, l, ic]) => h("button", { type: "button", title: l, "aria-label": l, onclick: () => { closePop(); ed.insertLine(k); } }, icon(ic)))));
  for (const [g, list] of SHAPE_GROUPS) {
    body.append(h("div", { class: "pop-h" }, g), h("div", { class: "sgrid" }, list.map((k) => {
      const b = h("button", { type: "button", title: SHAPE_NAMES[k], "aria-label": SHAPE_NAMES[k], onclick: () => { closePop(); ed.insertShape(k); } });
      const w = k.includes("Arrow") && !k.startsWith("up") && !k.startsWith("down") || k === "chevron" || k === "homePlate" || k === "flowChartTerminator" ? 30 : 24;
      b.innerHTML = `<svg viewBox="-2 -2 ${w + 4} 30" width="${w + 4}" height="30" aria-hidden="true"><path d="${shapePath(k, w, k.includes("Callout") ? 18 : 24, { radius: 5 })}" fill="currentColor" fill-opacity=".85"/></svg>`;
      return b;
    })));
  }
  body.append(h("div", { class: "rowbtns" }, h("button", { type: "button", class: "quiet small", onclick: () => iconPicker(ed, anchor) }, "Icons…"), h("button", { type: "button", class: "quiet small", onclick: () => emojiPicker(ed, anchor) }, "Emoji…")));
  popover(anchor, body, { cls: "wide" });
}

export function iconPicker(ed, anchor) {
  const search = h("input", { type: "search", placeholder: "Search icons", "aria-label": "Search icons" });
  const grid = h("div", { class: "igrid" });
  const fill = () => {
    const q = search.value.trim().toLowerCase();
    grid.replaceChildren(...Object.keys(SLIDE_ICONS).filter((k) => !q || k.toLowerCase().includes(q)).map((k) => {
      const b = h("button", { type: "button", title: k, "aria-label": k, onclick: () => { closePop(); ed.insertIcon(k); } });
      b.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${SLIDE_ICONS[k]}</svg>`;
      return b;
    }));
  };
  search.addEventListener("input", fill);
  fill();
  popover(anchor, h("div", {}, h("div", { class: "pop-h" }, "Icons"), search, grid), { cls: "wide" });
}

export function emojiPicker(ed, anchor) {
  const body = h("div", { class: "epick" });
  for (const [g, list] of EMOJI) {
    body.append(h("div", { class: "pop-h" }, g), h("div", { class: "egrid" }, list.split(" ").map((e) => h("button", { type: "button", "aria-label": e, onclick: () => { closePop(); ed.insertEmoji(e); } }, e))));
  }
  popover(anchor, body, { cls: "wide" });
}

// ---- chart data -------------------------------------------------------------------

export function chartData(ed, o) {
  const data = M.clone(o.data);
  const table = h("table", { class: "cdata" });
  const preview = h("div", { class: "cprev big" });
  const draw = () => {
    table.replaceChildren();
    const head = h("tr", {}, h("th", {}, ""), data.series.map((s, si) => h("th", {}, cellInput(s.name, (v) => { s.name = v; redraw(); }, "Series name"),
      h("button", { type: "button", class: "ib sm", title: "Remove series", onclick: () => { if (data.series.length > 1) { data.series.splice(si, 1); draw(); } } }, icon("close")))),
      h("th", {}, h("button", { type: "button", class: "quiet small", onclick: () => { data.series.push({ name: "Series " + (data.series.length + 1), values: data.cats.map(() => 0) }); draw(); } }, "+ Series")));
    table.append(head);
    data.cats.forEach((c, ci) => {
      table.append(h("tr", {}, h("th", {}, cellInput(c, (v) => { data.cats[ci] = v; redraw(); }, "Category"),
        h("button", { type: "button", class: "ib sm", title: "Remove row", onclick: () => { if (data.cats.length > 1) { data.cats.splice(ci, 1); for (const s of data.series) s.values.splice(ci, 1); draw(); } } }, icon("close"))),
      data.series.map((s) => h("td", {}, cellInput(s.values[ci] === undefined ? "" : String(s.values[ci]), (v) => { s.values[ci] = parseFloat(v.replace(/[^\d.eE+-]/g, "")) || 0; redraw(); }, "Value", true)))));
    });
    table.append(h("tr", {}, h("th", {}, h("button", { type: "button", class: "quiet small", onclick: () => { data.cats.push("Item " + (data.cats.length + 1)); for (const s of data.series) s.values.push(0); draw(); } }, "+ Row"))));
    redraw();
  };
  const redraw = () => { preview.innerHTML = renderChart({ ...o, w: 520, h: 300, data }, ed.deck.theme); preview.style.background = ed.deck.theme.colors.bg; };
  const paste = h("textarea", { class: "mono", rows: 3, placeholder: "Or paste rows from a spreadsheet here (tab separated, first row = series names)", "aria-label": "Paste data" });
  paste.addEventListener("change", () => {
    const rows = paste.value.trim().split(/\r?\n/).map((r) => r.split(/\t|;|,(?=\S)/));
    if (rows.length < 2) return;
    const names = rows[0].slice(1);
    data.cats = rows.slice(1).map((r) => r[0]);
    data.series = names.map((n, i) => ({ name: n, values: rows.slice(1).map((r) => parseFloat(r[i + 1]) || 0) }));
    paste.value = "";
    draw();
  });
  draw();
  sheet("Chart data", h("div", { class: "cdwrap" }, h("div", { class: "cdscroll" }, table), preview, paste), [
    { label: "Cancel" },
    { label: "Done", submit: true, action: () => { o.data = data; ed.commit("Edit chart data"); } },
  ], { wide: true });
}

function cellInput(value, onchange, label, numeric = false) {
  const i = h("input", { type: "text", value, "aria-label": label, inputmode: numeric ? "decimal" : undefined, class: numeric ? "numc" : "" });
  i.addEventListener("input", () => onchange(i.value));
  return i;
}

// ---- find and replace ---------------------------------------------------------------

let findBox = null;
export function findReplace(ed) {
  if (findBox) { findBox.querySelector("input").focus(); return; }
  const q = h("input", { type: "search", placeholder: "Find", "aria-label": "Find" });
  const r = h("input", { type: "text", placeholder: "Replace with", "aria-label": "Replace with" });
  const mc = h("input", { type: "checkbox" }), ww = h("input", { type: "checkbox" });
  const count = h("span", { class: "muted small", role: "status" }, "");
  let hits = [], i = -1;
  const run = () => {
    hits = M.findAll(ed.deck, q.value, { matchCase: mc.checked, words: ww.checked });
    i = -1;
    count.textContent = q.value ? (hits.length ? `${hits.length} found` : "Not found") : "";
  };
  const go = (d) => {
    if (!hits.length) run();
    if (!hits.length) return;
    i = (i + d + hits.length) % hits.length;
    const hit = hits[i];
    const si = ed.deck.slides.findIndex((s) => s.id === hit.slide);
    ed.goto(si);
    if (hit.obj) ed.select([hit.obj]);
    count.textContent = `${i + 1} of ${hits.length}${hit.kind === "notes" ? " (in notes)" : ""}`;
  };
  q.addEventListener("input", run);
  q.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(e.shiftKey ? -1 : 1); } if (e.key === "Escape") close(); });
  mc.addEventListener("change", run);
  ww.addEventListener("change", run);
  const close = () => { findBox.remove(); findBox = null; ed.canvas.wrap.focus(); };
  findBox = h("div", { class: "findbar", role: "search" },
    q, ib2("chevLeft", "Previous (Shift+Enter)", () => go(-1)), ib2("chevRight", "Next (Enter)", () => go(1)), count,
    r,
    h("button", { type: "button", class: "quiet small", onclick: () => {
      if (i < 0 || !hits[i]) return go(1);
      const hit = hits[i];
      if (hit.kind === "notes") return go(1);
      const s = ed.deck.slides.find((x) => x.id === hit.slide);
      const o = M.findObject(s, hit.obj).obj;
      const ps = hit.kind === "cell" ? o.cells[hit.cell[0]][hit.cell[1]].paras : o.text.paras;
      M.replaceInPara(ps[hit.para], hit.start, hit.end, r.value);
      ed.commit("Replace", { slides: [s.id] });
      run();
      go(1);
    } }, "Replace"),
    h("button", { type: "button", class: "quiet small", onclick: () => {
      if (!q.value) return;
      const n = M.replaceAll(ed.deck, q.value, r.value, { matchCase: mc.checked, words: ww.checked });
      ed.commit("Replace all", { all: true });
      notesSync(ed);
      run();
      toast(n ? `Replaced ${n}.` : "Nothing to replace.");
    } }, "All"),
    h("label", { class: "inline small" }, mc, "Match case"), h("label", { class: "inline small" }, ww, "Whole words"),
    ib2("close", "Close (Esc)", close),
  );
  ed.center.prepend(findBox);
  q.focus();
}

function notesSync(ed) { ed.notes.value = ed.slide().notes || ""; }

function ib2(ic, title, fn) {
  return h("button", { type: "button", class: "ib", title: kbd(title), "aria-label": title, onclick: fn }, icon(ic));
}

// ---- versions -------------------------------------------------------------------------

export async function versions(ed) {
  await ed.save();
  const list = h("ul", { class: "vlist" }, h("li", { class: "muted" }, "Loading…"));
  const load = async () => {
    try {
      const vs = (await api.versions(ed.id)).slice().reverse();
      list.replaceChildren(...(vs.length ? vs.map((v) => h("li", {},
        h("div", {}, h("b", {}, v.name || "Automatic snapshot"), h("span", { class: "muted small" }, `${fmtDate(v.created)} · ${v.slides} slide${v.slides === 1 ? "" : "s"}`)),
        h("div", { class: "rowbtns" },
          h("button", { type: "button", class: "quiet small", onclick: async () => {
            if (!(await confirmSheet("Restore this version?", "The deck goes back to this version. What you have now is kept as an automatic snapshot, so you can come back to it.", "Restore"))) return;
            try {
              await api.restoreVersion(ed.id, v.id);
              ed.saveState = "saved";
              location.reload();
            } catch (e) { toast(e.message, "bad"); }
          } }, "Restore"),
          v.name ? h("button", { type: "button", class: "ib sm", title: "Delete version", onclick: async () => { await api.deleteVersion(ed.id, v.id); load(); } }, icon("trash")) : "",
        ))) : [h("li", { class: "muted" }, "No versions yet. Slides keeps a snapshot every 10 minutes of editing; you can also save one by name.")]));
    } catch (e) { list.replaceChildren(h("li", { class: "err" }, e.message)); }
  };
  load();
  sheet("Versions", h("div", {}, h("p", { class: "muted small" }, "Versions are kept on this UC-1: the last 20 automatic snapshots and up to 30 named ones."),
    h("div", { class: "rowbtns" }, h("button", { type: "button", onclick: async () => {
      const name = await ask("Save a version", "Name", "Version " + new Date().toLocaleDateString(), "Save");
      if (!name) return;
      await ed.save();
      try { await api.newVersion(ed.id, name); load(); toast("Version saved on this UC-1."); } catch (e) { toast(e.message, "bad"); }
    } }, "Save a version…")), list), [{ label: "Close" }]);
}

// ---- printing (PDF) -----------------------------------------------------------------------

export function printSheet(ed) {
  let mode = "slides", skip = true, numbers = false;
  const radio = (v, label, desc) => h("label", { class: "choice" }, h("input", { type: "radio", name: "pmode", value: v, checked: v === mode, onchange: () => { mode = v; } }), h("span", {}, h("b", {}, label), h("span", { class: "muted small" }, desc)));
  sheet("Export PDF", h("div", {},
    h("p", { class: "muted small" }, "Slides opens the print dialog with a page per slide. Choose Save as PDF there."),
    radio("slides", "Slides", "One slide per page"),
    radio("notes", "Notes pages", "Each slide with its speaker notes"),
    radio("h3", "Handouts, 3 per page", "With lines for notes"),
    radio("h6", "Handouts, 6 per page", "Small slides, two columns"),
    h("label", { class: "tog" }, h("input", { type: "checkbox", checked: skip, onchange: (e) => { skip = e.target.checked; } }), h("span", {}, "Leave out skipped slides")),
    h("label", { class: "tog" }, h("input", { type: "checkbox", checked: numbers, onchange: (e) => { numbers = e.target.checked; } }), h("span", {}, "Slide numbers")),
  ), [
    { label: "Cancel" },
    { label: "Print…", submit: true, action: async () => { const { printDeck } = await import("./print.js"); setTimeout(() => printDeck(ed.deck, ed.media, { mode, skip, numbers }), 50); } },
  ]);
}

export function shortcuts() {
  const rows = [
    ["Mod+Z / Shift+Mod+Z", "Undo / redo"], ["Mod+C, Mod+X, Mod+V", "Copy, cut, paste (also between decks)"], ["Mod+D", "Duplicate"],
    ["Delete", "Delete selection"], ["Arrows (Shift)", "Nudge 1 pt (10 pt)"], ["Shift while dragging", "Keep proportions, straight lines, 15° steps"],
    ["Alt while dragging", "Copy as you drag"], ["Enter", "Edit text of the selection"], ["Esc", "Stop editing, clear selection"], ["Tab", "Select next object"],
    ["Mod+B, Mod+I, Mod+U", "Bold, italic, underline"], ["Mod+G / Shift+Mod+G", "Group / ungroup"], ["Mod+L", "Lock or unlock"],
    ["Shift+Mod+N", "New slide"], ["Mod+F", "Find and replace"], ["Mod+= / Mod+- / Mod+0", "Zoom in / out / fit"], ["Alt+Mod+P", "Play"],
    ["During the show", "→ Space PageDown next · ← PageUp previous · B black · W white · number+Enter jump · Esc end"],
  ];
  sheet("Keyboard shortcuts", h("table", { class: "keys" }, rows.map(([k, d]) => h("tr", {}, h("td", {}, h("kbd", {}, kbd(k))), h("td", {}, d)))), [{ label: "Done", cls: "" }]);
}

export { deckTheme };

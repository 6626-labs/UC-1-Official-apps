// The Format inspector on the right, like Pages: Style, Text, Layout and
// Arrange tabs. Controls are built once and updated from the selection.
import { CellSelection, addRowBefore, addRowAfter, addColumnBefore, addColumnAfter, deleteRow, deleteColumn, deleteTable, mergeCells, splitCell, toggleHeaderRow, toggleHeaderColumn, setCellAttr } from "prosemirror-tables";
import { NodeSelection } from "prosemirror-state";
import { h, segmented, tip } from "./ui.js";
import { icon } from "./icons.js";
import * as C from "./commands.js";
import { setListStart, toggleList } from "./lists.js";
import { STYLES, STYLE_ORDER, FONTS, fontStack, PAGE_SIZES, TEXT_COLORS, HIGHLIGHTS, SHADES } from "./model.js";
import { colorPopover, styleCSS, SIZES } from "./toolbar.js";

function row(label, ...kids) {
  return h("div.ins-row", h("span.ins-l", label), h("div.ins-c", kids));
}
function numInput(label, opts, onchange) {
  const input = h("input.num", { type: "number", step: opts.step || 1, min: opts.min, max: opts.max, "aria-label": label });
  input.addEventListener("change", () => { const v = parseFloat(input.value); if (Number.isFinite(v)) onchange(v); });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); input.dispatchEvent(new Event("change")); } });
  return input;
}
function setVal(input, v) {
  if (document.activeElement !== input) input.value = v == null ? "" : String(Math.round(v * 100) / 100);
}

export function buildInspector(ed) {
  const root = ed.inspectorEl;
  let tab = "text";
  const tabs = segmented([
    { value: "style", label: "Style" }, { value: "text", label: "Text" }, { value: "layout", label: "Layout" }, { value: "arrange", label: "Arrange" },
  ], tab, (v) => show(v), "Inspector sections");
  const panes = {};
  const body = h("div.ins-body");
  const close = h("button.tb.ins-close", { type: "button", onclick: () => ed.toggleInspector(false) });
  close.innerHTML = icon("close");
  tip(close, "Hide inspector");
  root.append(h("div.ins-head", h("span.ins-title", "Format"), close), h("div.ins-tabs", tabs), body);

  // ---- Style ----
  const styleList = h("div.style-list", { role: "listbox", "aria-label": "Paragraph styles" });
  const styleBtns = {};
  for (const s of STYLE_ORDER) {
    const b = h("button.style-item", { type: "button", role: "option", onmousedown: (e) => e.preventDefault(), onclick: () => ed.run(C.setStyle(s)) }, h("span", { style: styleCSS(s, ed.env) }, STYLES[s].name));
    styleBtns[s] = b;
    styleList.append(b);
  }
  panes.style = h("div.ins-pane",
    h("h3", "Paragraph style"), styleList,
    h("div.ins-actions", h("button.quiet", { type: "button", onclick: () => ed.run(C.clearFormatting) }, "Clear formatting")),
    h("p.ins-hint", "Headings build the outline, the table of contents and the navigation pane in Word."));

  // ---- Text ----
  const fontSel = h("select", { "aria-label": "Font", onchange: (e) => ed.run(C.setMark("font", { family: e.target.value })) }, Object.keys(FONTS).map((f) => h("option", { value: f, style: `font-family:${fontStack(f)}` }, f)));
  const sizeIn = numInput("Size", { min: 4, max: 400, step: 0.5 }, (v) => ed.run(C.setMark("size", { size: v })));
  const sizeList = h("datalist#ins-sizes", SIZES.map((s) => h("option", { value: s })));
  sizeIn.setAttribute("list", "ins-sizes");
  const markBtn = (name, ic, label) => {
    const b = h("button.tb", { type: "button", onmousedown: (e) => e.preventDefault(), onclick: () => ed.run(C.toggle(name)) });
    b.innerHTML = icon(ic);
    tip(b, label);
    return b;
  };
  const mb = { strong: markBtn("strong", "bold", "Bold"), em: markBtn("em", "italic", "Italic"), underline: markBtn("underline", "underline", "Underline"), strike: markBtn("strike", "strike", "Strikethrough"), sup: markBtn("sup", "sup", "Superscript"), sub: markBtn("sub", "sub", "Subscript") };
  const colorBtn = h("button.swatch-btn", { type: "button", onclick: () => colorPopover(colorBtn, TEXT_COLORS, ed.activeState.color, (c) => ed.run(C.setMark("color", c ? { color: c } : null)), "Automatic") }, "Text colour");
  const hlBtn = h("button.swatch-btn", { type: "button", onclick: () => colorPopover(hlBtn, HIGHLIGHTS, ed.activeState.highlight, (c) => ed.run(C.setMark("highlight", c ? { color: c } : null)), "No highlight", false) }, "Highlight");
  const align = segmented([
    { value: "left", label: "Left", icon: "alignLeft" }, { value: "center", label: "Center", icon: "alignCenter" },
    { value: "right", label: "Right", icon: "alignRight" }, { value: "justify", label: "Justify", icon: "alignJustify" },
  ], "left", (v) => ed.run(C.setAlign(v)), "Alignment");
  const lineSel = h("select", { "aria-label": "Line spacing", onchange: (e) => ed.run(C.setParaAttrs({ line: e.target.value === "" ? null : +e.target.value })) },
    h("option", { value: "" }, "Style default"), [1, 1.15, 1.3, 1.5, 2, 2.5, 3].map((v) => h("option", { value: v }, v === 1 ? "Single" : v === 2 ? "Double" : String(v))));
  const beforeIn = numInput("Space before", { min: 0, max: 200 }, (v) => ed.run(C.setParaAttrs({ before: v })));
  const afterIn = numInput("Space after", { min: 0, max: 200 }, (v) => ed.run(C.setParaAttrs({ after: v })));
  const indentIn = numInput("Left indent", { min: 0, max: 400, step: 6 }, (v) => ed.run(C.setParaAttrs({ indent: v })));
  const firstIn = numInput("First line", { min: -200, max: 200, step: 6 }, (v) => ed.run(C.setParaAttrs({ first: v })));
  const listSel = h("select", { "aria-label": "List", onchange: (e) => {
    const v = e.target.value;
    const cur = ed.activeState.list;
    if (!v && cur) ed.run(toggleList(cur)); else if (v) ed.run(toggleList(v));
  } }, h("option", { value: "" }, "None"), h("option", { value: "bullet" }, "Bullets"), h("option", { value: "number" }, "Numbers"), h("option", { value: "check" }, "Checklist"));
  const startIn = numInput("Start at", { min: 0, max: 9999 }, (v) => ed.run(setListStart(v)));
  const numRow = h("div.ins-sub",
    row("Numbering", h("div.btnrow",
      h("button.quiet.small-btn", { type: "button", onclick: () => ed.run(setListStart(1)) }, "Restart"),
      h("button.quiet.small-btn", { type: "button", onclick: () => ed.run(setListStart(-1)) }, "Continue"))),
    row("Start at", startIn));
  panes.text = h("div.ins-pane",
    h("h3", "Font"),
    row("Font", fontSel), row("Size (pt)", sizeIn, sizeList),
    h("div.btnrow.marks", Object.values(mb)),
    h("div.btnrow", colorBtn, hlBtn),
    h("h3", "Paragraph"),
    row("Alignment", align),
    row("Line spacing", lineSel),
    row("Before (pt)", beforeIn), row("After (pt)", afterIn),
    row("Indent (pt)", indentIn), row("First line (pt)", firstIn),
    h("h3", "List"),
    row("Type", listSel), numRow);

  // ---- Layout (document setup) ----
  const sizeSel = h("select", { "aria-label": "Page size", onchange: (e) => ed.setPageSetup({ size: e.target.value }) }, Object.entries(PAGE_SIZES).map(([k, v]) => h("option", { value: k }, v.name)), h("option", { value: "custom", disabled: true }, "Custom"));
  const orient = segmented([{ value: "portrait", label: "Portrait" }, { value: "landscape", label: "Landscape" }], "portrait", (v) => ed.setPageSetup({ orientation: v }), "Orientation");
  const margin = (k) => numInput(k, { min: 0, max: 3, step: 0.05 }, (v) => ed.setPageSetup({ margins: { [k]: Math.max(0, Math.min(3, v)) * 72 } }));
  const margins = { top: margin("top"), bottom: margin("bottom"), left: margin("left"), right: margin("right") };
  const zoneInputs = (label, getZone) => {
    const ins = {};
    const wrap = h("div.zone");
    for (const part of ["left", "center", "right"]) {
      ins[part] = h("input", { type: "text", placeholder: part[0].toUpperCase() + part.slice(1), "aria-label": `${label} ${part}`, maxlength: 200 });
      ins[part].addEventListener("input", () => { getZone()[part] = ins[part].value; ed.layer.key = ""; ed.onLayout(ed.layoutInfo); ed.markDirty(); });
      ins[part].addEventListener("focus", () => { lastZone = ins[part]; });
      wrap.append(ins[part]);
    }
    return { wrap, ins, getZone };
  };
  let lastZone = null;
  const head = zoneInputs("Header", () => ed.env.header);
  const foot = zoneInputs("Footer", () => ed.env.footer);
  const fhead = zoneInputs("First page header", () => ed.env.firstPage.header);
  const ffoot = zoneInputs("First page footer", () => ed.env.firstPage.footer);
  const token = (t, label) => h("button.quiet.small-btn", { type: "button", onmousedown: (e) => e.preventDefault(), onclick: () => {
    const input = lastZone || foot.ins.center;
    const s = input.selectionStart ?? input.value.length;
    input.value = input.value.slice(0, s) + t + input.value.slice(input.selectionEnd ?? s);
    input.dispatchEvent(new Event("input"));
    input.focus();
  } }, label);
  const diffFirst = h("input", { type: "checkbox", onchange: (e) => { ed.env.firstPage.different = e.target.checked; firstBox.hidden = !e.target.checked; ed.layer.key = ""; ed.onLayout(ed.layoutInfo); ed.markDirty(); } });
  const firstBox = h("div.ins-sub", h("span.ins-l", "First page header"), fhead.wrap, h("span.ins-l", "First page footer"), ffoot.wrap);
  const fontDoc = h("select", { "aria-label": "Document font", onchange: (e) => ed.setEnv({ font: e.target.value }) }, Object.keys(FONTS).map((f) => h("option", { value: f }, f)));
  const sizeDoc = numInput("Document font size", { min: 6, max: 72, step: 0.5 }, (v) => ed.setEnv({ fontSize: v }));
  const smart = h("input", { type: "checkbox", onchange: (e) => { ed.env.settings.smartQuotes = e.target.checked; ed.markDirty(); } });
  const spell = h("input", { type: "checkbox", onchange: (e) => { ed.env.settings.spellcheck = e.target.checked; ed.view.setProps({}); ed.markDirty(); } });
  const pageMode = h("input", { type: "checkbox", onchange: (e) => ed.setMode(e.target.checked ? "flow" : "page") });
  panes.layout = h("div.ins-pane",
    h("h3", "Page"),
    row("Size", sizeSel), row("Orientation", orient),
    h("span.ins-l.block", "Margins (inches)"),
    h("div.margins", ["top", "bottom", "left", "right"].map((k) => h("label.mini", k[0].toUpperCase() + k.slice(1), margins[k]))),
    h("h3", "Header and footer"),
    h("span.ins-l", "Header"), head.wrap,
    h("span.ins-l", "Footer"), foot.wrap,
    h("div.btnrow.tokens", token("{page}", "Page number"), token("{pages}", "Page count"), token("{title}", "Title"), token("{date}", "Date")),
    h("label.inline", diffFirst, "Different first page"), firstBox,
    h("h3", "Body text"),
    row("Font", fontDoc), row("Size (pt)", sizeDoc),
    h("h3", "Editing"),
    h("label.inline", smart, "Smart quotes and dashes"),
    h("label.inline", spell, "Check spelling (by the browser)"),
    h("label.inline", pageMode, "Focus mode: no pages, full width"));

  // ---- Arrange (pictures, tables) ----
  const arrange = h("div.ins-pane");
  panes.arrange = arrange;
  let arrangeKey = "";
  const renderArrange = (a) => {
    const sel = ed.view.state.selection;
    const key = a.image ? "img" + a.image.attrs.align + a.image.attrs.width + a.image.attrs.alt : a.inTable ? "table" + (sel instanceof CellSelection) : "none";
    if (key === arrangeKey && document.activeElement && arrange.contains(document.activeElement)) return;
    arrangeKey = key;
    arrange.replaceChildren();
    if (a.image) {
      const img = a.image;
      const pos = sel.from;
      const set = (patch) => {
        const tr = ed.view.state.tr.setNodeMarkup(pos, null, { ...img.attrs, ...patch });
        ed.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
      };
      const wIn = numInput("Width", { min: 16, max: 2000 }, (v) => set({ width: Math.round(v), height: img.attrs.width && img.attrs.height ? Math.round(v * img.attrs.height / img.attrs.width) : null }));
      setVal(wIn, img.attrs.width);
      const alt = h("input", { type: "text", value: img.attrs.alt || "", "aria-label": "Description", maxlength: 300, onchange: (e) => set({ alt: e.target.value }) });
      arrange.append(
        h("h3", "Picture"),
        row("Position", segmented([
          { value: "inline", label: "In line with text" }, { value: "left", label: "Left, wrap" }, { value: "center", label: "Centered" }, { value: "right", label: "Right, wrap" },
        ], img.attrs.align || "inline", (v) => set({ align: v }), "Position")),
        row("Width (px)", wIn),
        h("div.btnrow", [25, 50, 75, 100].map((p) => h("button.quiet.small-btn", { type: "button", onclick: () => {
          const g = ed.geometry().box;
          const w = Math.round((g.w - g.left - g.right) * p / 100);
          set({ width: w, height: img.attrs.width && img.attrs.height ? Math.round(w * img.attrs.height / img.attrs.width) : null });
        } }, p + "%"))),
        row("Description", alt),
        h("p.ins-hint", "The description is read by screen readers and kept in exports."),
        h("div.ins-actions", h("button.danger", { type: "button", onclick: () => ed.run((s, d) => { d(s.tr.deleteSelection()); return true; }) }, "Delete picture")));
      return;
    }
    if (a.inTable) {
      const t = (label, ic, cmd) => {
        const b = h("button.quiet.tbl-btn", { type: "button", onmousedown: (e) => e.preventDefault(), onclick: () => ed.run(cmd) });
        b.innerHTML = (ic ? icon(ic) : "") + `<span></span>`;
        b.lastChild.textContent = label;
        return b;
      };
      const shadeBtn = h("button.swatch-btn", { type: "button", onclick: () => colorPopover(shadeBtn, SHADES, null, (c) => ed.run(setCellAttr("background", c)), "No shading") }, "Cell shading");
      arrange.append(
        h("h3", "Table"),
        h("div.tbl-grid",
          t("Row above", "rowAdd", addRowBefore), t("Row below", "rowAdd", addRowAfter),
          t("Column left", "colAdd", addColumnBefore), t("Column right", "colAdd", addColumnAfter),
          t("Delete row", "minus", deleteRow), t("Delete column", "minus", deleteColumn),
          t("Merge cells", "merge", mergeCells), t("Split cell", "split", splitCell),
          t("Header row", null, toggleHeaderRow), t("Header column", null, toggleHeaderColumn)),
        h("div.btnrow", shadeBtn),
        h("p.ins-hint", "Drag a column border to resize it. Select several cells by dragging across them, then merge."),
        h("div.ins-actions", h("button.danger", { type: "button", onclick: () => ed.run(deleteTable) }, "Delete table")));
      return;
    }
    arrange.append(h("p.ins-empty", "Select a picture or click in a table to arrange it."));
  };

  for (const k of Object.keys(panes)) { panes[k].hidden = true; body.append(panes[k]); }

  function show(t) {
    tab = t;
    tabs.set(t);
    for (const k of Object.keys(panes)) panes[k].hidden = k !== t;
    update(ed.activeState);
  }

  function update(a) {
    if (!a || !ed.inspOpen) return;
    if (tab === "style") {
      for (const [s, b] of Object.entries(styleBtns)) { b.classList.toggle("on", a.style === s); b.setAttribute("aria-selected", a.style === s ? "true" : "false"); }
    } else if (tab === "text") {
      if (document.activeElement !== fontSel) {
        if (![...fontSel.options].some((o) => o.value === a.font)) fontSel.append(h("option", { value: a.font }, a.font));
        fontSel.value = a.font;
      }
      setVal(sizeIn, a.size);
      for (const [k, b] of Object.entries(mb)) b.classList.toggle("on", !!a[k]);
      colorBtn.style.setProperty("--swatch", a.color || "var(--text)");
      hlBtn.style.setProperty("--swatch", a.highlight || "transparent");
      align.set(a.align);
      if (document.activeElement !== lineSel) lineSel.value = ed.view.state.selection.$from.parent.attrs.line == null ? "" : String(a.line);
      setVal(beforeIn, a.before); setVal(afterIn, a.after); setVal(indentIn, a.indent); setVal(firstIn, a.first);
      listSel.value = a.list || "";
      numRow.hidden = a.list !== "number";
      setVal(startIn, a.start != null && a.start >= 0 ? a.start : null);
    } else if (tab === "layout") {
      const env = ed.env;
      sizeSel.value = env.page.size;
      orient.set(env.page.orientation);
      for (const k of Object.keys(margins)) setVal(margins[k], env.page.margins[k] / 72);
      for (const [z, src] of [[head, env.header], [foot, env.footer], [fhead, env.firstPage.header], [ffoot, env.firstPage.footer]]) {
        for (const p of ["left", "center", "right"]) if (document.activeElement !== z.ins[p]) z.ins[p].value = src[p] || "";
      }
      diffFirst.checked = !!env.firstPage.different;
      firstBox.hidden = !env.firstPage.different;
      fontDoc.value = env.font;
      setVal(sizeDoc, env.fontSize);
      smart.checked = env.settings.smartQuotes !== false;
      spell.checked = env.settings.spellcheck !== false;
      pageMode.checked = ed.mode === "flow";
    } else if (tab === "arrange") {
      renderArrange(a);
    }
  }

  let autoTab = true;
  ed.on((a, docChanged, layout) => {
    if (layout) return;
    // Jump to Arrange when a picture or table is selected, like Pages.
    if (autoTab && a && (a.image || (a.inTable && ed.view.state.selection instanceof CellSelection)) && tab !== "arrange") show("arrange");
    else update(a);
  });
  show(tab);
  return { show, update };
}

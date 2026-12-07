// The editor's top toolbar: grouped icon buttons, style, font and size
// pickers, colour swatches and the Insert and Share menus.
import { undo, redo, undoDepth, redoDepth } from "prosemirror-history";
import { h, tool, tip, menu, popover, closePop, keyLabel, toast, iconEl } from "./ui.js";
import { icon } from "./icons.js";
import * as C from "./commands.js";
import { toggleList, changeLevel } from "./lists.js";
import { STYLES, STYLE_ORDER, FONTS, fontStack, TEXT_COLORS, HIGHLIGHTS } from "./model.js";
import { linkDialog, specialChars, emojiPicker, tablePicker } from "./dialogs.js";
import { openFind } from "./findbar.js";
import { exportAs } from "./exporter.js";

export const SIZES = [8, 9, 10, 10.5, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 36, 48, 60, 72];

export function colorPopover(anchor, colors, current, onPick, autoLabel, custom = true) {
  const grid = h("div.swatches", { role: "listbox" });
  for (const c of colors) {
    const b = h("button.sw", { type: "button", style: `background:${c}`, "aria-label": c, onclick: () => { closePop(); onPick(c); } });
    if (current && current.toLowerCase() === c) b.classList.add("on");
    grid.append(b);
  }
  const body = h("div.color-pop",
    h("button.quiet.wide", { type: "button", onclick: () => { closePop(); onPick(null); } }, autoLabel),
    grid,
    custom ? h("label.inline.small", "Custom ", h("input", { type: "color", value: current || "#000000", onchange: (e) => { closePop(); onPick(e.target.value); } })) : null);
  return popover(anchor, body);
}

export function buildToolbar(ed) {
  const bar = ed.toolbarEl;
  const run = (cmd) => () => ed.run(cmd);
  const els = {};
  const group = (...kids) => h("div.tb-group", kids);

  els.side = tool("sidebar", "Show outline and comments", () => ed.toggleSidebar());
  els.back = h("button.tb.tb-back", { type: "button", onclick: () => ed.hooks.onBack() });
  els.back.innerHTML = icon("back") + '<span class="tb-text">Documents</span>';
  tip(els.back, "Back to all documents");
  els.title = h("button.doc-title", { type: "button", onclick: () => editTitle() });
  tip(els.title, "Rename document");

  const editTitle = () => {
    const input = h("input.doc-title-in", { type: "text", value: ed.meta.title, maxlength: 120, "aria-label": "Document name" });
    els.title.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      input.replaceWith(els.title);
      if (save && input.value.trim() && input.value.trim() !== ed.meta.title) ed.rename(input.value);
      ed.view.focus();
    };
    input.onkeydown = (e) => { if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); };
    input.onblur = () => finish(true);
  };

  els.undo = tool("undo", "Undo", run(undo), { key: "Mod-z" });
  els.redo = tool("redo", "Redo", run(redo), { key: "Mod-Shift-z" });

  els.style = h("button.tb.pick.pick-style", { type: "button", onmousedown: (e) => e.preventDefault(), onclick: () => {
    menu(els.style, STYLE_ORDER.map((s) => ({
      label: STYLES[s].name,
      checked: ed.activeState && ed.activeState.style === s,
      style: styleCSS(s, ed.env),
      key: { body: "Mod-Alt-0", h1: "Mod-Alt-1", h2: "Mod-Alt-2", h3: "Mod-Alt-3", h4: "Mod-Alt-4" }[s],
      run: () => ed.run(C.setStyle(s)),
    })));
  } });
  tip(els.style, "Paragraph style");

  els.font = h("button.tb.pick.pick-font", { type: "button", onmousedown: (e) => e.preventDefault(), onclick: () => {
    menu(els.font, Object.keys(FONTS).map((f) => ({ label: f, style: `font-family:${fontStack(f)}`, checked: ed.activeState && ed.activeState.font === f, run: () => ed.run(C.setMark("font", { family: f })) })));
  } });
  tip(els.font, "Font");

  els.size = h("input.tb-size", { type: "text", inputmode: "decimal", "aria-label": "Font size", onkeydown: (e) => {
    if (e.key === "Enter") { e.preventDefault(); applySize(); ed.view.focus(); }
    if (e.key === "Escape") { ed.view.focus(); }
  }, onchange: () => applySize() });
  const applySize = () => {
    const v = parseFloat(els.size.value);
    if (v >= 4 && v <= 400) ed.run(C.setMark("size", { size: Math.round(v * 2) / 2 }));
  };
  els.sizeMenu = h("button.tb.tb-caret", { type: "button", "aria-label": "Font sizes", onmousedown: (e) => e.preventDefault(), onclick: () => {
    menu(els.size, SIZES.map((s) => ({ label: String(s), checked: ed.activeState && +ed.activeState.size === s, run: () => ed.run(C.setMark("size", { size: s })) })));
  } });
  els.sizeMenu.innerHTML = icon("chevronDown");
  tip(els.size, "Font size");

  els.bold = tool("bold", "Bold", run(C.toggle("strong")), { key: "Mod-b" });
  els.italic = tool("italic", "Italic", run(C.toggle("em")), { key: "Mod-i" });
  els.underline = tool("underline", "Underline", run(C.toggle("underline")), { key: "Mod-u" });
  els.strike = tool("strike", "Strikethrough", run(C.toggle("strike")), { key: "Mod-Shift-x" });
  els.color = tool("color", "Text colour", () => colorPopover(els.color, TEXT_COLORS, ed.activeState.color, (c) => ed.run(C.setMark("color", c ? { color: c } : null)), "Automatic"));
  els.highlight = tool("highlight", "Highlight", () => colorPopover(els.highlight, HIGHLIGHTS, ed.activeState.highlight, (c) => ed.run(C.setMark("highlight", c ? { color: c } : null)), "No highlight", false));

  const alignIcons = { left: "alignLeft", center: "alignCenter", right: "alignRight", justify: "alignJustify" };
  els.align = tool("alignLeft", "Alignment", () => {
    menu(els.align, [
      { label: "Left", icon: "alignLeft", key: "Mod-Shift-l", checked: ed.activeState.align === "left", run: () => ed.run(C.setAlign("left")) },
      { label: "Center", icon: "alignCenter", key: "Mod-Shift-e", checked: ed.activeState.align === "center", run: () => ed.run(C.setAlign("center")) },
      { label: "Right", icon: "alignRight", key: "Mod-Shift-r", checked: ed.activeState.align === "right", run: () => ed.run(C.setAlign("right")) },
      { label: "Justify", icon: "alignJustify", key: "Mod-Shift-j", checked: ed.activeState.align === "justify", run: () => ed.run(C.setAlign("justify")) },
    ]);
  }, { caret: true });

  els.bullets = tool("bullets", "Bulleted list", run(toggleList("bullet")), { key: "Mod-Shift-8" });
  els.numbers = tool("numbers", "Numbered list", run(toggleList("number")), { key: "Mod-Shift-7" });
  els.check = tool("checklist", "Checklist", run(toggleList("check")), { key: "Mod-Shift-9" });
  els.outdent = tool("outdent", "Decrease indent", run(changeLevel(-1)), { key: "Mod-[" });
  els.indent = tool("indent", "Increase indent", run(changeLevel(1)), { key: "Mod-]" });
  els.painter = tool("painter", "Format painter: copy this style to other text", () => ed.armPainter(), { key: "Mod-Alt-c" });
  els.clear = tool("clear", "Clear formatting", run(C.clearFormatting), { key: "Mod-\\" });

  els.table = tool("table", "Table", () => tablePicker(ed, els.table));
  els.image = tool("image", "Picture", () => pickImage(ed));
  els.link = tool("link", "Link", () => linkDialog(ed), { key: "Mod-k" });
  els.comment = tool("comment", "Comment", () => ed.addComment(), { key: "Mod-Alt-m" });
  els.insert = tool("plus", "Insert", () => insertMenu(ed, els.insert), { caret: true });

  els.status = h("span.save-dot", { role: "status", "aria-live": "polite" });
  els.track = tool("track", "Track changes", () => ed.setTrack(!ed.env.settings.track), { key: "Mod-Shift-t" });
  els.find = tool("search", "Find and replace", () => openFind(ed), { key: "Mod-f" });
  els.share = tool("share", "Export, print and versions", () => shareMenu(ed, els.share));
  els.insp = tool("inspector", "Format inspector", () => ed.toggleInspector());

  const left = h("div.tb-left", els.side, els.back, els.title);
  const mid = h("div.tb-mid",
    group(els.undo, els.redo),
    group(els.style),
    group(els.font, h("div.size-box", els.size, els.sizeMenu)),
    group(els.bold, els.italic, els.underline, els.strike, els.color, els.highlight),
    group(els.align, els.bullets, els.numbers, els.check, els.outdent, els.indent),
    group(els.painter, els.clear),
    group(els.table, els.image, els.link, els.comment, els.insert));
  const right = h("div.tb-right", els.status, els.track, els.find, els.share, els.insp);
  bar.append(left, mid, right);

  const update = (a) => {
    a = a || ed.activeState;
    els.title.textContent = ed.meta.title || "Untitled";
    document.title = `${ed.meta.title || "Untitled"} — Docs`;
    els.side.classList.toggle("on", !!ed.sideOpen);
    els.insp.classList.toggle("on", !!ed.inspOpen);
    els.track.classList.toggle("on", !!ed.env.settings.track);
    els.painter.classList.toggle("on", !!(ed.painter && ed.painterOnce));
    if (!a) return;
    els.undo.disabled = undoDepth(ed.view.state) === 0;
    els.redo.disabled = redoDepth(ed.view.state) === 0;
    for (const [k, el] of [["strong", els.bold], ["em", els.italic], ["underline", els.underline], ["strike", els.strike]]) {
      el.classList.toggle("on", a[k]);
      el.setAttribute("aria-pressed", a[k] ? "true" : "false");
    }
    els.style.textContent = (STYLES[a.style] || STYLES.body).name;
    els.style.append(iconEl("chevronDown", "caret"));
    els.font.textContent = a.font;
    els.font.style.fontFamily = fontStack(a.font);
    els.font.append(iconEl("chevronDown", "caret"));
    if (document.activeElement !== els.size) els.size.value = String(a.size);
    els.color.style.setProperty("--swatch", a.color || "currentColor");
    els.highlight.style.setProperty("--swatch", a.highlight || "transparent");
    els.align.querySelector("svg").outerHTML = icon(alignIcons[a.align] || "alignLeft");
    els.bullets.classList.toggle("on", a.list === "bullet");
    els.numbers.classList.toggle("on", a.list === "number");
    els.check.classList.toggle("on", a.list === "check");
    els.link.classList.toggle("on", a.link);
  };
  ed.on((a) => update(a));
  update();
  return { update, els };
}

export function styleCSS(s, env) {
  const st = STYLES[s];
  const css = [];
  css.push(`font-size:${Math.min(20, Math.max(12, (st.size || env.fontSize) * 0.9))}px`);
  if (st.bold) css.push("font-weight:600");
  if (st.italic) css.push("font-style:italic");
  if (st.font) css.push(`font-family:${fontStack(st.font)}`);
  if (st.color) css.push("opacity:.75");
  return css.join(";");
}

export function pickImage(ed) {
  const input = h("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp,image/svg+xml", multiple: true, style: "display:none" });
  input.onchange = () => { ed.insertImages(input.files); input.remove(); };
  document.body.append(input);
  input.click();
}

function insertMenu(ed, anchor) {
  const today = new Date();
  menu(anchor, [
    { label: "Table…", icon: "table", run: () => tablePicker(ed, anchor) },
    { label: "Picture…", icon: "image", run: () => pickImage(ed) },
    { label: "Link…", icon: "link", key: "Mod-k", run: () => linkDialog(ed) },
    { label: "Comment", icon: "comment", key: "Mod-Alt-m", run: () => ed.addComment() },
    { label: "Footnote", icon: "footnote", key: "Mod-Alt-f", run: () => ed.insertFootnote() },
    "-",
    { label: "Page break", icon: "pageBreak", key: "Mod-Enter", run: () => ed.run(C.insertPageBreak) },
    { label: "Horizontal line", icon: "hr", run: () => ed.run(C.insertRule) },
    { label: "Table of contents", icon: "toc", run: () => ed.insertToc() },
    "-",
    { label: "Date", icon: "calendar", sub: [
      { label: today.toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" }), run: () => ed.run(C.insertText(today.toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" }))) },
      { label: today.toLocaleDateString(), run: () => ed.run(C.insertText(today.toLocaleDateString())) },
      { label: today.toISOString().slice(0, 10), run: () => ed.run(C.insertText(today.toISOString().slice(0, 10))) },
      { label: today.toLocaleDateString([], { weekday: "long", year: "numeric", month: "long", day: "numeric" }), run: () => ed.run(C.insertText(today.toLocaleDateString([], { weekday: "long", year: "numeric", month: "long", day: "numeric" }))) },
    ] },
    { label: "Special character…", icon: "omega", run: () => specialChars(ed, anchor) },
    { label: "Emoji…", icon: "emoji", run: () => emojiPicker(ed, anchor) },
  ]);
}

function shareMenu(ed, anchor) {
  menu(anchor, [
    { header: "Export a copy" },
    { label: "Word document (.docx)", icon: "doc", run: () => exportAs(ed, "docx") },
    { label: "PDF…", icon: "print", run: () => { toast("Choose “Save as PDF” as the printer."); ed.print(); } },
    { label: "Markdown (.md)", icon: "text", run: () => exportAs(ed, "md") },
    { label: "Web page (.html)", icon: "text", run: () => exportAs(ed, "html") },
    { label: "Plain text (.txt)", icon: "text", run: () => exportAs(ed, "txt") },
    "-",
    { label: "Print…", icon: "print", key: "Mod-p", run: () => ed.print() },
    { label: "Versions…", icon: "versions", run: () => ed.showVersions() },
    "-",
    { label: "Document setup", icon: "inspector", run: () => ed.openInspector("layout") },
    { label: "Keyboard shortcuts", key: "Mod-/", run: () => import("./dialogs.js").then((m) => m.shortcutsSheet()) },
  ]);
}

export { keyLabel };

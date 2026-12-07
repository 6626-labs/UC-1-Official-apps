// Popovers and sheets used by the editor: links, footnotes, tables,
// special characters, emoji, versions, shortcuts, and the status bar.
import { NodeSelection } from "prosemirror-state";
import { DOMSerializer, Node as PMNode } from "prosemirror-model";
import { h, popover, closePop, sheet, toast, tip, relTime, keyLabel, confirmSheet, promptSheet, segmented, menu } from "./ui.js";
import { icon } from "./icons.js";
import * as C from "./commands.js";
import { schema } from "./schema.js";
import { api } from "./api.js";
import { countWords, SHORTCUTS } from "./editor.js";
import { normalize } from "./model.js";

function selectionAnchor(ed) {
  try {
    const c = ed.view.coordsAtPos(ed.view.state.selection.from);
    return { x: c.left, y: c.bottom + 4 };
  } catch {
    return ed.toolbar.els.link;
  }
}

export function linkDialog(ed) {
  const st = ed.view.state;
  const r = C.linkRange(st);
  const text = r.from !== r.to ? st.doc.textBetween(r.from, r.to, " ") : "";
  const url = h("input", { type: "text", value: r.href || "", placeholder: "https://example.com or name@example.com", "aria-label": "Address" });
  const label = h("input", { type: "text", value: text, placeholder: "Text to show", "aria-label": "Text" });
  const apply = () => { ed.run(C.setLink(url.value, label.value)); closePop(); };
  url.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); apply(); } });
  label.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); apply(); } });
  popover(selectionAnchor(ed), h("div.link-pop",
    h("label", "Link to", url), h("label", "Text", label),
    h("div.pop-actions",
      r.href ? h("button.quiet.danger-text", { type: "button", onclick: () => { ed.run(C.removeLink); closePop(); } }, "Remove link") : null,
      h("button", { type: "button", onclick: apply }, r.href ? "Update" : "Add link"))));
  setTimeout(() => url.focus(), 0);
}

// openLinkBubble shows the address of the link at the caret, with Open,
// Edit and Remove.
let bubble = null;
export function openLinkBubble(ed) {
  if (bubble) { bubble.remove(); bubble = null; }
  const st = ed.view.state;
  if (!st.selection.empty || !ed.view.hasFocus()) return;
  const r = C.linkRange(st);
  if (!r.href) return;
  let c;
  try { c = ed.view.coordsAtPos(r.from); } catch { return; }
  const a = h("a.lb-url", { href: r.href, target: "_blank", rel: "noopener noreferrer" }, r.href.replace(/^mailto:/, ""));
  bubble = h("div.link-bubble", a,
    h("button.quiet.small-btn", { type: "button", onmousedown: (e) => e.preventDefault(), onclick: () => linkDialog(ed) }, "Edit"),
    h("button.quiet.small-btn", { type: "button", onmousedown: (e) => e.preventDefault(), onclick: () => ed.run(C.removeLink) }, "Remove"));
  document.body.append(bubble);
  const br = bubble.getBoundingClientRect();
  bubble.style.left = Math.max(8, Math.min(innerWidth - br.width - 8, c.left)) + "px";
  bubble.style.top = (c.bottom + 6 + br.height > innerHeight ? c.top - br.height - 6 : c.bottom + 6) + "px";
}

export function footnoteDialog(ed, pos, anchor) {
  const node = ed.view.state.doc.nodeAt(pos);
  if (!node || node.type.name !== "footnote") return;
  const ta = h("textarea", { rows: 4, "aria-label": "Footnote text", placeholder: "Footnote text", maxlength: 4000 }, node.attrs.text);
  ta.value = node.attrs.text;
  const save = () => {
    const n = ed.view.state.doc.nodeAt(pos);
    if (n && n.type.name === "footnote" && n.attrs.text !== ta.value) ed.view.dispatch(ed.view.state.tr.setNodeMarkup(pos, null, { text: ta.value }));
  };
  ta.addEventListener("keydown", (e) => { if ((e.key === "Enter" && (e.metaKey || e.ctrlKey)) || e.key === "Escape") { e.preventDefault(); closePop(); ed.view.focus(); } });
  popover(anchor && anchor.getBoundingClientRect ? anchor : selectionAnchor(ed), h("div.fn-pop",
    h("h3", "Footnote"), ta,
    h("div.pop-actions",
      h("button.quiet.danger-text", { type: "button", onclick: () => { const n = ed.view.state.doc.nodeAt(pos); if (n) ed.view.dispatch(ed.view.state.tr.delete(pos, pos + n.nodeSize)); closePop(); } }, "Delete"),
      h("button", { type: "button", onclick: () => { closePop(); ed.view.focus(); } }, "Done"))), { onclose: save });
  setTimeout(() => ta.focus(), 0);
}

export function tablePicker(ed, anchor) {
  const R = 10, Cn = 10;
  const label = h("div.tp-label", "Insert table");
  const grid = h("div.tp-grid", { style: `grid-template-columns:repeat(${Cn}, 18px)` });
  const cells = [];
  let rr = 3, cc = 3;
  const hl = (r, c) => { cells.forEach((el) => el.classList.toggle("on", +el.dataset.r < r && +el.dataset.c < c)); label.textContent = `${c} × ${r}`; };
  for (let r = 0; r < R; r++) for (let c = 0; c < Cn; c++) {
    const el = h("button.tp-cell", { type: "button", "data-r": r, "data-c": c, "aria-label": `${c + 1} by ${r + 1}`,
      onmouseenter: () => hl(r + 1, c + 1), onfocus: () => hl(r + 1, c + 1),
      onclick: () => { closePop(); insertTable(ed, r + 1, c + 1); } });
    cells.push(el);
    grid.append(el);
  }
  popover(anchor, h("div.tp", grid, label, h("label.inline.small", h("input", { type: "checkbox", checked: true, id: "tp-head" }), "Header row")));
  hl(rr, cc);
}

export function insertTable(ed, rows, cols) {
  const headRow = document.getElementById("tp-head") ? document.getElementById("tp-head").checked : true;
  const N = schema.nodes;
  const g = ed.geometry().box;
  const colW = Math.floor((g.w - g.left - g.right - 2) / cols);
  const mk = (header) => Array.from({ length: cols }, () => (header ? N.table_header : N.table_cell).create({ colwidth: [colW] }, N.paragraph.create({ style: "body", after: 0 })));
  const rowsArr = Array.from({ length: rows }, (_, i) => N.table_row.create(null, mk(headRow && i === 0)));
  ed.run(C.insertBlock(N.table.create(null, rowsArr)));
}

const SPECIAL = "© ® ™ § ¶ † ‡ • · … – — ‘ ’ “ ” « » ‹ › ° ± × ÷ ≈ ≠ ≤ ≥ ∞ √ ∑ π µ Ω α β γ δ ε λ σ φ € £ ¥ ¢ ₹ ½ ⅓ ¼ ¾ ² ³ ¹ ← → ↑ ↓ ↔ ⇒ ✓ ✗ ★ ☆ ♥ ♦ ♣ ♠ ☐ ☑ ¿ ¡ ß æ œ ø å é è ê ë ñ ç ü".split(" ");
export function specialChars(ed, anchor) {
  const grid = h("div.char-grid", SPECIAL.map((ch) => h("button.char", { type: "button", onclick: () => { closePop(); ed.run(C.insertText(ch)); } }, ch)));
  popover(anchor, h("div.char-pop", h("h3", "Special characters"), grid));
}

const EMOJI = {
  Smileys: "😀 😃 😄 😁 😆 😅 😂 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😎 🤓 🧐 🤔 🤨 😐 😶 🙄 😏 😬 😌 😴 😷 🤒 🤯 🥳 😕 😟 😮 😲 😳 🥺 😢 😭 😱 😤 😡",
  People: "👍 👎 👌 ✌️ 🤞 👏 🙌 🙏 💪 👋 🤝 ✍️ 👀 🧠 👤 👥 🧑‍💻 🧑‍🏫 🧑‍⚖️ 🧑‍🔬",
  Objects: "📄 📝 📌 📎 📁 📅 📈 📉 📊 💡 🔍 🔒 🔑 ⏰ 📞 💻 🖨️ 📷 🎓 💼 🏠 ✈️ 🚗 ☕ 🍕 🎉 🎁 🏆",
  Symbols: "✅ ❌ ⚠️ ❓ ❗ 💯 ⭐ 🔥 ❤️ 💙 💚 💛 🧡 💜 ➡️ ⬅️ ⬆️ ⬇️ 🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪",
};
export function emojiPicker(ed, anchor) {
  const body = h("div.char-pop.emoji-pop");
  for (const [cat, list] of Object.entries(EMOJI)) {
    body.append(h("h3", cat), h("div.char-grid", list.split(" ").map((e) => h("button.char.emoji", { type: "button", onclick: () => { closePop(); ed.run(C.insertText(e)); } }, e))));
  }
  popover(anchor, body);
}

export function shortcutsSheet() {
  const groups = {};
  for (const s of SHORTCUTS) (groups[s.group] = groups[s.group] || []).push(s);
  const body = h("div.shortcuts", Object.entries(groups).map(([g, list]) => h("section", h("h3", g), h("dl", list.map((s) => [h("dt", s.label), h("dd", h("kbd", keyLabel(s.k)))])))),
    h("section", h("h3", "Typing shortcuts"), h("dl",
      [["# + space", "Heading 1 (## for 2…)"], ["- or * + space", "Bulleted list"], ["1. + space", "Numbered list"], ["[ ] + space", "Checklist"], ["> + space", "Quote"], ["**text**", "Bold"], ["*text*", "Italic"], ["`text`", "Code"], ["---", "Horizontal line"], ["Tab / ⇧Tab", "List level in lists, next cell in tables"]]
        .map(([k, v]) => [h("dt", v), h("dd", h("kbd", k))]))));
  sheet("Keyboard shortcuts", body, [{ label: "Done", submit: true }], { wide: true });
}

// ---- versions ------------------------------------------------------------------
export async function versionsSheet(ed) {
  await ed.flush();
  let list = [];
  const listEl = h("div.ver-list", { role: "listbox", "aria-label": "Versions" });
  const preview = h("div.ver-preview", h("p.side-empty", "Choose a version to see it."));
  let chosen = null;
  const restoreBtn = h("button", { type: "button", disabled: true, onclick: async () => {
    if (!chosen) return;
    if (!(await confirmSheet("Restore this version?", "The current document is kept as a version first, so you can come back to it.", "Restore"))) return;
    try {
      const m = await api.restoreVersion(ed.meta.id, chosen.id);
      const res = await api.read(ed.meta.id);
      s.close();
      await ed.replaceContent(res.doc, m);
      toast("Version restored.");
    } catch (err) { toast(err.message, { bad: true }); }
  } }, "Restore");
  const delBtn = h("button.quiet.danger-text", { type: "button", disabled: true, onclick: async () => {
    if (!chosen) return;
    try { await api.deleteVersion(ed.meta.id, chosen.id); chosen = null; await load(); } catch (err) { toast(err.message, { bad: true }); }
  } }, "Delete");
  const load = async () => {
    try { list = (await api.versions(ed.meta.id)).versions; } catch (err) { toast(err.message, { bad: true }); }
    listEl.replaceChildren(...(list.length ? list.map((v) => {
      const b = h("button.ver-item", { type: "button", role: "option", onclick: () => pick(v, b) },
        h("strong", v.name || (v.auto ? "Automatic" : "Version")), h("span", new Date(v.time).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })));
      return b;
    }) : [h("p.side-empty", "No versions yet. Docs keeps one automatically every ten minutes of editing; save one now to mark a milestone.")]));
    restoreBtn.disabled = delBtn.disabled = !chosen;
  };
  const pick = async (v, b) => {
    chosen = v;
    listEl.querySelectorAll(".on").forEach((x) => x.classList.remove("on"));
    b.classList.add("on");
    restoreBtn.disabled = delBtn.disabled = false;
    try {
      const env = normalize(await api.readVersion(ed.meta.id, v.id));
      const doc = PMNode.fromJSON(schema, env.content);
      const frag = DOMSerializer.fromSchema(schema).serializeFragment(doc.content);
      frag.querySelectorAll("img").forEach((img) => { img.src = ed.resolveSrc(img.getAttribute("src")); });
      preview.replaceChildren(h("div.pm.ver-doc", frag));
    } catch (err) { preview.replaceChildren(h("p.err", "This version could not be shown.")); }
  };
  const saveNow = h("button.quiet", { type: "button", onclick: async () => {
    const name = await promptSheet("Save a version", "Name", "Version " + new Date().toLocaleDateString(), "Save");
    if (name == null) return;
    try { await ed.flush(); await api.saveVersion(ed.meta.id, name); await load(); toast("Version saved on this UC-1."); } catch (err) { toast(err.message, { bad: true }); }
  } }, "Save version…");
  const s = sheet("Versions", h("div.ver", h("div.ver-side", saveNow, listEl), preview), [
    { label: "Close", quiet: true, left: true },
  ], { wide: true });
  s.el.querySelector(".sheet-actions").append(delBtn, restoreBtn);
  await load();
}

// ---- status bar -----------------------------------------------------------------
export function buildStatusBar(ed) {
  const el = ed.statusEl;
  const words = h("button.st-btn", { type: "button", onclick: () => statsPopover(ed, words) });
  tip(words, "Word count and statistics");
  const page = h("span.st-page");
  const save = h("span.st-save", { role: "status", "aria-live": "polite" });
  const zoomOut = h("button.tb", { type: "button", onclick: () => ed.setZoom((ed.zoomFactor || 1) - 0.1), "aria-label": "Zoom out" });
  zoomOut.innerHTML = icon("minus");
  const zoomIn = h("button.tb", { type: "button", onclick: () => ed.setZoom((ed.zoomFactor || 1) + 0.1), "aria-label": "Zoom in" });
  zoomIn.innerHTML = icon("plus");
  const zoomLbl = h("button.st-btn.zoom-lbl", { type: "button", onclick: () => menu(zoomLbl, [
    { label: "Fit width", checked: ed.zoom === "fit", run: () => ed.setZoom("fit") },
    "-",
    ...[50, 75, 100, 125, 150, 200].map((z) => ({ label: z + "%", checked: ed.zoom !== "fit" && Math.round(ed.zoomFactor * 100) === z, run: () => ed.setZoom(z / 100) })),
  ]) });
  tip(zoomLbl, "Zoom");
  const mode = segmented([{ value: "page", label: "Page view", icon: "pages" }, { value: "flow", label: "Focus mode", icon: "focus" }], ed.mode, (v) => ed.setMode(v), "View");
  el.append(words, page, h("span.st-spacer"), save, h("div.st-zoom", zoomOut, zoomLbl, zoomIn), mode);

  let countTimer = null;
  const recount = () => {
    const d = ed.view.state.doc;
    const sel = ed.view.state.selection;
    const n = countWords(d.textBetween(0, d.content.size, "\n", " "));
    if (!sel.empty) {
      const s = countWords(d.textBetween(sel.from, sel.to, "\n", " "));
      words.textContent = `${s.toLocaleString()} of ${n.toLocaleString()} words`;
    } else words.textContent = `${n.toLocaleString()} ${n === 1 ? "word" : "words"}`;
  };
  const update = () => {
    const pages = ed.layoutInfo.pages || 1;
    page.textContent = ed.mode === "flow" ? "" : `Page ${Math.min(ed.currentPage(), pages)} of ${pages}`;
    zoomLbl.textContent = Math.round((ed.zoomFactor || 1) * 100) + "%";
    mode.set(ed.mode);
    const st = ed.saveState;
    save.className = "st-save " + st;
    save.innerHTML = st === "saved" ? icon("cloudCheck") + "<span>Saved on this UC-1</span>" : st === "saving" ? "<span>Saving…</span>" : st === "dirty" ? "<span>Edited</span>" : icon("warning") + "<span></span>";
    if (st === "error" || st === "conflict") save.lastChild.textContent = ed.saveMsg || "Not saved";
    const dot = ed.toolbar && ed.toolbar.els.status;
    if (dot) { dot.className = "save-dot " + st; dot.title = st === "saved" ? "Saved on this UC-1" : st === "error" ? ed.saveMsg : ""; }
  };
  ed.on((a, docChanged) => {
    clearTimeout(countTimer);
    countTimer = setTimeout(recount, docChanged ? 500 : 60);
    update();
  });
  recount();
  return { update, onScroll: () => {} };
}

function statsPopover(ed, anchor) {
  const d = ed.view.state.doc;
  const text = d.textBetween(0, d.content.size, "\n", " ");
  const w = countWords(text);
  let paras = 0;
  d.descendants((n) => { if (n.isTextblock) { if (n.textContent.trim()) paras++; return false; } return true; });
  const chars = text.replace(/\n/g, "").length;
  const noSpace = text.replace(/\s/g, "").length;
  const mins = Math.max(1, Math.round(w / 230));
  const row = (k, v) => [h("dt", k), h("dd", v)];
  popover(anchor, h("div.stats-pop", h("h3", "Statistics"), h("dl",
    row("Words", w.toLocaleString()), row("Characters", chars.toLocaleString()), row("Characters without spaces", noSpace.toLocaleString()),
    row("Paragraphs", paras.toLocaleString()), row("Pages", String(ed.layoutInfo.pages || 1)), row("Reading time", w ? `About ${mins} min` : "—"))));
}

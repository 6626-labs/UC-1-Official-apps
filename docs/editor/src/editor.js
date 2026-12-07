// The editor screen: one ProseMirror view laid out as pages, with the
// toolbar, the outline/comments sidebar, the Format inspector, the status
// bar and autosave to the UC-1.
import { EditorState, TextSelection, NodeSelection, Plugin } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { Node as PMNode, DOMParser as PMDOMParser, Slice } from "prosemirror-model";
import { history, undo, redo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { baseKeymap, chainCommands, selectAll } from "prosemirror-commands";
import { undoInputRule } from "prosemirror-inputrules";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import { columnResizing, tableEditing, goToNextCell } from "prosemirror-tables";
import { schema } from "./schema.js";
import { normalize, pageBox, pageKey as envPageKey, STYLES, fontStack, LINE_CSS, LIST_STEP } from "./model.js";
import { listPlugin, listTab, exitEmptyItem, backspaceItem, toggleList, changeLevel } from "./lists.js";
import * as C from "./commands.js";
import { pagePlugin, Paginator, PageLayer, pageKey } from "./pagination.js";
import { findPlugin } from "./find.js";
import { autoformat } from "./autoformat.js";
import { track } from "./track.js";
import { ImageView, TocView, FootnoteView } from "./nodeviews.js";
import { api } from "./api.js";
import { h, toast, sheet, isMac } from "./ui.js";
import { buildToolbar } from "./toolbar.js";
import { buildInspector } from "./inspector.js";
import { buildSidebar } from "./sidebar.js";
import { openFind } from "./findbar.js";
import { linkDialog, footnoteDialog, shortcutsSheet, versionsSheet, buildStatusBar, openLinkBubble } from "./dialogs.js";

export const SHORTCUTS = [];

function key(k, label, cmd, group) {
  if (label) SHORTCUTS.push({ k, label, group });
  return [k, cmd];
}

export class Editor {
  constructor(root, meta, env, user, hooks) {
    this.root = root;
    this.meta = meta;
    this.env = normalize(env);
    this.user = user || "owner";
    this.hooks = hooks;
    this.zoom = "fit";
    this.mode = "page";
    this.printing = false;
    this.dirty = false;
    this.saving = false;
    this.saveState = "saved";
    this.painter = null;
    this.listeners = new Set();
    this.layoutInfo = { pages: 1, footnotes: [[]], headingPages: new Map() };
    this.build();
  }

  // ---- layout ------------------------------------------------------------------
  build() {
    const r = this.root;
    r.replaceChildren();
    this.toolbarEl = h("header.ed-toolbar", { role: "toolbar", "aria-label": "Formatting" });
    this.sidebarEl = h("aside.ed-side", { "aria-label": "Outline and comments" });
    this.inspectorEl = h("aside.ed-insp", { "aria-label": "Format inspector" });
    this.canvas = h("div.canvas", { tabindex: "-1" });
    this.zoomer = h("div.zoomer");
    this.stack = h("div.stack");
    this.bg = h("div.pg-bg", { "aria-hidden": "true" });
    this.fg = h("div.pg-fg", { "aria-hidden": "true" });
    this.rail = h("div.cmt-rail");
    this.measure = h("div.pg-measure", { "aria-hidden": "true" });
    this.pmMount = h("div.pm");
    this.stack.append(this.bg, this.pmMount, this.fg, this.rail, this.measure);
    this.zoomer.append(this.stack);
    this.canvas.append(this.zoomer);
    this.findSlot = h("div.find-slot");
    this.statusEl = h("footer.ed-status");
    this.styleEl = h("style");
    this.paperStyle = h("style");
    const main = h("div.ed-main", this.findSlot, this.canvas, this.statusEl);
    this.body = h("div.ed-body", this.sidebarEl, main, this.inspectorEl);
    r.append(h("div.editor", this.toolbarEl, this.body), this.styleEl, this.paperStyle);
    this.sideOpen = innerWidth > 1100 && localGet("docs.side") === "1";
    this.inspOpen = innerWidth > 900 && localGet("docs.insp") !== "0";
    this.applyPanels();

    const doc = this.parseContent(this.env.content);
    this.view = new EditorView({ mount: this.pmMount }, {
      state: this.makeState(doc),
      dispatchTransaction: (tr) => this.dispatch(tr),
      nodeViews: {
        image: (node, view, getPos) => new ImageView(node, view, getPos, (src) => this.resolveSrc(src), () => this.paginator && this.paginator.schedule(true)),
        toc: (node, view, getPos, decos) => new TocView(node, view, getPos, (pos) => this.updateToc(pos), (i) => this.jumpToHeading(i), decos),
        footnote: (node, view, getPos) => new FootnoteView(node, view, getPos, (pos, el) => footnoteDialog(this, pos, el)),
      },
      attributes: () => ({ spellcheck: this.env.settings.spellcheck === false ? "false" : "true", "aria-label": "Document", class: "pm-doc" }),
      handlePaste: (view, e) => this.handlePaste(e),
      handleDrop: (view, e, slice, moved) => this.handleDrop(e, moved),
      transformPastedHTML: (html) => html.replace(/<img\b[^>]*\bsrc\s*=\s*["']?https?:[^>]*>/gi, ""),
      clipboardTextSerializer: (slice) => slice.content.textBetween(0, slice.content.size, "\n\n", (n) => (n.type.name === "hard_break" ? "\n" : "")),
      handleKeyDown: (view, e) => this.handleKey(e),
      handleClickOn: (view, pos, node, nodePos, e) => {
        if ((e.metaKey || e.ctrlKey) && e.target.closest && e.target.closest("a[href]")) {
          window.open(e.target.closest("a[href]").getAttribute("href"), "_blank", "noopener,noreferrer");
          return true;
        }
        return false;
      },
    });
    this.pm = this.view.dom;
    this.pm.addEventListener("mouseup", () => this.afterPointer());
    this.pm.addEventListener("contextmenu", (e) => this.hooks.contextMenu && this.hooks.contextMenu(this, e));
    this.layer = new PageLayer(this.stack, this.bg, this.fg);
    this.paginator = new Paginator(this.view, {
      geometry: () => this.geometry(),
      onLayout: (info) => this.onLayout(info),
      measureBox: this.measure,
    });
    this.toolbar = buildToolbar(this);
    this.inspector = buildInspector(this);
    this.sidebar = buildSidebar(this);
    this.status = buildStatusBar(this);
    this.applyPage();
    this.layer.render(this.layoutInfo, this.geometry(), this.env, { title: this.meta.title });
    this.updateCommentStyles();
    this.canvas.addEventListener("scroll", () => this.status.onScroll(), { passive: true });
    // On narrow screens the panels float over the page; touching the page closes them.
    this.canvas.addEventListener("pointerdown", () => {
      if (innerWidth > 800) return;
      if (this.sideOpen) this.toggleSidebar(false);
      if (this.inspOpen) this.toggleInspector(false);
    });
    this.fg.addEventListener("dblclick", () => this.openInspector("layout"));
    this.ro = new ResizeObserver(() => { if (this.zoom === "fit") this.applyZoom(); });
    this.ro.observe(this.canvas);
    document.fonts && document.fonts.ready.then(() => this.paginator.schedule(true));
    this.onBeforeUnload = (e) => { if (this.dirty) { e.preventDefault(); e.returnValue = ""; } };
    addEventListener("beforeunload", this.onBeforeUnload);
    this.onBeforePrint = () => this.enterPrint();
    this.onAfterPrint = () => this.leavePrint();
    addEventListener("beforeprint", this.onBeforePrint);
    addEventListener("afterprint", this.onAfterPrint);
    this.paginator.schedule(true);
    this.refresh();
    this.fixImages();
    setTimeout(() => this.view.focus(), 50);
  }

  parseContent(json) {
    try {
      const d = PMNode.fromJSON(schema, json);
      d.check();
      return d;
    } catch (err) {
      console.warn("document repair", err);
      return repairDoc(json);
    }
  }

  makeState(doc) {
    const mod = (k) => k;
    const keys = Object.fromEntries([
      key("Mod-z", "Undo", undo, "Edit"),
      key("Mod-Shift-z", "Redo", redo, "Edit"),
      key("Mod-y", null, redo),
      key("Backspace", null, chainCommands(undoInputRule, backspaceItem)),
      key("Mod-b", "Bold", C.toggle("strong"), "Text"),
      key("Mod-i", "Italic", C.toggle("em"), "Text"),
      key("Mod-u", "Underline", C.toggle("underline"), "Text"),
      key("Mod-Shift-x", "Strikethrough", C.toggle("strike"), "Text"),
      key("Mod-.", "Superscript", C.toggle("sup"), "Text"),
      key("Mod-,", "Subscript", C.toggle("sub"), "Text"),
      key("Mod-\\", "Clear formatting", C.clearFormatting, "Text"),
      key("Mod-Shift-.", "Bigger text", (s, d) => C.changeFontSize(1, this.env)(s, d), "Text"),
      key("Mod-Shift-,", "Smaller text", (s, d) => C.changeFontSize(-1, this.env)(s, d), "Text"),
      key("Mod-Alt-c", "Copy style", () => { this.painter = C.copyStyle(this.view.state); toast("Style copied. Select text and press " + (isMac ? "⌥⌘V" : "Ctrl+Alt+V") + "."); return true; }, "Text"),
      key("Mod-Alt-v", "Paste style", (s, d) => C.pasteStyle(this.painter)(s, d), "Text"),
      key("Mod-Alt-0", "Body", C.setStyle("body"), "Paragraph"),
      key("Mod-Alt-1", "Heading 1", C.setStyle("h1"), "Paragraph"),
      key("Mod-Alt-2", "Heading 2", C.setStyle("h2"), "Paragraph"),
      key("Mod-Alt-3", "Heading 3", C.setStyle("h3"), "Paragraph"),
      key("Mod-Alt-4", "Heading 4", C.setStyle("h4"), "Paragraph"),
      key("Mod-Shift-l", "Align left", C.setAlign("left"), "Paragraph"),
      key("Mod-Shift-e", "Center", C.setAlign("center"), "Paragraph"),
      key("Mod-Shift-r", "Align right", C.setAlign("right"), "Paragraph"),
      key("Mod-Shift-j", "Justify", C.setAlign("justify"), "Paragraph"),
      key("Mod-Shift-8", "Bulleted list", toggleList("bullet"), "Paragraph"),
      key("Mod-Shift-7", "Numbered list", toggleList("number"), "Paragraph"),
      key("Mod-Shift-9", "Checklist", toggleList("check"), "Paragraph"),
      key("Mod-]", "Increase indent", changeLevel(1), "Paragraph"),
      key("Mod-[", "Decrease indent", changeLevel(-1), "Paragraph"),
      key("Mod-Enter", "Page break", C.insertPageBreak, "Insert"),
      key("Shift-Enter", "Line break", C.hardBreak, "Insert"),
      key("Mod-k", "Link", () => { linkDialog(this); return true; }, "Insert"),
      key("Mod-Alt-m", "Comment", () => { this.addComment(); return true; }, "Insert"),
      key("Mod-Alt-f", "Footnote", () => { this.insertFootnote(); return true; }, "Insert"),
      key("Mod-f", "Find and replace", () => { openFind(this); return true; }, "Document"),
      key("Mod-s", "Save now", () => { this.save(true); return true; }, "Document"),
      key("Mod-p", "Print or export PDF", () => { this.print(); return true; }, "Document"),
      key("Mod-Shift-t", "Track changes", () => { this.setTrack(!this.env.settings.track); return true; }, "Document"),
      key("Mod-/", "Keyboard shortcuts", () => { shortcutsSheet(); return true; }, "Document"),
      key("Tab", null, chainCommands(goToNextCell(1), listTab(1), (s, d) => { d && d(s.tr.insertText("\t")); return true; })),
      key("Shift-Tab", null, chainCommands(goToNextCell(-1), listTab(-1), () => true)),
      key("Enter", null, chainCommands(exitEmptyItem, C.splitPara)),
      key("Mod-a", null, selectAll),
    ].map(([k, c]) => [mod(k), c]));
    return EditorState.create({
      doc,
      plugins: [
        autoformat(() => this.env.settings),
        keymap(keys),
        keymap(baseKeymap),
        history({ depth: 300, newGroupDelay: 600 }),
        listPlugin(),
        pagePlugin(),
        findPlugin(),
        columnResizing({ cellMinWidth: 36 }),
        tableEditing(),
        dropCursor({ color: "var(--accent)", width: 2 }),
        gapCursor(),
        new Plugin({ props: { handleDOMEvents: { focus: () => { this.root.classList.add("focused"); return false; } } } }),
      ],
    });
  }

  dispatch(tr) {
    if (this.env.settings.track && tr.docChanged) tr = track(tr, this.view.state, this.user);
    const prev = this.view.state;
    const state = prev.apply(tr);
    this.view.updateState(state);
    if (tr.docChanged) {
      this.markDirty();
      if (!tr.getMeta(pageKey)) this.paginator.schedule();
      if (tr.getMeta("paste") || tr.getMeta("uiEvent") === "paste" || tr.getMeta("uiEvent") === "drop") setTimeout(() => this.fixImages(), 0);
    }
    if (tr.docChanged || !prev.selection.eq(state.selection) || tr.storedMarksSet) this.refresh(tr.docChanged);
  }

  run(cmd) {
    const ok = cmd(this.view.state, (tr) => this.view.dispatch(tr), this.view);
    this.view.focus();
    return ok;
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  // refresh updates the toolbar, inspector and status bar once per frame.
  refresh(docChanged) {
    if (docChanged) this.docTouched = true;
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      if (this.view.isDestroyed) return;
      const a = C.active(this.view.state, this.env);
      this.activeState = a;
      for (const fn of this.listeners) fn(a, this.docTouched);
      this.docTouched = false;
      openLinkBubble(this);
    });
  }

  // ---- page view ------------------------------------------------------------------
  geometry() {
    return { box: pageBox(this.env), gap: this.printing ? 0 : 28, flow: this.mode === "flow" && !this.printing };
  }

  applyPage() {
    const g = this.geometry();
    const { box } = g;
    const s = this.stack.style;
    this.stack.classList.toggle("flow", g.flow);
    s.setProperty("--pw", box.w + "px");
    s.setProperty("--ph", box.h + "px");
    s.setProperty("--mt", box.top + "px");
    s.setProperty("--mr", box.right + "px");
    s.setProperty("--mb", box.bottom + "px");
    s.setProperty("--ml", box.left + "px");
    s.setProperty("--doc-font", fontStack(this.env.font));
    s.setProperty("--doc-size", this.env.fontSize + "pt");
    this.paperStyle.textContent = paperCSS();
    this.applyZoom();
    this.paginator.schedule(true);
  }

  applyZoom() {
    const g = this.geometry();
    let z = this.zoom === "fit" ? Math.max(0.3, Math.min(2, (this.canvas.clientWidth - (innerWidth < 800 ? 16 : 64)) / (g.flow ? 820 : g.box.w))) : this.zoom;
    if (this.zoom === "fit" && z > (g.flow ? 1 : 1.25)) z = g.flow ? 1 : 1.25;
    if (this.printing) z = 1;
    this.zoomFactor = z;
    this.zoomer.style.zoom = z;
    this.status && this.status.update();
  }

  setZoom(z) {
    this.zoom = z === "fit" ? "fit" : Math.max(0.5, Math.min(2, z));
    this.applyZoom();
  }

  setMode(mode) {
    this.mode = mode;
    this.root.classList.toggle("focus-mode", mode === "flow");
    this.applyPage();
    this.refresh();
  }

  onLayout(info) {
    this.layoutInfo = info;
    this.layer.render(info, this.geometry(), this.env, { title: this.meta.title });
    this.renderRail();
    this.status && this.status.update();
    for (const fn of this.listeners) fn(this.activeState || C.active(this.view.state, this.env), false, true);
  }

  // Comment markers in the page's right margin.
  renderRail() {
    const g = this.geometry();
    if (g.flow || this.printing) { this.rail.replaceChildren(); return; }
    const pr = this.pm.getBoundingClientRect();
    const scale = pr.width / g.box.w || 1;
    const seen = new Set();
    const items = [];
    this.view.state.doc.descendants((n, pos) => {
      if (!n.isInline) return true;
      for (const m of n.marks) {
        if (m.type.name !== "comment" || seen.has(m.attrs.id)) continue;
        seen.add(m.attrs.id);
        const c = this.env.comments[m.attrs.id];
        if (!c || c.resolved) continue;
        try {
          const co = this.view.coordsAtPos(pos, 1);
          items.push({ id: m.attrs.id, y: (co.top - pr.top) / scale });
        } catch { /* off-screen node */ }
      }
      return false;
    });
    let lastY = -100;
    this.rail.replaceChildren(...items.map((it) => {
      const y = Math.max(it.y, lastY + 26);
      lastY = y;
      const b = h("button.cmt-bubble", { type: "button", style: `top:${y}px`, title: "Show comment", onclick: () => { this.openSidebar("comments"); this.sidebar.focusComment(it.id); } });
      b.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 5.5A2 2 0 0 1 6 3.5h8a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-3.5 3v-3H6a2 2 0 0 1-2-2z"/></svg>';
      return b;
    }));
  }

  currentPage() {
    const b = (pageKey.getState(this.view.state).breaks) || [];
    const head = this.view.state.selection.head;
    let p = 1;
    for (const x of b) if (x.pos <= head) p++;
    return p;
  }

  setPageSetup(patch) {
    if (patch.margins) patch = { ...patch, margins: { ...this.env.page.margins, ...patch.margins } };
    this.env.page = { ...this.env.page, ...patch };
    this.applyPage();
    this.markDirty();
    this.refresh();
  }

  setEnv(patch) {
    Object.assign(this.env, patch);
    this.applyPage();
    this.layer.key = "";
    this.paginator.schedule(true);
    this.markDirty();
    this.refresh();
  }

  // ---- printing -----------------------------------------------------------------------
  enterPrint() {
    if (this.printing) return;
    this.printing = true;
    const g = this.geometry();
    this.printStyle = h("style", `@page { size: ${g.box.w / 96}in ${g.box.h / 96}in; margin: 0; }`);
    document.head.append(this.printStyle);
    document.body.classList.add("printing");
    this.applyZoom();
    this.paginator.forceFull = true;
    this.paginator.run();
  }

  leavePrint() {
    if (!this.printing) return;
    this.printing = false;
    document.body.classList.remove("printing");
    this.printStyle && this.printStyle.remove();
    this.applyZoom();
    this.paginator.forceFull = true;
    this.paginator.run();
  }

  print() {
    this.enterPrint();
    setTimeout(() => { window.print(); setTimeout(() => this.leavePrint(), 300); }, 60);
  }

  // ---- panels ----------------------------------------------------------------------------
  applyPanels() {
    this.root.classList.toggle("side-open", !!this.sideOpen);
    this.root.classList.toggle("insp-open", !!this.inspOpen);
    if (this.zoom === "fit") requestAnimationFrame(() => this.applyZoom());
  }
  toggleSidebar(force) {
    this.sideOpen = force != null ? force : !this.sideOpen;
    localSet("docs.side", this.sideOpen ? "1" : "0");
    this.applyPanels();
    this.toolbar && this.toolbar.update();
  }
  toggleInspector(force) {
    this.inspOpen = force != null ? force : !this.inspOpen;
    localSet("docs.insp", this.inspOpen ? "1" : "0");
    this.applyPanels();
    this.toolbar && this.toolbar.update();
  }
  openSidebar(tab) { this.toggleSidebar(true); this.sidebar.show(tab); }
  openInspector(tab) { this.toggleInspector(true); this.inspector.show(tab); }

  // ---- keyboard ----------------------------------------------------------------------------
  handleKey(e) {
    if (e.key === "Escape" && this.painter && this.painterOnce) { this.painter = null; this.toolbar.update(); return true; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "g") {
      e.preventDefault();
      openFind(this, { step: e.shiftKey ? -1 : 1 });
      return true;
    }
    return false;
  }

  afterPointer() {
    if (this.painter && this.painterOnce) {
      setTimeout(() => {
        this.run(C.pasteStyle(this.painter));
        this.painter = null;
        this.painterOnce = false;
        this.root.classList.remove("painting");
        this.toolbar.update();
      }, 0);
    }
  }

  armPainter() {
    if (this.painter && this.painterOnce) { this.painter = null; this.painterOnce = false; this.root.classList.remove("painting"); }
    else { this.painter = C.copyStyle(this.view.state); this.painterOnce = true; this.root.classList.add("painting"); toast("Select the text to format."); }
    this.toolbar.update();
  }

  // ---- pictures ------------------------------------------------------------------------------
  resolveSrc(src) {
    if (!src) return "";
    if (/^img\/[\w-]+\.(png|jpg|gif|webp|svg)$/.test(src)) return api.imageURL(this.meta.id, src);
    if (/^(data|blob):/.test(src) || /^api\/docs\//.test(src)) return src;
    return "";
  }

  async uploadImage(blob) {
    if (blob.size > 8 << 20) throw new Error("That picture is larger than 8 MB. Use a smaller one.");
    const res = await api.addImage(this.meta.id, blob);
    return res.src;
  }

  async insertImages(files, pos) {
    const imgs = [...files].filter((f) => /^image\/(png|jpe?g|gif|webp|svg\+xml)$/.test(f.type));
    if (!imgs.length) return false;
    toast(imgs.length > 1 ? `Adding ${imgs.length} pictures…` : "Adding picture…");
    for (const f of imgs) {
      try {
        const src = await this.uploadImage(f);
        const dims = await imageSize(f);
        const w = Math.min(dims.w || 400, this.geometry().box.w - this.geometry().box.left - this.geometry().box.right);
        const node = schema.nodes.image.create({ src, alt: f.name.replace(/\.[^.]+$/, ""), width: Math.round(w), height: dims.w ? Math.round(w * dims.h / dims.w) : null });
        const st = this.view.state;
        const tr = pos != null ? st.tr.insert(Math.min(pos, st.doc.content.size), node) : st.tr.replaceSelectionWith(node);
        this.view.dispatch(tr.scrollIntoView());
      } catch (err) {
        toast(err.message, { bad: true });
      }
    }
    return true;
  }

  handlePaste(e) {
    const files = e.clipboardData && [...e.clipboardData.files];
    if (files && files.length && !e.clipboardData.getData("text/html")) {
      this.insertImages(files);
      return true;
    }
    return false;
  }

  handleDrop(e, moved) {
    const files = e.dataTransfer && e.dataTransfer.files;
    if (!moved && files && files.length) {
      const p = this.view.posAtCoords({ left: e.clientX, top: e.clientY });
      e.preventDefault();
      this.insertImages(files, p ? p.pos : null);
      return true;
    }
    return false;
  }

  // fixImages uploads pictures that arrived as data URLs or from another
  // document's storage, so every picture lives with this document.
  async fixImages() {
    const todo = new Map();
    this.view.state.doc.descendants((n) => {
      if (n.type.name !== "image") return true;
      const src = n.attrs.src || "";
      if (/^data:image\//.test(src) || (/^api\/docs\//.test(src) && !src.startsWith(`api/docs/${this.meta.id}/`))) todo.set(src, null);
      return false;
    });
    for (const src of todo.keys()) {
      try {
        const blob = await (await fetch(src)).blob();
        todo.set(src, await this.uploadImage(blob));
      } catch {
        todo.set(src, "");
      }
    }
    if (!todo.size) return;
    const tr = this.view.state.tr;
    this.view.state.doc.descendants((n, pos) => {
      if (n.type.name === "image" && todo.has(n.attrs.src)) {
        const ns = todo.get(n.attrs.src);
        if (ns) tr.setNodeMarkup(pos, null, { ...n.attrs, src: ns });
        else tr.delete(tr.mapping.map(pos), tr.mapping.map(pos + n.nodeSize));
      }
    });
    if (tr.docChanged) this.view.dispatch(tr.setMeta("addToHistory", false).setMeta("notrack", true));
  }

  // ---- inserts -----------------------------------------------------------------------------------
  insertFootnote() {
    const node = schema.nodes.footnote.create({ text: "" });
    const st = this.view.state;
    const pos = st.selection.to;
    const tr = st.tr.insert(pos, node);
    this.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
    setTimeout(() => {
      const dom = this.view.nodeDOM(pos);
      footnoteDialog(this, pos, dom);
    }, 30);
  }

  headings() {
    const out = [];
    this.view.state.doc.forEach((n, pos) => {
      if (n.type.name === "paragraph") {
        const st = STYLES[n.attrs.style];
        if (st && st.level && n.textContent.trim()) out.push({ pos, level: st.level, text: n.textContent.trim(), page: this.layoutInfo.headingPages.get(pos) || null });
      }
    });
    return out;
  }

  insertToc() {
    const node = schema.nodes.toc.create({ entries: this.headings().filter((x) => x.level <= 3).map(({ level, text, page }) => ({ level, text, page })) });
    this.run(C.insertBlock(node));
    setTimeout(() => this.updateAllTocs(), 800);
  }

  updateToc(pos) {
    const n = this.view.state.doc.nodeAt(pos);
    if (!n || n.type.name !== "toc") return;
    this.paginator.run();
    const entries = this.headings().filter((x) => x.level <= 3).map(({ level, text, page }) => ({ level, text, page }));
    this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, null, { ...n.attrs, entries }));
  }

  updateAllTocs() {
    this.view.state.doc.forEach((n, pos) => { if (n.type.name === "toc") this.updateToc(pos); });
  }

  jumpToHeading(i) {
    const hs = this.headings().filter((x) => x.level <= 3);
    if (hs[i]) this.scrollToPos(hs[i].pos + 1, true);
  }

  scrollToPos(pos, top) {
    const st = this.view.state;
    pos = Math.max(0, Math.min(pos, st.doc.content.size));
    this.view.dispatch(st.tr.setSelection(TextSelection.near(st.doc.resolve(pos))));
    this.view.focus();
    try {
      const c = this.view.coordsAtPos(this.view.state.selection.head);
      const cr = this.canvas.getBoundingClientRect();
      const y = c.top - cr.top + this.canvas.scrollTop - (top ? 80 : cr.height / 2);
      this.canvas.scrollTo({ top: Math.max(0, y), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    } catch { /* ignore */ }
  }

  // ---- comments ---------------------------------------------------------------------------------
  addComment() {
    const st = this.view.state;
    let { from, to, empty } = st.selection;
    if (empty) {
      // Comment on the word at the caret.
      const $p = st.selection.$from;
      const text = $p.parent.textContent;
      let s = $p.parentOffset, e = s;
      while (s > 0 && /[\p{L}\p{N}_'’-]/u.test(text[s - 1])) s--;
      while (e < text.length && /[\p{L}\p{N}_'’-]/u.test(text[e])) e++;
      if (s === e) { toast("Select some text to comment on."); return; }
      from = $p.start() + s; to = $p.start() + e;
    }
    const id = "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    this.env.comments[id] = { author: this.user, time: Date.now(), text: "", resolved: false, replies: [] };
    this.view.dispatch(st.tr.addMark(from, to, schema.marks.comment.create({ id })).setMeta("notrack", true));
    this.openSidebar("comments");
    this.sidebar.focusComment(id, true);
    this.markDirty();
  }

  commentRanges(id) {
    const out = [];
    this.view.state.doc.descendants((n, pos) => {
      if (n.isInline && n.marks.some((m) => m.type.name === "comment" && m.attrs.id === id)) out.push([pos, pos + n.nodeSize]);
      return true;
    });
    return out;
  }

  deleteComment(id) {
    const tr = this.view.state.tr.setMeta("notrack", true);
    for (const [a, b] of this.commentRanges(id)) tr.removeMark(a, b, schema.marks.comment.create({ id }));
    delete this.env.comments[id];
    this.view.dispatch(tr);
    this.updateCommentStyles();
    this.markDirty();
    this.refresh(true);
  }

  updateComment(id, patch) {
    Object.assign(this.env.comments[id], patch);
    this.updateCommentStyles();
    this.markDirty();
    this.refresh(true);
    this.renderRail();
  }

  updateCommentStyles() {
    const ids = Object.entries(this.env.comments).filter(([, c]) => c.resolved).map(([id]) => id.replace(/[^\w-]/g, ""));
    const sel = this.focusComment ? `.pm span.cmt[data-cid="${this.focusComment}"]{background:color-mix(in srgb,#ffcc00 55%,transparent)}` : "";
    this.styleEl.textContent = (ids.length ? ids.map((id) => `.pm span.cmt[data-cid="${id}"]`).join(",") + "{background:none;border-bottom:0}" : "") + sel;
  }

  setTrack(on) {
    this.env.settings.track = !!on;
    this.markDirty();
    toast(on ? "Track changes is on: edits show as suggestions." : "Track changes is off.");
    this.refresh();
    if (on) this.openSidebar("changes");
  }

  // ---- saving --------------------------------------------------------------------------------------
  markDirty() {
    this.dirty = true;
    this.setSaveState("dirty");
    clearTimeout(this.saveTimer);
    const now = Date.now();
    if (!this.dirtySince) this.dirtySince = now;
    const wait = now - this.dirtySince > 10000 ? 0 : 1500;
    this.saveTimer = setTimeout(() => this.save(), wait);
  }

  setSaveState(s, msg) {
    this.saveState = s;
    this.saveMsg = msg || "";
    this.status && this.status.update();
  }

  snapshot() {
    const doc = this.view.state.doc;
    const env = { ...this.env, content: doc.toJSON() };
    const text = doc.textBetween(0, doc.content.size, "\n", (n) => (n.type.name === "footnote" ? " " : n.type.name === "image" ? "" : " "));
    const words = countWords(text);
    const preview = [];
    doc.forEach((n) => {
      if (preview.length >= 14) return;
      if (n.type.name === "paragraph") preview.push({ s: n.attrs.style, t: n.textContent.slice(0, 90), a: n.attrs.align || undefined, l: n.attrs.list || undefined });
      else if (n.type.spec.tableRole === "table") preview.push({ s: "table", t: "" });
      else if (n.type.name === "horizontal_rule") preview.push({ s: "hr", t: "" });
    });
    let title = this.meta.title;
    if (this.env.settings.autoTitle) {
      const first = doc.textBetween(0, Math.min(doc.content.size, 2000), "\n").split("\n").map((s) => s.trim()).find(Boolean);
      title = first ? first.slice(0, 80) : "Untitled";
    }
    return { title, words, page: envPageKey(this.env), preview, text, doc: env };
  }

  async save(now) {
    if (this.saving) { this.saveAgain = true; return; }
    if (!this.dirty && !now) return;
    clearTimeout(this.saveTimer);
    this.saving = true;
    this.dirty = false;
    this.dirtySince = 0;
    this.setSaveState("saving");
    const snap = this.snapshot();
    try {
      const m = await api.save(this.meta.id, { ...snap, base: this.meta.rev, force: !!this.forceNext });
      this.forceNext = false;
      const titleChanged = m.title !== this.meta.title;
      this.meta = m;
      this.retry = 0;
      if (titleChanged) this.toolbar.update();
      this.setSaveState(this.dirty ? "dirty" : "saved");
    } catch (err) {
      this.dirty = true;
      if (err.status === 409) {
        this.setSaveState("conflict", err.message);
        this.conflict(err.body && err.body.meta);
      } else {
        this.setSaveState("error", err.status === 0 ? "Not saved: the UC-1 is not reachable. Your changes stay in this window; keep it open." : "Not saved: " + err.message);
        this.retry = Math.min((this.retry || 0) + 1, 6);
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => this.save(), [2, 4, 8, 15, 30, 60][this.retry - 1] * 1000);
      }
    } finally {
      this.saving = false;
      if (this.saveAgain) { this.saveAgain = false; if (this.dirty) this.save(); }
    }
  }

  conflict() {
    sheet("This document changed somewhere else", h("p.sheet-text", "It was saved from another window or tab since you opened it. Keep your version to replace that one, or open the saved version and lose the changes made here."), [
      { label: "Open saved version", quiet: true, run: () => { this.dirty = false; this.hooks.reopen(this.meta.id); } },
      { label: "Keep mine", submit: true, run: () => { this.forceNext = true; this.save(true); } },
    ], { dismiss: false });
  }

  async flush() {
    clearTimeout(this.saveTimer);
    if (this.dirty || this.saving) {
      while (this.saving) await new Promise((r) => setTimeout(r, 50));
      if (this.dirty) await this.save(true);
    }
    return !this.dirty;
  }

  async rename(title) {
    title = String(title || "").trim();
    if (!title) return;
    this.env.settings.autoTitle = false;
    try {
      this.meta = await api.rename(this.meta.id, title);
      this.markDirty();
      this.toolbar.update();
      this.layer.key = "";
      this.paginator.schedule();
    } catch (err) { toast(err.message, { bad: true }); }
  }

  showVersions() { versionsSheet(this); }

  async replaceContent(env, meta) {
    this.env = normalize(env);
    if (meta) this.meta = meta;
    const st = this.makeState(this.parseContent(this.env.content));
    this.view.updateState(st);
    this.applyPage();
    this.updateCommentStyles();
    this.paginator.schedule(true);
    this.refresh(true);
  }

  destroy() {
    removeEventListener("beforeunload", this.onBeforeUnload);
    removeEventListener("beforeprint", this.onBeforePrint);
    removeEventListener("afterprint", this.onAfterPrint);
    clearTimeout(this.saveTimer);
    this.ro.disconnect();
    this.view.destroy();
    this.root.replaceChildren();
  }
}

// paperCSS turns the paragraph style table into the editor's stylesheet.
export function paperCSS() {
  let css = "";
  for (const [k, st] of Object.entries(STYLES)) {
    const r = [];
    if (st.size) r.push(`font-size:${st.size}pt`);
    r.push(`font-weight:${st.bold ? 700 : 400}`);
    if (st.italic) r.push("font-style:italic");
    if (st.color) r.push(`color:${st.color}`);
    if (st.font) r.push(`font-family:${fontStack(st.font)}`);
    r.push(`padding-top:${st.before || 0}pt`, `padding-bottom:${st.after || 0}pt`, `line-height:${(st.line || 1) * LINE_CSS}`);
    if (st.indent) r.push(`padding-left:${st.indent}pt`);
    if (st.shade) r.push(`background:${st.shade}`, "padding-left:6pt", "padding-right:6pt");
    css += `.pm [data-s="${k}"]{${r.join(";")}}`;
  }
  css += ".pm p[data-list][data-s]{padding-bottom:2pt}";
  for (let l = 0; l < 9; l++) css += `.pm [data-list][data-level="${l}"]{padding-left:${LIST_STEP * (l + 1)}pt}`;
  return css;
}

export function countWords(text) {
  const m = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu);
  return m ? m.length : 0;
}

function imageSize(blob) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { resolve({ w: img.naturalWidth, h: img.naturalHeight }); URL.revokeObjectURL(url); };
    img.onerror = () => { resolve({ w: 0, h: 0 }); URL.revokeObjectURL(url); };
    img.src = url;
  });
}

// repairDoc keeps what it can of a document that fails the schema: the
// text of each block as body paragraphs.
function repairDoc(json) {
  const paras = [];
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    if (n.type === "paragraph") {
      let t = "";
      const collect = (c) => { if (c.type === "text") t += c.text || ""; (c.content || []).forEach(collect); };
      collect(n);
      paras.push(t ? schema.nodes.paragraph.create({ style: (n.attrs && n.attrs.style) || "body" }, schema.text(t)) : schema.nodes.paragraph.create());
      return;
    }
    (n.content || []).forEach(walk);
  };
  walk(json);
  if (!paras.length) paras.push(schema.nodes.paragraph.create());
  return schema.nodes.doc.create(null, paras);
}

function localGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localSet(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

export { PMDOMParser, Slice };

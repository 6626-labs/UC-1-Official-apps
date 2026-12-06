// CodeMirror set up to feel like VS Code: its colours, its keys, a floating
// find widget, indent guides and indentation detection. Nothing here runs
// on the UC-1.
import { EditorState, Compartment, RangeSetBuilder } from "@codemirror/state";
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection,
  dropCursor, rectangularSelection, highlightSpecialChars, highlightWhitespace, scrollPastEnd,
  ViewPlugin, Decoration,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  indentOnInput, bracketMatching, foldGutter, foldKeymap, syntaxHighlighting, HighlightStyle, indentUnit,
} from "@codemirror/language";
import {
  search, searchKeymap, highlightSelectionMatches, SearchQuery, setSearchQuery, getSearchQuery,
  findNext, findPrevious, replaceNext, replaceAll, closeSearchPanel, openSearchPanel, searchPanelOpen,
} from "@codemirror/search";
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap, completeAnyWord } from "@codemirror/autocomplete";
import { tags as t } from "@lezer/highlight";
import { h, icon } from "./dom.js";
import { settings } from "./settings.js";
import { languageExt } from "./langs.js";

export const comps = {
  lang: new Compartment(),
  indent: new Compartment(),
  wrap: new Compartment(),
  ws: new Compartment(),
  nums: new Compartment(),
  brackets: new Compartment(),
  complete: new Compartment(),
  guides: new Compartment(),
};

// ---- colours (VS Code Light+ / Dark+ through CSS variables) --------------------

const vs = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword], color: "var(--tk-keyword)" },
  { tag: [t.controlKeyword], color: "var(--tk-control)" },
  { tag: [t.bool, t.null, t.atom, t.self], color: "var(--tk-keyword)" },
  { tag: [t.string, t.special(t.string), t.character, t.attributeValue], color: "var(--tk-string)" },
  { tag: [t.regexp, t.escape], color: "var(--tk-regexp)" },
  { tag: [t.number, t.integer, t.float, t.unit], color: "var(--tk-number)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--tk-comment)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName)), t.macroName], color: "var(--tk-function)" },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName), t.definition(t.typeName)], color: "var(--tk-type)" },
  { tag: [t.variableName, t.definition(t.variableName), t.labelName], color: "var(--tk-variable)" },
  { tag: [t.propertyName, t.definition(t.propertyName), t.attributeName], color: "var(--tk-property)" },
  { tag: [t.constant(t.variableName), t.standard(t.variableName)], color: "var(--tk-constant)" },
  { tag: [t.tagName], color: "var(--tk-tag)" },
  { tag: [t.angleBracket], color: "var(--tk-punct)" },
  { tag: [t.heading], color: "var(--tk-heading)", fontWeight: "bold" },
  { tag: [t.strong], fontWeight: "bold" },
  { tag: [t.emphasis], fontStyle: "italic" },
  { tag: [t.strikethrough], textDecoration: "line-through" },
  { tag: [t.link, t.url], color: "var(--tk-link)", textDecoration: "underline" },
  { tag: [t.meta, t.processingInstruction, t.annotation], color: "var(--tk-meta)" },
  { tag: [t.inserted], color: "var(--tk-string)" },
  { tag: [t.deleted, t.invalid], color: "var(--tk-invalid)" },
  { tag: [t.changed], color: "var(--tk-number)" },
  { tag: [t.monospace], color: "var(--tk-string)" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--ed-fg)", backgroundColor: "var(--ed-bg)", fontSize: "var(--ed-font-size)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--ed-font)", lineHeight: "1.5" },
  ".cm-content": { caretColor: "var(--ed-cursor)", padding: "0" },
  ".cm-cursor, .cm-dropCursor": { borderLeft: "2px solid var(--ed-cursor)" },
  ".cm-selectionBackground": { backgroundColor: "var(--ed-sel-blur) !important" },
  "&.cm-focused .cm-selectionBackground": { backgroundColor: "var(--ed-sel) !important" },
  ".cm-activeLine": { backgroundColor: "transparent", boxShadow: "inset 0 0 0 1px var(--ed-line)" },
  ".cm-gutters": { backgroundColor: "var(--ed-bg)", color: "var(--ed-num)", border: "none" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 16px", minWidth: "40px" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--ed-num-on)" },
  ".cm-foldGutter .cm-gutterElement": { width: "16px", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ed-num)", cursor: "pointer" },
  ".cm-matchingBracket, &.cm-focused .cm-matchingBracket": { backgroundColor: "var(--ed-bracket)", outline: "1px solid var(--ed-bracket-line)" },
  ".cm-nonmatchingBracket": { color: "var(--tk-invalid)" },
  ".cm-searchMatch": { backgroundColor: "var(--ed-find)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--ed-find-on)", outline: "1px solid var(--ed-find-line)" },
  ".cm-selectionMatch": { backgroundColor: "var(--ed-selmatch)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--ed-fold)", border: "none", color: "var(--ed-num)", padding: "0 4px", margin: "0 2px" },
  ".cm-tooltip": { backgroundColor: "var(--wb-widget)", border: "1px solid var(--wb-widget-border)", borderRadius: "6px", boxShadow: "var(--wb-shadow)", color: "var(--wb-fg)" },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--ed-font)", maxHeight: "16em" },
  ".cm-tooltip-autocomplete > ul > li": { padding: "2px 8px !important", lineHeight: "1.5" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--wb-list-on)", color: "var(--wb-list-on-fg)" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "600", color: "var(--wb-accent-text)" },
  ".cm-completionIcon": { opacity: ".7" },
  ".cm-panels": { backgroundColor: "transparent", color: "var(--wb-fg)" },
  ".cm-panels.cm-panels-top": { border: "none" },
  ".cm-specialChar": { color: "var(--tk-invalid)" },
  ".cm-highlightSpace": { backgroundImage: "radial-gradient(circle at 50% 55%, var(--ed-ws) 11%, transparent 5%)" },
  ".cm-highlightTab": { backgroundImage: "none", position: "relative" },
  ".cm-highlightTab::before": { content: "'→'", position: "absolute", color: "var(--ed-ws)", left: "1px" },
});

// ---- indent guides ------------------------------------------------------------

function indentCols(text, tab) {
  let col = 0;
  for (const c of text) {
    if (c === " ") col++;
    else if (c === "\t") col += tab - (col % tab);
    else return { col, blank: false };
  }
  return { col, blank: true };
}

const guides = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); }
  update(u) {
    if (u.docChanged || u.viewportChanged || u.startState.tabSize !== u.state.tabSize) this.decorations = this.build(u.view);
  }
  build(view) {
    const b = new RangeSetBuilder();
    const doc = view.state.doc, tab = view.state.tabSize;
    const unit = Math.max(1, view.state.facet(indentUnit).replace(/\t/g, " ".repeat(tab)).length);
    const colOf = (n) => indentCols(doc.line(n).text, tab);
    // Blank lines take the smaller indent of their neighbours, so a guide
    // continues through a gap only when both sides have it.
    const near = (n, dir) => {
      for (let i = n + dir, k = 0; i >= 1 && i <= doc.lines && k < 100; i += dir, k++) {
        const c = colOf(i);
        if (!c.blank) return c.col;
      }
      return 0;
    };
    for (const { from, to } of view.visibleRanges) {
      for (let pos = from; pos <= to;) {
        const line = doc.lineAt(pos);
        let { col, blank } = indentCols(line.text, tab);
        if (blank) col = Math.min(near(line.number, -1), near(line.number, 1));
        if (col > 0) {
          b.add(line.from, line.from, Decoration.line({ attributes: { class: "cm-ig", style: `--ig:${col};--iu:${unit}` } }));
        }
        pos = line.to + 1;
      }
    }
    return b.finish();
  }
}, { decorations: (v) => v.decorations });

// ---- indentation detection -------------------------------------------------------

// detectIndent guesses a file's indentation from its first lines: tabs, or
// the most common step between indented lines.
export function detectIndent(text) {
  const lines = text.split("\n", 2000);
  let tabs = 0, spaces = 0, prev = 0;
  const steps = new Map();
  for (const l of lines) {
    if (!l.trim()) continue;
    if (l[0] === "\t") { tabs++; prev = 0; continue; }
    const n = l.length - l.trimStart().length;
    if (n > 0 && l[0] === " ") spaces++;
    const d = Math.abs(n - prev);
    if (d >= 2 && d <= 8) steps.set(d, (steps.get(d) || 0) + 1);
    prev = n;
  }
  if (!tabs && !spaces) return null;
  if (tabs > spaces) return { spaces: false, size: settings.tabSize };
  let best = 0, size = settings.tabSize;
  for (const [d, c] of steps) if (c > best || (c === best && d < size)) { best = c; size = d; }
  return { spaces: true, size };
}

export function indentExt({ spaces, size }) {
  return [
    EditorState.tabSize.of(size),
    indentUnit.of(spaces ? " ".repeat(size) : "\t"),
  ];
}

// ---- find widget ---------------------------------------------------------------

const MAX_COUNT = 19999;

class FindWidget {
  constructor(view) {
    this.view = view;
    this.replaceOpen = false;
    const q = getSearchQuery(view.state);
    const toggle = (label, title, key) => {
      const b = h("button", { type: "button", class: "ft", title, "aria-label": title, "aria-pressed": q[key] ? "true" : "false", onclick: () => {
        b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") === "true" ? "false" : "true");
        this.commit();
        this.find.focus();
      } }, label);
      b.dataset.key = key;
      return b;
    };
    this.caseBtn = toggle("Aa", "Match Case (Alt+C)", "caseSensitive");
    this.wordBtn = toggle("ab", "Match Whole Word (Alt+W)", "wholeWord");
    this.reBtn = toggle(".*", "Use Regular Expression (Alt+R)", "regexp");
    this.find = h("input", { class: "fi", placeholder: "Find", "aria-label": "Find", "main-field": "true", spellcheck: "false", value: q.search });
    this.repl = h("input", { class: "fi", placeholder: "Replace", "aria-label": "Replace", spellcheck: "false", value: q.replace });
    this.count = h("span", { class: "fcount" });
    const btn = (name, title, fn) => h("button", { type: "button", class: "ib", title, "aria-label": title, onclick: fn }, icon(name));
    this.chev = h("button", { type: "button", class: "ib fchev", title: "Toggle Replace", "aria-label": "Toggle Replace", onclick: () => this.setReplace(!this.replaceOpen, true) }, icon("right"));
    this.replRow = h("div", { class: "frow", hidden: true }, h("div", { class: "fbox" }, this.repl),
      btn("replace", "Replace (Enter)", () => { this.commit(); replaceNext(view); }),
      btn("replaceAll", "Replace All (Ctrl+Alt+Enter)", () => { this.commit(); replaceAll(view); }));
    this.dom = h("div", { class: "find", onkeydown: (e) => this.key(e) },
      this.chev,
      h("div", { class: "fcol" },
        h("div", { class: "frow" },
          h("div", { class: "fbox" }, this.find, this.caseBtn, this.wordBtn, this.reBtn),
          this.count,
          btn("arrowUp", "Previous Match (Shift+Enter)", () => { this.commit(); findPrevious(view); }),
          btn("arrowDown", "Next Match (Enter)", () => { this.commit(); findNext(view); }),
          btn("close", "Close (Escape)", () => { closeSearchPanel(view); view.focus(); })),
        this.replRow));
    this.find.addEventListener("input", () => this.commit(true));
    this.repl.addEventListener("input", () => this.commit());
    this.top = true;
    this.matches = null;
    if (view.dom.dataset.openReplace) { delete view.dom.dataset.openReplace; this.setReplace(true); }
  }
  setReplace(on, focus) {
    this.replaceOpen = on;
    this.replRow.hidden = !on;
    this.chev.replaceChildren(icon(on ? "down" : "right"));
    if (focus) (on ? this.repl : this.find).focus();
  }
  mount() { this.find.select(); this.recount(); }
  query() {
    const p = (b) => b.getAttribute("aria-pressed") === "true";
    return new SearchQuery({ search: this.find.value, replace: this.repl.value, caseSensitive: p(this.caseBtn), wholeWord: p(this.wordBtn), regexp: p(this.reBtn) });
  }
  // commit sends the fields to CodeMirror; typing moves to the next match
  // from where the cursor is, like VS Code.
  commit(jump) {
    const q = this.query();
    if (!q.eq(getSearchQuery(this.view.state))) {
      this.mine = true;
      this.view.dispatch({ effects: setSearchQuery.of(q) });
      this.mine = false;
    }
    if (jump && q.valid) {
      const from = this.view.state.selection.main.from;
      const m = q.getCursor(this.view.state, from).next();
      if (!m.done) this.view.dispatch({ selection: { anchor: m.value.from, head: m.value.to }, scrollIntoView: true });
    }
  }
  key(e) {
    const view = this.view;
    if (e.key === "Escape") { e.preventDefault(); closeSearchPanel(view); view.focus(); }
    else if (e.key === "Enter" && e.target === this.find) { e.preventDefault(); this.commit(); (e.shiftKey ? findPrevious : findNext)(view); }
    else if (e.key === "Enter" && e.target === this.repl) {
      e.preventDefault(); this.commit();
      if (e.ctrlKey || e.metaKey) replaceAll(view); else replaceNext(view);
    }
    else if (e.altKey && ["c", "w", "r"].includes(e.key.toLowerCase())) {
      e.preventDefault();
      ({ c: this.caseBtn, w: this.wordBtn, r: this.reBtn })[e.key.toLowerCase()].click();
    }
  }
  update(u) {
    for (const tr of u.transactions) for (const ef of tr.effects) {
      if (ef.is(setSearchQuery) && !this.mine) {
        const q = ef.value;
        this.find.value = q.search;
        this.repl.value = q.replace;
        this.caseBtn.setAttribute("aria-pressed", q.caseSensitive);
        this.wordBtn.setAttribute("aria-pressed", q.wholeWord);
        this.reBtn.setAttribute("aria-pressed", q.regexp);
      }
      if (ef.is(setSearchQuery)) this.matches = null;
    }
    if (u.docChanged) this.matches = null;
    if (u.docChanged || u.selectionSet || this.matches === null) this.recount();
  }
  recount() {
    const state = this.view.state;
    const q = getSearchQuery(state);
    this.dom.classList.toggle("nores", false);
    if (!q.search) { this.count.textContent = "No results"; this.matches = []; return; }
    if (!q.valid) { this.count.textContent = "Invalid"; this.dom.classList.add("nores"); this.matches = []; return; }
    if (this.matches === null) {
      this.matches = [];
      const cur = q.getCursor(state);
      for (let m = cur.next(); !m.done && this.matches.length <= MAX_COUNT; m = cur.next()) this.matches.push(m.value.from);
    }
    const n = this.matches.length;
    if (!n) { this.count.textContent = "No results"; this.dom.classList.add("nores"); return; }
    const sel = state.selection.main;
    let i = this.matches.indexOf(sel.from);
    const total = n > MAX_COUNT ? MAX_COUNT + "+" : n;
    this.count.textContent = i >= 0 && !sel.empty ? `${i + 1} of ${total}` : `? of ${total}`;
  }
}

// openFind opens the find widget, with the replace row when asked.
export function openFind(view, withReplace) {
  if (withReplace) view.dom.dataset.openReplace = "1";
  if (searchPanelOpen(view.state)) {
    openSearchPanel(view);
    const w = view.dom.querySelector(".find");
    if (w && withReplace) w.querySelector(".fchev")?.click();
    return;
  }
  openSearchPanel(view);
}

// ---- the editor ------------------------------------------------------------------

export function wrapExt(on) { return on ? EditorView.lineWrapping : []; }
const wsExt = (on) => (on ? highlightWhitespace() : []);
const numsExt = (on) => (on ? [lineNumbers(), highlightActiveLineGutter()] : []);
const bracketsExt = (on) => (on ? [closeBrackets(), keymap.of(closeBracketsKeymap)] : []);
const completeExt = (on) => (on ? [autocompletion({ activateOnTyping: true, icons: true }), EditorState.languageData.of(() => [{ autocomplete: completeAnyWord }])] : []);
const guidesExt = (on) => (on ? guides : []);

function foldMarker(open) {
  return icon(open ? "down" : "right", "fold");
}

// createEditor builds one editor view. onUpdate receives every view update.
export function createEditor({ doc, lang, indent, onUpdate }) {
  const state = EditorState.create({
    doc,
    extensions: [
      comps.nums.of(numsExt(settings.lineNumbers)),
      foldGutter({ markerDOM: foldMarker }),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      EditorView.clickAddsSelectionRange.of((e) => e.altKey),
      rectangularSelection({ eventFilter: (e) => e.altKey && e.shiftKey }),
      indentOnInput(),
      syntaxHighlighting(vs),
      bracketMatching(),
      comps.brackets.of(bracketsExt(settings.autoClosingBrackets)),
      comps.complete.of(completeExt(settings.suggest)),
      highlightActiveLine(),
      highlightSelectionMatches({ minSelectionLength: 2 }),
      search({ top: true, createPanel: (view) => new FindWidget(view) }),
      scrollPastEnd(),
      comps.guides.of(guidesExt(settings.indentGuides)),
      comps.ws.of(wsExt(settings.renderWhitespace)),
      comps.wrap.of(wrapExt(settings.wordWrap)),
      comps.indent.of(indentExt(indent)),
      comps.lang.of(languageExt(lang)),
      keymap.of([...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, indentWithTab]),
      theme,
      EditorView.updateListener.of(onUpdate),
    ],
  });
  return new EditorView({ state });
}

// viewerExtensions are a read-only editor for the diff view.
export function viewerExtensions(lang) {
  return [
    lineNumbers(), highlightSpecialChars(), drawSelection(), syntaxHighlighting(vs), theme,
    EditorState.readOnly.of(true), EditorView.editable.of(false), EditorState.tabSize.of(settings.tabSize),
    comps.wrap.of(wrapExt(settings.wordWrap)), languageExt(lang),
  ];
}

// applySetting updates every open editor after a settings change.
export function applySetting(views, key, value) {
  const map = {
    wordWrap: () => comps.wrap.reconfigure(wrapExt(value)),
    renderWhitespace: () => comps.ws.reconfigure(wsExt(value)),
    lineNumbers: () => comps.nums.reconfigure(numsExt(value)),
    autoClosingBrackets: () => comps.brackets.reconfigure(bracketsExt(value)),
    suggest: () => comps.complete.reconfigure(completeExt(value)),
    indentGuides: () => comps.guides.reconfigure(guidesExt(value)),
  };
  if (!map[key]) return;
  for (const v of views) v.dispatch({ effects: map[key]() });
}

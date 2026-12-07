// Lists are paragraphs with list attributes (bullet, number or check, a
// level 0-8 and an optional restart value). This plugin numbers them with
// node decorations; the CSS draws markers from data-n.
import { Plugin, PluginKey, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { ReplaceStep } from "prosemirror-transform";

export const listKey = new PluginKey("lists");

function roman(n) {
  const t = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let s = "";
  for (const [v, r] of t) while (n >= v) { s += r; n -= v; }
  return s;
}
function alpha(n) {
  let s = "";
  while (n > 0) { n--; s = String.fromCharCode(97 + (n % 26)) + s; n = Math.floor(n / 26); }
  return s;
}
export const NUM_FORMATS = ["decimal", "lowerLetter", "lowerRoman"];
export function numLabel(n, level) {
  const f = NUM_FORMATS[level % 3];
  return (f === "decimal" ? String(n) : f === "lowerLetter" ? alpha(n) : roman(n)) + ".";
}
export const BULLETS = ["•", "◦", "▪"];

// computeNumbers walks every textblock in document order and returns, for
// each numbered paragraph's position, its label and value. It also marks
// where a new numbering run starts (restart), which .docx export needs.
export function computeNumbers(doc) {
  const out = new Map();
  let counters = new Array(9).fill(0);
  const last = new Array(9).fill(0); // last value used at a level, across runs
  let inRun = false;
  let run = 0;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return node.type.name !== "toc";
    const a = node.attrs;
    if (!a.list) {
      if (node.content.size > 0 || node.type.name !== "paragraph") inRun = false;
      return false;
    }
    const L = a.level;
    for (let i = L + 1; i < 9; i++) counters[i] = 0;
    if (a.list === "number") {
      let restart = false;
      if (a.start != null && a.start >= 0) { counters[L] = a.start; restart = true; }
      else if (a.start === -1) counters[L] = last[L] + 1;
      else if (!inRun || counters[L] === 0) { counters[L] = 1; restart = true; }
      else counters[L]++;
      if (restart && L === 0) run++;
      last[L] = counters[L];
      out.set(pos, { label: numLabel(counters[L], L), value: counters[L], run, restart });
    }
    inRun = true;
    return false;
  });
  return out;
}

function build(doc) {
  const nums = computeNumbers(doc);
  const decos = [];
  nums.forEach((n, pos) => {
    const node = doc.nodeAt(pos);
    decos.push(Decoration.node(pos, pos + node.nodeSize, { "data-n": n.label }));
  });
  return DecorationSet.create(doc, decos);
}

// textOnly says a transaction only changed text inside single textblocks,
// so numbering cannot have changed and decorations can be mapped.
export function textOnly(tr) {
  for (let i = 0; i < tr.steps.length; i++) {
    const s = tr.steps[i];
    if (!(s instanceof ReplaceStep)) return false;
    if (s.slice.openStart || s.slice.openEnd) return false;
    let block = false;
    s.slice.content.forEach((n) => { if (!n.isInline) block = true; });
    if (block) return false;
    const d = tr.docs[i];
    const $a = d.resolve(s.from), $b = d.resolve(s.to);
    if (!$a.sameParent($b) || !$a.parent.isTextblock) return false;
  }
  return true;
}

export function listPlugin() {
  return new Plugin({
    key: listKey,
    state: {
      init: (_, state) => build(state.doc),
      apply(tr, old) {
        if (!tr.docChanged) return old;
        if (textOnly(tr)) return old.map(tr.mapping, tr.doc);
        return build(tr.doc);
      },
    },
    props: {
      decorations: (state) => listKey.getState(state),
      // A click on a checklist box toggles it.
      handleClickOn(view, pos, node, nodePos, event, direct) {
        if (node.type.name !== "paragraph" || node.attrs.list !== "check") return false;
        const dom = view.nodeDOM(nodePos);
        if (!dom || !dom.getBoundingClientRect) return false;
        const r = dom.getBoundingClientRect();
        const cs = getComputedStyle(dom);
        const zoom = r.width / dom.offsetWidth || 1;
        const left = r.left + parseFloat(cs.paddingLeft) * zoom;
        if (event.clientX < left && event.clientX > left - 24 * zoom) {
          view.dispatch(view.state.tr.setNodeMarkup(nodePos, null, { ...node.attrs, checked: !node.attrs.checked }));
          return true;
        }
        return false;
      },
    },
  });
}

// ---- commands -----------------------------------------------------------------

export function selectedParagraphs(state) {
  const out = [];
  const { from, to } = state.selection;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === "paragraph") { out.push({ node, pos }); return false; }
    return true;
  });
  if (!out.length) {
    const $f = state.selection.$from;
    for (let d = $f.depth; d >= 0; d--) {
      if ($f.node(d).type.name === "paragraph") { out.push({ node: $f.node(d), pos: $f.before(d) }); break; }
    }
  }
  return out;
}

export function toggleList(kind) {
  return (state, dispatch) => {
    const paras = selectedParagraphs(state);
    if (!paras.length) return false;
    const all = paras.every((p) => p.node.attrs.list === kind);
    if (dispatch) {
      const tr = state.tr;
      for (const { node, pos } of paras) {
        const attrs = { ...node.attrs };
        if (all) { attrs.list = null; attrs.level = 0; attrs.start = null; }
        else {
          attrs.list = kind;
          attrs.checked = false;
          if (["title", "subtitle", "h1", "h2", "h3", "h4", "caption"].includes(attrs.style)) attrs.style = "body";
        }
        tr.setNodeMarkup(pos, null, attrs);
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

// changeLevel moves list items a level deeper or shallower; other
// paragraphs get their left indent changed by half an inch.
export function changeLevel(delta) {
  return (state, dispatch) => {
    const paras = selectedParagraphs(state);
    if (!paras.length) return false;
    if (dispatch) {
      const tr = state.tr;
      for (const { node, pos } of paras) {
        const a = { ...node.attrs };
        if (a.list) a.level = Math.max(0, Math.min(8, a.level + delta));
        else a.indent = Math.max(0, Math.min(288, (a.indent || 0) + delta * 36));
        tr.setNodeMarkup(pos, null, a);
      }
      dispatch(tr);
    }
    return true;
  };
}

// listTab handles Tab inside a list item: change its level.
export function listTab(delta) {
  return (state, dispatch) => {
    const paras = selectedParagraphs(state);
    if (!paras.length || !paras.every((p) => p.node.attrs.list)) return false;
    const $f = state.selection.$from;
    // Only at the start of an item, or with a range selected.
    if (state.selection.empty && $f.parentOffset > 0 && delta > 0) return false;
    return changeLevel(delta)(state, dispatch);
  };
}

// exitEmptyItem: Enter on an empty list item outdents it, then ends the list.
export function exitEmptyItem(state, dispatch) {
  const { $from, empty } = state.selection;
  const node = $from.parent;
  if (!empty || node.type.name !== "paragraph" || !node.attrs.list || node.content.size) return false;
  if (dispatch) {
    const attrs = { ...node.attrs };
    if (attrs.level > 0) attrs.level--;
    else { attrs.list = null; attrs.start = null; }
    dispatch(state.tr.setNodeMarkup($from.before(), null, attrs));
  }
  return true;
}

// backspaceItem: Backspace at the start of a list item removes the marker
// (Word and Pages behave the same way).
export function backspaceItem(state, dispatch) {
  const { $from, empty } = state.selection;
  const node = $from.parent;
  if (!empty || $from.parentOffset !== 0 || node.type.name !== "paragraph" || !node.attrs.list) return false;
  if (dispatch) {
    const attrs = { ...node.attrs, list: null, start: null, indent: (node.attrs.indent || 0) };
    if (node.attrs.level > 0) { attrs.list = node.attrs.list; attrs.level = node.attrs.level - 1; }
    dispatch(state.tr.setNodeMarkup($from.before(), null, attrs));
  }
  return true;
}

export function setListStart(value) {
  return (state, dispatch) => {
    const paras = selectedParagraphs(state).filter((p) => p.node.attrs.list === "number");
    if (!paras.length) return false;
    if (dispatch) {
      const { node, pos } = paras[0];
      dispatch(state.tr.setNodeMarkup(pos, null, { ...node.attrs, start: value }));
    }
    return true;
  };
}

export function moveCaretToEnd(tr, pos) {
  return tr.setSelection(TextSelection.near(tr.doc.resolve(pos)));
}

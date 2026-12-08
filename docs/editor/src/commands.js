// Formatting commands and the "what is active here" query the toolbar and
// inspector use.
import { toggleMark, splitBlockAs, chainCommands, exitCode } from "prosemirror-commands";
import { TextSelection, NodeSelection } from "prosemirror-state";
import { schema } from "./schema.js";
import { STYLES } from "./model.js";
import { selectedParagraphs } from "./lists.js";

const M = schema.marks;
const N = schema.nodes;

export const FORMAT_MARKS = ["strong", "em", "underline", "strike", "sup", "sub", "code", "color", "highlight", "font", "size"];

export function markActive(state, type) {
  const { from, $from, to, empty } = state.selection;
  if (empty) return !!type.isInSet(state.storedMarks || $from.marks());
  return state.doc.rangeHasMark(from, to, type);
}

export function markAttr(state, type, attr) {
  const { $from, from, to, empty } = state.selection;
  let found = null;
  if (empty) {
    const m = type.isInSet(state.storedMarks || $from.marks());
    return m ? m.attrs[attr] : null;
  }
  state.doc.nodesBetween(from, to, (node) => {
    if (found === null && node.isInline) {
      const m = type.isInSet(node.marks);
      if (m) found = m.attrs[attr];
    }
  });
  return found;
}

export function toggle(name) {
  return toggleMark(M[name]);
}

// setMark applies a mark with attributes (font, size, colour) to the
// selection, or to what is typed next.
export function setMark(name, attrs) {
  return (state, dispatch) => {
    const type = M[name];
    const { from, to, empty } = state.selection;
    if (dispatch) {
      const tr = state.tr;
      if (empty) {
        const marks = type.removeFromSet(state.storedMarks || state.selection.$from.marks());
        tr.setStoredMarks(attrs ? type.create(attrs).addToSet(marks) : marks);
      } else {
        tr.removeMark(from, to, type);
        if (attrs) tr.addMark(from, to, type.create(attrs));
      }
      dispatch(tr);
    }
    return true;
  };
}

export function clearFormatting(state, dispatch) {
  if (dispatch) {
    const tr = state.tr;
    const { from, to, empty } = state.selection;
    if (!empty) for (const n of FORMAT_MARKS) tr.removeMark(from, to, M[n]);
    else tr.setStoredMarks([]);
    for (const { node, pos } of selectedParagraphs(state)) {
      tr.setNodeMarkup(pos, null, { ...node.attrs, align: null, indent: 0, first: 0, before: null, after: null, line: null });
    }
    dispatch(tr);
  }
  return true;
}

export function setParaAttrs(attrs) {
  return (state, dispatch) => {
    const paras = selectedParagraphs(state);
    if (!paras.length) return false;
    if (dispatch) {
      const tr = state.tr;
      for (const { node, pos } of paras) {
        const next = typeof attrs === "function" ? attrs(node.attrs) : { ...node.attrs, ...attrs };
        tr.setNodeMarkup(pos, null, next);
      }
      dispatch(tr);
    }
    return true;
  };
}

export function setStyle(style) {
  return setParaAttrs((a) => {
    const next = { ...a, style, before: null, after: null, line: null };
    if (["title", "subtitle", "h1", "h2", "h3", "h4"].includes(style)) { next.list = null; next.level = 0; }
    return next;
  });
}

export function setAlign(align) {
  return setParaAttrs({ align: align === "left" ? null : align });
}

// splitPara is Enter: list items continue the list, headings are followed
// by body text, anything else keeps its paragraph settings.
export const splitPara = splitBlockAs((node, atEnd) => {
  if (node.type !== N.paragraph) return null;
  const a = node.attrs;
  if (a.list) return { type: N.paragraph, attrs: { ...a, checked: false, start: null } };
  if (atEnd && (STYLES[a.style] || {}).keep) return { type: N.paragraph, attrs: { style: "body", align: a.align } };
  return { type: N.paragraph, attrs: { ...a } };
});

export function insertHardBreak(state, dispatch) {
  if (dispatch) dispatch(state.tr.replaceSelectionWith(N.hard_break.create()).scrollIntoView());
  return true;
}
export const hardBreak = chainCommands(exitCode, insertHardBreak);

// insertBlock puts a block node (page break, rule, contents) after the
// current paragraph, splitting it when the caret is in the middle.
export function insertBlock(node) {
  return (state, dispatch) => {
    const { $from } = state.selection;
    if (dispatch) {
      const tr = state.tr;
      if ($from.parent.isTextblock && $from.parentOffset > 0 && $from.parentOffset < $from.parent.content.size) {
        tr.split($from.pos);
        const pos = tr.mapping.map($from.pos) - 1;
        tr.insert(pos, node);
        tr.setSelection(TextSelection.near(tr.doc.resolve(pos + node.nodeSize + 1)));
      } else if ($from.parent.isTextblock && $from.parentOffset === 0 && $from.parent.content.size > 0) {
        const pos = $from.before();
        tr.insert(pos, node);
        tr.setSelection(TextSelection.near(tr.doc.resolve(pos + node.nodeSize + 1)));
      } else {
        const after = $from.parent.isTextblock ? $from.after() : state.selection.to;
        tr.insert(after, node);
        let next = after + node.nodeSize;
        if (next >= tr.doc.content.size || !tr.doc.resolve(next).nodeAfter || !tr.doc.resolve(next).nodeAfter.isTextblock) {
          tr.insert(next, N.paragraph.create({ style: "body" }));
        }
        tr.setSelection(TextSelection.near(tr.doc.resolve(next + 1)));
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

export const insertPageBreak = (s, d) => insertBlock(N.page_break.create())(s, d);
export const insertRule = (s, d) => insertBlock(N.horizontal_rule.create())(s, d);

export function insertText(text) {
  return (state, dispatch) => {
    if (dispatch) dispatch(state.tr.insertText(text).scrollIntoView());
    return true;
  };
}

export function insertInline(node) {
  return (state, dispatch) => {
    if (dispatch) dispatch(state.tr.replaceSelectionWith(node, true).scrollIntoView());
    return true;
  };
}

// linkRange finds the full extent of the link around the caret.
export function linkRange(state) {
  const { $from, from, to, empty } = state.selection;
  if (!empty) {
    let href = null;
    state.doc.nodesBetween(from, to, (n) => { const m = M.link.isInSet(n.marks); if (m && !href) href = m.attrs.href; });
    return { from, to, href };
  }
  const parent = $from.parent;
  const idx = $from.index();
  const at = parent.maybeChild(idx) && M.link.isInSet(parent.child(idx).marks) ? idx
    : idx > 0 && M.link.isInSet(parent.child(idx - 1).marks) ? idx - 1 : -1;
  if (at < 0) return { from, to, href: null };
  const mark = M.link.isInSet(parent.child(at).marks);
  let s = at, e = at + 1;
  while (s > 0 && mark.isInSet(parent.child(s - 1).marks)) s--;
  while (e < parent.childCount && mark.isInSet(parent.child(e).marks)) e++;
  let start = $from.start(), a = start, b;
  for (let i = 0; i < s; i++) a += parent.child(i).nodeSize;
  b = a;
  for (let i = s; i < e; i++) b += parent.child(i).nodeSize;
  return { from: a, to: b, href: mark.attrs.href };
}

export function normalizeHref(href) {
  href = String(href || "").trim();
  if (!href) return "";
  if (/^(javascript|data|vbscript):/i.test(href)) return "";
  if (/^[\w.+-]+@[\w-]+\.[\w.-]+$/.test(href)) return "mailto:" + href;
  if (!/^[a-z][a-z0-9+.-]*:|^#|^\//i.test(href)) return "https://" + href;
  return href;
}

export function setLink(href, text) {
  return (state, dispatch) => {
    const r = linkRange(state);
    href = normalizeHref(href);
    if (dispatch) {
      const tr = state.tr;
      if (r.from === r.to) {
        if (!href) return true;
        const t = text || href.replace(/^mailto:/, "");
        tr.insertText(t, r.from);
        tr.addMark(r.from, r.from + t.length, M.link.create({ href }));
        tr.setSelection(TextSelection.create(tr.doc, r.from + t.length));
        tr.removeStoredMark(M.link);
      } else {
        tr.removeMark(r.from, r.to, M.link);
        if (text != null && text !== state.doc.textBetween(r.from, r.to) && text.trim()) {
          tr.insertText(text, r.from, r.to);
          r.to = r.from + text.length;
        }
        if (href) tr.addMark(r.from, r.to, M.link.create({ href }));
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

export function removeLink(state, dispatch) {
  const r = linkRange(state);
  if (r.from === r.to && !r.href) return false;
  if (dispatch) dispatch(state.tr.removeMark(r.from, r.to, M.link));
  return true;
}

// active summarises the formatting at the selection for the UI.
export function active(state, env) {
  const paras = selectedParagraphs(state);
  const p = paras[0] ? paras[0].node.attrs : {};
  const st = STYLES[p.style] || STYLES.body;
  const sel = state.selection;
  const inTable = (() => { for (let d = sel.$from.depth; d > 0; d--) if (sel.$from.node(d).type.spec.tableRole === "table") return true; return false; })();
  return {
    strong: markActive(state, M.strong), em: markActive(state, M.em), underline: markActive(state, M.underline),
    strike: markActive(state, M.strike), sup: markActive(state, M.sup), sub: markActive(state, M.sub), code: markActive(state, M.code),
    link: markActive(state, M.link),
    font: markAttr(state, M.font, "family") || st.font || env.font,
    size: markAttr(state, M.size, "size") || st.size || env.fontSize,
    color: markAttr(state, M.color, "color"),
    highlight: markAttr(state, M.highlight, "color"),
    style: p.style || "body",
    align: p.align || "left",
    list: p.list || null,
    level: p.level || 0,
    start: p.start,
    indent: p.indent || 0,
    first: p.first || 0,
    before: p.before != null ? p.before : st.before,
    after: p.after != null ? p.after : st.after,
    line: p.line != null ? p.line : st.line,
    image: sel instanceof NodeSelection && sel.node.type === N.image ? sel.node : null,
    inTable,
    empty: sel.empty,
  };
}

// Format painter: copy the marks and paragraph settings at the caret,
// then paste them onto another selection.
export function copyStyle(state) {
  const { $from } = state.selection;
  const marks = (state.selection.empty ? state.storedMarks || $from.marks() : (() => {
    let m = null;
    state.doc.nodesBetween(state.selection.from, state.selection.to, (n) => { if (!m && n.isText) m = n.marks; });
    return m || $from.marks();
  })()).filter((m) => FORMAT_MARKS.includes(m.type.name));
  const p = $from.parent.type === N.paragraph ? $from.parent.attrs : null;
  return { marks, para: p };
}

export function pasteStyle(style, withPara = true) {
  return (state, dispatch) => {
    if (!style) return false;
    if (dispatch) {
      const tr = state.tr;
      const { from, to, empty } = state.selection;
      if (!empty) {
        for (const n of FORMAT_MARKS) tr.removeMark(from, to, M[n]);
        for (const m of style.marks) tr.addMark(from, to, m);
      } else tr.setStoredMarks(style.marks);
      if (withPara && style.para) {
        for (const { node, pos } of selectedParagraphs(state)) {
          const p = style.para;
          tr.setNodeMarkup(pos, null, { ...node.attrs, style: p.style, align: p.align, indent: p.indent, first: p.first, before: p.before, after: p.after, line: p.line });
        }
      }
      dispatch(tr);
    }
    return true;
  };
}

export function changeFontSize(delta, env) {
  return (state, dispatch) => {
    const a = active(state, env);
    const sizes = [6, 7, 8, 9, 10, 10.5, 11, 12, 13, 14, 16, 18, 20, 22, 24, 28, 32, 36, 40, 48, 60, 72, 96];
    const cur = +a.size || 11;
    let next = delta > 0 ? sizes.find((s) => s > cur) || cur + 12 : [...sizes].reverse().find((s) => s < cur) || Math.max(4, cur - 1);
    return setMark("size", { size: next })(state, dispatch);
  };
}

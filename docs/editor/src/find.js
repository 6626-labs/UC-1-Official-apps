// Find and replace: highlights matches with decorations and replaces them
// keeping the formatting of each match's first character.
import { Plugin, PluginKey, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

export const findKey = new PluginKey("find");
const MAX = 5000;

export function buildRegex(q) {
  if (!q.text) return null;
  let src = q.regex ? q.text : q.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (q.word) src = `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`;
  try {
    return new RegExp(src, "gu" + (q.matchCase ? "" : "i"));
  } catch {
    return undefined;
  }
}

// findMatches searches each textblock's text. Inline atoms count as one
// placeholder character so positions stay exact.
export function findMatches(doc, re) {
  const out = [];
  if (!re) return out;
  doc.descendants((node, pos) => {
    if (out.length >= MAX) return false;
    if (!node.isTextblock) return true;
    let text = "";
    node.forEach((child) => { text += child.isText ? child.text : "￼"; });
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) && out.length < MAX) {
      if (m[0].length === 0) { re.lastIndex++; continue; }
      out.push({ from: pos + 1 + m.index, to: pos + 1 + m.index + m[0].length, groups: m });
    }
    return false;
  });
  return out;
}

export function findPlugin() {
  return new Plugin({
    key: findKey,
    state: {
      init: () => ({ query: null, matches: [], current: -1, decos: DecorationSet.empty }),
      apply(tr, s) {
        const meta = tr.getMeta(findKey);
        let { query, current } = s;
        if (meta) {
          if ("query" in meta) query = meta.query;
          if ("current" in meta) current = meta.current;
        } else if (!tr.docChanged || !query) {
          return s;
        }
        const re = query ? buildRegex(query) : null;
        const matches = re ? findMatches(tr.doc, re) : [];
        if (meta && meta.near != null) {
          current = matches.findIndex((m) => m.from >= meta.near);
          if (current < 0) current = matches.length ? 0 : -1;
        }
        if (current >= matches.length) current = matches.length ? 0 : -1;
        const decos = DecorationSet.create(tr.doc, matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === current ? "find-hit cur" : "find-hit" })));
        return { query, matches, current, decos, invalid: re === undefined };
      },
    },
    props: { decorations: (state) => findKey.getState(state).decos },
  });
}

export function setQuery(view, query) {
  view.dispatch(view.state.tr.setMeta(findKey, { query, near: view.state.selection.from }).setMeta("addToHistory", false));
}

export function step(view, dir) {
  const s = findKey.getState(view.state);
  if (!s.matches.length) return;
  const cur = (s.current + dir + s.matches.length) % s.matches.length;
  const m = s.matches[cur];
  view.dispatch(view.state.tr.setMeta(findKey, { current: cur }).setSelection(TextSelection.create(view.state.doc, m.from, m.to)).scrollIntoView());
}

function expand(rep, m, regex) {
  if (!regex) return rep;
  return rep.replace(/\$(\d|&)/g, (_, g) => (g === "&" ? m.groups[0] : m.groups[+g] || ""));
}

export function replaceOne(view, rep) {
  const s = findKey.getState(view.state);
  if (s.current < 0) return;
  const m = s.matches[s.current];
  const marks = view.state.doc.resolve(m.from + 1).marks();
  const text = expand(rep, m, s.query.regex);
  const tr = view.state.tr;
  if (text) tr.replaceWith(m.from, m.to, view.state.schema.text(text, marks)); else tr.delete(m.from, m.to);
  tr.setMeta(findKey, { near: m.from + text.length });
  view.dispatch(tr);
}

export function replaceAll(view, rep) {
  const s = findKey.getState(view.state);
  if (!s.matches.length) return 0;
  const tr = view.state.tr;
  for (let i = s.matches.length - 1; i >= 0; i--) {
    const m = s.matches[i];
    const marks = view.state.doc.resolve(m.from + 1).marks();
    const text = expand(rep, m, s.query.regex);
    if (text) tr.replaceWith(m.from, m.to, view.state.schema.text(text, marks)); else tr.delete(m.from, m.to);
  }
  view.dispatch(tr);
  return s.matches.length;
}

// Markdown-style autoformat and smart punctuation, as input rules.
import { InputRule, inputRules } from "prosemirror-inputrules";
import { schema } from "./schema.js";

const M = schema.marks;

function paraRule(re, attrsFn) {
  return new InputRule(re, (state, match, start, end) => {
    const $s = state.doc.resolve(start);
    const node = $s.parent;
    if (node.type !== schema.nodes.paragraph || $s.parentOffset !== 0) return null;
    const attrs = attrsFn(match, node.attrs);
    if (!attrs) return null;
    return state.tr.delete(start, end).setNodeMarkup($s.before(), null, { ...node.attrs, ...attrs });
  });
}

function markRule(re, markType) {
  return new InputRule(re, (state, match, start, end) => {
    const inner = match[2];
    if (!inner || /^\s|\s$/.test(inner)) return null;
    const lead = match[1] || "";
    const s = start + lead.length;
    const tr = state.tr.replaceWith(s, end, schema.text(inner, state.doc.resolve(s).marks()));
    tr.addMark(s, s + inner.length, markType.create());
    tr.removeStoredMark(markType);
    return tr;
  });
}

function textRule(re, text, enabled) {
  return new InputRule(re, (state, match, start, end) => {
    if (!enabled()) return null;
    const insert = typeof text === "function" ? text(match) : text;
    const lead = match[1] && typeof text !== "function" ? match[1] : "";
    return state.tr.insertText(lead + insert, start, end);
  });
}

export function autoformat(settings) {
  const smart = () => settings().smartQuotes !== false;
  const rules = [
    paraRule(/^(#{1,4})\s$/, (m) => ({ style: "h" + m[1].length, list: null })),
    paraRule(/^\s*([-*•])\s$/, (m, a) => (a.list ? null : { list: "bullet", style: "body" })),
    paraRule(/^(\d{1,3})[.)]\s$/, (m, a) => (a.list ? null : { list: "number", start: +m[1] === 1 ? null : +m[1], style: "body" })),
    paraRule(/^\[( |x)?\]\s$/i, (m) => ({ list: "check", checked: (m[1] || "").toLowerCase() === "x", style: "body" })),
    paraRule(/^>\s$/, () => ({ style: "quote" })),
    paraRule(/^```$/, () => ({ style: "code" })),
    new InputRule(/^(?:---|\*\*\*|___)$/, (state, match, start, end) => {
      const $s = state.doc.resolve(start);
      if ($s.parent.content.size !== end - start) return null;
      const pos = $s.before();
      return state.tr.replaceWith(pos, $s.after(), [schema.nodes.horizontal_rule.create(), schema.nodes.paragraph.create()]);
    }),
    markRule(/(^|[^*])\*\*([^*]+)\*\*$/, M.strong),
    markRule(/(^|[^_\w])__([^_]+)__$/, M.strong),
    markRule(/(^|[^*\w])\*([^*]+)\*$/, M.em),
    markRule(/(^|[^_\w])_([^_]+)_$/, M.em),
    markRule(/(^|[^~])~~([^~]+)~~$/, M.strike),
    markRule(/(^|[^`])`([^`]+)`$/, M.code),
    textRule(/(\S)--$/, "—", smart),
    textRule(/\.\.\.$/, "…", smart),
    textRule(/\(c\)$/i, "©", smart),
    textRule(/\(tm\)$/i, "™", smart),
    textRule(/->$/, "→", smart),
    textRule(/(?:^|[\s{[(<'"‘“])(")$/, (m) => m[0].slice(0, -1) + "“", smart),
    textRule(/"$/, "”", smart),
    textRule(/(?:^|[\s{[(<'"‘“])(')$/, (m) => m[0].slice(0, -1) + "‘", smart),
    textRule(/'$/, "’", smart),
  ];
  return inputRules({ rules });
}

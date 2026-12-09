// The SQL editor for the Database app: CodeMirror 6 with SQLite keywords,
// highlighting in the shared syntax colours, and completion of the names in
// the open database. Built into static/sql-editor.js; the page uses window.SqlEditor.
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching } from "@codemirror/language";
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { sql, SQLite } from "@codemirror/lang-sql";
import { tags as t } from "@lezer/highlight";

const style = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: "var(--tk-keyword)" },
  { tag: [t.string], color: "var(--tk-string)" },
  { tag: [t.number], color: "var(--tk-number)" },
  { tag: [t.comment], color: "var(--tk-comment)" },
  { tag: [t.function(t.variableName)], color: "var(--tk-function)" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "13px", color: "var(--text)", backgroundColor: "var(--surface)" },
  ".cm-content": { fontFamily: "var(--mono)", padding: "10px 0" },
  ".cm-gutters": { backgroundColor: "var(--surface-2)", color: "var(--muted)", border: "none" },
  ".cm-activeLine": { backgroundColor: "var(--fill)" },
  "&.cm-focused": { outline: "none" },
  ".cm-tooltip": { backgroundColor: "var(--surface)", color: "var(--text)", border: "none", boxShadow: "var(--shadow-pop)" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: "var(--tint)", color: "var(--accent)" },
});

// completeNames offers the names of the open database and SQL keywords.
function completeNames(names) {
  return (context) => {
    const word = context.matchBefore(/[\w"]*/);
    if (!word || (word.from === word.to && !context.explicit)) return null;
    return {
      from: word.from,
      options: names().map((label) => ({ label, type: "variable" })),
      validFor: /^[\w"]*$/,
    };
  };
}

// create mounts the editor in parent. Options: doc (text), names() (the
// names to offer), onChange(text), onRun(), onCancel().
export function create(parent, { doc, names, onChange, onRun, onCancel }) {
  return new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        lineNumbers(),
        history(),
        bracketMatching(),
        closeBrackets(),
        indentOnInput(),
        highlightActiveLine(),
        sql({ dialect: SQLite, upperCaseKeywords: true }),
        autocompletion({ override: [completeNames(names)] }),
        syntaxHighlighting(style),
        theme,
        keymap.of([
          ...completionKeymap,
          { key: "Mod-Enter", run: () => (onRun(), true) },
          { key: "Escape", run: () => (onCancel(), true) },
          ...closeBracketsKeymap,
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) onChange(u.state.doc.toString());
        }),
        EditorView.contentAttributes.of({ "aria-label": "SQL", spellcheck: "false" }),
      ],
    }),
  });
}

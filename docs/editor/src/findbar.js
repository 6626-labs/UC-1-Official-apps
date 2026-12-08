// The find and replace bar above the page.
import { h, tip, toast } from "./ui.js";
import { icon } from "./icons.js";
import { findKey, setQuery, step, replaceOne, replaceAll } from "./find.js";

export function openFind(ed, opts = {}) {
  if (ed.findBar) {
    if (opts.step) step(ed.view, opts.step);
    const i = ed.findBar.querySelector("input");
    i.focus();
    i.select();
    return;
  }
  const sel = ed.view.state.selection;
  const initial = sel.empty ? "" : ed.view.state.doc.textBetween(sel.from, sel.to, " ").slice(0, 200);
  const q = { text: initial, matchCase: false, word: false, regex: false };
  const input = h("input.find-in", { type: "search", placeholder: "Find", value: initial, "aria-label": "Find" });
  const rep = h("input.find-in", { type: "text", placeholder: "Replace with", "aria-label": "Replace with" });
  const count = h("span.find-count", { role: "status", "aria-live": "polite" });
  const opt = (k, label, text) => {
    const b = h("button.find-opt", { type: "button", "aria-pressed": "false", onclick: () => { q[k] = !q[k]; b.classList.toggle("on", q[k]); b.setAttribute("aria-pressed", q[k]); apply(); } }, text);
    tip(b, label);
    return b;
  };
  const iconBtn = (name, label, fn) => { const b = h("button.tb", { type: "button", onclick: fn }); b.innerHTML = icon(name); tip(b, label); return b; };
  const apply = () => { q.text = input.value; setQuery(ed.view, { ...q }); upd(); };
  const upd = () => {
    const s = findKey.getState(ed.view.state);
    if (s.invalid) count.textContent = "Pattern not valid";
    else if (!q.text) count.textContent = "";
    else count.textContent = s.matches.length ? `${s.current + 1} of ${s.matches.length}${s.matches.length >= 5000 ? "+" : ""}` : "No matches";
  };
  input.addEventListener("input", apply);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); step(ed.view, e.shiftKey ? -1 : 1); upd(); }
    if (e.key === "Escape") { e.preventDefault(); close(); }
  });
  rep.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); replaceOne(ed.view, rep.value); upd(); }
    if (e.key === "Escape") { e.preventDefault(); close(); }
  });
  const close = () => {
    setQuery(ed.view, null);
    bar.remove();
    ed.findBar = null;
    off();
    ed.view.focus();
  };
  const bar = h("div.findbar", { role: "search" },
    h("div.find-row", input, count, opt("matchCase", "Match case", "Aa"), opt("word", "Whole words", "ab|"), opt("regex", "Regular expression", ".*"),
      iconBtn("chevronUp", "Previous (⇧↩)", () => { step(ed.view, -1); upd(); }), iconBtn("chevronDown", "Next (↩)", () => { step(ed.view, 1); upd(); })),
    h("div.find-row", rep,
      h("button.quiet.small-btn", { type: "button", onclick: () => { replaceOne(ed.view, rep.value); upd(); } }, "Replace"),
      h("button.quiet.small-btn", { type: "button", onclick: () => { const n = replaceAll(ed.view, rep.value); upd(); toast(n ? `Replaced ${n}.` : "Nothing to replace."); } }, "Replace all"),
      iconBtn("close", "Close (Esc)", close)));
  bar.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } });
  const off = ed.on(() => upd());
  ed.findSlot.append(bar);
  ed.findBar = bar;
  input.focus();
  input.select();
  if (initial) apply();
}

// Commands: everything the workbench can do, with an id, a title for the
// command palette and an optional key binding. Browser-reserved keys
// (Ctrl+W, Ctrl+N, Ctrl+Tab) use Alt instead.

const cmds = new Map();
const byKey = new Map();

// command registers one command.
//   key: "Mod+Shift+p" (several separated by "|"); inInput: also when typing
//   in a text field outside the editor.
export function command(id, title, run, { key, category, inInput = true, hidden = false } = {}) {
  cmds.set(id, { id, title, run, key: key ? key.split("|")[0] : "", category, inInput, hidden });
  if (key) for (const k of key.split("|")) byKey.set(k, id);
}

export function run(id, ...args) {
  const c = cmds.get(id);
  if (c) return c.run(...args);
}

export function allCommands() {
  return [...cmds.values()].filter((c) => !c.hidden);
}

export function keyOf(id) { return cmds.get(id)?.key || ""; }

function keyFromEvent(e) {
  let k = e.key;
  if (/^Key[A-Z]$/.test(e.code)) k = e.code.slice(3).toLowerCase();
  else if (/^Digit\d$/.test(e.code)) k = e.code.slice(5);
  else if (k.length === 1) k = k.toLowerCase();
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push("Mod");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(k);
  return parts.join("+");
}

// installKeys routes key presses to commands before the browser or the
// editor sees them.
export function installKeys() {
  window.addEventListener("keydown", (e) => {
    if (document.querySelector(".modal")) return;
    const id = byKey.get(keyFromEvent(e));
    if (!id) return;
    const c = cmds.get(id);
    const t = e.target;
    const typing = t instanceof HTMLElement && (t.matches("input, textarea, select") || (t.isContentEditable && !t.closest(".cm-editor")));
    if (typing && !c.inInput) return;
    // Inside the find widget and the quick pick, plain Alt keys are theirs.
    if (t instanceof HTMLElement && t.closest(".find, .qp") && e.altKey && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    c.run();
  }, true);
}

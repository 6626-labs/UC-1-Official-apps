// The library, and opening a diagram in the right editor.
import * as api from "./api.js";
import { el, button, toast, pick, select } from "./ui.js";
import * as templates from "./templates.js";
import { icon } from "./icons.js";
import { textEditor, extractMermaid } from "./text-editor.js";
import { canvasEditor } from "./canvas-editor.js";
import { clean } from "./model.js";

const app = document.getElementById("app");
let leave = () => true;

async function create(name, kind, content) {
  try {
    const d = await api.create(name, kind, content);
    location.hash = d.id;
  } catch (e) {
    toast(e.message, true);
  }
}

async function importFile() {
  const file = await pick(".mmd,.mermaid,.md,.txt,.json");
  if (!file) return;
  const source = await file.text();
  const name = file.name.replace(/\.(canvas\.json|json|mmd|mermaid|md|txt)$/i, "") || "Imported";
  if (/\.json$/i.test(file.name)) {
    try { await create(name, "canvas", JSON.stringify(clean(source))); } catch { toast("That is not a canvas file", true); }
  } else await create(name, "text", extractMermaid(source));
}

async function library() {
  const docs = await api.list();
  const search = el("input", { type: "search", placeholder: "Search your diagrams", ariaLabel: "Search your diagrams" });
  const rows = el("div", { className: "docs" });
  const tabs = el("div", { className: "tabs" });
  let trash = false;
  const act = async (fn) => {
    try { await fn(); } catch (e) { toast(e.message, true); }
    route();
  };
  const draw = () => {
    const q = search.value.toLowerCase();
    const shown = docs.filter((d) => !!d.trashed === trash && d.name.toLowerCase().includes(q));
    tabs.replaceChildren(
      button(`Diagrams ${docs.filter((d) => !d.trashed).length}`, () => { trash = false; draw(); }, trash ? "" : "on"),
      button(`Recently deleted ${docs.filter((d) => d.trashed).length}`, () => { trash = true; draw(); }, trash ? "on" : ""));
    rows.replaceChildren(...shown.map((d) => {
      let armed = false;
      const forever = button("Delete forever", () => {
        if (!armed) { armed = true; forever.textContent = "Click again to delete"; return; }
        act(() => api.remove(d.id));
      });
      return el("article", {},
        el("button", { type: "button", className: "open", onclick: () => !trash && (location.hash = d.id) },
          icon(d.kind === "text" ? "text doc" : "canvas doc"),
          el("span", {}, el("strong", { textContent: d.name }), el("small", { textContent: `${d.kind === "text" ? "Text diagram" : "Canvas"} · ${new Date(d.updated).toLocaleString()}` }))),
        ...(trash ? [button("Restore", () => act(() => api.update(d.id, { trashed: false }))), forever]
          : [button("Delete", () => act(() => api.update(d.id, { trashed: true })))]));
    }));
    if (!shown.length) rows.append(el("p", { className: "empty", textContent: trash ? "Nothing here." : q ? "No diagram matches." : "No diagrams yet. Pick a starting point above." }));
  };
  search.oninput = draw;
  const card = (title, blurb, onclick) => el("button", { type: "button", className: "card", onclick },
    icon(title), el("strong", { textContent: title }), el("span", { textContent: blurb }));

  const withImportIcon = (b) => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg"), path = document.createElementNS(ns, "path");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("class", "uc-i");
    svg.setAttribute("aria-hidden", "true");
    path.setAttribute("d", "M8 2v8M4.5 7 8 10.5 11.5 7M3 13.5h10");
    svg.append(path);
    b.prepend(svg);
    return b;
  };
  app.replaceChildren(el("div", { className: "library" },
    el("div", { className: "actions toolbar" }, search, withImportIcon(button("Import a file", importFile))),
    el("h2", { textContent: "Drag and drop" }),
    el("div", { className: "cards" }, ...templates.canvas.map(([title, blurb, content]) => card(title, blurb, () => create(title === "Blank canvas" ? "Untitled canvas" : title, "canvas", JSON.stringify(content))))),
    el("h2", { textContent: "Written as text" }),
    el("div", { className: "cards" }, ...templates.text.map(([title, blurb, content]) => card(title, blurb, () => create(title, "text", content)))),
    el("h2", { textContent: "Your diagrams" }), tabs, rows));
  draw();
}

async function editor(id) {
  let doc = await api.get(id);
  const title = el("input", { value: doc.name, ariaLabel: "Diagram name", className: "title" });
  const status = el("span", { className: "hint" });
  const body = el("div", { className: "work" });
  let value = doc.content, saved = doc.content, timer = 0, saving = Promise.resolve(), failed = "";

  const show = () => (status.textContent = failed || (value === saved ? "Saved on UC-1" : "Saving…"));
  // Saves run one after another so revisions never race.
  const flush = () => (saving = saving.then(async () => {
    if (value === saved && !failed) return;
    const sending = value;
    try {
      doc = await api.update(id, { content: sending, revision: doc.revision });
      saved = sending;
      failed = "";
    } catch (e) {
      failed = "Not saved: " + e.message;
    }
    show();
  }));
  const onChange = (next) => {
    value = next;
    show();
    clearTimeout(timer);
    timer = setTimeout(flush, 700);
  };
  title.onchange = async () => {
    try { doc = await api.update(id, { name: title.value }); title.value = doc.name; } catch (e) { toast(e.message, true); title.value = doc.name; }
  };
  const history = select(["Earlier versions…"]);
  history.ariaLabel = "Earlier versions";
  let old = [];
  history.onfocus = async () => {
    try {
      await flush();
      old = await api.versions(id);
      history.replaceChildren(el("option", { textContent: old.length ? "Earlier versions…" : "No earlier versions yet" }),
        ...old.map((v, i) => el("option", { value: String(i), textContent: `Version ${v.revision} · ${new Date(v.updated).toLocaleString()}` })));
    } catch (e) { toast(e.message, true); }
  };
  let current = null;
  const open = (content) => {
    current?.destroy();
    const make = doc.kind === "canvas" ? canvasEditor : textEditor;
    current = make(body, { content, name: () => title.value || "diagram", onChange });
  };
  history.onchange = () => {
    const v = old[Number(history.value)];
    history.selectedIndex = 0;
    history.blur();
    if (v && confirm(`Bring back version ${v.revision}? The present one is kept in the history.`)) {
      open(v.content);
      onChange(v.content);
    }
  };

  app.replaceChildren(el("div", { className: "editor" },
    el("header", { className: "toolbar" }, button("← Diagrams", () => (location.hash = "")), title, status, el("span", { className: "spacer" }), history,
      button("Duplicate", async () => { await flush(); create(title.value + " copy", doc.kind, value); })),
    body));
  open(doc.content);
  show();
  return (quiet) => {
    clearTimeout(timer);
    if (quiet) { flush(); return value === saved; }
    flush();
    current?.destroy();
    return true;
  };
}

async function route() {
  const id = location.hash.slice(1);
  try {
    leave();
    leave = () => true;
    if (id) leave = await editor(id);
    else await library();
  } catch (e) {
    app.replaceChildren(el("div", { className: "library" }, el("p", { className: "empty", textContent: e.message }), button("Back", () => { location.hash = ""; route(); }, "primary")));
  }
}

window.addEventListener("hashchange", route);
window.addEventListener("beforeunload", (e) => { if (!leave(true)) e.preventDefault(); });
route();

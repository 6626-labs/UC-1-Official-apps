// Entry point: routes between the library and the editor with ?doc=<id>.
import "./style.css";
import { api } from "./api.js";
import { Library, } from "./library.js";
import { Editor } from "./editor.js";
import { h, toast, menu } from "./ui.js";
import { contextMenu } from "./context.js";

const root = document.getElementById("app");
let user = "owner";
let screen = null;

async function show() {
  const id = new URLSearchParams(location.search).get("doc");
  if (screen && screen.flush) await screen.flush();
  if (screen) screen.destroy();
  screen = null;
  root.replaceChildren();
  if (id) await openEditor(id);
  else screen = new Library(root, { open: (docId) => go(docId) });
}

async function openEditor(id) {
  root.append(h("p.boot", "Opening…"));
  let res;
  try {
    res = await api.read(id);
  } catch (err) {
    root.replaceChildren(h("div.lib-empty", h("p", err.status === 404 ? "This document no longer exists." : err.message), h("button", { type: "button", onclick: () => go(null) }, "Show all documents")));
    return;
  }
  root.replaceChildren();
  screen = new Editor(root, res.meta, res.doc, user, {
    onBack: () => go(null),
    reopen: (docId) => { screen.dirty = false; show(); },
    contextMenu,
  });
  root.editor = screen; // for debugging from the browser console
}

function go(id) {
  const url = id ? `./?doc=${encodeURIComponent(id)}` : "./";
  history.pushState(null, "", url);
  show();
}

addEventListener("popstate", () => show());

(async () => {
  try { user = (await api.me()).user || "owner"; } catch { /* offline: keep default */ }
  await show();
})();

export { toast, menu };

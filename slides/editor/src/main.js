// UC-1 Slides: the presentation app. The UC-1 stores decks; editing,
// presenting and file conversion run in this browser.
import "./style.css";
import { Library } from "./library.js";
import { injectSlideCss } from "./render.js";
import { api } from "./api.js";
import { h } from "./dom.js";

const root = document.getElementById("app");
let editor = null;
injectSlideCss();

function params() {
  return new URLSearchParams(location.search);
}

async function route() {
  const p = params();
  const id = p.get("deck");
  if (editor) { editor.destroy(); editor = null; }
  document.body.classList.toggle("in-editor", !!id && p.get("view") !== "presenter");
  if (id && p.get("view") === "presenter") {
    const { runPresenter } = await import("./present.js");
    return runPresenter(root, id, p.get("rehearse") === "1");
  }
  if (id) return openDeck(id);
  new Library(root, (deckId) => go(deckId));
}

function go(id) {
  history.pushState(null, "", id ? "?deck=" + encodeURIComponent(id) : "./");
  route();
}

async function openDeck(id) {
  root.replaceChildren(h("p", { class: "loading" }, "Opening the deck…"));
  try {
    const [{ deck, rev }, lib] = await Promise.all([api.deck(id), api.library()]);
    const entry = lib.decks.find((d) => d.id === id);
    if (entry && entry.deleted) throw new Error("This deck is in Recently deleted. Restore it from the library to open it.");
    const { Editor } = await import("./editor.js");
    editor = new Editor(root, id, deck, rev, entry, () => { editor = null; go(null); });
  } catch (e) {
    root.replaceChildren(h("div", { class: "loading" }, h("p", { class: "err" }, e.message), h("p", {}, h("a", { href: "./", onclick: (ev) => { ev.preventDefault(); go(null); } }, "Back to all decks"))));
  }
}

addEventListener("popstate", () => {
  if (editor && editor.saveState !== "saved") editor.save();
  route();
});

route().catch((e) => {
  console.error(e);
  root.textContent = "Slides could not start: " + e.message;
});

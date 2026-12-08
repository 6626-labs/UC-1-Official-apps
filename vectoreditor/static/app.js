// The library, and opening a drawing in the editor.
import * as api from "./api.js";
import * as io from "./io.js";
import * as model from "./model.js";
import * as gen from "./generate.js";
import { el, button, toast, pick, labelled } from "./ui.js";
import { choose, num } from "./forms.js";
import { editor } from "./editor.js";
import { dialog } from "./dialog.js";

const app = document.getElementById("app");
let leave = null; // closes the open editor
let currentFolder = "";

const guard = async (fn) => {
  try { await fn(); } catch (e) { toast(e.message, true); }
};

async function open(file) {
  if (!file) return;
  toast("Opening…");
  await guard(async () => { location.hash = await io.projectFromFile(file, currentFolder); });
}

function blank() {
  const name = el("input", { value: "Untitled", maxLength: 200 });
  const w = num(800, null, { min: 0 }), h = num(600, null, { min: 0 });
  const unit = choose(Object.keys(model.UNITS), "px");
  const preset = choose([["", "Custom"], ...model.PRESETS.map((p, i) => [String(i), p[0]])], "", (v) => {
    if (v === "") return;
    [, w.value, h.value, unit.value] = model.PRESETS[+v];
  });
  dialog("New drawing", [labelled("Name", name), labelled("Preset", preset), labelled("Units", unit), labelled("Width", w), labelled("Height", h)], "Create", async () => {
    const width = model.fromUnit(+w.value, unit.value), height = model.fromUnit(+h.value, unit.value);
    if (!(width >= 1 && height >= 1 && width <= 20000 && height <= 20000)) throw new Error("Each side must be between 1 and 20000 pixels");
    const doc = model.newDoc(width, height, unit.value);
    if (width <= 128 && height <= 128) doc.grid = 1;
    location.hash = await io.create(name.value.trim() || "Untitled", doc, [], currentFolder);
  });
}

function fromTemplate() {
  const kind = choose(gen.TEMPLATES, gen.TEMPLATES[0]);
  dialog("New from a template", [labelled("Template", kind)], "Create", async () => {
    location.hash = await io.create(kind.value, gen.template(kind.value), [], currentFolder);
  });
}

// The shared library icons: new, import, and the empty-screen box.
const GLYPH = { new: "M8 3v10M3 8h10", import: "M8 2v8M4.5 7 8 10.5 11.5 7M3 13.5h10", box: "M4.5 2.5h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM2.5 6.5h11M6.5 6.5v7" };
function glyph(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "uc-i");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", GLYPH[name]);
  svg.append(path);
  return svg;
}
const withIcon = (b, name) => { b.prepend(glyph(name)); return b; };

async function library() {
  const docs = await api.list();
  const search = el("input", { type: "search", placeholder: "Search drawings", ariaLabel: "Search drawings" });
  const grid = el("div", { className: "projects" });
  const tabs = el("div", { className: "tabs" });
  let trash = false;
  const act = (fn) => guard(fn).then(route);
  const folderBar = el("div", { className: "folders" });
  const move = (d) => {
    const name = el("input", { value: d.folder || "", maxLength: 100, placeholder: "Leave empty for none" });
    dialog("Move to folder", [labelled("Folder name", name)], "Move", async () => { await api.update(d.id, { folder: name.value }); route(); });
  };
  const rename = (d) => {
    const name = el("input", { value: d.name, maxLength: 200 });
    dialog("Rename", [labelled("Name", name)], "Rename", async () => { await api.update(d.id, { name: name.value }); route(); });
  };
  const draw = () => {
    const q = search.value.toLowerCase();
    const folders = [...new Set(docs.filter((d) => !d.trashed && d.folder).map((d) => d.folder))].sort();
    if (!folders.includes(currentFolder)) currentFolder = "";
    folderBar.replaceChildren(...(folders.length && !trash ? [["", "All"], ...folders.map((f) => [f, f])].map(([f, label]) => button(label, () => { currentFolder = f; draw(); }, f === currentFolder ? "on" : "")) : []));
    const shown = docs.filter((d) => !!d.trashed === trash && d.name.toLowerCase().includes(q) && (trash || !currentFolder || d.folder === currentFolder));
    const tab = (label, on, value) => button(label, () => { trash = value; draw(); }, on ? "on" : "");
    tabs.replaceChildren(
      tab(`Drawings ${docs.filter((d) => !d.trashed).length}`, !trash, false),
      tab(`Recently deleted ${docs.filter((d) => d.trashed).length}`, trash, true));
    grid.replaceChildren(...shown.map((d) => {
      let armed = false;
      const forever = button("Delete forever", () => {
        if (!armed) { armed = true; forever.textContent = "Click again to delete"; return; }
        act(() => api.remove(d.id));
      });
      const picture = el("button", { type: "button", className: "thumb", ariaLabel: "Open " + d.name, onclick: () => !trash && (location.hash = d.id) });
      if (d.thumb) picture.append(el("img", { src: d.thumb, alt: "" }));
      return el("article", {}, picture,
        el("strong", { textContent: d.name }), el("small", { textContent: (d.folder ? d.folder + " · " : "") + new Date(d.updated).toLocaleString() }),
        el("div", { className: "row" }, ...(trash
          ? [button("Restore", () => act(() => api.update(d.id, { trashed: false }))), forever]
          : [button("Rename", () => rename(d)), button("Folder", () => move(d)), button("Delete", () => act(() => api.update(d.id, { trashed: true })))])));
    }));
    if (!shown.length) {
      grid.append(trash || q
        ? el("p", { className: "empty", textContent: trash ? "Nothing here." : "No drawing matches." })
        : el("div", { className: "blank" }, glyph("box"), el("p", { textContent: "No drawings here yet." }),
          el("div", {}, button("New drawing", blank, "primary"), button("Open a file", async () => open(await pick(io.ACCEPT))))));
    }
  };
  search.oninput = draw;

  app.replaceChildren(el("div", { className: "library" },
    el("div", { className: "actions toolbar" },
      search,
      withIcon(button("Open a file", async () => open(await pick(io.ACCEPT))), "import"),
      withIcon(button("From a template", fromTemplate), "import"),
      withIcon(button("New drawing", blank, "primary"), "new")),
        tabs, folderBar, grid));
  draw();
}

let routing = Promise.resolve();
function route() {
  routing = routing.then(async () => {
    if (leave) {
      const close = leave;
      leave = null;
      await close();
    }
    document.querySelectorAll("dialog").forEach((d) => d.remove());
    const id = location.hash.slice(1);
    document.body.classList.toggle("editing", !!id);
    try {
      if (id) leave = await editor(app, id);
      else await library();
    } catch (e) {
      toast(e.message, true);
      console.error(e);
      if (id) location.hash = "";
    }
  });
}

// In the library, paste and drop make a new drawing.
addEventListener("paste", (e) => {
  if (location.hash.length > 1 || document.querySelector("dialog[open]")) return;
  const file = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
  const svg = e.clipboardData.getData("text/plain");
  if (file) open(file);
  else if (/<svg[\s>]/.test(svg)) open(new File([svg], "Pasted.svg", { type: "image/svg+xml" }));
});
addEventListener("dragover", (e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); });
addEventListener("drop", (e) => {
  if (!e.dataTransfer.types.includes("Files")) return;
  e.preventDefault();
  if (location.hash.length <= 1) open(e.dataTransfer.files[0]);
});
addEventListener("hashchange", route);
route();

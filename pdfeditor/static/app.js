// The library, and switching between it and the editor.
import { load, PDF } from "./engine.js";
import * as api from "./api.js";
import { el, button, toast, pick, size } from "./ui.js";
import { openEditor } from "./editor.js";

const app = document.getElementById("app");
let engine = null;
let leave = () => true;

const ready = () => (engine ||= fetch("static/engine/pdfium.wasm").then((r) => {
  if (!r.ok) throw new Error("The PDF engine could not be loaded");
  return r.arrayBuffer();
}).then((wasm) => load(wasm)).catch((e) => { engine = null; throw e; }));

const stem = (name) => name.replace(/\.pdf$/i, "");

async function add(name, bytes) {
  const doc = await api.create(name);
  await api.save(doc.id, bytes, 0, "Added");
  return doc.id;
}

async function upload(files) {
  let last = "";
  for (const file of files) {
    try {
      if (file.size > 200 * 1024 * 1024) throw new Error("it is over 200 MB");
      const bytes = new Uint8Array(await file.arrayBuffer());
      toast(`Adding ${file.name}…`);
      last = await add(file.name, bytes);
    } catch (e) {
      toast(`${file.name}: ${e.message}`, true);
    }
  }
  if (files.length === 1 && last) location.hash = last;
  else route();
}

// Pictures become one page each.
async function fromImages(files) {
  await ready();
  const pdf = PDF.blank();
  try {
    for (const [i, file] of files.entries()) {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
      const canvas = el("canvas", { width: bitmap.width * scale, height: bitmap.height * scale });
      const c = canvas.getContext("2d");
      c.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const width = 612, height = Math.round((612 * canvas.height) / canvas.width);
      if (i) pdf.insertBlank(i, width, height);
      else { pdf.insertBlank(0, width, height); pdf.remove([1]); }
      pdf.addImage(i, c.getImageData(0, 0, canvas.width, canvas.height), { x: 0, y: 0, w: width, h: height });
    }
    location.hash = await add(stem(files[0].name) + ".pdf", pdf.save());
  } finally {
    pdf.close();
  }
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
  const search = el("input", { type: "search", placeholder: "Search your documents", ariaLabel: "Search your documents" });
  const rows = el("div", { className: "docs" });
  let trash = false;
  const tabs = el("div", { className: "tabs" });

  const act = async (fn) => {
    try { await fn(); } catch (e) { toast(e.message, true); }
    route();
  };
  const addPDF = async () => { const f = await pick("application/pdf,.pdf"); if (f) upload([f]); };
  const newPDF = () => act(async () => {
    await ready();
    const pdf = PDF.blank();
    try { location.hash = await add("Untitled.pdf", pdf.save()); } finally { pdf.close(); }
  });
  const picturePDF = async () => { const f = await pick("image/*"); if (f) act(() => fromImages([f])); };
  const draw = () => {
    const q = search.value.toLowerCase();
    const shown = docs.filter((d) => !!d.trashed === trash && d.name.toLowerCase().includes(q));
    tabs.replaceChildren(
      button(`Documents ${docs.filter((d) => !d.trashed).length}`, () => { trash = false; draw(); }, trash ? "tab" : "tab on"),
      button(`Recently deleted ${docs.filter((d) => d.trashed).length}`, () => { trash = true; draw(); }, trash ? "tab on" : "tab"));
    rows.replaceChildren(...shown.map((d) => {
      const latest = d.versions.at(-1);
      let armed = false;
      const forever = button("Delete forever", () => {
        if (!armed) { armed = true; forever.textContent = "Click again to delete"; return; }
        act(() => api.remove(d.id));
      }, "quiet");
      return el("article", {},
        el("button", { type: "button", className: "open", onclick: () => !trash && (location.hash = d.id) },
          el("span", { className: "sheet", textContent: "PDF" }),
          el("span", {}, el("strong", { textContent: d.name }),
            el("small", { textContent: `${size(latest.size)} · version ${latest.n} · ${new Date(d.updated).toLocaleString()}` }))),
        ...(trash
          ? [button("Restore", () => act(() => api.change(d.id, { trashed: false })), "quiet"), forever]
          : [button("Rename", () => {
              const name = prompt("New name", d.name);
              if (name) act(() => api.change(d.id, { name }));
            }, "quiet"), button("Delete", () => act(() => api.change(d.id, { trashed: true })), "quiet")]));
    }));
    if (!shown.length) {
      rows.append(trash || q
        ? el("p", { className: "empty", textContent: trash ? "Nothing here." : "No document matches." })
        : el("div", { className: "blank" }, glyph("box"), el("p", { textContent: "No documents here yet." }),
          el("div", {}, button("New blank document", newPDF, "primary"), button("Add PDF", addPDF))));
    }
  };
  search.oninput = draw;

  app.replaceChildren(el("div", { className: "library" },
    el("div", { className: "actions toolbar" },
      search,
      withIcon(button("Add PDF", addPDF), "import"),
      withIcon(button("Picture to PDF", picturePDF), "import"),
      withIcon(button("New blank document", newPDF, "primary"), "new")),
        tabs, rows));
  draw();
}

async function route() {
  const id = location.hash.slice(1);
  try {
    if (!id) {
      leave = () => true;
      await library();
      return;
    }
    app.replaceChildren(el("p", { className: "empty", textContent: "Opening…" }));
    await ready();
    leave = await openEditor(app, id);
  } catch (e) {
    app.replaceChildren(el("div", { className: "library" }, el("p", { className: "empty", textContent: e.message }), button("Back to documents", () => { location.hash = ""; route(); }, "primary")));
  }
}

let current = location.hash;
window.addEventListener("hashchange", () => {
  if (location.hash === current) return;
  if (!leave()) {
    history.replaceState(null, "", current || "./");
    return;
  }
  current = location.hash;
  route();
});
window.addEventListener("beforeunload", (e) => { if (!leave(true)) e.preventDefault(); });
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
  e.preventDefault();
  const files = [...(e.dataTransfer?.files || [])].filter((f) => /\.pdf$/i.test(f.name));
  if (files.length && !location.hash) upload(files);
});
route();

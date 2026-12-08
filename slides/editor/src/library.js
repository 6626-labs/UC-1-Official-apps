// The deck library: a grid of deck cards with folders, search, Recently
// deleted, new decks from templates and imports.
import { h, icon, ib, menu, sheet, toast, ask, confirmSheet, pickFiles, download, safeName, fmtDate, debounce, closePop } from "./dom.js";
import { api, createDeck, IMAGE_TYPES, Media } from "./api.js";
import { TEMPLATES, fromTemplate, emptyDeck, imageSlide } from "./templates.js";
import { THEMES } from "./themes.js";
import { renderSlide } from "./render.js";
import { normalizeDeck, newId } from "./model.js";
import { imageSize } from "./raster.js";

export class Library {
  constructor(root, open) {
    this.root = root;
    this.open = open;
    this.where = sessionStore("lib-where") || "all"; // all | trash | folder id
    this.q = "";
    this.sort = sessionStore("lib-sort") || "modified";
    this.data = { folders: [], decks: [] };
    this.build();
    this.load();
  }

  build() {
    this.side = h("nav", { class: "side", "aria-label": "Library" });
    this.grid = h("div", { class: "cards", role: "list" });
    this.heading = h("h1", {}, "All decks");
    this.search = h("input", { type: "search", placeholder: "Search", "aria-label": "Search decks", oninput: debounce(() => { this.q = this.search.value.trim().toLowerCase(); this.draw(); }, 120) });
    this.top = h("div", { class: "libbar" },
      this.heading, h("span", { class: "spacer" }),
      h("div", { class: "searchbox" }, icon("search"), this.search),
      h("button", { type: "button", class: "quiet", title: "Sort", onclick: (e) => this.sortMenu(e.currentTarget) }, icon("chevDown"), "Sort"),
      h("button", { type: "button", class: "quiet", onclick: (e) => this.importMenu(e.currentTarget) }, icon("import"), "Import"),
      h("button", { type: "button", onclick: () => this.newDeck() }, icon("plus"), "New deck"),
    );
    this.note = h("p", { class: "libnote muted small" }, "Decks are saved on this UC-1. Editing and presenting run in this browser.");
    this.mainEl = h("main", { class: "libmain" }, this.top, this.grid, this.note);
    this.el = h("div", { class: "library" }, this.side, this.mainEl);
    this.root.replaceChildren(this.el);
    document.title = "Slides";
    // Dropping files on the library imports them.
    this.el.addEventListener("dragover", (e) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); this.el.classList.add("drop"); } });
    this.el.addEventListener("dragleave", (e) => { if (!this.el.contains(e.relatedTarget)) this.el.classList.remove("drop"); });
    this.el.addEventListener("drop", (e) => {
      this.el.classList.remove("drop");
      const files = [...e.dataTransfer.files];
      if (!files.length) return;
      e.preventDefault();
      this.importFiles(files);
    });
  }

  async load() {
    try {
      this.data = await api.library();
      if (this.where !== "all" && this.where !== "trash" && !this.data.folders.some((f) => f.id === this.where)) this.where = "all";
      this.draw();
    } catch (e) {
      this.grid.replaceChildren(h("p", { class: "err" }, e.message));
    }
  }

  folderName(id) {
    const f = this.data.folders.find((x) => x.id === id);
    return f ? f.name : "";
  }

  drawSide() {
    const item = (id, label, ic, count, extra = {}) => {
      const b = h("button", { type: "button", class: "si" + (this.where === id ? " on" : ""), "aria-current": this.where === id ? "page" : undefined, onclick: () => { this.where = id; sessionStore("lib-where", id); this.draw(); }, ...extra }, icon(ic), h("span", { class: "slb" }, label), count ? h("span", { class: "cnt" }, String(count)) : "");
      if (id !== "trash") {
        b.addEventListener("dragover", (e) => { if (e.dataTransfer.types.includes("text/x-deck")) { e.preventDefault(); b.classList.add("dropon"); } });
        b.addEventListener("dragleave", () => b.classList.remove("dropon"));
        b.addEventListener("drop", async (e) => {
          b.classList.remove("dropon");
          const did = e.dataTransfer.getData("text/x-deck");
          if (!did) return;
          e.preventDefault();
          try { await api.update(did, { folder: id === "all" ? "" : id }); toast(id === "all" ? "Moved out of the folder." : `Moved to ${this.folderName(id)}.`); this.load(); } catch (er) { toast(er.message, "bad"); }
        });
      } else {
        b.addEventListener("dragover", (e) => { if (e.dataTransfer.types.includes("text/x-deck")) { e.preventDefault(); b.classList.add("dropon"); } });
        b.addEventListener("dragleave", () => b.classList.remove("dropon"));
        b.addEventListener("drop", async (e) => { b.classList.remove("dropon"); const did = e.dataTransfer.getData("text/x-deck"); if (did) { e.preventDefault(); await this.trash(did); } });
      }
      return b;
    };
    const live = this.data.decks.filter((d) => !d.deleted);
    const trash = this.data.decks.filter((d) => d.deleted);
    this.side.replaceChildren(
      h("div", { class: "sh" }, "Slides"),
      item("all", "All decks", "decks", live.length),
      h("div", { class: "sh row" }, h("span", {}, "Folders"), ib("folderPlus", "New folder", () => this.newFolder())),
      ...this.data.folders.map((f) => {
        const b = item(f.id, f.name, "folder", live.filter((d) => d.folder === f.id).length);
        b.addEventListener("contextmenu", (e) => { e.preventDefault(); this.folderMenu(f, e.clientX, e.clientY); });
        return b;
      }),
      this.data.folders.length ? "" : h("p", { class: "muted small sp" }, "No folders yet."),
      h("div", { class: "sh" }, ""),
      item("trash", "Recently deleted", "trash", trash.length),
    );
  }

  folderMenu(f, x, y) {
    menu([
      { label: "Rename…", action: async () => { const n = await ask("Rename folder", "Name", f.name, "Rename"); if (n) { await api.renameFolder(f.id, n).catch((e) => toast(e.message, "bad")); this.load(); } } },
      { label: "Delete folder", danger: true, action: async () => {
        if (!(await confirmSheet(`Delete "${f.name}"?`, "The folder is removed. Its decks stay in All decks.", "Delete folder", true))) return;
        await api.deleteFolder(f.id).catch((e) => toast(e.message, "bad"));
        if (this.where === f.id) this.where = "all";
        this.load();
      } },
    ], x, y);
  }

  async newFolder() {
    const n = await ask("New folder", "Name", "", "Create");
    if (!n) return;
    try { const f = await api.newFolder(n); this.where = f.id; this.load(); } catch (e) { toast(e.message, "bad"); }
  }

  visible() {
    let list = this.data.decks.filter((d) => (this.where === "trash" ? d.deleted : !d.deleted));
    if (this.where !== "all" && this.where !== "trash") list = list.filter((d) => d.folder === this.where);
    if (this.q) list = list.filter((d) => d.title.toLowerCase().includes(this.q) || (d.text || "").toLowerCase().includes(this.q));
    const by = { modified: (a, b) => b.modified - a.modified, created: (a, b) => b.created - a.created, name: (a, b) => a.title.localeCompare(b.title) }[this.sort];
    return list.sort(by);
  }

  draw() {
    this.drawSide();
    const list = this.visible();
    this.heading.textContent = this.where === "all" ? "All decks" : this.where === "trash" ? "Recently deleted" : this.folderName(this.where);
    this.grid.replaceChildren();
    if (this.where === "trash") {
      this.grid.append(h("div", { class: "trashnote" }, h("p", { class: "muted small" }, "Decks here are deleted for good after 30 days."),
        list.length ? h("button", { type: "button", class: "quiet small danger-text", onclick: () => this.emptyTrash() }, "Empty Recently deleted") : ""));
    }
    if (!list.length) {
      this.grid.append(h("div", { class: "empty" },
        this.q ? h("p", {}, `No decks match "${this.search.value}".`) : this.where === "trash" ? h("p", {}, "Nothing was deleted recently.") : [
          h("p", { class: "big" }, "No decks yet"),
          h("p", { class: "muted" }, "Make one from a template, or import a PowerPoint file."),
          h("div", { class: "actions" }, h("button", { type: "button", onclick: () => this.newDeck() }, "New deck"), h("button", { type: "button", class: "quiet", onclick: () => this.importPptx() }, "Import PowerPoint…")),
        ]));
      return;
    }
    for (const d of list) this.grid.append(this.card(d));
  }

  card(d) {
    const thumb = d.thumb ? h("img", { src: api.thumbURL(d.id, d.thumb), alt: "", loading: "lazy", draggable: "false" }) : h("div", { class: "nothumb" }, h("span", {}, d.title.slice(0, 1).toUpperCase()));
    const c = h("div", { class: "dcard", role: "listitem" },
      h("button", { type: "button", class: "cthumb", "aria-label": `Open ${d.title}`, onclick: () => (d.deleted ? this.cardMenu(d, null, c) : this.open(d.id)), draggable: d.deleted ? "false" : "true" }, thumb),
      h("div", { class: "cmeta" },
        h("div", { class: "ct" }, h("span", { class: "ctitle", title: d.title }, d.title), h("button", { type: "button", class: "ib sm", title: "Deck options", "aria-label": `Options for ${d.title}`, onclick: (e) => this.cardMenu(d, e.currentTarget) }, icon("more"))),
        h("span", { class: "muted small" }, (d.deleted ? `Deleted ${fmtDate(d.deleted)}` : fmtDate(d.modified)) + ` · ${d.slides} slide${d.slides === 1 ? "" : "s"}`),
      ),
    );
    c.addEventListener("contextmenu", (e) => { e.preventDefault(); this.cardMenu(d, null, null, e.clientX, e.clientY); });
    const tb = c.querySelector(".cthumb");
    tb.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/x-deck", d.id); e.dataTransfer.effectAllowed = "move"; });
    return c;
  }

  cardMenu(d, anchor, card, x = 0, y = 0) {
    const items = d.deleted ? [
      { label: "Restore", action: async () => { await api.restore(d.id).catch((e) => toast(e.message, "bad")); toast(`"${d.title}" is back.`); this.load(); } },
      { label: "Delete now…", danger: true, action: async () => {
        if (!(await confirmSheet(`Delete "${d.title}" for good?`, "The deck, its pictures and its versions are removed from this UC-1. This cannot be undone.", "Delete", true))) return;
        await api.purge(d.id).catch((e) => toast(e.message, "bad"));
        this.load();
      } },
    ] : [
      { label: "Open", action: () => this.open(d.id) },
      { label: "Rename…", action: async () => { const t = await ask("Rename deck", "Name", d.title, "Rename"); if (t) { await this.renameDeck(d, t); } } },
      { label: "Duplicate", action: async () => { try { await api.duplicate(d.id); toast("Duplicated."); this.load(); } catch (e) { toast(e.message, "bad"); } } },
      { label: "Move to…", action: () => this.moveSheet(d) },
      "-",
      { label: "Download PowerPoint (.pptx)", action: () => this.downloadPptx(d) },
      { label: "Download UC-1 Slides file", action: () => { const a = h("a", { href: api.exportURL(d.id), download: safeName(d.title) + ".uc1slides" }); document.body.append(a); a.click(); a.remove(); } },
      "-",
      { label: "Delete", danger: true, action: () => this.trash(d.id) },
    ];
    menu(items, x, y, anchor || (card ? card.querySelector(".cthumb") : null));
  }

  async renameDeck(d, title) {
    try {
      // The title lives in the deck too, so rename it there.
      const { deck, rev } = await api.deck(d.id);
      deck.title = title;
      const { deckMeta } = await import("./api.js");
      await api.save(d.id, JSON.stringify(deck), deckMeta(normalizeDeck(deck)), rev);
      this.load();
    } catch (e) { toast(e.message, "bad"); }
  }

  moveSheet(d) {
    const sel = h("select", { "aria-label": "Folder" }, h("option", { value: "" }, "No folder (All decks)"), this.data.folders.map((f) => h("option", { value: f.id, selected: f.id === d.folder ? "" : undefined }, f.name)));
    sel.value = d.folder || "";
    sheet("Move deck", h("label", {}, "Folder", sel), [
      { label: "Cancel" },
      { label: "Move", submit: true, action: async () => { await api.update(d.id, { folder: sel.value }).catch((e) => toast(e.message, "bad")); this.load(); } },
    ]);
  }

  async trash(id) {
    try {
      await api.trash(id);
      const d = this.data.decks.find((x) => x.id === id);
      toast(`Moved "${d ? d.title : "deck"}" to Recently deleted.`);
      this.load();
    } catch (e) { toast(e.message, "bad"); }
  }

  async emptyTrash() {
    if (!(await confirmSheet("Empty Recently deleted?", "Every deck in Recently deleted is removed from this UC-1 for good, with its pictures and versions. This cannot be undone.", "Empty", true))) return;
    try { await api.emptyTrash(); this.load(); } catch (e) { toast(e.message, "bad"); }
  }

  sortMenu(anchor) {
    const set = (v) => () => { this.sort = v; sessionStore("lib-sort", v); this.draw(); };
    menu([
      { label: "Date modified", checked: this.sort === "modified", action: set("modified") },
      { label: "Date created", checked: this.sort === "created", action: set("created") },
      { label: "Name", checked: this.sort === "name", action: set("name") },
    ], 0, 0, anchor);
  }

  importMenu(anchor) {
    menu([
      { label: "PowerPoint (.pptx)…", action: () => this.importPptx() },
      { label: "Pictures as a new deck…", action: () => this.importPictures() },
      { label: "UC-1 Slides file (.uc1slides)…", action: () => this.importNative() },
    ], 0, 0, anchor);
  }

  folder() { return this.where !== "all" && this.where !== "trash" ? this.where : ""; }

  async importFiles(files) {
    const pptx = files.filter((f) => /\.pptx$/i.test(f.name));
    const imgs = files.filter((f) => f.type.startsWith("image/"));
    const nat = files.filter((f) => /\.uc1slides$/i.test(f.name));
    for (const f of pptx) await this.importPptxFile(f);
    for (const f of nat) await this.importNativeFile(f);
    if (imgs.length) await this.importPictureFiles(imgs);
    if (!pptx.length && !imgs.length && !nat.length) toast("Drop a .pptx file, pictures or a .uc1slides file to import them.", "bad");
  }

  progress(title) {
    const bar = h("progress", { max: 1, value: 0 });
    const msg = h("p", { class: "muted small" }, "Reading the file in this browser…");
    const s = sheet(title, h("div", {}, msg, bar), []);
    return { set: (v, m) => { bar.value = v; if (m) msg.textContent = m; }, close: () => s.close() };
  }

  async importPptx() {
    const [f] = await pickFiles(".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation");
    if (f) await this.importPptxFile(f);
  }

  async importPptxFile(f) {
    if (f.size > 300 << 20) { toast("That file is larger than 300 MB. Make it smaller in PowerPoint first.", "bad"); return; }
    const p = this.progress(`Importing ${f.name}`);
    try {
      const { importPptx } = await import("./pptx-import.js");
      const { deck, media } = await importPptx(new Uint8Array(await f.arrayBuffer()), { title: f.name.replace(/\.pptx$/i, ""), onProgress: (v) => p.set(v * 0.5, "Reading slides…") });
      normalizeDeck(deck);
      p.set(0.5, "Saving on this UC-1…");
      const e = await createDeck(deck, media, this.folder(), (v) => p.set(0.5 + v * 0.5, "Saving pictures on this UC-1…"));
      p.close();
      this.open(e.id);
    } catch (e) {
      p.close();
      console.error(e);
      toast("The PowerPoint file could not be imported: " + e.message, "bad");
    }
  }

  async importPictures() {
    const files = await pickFiles(IMAGE_TYPES, true);
    if (files.length) await this.importPictureFiles(files);
  }

  async importPictureFiles(files) {
    const p = this.progress("Making a deck from pictures");
    try {
      const deck = emptyDeck("black", "wide", files.length === 1 ? files[0].name.replace(/\.\w+$/, "") : "Pictures");
      const media = new Map();
      for (const f of files) {
        const ext = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg" }[f.type];
        if (!ext) continue;
        const name = newId(16) + "." + ext;
        const sz = await imageSize(f);
        media.set(name, { bytes: new Uint8Array(await f.arrayBuffer()), type: f.type });
        deck.slides.push(imageSlide(deck, name, sz.w, sz.h));
      }
      if (!deck.slides.length) throw new Error("none of the files is a picture this browser can show.");
      const e = await createDeck(deck, media, this.folder(), (v) => p.set(v, "Saving pictures on this UC-1…"));
      p.close();
      this.open(e.id);
    } catch (e) {
      p.close();
      toast("The pictures could not be imported: " + e.message, "bad");
    }
  }

  async importNative() {
    const [f] = await pickFiles(".uc1slides,application/zip");
    if (f) await this.importNativeFile(f);
  }

  async importNativeFile(f) {
    const p = this.progress(`Importing ${f.name}`);
    try {
      const e = await api.importArchive(f, this.folder(), (v) => p.set(v, "Copying to this UC-1…"));
      p.close();
      this.open(e.id);
    } catch (e) {
      p.close();
      toast("The file could not be imported: " + e.message, "bad");
    }
  }

  async downloadPptx(d) {
    const p = this.progress(`Making ${d.title}.pptx`);
    try {
      const { deck } = await api.deck(d.id);
      normalizeDeck(deck);
      const media = new Media(d.id);
      const { exportPptx } = await import("./pptx-export.js");
      const { svgToPng } = await import("./raster.js");
      const bytes = await exportPptx(deck, {
        getMedia: async (name) => { const b = await media.blob(name); return { bytes: new Uint8Array(await b.arrayBuffer()), type: b.type || "image/png" }; },
        rasterize: svgToPng,
        rasterizeImage: async (name, w, hh) => svgToPng(await (await media.blob(name)).text(), w, hh),
        onProgress: (v) => p.set(v),
      });
      media.dispose();
      p.close();
      download(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" }), safeName(d.title) + ".pptx");
    } catch (e) {
      p.close();
      toast("The PowerPoint file could not be made: " + e.message, "bad");
    }
  }

  // ---- new deck -----------------------------------------------------------------

  newDeck() {
    let tpl = "blank", theme = "white", size = "wide";
    const prev = (tid, th) => {
      const d = fromTemplate(tid, th, size);
      const el = renderSlide(d, d.slides[0], { mode: "thumb", media: () => "" });
      el.style.transform = `scale(${200 / d.size.w})`;
      el.style.transformOrigin = "0 0";
      return h("div", { class: "lt", style: { width: "200px", height: (200 * d.size.h) / d.size.w + "px" } }, el);
    };
    const tgrid = h("div", { class: "tpls" });
    const themes = h("div", { class: "themes row" });
    const drawThemes = () => {
      themes.replaceChildren(...THEMES.map((t) => {
        const d = fromTemplate("blank", t.id, size);
        d.slides[0].objects[0].text.paras = [{ runs: [{ t: "Aa" }] }];
        const el = renderSlide(d, d.slides[0], { mode: "thumb", media: () => "" });
        el.style.transform = `scale(${96 / d.size.w})`;
        el.style.transformOrigin = "0 0";
        return h("button", { type: "button", class: "theme" + (t.id === theme ? " on" : ""), "aria-pressed": String(t.id === theme), title: t.name, onclick: () => { theme = t.id; drawThemes(); drawTpls(); } }, h("div", { class: "lt", style: { width: "96px", height: (96 * d.size.h) / d.size.w + "px" } }, el), h("span", {}, t.name));
      }));
    };
    const drawTpls = () => {
      tgrid.replaceChildren(...TEMPLATES.map((t) => h("button", { type: "button", class: "tpl" + (t.id === tpl ? " on" : ""), "aria-pressed": String(t.id === tpl), onclick: () => { tpl = t.id; if (t.theme && t.id !== "blank") { theme = t.theme; drawThemes(); } drawTpls(); }, ondblclick: () => create() },
        prev(t.id, t.id === tpl || t.id === "blank" ? theme : t.theme), h("b", {}, t.name), h("span", { class: "muted small" }, t.desc))));
    };
    const sizeSeg = h("div", { class: "seg" }, [["wide", "16:9"], ["standard", "4:3"]].map(([v, l]) => h("button", { type: "button", class: v === size ? "on" : "", onclick: (e) => { size = v; for (const b of e.currentTarget.parentNode.children) b.classList.toggle("on", b === e.currentTarget); drawThemes(); drawTpls(); } }, l)));
    drawThemes();
    drawTpls();
    let busy = false;
    const create = async () => {
      if (busy) return false;
      busy = true;
      try {
        const deck = fromTemplate(tpl, theme, size);
        const e = await createDeck(deck, null, this.folder());
        s.close();
        this.open(e.id);
      } catch (e) { toast(e.message, "bad"); busy = false; }
      return false;
    };
    const s = sheet("New deck", h("div", { class: "newdeck" },
      h("h3", {}, "Template"), tgrid,
      h("div", { class: "row" }, h("h3", {}, "Theme"), h("span", { class: "spacer" }), sizeSeg), themes,
    ), [{ label: "Cancel" }, { label: "Create", submit: true, action: create }], { wide: true });
    void closePop;
  }
}

function sessionStore(k, v) {
  try {
    if (v === undefined) return sessionStorage.getItem("slides-" + k);
    sessionStorage.setItem("slides-" + k, v);
  } catch { /* storage blocked */ }
  return null;
}

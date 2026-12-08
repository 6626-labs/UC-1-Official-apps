// The editor: one open document, its pages and the tool panels.
import { PDF } from "./engine.js";
import { stamp } from "./stamps.js";
import * as api from "./api.js";
import { el, button, labelled, select, toast, download, pick, size } from "./ui.js";

const MODES = ["Read", "Comment", "Edit", "Pages", "Fill", "Redact", "Protect"];
const COLOURS = { yellow: [255, 214, 10], green: [52, 199, 89], blue: [0, 113, 227], red: [215, 0, 21], black: [0, 0, 0] };
const UNDO_BYTES = 300 * 1024 * 1024;

export async function openEditor(root, id) {
  let doc = await api.get(id);
  let base = doc.versions.at(-1).n;
  let password = "";
  const first = await api.read(id);
  let pdf = null;
  for (;;) {
    try {
      pdf = PDF.open(first, password);
      break;
    } catch (e) {
      if (!e.password) throw e;
      password = prompt(password ? "Wrong password. Try again:" : "This PDF needs a password:") ?? "";
      if (!password) throw e;
    }
  }

  let mode = "Read", tool = "", zoom = 1.25, current = 0;
  let dirty = false, found = [], hit = -1;
  let selected = new Set(), marks = new Map(); // redaction marks by page
  const undo = [];
  let colour = "yellow", pending = null; // text or picture waiting to be placed

  const pages = el("div", { className: "pages" });
  const side = el("aside", { className: "side" });
  const panel = el("aside", { className: "panel" });
  const status = el("span", { className: "status" });
  const saveButton = button("Save", () => save(), "primary");
  const undoButton = button("Undo", () => revert());
  const modeBar = el("div", { className: "modes" });
  const pageBox = el("input", { type: "number", min: 1, ariaLabel: "Page number", className: "pagebox" });
  pageBox.onchange = () => go(Math.min(pdf.pageCount, Math.max(1, Number(pageBox.value) || 1)) - 1);

  root.replaceChildren(el("div", { className: "editor" },
    el("header", { className: "toolbar" },
      button("← Documents", () => (location.hash = "")),
      el("strong", { className: "name", textContent: doc.name, title: doc.name }),
      modeBar,
      el("span", { className: "spacer" }),
      pageBox, status,
      button("−", () => setZoom(zoom / 1.2)), button("+", () => setZoom(zoom * 1.2)), button("Fit", () => fit()),
      undoButton, saveButton),
    el("div", { className: "body" }, side, el("main", { className: "canvasarea" }, pages), panel)));
  const area = pages.parentElement;

  // ---- changes, undo and saving

  const refreshStatus = () => {
    status.textContent = `/ ${pdf.pageCount}${dirty ? " · unsaved" : ""}`;
    pageBox.value = current + 1;
    saveButton.disabled = !dirty;
    undoButton.disabled = !undo.length;
  };

  // Runs a change; a snapshot makes it undoable, and a failure restores it.
  function change(label, fn, { redraw = true } = {}) {
    const before = pdf.save();
    try {
      fn();
    } catch (e) {
      reopen(before);
      toast(e.message, true);
      return false;
    }
    undo.push(before);
    while (undo.length > 1 && undo.reduce((n, b) => n + b.length, 0) > UNDO_BYTES) undo.shift();
    dirty = true;
    found = [];
    if (redraw) draw();
    else refreshStatus();
    if (label) toast(label);
    return true;
  }

  function reopen(bytes) {
    pdf.close();
    pdf = PDF.open(bytes, password);
    current = Math.min(current, pdf.pageCount - 1);
  }

  function revert() {
    const before = undo.pop();
    if (!before) return;
    reopen(before);
    dirty = true;
    marks = new Map();
    selected = new Set();
    draw();
  }

  async function save(note = "") {
    saveButton.disabled = true;
    try {
      const bytes = pdf.save();
      doc = await api.save(id, bytes, base, note, (p) => (status.textContent = `Saving ${Math.round(p * 100)}%`));
      base = doc.versions.at(-1).n;
      dirty = false;
      toast(`Saved as version ${base}`);
      drawPanel();
    } catch (e) {
      toast(e.message, true);
    }
    refreshStatus();
  }

  // ---- pages

  let observer = null;
  const scale = () => zoom * (96 / 72);

  function paint(holder) {
    const i = Number(holder.dataset.page);
    if (holder.dataset.drawn) return;
    holder.dataset.drawn = "1";
    try {
      const image = pdf.render(i, scale() * Math.min(2, devicePixelRatio || 1));
      const canvas = holder.querySelector("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext("2d").putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
    } catch (e) {
      holder.append(el("p", { className: "pageerror", textContent: e.message }));
    }
  }

  const place = (layer, r, className) => {
    const box = el("div", { className });
    Object.assign(box.style, { left: r.x * scale() + "px", top: r.y * scale() + "px", width: r.w * scale() + "px", height: r.h * scale() + "px" });
    layer.append(box);
    return box;
  };

  function overlays(holder) {
    const i = Number(holder.dataset.page);
    const layer = holder.querySelector(".layer");
    layer.replaceChildren();
    found.forEach((f, n) => f.page === i && f.rects.forEach((r) => place(layer, r, n === hit ? "found on" : "found")));
    for (const r of marks.get(i) || []) place(layer, r, "mark");
  }

  function drawPages() {
    observer?.disconnect();
    observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) paint(e.target);
        // Far pages give their memory back.
        else if (e.target.dataset.drawn) {
          const canvas = e.target.querySelector("canvas");
          canvas.width = canvas.height = 0;
          delete e.target.dataset.drawn;
        }
      }
    }, { root: area, rootMargin: "800px" });
    const keep = area.scrollTop;
    pages.replaceChildren(...Array.from({ length: pdf.pageCount }, (_, i) => {
      const s = pdf.size(i);
      const holder = el("section", { className: "page", ariaLabel: "Page " + (i + 1) }, el("canvas"), el("div", { className: "layer" }));
      holder.dataset.page = i;
      holder.style.width = s.width * scale() + "px";
      holder.style.height = s.height * scale() + "px";
      pointer(holder);
      overlays(holder);
      return holder;
    }));
    pages.querySelectorAll(".page").forEach((p) => observer.observe(p));
    area.scrollTop = keep;
  }

  const holderOf = (i) => pages.querySelector(`.page[data-page="${i}"]`);

  function go(i) {
    current = i;
    holderOf(i)?.scrollIntoView({ block: "start" });
    refreshStatus();
  }

  area.addEventListener("scroll", () => {
    const middle = area.getBoundingClientRect().top + area.clientHeight / 3;
    for (const p of pages.children) {
      if (p.getBoundingClientRect().bottom > middle) {
        current = Number(p.dataset.page);
        refreshStatus();
        break;
      }
    }
  });

  function setZoom(z) {
    zoom = Math.min(5, Math.max(0.2, z));
    drawPages();
    go(current);
  }

  function fit() {
    const widest = Math.max(...Array.from({ length: Math.min(pdf.pageCount, 50) }, (_, i) => pdf.size(i).width));
    setZoom((area.clientWidth - 48) / (widest * (96 / 72)));
  }

  // Dragging or clicking on a page does what the chosen tool says.
  function pointer(holder) {
    const i = Number(holder.dataset.page);
    let start = null, preview = null, points = [];
    const at = (e) => {
      const box = holder.getBoundingClientRect();
      return [(e.clientX - box.left) / scale(), (e.clientY - box.top) / scale()];
    };
    const rectTo = ([x, y]) => ({ x: Math.min(x, start[0]), y: Math.min(y, start[1]), w: Math.abs(x - start[0]), h: Math.abs(y - start[1]) });
    holder.addEventListener("pointerdown", (e) => {
      if (!tool || e.button) return;
      e.preventDefault();
      holder.setPointerCapture(e.pointerId);
      start = at(e);
      points = [start];
      preview = el("div", { className: "drag" });
      holder.querySelector(".layer").append(preview);
    });
    holder.addEventListener("pointermove", (e) => {
      if (!start) return;
      const now = at(e);
      if (tool === "draw") {
        points.push(now);
        const dot = el("i");
        dot.style.left = now[0] * scale() + "px";
        dot.style.top = now[1] * scale() + "px";
        holder.querySelector(".layer").append(dot);
      } else {
        const r = rectTo(now);
        Object.assign(preview.style, { left: r.x * scale() + "px", top: r.y * scale() + "px", width: r.w * scale() + "px", height: r.h * scale() + "px" });
      }
    });
    holder.addEventListener("pointercancel", () => { start = null; overlays(holder); });
    holder.addEventListener("pointerup", (e) => {
      if (!start) return;
      const end = at(e), r = rectTo(end), from = start;
      start = null;
      apply(i, r, from, end, points);
      const now = holderOf(i);
      if (now) overlays(now);
    });
  }

  function apply(i, r, from, end, points) {
    const dragged = r.w > 3 || r.h > 3;
    const repaint = (label, fn) => change(label, fn, { redraw: false }) && refreshPage(i);
    const markups = { highlight: 9, underline: 10, strikeout: 12 };
    if (markups[tool]) {
      const chosen = pdf.selection(i, { x: from[0], y: from[1], w: end[0] - from[0], h: end[1] - from[1] });
      if (!chosen.rects.length) return toast("Drag across some text");
      repaint("", () => pdf.markup(i, chosen.rects, markups[tool], COLOURS[colour]));
    } else if (tool === "note") {
      const text = prompt("Note");
      if (text) repaint("Note added", () => pdf.note(i, end[0], end[1], text));
    } else if (tool === "box" && dragged) repaint("", () => pdf.box(i, r, COLOURS[colour]));
    else if (tool === "draw") repaint("", () => pdf.ink(i, points, COLOURS[colour]));
    else if (tool === "redact" && dragged) {
      marks.set(i, [...(marks.get(i) || []), r]);
      drawPanel();
    } else if (tool === "place-text" && pending) {
      repaint("Text added", () => pdf.addText(i, pending.text, { x: end[0], y: end[1], size: pending.size, color: COLOURS[pending.colour] }));
    } else if (tool === "place-image" && pending) {
      const w = dragged ? r.w : Math.min(200, pdf.size(i).width / 2);
      const h = (w * pending.image.height) / pending.image.width;
      repaint("Picture added", () => pdf.addImage(i, pending.image, { x: dragged ? r.x : end[0], y: dragged ? r.y : end[1], w, h }));
    }
  }

  function refreshPage(i) {
    const holder = holderOf(i);
    if (!holder) return;
    delete holder.dataset.drawn;
    paint(holder);
    overlays(holder);
    drawSide();
    drawPanel();
  }

  // ---- side bar: thumbnails and bookmarks

  let thumbs = null;
  function thumbnail(i) {
    const canvas = el("canvas");
    const s = pdf.size(i);
    const small = 120 / s.width;
    canvas.width = 120;
    canvas.height = Math.max(1, Math.round(s.height * small));
    canvas.dataset.page = i;
    return canvas;
  }

  function paintThumb(canvas) {
    const i = Number(canvas.dataset.page);
    const image = pdf.render(i, canvas.width / pdf.size(i).width);
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext("2d").putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
  }

  function drawSide() {
    thumbs?.disconnect();
    const keep = side.scrollTop;
    thumbs = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting && !e.target.dataset.drawn) {
        e.target.dataset.drawn = "1";
        paintThumb(e.target);
      }
    }, { root: side, rootMargin: "200px" });
    const items = Array.from({ length: pdf.pageCount }, (_, i) => {
      const canvas = thumbnail(i);
      const item = el("button", { type: "button", className: "thumb" + (selected.has(i) ? " selected" : ""), draggable: mode === "Pages", ariaLabel: "Page " + (i + 1) }, canvas, el("small", { textContent: i + 1 }));
      item.onclick = (e) => {
        if (mode === "Pages") {
          if (e.shiftKey && selected.size) {
            const last = [...selected].at(-1);
            for (let k = Math.min(last, i); k <= Math.max(last, i); k++) selected.add(k);
          } else if (!selected.delete(i)) selected.add(i);
          drawSide();
          drawPanel();
        }
        go(i);
      };
      item.ondragstart = (e) => e.dataTransfer.setData("text/plain", String(i));
      item.ondragover = (e) => e.preventDefault();
      item.ondrop = (e) => {
        e.preventDefault();
        const from = Number(e.dataTransfer.getData("text/plain"));
        if (mode === "Pages" && Number.isInteger(from) && from !== i) change("Page moved", () => pdf.move([from], i));
      };
      thumbs.observe(canvas);
      return item;
    });
    const marksList = pdf.bookmarks().map((b) => {
      const link = button(b.title || "(untitled)", () => b.page >= 0 && go(b.page), "bookmark");
      link.style.paddingLeft = 6 + b.depth * 12 + "px";
      return link;
    });
    side.replaceChildren(...(marksList.length && mode === "Read" ? [el("details", {}, el("summary", { textContent: "Bookmarks" }), ...marksList)] : []), ...items);
    side.scrollTop = keep;
  }

  // ---- tool panels

  const toolButton = (name, label) => button(label, () => {
    tool = tool === name ? "" : name;
    pages.dataset.tool = tool;
    drawPanel();
  }, tool === name ? "tool on" : "tool");

  const chosen = () => (selected.size ? [...selected].sort((a, b) => a - b) : [current]);
  const colourPicker = () => {
    const s = select(Object.keys(COLOURS), colour);
    s.onchange = () => (colour = s.value);
    return labelled("Colour", s);
  };
  const stem = () => doc.name.replace(/\.pdf$/i, "");

  const panels = {
    Read() {
      const query = el("input", { type: "search", placeholder: "Find in document" });
      const matchCase = el("input", { type: "checkbox", id: "case" });
      const count = el("p", { className: "hint" });
      const show = (n) => {
        if (!found.length) return;
        hit = (n + found.length) % found.length;
        count.textContent = `${hit + 1} of ${found.length}`;
        for (const p of pages.children) overlays(p);
        go(found[hit].page);
        holderOf(found[hit].page)?.querySelector(".found.on")?.scrollIntoView({ block: "center" });
      };
      const search = () => {
        found = pdf.search(query.value, { matchCase: matchCase.checked });
        count.textContent = query.value && !found.length ? "No match" : "";
        for (const p of pages.children) overlays(p);
        show(0);
      };
      query.onkeydown = (e) => e.key === "Enter" && (found.length ? show(hit + (e.shiftKey ? -1 : 1)) : search());
      query.onchange = search;
      const latest = doc.versions.at(-1);
      const versions = select(doc.versions.map((v) => `Version ${v.n} · ${new Date(v.saved).toLocaleString()}`).reverse());
      return [
        labelled("Search", query),
        el("label", { className: "check" }, matchCase, " Match case"),
        el("div", { className: "row" }, button("Previous", () => show(hit - 1)), button("Next", () => show(hit + 1))), count,
        el("h3", { textContent: "Export (writes to this computer)" }),
        el("div", { className: "stack" },
          button("Download PDF", () => download(doc.name, pdf.save(), "application/pdf")),
          button("Download all text", () => download(stem() + ".txt", Array.from({ length: pdf.pageCount }, (_, i) => pdf.text(i)).join("\n\f\n"), "text/plain")),
          button("This page as PNG", () => {
            const image = pdf.render(current, 300 / 72);
            const canvas = el("canvas", { width: image.width, height: image.height });
            canvas.getContext("2d").putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
            canvas.toBlob((blob) => download(`${stem()}-page${current + 1}.png`, blob, "image/png"));
          }),
          button("Print", () => printAll())),
        el("h3", { textContent: "Versions" }),
        labelled(`Latest: ${size(latest.size)}`, versions),
        button("Open this version", async () => {
          const n = Number(/Version (\d+)/.exec(versions.value)[1]);
          try {
            const bytes = await api.read(id, n);
            change(`Version ${n} opened. Save to make it the latest.`, () => reopen(bytes));
          } catch (e) { toast(e.message, true); }
        }),
      ];
    },

    Comment() {
      const list = pdf.annotations(current).map((a) => el("div", { className: "item" },
        el("span", { textContent: `${a.kind}${a.contents ? ": " + a.contents : ""}` }),
        button("Remove", () => change("Comment removed", () => pdf.removeAnnotation(current, a.index), { redraw: false }) && refreshPage(current))));
      return [
        el("div", { className: "grid" }, toolButton("highlight", "Highlight"), toolButton("underline", "Underline"), toolButton("strikeout", "Strike out"),
          toolButton("note", "Note"), toolButton("box", "Rectangle"), toolButton("draw", "Draw")),
        colourPicker(),
        el("p", { className: "hint", textContent: tool ? { highlight: "Drag across text.", underline: "Drag across text.", strikeout: "Drag across text.", note: "Click where the note goes.", box: "Drag a rectangle.", draw: "Draw with the pointer." }[tool] || "" : "Choose a tool." }),
        el("h3", { textContent: `Comments on page ${current + 1}` }), ...(list.length ? list : [el("p", { className: "hint", textContent: "None." })]),
        button("Flatten all comments into the pages", () => change("Comments are now part of the pages", () => pdf.flatten())),
      ];
    },

    Edit() {
      const text = el("textarea", { rows: 3, placeholder: "Text to add", value: pending?.text || "" });
      const points = el("input", { type: "number", value: pending?.size || 12, min: 4, max: 200 });
      const ink = select(Object.keys(COLOURS), "black");
      const kind = select(["page numbers", "header", "footer", "Bates numbers", "watermark"]);
      const custom = el("input", { placeholder: "Text ({page} {pages} {date} {bates})" });
      const position = select(["bottom-center", "bottom-right", "bottom-left", "top-center", "top-right", "top-left"]);
      const prefix = el("input", { value: "DOC" });
      const startAt = el("input", { type: "number", value: 1, min: 0 });
      const fromPage = el("input", { type: "number", value: 1, min: 1 });
      const toPage = el("input", { type: "number", value: pdf.pageCount, min: 1 });
      const defaults = { "page numbers": "Page {page} of {pages}", header: "", footer: "", "Bates numbers": "{bates}", watermark: "CONFIDENTIAL" };
      custom.value = defaults[kind.value];
      kind.onchange = () => {
        custom.value = defaults[kind.value];
        position.value = kind.value === "header" ? "top-center" : kind.value === "Bates numbers" ? "bottom-right" : "bottom-center";
      };
      return [
        el("h3", { textContent: "Add text" }), labelled("Text", text), el("div", { className: "two" }, labelled("Size", points), labelled("Colour", ink)),
        button("Place on page", () => {
          if (!text.value.trim()) return toast("Type the text first");
          pending = { text: text.value, size: Number(points.value) || 12, colour: ink.value };
          tool = "place-text";
          pages.dataset.tool = tool;
          toast("Click where the text starts");
        }, "primary"),
        el("h3", { textContent: "Add picture or signature image" }),
        button("Choose picture", async () => {
          const file = await pick("image/*");
          if (!file) return;
          try {
            const bitmap = await createImageBitmap(file);
            const k = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
            const canvas = el("canvas", { width: Math.round(bitmap.width * k), height: Math.round(bitmap.height * k) });
            const c = canvas.getContext("2d");
            c.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            pending = { image: c.getImageData(0, 0, canvas.width, canvas.height) };
            tool = "place-image";
            pages.dataset.tool = tool;
            toast("Click or drag on the page to place it");
          } catch { toast("That picture cannot be read", true); }
        }),
        el("h3", { textContent: "On many pages" }), labelled("Add", kind), labelled("Text", custom), labelled("Position (not for watermarks)", position),
        el("div", { className: "two" }, labelled("From page", fromPage), labelled("To page", toPage)),
        el("div", { className: "two" }, labelled("Bates prefix", prefix), labelled("Bates start", startAt)),
        button("Apply", () => change("Added to the pages", () => {
          if (!custom.value.trim()) throw new Error("Type the text to add");
          stamp(pdf, {
            text: custom.value, position: kind.value === "watermark" ? "watermark" : position.value, color: kind.value === "watermark" ? [128, 128, 128] : [0, 0, 0],
            from: Number(fromPage.value), to: Number(toPage.value), batesPrefix: prefix.value, batesStart: Number(startAt.value) || 0, date: new Date().toISOString().slice(0, 10),
          });
        }), "primary"),
      ];
    },

    Pages() {
      const some = selected.size ? `${selected.size} selected` : `page ${current + 1}`;
      const range = el("input", { placeholder: "For example 1-3, 7" });
      return [
        el("p", { className: "hint", textContent: "Click thumbnails to select (Shift for a range). Drag a thumbnail to move it." }),
        labelled("Or select by number", range),
        button("Select", () => {
          selected = new Set();
          for (const part of range.value.split(",")) {
            const [a, b = a] = part.split("-").map((n) => Number(n.trim()));
            for (let k = Math.max(1, a); k <= Math.min(pdf.pageCount, b); k++) selected.add(k - 1);
          }
          drawSide();
          drawPanel();
        }),
        el("h3", { textContent: "With " + some }),
        el("div", { className: "grid" },
          button("Rotate left", () => change("", () => chosen().forEach((i) => pdf.rotate(i, -1)))),
          button("Rotate right", () => change("", () => chosen().forEach((i) => pdf.rotate(i, 1)))),
          button("Move up", () => { const c = chosen(); if (c[0] > 0 && change("", () => pdf.move(c, c[0] - 1))) { selected = new Set(c.map((_, k) => c[0] - 1 + k)); draw(); } }),
          button("Move down", () => { const c = chosen(); const to = c[0] + 1; if (to + c.length <= pdf.pageCount && change("", () => pdf.move(c, to))) { selected = new Set(c.map((_, k) => to + k)); draw(); } }),
          button("Delete", () => { const c = chosen(); if (change(`${c.length} page(s) deleted. Undo is available.`, () => pdf.remove(c))) { selected = new Set(); draw(); } }),
          button("Extract to file", () => download(`${stem()}-pages.pdf`, pdf.extract(chosen()), "application/pdf")),
          button("Extract to library", async () => {
            try {
              const bytes = pdf.extract(chosen());
              const copy = await api.create(`${stem()} (pages).pdf`);
              await api.save(copy.id, bytes, 0, "Extracted");
              toast("Saved as a new document");
            } catch (e) { toast(e.message, true); }
          })),
        el("h3", { textContent: "Add pages after the current one" }),
        el("div", { className: "stack" },
          button("Insert a PDF", async () => {
            const file = await pick("application/pdf,.pdf");
            if (!file) return;
            const bytes = new Uint8Array(await file.arrayBuffer());
            change("Pages inserted", () => pdf.insert(bytes, current + 1));
          }),
          button("Insert a blank page", () => change("", () => { const s = pdf.size(current); pdf.insertBlank(current + 1, s.width, s.height); }))),
      ];
    },

    Fill() {
      const fields = pdf.fields();
      if (!fields.length) return [el("p", { className: "hint", textContent: "This document has no fillable fields. Use Edit to type onto the page." })];
      const rows = fields.slice(0, 300).map((f) => {
        let input;
        if (f.type === "checkbox" || f.type === "radio") input = el("input", { type: "checkbox", checked: f.checked });
        else if (f.type === "combo" || f.type === "list") input = select(f.options, f.value);
        else input = el("input", { value: f.value });
        input.onchange = () => {
          if (change("", () => pdf.fill(f, input.type === "checkbox" ? input.checked : input.value), { redraw: false })) refreshPage(f.page);
        };
        return labelled(`${f.name || "Field"} (page ${f.page + 1})`, input);
      });
      return [el("p", { className: "hint", textContent: `${fields.length} fields.` }), ...rows,
        button("Flatten the form (make it read-only)", () => change("The form is now part of the pages", () => pdf.flatten()))];
    },

    Redact() {
      const query = el("input", { placeholder: "Word or number to find and mark" });
      const total = [...marks.values()].reduce((n, r) => n + r.length, 0);
      return [
        el("p", { className: "hint", textContent: "Marked areas are removed from the file, not just covered. Nothing happens until you apply." }),
        toolButton("redact", "Mark an area"),
        labelled("Mark every match", query),
        button("Find and mark", () => {
          const results = pdf.search(query.value);
          for (const r of results) marks.set(r.page, [...(marks.get(r.page) || []), ...r.rects]);
          toast(`${results.length} match(es) marked`);
          for (const p of pages.children) overlays(p);
          drawPanel();
        }),
        el("h3", { textContent: `${total} area(s) marked` }),
        button("Clear marks", () => { marks = new Map(); for (const p of pages.children) overlays(p); drawPanel(); }),
        button("Apply redaction", () => {
          if (!total) return toast("Nothing is marked");
          if (!confirm("Remove everything under the marked areas? Save afterwards to keep the result. Earlier versions on the UC-1 still contain it.")) return;
          const applied = new Map(marks);
          if (!change("", () => applied.forEach((rects, page) => pdf.redact(page, rects)))) return;
          marks = new Map();
          const left = [...applied].filter(([page, rects]) => pdf.textInside(page, rects)).map(([page]) => page + 1);
          draw();
          toast(left.length ? `Check page(s) ${left.join(", ")}: some text is still readable there` : "Redacted. No text can be read in the marked areas.", !!left.length);
        }, "primary"),
        el("p", { className: "hint", textContent: "Also check Protect → document details, and note that pictures partly under a mark and older versions need your own review." }),
      ];
    },

    Protect() {
      const meta = pdf.meta();
      const fields = ["Title", "Author", "Subject", "Keywords"].map((k) => [k, el("input", { value: meta[k] })]);
      const secret = el("input", { type: "password", autocomplete: "new-password" });
      const again = el("input", { type: "password", autocomplete: "new-password" });
      const signatures = pdf.signatureCount();
      return [
        signatures ? el("p", { className: "warn", textContent: `This document has ${signatures} signature(s). Saving a change will invalidate them.` }) : null,
        el("h3", { textContent: "Password" }),
        el("p", { className: "hint", textContent: pdf.encrypted ? "This document is password protected." : "No password." }),
        labelled("New password", secret), labelled("Repeat it", again),
        el("div", { className: "row" },
          button("Set password", () => {
            if (!secret.value || secret.value !== again.value) return toast("The two passwords do not match", true);
            const next = secret.value;
            if (change("Password set. Save to apply it.", () => pdf.setPassword(next), { redraw: false })) { password = next; drawPanel(); }
          }, "primary"),
          pdf.encrypted ? button("Remove", () => { if (change("Password removed. Save to apply it.", () => pdf.removePassword(), { redraw: false })) { password = ""; drawPanel(); } }) : null),
        el("h3", { textContent: "Document details" }), ...fields.map(([k, f]) => labelled(k, f)),
        el("p", { className: "hint", textContent: [meta.Creator && "Made with: " + meta.Creator, meta.Producer && "Producer: " + meta.Producer].filter(Boolean).join(" · ") }),
        el("div", { className: "row" },
          button("Apply details", () => change("Details updated", () => fields.forEach(([k, f]) => pdf.setMeta(k, f.value)), { redraw: false })),
          button("Clear all details", () => change("Details cleared", () => ["Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate"].forEach((k) => pdf.setMeta(k, "")), { redraw: false }) && drawPanel())),
        el("p", { className: "hint", textContent: "For a deeper clean of hidden metadata, also use File Tools." }),
      ];
    },
  };

  // Prints page pictures, so the host never receives the PDF file itself.
  function printAll() {
    if (pdf.pageCount > 100) return toast("Print up to 100 pages: extract a range first", true);
    const sheet = el("div", { className: "printing" });
    for (let i = 0; i < pdf.pageCount; i++) {
      const image = pdf.render(i, 150 / 72);
      const canvas = el("canvas", { width: image.width, height: image.height });
      canvas.getContext("2d").putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
      sheet.append(canvas);
    }
    document.body.append(sheet);
    window.addEventListener("afterprint", () => sheet.remove(), { once: true });
    window.print();
  }

  function drawPanel() {
    modeBar.replaceChildren(...MODES.map((name) => button(name, () => {
      mode = name;
      tool = name === "Redact" ? "redact" : "";
      pages.dataset.tool = tool;
      drawSide();
      drawPanel();
    }, name === mode ? "mode on" : "mode")));
    const keep = panel.scrollTop;
    panel.replaceChildren(el("h2", { textContent: mode }), ...panels[mode]().filter(Boolean));
    panel.scrollTop = keep;
  }

  function draw() {
    selected = new Set([...selected].filter((i) => i < pdf.pageCount));
    current = Math.min(current, pdf.pageCount - 1);
    drawPages();
    drawSide();
    drawPanel();
    refreshStatus();
  }

  const keys = (e) => {
    if (!document.body.contains(pages)) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === "s") { e.preventDefault(); if (dirty) save(); }
    else if (mod && e.key === "z" && !typing) { e.preventDefault(); revert(); }
    else if (mod && e.key === "f") {
      e.preventDefault();
      mode = "Read";
      drawPanel();
      panel.querySelector("input[type=search]").focus();
    } else if (e.key === "Escape") { tool = ""; pages.dataset.tool = ""; drawPanel(); }
  };
  document.addEventListener("keydown", keys);

  draw();
  if (area.clientWidth && pdf.size(0).width * scale() > area.clientWidth - 40) fit();

  // Returns false to refuse leaving; `quiet` only asks whether it is safe.
  return (quiet) => {
    if (dirty && (quiet || !confirm("Leave without saving your changes?"))) return false;
    document.removeEventListener("keydown", keys);
    observer?.disconnect();
    thumbs?.disconnect();
    pdf.close();
    return true;
  };
}

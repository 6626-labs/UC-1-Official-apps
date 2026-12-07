// Node views: pictures with resize handles, the table of contents and
// footnote references.
import { NodeSelection } from "prosemirror-state";

// ImageView shows a picture stored on the UC-1 ("img/<name>") or a data
// URL still being uploaded. Dragging a corner handle resizes it, keeping
// its proportions.
export class ImageView {
  constructor(node, view, getPos, resolveSrc, onLoad) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;
    this.resolveSrc = resolveSrc;
    this.onLoad = onLoad;
    this.dom = document.createElement("span");
    this.dom.className = "img-wrap";
    this.img = document.createElement("img");
    this.img.draggable = false;
    this.img.addEventListener("load", () => {
      if (!this.node.attrs.width && this.img.naturalWidth) this.setSize(Math.min(this.img.naturalWidth, 600), null);
      this.onLoad && this.onLoad();
    });
    this.img.addEventListener("error", () => this.dom.classList.add("broken"));
    this.dom.append(this.img);
    for (const c of ["nw", "ne", "sw", "se"]) {
      const hd = document.createElement("span");
      hd.className = "img-h " + c;
      hd.addEventListener("pointerdown", (e) => this.startResize(e, c));
      this.dom.append(hd);
    }
    this.render();
  }

  render() {
    const a = this.node.attrs;
    const src = this.resolveSrc(a.src);
    if (this.img.getAttribute("src") !== src) this.img.src = src;
    this.img.alt = a.alt || "";
    this.dom.dataset.align = a.align || "inline";
    if (a.width) {
      this.img.style.width = a.width + "px";
      this.img.style.height = a.height ? a.height + "px" : "auto";
    } else {
      this.img.style.width = "";
      this.img.style.height = "";
    }
  }

  setSize(w, h) {
    const pos = this.getPos();
    if (pos == null) return;
    const ratio = this.img.naturalWidth ? this.img.naturalHeight / this.img.naturalWidth : (this.node.attrs.height / this.node.attrs.width) || 0.75;
    w = Math.max(16, Math.round(w));
    h = h ? Math.round(h) : Math.round(w * ratio);
    const tr = this.view.state.tr.setNodeMarkup(pos, null, { ...this.node.attrs, width: w, height: h });
    if (this.view.state.selection instanceof NodeSelection && this.view.state.selection.from === pos) tr.setSelection(NodeSelection.create(tr.doc, pos));
    this.view.dispatch(tr.setMeta("addToHistory", true));
  }

  startResize(e, corner) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const rect = this.img.getBoundingClientRect();
    const zoom = rect.width / this.img.offsetWidth || 1;
    const w0 = this.img.offsetWidth;
    const ratio = this.img.offsetHeight / this.img.offsetWidth || 0.75;
    const sign = corner.endsWith("e") ? 1 : -1;
    const maxW = this.dom.closest(".pm") ? this.dom.closest(".pm").clientWidth - 40 : 2000;
    let w = w0;
    const move = (ev) => {
      w = Math.max(24, Math.min(maxW, w0 + (sign * (ev.clientX - startX)) / zoom));
      this.img.style.width = w + "px";
      this.img.style.height = w * ratio + "px";
    };
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      this.setSize(w, w * ratio);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  }

  update(node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.render();
    return true;
  }

  selectNode() { this.dom.classList.add("sel"); }
  deselectNode() { this.dom.classList.remove("sel"); }
  stopEvent(e) { return e.target.classList && e.target.classList.contains("img-h"); }
  ignoreMutation() { return true; }
}

// TocView renders the table of contents with dot leaders and an Update
// button. Entries are stored in the node so exports carry them.
export class TocView {
  constructor(node, view, getPos, onUpdate, onJump, decos) {
    this.node = node;
    this.dom = document.createElement("nav");
    this.dom.className = "toc";
    this.dom.contentEditable = "false";
    this.onUpdate = () => onUpdate(getPos());
    this.onJump = onJump;
    this.render();
    this.split((decos || []).map((d) => d.type && d.type.attrs && d.type.attrs["data-pg"]).find(Boolean) || "");
  }
  render() {
    this.splits = null;
    const a = this.node.attrs;
    this.dom.replaceChildren();
    const head = document.createElement("div");
    head.className = "toc-title";
    head.textContent = a.title || "Contents";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toc-update quiet";
    btn.textContent = "Update";
    btn.title = "Update the contents from the headings";
    btn.addEventListener("mousedown", (e) => e.preventDefault());
    btn.addEventListener("click", (e) => { e.stopPropagation(); this.onUpdate(); });
    head.append(btn);
    this.dom.append(head);
    if (!a.entries.length) {
      const p = document.createElement("div");
      p.className = "toc-empty";
      p.textContent = "Add headings to the document, then choose Update.";
      this.dom.append(p);
    }
    a.entries.forEach((e, i) => {
      const row = document.createElement("div");
      row.className = `toc-e toc-l${e.level}`;
      const t = document.createElement("span");
      t.className = "toc-t";
      t.textContent = e.text;
      const dots = document.createElement("span");
      dots.className = "toc-dots";
      const pg = document.createElement("span");
      pg.className = "toc-pg";
      pg.textContent = e.page || "";
      row.append(t, dots, pg);
      row.addEventListener("click", () => this.onJump(i));
      this.dom.append(row);
    });
  }
  update(node, outer) {
    if (node.type !== this.node.type) return false;
    const splits = (outer || []).map((d) => d.type && d.type.attrs && d.type.attrs["data-pg"]).find(Boolean) || "";
    if (node !== this.node) { this.node = node; this.render(); }
    this.split(splits);
    return true;
  }
  // split puts the page spacers the layout asks for between entries.
  split(spec) {
    if (spec === this.splits) return;
    this.splits = spec;
    this.dom.querySelectorAll(".pg-sp").forEach((e) => e.remove());
    const rows = this.dom.querySelectorAll(".toc-e");
    for (const part of spec ? spec.split(",") : []) {
      const [i, hgt] = part.split(":");
      const row = rows[+i];
      if (!row) continue;
      const sp = document.createElement("div");
      sp.className = "pg-sp";
      sp.style.height = hgt + "px";
      row.before(sp);
    }
  }
  stopEvent(e) { return e.type === "click" || e.type === "mousedown"; }
  ignoreMutation() { return true; }
}

export class FootnoteView {
  constructor(node, view, getPos, onOpen) {
    this.node = node;
    this.dom = document.createElement("sup");
    this.dom.className = "fn-ref";
    this.dom.title = node.attrs.text;
    this.dom.addEventListener("click", () => onOpen(getPos(), this.dom));
  }
  update(node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.dom.title = node.attrs.text;
    return true;
  }
  ignoreMutation() { return true; }
}

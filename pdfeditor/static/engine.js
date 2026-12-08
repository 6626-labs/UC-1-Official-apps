// A small, safe face over PDFium. All coordinates taken and returned by this
// module are "view" coordinates: points from the page's top-left corner as it
// is shown, rotation and crop included.
import { init } from "./engine/pdfium.js";

let m = null; // the PDFium module
let P = null; // its runtime (memory helpers)

export async function load(wasmBinary) {
  if (m) return;
  const mod = await init({ wasmBinary });
  mod.PDFiumExt_Init();
  m = mod;
  P = mod.pdfium;
}

const RENDER_ANNOTS = 0x01, REVERSE_BYTES = 0x10;
export const KINDS = { 1: "Note", 2: "Link", 3: "Text box", 4: "Line", 5: "Rectangle", 6: "Ellipse", 9: "Highlight", 10: "Underline", 11: "Squiggly", 12: "Strikeout", 13: "Stamp", 15: "Ink", 20: "Form field", 28: "Redaction mark" };
const SCALE = 1000; // device units per point when converting coordinates

// Everything allocated inside fn is freed when it returns.
function scope(fn) {
  const held = [];
  const alloc = (n) => {
    const p = P.wasmExports.malloc(n);
    if (!p) throw new Error("The document is too large for this browser");
    P.HEAPU8.fill(0, p, p + n);
    held.push(p);
    return p;
  };
  const wide = (s) => {
    const p = alloc((s.length + 1) * 2);
    P.stringToUTF16(s, p, (s.length + 1) * 2);
    return p;
  };
  const floats = (values) => {
    const p = alloc(values.length * 4);
    values.forEach((v, i) => P.setValue(p + i * 4, v, "float"));
    return p;
  };
  const ints = (values) => {
    const p = alloc(values.length * 4);
    values.forEach((v, i) => P.setValue(p + i * 4, v, "i32"));
    return p;
  };
  try {
    return fn({ alloc, wide, floats, ints });
  } finally {
    for (const p of held) P.wasmExports.free(p);
  }
}

const float = (p) => P.getValue(p, "float");
const int = (p) => P.getValue(p, "i32");
const double = (p) => P.getValue(p, "double");

// PDFium's "give me the size, then the bytes" pattern for UTF-16 strings.
function readWide(fn) {
  const size = fn(0, 0);
  if (size <= 2) return "";
  return scope(({ alloc }) => {
    const p = alloc(size);
    fn(p, size);
    return P.UTF16ToString(p);
  });
}

export class PDF {
  constructor(handle, buffer) {
    this.doc = handle;
    this.buffer = buffer;
    this.formInfo = m.PDFiumExt_OpenFormFillInfo();
    this.form = m.PDFiumExt_InitFormFillEnvironment(handle, this.formInfo);
  }

  static open(bytes, password = "") {
    const buffer = P.wasmExports.malloc(bytes.length);
    if (!buffer) throw new Error("The document is too large for this browser");
    P.HEAPU8.set(bytes, buffer);
    const handle = m.FPDF_LoadMemDocument(buffer, bytes.length, password);
    if (!handle) {
      P.wasmExports.free(buffer);
      const code = m.FPDF_GetLastError();
      const e = new Error(code === 4 ? "This PDF needs a password" : "This file is not a PDF that can be read");
      e.password = code === 4;
      throw e;
    }
    return new PDF(handle, buffer);
  }

  static blank() {
    const handle = m.FPDF_CreateNewDocument();
    const pdf = new PDF(handle, 0);
    pdf.insertBlank(0);
    return pdf;
  }

  close() {
    if (!this.doc) return;
    m.PDFiumExt_ExitFormFillEnvironment(this.form);
    m.PDFiumExt_CloseFormFillInfo(this.formInfo);
    m.FPDF_CloseDocument(this.doc);
    if (this.buffer) P.wasmExports.free(this.buffer);
    this.doc = 0;
  }

  get pageCount() {
    return m.FPDF_GetPageCount(this.doc);
  }

  #page(i, fn) {
    if (!(i >= 0 && i < this.pageCount)) throw new Error("No such page");
    const page = m.FPDF_LoadPage(this.doc, i);
    if (!page) throw new Error("Page " + (i + 1) + " is damaged");
    m.FORM_OnAfterLoadPage(page, this.form);
    try {
      return fn(page);
    } finally {
      m.FORM_OnBeforeClosePage(page, this.form);
      m.FPDF_ClosePage(page);
    }
  }

  size(i) {
    return scope(({ alloc }) => {
      const p = alloc(8);
      if (!m.FPDF_GetPageSizeByIndexF(this.doc, i, p)) throw new Error("No such page");
      return { width: float(p), height: float(p + 4) };
    });
  }

  // view -> page space
  #toPage(page, size, x, y) {
    return scope(({ alloc }) => {
      const p = alloc(16);
      m.FPDF_DeviceToPage(page, 0, 0, Math.round(size.width * SCALE), Math.round(size.height * SCALE), 0, Math.round(x * SCALE), Math.round(y * SCALE), p, p + 8);
      return [double(p), double(p + 8)];
    });
  }

  // page -> view space
  #toView(page, size, x, y) {
    return scope(({ alloc }) => {
      const p = alloc(8);
      m.FPDF_PageToDevice(page, 0, 0, Math.round(size.width * SCALE), Math.round(size.height * SCALE), 0, x, y, p, p + 4);
      return [int(p) / SCALE, int(p + 4) / SCALE];
    });
  }

  // A view rectangle as page-space left, bottom, right, top.
  #pageRect(page, size, r) {
    const a = this.#toPage(page, size, r.x, r.y), b = this.#toPage(page, size, r.x + r.w, r.y + r.h);
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  }

  #viewRect(page, size, left, bottom, right, top) {
    const a = this.#toView(page, size, left, top), b = this.#toView(page, size, right, bottom);
    return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]) };
  }

  render(i, scale) {
    const size = this.size(i);
    // A cap keeps a page with an absurd size from exhausting the browser.
    const limit = Math.min(scale, Math.sqrt(24e6 / Math.max(1, size.width * size.height)));
    const width = Math.max(1, Math.round(size.width * limit)), height = Math.max(1, Math.round(size.height * limit));
    return this.#page(i, (page) => scope(({ alloc }) => {
      const pixels = alloc(width * height * 4);
      const bitmap = m.FPDFBitmap_CreateEx(width, height, 4, pixels, width * 4);
      m.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
      m.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, RENDER_ANNOTS | REVERSE_BYTES);
      m.FPDF_FFLDraw(this.form, bitmap, page, 0, 0, width, height, 0, RENDER_ANNOTS | REVERSE_BYTES);
      const data = new Uint8ClampedArray(P.HEAPU8.slice(pixels, pixels + width * height * 4).buffer);
      m.FPDFBitmap_Destroy(bitmap);
      return { width, height, data };
    }));
  }

  #textPage(i, fn) {
    return this.#page(i, (page) => {
      const text = m.FPDFText_LoadPage(page);
      try {
        return fn(page, text);
      } finally {
        m.FPDFText_ClosePage(text);
      }
    });
  }

  text(i) {
    return this.#textPage(i, (_, tp) => {
      const n = m.FPDFText_CountChars(tp);
      if (n <= 0) return "";
      return scope(({ alloc }) => {
        const p = alloc((n + 1) * 2);
        m.FPDFText_GetText(tp, 0, n, p);
        return P.UTF16ToString(p);
      });
    });
  }

  #rects(page, size, tp, start, count) {
    const n = m.FPDFText_CountRects(tp, start, count);
    return scope(({ alloc }) => {
      const p = alloc(32);
      const out = [];
      for (let k = 0; k < n; k++) {
        if (m.FPDFText_GetRect(tp, k, p, p + 8, p + 16, p + 24)) out.push(this.#viewRect(page, size, double(p), double(p + 24), double(p + 16), double(p + 8)));
      }
      return out;
    });
  }

  // The lines of text under a dragged rectangle, as one rectangle per line.
  selection(i, r) {
    const size = this.size(i);
    return this.#textPage(i, (page, tp) => {
      const index = (x, y) => {
        const [px, py] = this.#toPage(page, size, x, y);
        return m.FPDFText_GetCharIndexAtPos(tp, px, py, 12, 12);
      };
      // An end that misses the text is walked back towards the other end, so
      // a drag may start or finish in the margin.
      const near = (x, y, tx, ty) => {
        for (let k = 0; k <= 40; k++) {
          const found = index(x + ((tx - x) * k) / 40, y + ((ty - y) * k) / 40);
          if (found >= 0) return found;
        }
        return -1;
      };
      let a = near(r.x, r.y, r.x + r.w, r.y + r.h), b = near(r.x + r.w, r.y + r.h, r.x, r.y);
      if (a < 0 || b < 0) return { rects: [], text: "" };
      if (a > b) [a, b] = [b, a];
      const count = b - a + 1;
      const text = scope(({ alloc }) => {
        const p = alloc((count + 1) * 2);
        m.FPDFText_GetText(tp, a, count, p);
        return P.UTF16ToString(p);
      });
      return { rects: this.#rects(page, size, tp, a, count), text };
    });
  }

  search(query, { matchCase = false, wholeWord = false } = {}) {
    const found = [];
    if (!query) return found;
    for (let i = 0; i < this.pageCount && found.length < 2000; i++) {
      const size = this.size(i);
      this.#textPage(i, (page, tp) => scope(({ wide }) => {
        const find = m.FPDFText_FindStart(tp, wide(query), (matchCase ? 1 : 0) | (wholeWord ? 2 : 0), 0);
        while (found.length < 2000 && m.FPDFText_FindNext(find)) {
          found.push({ page: i, rects: this.#rects(page, size, tp, m.FPDFText_GetSchResultIndex(find), m.FPDFText_GetSchCount(find)) });
        }
        m.FPDFText_FindClose(find);
      }));
    }
    return found;
  }

  save() {
    const writer = m.PDFiumExt_OpenFileWriter();
    try {
      if (!m.PDFiumExt_SaveAsCopy(this.doc, writer)) throw new Error("The document could not be written");
      const n = m.PDFiumExt_GetFileWriterSize(writer);
      return scope(({ alloc }) => {
        const p = alloc(n);
        m.PDFiumExt_GetFileWriterData(writer, p, n);
        return P.HEAPU8.slice(p, p + n);
      });
    } finally {
      m.PDFiumExt_CloseFileWriter(writer);
    }
  }

  // ---- pages

  rotate(i, quarterTurns) {
    this.#page(i, (page) => m.FPDFPage_SetRotation(page, (m.FPDFPage_GetRotation(page) + quarterTurns + 4) % 4));
  }

  remove(indices) {
    const sorted = [...new Set(indices)].filter((i) => i >= 0 && i < this.pageCount).sort((a, b) => b - a);
    if (sorted.length >= this.pageCount) throw new Error("A document needs at least one page");
    for (const i of sorted) m.FPDFPage_Delete(this.doc, i);
  }

  // Moves the pages so that the first of them ends up at position `to`.
  move(indices, to) {
    scope(({ ints }) => {
      if (!m.FPDF_MovePages(this.doc, ints(indices), indices.length, to)) throw new Error("Those pages cannot be moved there");
    });
  }

  insertBlank(at, width = 612, height = 792) {
    const page = m.FPDFPage_New(this.doc, at, width, height);
    m.FPDFPage_GenerateContent(page);
    m.FPDF_ClosePage(page);
  }

  insert(bytes, at = this.pageCount, password = "") {
    const other = PDF.open(bytes, password);
    try {
      if (!m.FPDF_ImportPages(this.doc, other.doc, "", at)) throw new Error("Those pages could not be added");
      return other.pageCount;
    } finally {
      other.close();
    }
  }

  extract(indices) {
    const handle = m.FPDF_CreateNewDocument();
    const out = new PDF(handle, 0);
    try {
      scope(({ ints }) => {
        if (!m.FPDF_ImportPagesByIndex(handle, this.doc, ints(indices), indices.length, 0)) throw new Error("Those pages could not be copied");
      });
      return out.save();
    } finally {
      out.close();
    }
  }

  // ---- comments

  #annot(i, subtype, rect, color, contents, extra) {
    const size = this.size(i);
    this.#page(i, (page) => {
      const annot = m.FPDFPage_CreateAnnot(page, subtype);
      if (!annot) throw new Error("The comment could not be added");
      try {
        scope((s) => {
          const [l, b, r, t] = this.#pageRect(page, size, rect);
          m.FPDFAnnot_SetRect(annot, s.floats([l, t, r, b]));
          if (color) m.FPDFAnnot_SetColor(annot, 0, color[0], color[1], color[2], color[3] ?? 255);
          if (contents) m.FPDFAnnot_SetStringValue(annot, "Contents", s.wide(contents));
          extra?.(annot, s, page, size);
          m.FPDFAnnot_SetFlags(annot, 4); // print with the page
        });
        m.EPDFAnnot_GenerateAppearance(annot);
      } finally {
        m.FPDFPage_CloseAnnot(annot);
      }
    });
  }

  // subtype: 9 highlight, 10 underline, 12 strikeout
  markup(i, rects, subtype = 9, color = [255, 214, 10], contents = "") {
    if (!rects.length) return;
    const x = Math.min(...rects.map((r) => r.x)), y = Math.min(...rects.map((r) => r.y));
    const box = { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
    this.#annot(i, subtype, box, color, contents, (annot, s, page, size) => {
      for (const r of rects) {
        const corners = [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]].flatMap(([px, py]) => this.#toPage(page, size, px, py));
        m.FPDFAnnot_AppendAttachmentPoints(annot, s.floats(corners));
      }
    });
  }

  note(i, x, y, contents) {
    this.#annot(i, 1, { x, y, w: 20, h: 20 }, [255, 196, 0], contents);
  }

  box(i, rect, color = [215, 0, 21], contents = "") {
    this.#annot(i, 5, rect, color, contents);
  }

  ink(i, points, color = [0, 113, 227], width = 2) {
    if (points.length < 2) return;
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    this.#annot(i, 15, { x: x - width, y: y - width, w: Math.max(...xs) - x + 2 * width, h: Math.max(...ys) - y + 2 * width }, color, "", (annot, s, page, size) => {
      m.FPDFAnnot_AddInkStroke(annot, s.floats(points.flatMap(([px, py]) => this.#toPage(page, size, px, py))), points.length);
      m.FPDFAnnot_SetBorder(annot, 0, 0, width);
    });
  }

  annotations(i) {
    const size = this.size(i);
    return this.#page(i, (page) => {
      const out = [];
      for (let k = 0; k < m.FPDFPage_GetAnnotCount(page); k++) {
        const annot = m.FPDFPage_GetAnnot(page, k);
        const subtype = m.FPDFAnnot_GetSubtype(annot);
        if (subtype !== 20 && subtype !== 16 && subtype !== 2) {
          const rect = scope(({ alloc }) => {
            const p = alloc(16);
            m.FPDFAnnot_GetRect(annot, p);
            return this.#viewRect(page, size, float(p), float(p + 12), float(p + 8), float(p + 4));
          });
          out.push({ index: k, kind: KINDS[subtype] || "Comment", rect, contents: readWide((p, n) => m.FPDFAnnot_GetStringValue(annot, "Contents", p, n)) });
        }
        m.FPDFPage_CloseAnnot(annot);
      }
      return out;
    });
  }

  removeAnnotation(i, index) {
    this.#page(i, (page) => m.FPDFPage_RemoveAnnot(page, index));
  }

  // ---- content

  // Draws real page text with a standard font. angle is degrees anticlockwise.
  addText(i, text, { x, y, size = 12, color = [0, 0, 0], opacity = 1, angle = 0, font = "Helvetica", align = "left" }) {
    const view = this.size(i);
    this.#page(i, (page) => {
      const face = m.FPDFText_LoadStandardFont(this.doc, font);
      text.split("\n").forEach((line, n) => {
        if (!line) return;
        const obj = m.FPDFPageObj_CreateTextObj(this.doc, face, size);
        scope(({ wide }) => m.FPDFText_SetText(obj, wide(line)));
        m.FPDFPageObj_SetFillColor(obj, color[0], color[1], color[2], Math.round(opacity * 255));
        const width = scope(({ alloc }) => {
          const p = alloc(16);
          m.FPDFPageObj_GetBounds(obj, p, p + 4, p + 8, p + 12);
          return float(p + 8) - float(p);
        });
        const shift = align === "center" ? width / 2 : align === "right" ? width : 0;
        // Work out the direction of "right" on screen in page space, so text
        // reads upright on rotated pages.
        const rad = (angle * Math.PI) / 180;
        const down = n * size * 1.25;
        const sx = x - shift * Math.cos(rad) + down * Math.sin(rad), sy = y + shift * Math.sin(rad) + down * Math.cos(rad);
        const o = this.#toPage(page, view, sx, sy);
        const r = this.#toPage(page, view, sx + 100 * Math.cos(rad), sy - 100 * Math.sin(rad));
        const ux = (r[0] - o[0]) / 100, uy = (r[1] - o[1]) / 100;
        m.FPDFPageObj_Transform(obj, ux, uy, -uy, ux, o[0], o[1]);
        m.FPDFPage_InsertObject(page, obj);
      });
      m.FPDFPage_GenerateContent(page);
      m.FPDFFont_Close(face);
    });
  }

  // image: {width, height, data (RGBA)}
  addImage(i, image, rect) {
    const view = this.size(i);
    this.#page(i, (page) => scope(({ alloc }) => {
      const { width, height, data } = image;
      const pixels = alloc(width * height * 4);
      const heap = P.HEAPU8;
      for (let k = 0; k < data.length; k += 4) {
        heap[pixels + k] = data[k + 2];
        heap[pixels + k + 1] = data[k + 1];
        heap[pixels + k + 2] = data[k];
        heap[pixels + k + 3] = data[k + 3];
      }
      const bitmap = m.FPDFBitmap_CreateEx(width, height, 4, pixels, width * 4);
      const obj = m.FPDFPageObj_NewImageObj(this.doc);
      if (!m.FPDFImageObj_SetBitmap(0, 0, obj, bitmap)) throw new Error("The picture could not be added");
      const origin = this.#toPage(page, view, rect.x, rect.y + rect.h);
      const right = this.#toPage(page, view, rect.x + rect.w, rect.y + rect.h);
      const up = this.#toPage(page, view, rect.x, rect.y);
      m.FPDFPageObj_Transform(obj, right[0] - origin[0], right[1] - origin[1], up[0] - origin[0], up[1] - origin[1], origin[0], origin[1]);
      m.FPDFPage_InsertObject(page, obj);
      m.FPDFPage_GenerateContent(page);
      m.FPDFBitmap_Destroy(bitmap);
    }));
  }

  // Removes what is under each rectangle from the page itself, then paints a
  // black box. Comments touching a rectangle are removed too.
  redact(i, rects) {
    const hits = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    for (const note of this.annotations(i).reverse()) if (rects.some((r) => hits(r, note.rect))) this.removeAnnotation(i, note.index);
    const size = this.size(i);
    this.#page(i, (page) => {
      for (const rect of rects) {
        scope(({ floats }) => {
          const [l, b, r, t] = this.#pageRect(page, size, rect);
          m.EPDFText_RedactInRect(page, floats([l, t, r, b]), true, true);
        });
      }
      m.FPDFPage_GenerateContent(page);
    });
  }

  // Text still readable inside the rectangles: empty means the words are gone.
  textInside(i, rects) {
    const size = this.size(i);
    return this.#textPage(i, (page, tp) => rects.map((rect) => {
      const [l, b, r, t] = this.#pageRect(page, size, rect);
      const n = m.FPDFText_GetBoundedText(tp, l, t, r, b, 0, 0);
      if (n <= 0) return "";
      return scope(({ alloc }) => {
        const p = alloc((n + 1) * 2);
        m.FPDFText_GetBoundedText(tp, l, t, r, b, p, n);
        return P.UTF16ToString(p, n * 2).trim();
      });
    }).join(""));
  }

  flatten() {
    for (let i = 0; i < this.pageCount; i++) this.#page(i, (page) => m.FPDFPage_Flatten(page, 0));
  }

  // ---- forms

  fields() {
    const out = [];
    const types = { 1: "button", 2: "checkbox", 3: "radio", 4: "combo", 5: "list", 6: "text" };
    for (let i = 0; i < this.pageCount; i++) {
      this.#page(i, (page) => {
        for (let k = 0; k < m.FPDFPage_GetAnnotCount(page); k++) {
          const annot = m.FPDFPage_GetAnnot(page, k);
          const type = types[m.FPDFAnnot_GetFormFieldType(this.form, annot)];
          if (m.FPDFAnnot_GetSubtype(annot) === 20 && type && type !== "button") {
            const options = [];
            for (let o = 0; o < m.FPDFAnnot_GetOptionCount(this.form, annot); o++) options.push(readWide((p, n) => m.FPDFAnnot_GetOptionLabel(this.form, annot, o, p, n)));
            out.push({
              page: i, index: k, type, options,
              name: readWide((p, n) => m.FPDFAnnot_GetFormFieldName(this.form, annot, p, n)),
              value: readWide((p, n) => m.FPDFAnnot_GetFormFieldValue(this.form, annot, p, n)),
              checked: !!m.FPDFAnnot_IsChecked(this.form, annot),
            });
          }
          m.FPDFPage_CloseAnnot(annot);
        }
      });
    }
    return out;
  }

  fill(field, value) {
    this.#page(field.page, (page) => {
      const annot = m.FPDFPage_GetAnnot(page, field.index);
      try {
        if (field.type === "checkbox" || field.type === "radio") {
          if (!!m.FPDFAnnot_IsChecked(this.form, annot) !== !!value) {
            m.FORM_SetFocusedAnnot(this.form, annot);
            m.FORM_OnKeyDown(this.form, page, 32, 0);
            m.FORM_OnChar(this.form, page, 32, 0);
          }
        } else {
          m.FORM_SetFocusedAnnot(this.form, annot);
          if (field.type === "text") {
            m.FORM_SelectAllText(this.form, page);
            scope(({ wide }) => m.FORM_ReplaceSelection(this.form, page, wide(String(value))));
          } else {
            const at = field.options.indexOf(String(value));
            if (at < 0) throw new Error(`"${value}" is not one of the choices`);
            m.FORM_SetIndexSelected(this.form, page, at, true);
          }
        }
        m.FORM_ForceToKillFocus(this.form);
      } finally {
        m.FPDFPage_CloseAnnot(annot);
      }
    });
  }

  // ---- document properties and security

  meta() {
    return Object.fromEntries(["Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate"]
      .map((k) => [k, readWide((p, n) => m.FPDF_GetMetaText(this.doc, k, p, n))]));
  }

  setMeta(key, value) {
    scope(({ wide }) => m.EPDF_SetMetaText(this.doc, key, wide(value)));
  }

  get encrypted() {
    return !!m.EPDF_IsEncrypted(this.doc);
  }

  setPassword(password) {
    if (!password) throw new Error("Enter a password");
    if (!m.EPDF_SetEncryption(this.doc, password, password, 0xfffffffc | 0)) throw new Error("The password could not be set");
  }

  removePassword() {
    if (!m.EPDF_RemoveEncryption(this.doc)) throw new Error("The password could not be removed");
  }

  signatureCount() {
    return Math.max(0, m.FPDF_GetSignatureCount(this.doc));
  }

  bookmarks() {
    const out = [];
    const walk = (parent, depth) => {
      for (let b = m.FPDFBookmark_GetFirstChild(this.doc, parent); b && out.length < 2000 && depth < 12; b = m.FPDFBookmark_GetNextSibling(this.doc, b)) {
        const dest = m.FPDFBookmark_GetDest(this.doc, b);
        out.push({ depth, title: readWide((p, n) => m.FPDFBookmark_GetTitle(b, p, n)), page: dest ? m.FPDFDest_GetDestPageIndex(this.doc, dest) : -1 });
        walk(b, depth + 1);
      }
    };
    walk(0, 0);
    return out;
  }
}

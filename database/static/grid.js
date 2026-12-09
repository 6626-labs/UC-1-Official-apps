// The data grid: one page of rows, sortable columns, cell and range selection
// with the keyboard, copy as TSV. Every value is placed with textContent.
import { h, clear, bytes } from "./dom.js";

const NUMERIC = /int|real|floa|doub|num|dec|bool/i;
const MIME_NAME = { "image/png": "PNG", "image/jpeg": "JPEG", "image/gif": "GIF", "image/webp": "WebP" };

// copyText puts text on the clipboard. The page is plain HTTP, where the
// async clipboard is not available, so it falls back to a selection copy.
export function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const ta = h("textarea", { style: "position:fixed;left:-1000px;top:0", "aria-hidden": "true" });
  ta.value = text;
  document.body.append(ta);
  const prev = document.activeElement;
  ta.select();
  try {
    document.execCommand("copy");
  } finally {
    ta.remove();
    prev?.focus?.();
  }
  return Promise.resolve();
}

// cellText is what a cell copies as.
export function cellText(cell) {
  switch (cell[0]) {
    case "n":
      return "";
    case "b":
      return cell[1];
    default:
      return cell[1];
  }
}

export function describe(cell) {
  switch (cell[0]) {
    case "n":
      return "NULL";
    case "b":
      return (MIME_NAME[cell[3]] || "Binary") + " · " + bytes(cell[2]);
    default:
      return cell[1];
  }
}

function fill(td, cell, link) {
  const [k] = cell;
  if (k === "n") {
    td.append(h("span", { class: "null" }, "NULL"));
    return;
  }
  if (k === "b") {
    td.append(h("span", { class: "dim" }, describe(cell)));
    return;
  }
  if (k === "t" && cell[3]) {
    td.append(h("span", { class: "dim" }, "Text · " + bytes(cell[2])));
    return;
  }
  if (k === "t" && cell[1] === "") {
    td.append(h("span", { class: "dim" }, "empty"));
    return;
  }
  const text = cell[1];
  if (link) {
    td.append(h("a", { onclick: (e) => (e.stopPropagation(), link()) }, text));
  } else td.append(text);
  if (k === "t" && cell[2]) td.append(h("span", { class: "dim" }, "… " + bytes(cell[2])));
}

// createGrid returns {el, focus, selection, pick}. Options: columns
// [{name,type}], rows, offset (first row number - 1), sort {col, desc},
// fk {column: {table,to}}, onSort(col), onSelect(sel), onFollow(column, cell),
// onPage(delta). Editing (write mode only): canEdit(r, c) decides whether a
// cell can change; onEdit(r, c, text) gets the typed text, or null for NULL.
// rowState(r) is "new" or "deleted" for a staged row; cellEdited(r, c) marks
// a staged value.
export function createGrid(o) {
  const { columns, rows } = o;
  const scroll = h("div", { class: "scroll", tabindex: 0, role: "grid", "aria-label": "Rows" });
  if (!rows.length) {
    scroll.append(h("p", { class: "empty-note" }, o.emptyText || "No rows."));
    return { el: scroll, focus() {}, selection: () => null, pick() {} };
  }
  const numeric = columns.map((c) => NUMERIC.test(c.type));
  const head = h("tr", null, h("th", { class: "rn" }));
  columns.forEach((c, i) => {
    const arrow = o.sort?.col === c.name ? (o.sort.desc ? " ↓" : " ↑") : "";
    head.append(
      h(
        "th",
        { class: numeric[i] ? "n" : "", title: "Sort by " + c.name, onclick: () => o.onSort?.(c.name) },
        c.name + arrow,
        h("span", null, (c.type || "no type") + (o.fk?.[c.name] ? " · → " + o.fk[c.name].table : "")),
      ),
    );
  });
  const linkFor = (r, c) => {
    const target = o.fk?.[columns[c].name];
    const cell = rows[r][c];
    return target && cell[0] !== "n" ? () => o.onFollow?.(columns[c].name, cell) : null;
  };
  const tbody = h("tbody");
  const cells = [];
  rows.forEach((row, r) => {
    const state = o.rowState?.(r) || "";
    const tr = h("tr", { class: state === "deleted" ? "gone" : state === "new" ? "r-new" : null });
    const dirty = row.some((_, c) => o.cellEdited?.(r, c));
    tr.append(h("td", { class: "rn " + (state || (dirty ? "edited" : "")), "data-rn": r }, state === "new" ? "+" : String(o.offset + r + 1)));
    const line = [];
    row.forEach((cell, c) => {
      const cls = [numeric[c] || cell[0] === "i" || cell[0] === "r" ? "n" : "", o.cellEdited?.(r, c) ? "edited" : ""].join(" ").trim();
      const td = h("td", { class: cls, "data-r": r, "data-c": c });
      fill(td, cell, linkFor(r, c));
      tr.append(td);
      line.push(td);
    });
    cells.push(line);
    tbody.append(tr);
  });
  scroll.append(h("table", { class: "g" }, h("thead", null, head), tbody));

  let anchor = null;
  let focus = null;
  function paint() {
    for (const line of cells) for (const td of line) td.classList.remove("sel", "in");
    if (!focus) return;
    const [r0, r1] = [Math.min(anchor.r, focus.r), Math.max(anchor.r, focus.r)];
    const [c0, c1] = [Math.min(anchor.c, focus.c), Math.max(anchor.c, focus.c)];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) cells[r][c].classList.add("in");
    const td = cells[focus.r][focus.c];
    td.classList.remove("in");
    td.classList.add("sel");
    td.scrollIntoView({ block: "nearest", inline: "nearest" });
    o.onSelect?.(selection());
  }
  function selection() {
    if (!focus) return null;
    return { row: focus.r, col: focus.c, r0: Math.min(anchor.r, focus.r), r1: Math.max(anchor.r, focus.r), c0: Math.min(anchor.c, focus.c), c1: Math.max(anchor.c, focus.c) };
  }
  function pick(r, c, extend) {
    r = Math.max(0, Math.min(rows.length - 1, r));
    c = Math.max(0, Math.min(columns.length - 1, c));
    focus = { r, c };
    if (!extend || !anchor) anchor = { r, c };
    paint();
  }

  // startEdit puts a text field in the cell. Enter keeps the text, Escape
  // drops it, leaving the field keeps it.
  function startEdit(r, c) {
    const td = cells[r]?.[c];
    if (!td || td.querySelector("input") || !o.canEdit?.(r, c)) return;
    const cur = rows[r][c];
    const input = h("input", { class: "cell-edit", "aria-label": columns[c].name, spellcheck: "false", value: cur[0] === "n" ? "" : String(cur[1]) });
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const text = input.value;
      input.remove();
      td.replaceChildren();
      fill(td, rows[r][c], linkFor(r, c));
      scroll.focus({ preventScroll: true });
      if (commit) o.onEdit?.(r, c, text);
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        finish(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));
    td.replaceChildren(input);
    input.focus();
    input.select();
  }

  tbody.addEventListener("click", (e) => {
    const td = e.target.closest("td[data-r]");
    if (td) pick(+td.dataset.r, +td.dataset.c, e.shiftKey);
    scroll.focus({ preventScroll: true });
  });
  tbody.addEventListener("dblclick", (e) => {
    const td = e.target.closest("td[data-r]");
    if (td) startEdit(+td.dataset.r, +td.dataset.c);
  });
  scroll.addEventListener("keydown", (e) => {
    const f = focus || { r: 0, c: 0 };
    const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
    if (step) pick(f.r + step[0], f.c + step[1], e.shiftKey);
    else if (e.key === "Home") pick(f.r, 0, e.shiftKey);
    else if (e.key === "End") pick(f.r, columns.length - 1, e.shiftKey);
    else if (e.key === "PageDown" && f.r === rows.length - 1) return o.onPage?.(1);
    else if (e.key === "PageUp" && f.r === 0) return o.onPage?.(-1);
    else if (e.key === "PageDown") pick(f.r + 10, f.c, e.shiftKey);
    else if (e.key === "PageUp") pick(f.r - 10, f.c, e.shiftKey);
    else if ((e.key === "Enter" || e.key === "F2") && focus) startEdit(f.r, f.c);
    else if (e.key === "Delete" && focus && o.canEdit?.(f.r, f.c)) o.onEdit?.(f.r, f.c, null);
    else return;
    e.preventDefault();
  });
  scroll.addEventListener("copy", (e) => {
    const s = selection();
    if (!s) return;
    e.clipboardData.setData("text/plain", tsv(rows, s));
    e.preventDefault();
  });
  return { el: scroll, focus: () => scroll.focus({ preventScroll: true }), selection, pick: (r, c) => pick(r, c, false) };
}

// tsv is the selected block as tab-separated text. Values with a tab or a
// line break are quoted so that the block pastes back into a spreadsheet.
export function tsv(rows, s) {
  const lines = [];
  for (let r = s.r0; r <= s.r1; r++) {
    const parts = [];
    for (let c = s.c0; c <= s.c1; c++) {
      const t = cellText(rows[r][c]);
      parts.push(/[\t\n\r"]/.test(t) ? '"' + t.replaceAll('"', '""') + '"' : t);
    }
    lines.push(parts.join("\t"));
  }
  return lines.join("\n");
}

export { clear };

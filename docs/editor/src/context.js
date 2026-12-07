// Right-click menus for pictures and tables. Elsewhere the browser's own
// menu stays, so spelling suggestions keep working.
import { NodeSelection } from "prosemirror-state";
import { addRowBefore, addRowAfter, addColumnBefore, addColumnAfter, deleteRow, deleteColumn, deleteTable, mergeCells, splitCell, toggleHeaderRow } from "prosemirror-tables";
import { menu } from "./ui.js";
import { linkDialog } from "./dialogs.js";

export function contextMenu(ed, e) {
  if (e.shiftKey) return;
  const view = ed.view;
  const img = e.target.closest && e.target.closest(".img-wrap");
  const cell = e.target.closest && e.target.closest("td, th");
  if (img) {
    e.preventDefault();
    const pos = view.posAtDOM(img, 0);
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
    const node = view.state.doc.nodeAt(pos);
    const set = (patch) => { const tr = view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, ...patch }); view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos))); };
    menu({ x: e.clientX, y: e.clientY }, [
      { label: "In line with text", checked: node.attrs.align === "inline", run: () => set({ align: "inline" }) },
      { label: "Left, text wraps", checked: node.attrs.align === "left", run: () => set({ align: "left" }) },
      { label: "Centered", checked: node.attrs.align === "center", run: () => set({ align: "center" }) },
      { label: "Right, text wraps", checked: node.attrs.align === "right", run: () => set({ align: "right" }) },
      "-",
      { label: "Picture options…", run: () => ed.openInspector("arrange") },
      { label: "Delete picture", danger: true, run: () => view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize)) },
    ]);
    return;
  }
  if (cell) {
    e.preventDefault();
    const p = view.posAtCoords({ left: e.clientX, top: e.clientY });
    const sel = view.state.selection;
    if (p && !(sel.$anchorCell && sel.from <= p.pos && sel.to >= p.pos)) {
      view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.near(view.state.doc.resolve(p.pos))));
    }
    const r = (cmd) => () => ed.run(cmd);
    menu({ x: e.clientX, y: e.clientY }, [
      { label: "Insert row above", run: r(addRowBefore) },
      { label: "Insert row below", run: r(addRowAfter) },
      { label: "Insert column left", run: r(addColumnBefore) },
      { label: "Insert column right", run: r(addColumnAfter) },
      "-",
      { label: "Delete row", run: r(deleteRow) },
      { label: "Delete column", run: r(deleteColumn) },
      "-",
      { label: "Merge cells", disabled: !mergeCells(view.state), run: r(mergeCells) },
      { label: "Split cell", disabled: !splitCell(view.state), run: r(splitCell) },
      { label: "Header row", run: r(toggleHeaderRow) },
      { label: "Link…", run: () => linkDialog(ed) },
      { label: "Table options…", run: () => ed.openInspector("arrange") },
      "-",
      { label: "Delete table", danger: true, run: r(deleteTable) },
    ]);
  }
}

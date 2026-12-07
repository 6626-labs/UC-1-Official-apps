// Track changes (suggestion mode). While it is on, every text edit is
// rewritten before it reaches the editor: typed text gets an `ins` mark,
// deleted text stays with a `del` mark instead of disappearing. Deleting
// your own suggestion removes it for real. Structural edits (new
// paragraphs, joins with nothing in between) and formatting changes are
// applied without tracking.
import { ReplaceStep, Mapping } from "prosemirror-transform";
import { TextSelection } from "prosemirror-state";
import { Fragment, Slice } from "prosemirror-model";
import { schema } from "./schema.js";

const INS = schema.marks.ins, DEL = schema.marks.del;

let seq = 0;
const newId = () => Date.now().toString(36) + (seq++).toString(36);

function markFragment(frag, mark) {
  const out = [];
  frag.forEach((n) => {
    if (n.isText || n.isInline) out.push(n.mark(mark.addToSet(DEL.removeFromSet(INS.removeFromSet(n.marks)))));
    else out.push(n.copy(markFragment(n.content, mark)));
  });
  return Fragment.fromArray(out);
}

function hasInline(doc, from, to) {
  let found = false;
  doc.nodesBetween(from, to, (n) => { if (found) return false; if (n.isInline) found = true; return !found; });
  return found;
}

function adjacentId(doc, pos, type, author) {
  const $p = doc.resolve(pos);
  for (const n of [$p.nodeBefore, $p.nodeAfter]) {
    const m = n && type.isInSet(n.marks);
    if (m && m.attrs.author === author) return m.attrs.id;
  }
  return null;
}

// track rewrites a transaction for suggestion mode. It returns the new
// transaction, or the original when nothing needs tracking.
export function track(tr, state, author) {
  if (!tr.docChanged || tr.getMeta("notrack") || tr.getMeta("history$") || tr.getMeta("paginate")) return tr;
  const ntr = state.tr;
  let M = new Mapping();
  const time = Date.now();
  let forwardDelete = false, caret = null;
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i];
    const doc = tr.docs[i];
    const start = ntr.steps.length;
    if (step instanceof ReplaceStep && (step.to > step.from ? hasInline(doc, step.from, step.to) : true) && (step.slice.size > 0 || step.to > step.from)) {
      const from = M.map(step.from, 1), to = M.map(step.to, -1);
      const sliceHasText = step.slice.size > 0;
      let insertedEnd = to;
      let afterIns = ntr.steps.length;
      if (sliceHasText) {
        const id = adjacentId(ntr.doc, to, INS, author) || newId();
        const slice = new Slice(markFragment(step.slice.content, INS.create({ id, author, time })), step.slice.openStart, step.slice.openEnd);
        ntr.replace(to, to, slice);
        insertedEnd = ntr.mapping.slice(start).map(to, 1);
        afterIns = ntr.steps.length;
      }
      if (step.to > step.from && to > from) {
        const id = adjacentId(ntr.doc, from, DEL, author) || adjacentId(ntr.doc, to, DEL, author) || newId();
        // Own insertions are removed outright; the rest is marked deleted.
        const own = [];
        ntr.doc.nodesBetween(from, to, (n, pos) => {
          if (!n.isInline) return true;
          const s = Math.max(pos, from), e = Math.min(pos + n.nodeSize, to);
          const ins = INS.isInSet(n.marks);
          if (ins && ins.attrs.author === author) own.push([s, e]);
          else if (!DEL.isInSet(n.marks)) ntr.addMark(s, e, DEL.create({ id, author, time }));
          return false;
        });
        for (let k = own.length - 1; k >= 0; k--) ntr.delete(own[k][0], own[k][1]);
        const sel = state.selection;
        if (tr.steps.length === 1 && sel.empty && !sliceHasText) {
          forwardDelete = sel.from === step.from;
          caret = ntr.mapping.slice(start).map(forwardDelete ? to : from, forwardDelete ? 1 : -1);
        }
      }
      if (sliceHasText) caret = ntr.mapping.slice(afterIns).map(insertedEnd, 1);
    } else {
      const mapped = step.map(M);
      if (mapped) ntr.maybeStep(mapped);
    }
    const next = new Mapping();
    next.appendMap(step.getMap().invert());
    next.appendMapping(M);
    next.appendMapping(ntr.mapping.slice(start));
    M = next;
  }
  if (tr.selectionSet) {
    if (caret != null && tr.selection.empty) ntr.setSelection(TextSelection.create(ntr.doc, Math.min(caret, ntr.doc.content.size)));
    else {
      try {
        const a = M.map(tr.selection.anchor, 1), hd = M.map(tr.selection.head, 1);
        ntr.setSelection(TextSelection.between(ntr.doc.resolve(a), ntr.doc.resolve(hd)));
      } catch { /* keep mapped selection */ }
    }
  }
  if (tr.storedMarksSet) ntr.setStoredMarks(tr.storedMarks);
  if (tr.scrolledIntoView) ntr.scrollIntoView();
  for (const k of ["addToHistory", "uiEvent", "paste"]) if (tr.getMeta(k) !== undefined) ntr.setMeta(k, tr.getMeta(k));
  return ntr;
}

// changes lists the tracked changes in document order, grouped by id.
export function listChanges(doc) {
  const map = new Map();
  doc.descendants((n, pos) => {
    if (!n.isInline) return true;
    for (const m of n.marks) {
      if (m.type !== INS && m.type !== DEL) continue;
      const key = m.type.name + ":" + m.attrs.id;
      let c = map.get(key);
      if (!c) { c = { key, kind: m.type.name, id: m.attrs.id, author: m.attrs.author, time: m.attrs.time, ranges: [], text: "" }; map.set(key, c); }
      c.ranges.push([pos, pos + n.nodeSize]);
      c.text += n.isText ? n.text : n.type.name === "image" ? "[picture]" : "";
    }
    return false;
  });
  return [...map.values()];
}

// resolve accepts or rejects changes (all of them when keys is null).
export function resolveChanges(state, accept, keys) {
  const tr = state.tr.setMeta("notrack", true);
  const changes = listChanges(state.doc).filter((c) => !keys || keys.includes(c.key));
  const dels = [], unmark = [];
  for (const c of changes) {
    const removeText = (c.kind === "ins") !== accept; // reject insertion or accept deletion
    for (const r of c.ranges) (removeText ? dels : unmark).push([r[0], r[1], c.kind === "ins" ? INS : DEL]);
  }
  for (const [f, t, type] of unmark) tr.removeMark(f, t, type);
  dels.sort((a, b) => b[0] - a[0]);
  for (const [f, t] of dels) tr.delete(f, t);
  return changes.length ? tr : null;
}

// changesInSelection returns the keys of changes the selection touches.
export function changesAt(state) {
  const { from, to } = state.selection;
  return listChanges(state.doc).filter((c) => c.ranges.some(([a, b]) => a <= Math.max(to, from + 1) && b >= from)).map((c) => c.key);
}

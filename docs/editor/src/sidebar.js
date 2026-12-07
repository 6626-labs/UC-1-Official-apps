// The left sidebar: document outline (navigator), comments and tracked
// changes.
import { TextSelection } from "prosemirror-state";
import { h, segmented, relTime, tip, confirmSheet } from "./ui.js";
import { icon } from "./icons.js";
import { listChanges, resolveChanges } from "./track.js";

export function buildSidebar(ed) {
  const root = ed.sidebarEl;
  let tab = "outline";
  const tabs = segmented([
    { value: "outline", label: "Outline" }, { value: "comments", label: "Comments" }, { value: "changes", label: "Changes" },
  ], tab, (v) => show(v), "Sidebar");
  const body = h("div.side-body");
  root.append(h("div.side-tabs", tabs), body);
  let timer = null;
  let focusId = null;

  function show(t) {
    tab = t;
    tabs.set(t);
    render();
  }

  function renderOutline() {
    const hs = ed.headings();
    const title = [];
    ed.view.state.doc.forEach((n, pos) => { if (n.type.name === "paragraph" && n.attrs.style === "title" && n.textContent.trim()) title.push({ pos, level: 0, text: n.textContent.trim(), page: ed.layoutInfo.headingPages.get(pos) }); });
    const all = [...title, ...hs].sort((a, b) => a.pos - b.pos);
    if (!all.length) return h("p.side-empty", "Headings appear here. Use Heading 1–4 styles (", h("kbd", "⌥⌘1"), "…) to build the outline.");
    const head = ed.view.state.selection.head;
    let cur = -1;
    all.forEach((x, i) => { if (x.pos <= head) cur = i; });
    return h("nav.outline", { "aria-label": "Outline" }, all.map((x, i) => h("button.ol-item" + (i === cur ? ".on" : ""), {
      type: "button", style: `padding-left:${10 + x.level * 12}px`, onclick: () => ed.scrollToPos(x.pos + 1, true),
    }, h("span.ol-t" + (x.level <= 1 ? ".strong" : ""), x.text), x.page ? h("span.ol-p", String(x.page)) : null)));
  }

  function commentOrder() {
    const order = [];
    const seen = new Set();
    ed.view.state.doc.descendants((n, pos) => {
      if (!n.isInline) return true;
      for (const m of n.marks) if (m.type.name === "comment" && !seen.has(m.attrs.id)) { seen.add(m.attrs.id); order.push({ id: m.attrs.id, pos }); }
      return false;
    });
    return order;
  }

  function renderComments() {
    const order = commentOrder().filter((o) => ed.env.comments[o.id]);
    const wrap = h("div.cmts");
    if (!order.length) return h("p.side-empty", "Select text and choose Comment (", h("kbd", "⌥⌘M"), ") to add one.");
    const showResolved = root.dataset.resolved === "1";
    const resolvedCount = order.filter((o) => ed.env.comments[o.id].resolved).length;
    for (const { id, pos } of order) {
      const c = ed.env.comments[id];
      if (c.resolved && !showResolved) continue;
      const quote = ed.commentRanges(id).map(([a, b]) => ed.view.state.doc.textBetween(a, b, " ")).join(" ").slice(0, 120);
      const card = h("div.cmt-card" + (c.resolved ? ".resolved" : "") + (id === focusId ? ".on" : ""), { "data-id": id, tabindex: "0" });
      card.addEventListener("click", (e) => {
        if (e.target.closest("button, textarea")) return;
        focus(id);
        const r = ed.commentRanges(id)[0];
        if (r) ed.scrollToPos(r[0]);
      });
      const text = h("textarea.cmt-text", { rows: 2, placeholder: "Add a comment", "aria-label": "Comment", maxlength: 4000 }, c.text);
      text.value = c.text;
      text.addEventListener("input", () => { c.text = text.value; ed.markDirty(); });
      text.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { text.blur(); ed.view.focus(); } });
      const actions = h("div.cmt-actions",
        h("button.quiet.small-btn", { type: "button", onclick: () => ed.updateComment(id, { resolved: !c.resolved }) }, c.resolved ? "Reopen" : "Resolve"),
        h("button.quiet.small-btn", { type: "button", onclick: () => reply(card, c) }, "Reply"),
        h("button.quiet.small-btn.danger-text", { type: "button", onclick: async () => { if (c.text.trim() === "" || await confirmSheet("Delete this comment?", "The comment and its replies are removed. The document text stays.", "Delete", { danger: true })) ed.deleteComment(id); } }, "Delete"));
      card.append(
        h("div.cmt-meta", h("strong", c.author || "owner"), h("span", relTime(c.time))),
        quote ? h("div.cmt-quote", quote) : null,
        text,
        (c.replies || []).map((r, i) => h("div.cmt-reply", h("div.cmt-meta", h("strong", r.author), h("span", relTime(r.time)), h("button.link-btn", { type: "button", onclick: () => { c.replies.splice(i, 1); ed.updateComment(id, {}); } }, "Remove")), h("div", r.text))),
        actions);
      wrap.append(card);
    }
    if (resolvedCount) wrap.append(h("button.quiet.small-btn.center", { type: "button", onclick: () => { root.dataset.resolved = showResolved ? "0" : "1"; render(); } }, showResolved ? "Hide resolved" : `Show ${resolvedCount} resolved`));
    return wrap;
  }

  function reply(card, c) {
    if (card.querySelector(".cmt-reply-in")) return;
    const input = h("textarea.cmt-reply-in", { rows: 2, placeholder: "Reply", "aria-label": "Reply" });
    const add = () => {
      if (!input.value.trim()) return;
      c.replies = c.replies || [];
      c.replies.push({ author: ed.user, time: Date.now(), text: input.value.trim() });
      ed.updateComment(card.dataset.id, {});
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); add(); } });
    card.insertBefore(h("div.reply-box", input, h("button.small-btn", { type: "button", onclick: add }, "Reply")), card.lastChild);
    input.focus();
  }

  function renderChanges() {
    const changes = listChanges(ed.view.state.doc);
    const wrap = h("div.changes");
    const on = !!ed.env.settings.track;
    wrap.append(h("label.inline.track-toggle", h("input", { type: "checkbox", checked: on, onchange: (e) => ed.setTrack(e.target.checked) }), "Track changes"));
    if (!changes.length) {
      wrap.append(h("p.side-empty", on ? "Edits you make now show as suggestions to accept or reject." : "Turn on Track changes to suggest edits instead of making them."));
      return wrap;
    }
    const apply = (accept, keys) => {
      const tr = resolveChanges(ed.view.state, accept, keys);
      if (tr) ed.view.dispatch(tr);
    };
    wrap.append(h("div.btnrow", h("button.small-btn", { type: "button", onclick: () => apply(true, null) }, "Accept all"), h("button.quiet.small-btn", { type: "button", onclick: () => apply(false, null) }, "Reject all")));
    for (const c of changes) {
      const card = h("div.chg-card." + c.kind,
        h("div.cmt-meta", h("strong", c.author || "owner"), h("span", (c.kind === "ins" ? "Added · " : "Deleted · ") + relTime(c.time))),
        h("div.chg-text", c.text.slice(0, 200) || "(formatting)"),
        h("div.cmt-actions",
          h("button.quiet.small-btn", { type: "button", onclick: () => apply(true, [c.key]) }, "Accept"),
          h("button.quiet.small-btn", { type: "button", onclick: () => apply(false, [c.key]) }, "Reject")));
      card.addEventListener("click", (e) => { if (!e.target.closest("button")) ed.scrollToPos(c.ranges[0][0]); });
      wrap.append(card);
    }
    return wrap;
  }

  function render() {
    if (!ed.sideOpen) return;
    const active = document.activeElement;
    if (active && body.contains(active) && active.tagName === "TEXTAREA") return;
    const el = tab === "outline" ? renderOutline() : tab === "comments" ? renderComments() : renderChanges();
    body.replaceChildren(el);
  }

  function focus(id, edit) {
    focusId = id;
    ed.focusComment = id;
    ed.updateCommentStyles();
    if (tab !== "comments") show("comments"); else render();
    const card = body.querySelector(`.cmt-card[data-id="${CSS.escape(id)}"]`);
    if (card) {
      card.scrollIntoView({ block: "nearest" });
      if (edit) card.querySelector("textarea").focus();
    }
  }

  ed.on((a, docChanged, layout) => {
    if (!ed.sideOpen) return;
    // The comment at the caret becomes the focused one.
    const $f = ed.view.state.selection.$from;
    const m = ($f.nodeAfter && $f.nodeAfter.marks.find((x) => x.type.name === "comment")) || ($f.nodeBefore && $f.nodeBefore.marks.find((x) => x.type.name === "comment"));
    if (m && m.attrs.id !== focusId && ed.view.hasFocus()) { focusId = m.attrs.id; ed.focusComment = focusId; ed.updateCommentStyles(); }
    clearTimeout(timer);
    timer = setTimeout(render, docChanged ? 400 : layout ? 0 : 120);
  });
  const btn = h("button.tb.side-close", { type: "button", onclick: () => ed.toggleSidebar(false) });
  btn.innerHTML = icon("close");
  tip(btn, "Hide sidebar");
  root.querySelector(".side-tabs").append(btn);
  render();
  return { show, render, focusComment: focus };
}

export { TextSelection };

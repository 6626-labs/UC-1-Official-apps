// The compose sheet: recipients with completion, a small rich-text editor
// (or plain text), attachments uploaded in pieces, drafts on the server.

import { h, icon, clear, sheet, popover, closeLayer, toast, iconButton, modKey, isMod, confirmSheet } from "./dom.js";
import { S, emit, acctById } from "./state.js";
import { splitAddresses, parseAddress, formatAddress, complete, formatSize, normalizeURL, safeHref, pasteTags, textToHTML } from "./logic.js";
import { loadFolders } from "./sidebar.js";
import * as api from "./api.js";

const AUTOSAVE_MS = 30000;
const contactCache = new Map();

async function contactsFor(acct) {
  if (!contactCache.has(acct)) contactCache.set(acct, api.get("api/contacts", { acct }).catch(() => []));
  return contactCache.get(acct);
}

const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function signatureHTML(sig) {
  if (!sig) return "";
  return '<div><br></div><div class="signature">' + sig.split("\n").map((l) => esc(l) || "<br>").join("<br>") + "</div>";
}

// cleanPaste keeps only simple formatting from pasted HTML.
export function cleanPaste(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const out = document.createElement("div");
  const walk = (src, dst) => {
    for (const n of src.childNodes) {
      if (n.nodeType === 3) dst.append(n.textContent);
      else if (n.nodeType === 1) {
        const tag = n.tagName;
        if (["SCRIPT", "STYLE", "META", "LINK", "TITLE", "HEAD", "IFRAME", "OBJECT", "SVG", "IMG", "VIDEO", "AUDIO", "TEMPLATE", "FORM", "INPUT", "BUTTON", "SELECT", "TEXTAREA"].includes(tag)) continue;
        if (pasteTags.has(tag)) {
          const el = document.createElement(tag);
          if (tag === "A") {
            const href = safeHref(n.getAttribute("href"));
            if (href) el.setAttribute("href", href);
          }
          walk(n, el);
          dst.append(el);
        } else {
          walk(n, dst);
          if (["TR", "TABLE", "SECTION", "ARTICLE", "HEADER", "FOOTER"].includes(tag)) dst.append(document.createElement("br"));
        }
      }
    }
  };
  walk(doc.body, out);
  return out.innerHTML;
}

// ---- recipient fields -----------------------------------------------------------

function addressField(label, values, acct, onChange) {
  const chips = h("span.chips");
  const input = h("input.addr-input", { type: "text", autocomplete: "off", spellcheck: false, "aria-label": label, "aria-autocomplete": "list" });
  const list = [];
  let sugg = null, active = 0, options = [];
  const field = h("div.addr-field", { on: { click: (e) => { if (e.target === field || e.target === chips) input.focus(); } } }, h("span.field-label", label), chips, input);
  const add = (raw) => {
    for (const part of splitAddresses(raw)) {
      const p = parseAddress(part);
      list.push({ raw: p ? formatAddress(p) : part, ok: !!p, label: p ? p.name || p.addr : part, addr: p?.addr });
    }
    draw();
    onChange();
  };
  const draw = () => {
    clear(chips, list.map((c, i) => h("span.chip" + (c.ok ? "" : ".bad"), { title: c.ok ? c.raw : "Not a valid address: " + c.raw },
      c.label, h("button", { type: "button", "aria-label": "Remove " + c.label, tabindex: "-1", on: { click: () => { list.splice(i, 1); draw(); onChange(); input.focus(); } } }, icon("close")))));
  };
  const hide = () => { sugg?.remove(); sugg = null; };
  const showSugg = async () => {
    const q = input.value;
    const cs = complete(await contactsFor(acct()), q, list.map((c) => c.addr || ""));
    hide();
    options = cs;
    active = 0;
    if (!cs.length || !q.trim()) return;
    sugg = h("div.suggest", { role: "listbox" }, cs.map((c, i) => h("button.sugg" + (i === 0 ? ".on" : ""), {
      type: "button", role: "option", tabindex: "-1",
      on: { mousedown: (e) => { e.preventDefault(); pick(i); } },
    }, h("span.sugg-name", c.n || c.a), c.n ? h("span.sugg-addr", c.a) : null)));
    field.append(sugg);
  };
  const pick = (i) => {
    const c = options[i];
    if (!c) return;
    input.value = "";
    add(formatAddress({ name: c.n || "", addr: c.a }));
    hide();
  };
  input.addEventListener("input", () => {
    if (/[,;]\s*$/.test(input.value)) {
      add(input.value);
      input.value = "";
      hide();
    } else showSugg();
  });
  input.addEventListener("keydown", (e) => {
    if (sugg && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
      [...sugg.children].forEach((b, i) => b.classList.toggle("on", i === active));
    } else if ((e.key === "Enter" || e.key === "Tab") && sugg) {
      e.preventDefault();
      pick(active);
    } else if (e.key === "Enter" && input.value.trim()) {
      e.preventDefault();
      add(input.value);
      input.value = "";
    } else if (e.key === "Backspace" && !input.value && list.length) {
      list.pop();
      draw();
      onChange();
    } else if (e.key === "Escape" && sugg) {
      e.stopPropagation();
      e.preventDefault();
      hide();
    }
  });
  input.addEventListener("blur", () => {
    setTimeout(hide, 120);
    if (input.value.trim()) {
      add(input.value);
      input.value = "";
    }
  });
  input.addEventListener("paste", (e) => {
    const t = e.clipboardData.getData("text/plain");
    if (/[,;\n]/.test(t)) {
      e.preventDefault();
      add(t);
    }
  });
  for (const v of values || []) add(v);
  return {
    el: field, input,
    values: () => list.map((c) => c.raw).concat(input.value.trim() ? [input.value.trim()] : []),
    invalid: () => list.filter((c) => !c.ok).map((c) => c.raw),
    count: () => list.length + (input.value.trim() ? 1 : 0),
  };
}

// ---- the sheet ---------------------------------------------------------------

export async function openCompose(opts = {}) {
  if (!S.accounts.length) {
    toast("Add a mail account first: open Settings and choose Add account.", { error: true });
    return;
  }
  let acctId = opts.acct || S.sel.acct || S.accounts[0].id;
  if (!acctById(acctId)) acctId = S.accounts[0].id;
  let d = { to: [], cc: [], bcc: [], subject: "", html: "", text: "", attachments: [] };
  if (opts.mode && opts.mode !== "new") {
    try {
      d = await api.get("api/compose", { acct: acctId, mode: opts.mode, folder: opts.folder, uid: opts.uid, src: opts.src, id: opts.id });
    } catch (e) {
      toast(e.message, { error: true });
      return;
    }
  }
  if (opts.to) d.to = [opts.to];
  build(acctId, d, opts.mode || "new");
}

function build(acctId, d, mode) {
  let acct = acctById(acctId);
  let plain = !!d.plain;
  let dirty = false, saving = null, timer = null, sending = false, ready = false;
  const status = h("span.compose-status", { role: "status", "aria-live": "polite" });
  let draftUid = d.draftUid || 0, outboxId = d.outboxId || "";
  const atts = (d.attachments || []).map((a) => ({ ...a, done: true }));

  // From: this account's identities; a new message may pick another account.
  const from = h("select.from", { "aria-label": "From" });
  const fillFrom = () => {
    clear(from);
    const accts = mode === "new" ? S.accounts : [acct];
    for (const a of accts) {
      const group = accts.length > 1 ? h("optgroup", { label: a.label || a.email }) : from;
      for (const addr of [a.email, ...(a.aliases || [])]) {
        group.append(h("option", { value: a.id + "\u0000" + addr, selected: a.id === acct.id && addr.toLowerCase() === (d.from || a.email).toLowerCase() }, (a.name ? a.name + " <" + addr + ">" : addr)));
      }
      if (group !== from) from.append(group);
    }
  };
  fillFrom();
  from.addEventListener("change", () => {
    const [id] = from.value.split("\u0000");
    if (id !== acct.id) {
      acct = acctById(id);
      draftUid = 0; // a draft belongs to one account
    }
    changed();
  });

  const changed = () => {
    if (!ready) return;
    dirty = true;
    status.textContent = "";
    clearTimeout(timer);
    timer = setTimeout(() => autosave(), AUTOSAVE_MS);
  };
  const to = addressField("To", d.to, () => acct.id, changed);
  const cc = addressField("Cc", d.cc, () => acct.id, changed);
  const bcc = addressField("Bcc", d.bcc, () => acct.id, changed);
  const showCc = (d.cc?.length || d.bcc?.length) > 0;
  cc.el.hidden = bcc.el.hidden = !showCc;
  const ccToggle = h("button.link.cc-toggle", { type: "button", hidden: showCc, on: { click: () => { cc.el.hidden = bcc.el.hidden = false; ccToggle.hidden = true; cc.input.focus(); } } }, "Cc/Bcc");
  to.el.append(ccToggle);
  const subject = h("input.subject", { type: "text", value: d.subject || "", placeholder: "Subject", "aria-label": "Subject", maxlength: "998", on: { input: () => { changed(); sh.setTitle(subject.value || "New message"); } } });

  // Editor.
  const editor = h("div.editor", { contenteditable: "true", role: "textbox", "aria-multiline": "true", "aria-label": "Message", spellcheck: true });
  const textarea = h("textarea.plain-editor", { "aria-label": "Message", spellcheck: true });
  const sig = acct.signature || "";
  if (mode === "edit") {
    if (plain) textarea.value = d.text || "";
    else editor.innerHTML = d.html || "";
  } else {
    editor.innerHTML = "<div><br></div>" + signatureHTML(sig) + (d.quoteHtml ? "<div><br></div>" + d.quoteHtml : "");
    textarea.value = "\n" + (sig ? "\n-- \n" + sig + "\n" : "") + (d.quoteText ? "\n" + d.quoteText : "");
  }
  editor.addEventListener("input", changed);
  textarea.addEventListener("input", changed);
  editor.addEventListener("paste", (e) => {
    const html = e.clipboardData.getData("text/html");
    const text = e.clipboardData.getData("text/plain");
    e.preventDefault();
    if (html) document.execCommand("insertHTML", false, cleanPaste(html));
    else document.execCommand("insertHTML", false, textToHTML(text));
  });
  editor.addEventListener("drop", (e) => {
    if (e.dataTransfer?.files?.length) return; // handled by the sheet
    e.preventDefault();
  });
  editor.addEventListener("keydown", (e) => {
    if (isMod(e) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      linkPopover(linkBtn);
    }
  });
  const cmd = (c, v) => () => { editor.focus(); document.execCommand(c, false, v); changed(); updateTools(); };
  let savedRange = null;
  const linkPopover = (anchor) => {
    const s = getSelection();
    savedRange = s.rangeCount && editor.contains(s.anchorNode) ? s.getRangeAt(0).cloneRange() : null;
    const input = h("input", { type: "url", placeholder: "https://example.com", "aria-label": "Link address" });
    const apply = () => {
      const u = normalizeURL(input.value);
      closeLayer();
      editor.focus();
      if (savedRange) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(savedRange); }
      if (!u) return;
      if (savedRange && !savedRange.collapsed) document.execCommand("createLink", false, u);
      else document.execCommand("insertHTML", false, `<a href="${u.replace(/"/g, "&quot;")}">${esc(input.value.trim())}</a>`);
      changed();
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); apply(); } });
    popover(anchor, [h("div.pop-title", "Add a link"), input, h("div.pop-actions",
      h("button.quiet", { type: "button", on: { click: () => { closeLayer(); editor.focus(); if (savedRange) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(savedRange); } document.execCommand("unlink"); changed(); } } }, "Remove link"),
      h("button", { type: "button", on: { click: apply } }, "Add"))]);
  };
  const tool = (ic, label, fn, key, state) => {
    const b = iconButton(ic, label, fn, key);
    if (state) b.dataset.state = state;
    b.addEventListener("mousedown", (e) => e.preventDefault()); // keep the selection
    return b;
  };
  const linkBtn = tool("link", "Link", () => linkPopover(linkBtn), modKey + "K");
  const tools = h("div.fmt-tools", { role: "toolbar", "aria-label": "Formatting" },
    tool("bold", "Bold", cmd("bold"), modKey + "B", "bold"),
    tool("italic", "Italic", cmd("italic"), modKey + "I", "italic"),
    tool("underline", "Underline", cmd("underline"), modKey + "U", "underline"),
    h("span.sep"),
    tool("listBullet", "Bulleted list", cmd("insertUnorderedList"), null, "insertUnorderedList"),
    tool("listNumber", "Numbered list", cmd("insertOrderedList"), null, "insertOrderedList"),
    tool("quote", "Quote", cmd("formatBlock", "blockquote")),
    linkBtn,
    tool("clearFormat", "Clear formatting", () => { editor.focus(); document.execCommand("removeFormat"); document.execCommand("unlink"); changed(); }));
  const updateTools = () => {
    for (const b of tools.querySelectorAll("[data-state]")) {
      let on = false;
      try { on = document.queryCommandState(b.dataset.state); } catch { on = false; }
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    }
  };
  document.addEventListener("selectionchange", updateTools);
  const modeSeg = h("div.seg.small", { role: "radiogroup", "aria-label": "Format" },
    h("button", { type: "button", role: "radio", on: { click: () => setPlain(false) } }, "Rich text"),
    h("button", { type: "button", role: "radio", on: { click: () => setPlain(true) } }, "Plain text"));
  const setPlain = (p) => {
    if (p === plain && editorWrap.childElementCount) return;
    if (p && !plain) textarea.value = editor.innerText;
    if (!p && plain) editor.innerHTML = textToHTML(textarea.value);
    plain = p;
    modeSeg.children[0].classList.toggle("on", !p);
    modeSeg.children[1].classList.toggle("on", p);
    modeSeg.children[0].setAttribute("aria-checked", String(!p));
    modeSeg.children[1].setAttribute("aria-checked", String(p));
    tools.hidden = p;
    clear(editorWrap, p ? textarea : editor);
    changed();
  };
  const editorWrap = h("div.editor-wrap");

  // Attachments.
  const attList = h("div.att-list");
  const total = () => atts.reduce((n, a) => n + (a.size || 0), 0);
  const drawAtts = () => clear(attList, atts.map((a, i) => h("div.att-chip" + (a.error ? ".bad" : ""), { title: a.error || a.name },
    icon(a.type?.startsWith("image/") ? "image" : "clip"), h("span.att-name", a.name),
    h("span.att-size", a.done ? formatSize(a.size) : Math.round((a.progress || 0) * 100) + "%"),
    h("button", { type: "button", "aria-label": "Remove " + a.name, on: { click: () => { a.abort?.abort(); atts.splice(i, 1); drawAtts(); changed(); } } }, icon("close")))));
  const addFiles = async (files) => {
    for (const f of files) {
      if (total() + f.size > S.limits.attachTotal) {
        toast(`${f.name} (${formatSize(f.size)}) does not fit: attachments can be up to ${formatSize(S.limits.attachTotal)} in total, the limit of most mail services. Share big files with a link instead.`, { error: true, ms: 8000 });
        continue;
      }
      const a = { name: f.name, type: f.type || "application/octet-stream", size: f.size, done: false, progress: 0, abort: new AbortController() };
      atts.push(a);
      drawAtts();
      changed();
      try {
        const res = await api.upload(f, S.limits.chunk, (p) => { a.progress = p; drawAtts(); }, a.abort.signal);
        Object.assign(a, { kind: "upload", id: res.id, size: res.size, done: true });
      } catch (e) {
        if (e.name === "AbortError") continue;
        a.error = e.message;
        a.done = true;
        toast(e.message, { error: true });
      }
      drawAtts();
    }
  };
  const fileInput = h("input", { type: "file", multiple: true, hidden: true, on: { change: () => { addFiles([...fileInput.files]); fileInput.value = ""; } } });
  drawAtts();

  const payload = () => {
    const [, addr] = from.value.split("\u0000");
    return {
      account: acct.id, from: addr, to: to.values(), cc: cc.values(), bcc: bcc.values(), subject: subject.value,
      html: plain ? "" : editor.innerHTML, text: plain ? textarea.value : "", plain,
      attachments: atts.filter((a) => a.done && !a.error).map(({ kind, id, folder, uid, part, name, type, size }) => ({ kind, id, folder, uid, part, name, type, size })),
      inReplyTo: d.inReplyTo, references: d.references, reply: d.reply, forward: d.forward, draftUid, outboxId,
    };
  };
  const uploading = () => atts.some((a) => !a.done);
  const hasContent = () => to.count() + cc.count() + bcc.count() > 0 || subject.value.trim() || (plain ? textarea.value.trim() : editor.innerText.trim()) || atts.length;

  const saveDraft = async (quiet) => {
    if (saving) return saving;
    if (uploading()) { if (!quiet) toast("Wait for the attachments to finish uploading.", { error: true }); return false; }
    clearTimeout(timer);
    status.textContent = "Saving draft…";
    saving = (async () => {
      try {
        const res = await api.post("api/draft", payload());
        draftUid = res.draftUid;
        outboxId = "";
        const old = atts.splice(0, atts.length);
        res.attachments.forEach((r, i) => atts.push({ ...r, done: true, type: old.filter((a) => a.done && !a.error)[i]?.type || r.type }));
        drawAtts();
        dirty = false;
        status.textContent = "Draft saved on the server " + new Date().toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
        if (!quiet) toast("Draft saved in " + res.folder + ".");
        return true;
      } catch (e) {
        status.textContent = "Draft not saved";
        if (!quiet) toast(e.message, { error: true });
        return false;
      } finally {
        saving = null;
      }
    })();
    return saving;
  };
  const autosave = () => { if (dirty && hasContent() && !sending) saveDraft(true); };

  const send = async () => {
    if (sending) return;
    if (to.invalid().length + cc.invalid().length + bcc.invalid().length) {
      toast("Fix the addresses marked in red: " + [...to.invalid(), ...cc.invalid(), ...bcc.invalid()].join(", "), { error: true });
      return;
    }
    if (!to.count() && !cc.count() && !bcc.count()) {
      toast("Add at least one recipient.", { error: true });
      to.input.focus();
      return;
    }
    if (uploading()) { toast("Wait for the attachments to finish uploading.", { error: true }); return; }
    if (!subject.value.trim() && !(await askNoSubject())) return;
    sending = true;
    clearTimeout(timer);
    sendBtn.disabled = true;
    sendBtn.textContent = "Sending…";
    try {
      const res = await api.post("api/send", payload());
      dirty = false;
      sh.close();
      if (res.status === "sent") toast("Sent." + (res.warning ? " " + res.warning : ""), { error: !!res.warning, ms: res.warning ? 8000 : 3000 });
      else toast("Not sent: " + res.error + " It waits in the Outbox; send it again from there.", { error: true, ms: 9000 });
      loadFolders(acct.id, true);
      emit("sent", { acct: acct.id });
    } catch (e) {
      sending = false;
      sendBtn.disabled = false;
      sendBtn.textContent = "Send";
      toast(e.message, { error: true });
    }
  };
  const askNoSubject = () => new Promise((resolve) => {
    const anchor = sendBtn;
    popover(anchor, [h("div.pop-title", "Send without a subject?"), h("div.pop-actions",
      h("button.quiet", { type: "button", on: { click: () => { closeLayer(); subject.focus(); resolve(false); } } }, "Add subject"),
      h("button", { type: "button", on: { click: () => { closeLayer(); resolve(true); } } }, "Send"))], { align: "end" });
  });
  const discard = async () => {
    clearTimeout(timer);
    if (draftUid) {
      try {
        const drafts = d.folder || (await api.get("api/folders", { acct: acct.id })).folders.find((f) => f.role === "drafts")?.path;
        if (drafts) await api.post("api/delete", { acct: acct.id, folder: drafts, uids: [draftUid], permanent: true });
      } catch (e) {
        toast(e.message, { error: true });
      }
    }
    for (const a of atts) a.abort?.abort();
    dirty = false;
    sh.close();
  };
  const tryClose = () => {
    if (!dirty || !hasContent()) return sh.close();
    popover(closeBtn, [h("div.pop-title", "Keep this message as a draft?"), h("p.small.muted", "Drafts are saved in the account's Drafts folder on the server."), h("div.pop-actions",
      h("button.danger", { type: "button", on: { click: () => { closeLayer(); discard(); } } }, "Delete"),
      h("button.quiet", { type: "button", on: { click: () => closeLayer() } }, "Cancel"),
      h("button", { type: "button", on: { click: async () => { closeLayer(); if (await saveDraft(true)) sh.close(); else toast("The draft could not be saved. Copy your text before closing.", { error: true }); } } }, "Save draft"))], { align: "end" });
  };

  const sendBtn = h("button.send", { type: "button", title: `Send (${modKey}Enter)`, on: { click: send } }, icon("sent"), "Send");
  const closeBtn = h("button.tool", { type: "button", title: "Close (Esc)", "aria-label": "Close", on: { click: tryClose } }, icon("close"));
  const body = h("div.compose",
    h("div.compose-fields",
      h("div.addr-field.from-row", h("span.field-label", "From"), from),
      to.el, cc.el, bcc.el,
      h("div.addr-field", h("span.field-label", "Subject"), subject)),
    h("div.compose-tools", tools, h("span.grow"),
      h("button.quiet.small", { type: "button", title: "Attach files", on: { click: () => fileInput.click() } }, icon("clip"), "Attach"), fileInput, modeSeg),
    attList,
    editorWrap);
  const sh = sheet({
    title: d.subject || "New message", label: "New message", cls: "compose-sheet", body,
    footer: [status, h("span.grow"),
      h("button.quiet", { type: "button", title: "Delete draft", on: { click: async () => { if (!hasContent() || (await confirmSheet("Delete this message?", draftUid ? "Its draft is removed from the server too." : "What you wrote is not kept.", "Delete", { danger: true }))) discard(); } } }, icon("trash"), "Delete"),
      h("button.quiet", { type: "button", title: `Save draft (${modKey}S)`, on: { click: () => saveDraft(false) } }, "Save draft"),
      sendBtn],
    onClose: () => { clearTimeout(timer); document.removeEventListener("selectionchange", updateTools); },
  });
  sh.head.append(closeBtn);
  sh.el.addEventListener("cancel", (e) => { e.preventDefault(); e.stopImmediatePropagation(); tryClose(); }, true);
  sh.el.addEventListener("keydown", (e) => {
    if (isMod(e) && e.key === "Enter") { e.preventDefault(); send(); }
    else if (isMod(e) && e.key.toLowerCase() === "s") { e.preventDefault(); saveDraft(false); }
  });
  sh.el.addEventListener("dragover", (e) => { if (e.dataTransfer?.types?.includes("Files")) { e.preventDefault(); sh.el.classList.add("drop"); } });
  sh.el.addEventListener("dragleave", (e) => { if (e.target === sh.el) sh.el.classList.remove("drop"); });
  sh.el.addEventListener("drop", (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    sh.el.classList.remove("drop");
    addFiles([...e.dataTransfer.files]);
  });
  setPlain(plain);
  ready = true;
  // Focus where the person starts typing.
  setTimeout(() => {
    if (mode === "forward" || !to.count()) to.input.focus();
    else if (!subject.value) subject.focus();
    else {
      const target = plain ? textarea : editor;
      target.focus();
      if (!plain) {
        const r = document.createRange();
        r.setStart(editor, 0);
        r.collapse(true);
        getSelection().removeAllRanges();
        getSelection().addRange(r);
      } else textarea.setSelectionRange(0, 0);
    }
  }, 30);
}

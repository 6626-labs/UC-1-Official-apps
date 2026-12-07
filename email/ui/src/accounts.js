// Settings and the add-account sheet.

import { h, icon, clear, sheet, toast, confirmSheet } from "./dom.js";
import { S, emit, applyState, acctById } from "./state.js";
import { loadFolders } from "./sidebar.js";
import * as api from "./api.js";

const secLabels = { tls: "SSL/TLS", starttls: "STARTTLS", none: "None (not encrypted)" };

function field(label, input, hint) {
  const id = "f" + Math.random().toString(36).slice(2);
  input.id = id;
  return h("div.field", h("label", { for: id }, label), input, hint ? h("div.hint", hint) : null);
}

function securitySelect(value) {
  return h("select", {}, Object.entries(secLabels).map(([v, l]) => h("option", { value: v, selected: v === value }, l)));
}

// serverFields edits one server (IMAP or SMTP).
function serverFields(title, s, { showUser = true, password } = {}) {
  const host = h("input", { type: "text", value: s.host || "", autocomplete: "off", spellcheck: false, placeholder: title === "Incoming (IMAP)" ? "imap.example.com" : "smtp.example.com" });
  const port = h("input", { type: "number", value: s.port || "", min: "1", max: "65535", inputmode: "numeric" });
  const sec = securitySelect(s.security || "tls");
  const user = h("input", { type: "text", value: s.username || "", autocomplete: "off", spellcheck: false, placeholder: "Your email address" });
  const defaults = { tls: title.startsWith("In") ? 993 : 465, starttls: title.startsWith("In") ? 143 : 587, none: title.startsWith("In") ? 143 : 587 };
  sec.addEventListener("change", () => { if (!port.value || Object.values(defaults).includes(+port.value)) port.value = defaults[sec.value]; warn.hidden = sec.value !== "none"; });
  const warn = h("div.hint.warn", { hidden: sec.value !== "none" }, "Without encryption your password and mail cross the network readable by anyone on the way. Use only for a server on your own network.");
  const el = h("fieldset.server", h("legend", title),
    h("div.grid-server", field("Server", host), field("Port", port), field("Security", sec)),
    showUser ? field("User name", user, "Leave empty to use your email address.") : null,
    password || null, warn);
  return {
    el,
    value: () => ({ host: host.value.trim(), port: +port.value || 0, security: sec.value, username: user.value.trim() }),
    set: (v) => { host.value = v.host || ""; port.value = v.port || ""; sec.value = v.security || "tls"; user.value = v.username || ""; warn.hidden = sec.value !== "none"; },
  };
}

// ---- OAuth sign-in panels --------------------------------------------------------

// googleSignIn: open Google's consent page in a new tab, then paste back the
// address the browser lands on (Google sends desktop apps to 127.0.0.1).
function googleSignIn(emailInput, done) {
  const box = h("div.oauth-box");
  const start = async () => {
    const tab = window.open("about:blank", "_blank", "noopener=no");
    try {
      const res = await api.post("api/oauth/start", { provider: "google", email: emailInput.value.trim() });
      if (tab) tab.location.href = res.url;
      else window.open(res.url, "_blank");
      const paste = h("input", { type: "url", placeholder: "http://127.0.0.1:53682/?state=…&code=…", "aria-label": "Address from the browser" });
      const finish = h("button", { type: "button", on: { click: async () => {
        finish.disabled = true;
        try {
          await api.post("api/oauth/finish", { flow: res.flow, url: paste.value });
          clear(box, h("div.banner.ok", icon("check"), h("span", "Signed in with Google.")));
          done(res.flow);
        } catch (e) { finish.disabled = false; toast(e.message, { error: true }); }
      } } }, "Finish sign-in");
      clear(box,
        h("ol.steps",
          h("li", "In the new tab, sign in to Google and allow access to your mail."),
          h("li", "The tab then shows an error such as “This site can’t be reached”. That is expected: nothing on your computer answers that address."),
          h("li", "Copy the whole address from that tab’s address bar, paste it here, and choose Finish sign-in.")),
        h("div.paste-row", paste, finish));
      paste.focus();
    } catch (e) {
      tab?.close();
      toast(e.message, { error: true, ms: 9000 });
    }
  };
  clear(box, h("button.oauth-btn", { type: "button", on: { click: start } }, h("span.mono-g", "G"), "Sign in with Google"));
  return box;
}

// microsoftSignIn: device-code sign-in, which needs no redirect.
function microsoftSignIn(done) {
  const box = h("div.oauth-box");
  let timer = null;
  const start = async () => {
    try {
      const res = await api.post("api/oauth/start", { provider: "microsoft" });
      const code = h("code.device-code", res.userCode);
      const state = h("p.small.muted", { role: "status" }, "Waiting for you to sign in…");
      clear(box,
        h("ol.steps",
          h("li", "Open ", h("a", { href: res.verificationUri, target: "_blank", rel: "noopener noreferrer" }, res.verificationUri.replace(/^https:\/\//, "")), " in a new tab."),
          h("li", "Enter this code, then sign in and accept:")),
        h("div.code-row", code, h("button.quiet.small", { type: "button", on: { click: () => navigator.clipboard?.writeText(res.userCode).then(() => toast("Code copied.")) } }, "Copy")),
        state);
      const poll = async () => {
        if (!box.isConnected) return;
        try {
          const r = await api.post("api/oauth/poll", { flow: res.flow });
          if (r.status === "done") {
            clear(box, h("div.banner.ok", icon("check"), h("span", "Signed in with Microsoft.")));
            done(res.flow);
            return;
          }
        } catch (e) {
          clear(box, h("div.banner.warn", icon("warn"), h("span", e.message)), h("button.quiet", { type: "button", on: { click: start } }, "Start again"));
          return;
        }
        timer = setTimeout(poll, Math.max(2, res.interval) * 1000);
      };
      timer = setTimeout(poll, Math.max(2, res.interval) * 1000);
    } catch (e) {
      toast(e.message, { error: true, ms: 9000 });
    }
  };
  clear(box, h("button.oauth-btn", { type: "button", on: { click: start } }, h("span.mono-ms", "M"), "Sign in with Microsoft"));
  box.stop = () => clearTimeout(timer);
  return box;
}

// ---- the account form (provider preset or custom) -------------------------------

function accountForm(p, { custom = false, onDone, back }) {
  const name = h("input", { type: "text", autocomplete: "name", placeholder: "Your name, as recipients see it" });
  const email = h("input", { type: "email", autocomplete: "email", placeholder: "name@example.com", spellcheck: false });
  const label = h("input", { type: "text", placeholder: "Shown in the sidebar, like “Work”" });
  const pass = h("input", { type: "password", autocomplete: "new-password", placeholder: p.passLabel || "Password" });
  const smtpPass = h("input", { type: "password", autocomplete: "new-password", placeholder: "Leave empty to use the same password" });
  const imapS = serverFields("Incoming (IMAP)", p.imap || {});
  const smtpS = serverFields("Outgoing (SMTP)", p.smtp || {}, { password: field("Password for sending", smtpPass) });
  const auth = h("select", {}, [["password", "Password"], ["oauth-google", "Sign in with Google (OAuth 2.0)"], ["oauth-microsoft", "Sign in with Microsoft (OAuth 2.0)"]].map(([v, l]) => h("option", { value: v, selected: v === (p.auth || "password") }, l)));
  const sentCopy = h("input", { type: "checkbox", checked: !!p.sentCopy });
  let flow = "";
  const oauthKind = custom ? "" : p.oauth;
  const oauthReady = oauthKind && S.oauth[oauthKind];
  let usePassword = !oauthReady && !(p.oauthOnly && !oauthReady) ? true : !oauthReady;
  const results = h("div.test-results", { role: "status", "aria-live": "polite" });

  // Fill servers from the preset for this address (GMX Germany, iCloud user names).
  const syncPreset = () => {
    if (custom) return;
    const addr = email.value.trim();
    let im = { ...p.imap }, sm = { ...p.smtp };
    const dom = addr.split("@")[1]?.toLowerCase();
    for (const o of p.overrides || []) if (o.domains.includes(dom)) { im.host = o.imap; sm.host = o.smtp; }
    const local = addr.split("@")[0];
    im.username = p.userForm === "localpart" && addr.includes("@") ? local : "";
    sm.username = (p.smtpForm || p.userForm) === "localpart" && addr.includes("@") ? local : "";
    imapS.set(im);
    smtpS.set(sm);
  };
  email.addEventListener("change", syncPreset);
  email.addEventListener("blur", syncPreset);
  if (!custom) syncPreset();

  const authArea = h("div.auth-area");
  const drawAuth = () => {
    const out = [];
    if (oauthKind && !usePassword) {
      out.push(oauthKind === "google" ? googleSignIn(email, (f) => { flow = f; }) : microsoftSignIn((f) => { flow = f; }));
      if (!p.oauthOnly) out.push(h("button.link.small", { type: "button", on: { click: () => { usePassword = true; flow = ""; drawAuth(); } } }, "Use an app password instead"));
    } else {
      if (oauthKind && !oauthReady) {
        const msg = oauthKind === "google"
          ? "Sign in with Google is not set up on this UC-1 yet: it needs a Google OAuth client ID (Settings, Sign-in apps). Until then, use an app password."
          : "Microsoft accepts only its own sign-in (OAuth) for Outlook.com and most work accounts, and that needs a Microsoft app ID on this UC-1 (Settings, Sign-in apps). An app password works only for some accounts.";
        out.push(h("div.banner" + (p.oauthOnly ? ".warn" : ".info"), icon(p.oauthOnly ? "warn" : "info"), h("span", msg)));
      }
      out.push(field(p.passLabel || "Password", pass));
      if (oauthReady) out.push(h("button.link.small", { type: "button", on: { click: () => { usePassword = false; drawAuth(); } } }, oauthKind === "google" ? "Sign in with Google instead" : "Sign in with Microsoft instead"));
    }
    clear(authArea, out);
  };
  drawAuth();

  const advanced = h("details.advanced", { open: custom }, h("summary", "Server settings"),
    custom ? field("Sign in with", auth) : null,
    imapS.el, smtpS.el,
    h("label.check", sentCopy, h("span", "The server files sent mail in Sent by itself"), h("span.hint", "Gmail and Microsoft do. Otherwise Mail saves a copy there.")));
  const form = h("form.acct-form", { on: { submit: (e) => { e.preventDefault(); submit(false); } } },
    !custom ? h("div.prov-head", h("span.mono", { style: { background: p.color } }, p.monogram), h("div", h("h3", p.name), p.help ? h("p.small.muted", p.help, " ", p.helpUrl ? h("a", { href: p.helpUrl, target: "_blank", rel: "noopener noreferrer" }, "Open help") : null) : null)) : h("p.small.muted", "Enter the settings your mail provider gives for mail apps (IMAP and SMTP)."),
    p.planNote ? h("div.banner.warn", icon("info"), h("span", p.planNote)) : null,
    field("Your name", name),
    field("Email address", email),
    custom ? null : null,
    authArea,
    field("Account description", label, "Optional."),
    advanced,
    results);

  const collect = (skipTest) => {
    const im = imapS.value(), sm = smtpS.value();
    const a = custom ? auth.value : oauthKind && !usePassword ? (oauthKind === "google" ? "oauth-google" : "oauth-microsoft") : "password";
    return {
      provider: p.id, name: name.value.trim(), email: email.value.trim(), label: label.value.trim(),
      imap: im, smtp: sm, auth: a, sentCopy: sentCopy.checked, password: a === "password" ? pass.value : "", smtpPassword: smtpPass.value,
      oauthFlow: flow, skipTest,
    };
  };
  let busy = false;
  const submit = async (skipTest) => {
    if (busy) return;
    const req = collect(skipTest);
    if (!req.email) { email.focus(); toast("Enter your email address.", { error: true }); return; }
    if (req.auth !== "password" && !flow) { toast("Sign in first.", { error: true }); return; }
    if (req.auth === "password" && !req.password) { pass.focus(); toast("Enter the " + (p.passLabel || "password").toLowerCase() + ".", { error: true }); return; }
    busy = true;
    onDone.busy(true);
    clear(results, h("div.checking", h("span.spin"), skipTest ? "Saving…" : "Checking the incoming and outgoing servers…"));
    try {
      const res = await api.post("api/accounts", req);
      applyState(res.state);
      emit("accounts");
      if (res.warning) toast(res.warning, { error: true, ms: 9000 });
      onDone.ok(res.account);
    } catch (e) {
      const t = e.data?.test;
      if (t) {
        clear(results,
          h("ul.checks",
            h("li" + (t.imap ? ".bad" : ".good"), icon(t.imap ? "warn" : "check"), h("div", h("strong", "Incoming mail (IMAP): "), t.imap || "Signed in.")),
            h("li" + (t.smtp ? ".bad" : ".good"), icon(t.smtp ? "warn" : "check"), h("div", h("strong", "Outgoing mail (SMTP): "), t.smtp || "Signed in."))),
          h("p.small.muted", "Fix the settings and choose Add account again, or save it anyway to finish later (for example when offline)."),
          h("button.quiet.small", { type: "button", on: { click: () => submit(true) } }, "Save anyway"));
        if (t.imap && t.imap.includes("server") || t.smtp) advanced.open = advanced.open || /server|port|connection|find/i.test(t.imap + t.smtp);
      } else {
        clear(results, h("div.banner.warn", icon("warn"), h("span", e.message)));
      }
    } finally {
      busy = false;
      onDone.busy(false);
    }
  };
  setTimeout(() => name.focus(), 30);
  return { el: form, submit: () => submit(false), stop: () => authArea.querySelector(".oauth-box")?.stop?.() };
}

// ---- add-account sheet ---------------------------------------------------------

export function openAddAccount(after) {
  const main = S.providers.filter((p) => p.main);
  const more = S.providers.filter((p) => !p.main).sort((a, b) => a.name.localeCompare(b.name));
  const viewEl = h("div.add-view");
  const primary = h("button", { type: "submit", hidden: true }, "Add account");
  const backBtn = h("button.quiet", { type: "button", hidden: true }, icon("chevronLeft"), "Back");
  const cancel = h("button.quiet", { type: "button", on: { click: () => sh.close() } }, "Cancel");
  let current = null;
  const sh = sheet({ title: "Add a mail account", cls: "add-sheet", body: viewEl, footer: [backBtn, h("span.grow"), cancel, primary], onClose: () => current?.stop?.() });
  const tile = (p) => h("button.prov-tile", { type: "button", "data-provider": p.id, on: { click: () => choose(p) } },
    h("span.mono", { style: { background: p.color } }, p.monogram), h("span.prov-name", p.name));
  const rowP = (p) => h("button.prov-row", { type: "button", "data-provider": p.id, on: { click: () => choose(p) } },
    h("span.mono.small", { style: { background: p.color } }, p.monogram), h("span.prov-name", p.name),
    !p.supported ? h("span.tag", "Not available in mail apps") : p.planNote ? h("span.tag", "Paid plan") : null,
    icon("chevronRight", "go"));
  const pick = () => {
    current?.stop?.();
    current = null;
    sh.setTitle("Add a mail account");
    primary.hidden = backBtn.hidden = true;
    const list = h("div.more-list", { role: "list", hidden: true, tabindex: "-1" }, more.map(rowP));
    const toggle = h("button.more-toggle", { type: "button", "aria-expanded": "false", on: { click: () => {
      const open = list.hidden;
      list.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.classList.toggle("open", open);
      toggle.querySelector(".more-text").textContent = open ? "Fewer providers" : "More providers";
      if (open) list.querySelector("button")?.focus();
    } } }, h("span.more-text", "More providers"), h("span.muted.small", more.length + " more"), icon("chevronDown", "chev"));
    clear(viewEl, h("div.pick-view",
      h("p.small.muted.intro", "Choose your provider. Your password or sign-in stays on this UC-1."),
      h("div.prov-grid", main.map(tile)),
      toggle,
      list,
      h("span.grow"),
      h("button.custom-btn", { type: "button", on: { click: () => choose(S.custom, true) } }, icon("gear"), h("span", "Custom mail server settings"), icon("chevronRight", "go"))));
    viewEl.querySelector(".prov-tile")?.focus();
  };
  const choose = (p, custom) => {
    backBtn.hidden = false;
    backBtn.onclick = pick;
    if (!p.supported) {
      sh.setTitle(p.name);
      primary.hidden = true;
      clear(viewEl, h("div.unsupported",
        h("div.prov-head", h("span.mono", { style: { background: p.color } }, p.monogram), h("div", h("h3", p.name + " can’t be added"))),
        h("p", p.why),
        h("h4", "What you can do instead"),
        h("ul", (p.instead || []).map((t) => h("li", t))),
        p.helpUrl ? h("p.small", h("a", { href: p.helpUrl, target: "_blank", rel: "noopener noreferrer" }, "Read " + p.name + "’s help")) : null));
      backBtn.focus();
      return;
    }
    sh.setTitle(custom ? "Custom mail server" : "Add " + p.name);
    current = accountForm(p, {
      custom,
      onDone: {
        busy: (b) => { primary.disabled = b; primary.textContent = b ? "Checking…" : "Add account"; },
        ok: (a) => {
          sh.close();
          toast("Added " + a.email + ".");
          loadFolders(a.id);
          emit("open-folder", { acct: a.id, folder: "INBOX" });
          after?.(a);
        },
      },
    });
    primary.hidden = false;
    primary.onclick = (e) => { e.preventDefault(); current.submit(); };
    clear(viewEl, current.el);
  };
  pick();
}

// ---- settings sheet ---------------------------------------------------------------

export function openSettings(opts = {}) {
  const tabs = [["accounts", "Accounts"], ["general", "General"], ["signin", "Sign-in apps"]];
  let tab = "accounts";
  let selAcct = opts.acct || S.accounts[0]?.id;
  const seg = h("div.seg", { role: "tablist" });
  const panel = h("div.settings-panel", { role: "tabpanel" });
  const sh = sheet({ title: "Settings", cls: "settings-sheet", body: [seg, panel], footer: [h("span.small.muted", "Settings are saved on this UC-1."), h("span.grow"), h("button", { type: "button", on: { click: () => sh.close() } }, "Done")] });
  const drawTabs = () => clear(seg, tabs.map(([id, l]) => h("button" + (tab === id ? ".on" : ""), { type: "button", role: "tab", "aria-selected": String(tab === id), on: { click: () => { tab = id; draw(); } } }, l)));
  const draw = () => {
    drawTabs();
    if (tab === "accounts") clear(panel, accountsTab());
    else if (tab === "general") clear(panel, generalTab());
    else clear(panel, signinTab());
  };
  const accountsTab = () => {
    const list = h("div.acct-list", { role: "listbox", "aria-label": "Accounts" }, S.accounts.map((a, i) => h("div.acct-item" + (a.id === selAcct ? ".on" : ""), { role: "option", tabindex: "0", "aria-selected": String(a.id === selAcct), on: { click: () => { selAcct = a.id; draw(); }, keydown: (e) => { if (e.key === "Enter") { selAcct = a.id; draw(); } } } },
      h("span.acct-dot", { style: { background: a.color } }),
      h("div.acct-text", h("div", a.label || a.email), h("div.small.muted", a.email)),
      h("div.order",
        h("button.tool.tiny", { type: "button", title: "Move up", "aria-label": "Move up", disabled: i === 0, on: { click: (e) => { e.stopPropagation(); reorder(i, -1); } } }, icon("up")),
        h("button.tool.tiny", { type: "button", title: "Move down", "aria-label": "Move down", disabled: i === S.accounts.length - 1, on: { click: (e) => { e.stopPropagation(); reorder(i, 1); } } }, icon("down"))))));
    const add = h("button.add-acct", { type: "button", on: { click: () => openAddAccount((a) => { selAcct = a.id; }) } }, icon("plus"), "Add account");
    const a = acctById(selAcct);
    return h("div.accounts-tab", h("div.acct-col", add, S.accounts.length ? list : h("p.small.muted", "No accounts yet.")), a ? accountDetail(a) : h("div.acct-detail.empty", h("p.muted", "Add an account to read and send mail.")));
  };
  const reorder = async (i, d) => {
    const ids = S.accounts.map((a) => a.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    try {
      applyState(await api.post("api/accounts/order", { ids }));
      emit("accounts");
      draw();
    } catch (e) { toast(e.message, { error: true }); }
  };
  const accountDetail = (a) => {
    const p = S.providers.find((x) => x.id === a.provider) || S.custom;
    const label = h("input", { type: "text", value: a.label || "" });
    const name = h("input", { type: "text", value: a.name || "" });
    const aliases = h("input", { type: "text", value: (a.aliases || []).join(", "), placeholder: "other@example.com, …", spellcheck: false });
    const sig = h("textarea", { rows: "4", placeholder: "Added under new messages and replies" });
    sig.value = a.signature || "";
    const pass = h("input", { type: "password", autocomplete: "new-password", placeholder: a.hasPassword ? "Saved on this UC-1. Type to change." : "Password" });
    const imapS = serverFields("Incoming (IMAP)", a.imap);
    const smtpPass = h("input", { type: "password", autocomplete: "new-password", placeholder: "Same as incoming unless set" });
    const smtpS = serverFields("Outgoing (SMTP)", a.smtp, { password: a.auth === "password" ? field("Password for sending", smtpPass) : null });
    const sentCopy = h("input", { type: "checkbox", checked: a.sentCopy });
    let flow = "";
    const oauth = a.auth !== "password";
    const signIn = oauth ? (a.auth === "oauth-google" ? googleSignIn({ value: a.email }, (f) => { flow = f; save(); }) : microsoftSignIn((f) => { flow = f; save(); })) : null;
    const save = async () => {
      try {
        const res = await api.post("api/accounts/update", {
          id: a.id, provider: a.provider, label: label.value, name: name.value, email: a.email, aliases: aliases.value.split(/[,;\s]+/).filter(Boolean),
          signature: sig.value, imap: imapS.value(), smtp: smtpS.value(), auth: a.auth, sentCopy: sentCopy.checked,
          password: pass.value, smtpPassword: smtpPass.value, oauthFlow: flow,
        });
        applyState(res.state);
        emit("accounts");
        toast("Saved." + (res.warning ? " " + res.warning : ""));
        draw();
      } catch (e) { toast(e.message, { error: true }); }
    };
    const test = async (btn) => {
      btn.disabled = true;
      btn.textContent = "Checking…";
      try {
        const r = await api.post("api/accounts/test", { id: a.id, provider: a.provider, label: label.value, name: name.value, email: a.email, imap: imapS.value(), smtp: smtpS.value(), auth: a.auth, password: pass.value, smtpPassword: smtpPass.value });
        toast(r.ok ? "Both servers accept the sign-in." : [r.imap, r.smtp].filter(Boolean).join(" "), { error: !r.ok, ms: r.ok ? 3000 : 9000 });
      } catch (e) { toast(e.message, { error: true, ms: 9000 }); }
      btn.disabled = false;
      btn.textContent = "Check connection";
    };
    const remove = async () => {
      if (!(await confirmSheet("Remove " + (a.label || a.email) + "?", "Mail forgets this account on this UC-1: its sign-in, its Outbox and the messages you saved from it. Mail on the server is not touched.", "Remove account", { danger: true }))) return;
      try {
        applyState(await api.post("api/accounts/delete", { id: a.id }));
        delete S.folders[a.id];
        if (S.sel.acct === a.id) { S.sel = { acct: null, folder: null }; S.list = null; emit("show-message", null); }
        emit("accounts");
        selAcct = S.accounts[0]?.id;
        draw();
        toast("Account removed.");
      } catch (e) { toast(e.message, { error: true }); }
    };
    return h("form.acct-detail", { on: { submit: (e) => { e.preventDefault(); save(); } } },
      h("div.prov-head", h("span.mono", { style: { background: p.color } }, p.monogram), h("div", h("h3", a.email), h("p.small.muted", p.name + (oauth ? " · signed in with " + (a.auth === "oauth-google" ? "Google" : "Microsoft") : "")))),
      field("Description", label),
      field("Your name", name),
      field("Also send from", aliases, "Other addresses of this account you may send from."),
      field("Signature", sig),
      oauth ? h("div.field", h("label", "Sign-in"), a.signedIn ? h("p.small.muted", "Signed in. Sign in again if Mail reports that the sign-in expired.") : h("p.small.err", "Signed out."), signIn) : field("Password", pass),
      h("details.advanced", h("summary", "Server settings"), imapS.el, smtpS.el,
        h("label.check", sentCopy, h("span", "The server files sent mail in Sent by itself"))),
      h("div.actions",
        h("button", { type: "submit" }, "Save"),
        h("button.quiet", { type: "button", on: { click: (e) => test(e.currentTarget) } }, "Check connection"),
        h("span.grow"),
        h("button.danger", { type: "button", on: { click: remove } }, "Remove account")));
  };
  const generalTab = () => {
    const mark = h("input", { type: "checkbox", checked: S.settings.markRead });
    const remote = h("input", { type: "checkbox", checked: S.settings.remoteImages });
    const save = async (patch) => {
      try {
        applyState(await api.post("api/settings", patch));
        toast("Saved.");
      } catch (e) { toast(e.message, { error: true }); }
    };
    mark.addEventListener("change", () => save({ markRead: mark.checked }));
    remote.addEventListener("change", () => save({ remoteImages: remote.checked }));
    return h("div.general",
      h("label.check", mark, h("span", "Mark messages as read when opened")),
      h("label.check", remote, h("span", "Load remote pictures without asking"), h("span.hint", "Off is more private: senders often use pictures to learn when and where you read their mail.")),
      h("p.small.muted", "Mail connects to your mail servers only while this page is open, and checks for new mail about once a minute while it is visible. ", h("a", { href: "LICENSES.txt", target: "_blank", rel: "noopener" }, "Licences")));
  };
  const signinTab = () => {
    const gid = h("input", { type: "text", value: S.settings.googleClientId || "", placeholder: S.oauth.googleEnv ? "Set by the app's environment" : "123456-abc.apps.googleusercontent.com", spellcheck: false });
    const gsec = h("input", { type: "password", placeholder: S.settings.googleSecretSet ? "Saved. Type to change." : "Client secret (Desktop app clients have one)", autocomplete: "off" });
    const ms = h("input", { type: "text", value: S.settings.msClientId || "", placeholder: S.oauth.microsoftEnv ? "Set by the app's environment" : "00000000-0000-0000-0000-000000000000", spellcheck: false });
    const save = async () => {
      try {
        applyState(await api.post("api/settings", { googleClientId: gid.value, googleClientSecret: gsec.value, msClientId: ms.value }));
        toast("Saved.");
        draw();
      } catch (e) { toast(e.message, { error: true }); }
    };
    const st = (ok) => h("span.tag" + (ok ? ".good" : ""), ok ? "Ready" : "Not set up");
    return h("form.signin", { on: { submit: (e) => { e.preventDefault(); save(); } } },
      h("p.small.muted", "Gmail and Microsoft accounts can sign in with OAuth instead of a password. That needs an app registration (a client ID). 6626 Labs will ship its own; until then you can enter one you registered yourself. Without one, Gmail works with an app password; Outlook.com needs Microsoft sign-in."),
      h("fieldset.server", h("legend", "Google ", st(S.oauth.google)),
        field("Client ID", gid), field("Client secret", gsec, "Create a “Desktop app” OAuth client in Google Cloud with the Gmail API scope https://mail.google.com/.")),
      h("fieldset.server", h("legend", "Microsoft ", st(S.oauth.microsoft)),
        field("Application (client) ID", ms, "Register an app in Microsoft Entra for personal and work accounts, allow public client flows, and add the IMAP.AccessAsUser.All and SMTP.Send permissions.")),
      h("div.actions", h("button", { type: "submit" }, "Save")));
  };
  draw();
}

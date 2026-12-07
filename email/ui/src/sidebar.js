// The source list: a tree of accounts, each with its folders.

import { h, icon, clear, menu, iconButton, modKey } from "./dom.js";
import { S, emit, on, pref, acctById } from "./state.js";
import * as api from "./api.js";

const roleIcon = { inbox: "inbox", drafts: "drafts", sent: "sent", archive: "archive", junk: "junk", trash: "trash", all: "all", flagged: "flag", outbox: "outbox", saved: "saved" };

let root, treeEl;

export function mountSidebar(el) {
  root = el;
  const open = pref("folderOpen");
  if (Array.isArray(open)) S.folderOpen = new Set(open);
  treeEl = h("div.tree", { role: "tree", "aria-label": "Mail accounts and folders", on: { keydown: treeKeys } });
  clear(root,
    h("div.side-top",
      h("span.side-title", "Mailboxes"),
      h("span.grow"),
      iconButton("compose", "New message", () => emit("compose", { mode: "new" }), "N"),
      iconButton("gear", "Settings", () => emit("settings"), modKey + ",")),
    treeEl,
    h("div.side-foot", icon("lock"), h("span", "Passwords and saved mail stay on this UC-1.")));
  on("folders", renderTree);
  on("select", renderTree);
  on("accounts", renderTree);
  renderTree();
}

export async function loadFolders(acctId, quiet) {
  const f = (S.folders[acctId] ||= { tree: [], outbox: 0, saved: 0 });
  if (!quiet) f.loading = true;
  f.error = "";
  renderTree();
  try {
    const res = await api.get("api/folders", { acct: acctId });
    Object.assign(f, { tree: res.folders, outbox: res.outbox, saved: res.saved, loading: false, loaded: true });
  } catch (e) {
    f.loading = false;
    f.error = e.message;
  }
  emit("folders", acctId);
}

function toggleAccount(id) {
  if (S.collapsed.has(id)) S.collapsed.delete(id);
  else S.collapsed.add(id);
  api.post("api/settings", { collapsed: [...S.collapsed] }).catch(() => {});
  if (!S.collapsed.has(id) && !S.folders[id]?.loaded) loadFolders(id);
  renderTree();
}

function toggleFolder(key) {
  if (S.folderOpen.has(key)) S.folderOpen.delete(key);
  else S.folderOpen.add(key);
  pref("folderOpen", [...S.folderOpen].slice(-300));
  renderTree();
}

function count(n) {
  return n ? h("span.count", { "aria-label": n + " unread" }, n > 9999 ? "9999+" : String(n)) : null;
}

function folderRow(acct, f, depth) {
  const key = acct.id + "\u0000" + f.path;
  const kids = f.children || [];
  const open = S.folderOpen.has(key);
  const selected = S.sel.acct === acct.id && S.sel.folder === f.path;
  const num = f.role === "drafts" ? f.total : f.role === "sent" || f.role === "trash" || f.role === "archive" || f.role === "all" ? 0 : f.unread;
  const row = h("div.node.folder" + (selected ? ".on" : "") + (f.noselect ? ".nosel" : ""), {
    role: "treeitem", tabindex: selected ? "0" : "-1", "aria-selected": String(selected), "aria-level": String(depth + 2),
    "aria-expanded": kids.length ? String(open) : null, "data-acct": acct.id, "data-path": f.path,
    style: { paddingLeft: 14 + depth * 16 + "px" },
    on: {
      click: () => { if (!f.noselect) emit("open-folder", { acct: acct.id, folder: f.path }); else if (kids.length) toggleFolder(key); },
      contextmenu: (e) => { e.preventDefault(); folderMenu(acct, f, e); },
    },
  },
  kids.length ? h("button.disclose" + (open ? ".open" : ""), { type: "button", tabindex: "-1", "aria-label": open ? "Collapse" : "Expand", on: { click: (e) => { e.stopPropagation(); toggleFolder(key); } } }, icon("chevronRight")) : h("span.disclose-pad"),
  icon(roleIcon[f.role] || "folder", "fi"),
  h("span.label", f.name),
  count(num));
  const out = [row];
  if (kids.length && open) for (const k of kids) out.push(...folderRow(acct, k, depth + 1));
  return out;
}

function localRow(acct, kind, n) {
  const path = "local:" + kind;
  const selected = S.sel.acct === acct.id && S.sel.folder === path;
  return h("div.node.folder.local" + (selected ? ".on" : ""), {
    role: "treeitem", tabindex: selected ? "0" : "-1", "aria-selected": String(selected), "aria-level": "2", "data-acct": acct.id, "data-path": path,
    style: { paddingLeft: "14px" }, title: kind === "saved" ? "Messages saved on this UC-1" : "Messages waiting to be sent",
    on: { click: () => emit("open-folder", { acct: acct.id, folder: path }) },
  }, h("span.disclose-pad"), icon(roleIcon[kind], "fi"), h("span.label", kind === "saved" ? "Saved" : "Outbox"), kind === "outbox" ? count(n) : null);
}

export function renderTree() {
  if (!treeEl) return;
  const focusPath = document.activeElement?.closest?.(".tree") ? document.activeElement.dataset.path + "|" + document.activeElement.dataset.acct : null;
  const out = [];
  if (!S.accounts.length) {
    out.push(h("div.empty-side", h("p", "No mail accounts yet."), h("button", { type: "button", on: { click: () => emit("add-account") } }, icon("plus"), "Add account")));
  }
  for (const acct of S.accounts) {
    const open = !S.collapsed.has(acct.id);
    const f = S.folders[acct.id];
    out.push(h("div.node.account", {
      role: "treeitem", tabindex: "-1", "aria-expanded": String(open), "aria-level": "1", "data-acct": acct.id, "data-path": "",
      title: acct.email,
      on: { click: () => toggleAccount(acct.id), contextmenu: (e) => { e.preventDefault(); accountMenu(acct, e); } },
    },
    h("span.disclose" + (open ? ".open" : ""), icon("chevronRight")),
    h("span.acct-dot", { style: { background: acct.color } }),
    h("span.label", acct.label || acct.email),
    f?.loading ? h("span.spin", { "aria-label": "Loading" }) : null));
    if (!open) continue;
    const group = [];
    if (f?.error) {
      group.push(h("div.node.err-node", { style: { paddingLeft: "34px" } }, icon("warn"), h("span.label", { title: f.error }, "Could not load folders"),
        h("button.link", { type: "button", on: { click: () => loadFolders(acct.id) } }, "Retry")));
    }
    const tree = f?.tree || [];
    let placedLocal = false;
    const placeLocal = () => {
      if (placedLocal) return;
      placedLocal = true;
      group.push(localRow(acct, "outbox", f?.outbox || 0), localRow(acct, "saved", f?.saved || 0));
    };
    for (const node of tree) {
      // Outbox and Saved come after Sent, before Archive.
      if (!placedLocal && ["archive", "junk", "trash", ""].includes(node.role || "") ) placeLocal();
      group.push(...folderRow(acct, node, 0));
    }
    if (f?.loaded || f?.error) placeLocal();
    out.push(h("div.group", { role: "group" }, group));
  }
  clear(treeEl, out);
  if (focusPath) {
    const [p, a] = focusPath.split("|");
    treeEl.querySelector(`.node[data-acct="${CSS.escape(a)}"][data-path="${CSS.escape(p)}"]`)?.focus();
  }
  if (!treeEl.querySelector('[tabindex="0"]')) treeEl.querySelector(".node")?.setAttribute("tabindex", "0");
}

function treeKeys(e) {
  const nodes = [...treeEl.querySelectorAll(".node[role=treeitem]")];
  const i = nodes.indexOf(document.activeElement);
  if (i < 0) return;
  const cur = nodes[i];
  const go = (n) => { if (n) { nodes.forEach((x) => x.setAttribute("tabindex", "-1")); n.setAttribute("tabindex", "0"); n.focus(); } };
  switch (e.key) {
    case "ArrowDown": e.preventDefault(); go(nodes[i + 1]); break;
    case "ArrowUp": e.preventDefault(); go(nodes[i - 1]); break;
    case "ArrowRight":
    case "ArrowLeft": {
      e.preventDefault();
      const exp = cur.getAttribute("aria-expanded");
      const want = e.key === "ArrowRight";
      if (exp != null && (exp === "true") !== want) {
        if (cur.classList.contains("account")) toggleAccount(cur.dataset.acct);
        else toggleFolder(cur.dataset.acct + "\u0000" + cur.dataset.path);
      }
      break;
    }
    case "Enter":
    case " ":
      e.preventDefault();
      cur.click();
      break;
  }
}

function accountMenu(acct, e) {
  menu([
    { label: "Refresh folders", icon: "refresh", action: () => loadFolders(acct.id) },
    { label: "New message from this account", icon: "compose", action: () => emit("compose", { mode: "new", acct: acct.id }) },
    "-",
    { label: "Account settings…", icon: "gear", action: () => emit("settings", { acct: acct.id }) },
  ], { x: e.clientX, y: e.clientY });
}

function folderMenu(acct, f, e) {
  menu([
    { label: "Open", icon: "folder", disabled: f.noselect, action: () => emit("open-folder", { acct: acct.id, folder: f.path }) },
    { label: "Mark all as read", icon: "envelopeOpen", disabled: f.noselect || !f.unread, action: () => emit("mark-all-read", { acct: acct.id, folder: f.path }) },
    { label: "Refresh folders", icon: "refresh", action: () => loadFolders(acct.id) },
  ], { x: e.clientX, y: e.clientY });
}

// setUnread updates a folder's count after a refresh or a flag change.
export function setUnread(acctId, path, unread, total) {
  const walk = (list) => {
    for (const f of list || []) {
      if (f.path === path) {
        if (unread != null) f.unread = Math.max(0, unread);
        if (total != null) f.total = total;
        return true;
      }
      if (walk(f.children)) return true;
    }
    return false;
  };
  if (walk(S.folders[acctId]?.tree)) renderTree();
}

export function bumpUnread(acctId, path, delta) {
  const walk = (list) => {
    for (const f of list || []) {
      if (f.path === path) return f;
      const r = walk(f.children);
      if (r) return r;
    }
    return null;
  };
  const f = walk(S.folders[acctId]?.tree);
  if (f) setUnread(acctId, path, f.unread + delta);
}

export { acctById };

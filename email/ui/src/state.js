// Shared app state and a tiny event bus.

export const S = {
  accounts: [],
  providers: [],
  custom: null,
  settings: {},
  oauth: {},
  limits: {},
  folders: {}, // account id -> {tree, outbox, saved, loading, error}
  collapsed: new Set(), // account ids
  folderOpen: new Set(), // "acct\0path" of expanded folder nodes (default closed)
  sel: { acct: null, folder: null }, // folder: path, "local:outbox" or "local:saved"
  list: null, // {items, total, loading, done, query, scope, error}
  selected: new Set(), // keys of selected rows
  focusKey: null, // the row shown in the reader
  view: "list", // narrow screens: sidebar, list or reader
};

const subs = {};
export function on(ev, fn) {
  (subs[ev] ||= []).push(fn);
}
export function emit(ev, data) {
  for (const fn of subs[ev] || []) fn(data);
}

export function applyState(st) {
  S.accounts = st.accounts;
  S.providers = st.providers;
  S.custom = st.custom;
  S.settings = st.settings;
  S.oauth = st.oauth;
  S.limits = st.limits;
  S.collapsed = new Set(st.settings.collapsed || []);
}

export const acctById = (id) => S.accounts.find((a) => a.id === id);
export const isLocal = (folder) => folder === "local:outbox" || folder === "local:saved";

// rowKey identifies a list row: UID for server folders, id for local ones;
// account-wide search rows carry their folder.
export const rowKey = (it) => (it.id ? "id:" + it.id : (it.folder || S.sel.folder) + "\u0000" + it.uid);

export function folderRole(acct, path) {
  const walk = (list) => {
    for (const f of list || []) {
      if (f.path === path) return f.role || "";
      const r = walk(f.children);
      if (r != null) return r;
    }
    return null;
  };
  return walk(S.folders[acct]?.tree) || "";
}

export function rolePath(acct, role) {
  const walk = (list) => {
    for (const f of list || []) {
      if (f.role === role) return f.path;
      const r = walk(f.children);
      if (r) return r;
    }
    return "";
  };
  return walk(S.folders[acct]?.tree);
}

export function folderName(acct, path) {
  if (path === "local:outbox") return "Outbox";
  if (path === "local:saved") return "Saved";
  const walk = (list) => {
    for (const f of list || []) {
      if (f.path === path) return f.name;
      const r = walk(f.children);
      if (r) return r;
    }
    return "";
  };
  return walk(S.folders[acct]?.tree) || path;
}

const store = (() => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
})();

// prefs are per-browser conveniences (open folders, pane widths).
export function pref(key, value) {
  try {
    if (value === undefined) return JSON.parse(store?.getItem("uc1-mail:" + key) || "null");
    store?.setItem("uc1-mail:" + key, JSON.stringify(value));
  } catch {
    return null;
  }
}

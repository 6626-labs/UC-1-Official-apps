// The library: databases kept on this device, folders, import, Recently deleted.
import { api, importFile } from "./api.js";
import { h, clear, button, icon, say, unsay, dialog, ask, confirmBox, popup, bytes, when } from "./dom.js";
import { vaultStatus, ensureVault, lockVault, connectionDialog } from "./connections.js";

const ACCEPT = ".db,.sqlite,.sqlite3,application/vnd.sqlite3,application/x-sqlite3";

// view: "all", "trash" or a folder id.
export async function showLibrary(root, view, go) {
  document.body.classList.remove("ws");
  let data;
  try {
    data = await api("GET", "api/library");
  } catch (e) {
    clear(root, h("p", { class: "err", role: "alert", style: "margin:16px 28px" }, e.message));
    return;
  }
  const folders = data.folders;
  const folder = folders.find((f) => f.id === view);
  if (view !== "all" && view !== "trash" && !folder) return go("");
  const trash = view === "trash";
  let query = "";
  let imports = 0;

  const refresh = () => showLibrary(root, view, go);
  const fail = (e) => say(e.message, "err");
  const vault = await vaultStatus().catch(() => ({ exists: false, unlocked: false }));

  // A server connection opens once the vault is unlocked.
  const openItem = async (it) => {
    if (it.kind === "server" && !(await ensureVault().catch(() => false))) return;
    go("db/" + encodeURIComponent(it.id));
  };
  const newConnection = async () => {
    if (!(await ensureVault().catch(() => false))) return;
    connectionDialog(null, refresh);
  };
  const settings = async (it) => {
    if (!(await ensureVault().catch(() => false))) return;
    try {
      const { connections } = await api("GET", "api/connections");
      const c = connections.find((x) => x.id === it.id);
      if (!c) return say("That connection is not in the vault.", "err");
      connectionDialog(c, refresh);
    } catch (e) {
      fail(e);
    }
  };
  const toggleVault = async () => {
    try {
      if (vault.unlocked) await lockVault();
      else if (!(await ensureVault())) return;
      refresh();
    } catch (e) {
      fail(e);
    }
  };

  const search = h("input", { type: "search", placeholder: "Search databases", "aria-label": "Search databases", oninput: () => draw() });
  const picker = h("input", { type: "file", accept: ACCEPT, multiple: true, class: "hide", onchange: () => startImports([...picker.files]) });
  const progress = h("div", { id: "imports" });

  async function startImports(files) {
    picker.value = "";
    for (const f of files) {
      imports++;
      const row = h("div", { class: "progress" });
      const fill = h("i", { style: "width:0%" });
      const label = h("span", null, "");
      const ctl = new AbortController();
      row.append(label, h("div", { class: "bar" }, fill), button("Cancel", { class: "quiet", onclick: () => ctl.abort() }));
      progress.append(row);
      try {
        const it = await importFile(
          f,
          folder?.id,
          (frac, phase) => {
            label.textContent = phase === "sending" ? "Importing " + f.name + " " + Math.round(frac * 100) + "%" : "Checking " + f.name + "…";
            fill.style.width = Math.round(frac * 100) + "%";
          },
          ctl.signal,
        );
        say("Imported " + it.name + ".");
      } catch (e) {
        if (e.name === "AbortError") say("Import of " + f.name + " cancelled.");
        else say("Could not import " + f.name + ". " + e.message, "err");
      } finally {
        row.remove();
        imports--;
      }
    }
    if (!imports) refresh();
  }

  async function newDatabase() {
    const name = await ask({ title: "New database", label: "Name", value: "Untitled", ok: "Create" });
    if (!name) return;
    try {
      const it = await api("POST", "api/library/items", { name, folder: folder?.id || "" });
      go("db/" + encodeURIComponent(it.id));
    } catch (e) {
      fail(e);
    }
  }

  async function rename(it) {
    const name = await ask({ title: "Rename", label: "Name", value: it.name });
    if (name && name !== it.name) await act(() => api("PATCH", "api/library/items/" + it.id, { name }));
  }

  async function move(it) {
    const select = h("select", { "aria-label": "Folder" }, h("option", { value: "" }, "All databases (no folder)"), folders.map((f) => h("option", { value: f.id }, f.name)));
    select.value = it.folder || "";
    dialog({
      title: "Move to folder",
      body: [h("label", null, "Folder"), select],
      actions: [
        { label: "Move", run: () => act(() => api("PATCH", "api/library/items/" + it.id, { folder: select.value })) },
        { label: "Cancel", kind: "quiet" },
      ],
    });
  }

  async function act(fn) {
    try {
      await fn();
      refresh();
    } catch (e) {
      fail(e);
    }
  }

  function menuFor(it, anchor) {
    if (it.kind === "server" && !trash) {
      return popup(
        anchor,
        [
          { label: "Open", run: () => openItem(it) },
          { label: "Connection settings…", run: () => settings(it) },
          { label: "Move to folder", run: () => move(it) },
          "-",
          { label: "Delete connection…", run: () => settings(it) },
        ],
        { align: "right" },
      );
    }
    const items = trash
      ? [
          { label: "Restore", run: () => act(() => api("PATCH", "api/library/items/" + it.id, { deleted: false })) },
          {
            label: "Delete permanently",
            run: async () => {
              if (await confirmBox({ title: "Delete permanently?", text: it.name + " will be removed from this device and cannot be recovered.", ok: "Delete permanently", danger: true })) act(() => api("DELETE", "api/library/items/" + it.id));
            },
          },
        ]
      : [
          { label: "Open", run: () => openItem(it) },
          { label: "Rename", run: () => rename(it) },
          { label: "Duplicate", run: () => act(() => api("POST", "api/library/items/" + it.id + "/duplicate", {})) },
          { label: "Move to folder", run: () => move(it) },
          { label: "Download file", run: () => (location.href = "api/db/" + encodeURIComponent(it.id) + "/download") },
          "-",
          { label: "Delete", run: () => act(() => api("PATCH", "api/library/items/" + it.id, { deleted: true })) },
        ];
    popup(anchor, items, { align: "right" });
  }

  const list = trash ? data.deleted : data.items.filter((i) => view === "all" || i.folder === view);
  const body = h("div", { class: "wrap" });

  function draw() {
    query = search.value.trim().toLowerCase();
    const shown = list.filter((i) => !query || i.name.toLowerCase().includes(query));
    clear(body);
    if (!shown.length) {
      if (query || trash) {
        body.append(h("p", { class: "muted", style: "text-align:center;padding:48px 0" }, query ? "No databases match." : "Nothing in Recently deleted."));
      } else {
        body.append(
          h(
            "div",
            { class: "uc-blank" },
            icon("box"),
            h("p", null, "No databases here yet."),
            h("div", { class: "actions" }, button("New database", { onclick: newDatabase }), button("New connection", { class: "quiet", onclick: newConnection }), button("Import", { class: "quiet", onclick: () => picker.click() })),
            h("p", { class: "small" }, "Drop a .db, .sqlite or .sqlite3 file here to import it."),
          ),
        );
      }
      return;
    }
    const folderName = (id) => folders.find((f) => f.id === id)?.name;
    body.append(
      h(
        "table",
        { class: "lib" },
        h("thead", null, h("tr", null, h("th", null, "Name"), h("th", { class: "wide" }, "Type"), h("th", { class: "wide" }, "Size"), h("th", { class: "wide" }, trash ? "Deleted" : "Opened"), h("th"))),
        h(
          "tbody",
          null,
          shown.map((it) => {
            const more = button("•••", { class: "quiet icon", "aria-label": "More actions for " + it.name, onclick: (e) => (e.stopPropagation(), menuFor(it, more)) });
            const tr = h(
              "tr",
              { tabindex: 0, onclick: () => !trash && openItem(it), onkeydown: (e) => e.key === "Enter" && !trash && openItem(it) },
              h("td", null, h("span", { class: "name" }, it.name), it.folder && view === "all" ? h("span", { class: "tag", style: "margin-left:8px" }, folderName(it.folder)) : null),
              h("td", { class: "wide muted" }, it.kind === "server" ? "Server connection" : "SQLite file"),
              h("td", { class: "wide muted" }, it.kind === "server" ? "" : bytes(it.size)),
              h("td", { class: "wide muted" }, when(trash ? it.deleted : it.opened)),
              h("td", { class: "more" }, more),
            );
            return tr;
          }),
        ),
      ),
    );
  }

  const side = h(
    "nav",
    { class: "uc-side", "aria-label": "Library" },
    sideLink("All databases", view === "all", () => go(""), data.items.length),
    h("h2", null, "Folders"),
    folders.map((f) => sideLink(f.name, view === f.id, () => go("folder/" + encodeURIComponent(f.id)), data.items.filter((i) => i.folder === f.id).length)),
    button("New folder", {
      class: "link add",
      onclick: async () => {
        const name = await ask({ title: "New folder", label: "Name", ok: "Create" });
        if (name) act(() => api("POST", "api/library/folders", { name }));
      },
    }),
    h("div", { class: "grow" }),
    sideLink("Recently deleted", trash, () => go("trash"), data.deleted.length),
  );

  const actions = [];
  if (folder) {
    actions.push(
      button("Rename folder", {
        class: "quiet",
        onclick: async () => {
          const name = await ask({ title: "Rename folder", label: "Name", value: folder.name });
          if (name) act(() => api("PATCH", "api/library/folders/" + folder.id, { name }));
        },
      }),
      button("Delete folder", {
        class: "quiet",
        onclick: async () => {
          if (await confirmBox({ title: "Delete folder?", text: "Its databases move back to All databases.", ok: "Delete folder", danger: true })) {
            await api("DELETE", "api/library/folders/" + folder.id).catch(fail);
            go("");
          }
        },
      }),
    );
  }
  if (!trash) {
    if (vault.exists) actions.push(button(vault.unlocked ? "Lock vault" : "Unlock vault", { class: "quiet", onclick: toggleVault }, icon("box")));
    actions.push(button("New connection", { class: "quiet", onclick: newConnection }));
    actions.push(button("Import", { class: "quiet", onclick: () => picker.click() }, icon("import")), button("New database", { onclick: newDatabase }, icon("new")));
  }

  clear(
    root,
    h("div", { class: "uc-tool" }, search, h("div", { class: "r" }, actions)),
    progress,
    h("div", { class: "uc-shell" }, side, h("div", { class: "uc-main" }, body)),
    picker,
  );
  unsay();
  draw();

  // Drop a file anywhere in the library to import it.
  const over = (e) => {
    if ([...(e.dataTransfer?.types || [])].includes("Files")) {
      e.preventDefault();
      document.body.classList.toggle("drop", e.type === "dragover");
    }
  };
  root.ondragover = root.ondragleave = over;
  root.ondrop = (e) => {
    document.body.classList.remove("drop");
    if (e.dataTransfer?.files?.length && !trash) {
      e.preventDefault();
      startImports([...e.dataTransfer.files]);
    }
  };
}

function sideLink(label, on, run, count) {
  return h("button", { type: "button", class: "link" + (on ? " on" : ""), onclick: run }, label, count ? h("small", null, String(count)) : null);
}

// The workspace: one database open, read only. A schema tree on the left, the
// grid or the structure of the chosen table in the middle, the chosen cell on
// the right.
import { api, dbUrl } from "./api.js";
import { h, clear, button, icon, say, unsay, dialog, popup, confirmBox, bytes, plural } from "./dom.js";
import { createGrid, copyText, cellText, describe, tsv } from "./grid.js";
import { highlight, prettyJson, hexDump } from "./ddl.js";
import { newSqlState, sqlMain, sqlSide, exportItems } from "./sql.js";
import { ensureVault, connectionDialog } from "./connections.js";

const OPS = [
  ["eq", "equals"],
  ["contains", "contains"],
  ["gt", "is greater than"],
  ["lt", "is less than"],
  ["null", "is NULL"],
  ["notnull", "is not NULL"],
];
const OP_NAME = Object.fromEntries(OPS);
const IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const WHOLE = 1 << 20;

// Wire cell <-> the typed value the server takes. A null value is NULL.
const toIn = (cell) => (cell[0] === "n" ? null : { k: cell[0], v: cell[1] });
const fromIn = (v) => (v == null ? ["n"] : [v.k, v.v]);
const INT = /^[-+]?\d+$/;
const REAL = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

// typed turns text typed into a cell into the value SQLite will store for
// the column's declared type; anything else is text. Null stays null.
export function typed(text, type) {
  if (text === null) return null;
  const t = (type || "").toUpperCase();
  const s = text.trim();
  if (/INT/.test(t) && INT.test(s)) return { k: "i", v: s };
  if (/REAL|FLOA|DOUB|NUM|DEC/.test(t) && REAL.test(s)) return { k: "r", v: s };
  return { k: "t", v: text };
}

// route: {kind: "t"|"o"|"", name, tab: "data"|"structure"}
export function routeHash(id, r) {
  let s = "db/" + encodeURIComponent(id);
  if (r?.kind) s += "/" + r.kind + "/" + encodeURIComponent(r.name) + (r.tab === "structure" || r.tab === "sql" ? "/" + r.tab : "");
  return s;
}

export async function showWorkspace(root, id, route, go) {
  document.body.classList.add("ws");
  let item;
  try {
    const lib = await api("GET", "api/library");
    item = lib.items.find((i) => i.id === id);
  } catch (e) {
    clear(root, h("p", { class: "err", role: "alert", style: "margin:16px 28px" }, e.message));
    return null;
  }
  if (!item) {
    go("");
    return null;
  }

  const S = {
    schema: null,
    sel: null, // {kind: "t"|"o", name}
    tab: "data",
    info: null,
    obj: null,
    page: null,
    offset: 0,
    sort: null,
    filters: [],
    hidden: new Set(),
    count: undefined, // undefined: not asked, null: too slow, string: the number
    countKey: "",
    panel: true,
    rightTab: "value",
    selection: null,
    full: null,
    adding: false,
    find: "",
    gen: 0,
    write: false, // write mode, as the server has it
    stage: new Map(), // table name -> {updates: Map, deletes: Map, inserts: []}
    conn: null, // a server connection as the vault shows it (no secrets)
  };
  let ctl = null;
  let countCtl = null;
  let grid = null;
  const isServer = item.kind === "server";
  // A locked vault answers 423: ask for the passphrase, then load again.
  const fail = (e) => {
    if (e.status === 423) return relock();
    if (e.name !== "AbortError") say(e.message, "err");
  };
  const relock = async () => {
    say("The vault is locked. Unlock it to continue.", "err");
    if (await ensureVault().catch(() => false)) init(true);
  };

  // ---- parts ------------------------------------------------------------------
  const nameInput = h("input", {
    class: "name",
    value: item.name,
    "aria-label": "Database name",
    spellcheck: false,
    onchange: async () => {
      const name = nameInput.value.trim();
      if (!name || name === item.name) return void (nameInput.value = item.name);
      try {
        item = await api("PATCH", "api/library/items/" + id, { name });
        nameInput.value = item.name;
      } catch (e) {
        nameInput.value = item.name;
        fail(e);
      }
    },
  });
  const menus = {};
  const menuBtn = (label, items) => {
    const b = button(label, { class: "menu", onclick: () => popup(b, items()) });
    menus[label] = items;
    return b;
  };
  const viewBtn = menuBtn("View", () => viewMenu());
  const dbMenu = () =>
    isServer
      ? [
          { label: "Connection settings…", run: openSettings },
          { label: "Refresh", run: () => init(true) },
        ]
      : [
          { label: "Download the SQLite file", run: download },
          { label: "Import CSV…", disabled: !S.schema, run: importCsv },
          ...(S.write ? [{ label: "Restore the copy from before changes…", run: restoreCopy }] : []),
          { label: "Refresh", run: () => init(true) },
        ];
  const editMenu = () => [
    { label: "Copy selection", small: "Ctrl+C", disabled: !S.selection, run: copySelection },
    "-",
    { label: "New row", disabled: !canWrite(), run: newRow },
    { label: selectedDeleted() ? "Undo delete row" : "Delete row", disabled: !canWrite() || !S.selection, run: deleteRow },
    { label: "Review changes…", disabled: !stageCount(), run: review },
    { label: "Discard changes", disabled: !stageCount(), run: discardStage },
    "-",
    { label: "Clear filters", disabled: !S.filters.length, run: () => setFilters([]) },
  ];
  const viewMenu = () => [
    { label: "Cell panel", checkbox: true, checked: S.panel, run: (v) => ((S.panel = v), drawRight()) },
    { label: "Columns…", disabled: S.sel?.kind !== "t", run: columnsPopup },
    { label: "Clear sort", disabled: !S.sort, run: () => ((S.sort = null), (S.offset = 0), loadRows()) },
  ];
  const Q = newSqlState();
  const sctx = {
    id,
    rerender: () => {
      drawMid();
      drawRight();
    },
    names: () => [
      ...(S.schema ? [...S.schema.tables, ...S.schema.views].map((o) => o.name) : []),
      ...(S.info ? S.info.columns.map((c) => c.name) : []),
    ],
    loadMeta: async () => {
      try {
        Q.meta = await api("GET", dbUrl(id, "meta"));
      } catch (e) {
        say(e.message, "err");
      }
    },
    // A statement in write mode may have changed tables: reread the tree.
    afterRun: async () => {
      if (!S.write) return;
      try {
        S.schema = await api("GET", dbUrl(id, "schema"));
        drawSide();
      } catch (e) {
        fail(e);
      }
    },
  };
  const exportBtn = button(
    "Export",
    {
      title: "Export",
      onclick: () => {
        const source = S.tab === "sql" ? () => ({ source: "query", sql: Q.text }) : () => ({ source: "table", table: S.sel?.name || "", filters: S.filters, sort: S.sort });
        popup(exportBtn, exportItems(Q, id, source, isServer ? null : download), { align: "right" });
      },
    },
    icon("export"),
  );
  const searchBtn = button("Search commands", { class: "quiet search", title: "Search commands (Ctrl+K)", onclick: () => palette("commands") }, icon("search"));
  const stateEl = h("span", { class: "state" }, "Read only");
  const writeBtn = button("Write mode", { class: "quiet", title: "Allow changes to this file", onclick: () => toggleWrite() });
  const banner = h("div", { class: "banner", role: "status", hidden: true });
  const prodTag = h("span", { class: "tag prod", hidden: true }, "Production");
  const edRow = h(
    "div",
    { class: "ed" },
    button("Library", { class: "quiet", onclick: () => go("") }, icon("back")),
    nameInput,
    prodTag,
    menuBtn("Database", dbMenu),
    menuBtn("Edit", editMenu),
    viewBtn,
    h("span", { class: "sp" }),
    stateEl,
    writeBtn,
    searchBtn,
    exportBtn,
  );
  const side = h("nav", { class: "uc-side", "aria-label": "Tables" });
  const mid = h("div", { class: "mid" });
  const right = h("aside", { class: "right opt", "aria-label": "Cell" });
  clear(root, edRow, banner, h("div", { class: "body" }, side, mid, right));
  drawEd();

  const download = () => (location.href = dbUrl(id, "download"));

  // The connection's settings. Saving or deleting reloads or leaves.
  async function openSettings() {
    if (!(await ensureVault().catch(() => false))) return;
    let c;
    try {
      c = (await api("GET", "api/connections")).connections.find((x) => x.id === id);
    } catch (e) {
      return fail(e);
    }
    if (!c) return go("");
    connectionDialog(c, async () => {
      try {
        const left = (await api("GET", "api/connections")).connections.some((x) => x.id === id);
        if (!left) return go("");
        init(true);
      } catch (e) {
        fail(e);
      }
    });
  }
  const copySelection = async () => {
    const s = grid?.selection();
    if (!s) return;
    await copyText(tsv(viewRows().rows, s));
    say("Copied.");
  };

  // ---- schema tree ------------------------------------------------------------
  function drawSide() {
    clear(side);
    if (!S.schema) return;
    const q = S.find.toLowerCase();
    const match = (o) => !q || o.name.toLowerCase().includes(q);
    side.append(h("input", { class: "find", type: "search", placeholder: "Search tables", "aria-label": "Search tables", value: S.find, oninput: (e) => ((S.find = e.target.value), drawSide(), side.querySelector(".find").focus()) }));
    const group = (title, list, kind, label) => {
      const shown = list.filter(match);
      if (!shown.length) return;
      side.append(h("h2", null, title));
      for (const o of shown) {
        const on = S.sel && S.sel.kind === kind && S.sel.name === o.name;
        side.append(h("button", { type: "button", class: "link sub" + (on ? " on" : ""), title: o.table ? label + " on " + o.table : o.name, onclick: () => open(kind, o.name) }, o.name));
      }
    };
    group("Tables", S.schema.tables, "t");
    group("Views", S.schema.views, "t");
    group("Indexes", S.schema.indexes, "o", "Index");
    group("Triggers", S.schema.triggers, "o", "Trigger");
    if (S.schema.cut) side.append(h("p", { class: "small muted", style: "padding:6px 10px" }, "Only the first 5,000 objects are listed."));
    if (!S.schema.tables.length && !S.schema.views.length) side.append(h("p", { class: "small muted", style: "padding:6px 10px" }, "This database has no tables."));
  }

  function open(kind, name, tab = "data") {
    location.hash = "#/" + routeHash(id, { kind, name, tab });
  }

  // ---- middle -----------------------------------------------------------------
  function tabs() {
    const t = (key, label) => button(label, { class: S.tab === key ? "on" : "", onclick: () => open("t", S.sel.name, key) });
    return h(
      "nav",
      { class: "tabs", "aria-label": "View" },
      t("data", "Data"),
      t("structure", "Structure"),
      t("sql", "SQL"),
      h("span", { class: "spacer" }),
      button(S.sel.name, { class: "quiet narrow-only", onclick: () => palette("tables") }, icon("table")),
    );
  }

  function drawMid() {
    clear(mid);
    if (!S.sel) {
      mid.append(h("p", { class: "empty-note" }, S.schema && !S.schema.tables.length && !S.schema.views.length ? "This database has no tables yet." : "Choose a table."));
      return;
    }
    if (S.sel.kind === "o") return drawObject();
    mid.append(tabs());
    if (S.tab === "structure") return drawStructure();
    if (S.tab === "sql") {
      if (!Q.meta && !Q.loading) {
        Q.loading = true;
        sctx.loadMeta().then(() => ((Q.loading = false), drawRight()));
      }
      return mid.append(...sqlMain(Q, sctx));
    }
    drawData();
  }

  function drawObject() {
    const o = S.obj;
    mid.append(
      h("nav", { class: "tabs" }, h("span", { class: "dim small", style: "padding:6px 12px" }, o ? (o.kind === "index" ? "Index" : "Trigger") + " on " + o.table : "")),
      h(
        "div",
        { class: "struct" },
        h("div", { class: "cap" }, S.sel.name),
        h("div", { class: "ddl" }, o ? highlight(o.ddl || "No definition.", document.createDocumentFragment()) : "Loading…"),
        o ? button("Open " + o.table, { class: "quiet", onclick: () => open("t", o.table) }) : null,
      ),
    );
    mid.append(statusBar([o ? o.kind : ""], "SQLite"));
  }

  function drawStructure() {
    const t = S.info;
    if (!t) return mid.append(h("p", { class: "empty-note" }, "Loading…"));
    const cols = h(
      "table",
      { class: "g" },
      h("thead", null, h("tr", null, ["Name", "Type", "Null", "Default", "Key"].map((x) => h("th", null, x)))),
      h(
        "tbody",
        null,
        t.columns.map((c) => {
          const fk = t.foreignKeys.find((k) => k.from === c.name);
          return h(
            "tr",
            null,
            h("td", null, c.name),
            h("td", null, c.type || h("span", { class: "dim" }, "none")),
            h("td", null, c.notNull ? "no" : "yes"),
            h("td", null, c.default == null ? "" : c.default),
            h("td", null, c.pk ? "primary" + (c.pk > 1 ? " " + c.pk : "") : "", fk ? h("a", { onclick: () => open("t", fk.table, "structure") }, (c.pk ? ", " : "") + "→ " + fk.table + "." + fk.to) : ""),
          );
        }),
      ),
    );
    const body = h("div", { class: "struct" }, h("div", { class: "cap" }, t.kind === "view" ? "Columns of the view" : "Columns"), cols);
    if (t.indexes.length) {
      body.append(
        h("div", { class: "cap" }, "Indexes"),
        h(
          "table",
          { class: "g" },
          h("thead", null, h("tr", null, ["Name", "Columns", "Unique"].map((x) => h("th", null, x)))),
          h(
            "tbody",
            null,
            t.indexes.map((i) => h("tr", null, h("td", null, i.name), h("td", null, i.columns.join(", ")), h("td", null, (i.unique ? "yes" : "no") + (i.partial ? ", partial" : "")))),
          ),
        ),
      );
    }
    body.append(h("div", { class: "cap" }, "Definition"), h("div", { class: "ddl" }, highlight(t.ddl || "", document.createDocumentFragment())));
    mid.append(body, statusBar([plural(t.columns.length, "column", "columns")], "SQLite", t.name));
  }

  function statusBar(left, kind, tableName) {
    return h("div", { class: "status" }, h("span", { class: "narrow-only" }, "Read only"), left.map((x) => h("span", null, x)), kind ? h("span", null, kind) : null, h("span", { class: "sp" }, tableName || ""));
  }

  // ---- data -------------------------------------------------------------------
  const filterLabel = (f) => f.col + " " + OP_NAME[f.op] + (f.op === "null" || f.op === "notnull" ? "" : " " + f.value);

  function filterBar() {
    const bar = h("div", { class: "bar2" });
    S.filters.forEach((f, i) => bar.append(h("span", { class: "chip" }, filterLabel(f), h("button", { type: "button", "aria-label": "Remove filter " + filterLabel(f), onclick: () => setFilters(S.filters.filter((_, j) => j !== i)) }, "×"))));
    if (S.adding && S.info) {
      const col = h("select", { "aria-label": "Column" }, S.info.columns.map((c) => h("option", { value: c.name }, c.name)));
      const op = h("select", { "aria-label": "Condition" }, OPS.map(([k, v]) => h("option", { value: k }, v)));
      const val = h("input", { "aria-label": "Value", placeholder: "Value", spellcheck: false });
      const apply = () => {
        const f = { col: col.value, op: op.value, value: val.value };
        if (f.op !== "null" && f.op !== "notnull" && f.value === "") return val.focus();
        S.adding = false;
        setFilters([...S.filters, f]);
      };
      op.onchange = () => (val.classList.toggle("hide", op.value === "null" || op.value === "notnull"));
      val.onkeydown = (e) => e.key === "Enter" && apply();
      bar.append(col, op, val, button("Apply filter", { class: "quiet", onclick: apply }), button("Cancel", { class: "quiet", onclick: () => ((S.adding = false), drawMid()) }));
      setTimeout(() => val.focus(), 0);
    } else {
      bar.append(button("Add filter", { class: "quiet", onclick: () => ((S.adding = true), drawMid()) }));
    }
    bar.append(button("Columns", { class: "quiet wide", onclick: (e) => columnsPopup(e.currentTarget) }), h("span", { class: "sp" }), pager());
    return bar;
  }

  function pager() {
    const p = S.page;
    const n = p?.rows.length || 0;
    const from = n ? S.offset + 1 : 0;
    const to = S.offset + n;
    let text = n ? "Rows " + from.toLocaleString() + "–" + to.toLocaleString() : "No rows";
    if (S.count) text += " of " + Number(S.count).toLocaleString();
    return h(
      "span",
      { class: "pager" },
      button("‹", { class: "quiet", "aria-label": "Previous page", disabled: S.offset === 0, onclick: () => page(-1) }),
      h("span", { "aria-live": "polite" }, text),
      button("›", { class: "quiet", "aria-label": "Next page", disabled: !p?.more, onclick: () => page(1) }),
    );
  }

  function page(delta) {
    S.offset = Math.max(0, S.offset + delta * 200);
    loadRows();
  }

  function drawData() {
    // An edit redraws the same rows and keeps the selected cell; other
    // redraws start with no selection.
    const keep = S.keepSel ? S.selection : null;
    S.keepSel = false;
    S.selection = null;
    mid.append(filterBar());
    const staged = stageCount();
    if (staged) mid.append(h("div", { class: "bar2 stagebar", role: "status" }, plural(staged, "change", "changes") + " staged", h("span", { class: "sp" }), button("Discard", { class: "quiet", onclick: discardStage }), button("Review changes", { class: "quiet", onclick: review })));
    if (!S.page) {
      mid.append(h("p", { class: "empty-note" }, S.loadError || "Loading…"));
    } else {
      const fk = {};
      for (const k of S.info?.foreignKeys || []) fk[k.from] = k;
      const view = viewRows();
      grid = createGrid({
        columns: S.page.columns,
        rows: view.rows,
        offset: S.offset,
        sort: S.sort,
        fk,
        emptyText: S.filters.length ? "No rows match the filters." : "This table has no rows.",
        onSort: (col) => {
          S.sort = S.sort?.col !== col ? { col, desc: false } : S.sort.desc ? null : { col, desc: true };
          S.offset = 0;
          loadRows();
        },
        onSelect: (sel) => ((S.selection = sel), (S.full = null), drawRight()),
        onFollow: (col, cell) => follow(fk[col], cell),
        onPage: (d) => (d > 0 ? S.page.more && page(1) : S.offset > 0 && page(-1)),
        rowState: (r) => view.states[r],
        cellEdited: (r, c) => view.edited[r].has(c),
        canEdit: (r, c) => canEditCell(r, c),
        onEdit: (r, c, text) => editCell(r, c, text),
      });
      mid.append(grid.el);
      if (keep && keep.row < view.rows.length) grid.pick(keep.row, keep.col);
      if (S.page.truncated) mid.append(h("p", { class: "small muted", style: "padding:4px 12px" }, "Some values are large, so this page shows fewer rows. Use the next page for more."));
    }
    const left = [];
    if (S.count) left.push(plural(Number(S.count), "row", "rows"));
    else if (S.page) left.push(plural(S.page.rows.length, "row", "rows") + (S.page.more ? " shown" : ""));
    if (S.page) left.push(S.page.ms + " ms");
    mid.append(statusBar(left, "SQLite", S.sel.name));
    drawRight();
  }

  function follow(k, cell) {
    if (k.table === S.sel.name) return setFilters([{ col: k.to, op: "eq", value: cell[1] }]);
    // Open the referenced table with its key equal to the value.
    S.pendingFilter = { table: k.table, filter: { col: k.to, op: "eq", value: cell[1] } };
    open("t", k.table);
  }

  function setFilters(filters) {
    S.filters = filters;
    S.offset = 0;
    S.count = undefined;
    loadRows();
  }

  function columnsPopup(anchor) {
    if (!S.info) return;
    const a = anchor instanceof Element ? anchor : viewBtn;
    popup(
      a,
      S.info.columns.map((c) => ({
        label: c.name,
        checkbox: true,
        checked: !S.hidden.has(c.name),
        run: (v) => {
          if (!v && S.info.columns.length - S.hidden.size <= 1) return void drawMid();
          v ? S.hidden.delete(c.name) : S.hidden.add(c.name);
          loadRows();
        },
      })),
    );
  }

  async function loadRows() {
    ctl?.abort();
    const mine = (ctl = new AbortController());
    const gen = ++S.gen;
    S.loadError = null;
    const cols = S.info.columns.filter((c) => !S.hidden.has(c.name)).map((c) => c.name);
    try {
      const res = await api("POST", dbUrl(id, "rows"), { table: S.sel.name, offset: S.offset, sort: S.sort, filters: S.filters, cols: S.hidden.size ? cols : [] }, mine.signal);
      if (gen !== S.gen) return;
      S.page = res;
      unsay();
    } catch (e) {
      if (e.name === "AbortError") return;
      S.page = null;
      S.loadError = "Could not load the rows.";
      fail(e);
    }
    drawMid();
    countRows(gen);
  }

  async function countRows(gen) {
    const key = S.sel.name + "|" + JSON.stringify(S.filters);
    if (S.countKey === key && S.count !== undefined) return;
    S.countKey = key;
    S.count = undefined;
    if (!S.page || !(S.page.more || S.offset > 0)) {
      S.count = S.page ? String(S.offset + S.page.rows.length) : undefined;
      return;
    }
    countCtl?.abort();
    const mine = (countCtl = new AbortController());
    try {
      const r = await api("POST", dbUrl(id, "count"), { table: S.sel.name, filters: S.filters }, mine.signal);
      if (gen !== S.gen || S.countKey !== key) return;
      S.count = r.count;
      if (S.tab === "data") {
        const pg = mid.querySelector(".pager");
        if (pg) pg.replaceWith(pager());
        const st = mid.querySelector(".status span");
        if (st && r.count) st.textContent = plural(Number(r.count), "row", "rows");
      }
    } catch (e) {
      if (e.name !== "AbortError") S.count = null;
    }
  }

  // ---- cell panel -------------------------------------------------------------
  function drawRight() {
    const showing = S.tab === "sql" || (S.panel && S.sel?.kind === "t" && S.tab === "data");
    right.classList.toggle("hide", !showing);
    clear(right);
    if (S.tab === "sql") {
      right.append(...sqlSide(Q, sctx));
      return;
    }
    if (right.classList.contains("hide")) return;
    const tab = (key, label) => button(label, { class: S.rightTab === key ? "on" : "", onclick: () => ((S.rightTab = key), drawRight()) });
    right.append(h("nav", { class: "tabs" }, tab("value", "Value"), tab("row", "Row")));
    const sel = S.selection;
    if (!sel) return right.append(h("div", { class: "pad small muted" }, "Select a cell to see its value."));
    S.rightTab === "row" ? drawRow(sel) : drawValue(sel);
  }

  function drawRow(sel) {
    const row = viewRows().rows[sel.row];
    const body = h("div", { class: "pad" });
    S.page.columns.forEach((c, i) => body.append(h("div", { class: "cap" }, c.name), h("div", { class: "small", style: "overflow-wrap:anywhere" }, describe(row[i]))));
    right.append(body);
  }

  function drawValue(sel) {
    const col = S.page.columns[sel.col];
    const cell = viewRows().rows[sel.row][sel.col];
    const key = S.page.keys?.[sel.row];
    const body = h("div", { class: "pad" }, h("div", { class: "cap" }, "Column"), h("div", null, col.name, " · ", col.type || "no type"), h("div", { class: "cap" }, "Value"));
    const area = h("div");
    body.append(area);
    right.append(body);
    const [k] = cell;
    const size = k === "t" ? (cell[2] ?? new TextEncoder().encode(cell[1]).length) : k === "b" ? cell[2] : null;
    const canLoad = key && (k === "t" || k === "b") && size <= WHOLE && (k === "b" || cell[2] || cell[3]);
    let shown = cellText(cell);
    const show = (text) => {
      const pretty = prettyJson(text);
      clear(area, h("pre", { class: "val" }, pretty ?? text));
    };
    if (k === "n") area.append(h("span", { class: "null" }, "NULL"));
    else if (k === "i" || k === "r") area.append(h("pre", { class: "val" }, cell[1]));
    else if (k === "t" && !cell[3]) show(cell[1]);
    else if (k === "t") area.append(h("span", { class: "dim" }, "Too large to show (" + bytes(cell[2]) + ")."));
    else area.append(h("pre", { class: "val" }, hexDump(hexBytes(cell[1]), 16, 8)));
    if (k === "b") body.append(h("div", { class: "cap" }, "Size"), h("div", { class: "small" }, bytes(cell[2]) + (cell[3] ? " · " + cell[3] : "")));
    else if (k === "t") body.append(h("div", { class: "cap" }, "Size"), h("div", { class: "small" }, plural(cell[2] ?? new TextEncoder().encode(cell[1]).length, "byte", "bytes")));
    if (k === "b" && size > WHOLE) body.append(h("p", { class: "small muted" }, "Too large to show here."));
    const actions = h("div", { class: "actions" }, button("Copy", { class: "quiet", onclick: async () => (await copyText(shown), say("Copied.")) }));
    body.append(actions);
    // Whole text values and blobs are read on request, up to 1 MB.
    const gen = S.gen;
    const loadWhole = async () => {
      try {
        const r = await api("POST", dbUrl(id, "cell"), { table: S.sel.name, key, col: col.name });
        if (gen !== S.gen || S.selection !== sel) return;
        if (r.big) return clear(area, h("span", { class: "dim" }, "Too large to show (" + bytes(r.size) + ")."));
        if (r.type === "blob") {
          const raw = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0));
          shown = Array.from(raw, (b) => b.toString(16).padStart(2, "0")).join("");
          clear(area);
          if (IMAGES.has(r.mime)) {
            const url = URL.createObjectURL(new Blob([raw], { type: r.mime }));
            area.append(h("img", { src: url, alt: "Preview of " + col.name, onload: () => URL.revokeObjectURL(url) }));
          }
          area.append(h("pre", { class: "val hex" }, hexDump(raw, 512, 8)));
        } else {
          shown = r.text;
          show(r.text);
        }
      } catch (e) {
        fail(e);
      }
    };
    if (canLoad) {
      if (k === "b" && IMAGES.has(cell[3])) loadWhole();
      else actions.append(button(k === "b" ? "Show bytes" : "Show whole value", { class: "quiet", onclick: loadWhole }));
    }
  }

  const hexBytes = (hex) => Uint8Array.from(hex.match(/../g) || [], (b) => parseInt(b, 16));

  // ---- write mode and staged changes ------------------------------------------
  // Edits are staged per table and laid over the page; Review changes shows
  // the SQL and Save sends it as one batch. Rows are found by primary key, or
  // by rowid when the table has none.

  function drawEd() {
    const prod = !!S.conn?.production;
    prodTag.hidden = !prod;
    stateEl.textContent = S.write ? (prod ? "Production, write mode" : "Write mode") : "Read only";
    writeBtn.textContent = S.write ? "Leave write mode" : "Write mode";
    clear(banner);
    banner.className = "banner" + (prod ? " prod" : "");
    banner.hidden = !S.write && !prod;
    if (prod && !S.write) banner.append(h("span", null, "Production database. It is read only until you turn on write mode."));
    else if (prod) banner.append(h("span", null, "Production database. Changes are staged until you review and save them."));
    else banner.append(h("span", null, "Write mode is on. Changes are staged until you review and save them" + (isServer ? "." : ". A copy of the file is kept before the first change.")));
  }

  function stageFor(table) {
    let st = S.stage.get(table);
    if (!st) S.stage.set(table, (st = { updates: new Map(), deletes: new Map(), inserts: [] }));
    return st;
  }

  function stageCount() {
    let n = 0;
    for (const st of S.stage.values()) n += st.updates.size + st.deletes.size + st.inserts.length;
    return n;
  }

  function tidy() {
    for (const [table, st] of S.stage) if (!st.updates.size && !st.deletes.size && !st.inserts.length) S.stage.delete(table);
  }

  const canWrite = () => S.write && S.tab === "data" && S.sel?.kind === "t" && !!S.page;

  // rowIdent names row r of the page: its primary key, or its rowid. Null
  // when neither identifies it (a blob or a cut text in the key).
  function rowIdent(r) {
    const pk = (S.info?.columns || []).filter((c) => c.pk).sort((a, b) => a.pk - b.pk);
    if (pk.length) {
      const key = {};
      let ok = true;
      for (const c of pk) {
        const i = S.page.columns.findIndex((p) => p.name === c.name);
        const cell = i < 0 ? null : S.page.rows[r][i];
        if (!cell || cell[0] === "b" || cell.length > 2) {
          ok = false;
          break;
        }
        key[c.name] = toIn(cell);
      }
      if (ok) return { k: JSON.stringify(key), ident: { key } };
    }
    if (S.info?.rowid && S.page.keys?.[r]) return { k: "rowid " + S.page.keys[r], ident: { rowid: { k: "i", v: S.page.keys[r] } } };
    return null;
  }

  function selectedDeleted() {
    const s = S.selection;
    if (!s || !S.sel || !S.page) return false;
    const ident = s.row < S.page.rows.length ? rowIdent(s.row) : null;
    return !!(ident && S.stage.get(S.sel.name)?.deletes.has(ident.k));
  }

  function canEditCell(r, c) {
    if (!canWrite()) return false;
    const col = S.page.columns[c];
    if (!col || S.info.columns.find((x) => x.name === col.name)?.generated) return false;
    if (r >= S.page.rows.length) return true;
    const cell = S.page.rows[r][c];
    if (cell[0] === "b" || cell.length > 2) return false;
    const ident = rowIdent(r);
    return !!ident && !S.stage.get(S.sel.name)?.deletes.has(ident.k);
  }

  // viewRows is the page with the staged changes laid over it, and the new
  // rows after it. states: "new", "deleted" or null per row.
  function viewRows() {
    const st = (S.sel && S.stage.get(S.sel.name)) || { updates: new Map(), deletes: new Map(), inserts: [] };
    const rows = [];
    const states = [];
    const edited = [];
    if (!S.page) return { rows, states, edited };
    S.page.rows.forEach((row, r) => {
      const ident = rowIdent(r);
      const marks = new Set();
      let cells = row;
      const u = ident && st.updates.get(ident.k);
      if (u) {
        cells = row.slice();
        for (const [col, v] of Object.entries(u.set)) {
          const i = S.page.columns.findIndex((c) => c.name === col);
          if (i >= 0) {
            cells[i] = fromIn(v);
            marks.add(i);
          }
        }
      }
      rows.push(cells);
      states.push(ident && st.deletes.has(ident.k) ? "deleted" : null);
      edited.push(marks);
    });
    for (const ins of st.inserts) {
      const marks = new Set();
      rows.push(
        S.page.columns.map((c, i) => {
          if (ins.values[c.name]) marks.add(i);
          return fromIn(ins.values[c.name]);
        }),
      );
      states.push("new");
      edited.push(marks);
    }
    return { rows, states, edited };
  }

  function editCell(r, c, text) {
    if (!canEditCell(r, c)) return;
    const st = stageFor(S.sel.name);
    const col = S.page.columns[c];
    const v = typed(text, S.info.columns.find((x) => x.name === col.name)?.type);
    const nb = S.page.rows.length;
    if (r >= nb) {
      const ins = st.inserts[r - nb];
      if (!ins) return;
      if (v === null) delete ins.values[col.name];
      else ins.values[col.name] = v;
    } else {
      const ident = rowIdent(r);
      if (!ident) return;
      const base = S.page.rows[r][c];
      const same = v === null ? base[0] === "n" : base[0] === v.k && base[1] === v.v;
      const cur = st.updates.get(ident.k) || { ident: ident.ident, set: {} };
      if (same) delete cur.set[col.name];
      else cur.set[col.name] = v;
      if (Object.keys(cur.set).length) st.updates.set(ident.k, cur);
      else st.updates.delete(ident.k);
    }
    tidy();
    S.keepSel = true;
    drawMid();
    grid?.focus();
  }

  function newRow() {
    if (!S.page) return;
    const st = stageFor(S.sel.name);
    st.inserts.push({ values: {} });
    S.selection = { row: S.page.rows.length + st.inserts.length - 1, col: 0 };
    S.keepSel = true;
    drawMid();
    grid?.focus();
  }

  function deleteRow() {
    const s = S.selection;
    if (!s || !S.sel || !S.page) return;
    const st = stageFor(S.sel.name);
    const nb = S.page.rows.length;
    if (s.row >= nb) st.inserts.splice(s.row - nb, 1);
    else {
      const ident = rowIdent(s.row);
      if (!ident) return say("This row has no key, so it cannot be deleted here.", "err");
      if (st.deletes.has(ident.k)) st.deletes.delete(ident.k);
      else {
        st.updates.delete(ident.k);
        st.deletes.set(ident.k, { ident: ident.ident });
      }
    }
    tidy();
    S.keepSel = true;
    drawMid();
  }

  function wireChanges() {
    const out = [];
    for (const [table, st] of S.stage) {
      for (const u of st.updates.values()) out.push({ op: "update", table, ...u.ident, values: u.set });
      for (const d of st.deletes.values()) out.push({ op: "delete", table, ...d.ident });
      for (const i of st.inserts) out.push({ op: "insert", table, values: i.values });
    }
    return out;
  }

  async function review() {
    const changes = wireChanges();
    if (!changes.length) return say("Nothing is staged.");
    let shown;
    try {
      shown = await api("POST", dbUrl(id, "changes"), { changes, preview: true });
    } catch (e) {
      return fail(e);
    }
    const err = h("p", { class: "err", role: "alert", hidden: true });
    dialog({
      title: plural(changes.length, "change", "changes") + " to save",
      body: [
        h("p", { class: "small muted" }, "Each change must touch exactly one row. If one does not, nothing is saved."),
        h("pre", { class: "val stmts" }, shown.statements.map((x) => x + ";").join("\n")),
        err,
      ],
      actions: [
        { label: "Keep editing", kind: "quiet" },
        {
          label: "Save changes",
          run: async () => {
            try {
              const res = await api("POST", dbUrl(id, "changes"), { changes });
              S.stage.clear();
              S.countKey = "";
              await loadRows(); // clears the message box, so the message comes after
              say("Saved " + plural(res.applied, "change", "changes") + ".");
              return true;
            } catch (e) {
              err.textContent = e.message;
              err.hidden = false;
              return false;
            }
          },
        },
      ],
    });
  }

  async function discardStage() {
    if (!(await confirmBox({ title: "Discard the staged changes?", text: plural(stageCount(), "change", "changes") + " will be thrown away. Nothing has been saved.", ok: "Discard", danger: true }))) return;
    S.stage.clear();
    drawMid();
  }

  // Turning writes on for a production connection needs its name typed.
  function confirmProduction() {
    return new Promise((resolve) => {
      const name = h("input", { "aria-label": "Connection name", spellcheck: "false", autocomplete: "off" });
      const err = h("p", { class: "err", role: "alert", hidden: true }, "That is not the name of this connection.");
      dialog({
        title: "Turn on write mode for a production database?",
        onClose: () => resolve(false),
        body: [h("p", { class: "small" }, "Changes you save will be written to " + S.conn.name + ". Type its name to confirm."), name, err],
        actions: [
          { label: "Cancel", kind: "quiet" },
          {
            label: "Turn on",
            run: () => {
              if (name.value !== S.conn.name) {
                err.hidden = false;
                return false;
              }
              resolve(name.value);
              return true;
            },
          },
        ],
      });
    });
  }

  async function toggleWrite() {
    if (S.write) {
      if (stageCount() && !(await confirmBox({ title: "Leave write mode?", text: "Changes that are staged and not saved are thrown away.", ok: "Leave", danger: true }))) return;
      S.stage.clear();
      try {
        await api("POST", dbUrl(id, "mode"), { write: false });
      } catch (e) {
        return fail(e);
      }
      S.write = false;
    } else {
      let confirm = "";
      if (S.conn?.production) {
        confirm = await confirmProduction();
        if (!confirm) return;
      } else if (!(await confirmBox({ title: "Turn on write mode?", text: isServer ? "Changes are applied in one transaction when you save them." : "Changes are saved to this database file when you review and save them. A copy of the file is kept before the first change, so Restore can undo the session.", ok: "Turn on" }))) return;
      try {
        await api("POST", dbUrl(id, "mode"), { write: true, confirm });
      } catch (e) {
        return fail(e);
      }
      S.write = true;
    }
    drawEd();
    drawMid();
  }

  async function restoreCopy() {
    if (!(await confirmBox({ title: "Restore the copy from before changes?", text: "The file goes back to how it was before the first change of this session. Later changes are lost.", ok: "Restore", danger: true }))) return;
    try {
      await api("POST", dbUrl(id, "restore"));
      S.stage.clear();
      await init(true);
      say("Restored the copy from before changes.");
    } catch (e) {
      fail(e);
    }
  }

  async function importCsv() {
    if (!S.write) {
      await toggleWrite();
      if (!S.write) return;
    }
    const file = h("input", { type: "file", accept: ".csv,text/csv", "aria-label": "CSV file" });
    const target = h("select", { "aria-label": "Import into" }, h("option", { value: "" }, "A new table"), (S.schema?.tables || []).map((t) => h("option", { value: t.name }, t.name)));
    const name = h("input", { placeholder: "Name of the new table", "aria-label": "Name of the new table", spellcheck: "false" });
    const err = h("p", { class: "err", role: "alert", hidden: true });
    const reject = (m) => {
      err.textContent = m;
      err.hidden = false;
      return false;
    };
    dialog({
      title: "Import a CSV file",
      body: [
        h("p", { class: "small muted" }, "The first line names the columns. In a new table every column is text, and an empty field stays empty. The import is saved in one step: all of the rows or none."),
        h("label", null, "File"),
        file,
        h("label", null, "Import into"),
        target,
        h("label", null, "New table name"),
        name,
        err,
      ],
      actions: [
        { label: "Cancel", kind: "quiet" },
        {
          label: "Import",
          run: async () => {
            const f = file.files[0];
            if (!f) return reject("Choose a CSV file.");
            const create = !target.value;
            const table = (create ? name.value : target.value).trim();
            if (!table) return reject("Name the new table.");
            try {
              const res = await fetch(dbUrl(id, "import") + "?table=" + encodeURIComponent(table) + "&create=" + (create ? "1" : "0"), {
                method: "POST",
                headers: { "Content-Type": "text/csv" },
                body: f,
                cache: "no-store",
              });
              if (!res.ok) return reject((await res.text()).trim() || "The import failed.");
              const out = await res.json();
              await init(true);
              open("t", table);
              say("Imported " + plural(out.rows, "row", "rows") + " into " + table + ".");
              return true;
            } catch (e) {
              return reject(e.message);
            }
          },
        },
      ],
    });
  }

  // ---- commands ---------------------------------------------------------------
  function commands(kind) {
    const out = [];
    const tableCmds = [...(S.schema?.tables || []), ...(S.schema?.views || [])].map((t) => ({ label: t.name, group: "Open table", run: () => open("t", t.name) }));
    if (kind === "tables") return tableCmds;
    for (const [group, items] of [["Database", dbMenu()], ["Edit", editMenu()], ["View", viewMenu()]]) {
      for (const it of items) if (it !== "-" && !it.disabled) out.push({ label: it.label.replace("…", ""), group, run: () => (it.checkbox ? it.run(!it.checked) : it.run()) });
    }
    return out.concat(tableCmds);
  }

  function palette(kind) {
    const all = commands(kind);
    const input = h("input", { placeholder: kind === "tables" ? "Search tables" : "Search commands", "aria-label": "Search", spellcheck: false });
    const listEl = h("div", { class: "cmd-list", role: "listbox" });
    let on = 0;
    let shown = [];
    let d;
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      shown = all.filter((c) => !q || (c.group + " " + c.label).toLowerCase().includes(q)).slice(0, 60);
      on = Math.min(on, Math.max(0, shown.length - 1));
      clear(listEl, shown.length ? shown.map((c, i) => h("button", { type: "button", class: i === on ? "on" : "", role: "option", onclick: () => (d.close(), c.run()) }, c.label, h("small", null, c.group))) : h("p", { class: "small muted", style: "padding:8px" }, "Nothing matches."));
    };
    input.addEventListener("input", () => ((on = 0), draw()));
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        on = (on + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % Math.max(1, shown.length);
        draw();
        listEl.querySelector(".on")?.scrollIntoView({ block: "nearest" });
        e.preventDefault();
      } else if (e.key === "Enter" && shown[on]) {
        e.preventDefault();
        e.stopPropagation();
        d.close();
        shown[on].run();
      }
    });
    d = dialog({ title: kind === "tables" ? "Tables" : "Search commands", body: [input, listEl], actions: [{ label: "Close", kind: "quiet" }] });
    draw();
  }

  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      palette("commands");
    }
  };
  document.addEventListener("keydown", onKey);

  // ---- loading ----------------------------------------------------------------
  async function loadInfo(name) {
    S.info = await api("GET", dbUrl(id, "table") + "?name=" + encodeURIComponent(name));
  }

  async function init(force) {
    try {
      // The page may be reloaded while the server still holds write mode.
      S.write = !!(await api("GET", dbUrl(id, "mode"))).write;
      if (isServer) S.conn = (await api("GET", "api/connections")).connections.find((c) => c.id === id) || null;
      drawEd();
    } catch (e) {
      fail(e);
    }
    try {
      S.schema = await api("GET", dbUrl(id, "schema"));
    } catch (e) {
      fail(e);
      return;
    }
    drawSide();
    if (force) S.sel = null;
    await goto(current);
  }

  let current = route;
  async function goto(r) {
    current = r || {};
    let { kind, name, tab } = current;
    if (!kind && S.schema) {
      const first = S.schema.tables[0] || S.schema.views[0];
      if (first) return open("t", first.name);
    }
    if (!kind) {
      S.sel = null;
      drawSide();
      return drawMid(), drawRight();
    }
    const changed = !S.sel || S.sel.name !== name || S.sel.kind !== kind;
    S.sel = { kind, name };
    S.tab = kind === "t" && (tab === "structure" || tab === "sql") ? tab : "data";
    if (changed) {
      ctl?.abort();
      S.page = S.info = S.obj = null;
      S.sort = null;
      S.filters = [];
      S.hidden = new Set();
      S.offset = 0;
      S.count = undefined;
      S.countKey = "";
      S.adding = false;
      S.selection = null;
      if (S.pendingFilter && S.pendingFilter.table === name) {
        S.filters = [S.pendingFilter.filter];
      }
      S.pendingFilter = null;
    }
    drawSide();
    drawMid();
    if (!changed) return;
    try {
      if (kind === "o") {
        S.obj = await api("GET", dbUrl(id, "object") + "?name=" + encodeURIComponent(name));
        drawMid();
        return;
      }
      await loadInfo(name);
    } catch (e) {
      S.sel = null;
      drawSide();
      drawMid();
      fail(e);
      return;
    }
    if (S.tab === "structure" || S.tab === "sql") drawMid();
    await loadRows();
  }

  await init(false);
  return {
    goto: (r) => (r?.kind === current.kind && r?.name === current.name && (r?.tab || "data") === (current.tab || "data") ? null : goto(r)),
    destroy() {
      document.removeEventListener("keydown", onKey);
      ctl?.abort();
      countCtl?.abort();
    },
    id,
  };
}

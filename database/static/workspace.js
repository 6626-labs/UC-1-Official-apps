// The workspace: one database open, read only. A schema tree on the left, the
// grid or the structure of the chosen table in the middle, the chosen cell on
// the right.
import { api, dbUrl } from "./api.js";
import { h, clear, button, icon, say, unsay, dialog, popup, bytes, plural } from "./dom.js";
import { createGrid, copyText, cellText, describe, tsv } from "./grid.js";
import { highlight, prettyJson, hexDump } from "./ddl.js";
import { newSqlState, sqlMain, sqlSide, exportItems } from "./sql.js";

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
  };
  let ctl = null;
  let countCtl = null;
  let grid = null;
  const fail = (e) => e.name !== "AbortError" && say(e.message, "err");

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
  const dbMenu = () => [
    { label: "Download the SQLite file", run: download },
    { label: "Refresh", run: () => init(true) },
  ];
  const editMenu = () => [
    { label: "Copy selection", small: "Ctrl+C", disabled: !S.selection, run: copySelection },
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
  };
  const exportBtn = button(
    "Export",
    {
      title: "Export",
      onclick: () => {
        const source = S.tab === "sql" ? () => ({ source: "query", sql: Q.text }) : () => ({ source: "table", table: S.sel?.name || "", filters: S.filters, sort: S.sort });
        popup(exportBtn, exportItems(Q, id, source, download), { align: "right" });
      },
    },
    icon("export"),
  );
  const searchBtn = button("Search commands", { class: "quiet search", title: "Search commands (Ctrl+K)", onclick: () => palette("commands") }, icon("search"));
  const edRow = h(
    "div",
    { class: "ed" },
    button("Library", { class: "quiet", onclick: () => go("") }, icon("back")),
    nameInput,
    menuBtn("Database", dbMenu),
    menuBtn("Edit", editMenu),
    viewBtn,
    h("span", { class: "sp" }),
    h("span", { class: "state" }, "Read only"),
    searchBtn,
    exportBtn,
  );
  const side = h("nav", { class: "uc-side", "aria-label": "Tables" });
  const mid = h("div", { class: "mid" });
  const right = h("aside", { class: "right opt", "aria-label": "Cell" });
  clear(root, edRow, h("div", { class: "body" }, side, mid, right));

  const download = () => (location.href = dbUrl(id, "download"));
  const copySelection = async () => {
    const s = grid?.selection();
    if (!s) return;
    await copyText(tsv(S.page.rows, s));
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
    S.selection = null;
    mid.append(filterBar());
    if (!S.page) {
      mid.append(h("p", { class: "empty-note" }, S.loadError || "Loading…"));
    } else {
      const fk = {};
      for (const k of S.info?.foreignKeys || []) fk[k.from] = k;
      grid = createGrid({
        columns: S.page.columns,
        rows: S.page.rows,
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
      });
      mid.append(grid.el);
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
    const row = S.page.rows[sel.row];
    const body = h("div", { class: "pad" });
    S.page.columns.forEach((c, i) => body.append(h("div", { class: "cap" }, c.name), h("div", { class: "small", style: "overflow-wrap:anywhere" }, describe(row[i]))));
    right.append(body);
  }

  function drawValue(sel) {
    const col = S.page.columns[sel.col];
    const cell = S.page.rows[sel.row][sel.col];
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

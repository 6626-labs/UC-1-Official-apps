// The SQL tab: one statement at a time, read only. Results come back as
// pages of cells and are drawn by the grid; errors are sentences with a
// position when the engine names one.
import { dbUrl } from "./api.js";
import { h, button, ask, confirmBox, say, plural } from "./dom.js";
import { createGrid } from "./grid.js";

export function newSqlState() {
  return { text: "", result: null, error: null, running: null, meta: null, loading: false, side: "saved", formulaSafe: true };
}

const firstWords = (s) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > 48 ? t.slice(0, 48) + "…" : t || "Untitled";
};

// call sends JSON and reads the answer. A failed query answers with JSON
// {message, line, column}, which is kept on the error as failure.
async function call(method, path, body, signal) {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body == null ? undefined : JSON.stringify(body),
    signal,
    cache: "no-store",
  });
  if (res.ok) return res.status === 204 ? null : res.json();
  const text = (await res.text()).trim();
  if ((res.headers.get("Content-Type") || "").includes("json")) {
    try {
      const failure = JSON.parse(text);
      throw Object.assign(new Error(failure.message), { failure });
    } catch (e) {
      if (e.failure) throw e;
    }
  }
  throw new Error(text || "Something went wrong (" + res.status + ").");
}

function newId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function errorLine(f) {
  return h(
    "div",
    { class: "err-line", role: "alert" },
    h("b", null, "Could not run it. "),
    f.message,
    f.line ? h("span", { class: "muted" }, " Line " + f.line + ", column " + f.column + ".") : null,
  );
}

// sqlMain draws the editor, its buttons and the result. ctx: {id, rerender,
// loadMeta}.
export function sqlMain(Q, ctx) {
  // The editor is CodeMirror when its script loaded; otherwise a plain text area.
  const host = h("div", { class: "sqlhost" });
  let box = null;
  if (window.SqlEditor) {
    window.SqlEditor.create(host, {
      doc: Q.text,
      names: ctx.names || (() => []),
      onChange: (text) => (Q.text = text),
      onRun: () => run(false),
      onCancel: () => cancel(),
    });
  } else {
    box = h("textarea", { class: "sqlbox", spellcheck: "false", "aria-label": "SQL", placeholder: "SELECT * FROM …" }, Q.text);
    box.addEventListener("input", () => (Q.text = box.value));
    box.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        run(false);
      } else if (e.key === "Escape" && Q.running) {
        e.preventDefault();
        cancel();
      }
    });
    host.append(box);
  }
  const current = () => (box ? box.value : Q.text);

  async function run(explain) {
    if (Q.running) return;
    Q.text = current();
    if (!Q.text.trim()) {
      Q.result = null;
      Q.error = { message: "Write a statement first." };
      return ctx.rerender();
    }
    const qid = newId();
    Q.running = { qid };
    Q.error = null;
    ctx.rerender();
    const started = Date.now();
    const send = (confirmed) => call("POST", dbUrl(ctx.id, "query"), { sql: Q.text, queryId: qid, explain, confirmed });
    try {
      try {
        Q.result = await send(false);
      } catch (e) {
        // A statement that drops a table or changes every row runs only on a yes.
        if (!e.failure?.confirm) throw e;
        const yes = await confirmBox({ title: "Run this statement?", text: e.failure.message + " It is saved to the file when it runs.", ok: "Run", danger: true });
        if (!yes) throw Object.assign(new Error("Not run."), { failure: { message: "Not run." } });
        Q.result = await send(true);
      }
      Q.result.clientMs = Date.now() - started;
    } catch (e) {
      Q.result = null;
      Q.error = e.failure || { message: e.message };
    } finally {
      Q.running = null;
    }
    await ctx.loadMeta();
    await ctx.afterRun?.();
    ctx.rerender();
  }

  const cancel = () => {
    if (Q.running) call("POST", dbUrl(ctx.id, "cancel"), { queryId: Q.running.qid }).catch(() => {});
  };

  const saveQuery = async () => {
    const text = current().trim();
    if (!text) return say("Write a query first.", "err");
    const name = await ask({ title: "Save query", label: "Name", value: firstWords(text), ok: "Save" });
    if (!name) return;
    try {
      Q.meta = await call("POST", dbUrl(ctx.id, "saved"), { name, sql: text });
      Q.side = "saved";
      ctx.rerender();
      say("Saved.");
    } catch (e) {
      say(e.message, "err");
    }
  };

  const bar = h(
    "div",
    { class: "bar2" },
    button("Run", { class: "quiet", title: "Ctrl+Enter", disabled: !!Q.running, onclick: () => run(false) }),
    Q.running ? button("Cancel", { class: "quiet", title: "Esc", onclick: cancel }) : button("Cancel", { class: "quiet", disabled: true }),
    button("Explain", { class: "quiet", disabled: !!Q.running, onclick: () => run(true) }),
    button("Save query", { class: "quiet", onclick: saveQuery }),
    h("span", { class: "sp" }),
    h("span", { class: "muted" }, "Stops after 30 s"),
  );

  let out;
  if (Q.running) out = h("p", { class: "muted pad" }, "Running…");
  else if (Q.error) out = errorLine(Q.error);
  else if (Q.result) {
    const res = Q.result;
    out = res.columns.length
      ? createGrid({ columns: res.columns.map((name) => ({ name, type: "" })), rows: res.rows, offset: 0, emptyText: "The query returned no rows." }).el
      : h("p", { class: "muted pad" }, "Done.");
  } else out = h("p", { class: "empty-note" }, "Write a query and press Run (Ctrl+Enter). Results appear here.");

  const left = [];
  if (Q.result && Q.result.columns.length) {
    left.push(plural(Q.result.rows.length, "row", "rows") + (Q.result.more ? " shown (first 1,000)" : ""));
    left.push(Q.result.ms + " ms");
  }
  const status = h("div", { class: "status" }, left.map((x) => h("span", null, x)), h("span", { class: "sp" }, Q.error ? "Not run" : ""));

  return [bar, host, h("div", { class: "sqlout" }, out), status];
}

// sqlSide draws the saved queries and the history: click one to put it in
// the editor.
export function sqlSide(Q, ctx) {
  const tab = (key, label) => button(label, { class: Q.side === key ? "on" : "", onclick: () => ((Q.side = key), ctx.rerender()) });
  const body = h("div", { class: "pad" });
  const load = (sql) => {
    Q.text = sql;
    Q.error = null;
    ctx.rerender();
  };
  if (!Q.meta) body.append(h("p", { class: "muted small" }, "Loading…"));
  else if (Q.side === "saved") {
    if (!Q.meta.saved.length) body.append(h("p", { class: "muted small" }, "No saved queries yet. Write one and press Save query."));
    for (const s of Q.meta.saved) {
      body.append(
        h(
          "div",
          { class: "listrow" },
          h("button", { type: "button", class: "link", title: s.sql, onclick: () => load(s.sql) }, s.name),
          button("Delete", {
            class: "quiet",
            "aria-label": "Delete " + s.name,
            onclick: async () => {
              if (!(await confirmBox({ title: "Delete saved query?", text: s.name + " will be removed. The database is not changed.", ok: "Delete", danger: true }))) return;
              try {
                await call("DELETE", dbUrl(ctx.id, "saved/" + encodeURIComponent(s.id)));
                await ctx.loadMeta();
                ctx.rerender();
              } catch (e) {
                say(e.message, "err");
              }
            },
          }),
        ),
      );
    }
  } else {
    if (Q.meta.history.length) {
      body.append(
        button("Clear history", {
          class: "quiet",
          onclick: async () => {
            if (!(await confirmBox({ title: "Clear history?", text: "The last runs are removed from this device.", ok: "Clear", danger: true }))) return;
            await call("DELETE", dbUrl(ctx.id, "history")).catch((e) => say(e.message, "err"));
            await ctx.loadMeta();
            ctx.rerender();
          },
        }),
      );
    } else body.append(h("p", { class: "muted small" }, "Runs appear here."));
    for (const e of Q.meta.history) {
      body.append(
        h(
          "div",
          { class: "listrow" },
          h("button", { type: "button", class: "link", title: e.sql, onclick: () => load(e.sql) }, firstWords(e.sql)),
          h("small", { class: e.error ? "err" : "muted" }, e.error ? "Error" : plural(e.rows, "row", "rows")),
        ),
      );
    }
  }
  return [h("nav", { class: "tabs" }, tab("saved", "Saved"), tab("history", "History")), body];
}

// download fetches an export and saves it. The device streams the file; the
// page holds it once, then offers it as a download.
export async function download(id, body) {
  const res = await fetch(dbUrl(id, "export"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  if (!res.ok) throw new Error((await res.text()).trim() || "The export failed.");
  const blob = await res.blob();
  const disposition = res.headers.get("Content-Disposition") || "";
  const match = disposition.match(/filename\*=UTF-8''([^;]+)/);
  const name = match ? decodeURIComponent(match[1]) : "export";
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// exportItems is the Export menu. source() gives what to export: a query or
// a table with its filters.
export function exportItems(Q, id, source, downloadFile) {
  const run = (format) => async () => {
    try {
      await download(id, { ...source(), format, formulaSafe: Q.formulaSafe });
    } catch (e) {
      say(e.message, "err");
    }
  };
  return [
    { label: "Download as CSV", run: run("csv") },
    { label: "Download as JSON", run: run("json") },
    { label: "Download as SQL inserts", run: run("sql") },
    "-",
    { label: "Protect spreadsheets from formulas", checkbox: true, checked: Q.formulaSafe, run: (v) => (Q.formulaSafe = v) },
    "-",
    ...(downloadFile ? [{ label: "Download the SQLite file", run: downloadFile }] : []),
  ];
}


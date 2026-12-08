// Saved items, carrying text between computers, recipes and batch runs.
import { el, area, button, api, download, labelled, readFile } from "./ui.js";
import { secretKind } from "./secrets.js";

const post = (body) => api("items", { method: "POST", body: JSON.stringify(body) });

function savedItems(root, ctx) {
  const list = el("div");
  const filter = el("input", { placeholder: "Filter by name or case", ariaLabel: "Filter saved items" });
  let items = [];
  const draw = () => {
    const q = filter.value.toLowerCase();
    list.replaceChildren(...items.filter((i) => (i.name + " " + (i.case || "")).toLowerCase().includes(q)).map((i) =>
      el("div", { className: "row" }, el("span", { textContent: `${i.case ? i.case + " / " : ""}${i.name} · ${i.tool} · ${i.saved.slice(0, 10)}` }),
        button("Open", async () => {
          try {
            const full = await api("items/" + i.id);
            ctx.open(full.tool, full.data);
          } catch (e) { ctx.fail(e); }
        }),
        button("Delete", async () => {
          try { await api("items/" + i.id, { method: "DELETE" }); await load(); } catch (e) { ctx.fail(e); }
        }))));
    if (!items.length) list.textContent = "Nothing saved yet.";
  };
  const load = async () => { items = await api("items"); draw(); };
  filter.oninput = draw;
  let armed = false;
  const wipe = button("Delete all", async () => {
    if (!armed) { armed = true; wipe.textContent = "Click again to delete everything"; return; }
    try { await api("items", { method: "DELETE" }); await load(); } catch (e) { ctx.fail(e); }
    armed = false;
    wipe.textContent = "Delete all";
  });
  const exportAll = button("Download all (writes to this computer)", async () => {
    try {
      const q = filter.value.toLowerCase();
      const chosen = items.filter((i) => (i.name + " " + (i.case || "")).toLowerCase().includes(q));
      const full = [];
      for (const i of chosen) full.push(await api("items/" + i.id));
      download("toolbox-saved.json", JSON.stringify(full, null, 2), "application/json");
    } catch (e) { ctx.fail(e); }
  });
  root.append(filter, list, el("div", { className: "row" }, exportAll, wipe));
  load().catch(ctx.fail);
}

function carry(root, ctx) {
  const name = el("input", { autocomplete: "off" });
  const value = area();
  const file = el("input", { type: "file" });
  const status = el("p", { className: "note" });
  file.onchange = async () => {
    const f = file.files[0];
    if (!f) return;
    if (f.size > 180 * 1024) return ctx.fail("Carry holds files up to 180 KB; use the Files app for larger ones");
    name.value = f.name;
    value.value = await readFile(f);
  };
  root.append(...labelled("Name", name), ...labelled("Text to pick up on another computer", value), ...labelled("Or a small file", file),
    el("div", { className: "row" }, button("Keep on UC-1", async () => {
      if (secretKind(value.value)) return ctx.fail("That looks like a secret; keep it in Key Vault");
      if (!value.value) return ctx.fail("There is nothing to keep");
      try {
        await post({ tool: "carry", name: name.value || "Carried text", data: { in: value.value, name: name.value } });
        status.textContent = "Kept. Find it under Saved items.";
        ctx.fail("");
      } catch (e) { ctx.fail(e); }
    }, ""), button("Saved items", () => ctx.open("saved", {}))), status);
  if (ctx.values.in !== undefined) {
    value.value = ctx.values.in;
    name.value = ctx.values.name || "";
    if (value.value.startsWith("data:")) {
      root.append(el("a", { href: value.value, download: name.value || "carried", className: "button quiet", textContent: "Download file (writes to this computer)" }));
    }
  }
}

// A recipe is a chain of tools; each step reads the previous result.
export async function runRecipe(tools, steps, input) {
  let value = input;
  for (const [n, step] of steps.entries()) {
    const t = tools.find((t) => t.id === step.id);
    if (!t?.run) throw new Error(`Step ${n + 1}: no such tool "${step.id}"`);
    const values = {};
    for (const spec of t.inputs) values[spec.id] = spec.id === "in" ? value : step.options?.[spec.id] ?? spec.options?.[0] ?? spec.value ?? "";
    try {
      value = String(await t.run(values));
    } catch (e) {
      throw new Error(`Step ${n + 1} (${t.name}): ${e.message}`);
    }
    if (value.length > 2_000_000) throw new Error(`Step ${n + 1}: the result is too large`);
  }
  return value;
}

export const chainable = (t) => t.run && !t.random && t.inputs.some((i) => i.id === "in") && t.inputs.every((i) => !i.file);

function recipeUI(tools, batch) {
  return (root, ctx) => {
    let steps = [];
    try { steps = JSON.parse(ctx.values.steps || "[]"); } catch { ctx.fail("The saved recipe is damaged"); }
    const input = area({ value: ctx.values.in || "" });
    const output = area({ readOnly: true, id: "out" });
    const chain = el("div");
    const options = tools.filter(chainable);
    const add = el("select", { ariaLabel: "Add a step" }, el("option", { value: "", textContent: "Add a step…" }),
      ...options.map((t) => el("option", { value: t.id, textContent: t.name })));
    const draw = () => {
      chain.replaceChildren(...steps.map((step, n) => {
        const t = options.find((t) => t.id === step.id);
        const row = el("div", { className: "row" }, el("span", { textContent: `${n + 1}. ${t?.name || step.id}` }));
        for (const spec of t?.inputs.filter((i) => i.id !== "in") || []) {
          const f = spec.options
            ? el("select", {}, ...spec.options.map((o) => el("option", { textContent: o })))
            : el("input", { placeholder: spec.label });
          f.ariaLabel = spec.label;
          f.value = step.options?.[spec.id] ?? spec.options?.[0] ?? spec.value ?? "";
          f.oninput = () => { (step.options ||= {})[spec.id] = f.value; };
          row.append(f);
        }
        row.append(button("Remove", () => { steps.splice(n, 1); draw(); }));
        return row;
      }));
    };
    add.onchange = () => { if (add.value) steps.push({ id: add.value }); add.value = ""; draw(); };
    const go = button(batch ? "Run on every line" : "Run", async () => {
      ctx.fail("");
      try {
        if (!batch) return (output.value = await runRecipe(tools, steps, input.value));
        const rows = input.value.split("\n").filter(Boolean);
        if (rows.length > 500) throw new Error("Up to 500 lines at a time");
        const out = [["input", "result", "error"]];
        for (const row of rows) {
          try { out.push([row, await runRecipe(tools, steps, row), ""]); } catch (e) { out.push([row, "", e.message]); }
        }
        output.value = out.map((r) => r.map((c) => (/[",\n]|^[=+\-@]/.test(c) ? '"' + c.replace(/^([=+\-@])/, "'$1").replaceAll('"', '""') + '"' : c)).join(",")).join("\n");
      } catch (e) { output.value = ""; ctx.fail(e); }
    }, "");
    const name = el("input", { placeholder: "Recipe name", ariaLabel: "Recipe name" });
    const save = button("Save recipe", async () => {
      try {
        await post({ tool: batch ? "batch" : "recipe", name: name.value || "Recipe", data: { steps: JSON.stringify(steps) } });
        ctx.fail("");
        save.textContent = "Saved";
      } catch (e) { ctx.fail(e); }
    });
    root.append(...labelled(batch ? "One input per line" : "Input", input), add, chain, el("div", { className: "row" }, go, name, save),
      ...labelled(batch ? "Results (CSV)" : "Result", output));
    draw();
  };
}

export const savedTools = (tools) => [
  { group: "Start", id: "saved", name: "Saved items and cases", keywords: "history case export", device: true, render: savedItems },
  { group: "Start", id: "carry", name: "Carry between computers", keywords: "transfer clipboard", device: true, render: carry },
  { group: "Start", id: "recipe", name: "Recipes (chain tools)", keywords: "pipeline steps", render: recipeUI(tools, false) },
  { group: "Start", id: "batch", name: "Batch (every line)", keywords: "bulk many", render: recipeUI(tools, true) },
];

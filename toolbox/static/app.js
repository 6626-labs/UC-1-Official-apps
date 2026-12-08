import { tools, search } from "./core.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};

function current() {
  return tools.find((t) => t.id === location.hash.slice(1)) || tools[0];
}

function renderList() {
  const list = $("list");
  list.textContent = "";
  let group = "";
  for (const t of search($("search").value)) {
    if (t.group !== group) list.append(el("h3", { textContent: (group = t.group) }));
    const a = el("a", { href: "#" + t.id, textContent: t.name });
    if (t.id === current().id) a.setAttribute("aria-current", "page");
    list.append(a);
  }
}

// Copying over plain HTTP has no async clipboard, so select and execCommand.
function copy(area, button) {
  area.select();
  const ok = document.execCommand("copy");
  button.textContent = ok ? "Copied" : "Press Ctrl+C";
  setTimeout(() => (button.textContent = "Copy"), 1500);
}

function renderTool() {
  const t = current();
  const main = $("tool");
  main.textContent = "";
  const inputs = t.inputs.map((spec) => {
    const field = spec.options
      ? el("select", {}, ...spec.options.map((o) => el("option", { textContent: o })))
      : el(spec.line ? "input" : "textarea", { className: "mono", spellcheck: false, autocomplete: "off", value: spec.value || "" });
    field.id = "in-" + spec.id;
    main.append(el("label", { htmlFor: field.id, textContent: spec.label }), field);
    return [spec.id, field];
  });
  const output = el("textarea", { className: "mono", readOnly: true, id: "out" });
  const error = el("p", { className: "err", role: "alert" });
  let latest = 0;
  const run = async () => {
    const turn = ++latest;
    const values = Object.fromEntries(inputs.map(([id, f]) => [id, f.value]));
    let result = "", problem = "";
    try {
      result = String(await t.run(values));
    } catch (e) {
      problem = e.message;
    }
    // A slower earlier answer must not replace a newer one.
    if (turn !== latest) return;
    output.value = result;
    error.textContent = problem;
  };
  for (const [, f] of inputs) f.addEventListener("input", run);
  const copyButton = el("button", { textContent: "Copy", className: "quiet" });
  copyButton.onclick = () => copy(output, copyButton);
  const again = el("button", { textContent: "Run again" });
  again.onclick = run;
  const buttons = el("div", { className: "row" }, copyButton);
  if (t.random) buttons.prepend(again);
  main.prepend(el("h2", { textContent: t.name }));
  main.append(error, el("label", { htmlFor: "out", textContent: "Result" }), output, buttons);
  if (t.random || !t.inputs.length) run();
}

const refresh = () => { renderList(); renderTool(); };
$("search").addEventListener("input", renderList);
window.addEventListener("hashchange", refresh);
refresh();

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

let favourites = null; // until the device answers
let showStar = () => {};
let carried = null;

async function saveFavourites() {
  const res = await fetch("favourites", { method: "PUT", body: JSON.stringify(favourites) });
  if (!res.ok) throw new Error("Favourites were not saved");
}

const readFile = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(new Error("The file could not be read"));
  reader.readAsDataURL(file);
});

function renderList() {
  const list = $("list");
  list.textContent = "";
  const found = search($("search").value);
  const link = (t) => {
    const a = el("a", { href: "#" + t.id, textContent: t.name });
    if (t.id === current().id) a.setAttribute("aria-current", "page");
    return a;
  };
  const starred = found.filter((t) => favourites?.includes(t.id));
  if (starred.length) list.append(el("h3", { textContent: "Favourites" }), ...starred.map(link));
  let group = "";
  for (const t of found) {
    if (t.group !== group) list.append(el("h3", { textContent: (group = t.group) }));
    list.append(link(t));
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
      : spec.file
        ? el("input", spec.raw ? { type: "file" } : { type: "file", accept: "image/png,image/jpeg,image/gif" })
        : el(spec.line ? "input" : "textarea", { className: "mono", spellcheck: false, autocomplete: "off", value: spec.value || "" });
    field.id = "in-" + spec.id;
    main.append(el("label", { htmlFor: field.id, textContent: spec.label }), field);
    field.dataset.raw = spec.raw ? "yes" : "";
    return [spec.id, field];
  });
  const output = el("textarea", { className: "mono", readOnly: true, id: "out" });
  const links = el("div", { className: "row" });
  const picture = el("img", { alt: "Barcode", hidden: true });
  const save = el("a", { textContent: "Download PNG", download: "barcode.png", className: "button quiet", hidden: true });
  const error = el("p", { className: "err", role: "alert" });
  let latest = 0;
  const run = async () => {
    const turn = ++latest;
    let result = "", problem = "";
    const values = {};
    try {
      for (const [id, f] of inputs) values[id] = f.type !== "file" ? f.value : !f.files[0] ? "" : f.dataset.raw ? f.files[0] : await readFile(f.files[0]);
      result = String(await t.run(values));
    } catch (e) {
      problem = e.message;
    }
    // A slower earlier answer must not replace a newer one.
    if (turn !== latest) return;
    const isImage = result.startsWith("data:image/png;base64,");
    picture.hidden = save.hidden = !isImage;
    if (isImage) picture.src = save.href = result;
    output.hidden = copyButton.hidden = isImage;
    output.value = isImage ? "" : result;
    links.replaceChildren(...(t.links ? t.links(values) : []).map((l) => {
      const b = el("button", { textContent: l.text });
      b.onclick = () => { carried = l.input; location.hash = l.id; };
      return b;
    }));
    error.textContent = problem;
  };
  for (const [, f] of inputs) f.addEventListener("input", run);
  const copyButton = el("button", { textContent: "Copy", className: "quiet" });
  copyButton.onclick = () => copy(output, copyButton);
  const again = el("button", { textContent: "Run again" });
  again.onclick = run;
  const star = el("button", { className: "quiet" });
  const label = () => {
    star.disabled = favourites === null;
    star.textContent = favourites?.includes(t.id) ? "★ Favourite" : "☆ Favourite";
  };
  showStar = label;
  star.onclick = async () => {
    const before = favourites;
    favourites = before.includes(t.id) ? before.filter((id) => id !== t.id) : [...before, t.id];
    try {
      await saveFavourites();
    } catch (e) {
      favourites = before;
      error.textContent = e.message;
    }
    label();
    renderList();
  };
  label();
  const send = el("select", { ariaLabel: "Send result to" }, el("option", { value: "", textContent: "Send result to…" }),
    ...tools.filter((o) => o.id !== t.id && o.inputs.some((i) => i.id === "in")).map((o) => el("option", { value: o.id, textContent: o.name })));
  send.onchange = () => {
    if (!send.value || !output.value) return (send.value = "");
    carried = output.value;
    location.hash = send.value;
  };
  const buttons = el("div", { className: "row" }, copyButton, send, save, star);
  if (t.random) buttons.prepend(again);
  main.prepend(el("h2", { textContent: t.name }));
  main.append(error, el("label", { htmlFor: "out", textContent: "Result" }), output, picture, links, buttons);
  const target = carried !== null && inputs.find(([id]) => id === "in");
  if (target) target[1].value = carried;
  carried = null;
  if (target || t.random || t.auto || !t.inputs.length) run();
}

const refresh = () => { renderList(); renderTool(); };
$("search").addEventListener("input", renderList);
window.addEventListener("hashchange", refresh);
refresh();
// Only the list is redrawn, so nothing already typed is lost.
fetch("favourites").then((r) => (r.ok ? r.json() : null)).then((ids) => { favourites = ids; showStar(); renderList(); });

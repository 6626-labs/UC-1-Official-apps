import { tools, search, limits, appLinks } from "./core.js";
import { el, area, button, api, download, readFile, labelled } from "./ui.js";
import { secretKind } from "./secrets.js";

const $ = (id) => document.getElementById(id);

function current() {
  return tools.find((t) => t.id === location.hash.slice(1)) || tools[0];
}

let favourites = null; // until the device answers
let recents = [];
let showStar = () => {};
let carried = null; // values on their way to another tool, in memory only
let trail = [];
let cleanup = () => {};

const put = (path, ids) => api(path, { method: "PUT", body: JSON.stringify(ids) });

function renderList() {
  const list = $("list");
  list.textContent = "";
  const found = search($("search").value);
  const link = (t) => {
    const a = el("a", { href: "#" + t.id, textContent: t.name });
    if (t.id === current().id) a.setAttribute("aria-current", "page");
    return a;
  };
  const section = (title, items) => items.length && list.append(el("h3", { textContent: title }), ...items.map(link));
  section("Favourites", found.filter((t) => favourites?.includes(t.id)));
  if (!$("search").value) section("Recent", recents.map((id) => found.find((t) => t.id === id)).filter(Boolean));
  let group = "";
  for (const t of found) {
    if (t.group !== group) list.append(el("h3", { textContent: (group = t.group) }));
    list.append(link(t));
  }
}

// Copying over plain HTTP has no async clipboard, so select and execCommand.
function copy(field, btn) {
  field.select();
  const ok = document.execCommand("copy");
  btn.textContent = ok ? "Copied" : "Press Ctrl+C";
  setTimeout(() => (btn.textContent = "Copy"), 1500);
}

function open(id, values) {
  carried = values;
  if (location.hash === "#" + id) renderTool();
  else location.hash = id;
}

function field(spec) {
  if (spec.options) return el("select", {}, ...spec.options.map((o) => el("option", { textContent: o })));
  if (spec.file) {
    return el("input", { type: "file", multiple: !!spec.multiple,
      accept: spec.accept ?? (spec.raw ? "" : "image/png,image/jpeg,image/gif") });
  }
  if (spec.line) return el("input", { className: "mono", spellcheck: false, autocomplete: "off", value: spec.value || "" });
  return area({ value: spec.value || "" });
}

async function valueOf(spec, f) {
  if (!spec.file) return f.value;
  if (spec.multiple) return [...f.files];
  if (!f.files[0]) return "";
  return spec.raw ? f.files[0] : readFile(f.files[0]);
}

document.addEventListener("paste", (e) => {
  const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith("image/"));
  const input = $("tool").querySelector('input[type=file][accept*="image"]');
  if (!file || !input) return;
  e.preventDefault();
  const data = new DataTransfer();
  data.items.add(file);
  input.files = data.files;
  input.dispatchEvent(new Event("input"));
  input.dispatchEvent(new Event("change"));
});

function header(t, main) {
  const where = t.device ? "Runs on the UC-1" : "Runs in this browser";
  main.append(el("h2", { textContent: t.name }),
    el("p", { className: "note", textContent: [where, t.note || limits[t.id]].filter(Boolean).join(" · ") }));
  if (appLinks[t.group]) {
    main.append(el("p", { className: "note" }, "Related app: ",
      ...appLinks[t.group].map(([id, name]) => el("a", { href: "/apps/" + id + "/", target: "_top", textContent: name + " " }))));
  }
}

function starButton(t, onError) {
  const star = button("", async () => {
    const before = favourites;
    favourites = before.includes(t.id) ? before.filter((id) => id !== t.id) : [...before, t.id];
    try { await put("favourites", favourites); } catch (e) { favourites = before; onError(e.message); }
    showStar();
    renderList();
  });
  showStar = () => {
    star.disabled = favourites === null;
    star.textContent = favourites?.includes(t.id) ? "★ Favourite" : "☆ Favourite";
  };
  showStar();
  return star;
}

function renderTool() {
  const t = current();
  const main = $("tool");
  cleanup();
  cleanup = () => {};
  main.textContent = "";
  header(t, main);
  const error = el("p", { className: "err", role: "alert" });
  const given = carried;
  carried = null;

  if (t.render) {
    const body = el("div");
    main.append(body, error, el("div", { className: "row" }, starButton(t, (m) => (error.textContent = m))));
    const done = t.render(body, { open, values: given || {}, fail: (e) => (error.textContent = e?.message || e || "") });
    if (typeof done === "function") cleanup = done;
    return;
  }

  const inputs = t.inputs.map((spec) => {
    const f = field(spec);
    f.id = "in-" + spec.id;
    main.append(...labelled(spec.label, f));
    return [spec, f];
  });
  const output = area({ readOnly: true, id: "out" });
  const hidden = el("p", { className: "note", hidden: true });
  const links = el("div", { className: "row" });
  const picture = el("img", { alt: "Result picture", hidden: true });
  const save = el("a", { textContent: "Download picture", className: "button quiet", hidden: true });
  const copyButton = button("Copy", () => copy(output, copyButton));
  let latest = 0, values = {};
  const run = async () => {
    const turn = ++latest;
    let result = "", problem = "";
    const now = {};
    try {
      for (const [spec, f] of inputs) now[spec.id] = await valueOf(spec, f);
      result = String(await t.run(now));
    } catch (e) {
      problem = e.message;
    }
    // A slower earlier answer must not replace a newer one.
    if (turn !== latest) return;
    values = now;
    const isImage = /^data:image\/(png|jpeg|webp|svg\+xml);/.test(result);
    picture.hidden = save.hidden = !isImage;
    if (isImage) {
      picture.src = save.href = result;
      save.download = "toolbox." + result.slice(11, result.search(/[;+]/));
    }
    output.hidden = copyButton.hidden = isImage;
    output.value = isImage ? "" : result;
    links.replaceChildren(...(t.links ? t.links(now) : []).map((l) => button(l.text, () => open(l.id, { in: l.input }), "")));
    const secret = secretKind(Object.values(now).filter((v) => typeof v === "string").join("\n"));
    hidden.hidden = !secret;
    hidden.textContent = secret ? `This looks like a ${secret}. It cannot be saved here; keep secrets in Key Vault.` : "";
    saveRow.hidden = !!secret || t.inputs.some((s) => s.file || s.secret);
    error.textContent = problem;
  };
  for (const [, f] of inputs) f.addEventListener("input", run);

  const name = el("input", { placeholder: "Name to save as", ariaLabel: "Name to save as", autocomplete: "off" });
  const caseName = el("input", { placeholder: "Case (optional)", ariaLabel: "Case", autocomplete: "off" });
  const saved = el("span", { className: "note" });
  const saveRow = el("div", { className: "row" }, name, caseName, button("Save on UC-1", async () => {
    const data = {};
    for (const [spec, f] of inputs) if (!spec.file) data[spec.id] = f.value;
    if (secretKind(Object.values(data).join("\n"))) return (saved.textContent = "Secrets are not saved.");
    try {
      await api("items", { method: "POST", body: JSON.stringify({ tool: t.id, name: name.value || t.name, case: caseName.value, data }) });
      saved.textContent = "Saved.";
    } catch (e) { saved.textContent = e.message; }
  }), saved);

  const send = el("select", { ariaLabel: "Send result to" }, el("option", { value: "", textContent: "Send result to…" }),
    ...tools.filter((o) => o.id !== t.id && o.inputs?.some((i) => i.id === "in")).map((o) => el("option", { value: o.id, textContent: o.name })));
  send.onchange = () => {
    if (!send.value || !output.value) return (send.value = "");
    trail.push({ id: t.id, values: Object.fromEntries(inputs.filter(([s]) => !s.file).map(([s, f]) => [s.id, f.value])) });
    open(send.value, { in: output.value });
  };
  const back = button("← Back", () => { const step = trail.pop(); open(step.id, step.values); });
  back.hidden = !trail.length;

  // A page that shows the method, for people who must prove how they got there.
  const workpaper = button("Download workpaper", async () => {
    const input = JSON.stringify(values, (k, v) => (v instanceof Blob ? v.name : v), 2);
    const { Sha256 } = await import("./sha256.js");
    const hash = new Sha256().update(new TextEncoder().encode(input)).hex();
    download(t.id + "-workpaper.txt", [`UC-1 Toolbox workpaper`, `Tool: ${t.name} (${t.id})`, `This computer's clock: ${new Date().toISOString()}`,
      `SHA-256 of the inputs: ${hash}`, "", "INPUTS", secretKind(input) ? "(left out: contains a secret)" : input, "", "RESULT", output.value].join("\n"));
  });
  const clear = button("Clear", () => { trail = []; open(t.id, {}); });

  const buttons = el("div", { className: "row" }, copyButton, send, save, back, clear, workpaper, starButton(t, (m) => (error.textContent = m)));
  if (t.random) buttons.prepend(button("Run again", run, ""));
  main.append(error, hidden, ...labelled("Result", output), picture, links, buttons, saveRow);

  if (given) for (const [spec, f] of inputs) if (!spec.file && given[spec.id] !== undefined) f.value = given[spec.id];
  const filled = given && Object.keys(given).length;
  if (filled || t.random || t.auto || !t.inputs.length) run();
}

const refresh = () => { renderList(); renderTool(); };
$("search").addEventListener("input", renderList);
$("search").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const first = search($("search").value)[0];
  if (first) { open(first.id, null); $("tool").querySelector("input, textarea, select")?.focus(); }
});
document.addEventListener("keydown", (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if ((e.key === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing)) {
    e.preventDefault();
    $("search").select();
  }
});
window.addEventListener("hashchange", () => {
  refresh();
  const id = current().id;
  recents = [id, ...recents.filter((r) => r !== id)].slice(0, 6);
  put("recents", recents).catch(() => {});
  renderList();
});
refresh();
// Only the list is redrawn, so nothing already typed is lost.
fetch("favourites").then((r) => (r.ok ? r.json() : null)).then((ids) => { favourites = ids; showStar(); renderList(); });
fetch("recents").then((r) => (r.ok ? r.json() : [])).then((ids) => { recents = ids; renderList(); });

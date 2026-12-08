import { tools, search, limits, appLinks } from "./core.js";
import { groups, merged } from "./groups.js";
import { detect } from "./detect.js";
import { el, area, button, api, download, readFile, labelled } from "./ui.js";
import { secretKind } from "./secrets.js";

const $ = (id) => document.getElementById(id);
const byId = (id) => tools.find((t) => t.id === id);
const current = () => byId(location.hash.slice(1)) || null;
const groupOf = (t) => merged[t.group] || t.group;
const mark = (name) => el("span", { className: "mark", textContent: groups.find(([g]) => g === name)?.[1] || "•", ariaHidden: "true" });
const inGroup = (name) => tools.filter((t) => groupOf(t) === name);
const shownGroups = groups.filter(([name]) => inGroup(name).length);

let favourites = null; // until the device answers
let recents = [];
let showStar = () => {};
let carried = null; // values on their way to another tool, in memory only
let trail = [];
let cleanup = () => {};
let idle = 0;

const put = (path, ids) => api(path, { method: "PUT", body: JSON.stringify(ids) });

const link = (t) => {
  const a = el("a", { href: "#" + t.id, textContent: t.name });
  if (current()?.id === t.id) a.setAttribute("aria-current", "page");
  return a;
};

function renderList() {
  const list = $("list");
  const now = current();
  const open = now ? groupOf(now) : list.querySelector("details[open]")?.dataset.group;
  list.textContent = "";
  const starred = (favourites || []).map(byId).filter(Boolean);
  if (starred.length) list.append(el("h3", { textContent: "Favourites" }), ...starred.map(link));
  list.append(el("h3", { textContent: "All tools" }));
  for (const [name] of shownGroups) {
    const items = inGroup(name);
    const d = el("details", { open: open === name },
      el("summary", {}, mark(name), el("span", { textContent: name }), el("small", { textContent: items.length })), ...items.map(link));
    d.dataset.group = name;
    d.setAttribute("name", "groups");
    list.append(d);
  }
  $("tool").parentElement.querySelector(".home").toggleAttribute("data-on", !now);
}

// Search palette: type, arrow, Enter.
let picked = 0;
function results() {
  const found = search($("search").value).slice(0, 40);
  picked = Math.max(0, Math.min(picked, found.length - 1));
  $("results").replaceChildren(...found.map((t, i) => {
    const row = el("a", { href: "#" + t.id, role: "option", ariaSelected: String(i === picked) },
      mark(groupOf(t)), el("span", { textContent: t.name }), el("small", { textContent: groupOf(t) }));
    row.onclick = () => $("palette").close();
    return row;
  }));
  if (!found.length) $("results").append(el("p", { className: "note", textContent: "No tool matches." }));
  $("results").querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

function openPalette(query = "") {
  $("search").value = query;
  picked = 0;
  results();
  if (!$("palette").open) $("palette").showModal();
  $("search").focus();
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
  if (location.hash === "#" + id) render();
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

function home(main) {
  const paste = area({ id: "paste", placeholder: "Paste a token, certificate, JSON, IP range, timestamp… and see what it is" });
  paste.setAttribute("aria-label", "Paste anything");
  const found = el("div", { className: "chips" });
  paste.oninput = () => {
    const value = paste.value.trim();
    const hits = detect(value).map((d) => button(`${d.name} → ${byId(d.id).name}`, () => open(d.id, { in: value }), "chip"));
    found.replaceChildren(...hits);
    if (value && !hits.length) found.append(el("span", { className: "note", textContent: "Not recognised." }), button("Search tools", () => openPalette(""), "chip"));
  };
  const chips = (title, ids) => {
    const items = ids.map(byId).filter(Boolean);
    return items.length ? [el("h2", { textContent: title }), el("div", { className: "chips" }, ...items.map((t) => el("a", { href: "#" + t.id, className: "chip" }, mark(groupOf(t)), t.name)))] : [];
  };
  const cards = el("div", { className: "cards" }, ...shownGroups.map(([name, , blurb]) => {
    const items = inGroup(name);
    return el("button", { type: "button", className: "card", onclick: () => {
      const d = $("list").querySelector(`details[data-group="${name}"]`);
      d.open = true;
      browse(name);
    } }, mark(name), el("strong", { textContent: name }), el("span", { textContent: blurb }), el("small", { textContent: items.length + " tools" }));
  }));
  main.append(el("div", { className: "hero" },
    el("h1", {}, "Toolbox", el("i", { className: "led" })),
    el("p", { textContent: `${tools.length} tools that work with no internet. Nothing you type is kept unless you save it.` }),
    paste, found),
    ...chips("Favourites", favourites || []), ...chips("Recent", recents), el("h2", { textContent: "Browse" }), cards);
}

function browse(name) {
  const main = $("tool");
  main.replaceChildren(el("header", { className: "head" }, el("a", { href: "#home", className: "crumb", textContent: "Home", onclick: () => render() }),
    el("h1", {}, mark(name), name)),
    el("div", { className: "cards small" }, ...inGroup(name).map((t) => el("a", { href: "#" + t.id, className: "card" }, el("strong", { textContent: t.name }),
      el("small", { textContent: t.device ? "Runs on the UC-1" : "Runs in this browser" })))));
  main.scrollTop = 0;
}

function starButton(t, onError) {
  const star = button("", async () => {
    const before = favourites;
    favourites = before.includes(t.id) ? before.filter((id) => id !== t.id) : [...before, t.id];
    try { await put("favourites", favourites); } catch (e) { favourites = before; onError(e.message); }
    showStar();
    renderList();
  }, "star");
  showStar = () => {
    star.disabled = favourites === null;
    const on = !!favourites?.includes(t.id);
    star.textContent = on ? "★ Favourite" : "☆ Favourite";
    star.setAttribute("aria-pressed", String(on));
  };
  showStar();
  return star;
}

function header(t, onError) {
  const group = groupOf(t);
  const note = t.note || limits[t.id];
  const head = el("header", { className: "head" },
    el("button", { type: "button", className: "crumb", textContent: group, onclick: () => browse(group) }),
    el("div", { className: "title" }, el("h1", { textContent: t.name }), starButton(t, onError)),
    el("div", { className: "badges" }, el("span", { className: "badge" + (t.device ? " device" : ""), textContent: t.device ? "Runs on the UC-1" : "Runs in this browser" }),
      ...(note ? [el("span", { className: "note", textContent: note })] : []),
      ...(appLinks[t.group] || []).map(([id, name]) => el("a", { href: "/apps/" + id + "/", target: "_top", className: "badge link", textContent: name + " ↗" }))));
  return head;
}

function render() {
  const t = current();
  const main = $("tool");
  cleanup();
  cleanup = () => {};
  main.textContent = "";
  main.scrollTop = 0;
  showStar = () => {};
  if (!t) return home(main);
  const error = el("p", { className: "err", role: "alert" });
  const given = carried;
  carried = null;
  const fail = (e) => (error.textContent = e?.message || e || "");
  main.append(header(t, fail));

  if (t.render) {
    const body = el("section", { className: "panel" });
    main.append(error, body);
    const done = t.render(body, { open, values: given || {}, fail });
    if (typeof done === "function") cleanup = done;
    return;
  }

  const inputPanel = el("section", { className: "panel" }, el("h2", { textContent: "Input" }));
  const options = el("div", { className: "options" });
  const inputs = t.inputs.map((spec) => {
    const f = field(spec);
    f.id = "in-" + spec.id;
    const wrap = el("div", { className: "field" }, ...labelled(spec.label, f));
    if (spec.label === "Input" && !spec.options) wrap.firstChild.className = "sr";
    (spec.options || spec.line ? options : inputPanel).append(wrap);
    return [spec, f];
  });
  if (options.childElementCount) inputPanel.append(options);

  const output = area({ readOnly: true, id: "out", placeholder: "The result appears here" });
  output.setAttribute("aria-label", "Result");
  const hidden = el("p", { className: "warn", hidden: true });
  const links = el("div", { className: "chips" });
  const picture = el("img", { alt: "Result picture", hidden: true });
  const save = el("a", { textContent: "Download picture", className: "button quiet", hidden: true });
  const copyButton = button("Copy", () => copy(output, copyButton), "primary");
  let latest = 0, values = {};
  const run = async () => {
    const turn = ++latest;
    let result = "", problem = "";
    const now = {};
    outputPanel.classList.add("busy");
    try {
      for (const [spec, f] of inputs) now[spec.id] = await valueOf(spec, f);
      result = String(await t.run(now));
    } catch (e) {
      problem = e.message;
    }
    // A slower earlier answer must not replace a newer one.
    if (turn !== latest) return;
    outputPanel.classList.remove("busy");
    values = now;
    const isImage = /^data:image\/(png|jpeg|webp|svg\+xml);/.test(result);
    picture.hidden = save.hidden = !isImage;
    if (isImage) {
      picture.src = save.href = result;
      save.download = "toolbox." + result.slice(11, result.search(/[;+]/));
    }
    output.hidden = copyButton.hidden = isImage;
    output.value = isImage ? "" : result;
    links.replaceChildren(...(t.links ? t.links(now) : []).map((l) => button(l.text, () => open(l.id, { in: l.input }), "chip")));
    const secret = secretKind(Object.values(now).filter((v) => typeof v === "string").join("\n"));
    hidden.hidden = !secret;
    hidden.textContent = secret ? `This looks like a ${secret}. It cannot be saved here; keep secrets in Key Vault.` : "";
    saveBox.hidden = !!secret || t.secret || t.inputs.some((s) => s.file);
    error.textContent = problem;
    // A secret left on screen is cleared after fifteen quiet minutes.
    clearTimeout(idle);
    if (secret || t.secret) idle = setTimeout(() => current()?.id === t.id && open(t.id, {}), 15 * 60 * 1000);
  };
  for (const [, f] of inputs) f.addEventListener("input", run);

  const name = el("input", { placeholder: "Name", ariaLabel: "Name to save as", autocomplete: "off" });
  const caseName = el("input", { placeholder: "Case (optional)", ariaLabel: "Case", autocomplete: "off" });
  const saved = el("span", { className: "note" });
  const saveBox = el("details", { className: "save" }, el("summary", { textContent: "Save on UC-1" }), el("div", { className: "row" }, name, caseName, button("Save", async () => {
    const data = {};
    for (const [spec, f] of inputs) if (!spec.file) data[spec.id] = f.value;
    if (secretKind(Object.values(data).join("\n"))) return (saved.textContent = "Secrets are not saved.");
    try {
      await api("items", { method: "POST", body: JSON.stringify({ tool: t.id, name: name.value || t.name, case: caseName.value, data }) });
      saved.textContent = "Saved.";
    } catch (e) { saved.textContent = e.message; }
  }, "primary"), saved));
  saveBox.hidden = !!t.secret || t.inputs.some((s) => s.file);

  const send = el("select", { ariaLabel: "Send result to" }, el("option", { value: "", textContent: "Send to…" }),
    ...tools.filter((o) => o.id !== t.id && o.inputs?.some((i) => i.id === "in")).map((o) => el("option", { value: o.id, textContent: o.name })));
  send.onchange = () => {
    if (!send.value || !output.value) return (send.value = "");
    trail.push({ id: t.id, values: Object.fromEntries(inputs.filter(([s]) => !s.file).map(([s, f]) => [s.id, f.value])) });
    open(send.value, { in: output.value });
  };
  const back = button("← Back", () => { const step = trail.pop(); open(step.id, step.values); });
  back.hidden = !trail.length;

  // A page that shows the method, for people who must prove how they got there.
  const workpaper = button("Workpaper ↓", async () => {
    const input = JSON.stringify(values, (k, v) => (v instanceof Blob ? v.name : v), 2);
    const { Sha256 } = await import("./sha256.js");
    const hash = new Sha256().update(new TextEncoder().encode(input)).hex();
    download(t.id + "-workpaper.txt", [`UC-1 Toolbox workpaper`, `Tool: ${t.name} (${t.id})`, `This computer's clock: ${new Date().toISOString()}`,
      `SHA-256 of the inputs: ${hash}`, "", "INPUTS", secretKind(input) ? "(left out: contains a secret)" : input, "", "RESULT", output.value].join("\n"));
  });
  workpaper.title = "Downloads a record of inputs and result to this computer";

  if (t.inputs.length) {
    const actions = el("div", { className: "row" }, button("Clear", () => { trail = []; open(t.id, {}); }), back);
    if (t.random) actions.prepend(button("Run again", run, "primary"));
    inputPanel.append(actions);
  }
  const outputPanel = el("section", { className: "panel output" },
    el("div", { className: "panelhead" }, el("h2", { textContent: "Result" }), el("div", { className: "row" }, copyButton, save, send, workpaper)),
    output, picture, links);
  if (t.random && !t.inputs.length) outputPanel.querySelector(".row").prepend(button("Run again", run));

  const work = el("div", { className: "work" + (t.inputs.length ? "" : " single") }, ...(t.inputs.length ? [inputPanel] : []), outputPanel);
  main.append(error, hidden, work, saveBox);

  if (given) for (const [spec, f] of inputs) if (!spec.file && given[spec.id] !== undefined) f.value = given[spec.id];
  const filled = given && Object.keys(given).length;
  if (filled || t.random || t.auto || !t.inputs.length) run();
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

$("find").onclick = () => openPalette();
$("search").addEventListener("input", () => { picked = 0; results(); });
$("search").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    picked += e.key === "ArrowDown" ? 1 : -1;
    results();
  } else if (e.key === "Enter") {
    e.preventDefault();
    const row = $("results").querySelector('[aria-selected="true"]');
    if (row) { $("palette").close(); open(row.hash.slice(1), null); }
  }
});
$("palette").addEventListener("click", (e) => e.target === $("palette") && $("palette").close());
document.addEventListener("keydown", (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if ((e.key === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing)) {
    e.preventDefault();
    openPalette();
  }
});
window.addEventListener("hashchange", () => {
  const t = current();
  if (t) {
    recents = [t.id, ...recents.filter((r) => r !== t.id)].slice(0, 6);
    put("recents", recents).catch(() => {});
  }
  render();
  renderList();
  $("list").querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
});

renderList();
render();
// A late answer redraws the lists, and the home page only if untouched.
const refreshHome = () => { if (!current() && !$("paste")?.value) render(); };
fetch("favourites").then((r) => (r.ok ? r.json() : null)).then((ids) => { favourites = ids; showStar(); renderList(); refreshHome(); });
fetch("recents").then((r) => (r.ok ? r.json() : [])).then((ids) => { recents = ids; refreshHome(); });

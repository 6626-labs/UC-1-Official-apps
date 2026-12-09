// The workspace: one project open for work. Layout and behaviour follow the
// approved mockups of 2026-12-08 (UI.md section 12 and the Math Desk section).
import * as api from "./api.js";
import { Engine } from "./engine.js";
import { PlotView } from "./plotview.js";
import { el, button, toast, download, pickFiles, size, menu, closeMenu } from "./ui.js";
import { scriptFromMat } from "./matread.js";

const SCRIPT = /^[A-Za-z_][A-Za-z0-9_]*\.m$/;
const encoder = new TextEncoder();
const matNote = (name, m) => `${name}: ${m.count} variable${m.count === 1 ? "" : "s"} in ${m.name}. Run it to create them.${m.skipped.length ? " Not read: " + m.skipped.join("; ") + "." : ""}`;
const PANEL_MIN = 240;
const PANEL_DEFAULT = 300;

const safeName = (name) => name.replace(/[^A-Za-z0-9_.-]/g, "_").replace(/^\.+/, "") || "file";
const scriptName = (name) => {
  let base = name.replace(/\.m$/i, "").replace(/[^A-Za-z0-9_]/g, "_");
  if (!/^[A-Za-z_]/.test(base)) base = "s" + base;
  return base + ".m";
};

export const starter = () => ({ v: 1, files: [{ name: "script.m", text: "% Type here, then press Run (Ctrl+Enter).\nx = linspace(0, 2*pi, 200);\nplot(x, sin(x));\ntitle('sin(x)');\n" }], data: [], open: ["script.m"], active: "script.m" });

export async function workspace(app, id) {
  const project = await api.get(id);
  const settings = await api.settings().catch(() => ({}));
  let content = project.content ? JSON.parse(project.content) : starter();
  content.files ||= []; content.data ||= []; content.open ||= [];
  if (!content.files.length && !content.data.length) Object.assign(content, starter());
  let revision = project.revision;
  let name = project.name;
  const history = Array.isArray(settings.history) ? settings.history.slice(-200) : [];
  let rightWidth = Math.max(PANEL_MIN, Math.min(+settings.rightWidth || PANEL_DEFAULT, innerWidth * 0.6));

  // ---------- state ----------
  const file = (n) => content.files.find((f) => f.name === n);
  const datum = (n) => content.data.find((d) => d.name === n);
  let active = content.files.some((f) => f.name === content.active) || datum(content.active) ? content.active : (content.files[0]?.name || content.data[0]?.name);
  if (!content.open.includes(active)) content.open.push(active);
  let running = false;
  let ready = false;
  let vars = [];
  let selected = "";
  let dirty = false, saving = false, again = false, saveTimer = 0, settingsTimer = 0, thumbTimer = 0;
  let rightTab = "plot";
  let lastScript = file(active) ? active : content.files[0]?.name;
  let gone = false;

  // ---------- engine ----------
  const engine = new Engine({
    onReady: async (m) => {
      ready = true;
      running = false;
      setStatus("Ready", `Engine ready in ${(m.ms / 1000).toFixed(1)} s`, `Engine memory ${Math.round(m.memory / 1048576)} MB`);
      await sendData();
      if (restarted) { print("m", "The engine restarted, so variables were cleared."); restarted = false; }
      vars = []; drawVars();
      buttons();
      input.focus();
    },
    onFailed: (message) => {
      ready = false;
      setStatus("Engine stopped", message, "");
      print("e", "The engine could not start: " + message + ". Reload the page to try again.");
      buttons();
    },
  });
  let restarted = false;

  async function sendData() {
    const files = [];
    for (const d of content.data) {
      try { files.push({ name: d.name, data: new Uint8Array(await (await api.getBlob(id, d.blobs, "application/octet-stream")).arrayBuffer()) }); }
      catch (e) { toast(`${d.name}: ${e.message}`, true); }
    }
    if (files.length) await engine.put(files);
  }

  // ---------- layout ----------
  const nameField = el("input", { className: "name", value: name, maxLength: 200, ariaLabel: "Project name" });
  nameField.onchange = async () => {
    try { name = (await api.update(id, { name: nameField.value })).name; nameField.value = name; } catch (e) { toast(e.message, true); nameField.value = name; }
  };
  nameField.onkeydown = (e) => e.key === "Enter" && nameField.blur();
  const saveState = el("span", { className: "md-save", textContent: "Saved" });
  const menuBar = el("div", { className: "md-menus" });
  const searchBtn = button("Search commands", () => palette(), "quiet");
  searchBtn.title = "Ctrl+K";
  const exportBtn = button("Export", () => menu(exportBtn, exportItems(), { right: true }), "", "export");
  const back = el("a", { className: "button quiet", href: "#", textContent: "‹ Library" });
  const row = el("div", { className: "md-row" }, back, nameField, menuBar, el("span", { className: "sp" }), saveState, searchBtn, exportBtn);

  const side = el("aside", { className: "md-side" });
  const tabs = el("nav", { className: "tabs", ariaLabel: "Open files" });
  const runBtn = button("Run", () => runActive(), "quiet");
  runBtn.title = "Ctrl+Enter";
  const stopBtn = button("Stop", () => stop(), "quiet");
  stopBtn.title = "Ctrl+.";
  const gutter = el("pre", { className: "md-ln", ariaHidden: "true" });
  const ta = el("textarea", { className: "md-ta", spellcheck: false, wrap: "off", ariaLabel: "Script editor", autocapitalize: "off", autocomplete: "off" });
  const topPane = el("div", { className: "md-pane top" }, el("div", { className: "md-head" }, tabs, el("div", { className: "r" }, runBtn, stopBtn)), el("div", { className: "md-code" }, gutter, ta));
  const out = el("div", { className: "md-out", role: "log", tabIndex: 0, ariaLabel: "Command window" });
  const input = el("input", { type: "text", spellcheck: false, autocomplete: "off", autocapitalize: "off", ariaLabel: "Command", placeholder: "Type a command and press Enter" });
  const botPane = el("div", { className: "md-pane bot" }, el("div", { className: "md-head", style: "padding-bottom:8px" }, el("span", { className: "label", style: "padding:0", textContent: "Command window" })), out, el("div", { className: "md-in" }, el("span", { className: "p", textContent: ">>" }), input));
  const mid = el("section", { className: "md-mid" }, topPane, botPane);

  const rTabs = el("nav", { className: "tabs" });
  const rBody = el("div", { className: "md-rbody" });
  const grip = el("div", { className: "md-grip", role: "separator", ariaOrientation: "vertical", ariaLabel: "Resize right panel", tabIndex: 0, title: "Drag to resize. Double-click to reset." });
  const right = el("aside", { className: "md-rp" }, grip, el("div", { className: "md-head" }, rTabs), rBody);
  const ws = el("div", { className: "md-ws" }, side, mid, right);
  ws.style.setProperty("--rp", rightWidth + "px");
  const sLeft = el("span"), sMid = el("span"), sMem = el("span"), sPos = el("span", { className: "end", textContent: "Line 1, column 1" });
  const root = el("div", { className: "md" }, row, ws, el("div", { className: "md-status" }, sLeft, sMid, sMem, sPos));
  app.replaceChildren(root);

  const setStatus = (a, b, c) => { sLeft.textContent = a; sMid.textContent = b ?? ""; sMem.textContent = c ?? ""; };
  setStatus("Loading the engine…", "", "");

  // plot panel parts
  const plotBox = el("div", { className: "md-plotbox" });
  const plot = new PlotView(plotBox);
  let zoomBtn;
  const plotBtns = el("div", { className: "md-plotbtns" },
    zoomBtn = button("Zoom", () => { zoomBtn.classList.toggle("on"); plot.setZoom(zoomBtn.classList.contains("on")); if (!zoomBtn.classList.contains("on")) plot.reset(); }, "quiet"),
    button("PNG", () => exportPlot("png"), "quiet", "export"),
    button("SVG", () => exportPlot("svg"), "quiet", "export"));
  zoomBtn.title = "Drag a box to zoom, double-click to reset. Drag to turn a surface.";
  const varsBox = el("div");
  const inspBox = el("div");

  // ---------- output ----------
  function print(kind, textValue) {
    const line = el("div", { className: kind === "p" ? "" : kind }, textValue);
    out.append(line);
    while (out.childNodes.length > 2000) out.firstChild.remove();
    out.scrollTop = out.scrollHeight;
  }
  function prompt(code) {
    const line = el("div", {}, el("span", { className: "p", textContent: ">> " }), code);
    out.append(line);
  }
  function printResult(items) {
    let last = "m";
    for (const { t, err } of items) {
      let kind = "";
      if (err) {
        if (/^error:/.test(t)) kind = last = "e";
        else if (/^warning:/.test(t)) kind = last = "w";
        else kind = /^\s/.test(t) || t === "" ? last : "e";
      }
      print(kind, t === "" ? " " : t);
    }
  }

  // ---------- files, tabs, editor ----------
  function drawSide() {
    const scripts = content.files.map((f) => f.name).sort();
    const data = content.data.map((d) => d.name).sort();
    const link = (n, small = "") => {
      const a = el("a", { className: n === active ? "on" : "", tabIndex: 0, onclick: () => openFile(n), onkeydown: (e) => e.key === "Enter" && openFile(n) }, el("span", { textContent: n }), small ? el("small", { textContent: small }) : null);
      return a;
    };
    side.replaceChildren(
      el("h2", { textContent: "Scripts" }), ...(scripts.length ? scripts.map((n) => link(n)) : [el("p", { className: "none", textContent: "None" })]),
      el("h2", { textContent: "Data" }), ...(data.length ? data.map((n) => link(n, size(datum(n).size))) : [el("p", { className: "none", textContent: "None" })]));
  }
  function drawTabs() {
    content.open = content.open.filter((n) => file(n) || datum(n));
    if (!content.open.includes(active) && active) content.open.push(active);
    tabs.replaceChildren(...content.open.map((n) => el("a", { className: n === active ? "on" : "", tabIndex: 0, textContent: n, onclick: () => openFile(n), onkeydown: (e) => e.key === "Enter" && openFile(n) })));
  }
  function lineNumbers() {
    const n = ta.value.split("\n").length;
    gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join("\n");
  }
  async function showActive() {
    const f = file(active);
    ta.readOnly = !f;
    if (f) { ta.value = f.text; ta.ariaLabel = "Script " + active; }
    else if (datum(active)) {
      ta.value = "Reading…";
      const data = await engine.read(active).catch(() => null);
      if (!data) { const blob = await api.getBlob(id, datum(active).blobs, "").then((b) => b.arrayBuffer()).catch(() => null); ta.value = blob ? preview(new Uint8Array(blob)) : "This file could not be read."; }
      else ta.value = preview(data);
    } else ta.value = "";
    lineNumbers();
    runBtn.disabled = !ready || running || !content.files.length;
  }
  const preview = (bytes) => {
    if (bytes.subarray(0, 4000).includes(0)) return `Binary file, ${size(bytes.length)}. Open it with load or fread.`;
    const text = new TextDecoder().decode(bytes.subarray(0, 200 * 1024));
    return bytes.length > 200 * 1024 ? text + `\n… (first 200 KB of ${size(bytes.length)})` : text;
  };
  function openFile(n) {
    if (!file(n) && !datum(n)) return;
    active = content.active = n;
    if (file(n)) lastScript = n;
    if (!content.open.includes(n)) content.open.push(n);
    drawSide(); drawTabs(); showActive(); touch(false);
  }
  ta.oninput = () => {
    const f = file(active);
    if (!f) return;
    f.text = ta.value;
    lineNumbers();
    touch();
  };
  ta.onscroll = () => { gutter.scrollTop = ta.scrollTop; };
  const where = () => {
    const before = ta.value.slice(0, ta.selectionStart).split("\n");
    sPos.textContent = `Line ${before.length}, column ${before[before.length - 1].length + 1}`;
  };
  ta.onkeyup = ta.onclick = where;
  ta.onkeydown = (e) => {
    if (e.key === "Tab" && !e.shiftKey && !ta.readOnly) {
      e.preventDefault();
      document.execCommand("insertText", false, "  ");
    }
  };

  // ---------- saving ----------
  function touch(content_ = true) {
    if (content_) { dirty = true; saveState.textContent = "Unsaved"; saveState.className = "md-save"; }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => save(), 1200);
  }
  async function save(label) {
    clearTimeout(saveTimer);
    if (saving) { again = true; return; }
    saving = true;
    try {
      const blobs = [...new Set(content.data.flatMap((d) => d.blobs))];
      const change = { content: JSON.stringify(content), revision, blobs };
      if (label) change.version = label;
      const p = await api.update(id, change);
      revision = p.revision;
      dirty = false;
      saveState.textContent = "Saved";
      saveState.className = "md-save";
    } catch (e) {
      saveState.textContent = e.status === 409 ? "Changed elsewhere" : "Not saved";
      saveState.className = "md-save bad";
      toast(e.message, true);
    } finally {
      saving = false;
      if (again) { again = false; save(); }
    }
  }
  function saveSettings() {
    clearTimeout(settingsTimer);
    settingsTimer = setTimeout(() => api.putSettings({ rightWidth, history: history.slice(-200) }).catch(() => {}), 800);
  }

  // ---------- running ----------
  function buttons() {
    runBtn.disabled = !ready || running || !content.files.length;
    stopBtn.disabled = !running;
    input.disabled = !ready || running;
  }
  async function persistData(files) {
    for (const f of files) {
      const parts = await api.putBlob(id, new Blob([f.data]));
      const entry = datum(f.name);
      if (entry) { entry.blobs = parts; entry.size = f.data.length; }
      else content.data.push({ name: f.name, size: f.data.length, blobs: parts });
    }
    if (files.length) { drawSide(); touch(); }
  }
  async function exec(code, echo) {
    if (!ready || running) return null;
    running = true;
    buttons();
    setStatus("Running…", "", sMem.textContent);
    if (echo) prompt(echo);
    await engine.put(content.files.map((f) => ({ name: f.name, data: encoder.encode(f.text) })));
    const res = await engine.run(code);
    if (gone) return res;
    if (res.stopped) {
      running = false;
      ready = false;
      restarted = true;
      print("m", "Stopped.");
      setStatus("Restarting the engine…", "", "");
      buttons();
      return res;
    }
    running = false;
    printResult(res.text);
    if (!res.ok && !res.text.some((l) => l.err) && res.error) print("e", "error: " + res.error);
    if (res.vars) { vars = res.vars; if (!vars.some((v) => v.name === selected)) selected = ""; drawVars(); }
    if (res.fig) { plot.set(res.fig); showRight("plot"); scheduleThumb(); }
    if (res.files.length) await persistData(res.files);
    setStatus("Ready", `${res.ok ? "Last run" : "Last run failed after"} ${res.ms} ms`, sMem.textContent);
    buttons();
    return res;
  }
  const runActive = () => {
    const f = file(active) || file(lastScript) || content.files[0];
    if (!f) return toast("Add a script to run it. File, New script.", true);
    if (!SCRIPT.test(f.name)) return toast("Script names use letters, digits and _, for example my_script.m", true);
    const sel = file(active) ? ta.value.slice(ta.selectionStart, ta.selectionEnd) : "";
    if (sel.trim()) return exec(sel, sel.split("\n")[0] + (sel.includes("\n") ? " …" : ""));
    return exec(`source("/work/${f.name}");`, `source ${f.name}`);
  };
  function stop() {
    if (!running) return;
    engine.restart();
  }
  const runCommand = async (code) => {
    code = code.trim();
    if (!code) return;
    if (history[history.length - 1] !== code) { history.push(code); drawRight(); saveSettings(); }
    historyAt = history.length;
    input.value = "";
    await exec(code, code);
    input.focus();
  };
  let historyAt = history.length;
  input.onkeydown = (e) => {
    if (e.key === "Enter") runCommand(input.value);
    else if (e.key === "ArrowUp") { e.preventDefault(); if (historyAt > 0) input.value = history[--historyAt]; }
    else if (e.key === "ArrowDown") { e.preventDefault(); input.value = historyAt < history.length - 1 ? history[++historyAt] : (historyAt = history.length, ""); }
  };

  // ---------- right panel ----------
  function showRight(tab) { rightTab = tab; drawRight(); }
  function drawVars() {
    const rows = vars.map((v) => {
      const tr = el("tr", { className: v.name === selected ? "on" : "", title: v.preview, tabIndex: 0 },
        el("td", { textContent: v.name }), el("td", { textContent: v.dims.join("×") }), el("td", { textContent: v.cls }));
      tr.onclick = () => inspect(v.name);
      tr.onkeydown = (e) => e.key === "Enter" && inspect(v.name);
      return tr;
    });
    varsBox.replaceChildren(el("h3", { textContent: "Variables" }),
      vars.length ? el("table", { className: "md-vars" }, el("thead", {}, el("tr", {}, el("th", { textContent: "Name" }), el("th", { textContent: "Size" }), el("th", { textContent: "Class" }))), el("tbody", {}, ...rows))
        : el("p", { className: "md-muted", textContent: "No variables yet." }));
    if (!selected) inspBox.replaceChildren();
  }
  async function inspect(n) {
    selected = n;
    drawVars();
    if (!ready || running) return;
    const res = await engine.run(`__mdinspect__("${n}");`, true);
    if (selected !== n) return;
    inspBox.replaceChildren(el("h3", { textContent: "Value of " + n }), el("pre", { className: "md-insp", textContent: res.text.map((l) => l.t).join("\n") || res.error }));
  }
  function drawRight() {
    const t = (key, label) => el("a", { className: rightTab === key ? "on" : "", tabIndex: 0, textContent: label, onclick: () => showRight(key), onkeydown: (e) => e.key === "Enter" && showRight(key) });
    rTabs.replaceChildren(t("plot", "Plot"), t("history", "History"));
    if (rightTab === "plot") {
      rBody.replaceChildren(plotBox, plotBtns, varsBox, inspBox);
      plot.draw();
    } else {
      rBody.replaceChildren(el("div", { className: "md-hist" }, ...(history.length
        ? history.slice().reverse().map((c) => el("a", { textContent: c, title: c, tabIndex: 0, onclick: () => { input.value = c; input.focus(); }, onkeydown: (e) => e.key === "Enter" && (input.value = c) }))
        : [el("p", { className: "md-muted", textContent: "Commands you run appear here." })])));
    }
  }

  // resizing
  const setWidth = (px, keep = true) => {
    rightWidth = Math.round(Math.max(PANEL_MIN, Math.min(px, innerWidth * 0.6)));
    ws.style.setProperty("--rp", rightWidth + "px");
    grip.ariaValueNow = rightWidth;
    if (keep) saveSettings();
  };
  grip.onpointerdown = (e) => {
    grip.setPointerCapture(e.pointerId);
    const startX = e.clientX, startW = rightWidth;
    grip.onpointermove = (m) => setWidth(startW + (startX - m.clientX), false);
    grip.onpointerup = () => { grip.onpointermove = grip.onpointerup = null; saveSettings(); };
  };
  grip.ondblclick = () => setWidth(PANEL_DEFAULT);
  grip.onkeydown = (e) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); setWidth(rightWidth + 16); }
    else if (e.key === "ArrowRight") { e.preventDefault(); setWidth(rightWidth - 16); }
  };

  // ---------- thumbnail ----------
  function scheduleThumb() {
    clearTimeout(thumbTimer);
    thumbTimer = setTimeout(() => {
      const t = plot.thumb();
      if (t && t.length < 150000) api.update(id, { thumb: t }).catch(() => {});
    }, 2500);
  }

  // ---------- commands, menus ----------
  function newScript() {
    let n = 1;
    while (file(`script${n}.m`)) n++;
    const f = { name: `script${n}.m`, text: "" };
    content.files.push(f);
    openFile(f.name);
    ta.focus();
  }
  async function importFiles() {
    const picked = await pickFiles(".m,.csv,.txt,.dat,.tsv,.json,.mat,text/*");
    for (const f of picked) {
      if (f.size > 8 * 1024 * 1024) { toast(`${f.name} is larger than 8 MB`, true); continue; }
      if (/\.m$/i.test(f.name)) {
        const n = scriptName(f.name);
        const text = await f.text();
        const have = file(n);
        if (have) have.text = text; else content.files.push({ name: n, text });
        openFile(n);
      } else {
        const n = safeName(f.name);
        const parts = await api.putBlob(id, f);
        const entry = datum(n);
        if (entry) { entry.blobs = parts; entry.size = f.size; } else content.data.push({ name: n, size: f.size, blobs: parts });
        await engine.put([{ name: n, data: new Uint8Array(await f.arrayBuffer()) }]);
        openFile(n);
        const mat = await scriptFromMat(f).catch(() => null);
        if (mat) {
          const have = file(mat.name);
          if (have) have.text = mat.text; else content.files.push({ name: mat.name, text: mat.text });
          openFile(mat.name);
          toast(matNote(f.name, mat));
        }
      }
    }
    drawSide(); touch();
    if (picked.length) toast(picked.length === 1 ? `Added ${picked[0].name}` : `Added ${picked.length} files`);
  }
  function renameActive() {
    const f = file(active);
    if (!f) return toast("Only scripts can be renamed here.", true);
    const field = el("input", { className: "rename", value: f.name, ariaLabel: "New file name" });
    const tab = [...tabs.children].find((t) => t.textContent === f.name);
    tab.replaceChildren(field);
    field.focus();
    field.select();
    const done = (apply) => {
      if (apply) {
        const n = scriptName(field.value);
        if (n !== f.name && file(n)) toast(`${n} already exists`, true);
        else if (n !== f.name) { content.open = content.open.map((o) => (o === f.name ? n : o)); f.name = n; active = content.active = n; touch(); }
      }
      drawSide(); drawTabs();
    };
    field.onkeydown = (e) => { if (e.key === "Enter") done(true); else if (e.key === "Escape") done(false); };
    field.onblur = () => done(true);
  }
  let armed = false;
  function deleteActive(item) {
    const f = file(active), d = datum(active);
    if (!f && !d) return;
    if (!armed) {
      armed = true;
      item.firstChild.textContent = "Click again to delete " + active;
      setTimeout(() => (armed = false), 4000);
      return;
    }
    armed = false;
    closeMenu();
    content.files = content.files.filter((x) => x !== f);
    content.data = content.data.filter((x) => x !== d);
    content.open = content.open.filter((o) => o !== active);
    active = content.active = content.open[0] || content.files[0]?.name || content.data[0]?.name || "";
    drawSide(); drawTabs(); showActive(); touch();
  }
  function closeTab() {
    content.open = content.open.filter((o) => o !== active);
    active = content.active = content.open[content.open.length - 1] || "";
    drawTabs(); showActive(); drawSide(); touch(false);
  }
  async function saveVersion() {
    const label = "Saved " + new Date().toLocaleString();
    await save(label);
    toast("Version saved. The last 20 are kept.");
  }
  async function restoreMenu(anchor) {
    const list = await api.versions(id);
    if (!list.length) return toast("No saved versions yet. Use File, Save version.");
    menu(anchor, [{ head: "Restore a version" }, ...list.map((v) => ({
      label: `${v.label}`, onclick: async () => {
        const full = await api.version(id, v.n);
        await api.update(id, { content: full.content, revision, blobs: full.blobs || [] });
        gone = true; location.reload();
      },
    }))]);
  }
  async function exportPlot(kind) {
    if (plot.empty) return toast("Nothing is plotted yet. Run plot(1:10) first.", true);
    if (kind === "png") download(name + ".png", await plot.png(), "image/png");
    else download(name + ".svg", plot.markup().svg, "image/svg+xml");
  }
  async function exportVariable() {
    if (!selected) return toast("Click a variable in the list first.", true);
    const res = await engine.run(`csvwrite("/work/__export.csv", ${selected});`, true);
    if (!res.ok) return toast(res.error || "That variable cannot be written as CSV.", true);
    const data = await engine.read("__export.csv");
    download(selected + ".csv", data, "text/csv");
  }
  const exportItems = () => [
    { label: "Plot as PNG", onclick: () => exportPlot("png") },
    { label: "Plot as SVG", onclick: () => exportPlot("svg") },
    { sep: true },
    { label: "Current script (.m)", off: !file(active), onclick: () => download(active, file(active).text, "text/plain") },
    { label: "Selected variable as CSV", onclick: exportVariable },
  ];
  const commands = () => [
    { group: "File", label: "New script", run: newScript },
    { group: "File", label: "Import files…", run: importFiles },
    { group: "File", label: "Rename script…", run: renameActive },
    { group: "File", label: "Close tab", run: closeTab },
    { group: "File", label: "Save version", run: saveVersion },
    { group: "Edit", label: "Undo", kbd: "Ctrl+Z", run: () => { ta.focus(); document.execCommand("undo"); } },
    { group: "Edit", label: "Redo", kbd: "Ctrl+Shift+Z", run: () => { ta.focus(); document.execCommand("redo"); } },
    { group: "Edit", label: "Clear command window", run: () => out.replaceChildren() },
    { group: "Edit", label: "Clear variables", run: () => exec("clear all;", "clear all") },
    { group: "Run", label: "Run script", kbd: "Ctrl+Enter", run: runActive },
    { group: "Run", label: "Stop", kbd: "Ctrl+.", run: stop },
    { group: "View", label: "Reset panel width", run: () => setWidth(PANEL_DEFAULT) },
    { group: "View", label: "Reset plot view", run: () => plot.reset() },
    { group: "View", label: "Show history", run: () => showRight("history") },
    { group: "View", label: "Show plot", run: () => showRight("plot") },
    { group: "Export", label: "Plot as PNG", run: () => exportPlot("png") },
    { group: "Export", label: "Plot as SVG", run: () => exportPlot("svg") },
    { group: "Export", label: "Selected variable as CSV", run: exportVariable },
  ];
  function palette() {
    const field = el("input", { type: "search", placeholder: "Search commands", ariaLabel: "Search commands" });
    let box;
    const draw = () => {
      const q = field.value.toLowerCase();
      const items = commands().filter((c) => (c.group + " " + c.label).toLowerCase().includes(q))
        .map((c) => ({ label: `${c.group}: ${c.label}`, kbd: c.kbd, onclick: c.run }));
      box?.remove();
      box = menu(searchBtn, items.length ? items : [{ label: "No command matches.", off: true }], { right: true, extra: field });
      field.focus();
    };
    field.oninput = draw;
    field.onkeydown = (e) => { if (e.key === "Enter") box.querySelector("button.item:not(.off)")?.click(); };
    draw();
  }
  const menuDefs = {
    File: (a) => [
      { label: "New script", onclick: newScript },
      { label: "Import files…", onclick: importFiles },
      { sep: true },
      { label: "Rename script…", off: !file(active), onclick: renameActive },
      { label: "Close tab", off: !active, onclick: closeTab },
      { label: "Delete file", keepOpen: true, off: !active, onclick: deleteActive },
      { sep: true },
      { label: "Save version", onclick: saveVersion },
      { label: "Restore version…", onclick: () => setTimeout(() => restoreMenu(a)) },
    ],
    Edit: () => [
      { label: "Undo", kbd: "Ctrl+Z", onclick: () => { ta.focus(); document.execCommand("undo"); } },
      { label: "Redo", kbd: "Ctrl+Shift+Z", onclick: () => { ta.focus(); document.execCommand("redo"); } },
      { sep: true },
      { label: "Clear command window", onclick: () => out.replaceChildren() },
      { label: "Clear variables", onclick: () => exec("clear all;", "clear all") },
    ],
    View: () => [
      { label: "Reset panel width", onclick: () => setWidth(PANEL_DEFAULT) },
      { label: "Reset plot view", onclick: () => plot.reset() },
    ],
    Help: () => [
      { head: "Shortcuts" },
      { label: "Run script or selection", kbd: "Ctrl+Enter", off: true },
      { label: "Stop", kbd: "Ctrl+.", off: true },
      { label: "Search commands", kbd: "Ctrl+K", off: true },
      { label: "Previous command", kbd: "Up", off: true },
      { sep: true },
      { head: "Engine" },
      { label: "GNU Octave 7.2, GPL", off: true },
    ],
  };
  for (const [label, items] of Object.entries(menuDefs)) {
    const b = button(label, () => menu(b, items(b)), "");
    menuBar.append(b);
  }

  const onKey = (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === "Enter") { e.preventDefault(); runActive(); }
    else if (mod && e.key === ".") { e.preventDefault(); stop(); }
    else if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); palette(); }
  };
  document.addEventListener("keydown", onKey);

  // ---------- go ----------
  drawSide(); drawTabs(); drawVars(); drawRight(); buttons();
  await showActive();
  const route = (e) => { if (location.hash === "") gone = true; };
  addEventListener("hashchange", route);

  return async () => {
    gone = true;
    document.removeEventListener("keydown", onKey);
    removeEventListener("hashchange", route);
    closeMenu();
    clearTimeout(saveTimer); clearTimeout(thumbTimer);
    engine.close();
    if (dirty) { saving = false; await save(); }
    clearTimeout(settingsTimer);
    await api.putSettings({ rightWidth, history: history.slice(-200) }).catch(() => {});
  };
}

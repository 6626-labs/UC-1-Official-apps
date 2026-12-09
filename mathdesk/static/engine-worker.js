// The Octave engine, in a worker so the page never freezes and Stop always
// works (the page ends the worker). The engine has no network access: this
// page's policy only lets it load files from this app.
/* global OCTAVE, importScripts */
const BASE = "vendor/octave/";
let Module = null;
let lines = [];
let marks = [];
let known = new Map(); // /work files already seen: name -> "size:mtime"

const gunzip = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error("could not load " + url);
  return new Response(res.body.pipeThrough(new DecompressionStream("gzip")));
};

function fileList() {
  const out = [];
  for (const name of Module.FS.readdir("/work")) {
    if (name === "." || name === "..") continue;
    const st = Module.FS.stat("/work/" + name);
    if (Module.FS.isFile(st.mode)) out.push([name, st.size + ":" + +st.mtime]);
  }
  return out;
}

function changedData() {
  const out = [];
  for (const [name, stamp] of fileList()) {
    if (known.get(name) === stamp) continue;
    known.set(name, stamp);
    if (name.endsWith(".m") || name.startsWith("__")) continue;
    const data = Module.FS.readFile("/work/" + name);
    if (data.length <= 4 << 20) out.push({ name, data });
  }
  return out;
}

async function start() {
  const t0 = performance.now();
  const wasm = await (await gunzip(BASE + "octave.wasm.gz")).arrayBuffer();
  const bundle = await (await gunzip(BASE + "mfiles.json.gz")).json();
  Module = {
    wasmBinary: wasm,
    locateFile: (f) => BASE + f,
    print: (t) => lines.push([t, false]),
    printErr: (t) => lines.push([t, true]),
    noExitRuntime: true,
  };
  importScripts(BASE + "octave.js");
  OCTAVE(Module);
  await Module.ready;
  const FS = Module.FS;
  for (const [path, text] of Object.entries(bundle)) {
    const full = "/usr/src/octave/m/" + path;
    try { FS.stat(full); continue; } catch { /* not there yet */ }
    FS.mkdirTree(full.slice(0, full.lastIndexOf("/")));
    FS.writeFile(full, text);
  }
  FS.mkdirTree("/work");
  Module.execute_interp();
  Module.eval_string("addpath(genpath('/usr/src/octave/m')); addpath('/usr/src/octave/m/mathdesk'); cd /work;");
  for (const n of ["fminbnd", "fminsearch", "fminunc", "fsolve", "fzero", "lsqnonneg", "pqpnonneg", "qp"]) Module.eval_string(`[~] = __all_opts__("${n}");`);
  Module.eval_string("page_screen_output(false); more off; format short; clear ans;");
  lines = [];
  known = new Map(fileList());
  postMessage({ type: "ready", ms: Math.round(performance.now() - t0), memory: Module.HEAP8.length });
}

// Splits what the engine printed into text for the command window and the
// machine lines (variables, figure) that start with the control character.
function take() {
  const out = { text: [], vars: [], fig: null };
  for (const [t, err] of lines) {
    if (t.startsWith("\u0001VAR\t")) {
      const [, name, dims, cls, preview] = t.split("\t");
      out.vars.push({ name, dims: dims.split(",").map(Number), cls, preview: preview || "" });
    } else if (t.startsWith("\u0001FIG\t")) {
      try { out.fig = JSON.parse(t.slice(5)); } catch { /* a broken figure line is dropped */ }
    } else {
      out.text.push({ t, err });
    }
  }
  lines = [];
  return out;
}

const queue = [];
let busy = false;
async function pump() {
  if (busy) return;
  busy = true;
  await booted;
  while (queue.length) { const m = queue.shift(); if (Module) await handle(m); }
  busy = false;
}

async function handle(m) {
  if (m.type === "put") {
    for (const f of m.files) {
      Module.FS.writeFile("/work/" + f.name, f.data);
      known.set(f.name, (() => { const st = Module.FS.stat("/work/" + f.name); return st.size + ":" + +st.mtime; })());
    }
    postMessage({ type: "put", id: m.id });
  } else if (m.type === "read") {
    let data = null;
    try { data = Module.FS.readFile("/work/" + m.name); } catch { /* missing */ }
    postMessage({ type: "read", id: m.id, data });
  } else if (m.type === "run") {
    lines = [];
    const t = performance.now();
    const status = Module.eval_string(m.code);
    let error = "";
    if (status !== 0) { try { error = Module.last_error_message(); } catch { /* none */ } }
    const shown = take();
    let vars = null, fig = shown.fig;
    if (!m.quiet) {
      Module.eval_string("__mdvars__();");
      vars = take().vars;
    }
    postMessage({ type: "done", id: m.id, ok: status === 0, error, ms: Math.round(performance.now() - t), text: shown.text, vars, fig, files: m.quiet ? [] : changedData() });
  }
}

onmessage = (e) => {
  queue.push(e.data);
  pump();
};
const booted = start().catch((e) => postMessage({ type: "failed", message: String((e && e.message) || e) }));

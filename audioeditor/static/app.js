// The library, and opening a project in the editor.
import * as api from "./api.js";
import * as io from "./io.js";
import { el, button, toast, labelled, size } from "./ui.js";
import { editor } from "./editor.js";
import { dialog } from "./dialog.js";
import { TARGETS } from "./loudness.js";

const app = document.getElementById("app");
let leave = null;
let currentFolder = "";
const ACCEPT = "audio/*,video/mp4,video/webm,video/quicktime,.wav,.wave,.bwf,.aif,.aiff,.aifc,.flac,.ogg,.oga,.opus,.mp3,.m4a,.aac,.mp4,.webm,.mov";

const TEMPLATES = [
  { name: "Blank", rate: 48000, channels: 2, seconds: 0 },
  { name: "Podcast", rate: 48000, channels: 2, seconds: 0, target: 2, markers: ["Intro", "Main", "Outro"] },
  { name: "Interview", rate: 48000, channels: 1, seconds: 0, target: 3, markers: ["Question 1"] },
  { name: "Radio spot (30 s)", rate: 48000, channels: 2, seconds: 30, target: 0 },
  { name: "Mastering", rate: 44100, channels: 2, seconds: 0, target: 4 },
];

const guard = async (fn) => {
  try { await fn(); } catch (e) { toast(e.message, true); }
};

async function importFiles(files) {
  files = [...files].filter(Boolean);
  if (!files.length) return;
  let last = null;
  for (const [i, f] of files.entries()) {
    toast(files.length > 1 ? `Importing ${i + 1} of ${files.length}: ${f.name}…` : `Importing ${f.name}…`);
    try { last = await io.importFile(f, { folder: currentFolder }); }
    catch (e) { toast(`${f.name}: ${e.message}`, true); }
  }
  if (files.length === 1 && last) location.hash = last;
  else route();
}

function pickFiles() {
  const input = el("input", { type: "file", accept: ACCEPT, multiple: true });
  input.onchange = () => importFiles(input.files);
  input.click();
}

function blank() {
  const name = el("input", { value: "Untitled", maxLength: 200 });
  const tpl = el("select", {}, ...TEMPLATES.map((t, i) => el("option", { value: i, textContent: t.name })));
  const rate = el("select", {}, ...[8000, 16000, 22050, 32000, 44100, 48000, 88200, 96000, 192000].map((r) => el("option", { value: r, textContent: r + " Hz" })));
  const ch = el("select", {}, el("option", { value: 1, textContent: "Mono" }), el("option", { value: 2, textContent: "Stereo" }));
  const secs = el("input", { type: "number", min: 0, max: 36000, step: "any", value: 0 });
  const note = el("p", { className: "hint" });
  const apply = () => {
    const t = TEMPLATES[tpl.value];
    rate.value = t.rate; ch.value = t.channels; secs.value = t.seconds;
    note.textContent = t.target != null ? `Loudness target: ${TARGETS[t.target].name}, ${TARGETS[t.target].lufs} LUFS.` : "";
  };
  tpl.onchange = apply; apply();
  dialog("New file", [labelled("Name", name), labelled("Template", tpl), labelled("Sample rate", rate), labelled("Channels", ch), labelled("Start with silence (seconds)", secs), note,
    el("p", { className: "hint", textContent: "Generate tones or noise, paste, or append files into it. Recording needs HTTPS on the UC-1." })], "Create", async () => {
    const t = TEMPLATES[tpl.value];
    location.hash = await io.blankProject(name.value.trim() || "Untitled", +rate.value, +ch.value, +secs.value || 0, currentFolder, t.name === "Blank" ? null : t);
  });
}

function raw() {
  const file = el("input", { type: "file" });
  const rate = el("input", { type: "number", value: 48000, min: 1000, max: 384000 });
  const ch = el("select", {}, ...[1, 2, 3, 4, 5, 6, 8].map((n) => el("option", { value: n, textContent: n === 1 ? "1 (mono)" : n === 2 ? "2 (stereo)" : String(n) })));
  ch.value = 2;
  const enc = el("select", {}, ...[["s16", "16-bit signed"], ["s24", "24-bit signed"], ["s32", "32-bit signed"], ["f32", "32-bit float"], ["f64", "64-bit float"], ["u8", "8-bit unsigned"], ["s8", "8-bit signed"]].map(([v, t]) => el("option", { value: v, textContent: t })));
  const endian = el("select", {}, el("option", { value: "le", textContent: "Little-endian (Intel, ARM)" }), el("option", { value: "be", textContent: "Big-endian" }));
  const offset = el("input", { type: "number", value: 0, min: 0 });
  dialog("Import raw audio", [labelled("File", file), labelled("Sample rate (Hz)", rate), labelled("Channels", ch), labelled("Encoding", enc), labelled("Byte order", endian), labelled("Skip bytes at the start", offset)], "Import", async () => {
    const f = file.files[0];
    if (!f) throw new Error("Choose a file");
    toast(`Importing ${f.name}…`);
    location.hash = await io.importFile(f, { folder: currentFolder, raw: { rate: +rate.value, channels: +ch.value, enc: enc.value, little: endian.value === "le", offset: +offset.value || 0 } });
  });
}

async function library() {
  const docs = await api.list();
  const search = el("input", { type: "search", placeholder: "Search files", ariaLabel: "Search files" });
  const grid = el("div", { className: "projects" });
  const tabs = el("div", { className: "tabs" });
  const folderBar = el("div", { className: "folders" });
  let trash = false;
  const act = (fn) => guard(fn).then(route);
  const move = (d) => {
    const name = el("input", { value: d.folder || "", maxLength: 100, placeholder: "Leave empty for none" });
    dialog("Move to folder", [labelled("Folder name", name)], "Move", async () => { await api.update(d.id, { folder: name.value }); route(); });
  };
  const rename = (d) => {
    const name = el("input", { value: d.name, maxLength: 200 });
    dialog("Rename", [labelled("Name", name)], "Rename", async () => { await api.update(d.id, { name: name.value }); route(); });
  };
  const draw = () => {
    const q = search.value.toLowerCase();
    const folders = [...new Set(docs.filter((d) => !d.trashed && d.folder).map((d) => d.folder))].sort();
    if (!folders.includes(currentFolder)) currentFolder = "";
    folderBar.replaceChildren(...(folders.length && !trash ? [["", "All"], ...folders.map((f) => [f, f])].map(([f, label]) => button(label, () => { currentFolder = f; draw(); }, f === currentFolder ? "on" : "")) : []));
    const shown = docs.filter((d) => !!d.trashed === trash && d.name.toLowerCase().includes(q) && (trash || !currentFolder || d.folder === currentFolder));
    const tab = (label, on, value) => button(label, () => { trash = value; draw(); }, on ? "on" : "");
    tabs.replaceChildren(tab(`Files ${docs.filter((d) => !d.trashed).length}`, !trash, false), tab(`Recently deleted ${docs.filter((d) => d.trashed).length}`, trash, true));
    grid.replaceChildren(...shown.map((d) => {
      let armed = false;
      const forever = button("Delete forever", () => {
        if (!armed) { armed = true; forever.textContent = "Click again to delete"; return; }
        act(() => api.remove(d.id));
      });
      const picture = el("button", { type: "button", className: "thumb", ariaLabel: "Open " + d.name, onclick: () => !trash && (location.hash = d.id) });
      if (d.thumb) picture.append(el("img", { src: d.thumb, alt: "" }));
      else picture.append(el("span", { className: "nothumb", textContent: "Empty" }));
      return el("article", {}, picture,
        el("strong", { textContent: d.name }), el("small", { textContent: (d.folder ? d.folder + " · " : "") + new Date(d.updated).toLocaleString() }),
        el("div", { className: "row" }, ...(trash
          ? [button("Restore", () => act(() => api.update(d.id, { trashed: false }))), forever]
          : [button("Rename", () => rename(d)), button("Folder", () => move(d)), button("Delete", () => act(() => api.update(d.id, { trashed: true })))])));
    }));
    if (!shown.length) grid.append(el("p", { className: "empty", textContent: trash ? "Nothing here." : q ? "No file matches." : "No audio yet. Open a file, start a blank one, or drop files here." }));
  };
  search.oninput = draw;

  app.replaceChildren(el("div", { className: "library" },
    el("header", {}, el("h1", {}, "Audio Editor", el("i", { className: "led" })),
      el("p", { textContent: "Cut, clean, measure and master audio. Files and originals stay on the UC-1, the work happens in this browser, no internet and no AI." })),
    el("div", { className: "actions" },
      button("Open audio files", pickFiles, "primary"),
      button("New file", blank),
      button("Import raw audio", raw),
      el("span", { className: "hint", textContent: "WAV, AIFF, FLAC, MP3, Ogg, Opus, M4A, and the sound from MP4 or WebM video" }),
      search),
    tabs, folderBar, grid));
  draw();
}

async function route() {
  if (leave) {
    const close = leave;
    leave = null;
    await close();
  }
  const id = location.hash.slice(1);
  document.body.classList.toggle("editing", !!id);
  try {
    if (id) leave = await editor(app, id);
    else await library();
  } catch (e) {
    toast(e.message, true);
    console.error(e);
    if (id) location.hash = "";
  }
}

addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => {
  e.preventDefault();
  if (location.hash.length <= 1) importFiles(e.dataTransfer.files);
});
addEventListener("hashchange", route);
route();
export { size };

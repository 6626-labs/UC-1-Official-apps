// Database: routing between the library and an open database. Addresses
// live in the hash so that the dashboard's address stays the app's own.
import { showLibrary } from "./library.js";
import { showWorkspace } from "./workspace.js";

const root = document.getElementById("app");
let ws = null;
let turn = 0;

function parse() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  });
  return parts;
}

export function go(path) {
  const next = "#/" + path;
  if (location.hash === next) route();
  else location.hash = next;
}

async function route() {
  const mine = ++turn;
  const parts = parse();
  if (parts[0] === "db" && parts[1]) {
    const r = parts[2] ? { kind: parts[2], name: parts[3] || "", tab: ["structure", "sql"].includes(parts[4]) ? parts[4] : "data" } : {};
    if (ws && ws.id === parts[1]) return ws.goto(r);
    ws?.destroy();
    ws = null;
    const w = await showWorkspace(root, parts[1], r, go);
    if (mine === turn) ws = w;
    else w?.destroy();
    return;
  }
  ws?.destroy();
  ws = null;
  const view = parts[0] === "trash" ? "trash" : parts[0] === "folder" && parts[1] ? parts[1] : "all";
  await showLibrary(root, view, go);
}

window.addEventListener("hashchange", route);
route();

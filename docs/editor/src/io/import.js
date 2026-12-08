// Import in the browser (lazily loaded): convert the file here, then
// create the document on the UC-1 and upload its pictures.
import { DOMParser as PMDOMParser, Node as PMNode } from "prosemirror-model";
import { api } from "../api.js";
import { schema } from "../schema.js";
import { newEnvelope, normalize, pageKey } from "../model.js";
import { previewOf } from "../templates.js";
import { fromHTML, fromText } from "./formats.js";
import { readRtf } from "./rtf-import.js";

const parseXML = (s) => new DOMParser().parseFromString(s, "application/xml");
const MAX = 50 << 20;

export async function convertFile(file) {
  if (file.size > MAX) throw new Error("The file is larger than 50 MB.");
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  const base = file.name.replace(/\.[^.]+$/, "");
  let res;
  if (ext === "docx") {
    const { readDocx } = await import("./docx-import.js");
    res = readDocx(new Uint8Array(await file.arrayBuffer()), parseXML);
  } else if (ext === "odt") {
    const { readOdt } = await import("./odt-import.js");
    res = readOdt(new Uint8Array(await file.arrayBuffer()), parseXML);
  } else if (ext === "rtf") {
    res = readRtf(await file.text());
  } else if (ext === "md" || ext === "markdown") {
    const { marked } = await import("marked");
    const html = marked.parse(await file.text(), { gfm: true, breaks: false });
    res = { env: newEnvelope(fromHTML(html, DOMParser, PMDOMParser)), images: [] };
  } else if (ext === "html" || ext === "htm") {
    res = { env: newEnvelope(fromHTML(await file.text(), DOMParser, PMDOMParser)), images: [] };
  } else if (ext === "txt" || file.type.startsWith("text/")) {
    res = { env: newEnvelope(fromText(await file.text())), images: [] };
  } else {
    throw new Error("Docs can import .docx, .odt, .md, .html, .rtf and .txt files.");
  }
  // Check against the schema; drop what does not fit rather than fail.
  const env = normalize(res.env);
  try {
    PMNode.fromJSON(schema, env.content).check();
  } catch {
    env.content = sanitize(env.content);
  }
  return { env, images: res.images || [], title: res.title || base };
}

// sanitize rebuilds content node by node, keeping what the schema accepts.
function sanitize(json) {
  const fix = (n) => {
    try { return PMNode.fromJSON(schema, n); } catch { return null; }
  };
  const blocks = [];
  for (const b of json.content || []) {
    let node = fix(b);
    if (node) { try { node.check(); } catch { node = null; } }
    if (!node && b.type === "paragraph") node = fix({ ...b, content: (b.content || []).filter((c) => c.type === "text" && c.text) });
    if (!node && b.content) node = schema.nodes.paragraph.create({ style: "body" }, (() => { const t = JSON.stringify(b).match(/"text":"((?:[^"\\]|\\.)*)"/g); return t ? schema.text(t.map((x) => JSON.parse("{" + x + "}").text).join(" ")) : null; })());
    if (node) blocks.push(node.toJSON());
  }
  return { type: "doc", content: blocks.length ? blocks : [{ type: "paragraph", attrs: { style: "body" } }] };
}

export async function importToDevice(file, folder) {
  const { env, images, title } = await convertFile(file);
  const meta = await api.create({ title, folder, doc: newEnvelope(), preview: [], page: pageKey(env), words: 0, text: "" });
  env.settings.autoTitle = false;
  const map = new Map();
  for (const img of images) {
    try {
      const res = await api.addImage(meta.id, new Blob([img.data], { type: img.type }));
      map.set(img.key, res.src);
    } catch { /* a picture that will not upload is left out */ }
  }
  const walk = (n) => {
    if (n.content) n.content = n.content.filter((c) => !(c.type === "image" && String(c.attrs.src).startsWith("pending:") && !map.has(c.attrs.src))).map(walk);
    if (n.type === "image" && map.has(n.attrs.src)) n.attrs = { ...n.attrs, src: map.get(n.attrs.src) };
    return n;
  };
  walk(env.content);
  const doc = PMNode.fromJSON(schema, env.content);
  const text = doc.textBetween(0, doc.content.size, "\n", " ");
  const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) || []).length;
  return api.save(meta.id, { title, base: meta.rev, words, page: pageKey(env), preview: previewOf(env), text, doc: env });
}

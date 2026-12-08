// Talks to the sealed renderer frame. Its answers are untrusted: the SVG is
// only ever shown through <img>, where nothing can run.
let frame = null, ready = null, counter = 0;
const waiting = new Map();

addEventListener("message", (event) => {
  if (!frame || event.source !== frame.contentWindow) return;
  const data = event.data || {};
  if (data.ready) return ready.resolve();
  const job = waiting.get(data.id);
  if (!job) return;
  waiting.delete(data.id);
  if (typeof data.svg === "string") job.resolve({ svg: sized(data.svg), type: String(data.type || "") });
  else job.reject(new Error(String(data.error || "The diagram could not be drawn")));
});

function start() {
  frame?.remove();
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  ready = { promise, resolve };
  frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.className = "renderer";
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.src = "renderer";
  document.body.append(frame);
}

const timeout = (ms, message) => new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms));

export async function render(code, theme = "default") {
  if (!frame) start();
  await Promise.race([ready.promise, timeout(30000, "The drawing engine did not start")]);
  const id = ++counter;
  const answer = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
  frame.contentWindow.postMessage({ id, code, theme }, "*");
  try {
    return await Promise.race([answer, timeout(15000, "Drawing took too long")]);
  } catch (e) {
    if (waiting.delete(id)) start(); // it is stuck: replace it
    throw e;
  }
}

// Mermaid asks for "100%" width; give the picture its real size instead.
export function sized(svg) {
  const box = /viewBox="\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*"/.exec(svg);
  if (!box) return svg;
  const head = svg.slice(0, svg.indexOf(">") + 1);
  const fixed = head.replace(/\s(width|height)="[^"]*"/g, "").replace(/max-width:[^;"]*;?/, "").replace(/^<svg/, `<svg width="${Math.ceil(box[1])}" height="${Math.ceil(box[2])}"`);
  return fixed + svg.slice(head.length);
}

export const dataURL = (svg) => "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);

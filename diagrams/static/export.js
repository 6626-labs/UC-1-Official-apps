import { dataURL } from "./render.js";
import { el, download, toast } from "./ui.js";

export async function toPNG(svg, scale = 2, background = "#ffffff") {
  const img = new Image();
  img.src = dataURL(svg);
  await img.decode();
  const k = Math.min(scale, Math.sqrt(30e6 / Math.max(1, img.width * img.height)));
  const canvas = el("canvas", { width: Math.ceil(img.width * k), height: Math.ceil(img.height * k) });
  const c = canvas.getContext("2d");
  c.fillStyle = background;
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("No picture"))), "image/png"));
}

export async function savePNG(name, svg, background) {
  try {
    download(name + ".png", await toPNG(svg, 2, background), "image/png");
  } catch {
    toast("This diagram cannot be made into a PNG here. Download the SVG instead.", true);
  }
}

export const saveSVG = (name, svg) => download(name + ".svg", svg, "image/svg+xml");

// Printing (or "Save as PDF") shows only the picture.
export async function print(svg) {
  const img = el("img", { src: dataURL(svg), alt: "Diagram" });
  const sheet = el("div", { className: "printing" }, img);
  document.body.append(sheet);
  await img.decode().catch(() => {});
  window.addEventListener("afterprint", () => sheet.remove(), { once: true });
  window.print();
}

export const copy = (text) => {
  const area = el("textarea", { value: text });
  document.body.append(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  toast(ok ? "Copied" : "Copying is not allowed here", !ok);
};

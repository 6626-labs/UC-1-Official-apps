// PDF export through the browser's print dialog: one slide per page, notes
// pages, or handouts with 3 or 6 slides per page.
import { h, toast } from "./dom.js";
import { renderSlide } from "./render.js";
import { mediaRefs } from "./model.js";

export async function printDeck(deck, media, { mode = "slides", skip = true, numbers = false } = {}) {
  const slides = deck.slides.filter((s) => !skip || !s.hidden);
  await media.ready(new Set([...mediaRefs({ slides })].filter((n) => !/\.(mp4|webm|mov|m4v)$/.test(n))));
  const { w, h: H } = deck.size;
  const root = h("div", { id: "printroot" });
  const style = h("style");
  const mm = 25.4 / 144; // stage units to mm
  const pageSlide = (s, i, width) => {
    const el = renderSlide(deck, s, { mode: "print", media: (n, v) => (v ? "" : media.url(n)) });
    el.style.transform = `scale(${width / w})`;
    el.style.transformOrigin = "0 0";
    const box = h("div", { class: "pslide", style: { width: width + "px", height: (width * H) / w + "px" } }, el);
    if (numbers) box.append(h("span", { class: "pnum" }, String(deck.slides.indexOf(s) + 1)));
    return box;
  };
  if (mode === "slides") {
    style.textContent = `@page{size:${(w * mm).toFixed(1)}mm ${(H * mm).toFixed(1)}mm;margin:0}`;
    // 96 CSS px per inch on paper, 144 units per inch on the stage.
    for (const [i, s] of slides.entries()) root.append(h("div", { class: "ppage full" }, pageSlide(s, i, (w / 144) * 96)));
  } else if (mode === "notes") {
    style.textContent = "@page{size:A4 portrait;margin:14mm}";
    for (const [i, s] of slides.entries()) root.append(h("div", { class: "ppage notes" }, pageSlide(s, i, 680), h("div", { class: "pnotes" }, s.notes || "")));
  } else {
    const per = mode === "h3" ? 3 : 6;
    style.textContent = "@page{size:A4 portrait;margin:12mm}";
    for (let i = 0; i < slides.length; i += per) {
      const page = h("div", { class: "ppage handout h" + per });
      for (let k = i; k < Math.min(slides.length, i + per); k++) {
        page.append(h("div", { class: "hitem" }, pageSlide(slides[k], k, per === 3 ? 330 : 320), per === 3 ? h("div", { class: "hlines" }, Array.from({ length: 7 }, () => h("span"))) : ""));
      }
      root.append(page);
    }
  }
  document.head.append(style);
  document.body.append(root);
  document.body.classList.add("printing");
  const done = () => {
    document.body.classList.remove("printing");
    root.remove();
    style.remove();
    removeEventListener("afterprint", done);
  };
  addEventListener("afterprint", done);
  // Give pictures a moment to decode before the dialog snapshots the page.
  await Promise.all([...root.querySelectorAll("img")].map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; }))));
  setTimeout(() => {
    try { window.print(); } catch { toast("This browser cannot print from here. Open the app in its own tab and try again.", "bad"); }
    // Some browsers do not fire afterprint; clean up anyway.
    setTimeout(() => { if (document.body.classList.contains("printing") && !matchMedia("print").matches) done(); }, 60000);
  }, 100);
}

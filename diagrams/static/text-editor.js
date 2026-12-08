import { el, button, select, toast, download, pick } from "./ui.js";
import { render, dataURL } from "./render.js";
import { saveSVG, savePNG, print, copy } from "./export.js";
import { text as templates } from "./templates.js";

// Pull Mermaid out of a Markdown file; plain .mmd files pass through.
export function extractMermaid(source) {
  const fence = /```mermaid\s*\n([\s\S]*?)```/.exec(source);
  return (fence ? fence[1] : source).trim();
}

export function textEditor(root, { content, name, onChange }) {
  const source = el("textarea", { className: "source", value: content, spellcheck: false, ariaLabel: "Diagram text" });
  const image = el("img", { alt: "Diagram preview" });
  const stage = el("div", { className: "preview" }, image);
  const problem = el("p", { className: "problem", role: "alert" });
  const kind = el("span", { className: "hint" });
  const theme = select(["default", "neutral", "forest", "dark", "base"]);
  theme.ariaLabel = "Theme";
  const insert = select(["Replace with a template…", ...templates.map((t) => t[0])]);
  insert.ariaLabel = "Template";
  let svg = "", zoom = 0, timer = 0, turn = 0;

  const size = () => {
    image.style.width = zoom && image.naturalWidth ? image.naturalWidth * zoom + "px" : "";
    image.classList.toggle("fit", !zoom);
  };
  const draw = async () => {
    const mine = ++turn;
    if (!source.value.trim()) {
      svg = "";
      image.removeAttribute("src");
      problem.textContent = "";
      return;
    }
    try {
      const out = await render(source.value, theme.value);
      if (mine !== turn) return;
      svg = out.svg;
      image.src = dataURL(svg);
      stage.classList.toggle("darkpaper", theme.value === "dark");
      kind.textContent = out.type;
      problem.textContent = "";
    } catch (e) {
      // The last good picture stays while the text is half-typed.
      if (mine === turn) problem.textContent = e.message;
    }
  };
  const later = () => {
    onChange(source.value);
    clearTimeout(timer);
    timer = setTimeout(draw, 300);
  };
  source.oninput = later;
  source.onkeydown = (e) => {
    if (e.key !== "Tab" || e.shiftKey) return;
    e.preventDefault();
    source.setRangeText("    ", source.selectionStart, source.selectionEnd, "end");
    later();
  };
  theme.onchange = draw;
  insert.onchange = () => {
    const found = templates.find((t) => t[0] === insert.value);
    insert.selectedIndex = 0;
    if (found && (!source.value.trim() || confirm("Replace the current text with this template?"))) {
      source.value = found[2];
      later();
    }
  };
  image.onload = size;
  const need = (fn) => () => (svg ? fn() : toast("Nothing to export yet"));
  const background = () => (theme.value === "dark" ? "#1f2020" : "#ffffff");

  root.replaceChildren(
    el("div", { className: "subbar" }, insert, theme,
      button("Import .mmd or .md", async () => {
        const file = await pick(".mmd,.mermaid,.md,.txt");
        if (!file) return;
        source.value = extractMermaid(await file.text());
        later();
      }),
      el("span", { className: "spacer" }), kind,
      button("−", () => { zoom = (zoom || 1) / 1.25; size(); }), button("+", () => { zoom = (zoom || 1) * 1.25; size(); }), button("Fit", () => { zoom = 0; size(); }),
      button("SVG", need(() => saveSVG(name(), svg))), button("PNG", need(() => savePNG(name(), svg, background()))),
      button("Print / PDF", need(() => print(svg))),
      button("Copy text", () => copy(source.value)), button("Download text", () => download(name() + ".mmd", source.value, "text/plain"))),
    el("div", { className: "split" }, el("div", { className: "code" }, source, problem), stage));
  draw();
  return { value: () => source.value, destroy: () => clearTimeout(timer) };
}

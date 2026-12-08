// Runs inside the sealed frame: no origin, no network, no cookies. It only
// turns Mermaid text into an SVG string and posts it back.
"use strict";
addEventListener("message", async (event) => {
  if (event.source !== parent) return;
  const { id, code, theme } = event.data || {};
  if (typeof code !== "string") return;
  try {
    mermaid.initialize({
      startOnLoad: false, securityLevel: "strict", theme, htmlLabels: false, flowchart: { htmlLabels: false },
      maxTextSize: 200000, maxEdges: 2000, suppressErrorRendering: true,
      fontFamily: "Helvetica, Arial, sans-serif",
    });
    const { svg, diagramType } = await mermaid.render("d" + id, code);
    parent.postMessage({ id, svg, type: diagramType }, "*");
  } catch (e) {
    parent.postMessage({ id, error: String((e && e.message) || e).slice(0, 2000) }, "*");
  }
});
parent.postMessage({ ready: true }, "*");

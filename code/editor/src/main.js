// UC-1 Code: a lightweight editor in the style of VS Code for files kept on
// the device. CodeMirror does the editing in this browser; the UC-1 only
// stores and serves files. No terminal, extensions or language servers.
import "./style.css";
import { boot } from "./workbench.js";

// The shared top bar is centred in the page minus the scrollbar gutter
// (the dashboard and other apps reserve it). This page never scrolls, so it
// pads the bar by the same amount instead and keeps the editor full width.
const probe = document.createElement("div");
probe.style.cssText = "position:absolute;top:-999px;width:100px;height:100px;overflow:scroll";
document.body.append(probe);
document.documentElement.style.setProperty("--gutter", probe.offsetWidth - probe.clientWidth + "px");
probe.remove();

boot().catch((e) => {
  console.error(e);
  document.getElementById("app").textContent = "The editor could not start: " + e.message;
});

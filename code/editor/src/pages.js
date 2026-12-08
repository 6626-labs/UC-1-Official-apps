// Pages shown in the editor area: the welcome page (no editor open), the
// Settings editor and the keyboard shortcuts list.
import { h, icon, basename, dirname, keyLabel } from "./dom.js";
import { app, rel } from "./state.js";
import { SETTINGS, settings, setSetting } from "./settings.js";
import { allCommands, keyOf, run } from "./commands.js";
import { recent, openFile, fileIconEl } from "./editors.js";

const link = (label, iconName, onclick) =>
  h("button", { class: "wl", type: "button", onclick }, icon(iconName), h("span", {}, label));

export function welcomePage() {
  if (!app.project) {
    return h("div", { class: "welcome blank" },
      icon("project"),
      h("p", {}, "No project open yet."),
      h("div", { class: "wactions" },
        h("button", { class: "pill primary", type: "button", onclick: () => run("project.new") }, "New project"),
        h("button", { class: "pill", type: "button", onclick: () => run("git.clone") }, "Clone repository"),
        app.projects.length ? h("button", { class: "pill", type: "button", onclick: () => run("project.switch") }, "Open project") : null));
  }
  const files = recent().slice(0, 8);
  const keys = [
    ["Show All Commands", "cmd.palette"],
    ["Go to File", "quickOpen"],
    ["Find in Files", "view.search"],
    ["Toggle Sidebar", "view.sidebar"],
    ["Settings", "settings.open"],
  ];
  return h("div", { class: "welcome" },
    h("div", { class: "wcol" },
      h("h2", {}, "Start"),
      [
        link("New File…", "newFile", () => run("file.new")),
        link("New Folder…", "newFolder", () => run("folder.new")),
        link("Clone Git Repository…", "branch", () => run("git.clone")),
        link("Upload Files…", "upload", () => run("file.upload")),
      ],
      link("New Project…", "project", () => run("project.new")),
      app.projects.length ? link("Open Project…", "files", () => run("project.switch")) : null,
      files.length ? [
        h("h2", {}, "Recent"),
        files.map((p) => h("button", { class: "wl wr", type: "button", onclick: () => openFile(p) },
          fileIconEl(basename(p)), h("span", {}, basename(p)), h("span", { class: "wdim" }, rel(dirname(p))))),
      ] : null),
    h("div", { class: "wkeys" }, keys.map(([label, id]) => h("div", { class: "wk" },
      h("span", {}, label), h("span", {}, keyLabel(keyOf(id)).split(" ").map((c) => h("kbd", {}, c)))))));
}

export function settingsPage() {
  const filter = h("input", { class: "setq", placeholder: "Search settings", "aria-label": "Search settings", spellcheck: "false" });
  const body = h("div", { class: "setlist" });
  const draw = () => {
    const f = filter.value.toLowerCase();
    const groups = new Map();
    for (const st of SETTINGS) {
      if (f && !(st.title + " " + st.desc + " " + st.group).toLowerCase().includes(f)) continue;
      if (!groups.has(st.group)) groups.set(st.group, []);
      groups.get(st.group).push(st);
    }
    body.replaceChildren(...[...groups].map(([g, list]) => h("section", {},
      h("h2", {}, g),
      list.map((st) => {
        const id = "set-" + st.key;
        let control;
        if (st.type === "bool") {
          control = h("label", { class: "setbool" },
            h("input", { type: "checkbox", id, checked: settings[st.key], onchange: (e) => setSetting(st.key, e.target.checked) }),
            h("span", {}, st.desc));
        } else if (st.type === "text") {
          control = h("input", { type: "text", id, value: settings[st.key], class: "setnum settext", spellcheck: "false",
            onchange: (e) => setSetting(st.key, e.target.value.trim()) });
        } else if (st.type === "number") {
          control = h("input", { type: "number", id, min: st.min, max: st.max, value: settings[st.key], class: "setnum",
            onchange: (e) => { setSetting(st.key, e.target.value); e.target.value = settings[st.key]; } });
        } else {
          control = h("select", { id, class: "setsel", onchange: (e) => setSetting(st.key, e.target.value) },
            st.options.map(([v, l]) => h("option", { value: v, selected: settings[st.key] === v }, l)));
        }
        const modified = settings[st.key] !== st.def;
        return h("div", { class: "setitem" + (modified ? " mod" : "") },
          h("label", { class: "settitle", for: id }, h("span", { class: "setcat" }, st.group + ": "), st.title),
          st.type === "bool" ? null : h("p", { class: "setdesc" }, st.desc),
          control);
      }))));
    if (!groups.size) body.append(h("p", { class: "setdesc" }, "No settings found."));
  };
  filter.addEventListener("input", draw);
  draw();
  return h("div", { class: "page" }, h("div", { class: "pagein" },
    h("div", { class: "sethead" }, filter, h("p", { class: "setnote" }, "Settings are kept in this browser.")), body));
}

export function shortcutsPage() {
  const list = allCommands().filter((c) => c.key).sort((a, b) => (a.category || "").localeCompare(b.category || "") || a.title.localeCompare(b.title));
  const editorKeys = [
    ["Find", "Mod+f"], ["Replace", "Mod+h"], ["Select next occurrence", "Mod+d"], ["Select all occurrences", "Mod+Shift+l"],
    ["Toggle line comment", "Mod+/"], ["Move line up / down", "Alt+ArrowUp"], ["Copy line up / down", "Shift+Alt+ArrowUp"],
    ["Delete line", "Mod+Shift+k"], ["Indent / outdent line", "Mod+]"], ["Fold / unfold", "Mod+Shift+["],
    ["Add cursor", "Alt+Click"], ["Column selection", "Shift+Alt+Drag"], ["Undo / redo", "Mod+z"], ["Trigger suggestion", "Mod+Space"],
  ];
  const row = (label, key) => h("tr", {}, h("td", {}, label), h("td", {}, keyLabel(key).split(" ").map((c) => h("kbd", {}, c))));
  return h("div", { class: "page" }, h("div", { class: "pagein" },
    h("h1", {}, "Keyboard Shortcuts"),
    h("table", { class: "keys" }, h("tbody", {},
      list.map((c) => row((c.category ? c.category + ": " : "") + c.title, c.key)))),
    h("h2", {}, "In the editor"),
    h("table", { class: "keys" }, h("tbody", {}, editorKeys.map(([l, k]) => row(l, k))))));
}

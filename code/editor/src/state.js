// Shared workbench state and a small event bus between the views.
//   "project"  the open project changed
//   "active"   the active editor changed
//   "status"   the active editor's cursor, language or indentation changed
//   "tabs"     editors opened, closed or changed dirty state

export const app = {
  project: "",
  projects: [],
};

export const bus = new EventTarget();
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));
export const on = (name, fn) => bus.addEventListener(name, (e) => fn(e.detail));

// rel turns a workspace path ("site/src/a.go") into a project path ("src/a.go").
export const rel = (p) => (app.project && p.startsWith(app.project + "/") ? p.slice(app.project.length + 1) : p);

// validName checks one file or folder name the way the UC-1 does.
export function nameProblem(name) {
  if (!name || !name.trim()) return "A file or folder name must be provided.";
  if (name !== name.trim()) return "Leading or trailing whitespace detected in file or folder name.";
  if (/[\\\0]/.test(name)) return "The name contains a character that isn't allowed.";
  for (const part of name.split("/")) {
    if (part === "" ) return "The name can't contain an empty folder name.";
    if (part === "." || part === "..") return `The name ${part} is not valid as a file or folder name.`;
    if (part.length > 255) return "The name is too long.";
  }
  return "";
}

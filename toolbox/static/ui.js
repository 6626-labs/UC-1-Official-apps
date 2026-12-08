// Small DOM helpers. Input is only ever set through textContent or value.
export const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};

export const area = (props = {}) =>
  el("textarea", { className: "mono", spellcheck: false, autocomplete: "off", ...props });

export const button = (textContent, onclick, className = "quiet") =>
  el("button", { type: "button", textContent, onclick, className });

export const labelled = (text, field) => {
  const id = field.id || "f" + Math.random().toString(36).slice(2);
  field.id = id;
  return [el("label", { htmlFor: id, textContent: text }), field];
};

export async function api(path, options) {
  const res = await fetch(path, options);
  if (!res.ok) throw new Error((await res.text()).trim() || "The device did not answer");
  return res.status === 204 ? null : res.json();
}

// Saving a file writes to the computer, so the button says so.
export const download = (name, text, type = "text/plain") => {
  const url = URL.createObjectURL(new Blob([text], { type }));
  el("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export const readFile = (file, how = "readAsDataURL") => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(new Error("The file could not be read"));
  reader[how](file);
});

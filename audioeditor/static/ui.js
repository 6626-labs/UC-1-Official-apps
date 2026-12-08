// DOM helpers. Text from documents is only ever set through textContent.
export const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return node;
};

export const button = (textContent, onclick, className = "") => el("button", { type: "button", textContent, onclick, className });

export const labelled = (text, field) => {
  field.id ||= "f" + Math.random().toString(36).slice(2);
  return el("div", { className: "field" }, el("label", { htmlFor: field.id, textContent: text }), field);
};

export const select = (options, value) => {
  const s = el("select", {}, ...options.map((o) => el("option", { textContent: o, value: o })));
  if (value) s.value = value;
  return s;
};

let timer = 0;
export function toast(message, bad = false) {
  const t = document.getElementById("toast");
  t.textContent = message;
  t.className = bad ? "show bad" : "show";
  clearTimeout(timer);
  timer = setTimeout(() => (t.className = ""), bad ? 7000 : 3500);
}

export const download = (name, data, type) => {
  const url = URL.createObjectURL(new Blob([data], { type }));
  el("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
};

export const pick = (accept) => new Promise((resolve) => {
  const input = el("input", { type: "file", accept });
  input.onchange = () => resolve(input.files[0]);
  input.click();
});

export const size = (n) => (n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1048576).toFixed(1) + " MB");

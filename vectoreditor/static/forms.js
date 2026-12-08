// Small controls.
import { el, button, labelled } from "./ui.js";

export const round = (v) => Math.round(v * 1000) / 1000;
export const num = (value, onchange, props = {}) => {
  const i = el("input", { type: "number", step: "any", ...props });
  i.value = value === "" ? "" : round(value);
  i.onchange = () => { if (i.value !== "" && Number.isFinite(+i.value)) onchange?.(Math.max(+(props.min ?? -1e7), Math.min(+(props.max ?? 1e7), +i.value))); };
  return i;
};
export const choose = (options, value, onchange) => {
  const s = el("select", {}, ...options.map((o) => { const [v, t] = Array.isArray(o) ? o : [o, o]; return el("option", { value: v, textContent: t }); }));
  s.value = value;
  s.onchange = () => onchange?.(s.value);
  return s;
};
export const check = (text, value, onchange) => {
  const i = el("input", { type: "checkbox", checked: !!value });
  i.onchange = () => onchange?.(i.checked);
  const label = el("label", { className: "check" }, i, " " + text);
  label.input = i;
  return label;
};
export const colorInput = (value, onchange, label = "Colour") => {
  const i = el("input", { type: "color", value, ariaLabel: label, title: label });
  i.onchange = () => onchange(i.value);
  return i;
};
export const field = (text, control) => labelled(text, control);
export const pair = (...kids) => el("div", { className: "pair" }, ...kids);
export const row = (...kids) => el("div", { className: "row" }, ...kids);
export const heading = (text) => el("h3", { textContent: text });
export const small = (text, onclick, title = text) => { const b = button(text, onclick); b.title = title; b.ariaLabel = title; return b; };
export const numberField = (label, value, onchange, props) => field(label, num(value, onchange, props));

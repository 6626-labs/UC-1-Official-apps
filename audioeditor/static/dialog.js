import { el, button, toast } from "./ui.js";

// A modal with fields and one confirming action. The action may throw to keep
// the dialog open.
// opts.side puts the dialog beside the picture so a preview stays visible;
// opts.cancel runs when it is dismissed without confirming.
export function dialog(title, body, confirm, action, opts = {}) {
  const d = el("dialog", { className: "is modal" + (opts.side ? " side" : "") + (opts.wide ? " wide" : "") + (opts.search ? " search" : "") });
  const shut = () => { d.close(); d.remove(); };
  const close = () => { shut(); opts.cancel?.(); };
  const form = el("form", {}, el("h2", { textContent: title }), ...body,
    el("div", { className: "row end" }, button(confirm ? "Cancel" : "Close", () => close()),
      confirm ? el("button", { type: "submit", className: "primary", textContent: confirm }) : null));
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await action();
      shut();
    } catch (err) {
      toast(err.message, true);
    }
  };
  d.append(form);
  d.oncancel = (e) => { e.preventDefault(); close(); };
  document.body.append(d);
  d.showModal();
  return close;
}

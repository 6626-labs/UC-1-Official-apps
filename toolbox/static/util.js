export const text = (label = "Input") => ({ id: "in", label });
export const choice = (id, label, options) => ({ id, label, options });
export const tool = (group, id, name, run, inputs = [text()], extra = {}) =>
  ({ group, id, name, run, inputs, ...extra });
export const lines = (s) => s.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");

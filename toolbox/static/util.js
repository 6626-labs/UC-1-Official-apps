export const text = (label = "Input") => ({ id: "in", label });
export const choice = (id, label, options) => ({ id, label, options });
export const tool = (group, id, name, run, inputs = [text()], extra = {}) =>
  ({ group, id, name, run, inputs, device: !!run?.device, ...extra });

export const lines = (s) => s.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");

// A tool that runs on the device. Its inputs go to the UC-1, nowhere else.
export const onDevice = (id) => Object.assign(async (values) => {
  const res = await fetch("api/" + id, { method: "POST", body: JSON.stringify(values) });
  const body = await res.text();
  if (!res.ok) throw new Error(body.trim() || "The device did not answer");
  return body;
}, { device: true });

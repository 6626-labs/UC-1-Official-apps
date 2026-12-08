async function call(path, options) {
  const res = await fetch(path, options);
  if (!res.ok) throw new Error((await res.text()).trim() || "The device did not answer");
  return res.status === 204 ? null : res.json();
}
export const list = () => call("docs");
export const get = (id) => call("docs/" + id);
export const versions = (id) => call(`docs/${id}/versions`);
export const create = (name, kind, content) => call("docs", { method: "POST", body: JSON.stringify({ name, kind, content }) });
export const update = (id, change) => call("docs/" + id, { method: "PATCH", body: JSON.stringify(change) });
export const remove = (id) => call("docs/" + id, { method: "DELETE" });

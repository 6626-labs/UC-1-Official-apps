async function call(path, options) {
  const res = await fetch(path, options);
  if (!res.ok) {
    const error = new Error((await res.text()).trim() || "The device did not answer");
    error.status = res.status;
    throw error;
  }
  return res.status === 204 ? null : res.json();
}
export const list = () => call("docs");
export const get = (id) => call("docs/" + id);
export const create = (name) => call("docs", { method: "POST", body: JSON.stringify({ name }) });
export const update = (id, change) => call("docs/" + id, { method: "PATCH", body: JSON.stringify(change) });
export const remove = (id) => call("docs/" + id, { method: "DELETE" });
export const settings = () => call("settings");
export const putSettings = (value) => call("settings", { method: "PUT", body: JSON.stringify(value) });
export const versions = (id) => call(`docs/${id}/versions`);
export const version = (id, n) => call(`docs/${id}/versions/${n}`);

const PART = 4 * 1024 * 1024;
export async function putBlob(id, blob) {
  const parts = [];
  for (let at = 0; at < blob.size; at += PART) parts.push((await call(`docs/${id}/blobs`, { method: "POST", body: blob.slice(at, at + PART) })).hash);
  return parts;
}
export async function getBlob(id, parts, type) {
  const chunks = [];
  for (const hash of parts) {
    const res = await fetch(`docs/${id}/blobs/${hash}`);
    if (!res.ok) throw new Error("Part of this drawing is missing on the device");
    chunks.push(await res.blob());
  }
  return new Blob(chunks, { type });
}

export const fonts = () => call("fonts");
export const addFont = (family, file) => call("fonts?family=" + encodeURIComponent(family), { method: "POST", body: file });
export const removeFont = (id) => call("fonts/" + id, { method: "DELETE" });

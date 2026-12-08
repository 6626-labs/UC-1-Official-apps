const CHUNK = 4 * 1024 * 1024;

async function call(path, options) {
  const res = await fetch(path, options);
  if (!res.ok) throw new Error((await res.text()).trim() || "The device did not answer");
  return res.status === 204 ? null : res.json();
}

export const list = () => call("docs");
export const get = (id) => call("docs/" + id);
export const create = (name) => call("docs", { method: "POST", body: JSON.stringify({ name }) });
export const change = (id, fields) => call("docs/" + id, { method: "PATCH", body: JSON.stringify(fields) });
export const remove = (id) => call("docs/" + id, { method: "DELETE" });

export async function read(id, version = 0) {
  const res = await fetch(`docs/${id}/file?v=${version}`);
  if (!res.ok) throw new Error("The document could not be read from the device");
  return new Uint8Array(await res.arrayBuffer());
}

// Sends the bytes in pieces, then asks the device to make them a version.
export async function save(id, bytes, base, note, progress = () => {}) {
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    await call(`docs/${id}/upload?offset=${offset}`, { method: "PUT", body: bytes.subarray(offset, offset + CHUNK) });
    progress(Math.min(1, (offset + CHUNK) / bytes.length));
  }
  return call(`docs/${id}/commit`, { method: "POST", body: JSON.stringify({ size: bytes.length, base, note }) });
}

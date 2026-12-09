// Requests to the app. Addresses are relative: the app lives at /apps/database/.

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function api(method, path, body, signal) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body == null ? undefined : JSON.stringify(body),
      signal,
      cache: "no-store",
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new ApiError("Cannot reach the UC-1. Check the connection and try again.", 0);
  }
  if (!res.ok) {
    const text = (await res.text()).trim();
    throw new ApiError(text || "Something went wrong (" + res.status + ").", res.status);
  }
  if (res.status === 204) return null;
  return res.json();
}

export const dbUrl = (id, rest) => "api/db/" + encodeURIComponent(id) + "/" + rest;

const CHUNK = 4 * 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// importFile sends a file in 4 MB pieces, then waits for the device to
// check it. onProgress(fraction, phase) with phase "sending" or "checking".
export async function importFile(file, folder, onProgress, signal) {
  let up = await api("POST", "api/uploads", { name: file.name.replace(/\.(db|sqlite3?|sqlite)$/i, "") || file.name, size: file.size, folder: folder || "" });
  const id = up.id;
  try {
    for (let off = 0; off < file.size; off += CHUNK) {
      if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
      const res = await fetch("api/uploads/" + id + "?offset=" + off, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: file.slice(off, off + CHUNK),
        signal,
        cache: "no-store",
      });
      if (!res.ok) throw new ApiError((await res.text()).trim() || "The upload failed.", res.status);
      onProgress(Math.min(1, (off + CHUNK) / file.size), "sending");
    }
    up = await api("POST", "api/uploads/" + id + "/finish", {});
    onProgress(1, "checking");
    for (;;) {
      if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
      await sleep(800);
      up = await api("GET", "api/uploads/" + id);
      if (up.state === "done") return up.item;
      if (up.state === "failed") throw new ApiError(up.error || "The file could not be imported.", 422);
    }
  } catch (e) {
    api("DELETE", "api/uploads/" + id).catch(() => {});
    throw e;
  } finally {
    if (up?.state === "done" || up?.state === "failed") api("DELETE", "api/uploads/" + id).catch(() => {});
  }
}

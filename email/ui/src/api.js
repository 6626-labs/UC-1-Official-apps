// JSON API calls. Every URL is relative: the app lives under /apps/email/.

export class ApiError extends Error {
  constructor(msg, status, data) {
    super(msg);
    this.status = status;
    this.data = data;
  }
}

async function parse(res) {
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    if (res.status === 401 && !data) throw new ApiError("Your UC-1 session ended. Reload the page to sign in again.", 401);
    throw new ApiError((data && data.error) || `The UC-1 answered ${res.status}. Try again.`, res.status, data);
  }
  return data;
}

export async function get(path, params = {}) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === "") continue;
    if (Array.isArray(v)) v.forEach((x) => q.append(k, x));
    else q.set(k, v);
  }
  let res;
  try {
    res = await fetch(path + (q.toString() ? "?" + q : ""), { credentials: "same-origin" });
  } catch {
    throw new ApiError("The UC-1 cannot be reached. Check that it is plugged in.", 0);
  }
  return parse(res);
}

export async function post(path, body) {
  let res;
  try {
    res = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  } catch {
    throw new ApiError("The UC-1 cannot be reached. Check that it is plugged in.", 0);
  }
  return parse(res);
}

export function url(path, params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") q.set(k, v);
  return path + "?" + q;
}

// upload sends a file in pieces (the platform proxy caps requests at 8 MB).
export async function upload(file, chunk, onProgress, signal) {
  let id = "", meta = null;
  for (let off = 0; off < file.size || off === 0; off += chunk) {
    const piece = file.slice(off, Math.min(file.size, off + chunk));
    const q = id ? { id, offset: off } : { name: file.name, type: file.type || "application/octet-stream" };
    let res;
    try {
      res = await fetch(url("api/upload", q), { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/octet-stream" }, body: piece, signal });
    } catch (e) {
      if (e.name === "AbortError") throw e;
      throw new ApiError("The upload stopped: the UC-1 cannot be reached.", 0);
    }
    meta = await parse(res);
    id = meta.id;
    onProgress?.(Math.min(1, (off + piece.size) / Math.max(1, file.size)));
    if (file.size === 0) break;
  }
  return meta;
}

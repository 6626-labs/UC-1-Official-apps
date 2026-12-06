// The app's JSON API. Every call is relative to the app's own path.

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function api(method, path, body, signal) {
  const opts = { method, credentials: "same-origin", cache: "no-store", headers: {}, signal };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) {
    opts.body = JSON.stringify(body);
    opts.headers["Content-Type"] = "application/json";
  }
  let res;
  try {
    res = await fetch("api/" + path, opts);
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new ApiError("The UC-1 could not be reached.", 0);
  }
  const type = res.headers.get("Content-Type") || "";
  const data = type.includes("json") ? await res.json() : await res.text();
  if (!res.ok) {
    let msg = (data && data.error) || (typeof data === "string" && data.trim()) || res.statusText;
    if (res.status === 401 || res.status === 403) msg = "Your session has ended. Reload the page to sign in again.";
    throw new ApiError(msg, res.status);
  }
  return data;
}

export const q = (params) => new URLSearchParams(params).toString();

export const rawURL = (path) => "api/raw?" + q({ path });
export const downloadURL = (path) => "api/download?" + q({ path });

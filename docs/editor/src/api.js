// The device's JSON API. Every URL is relative: the app lives under
// /apps/docs/.

export class ApiError extends Error {
  constructor(status, message, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function call(method, url, body, type = "application/json") {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body !== undefined ? { "Content-Type": type } : {},
      body: body === undefined ? undefined : type === "application/json" ? JSON.stringify(body) : body,
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError(0, "The UC-1 is not reachable. Check that it is plugged in.");
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || `The UC-1 answered ${res.status}.`, data);
  return data;
}

const d = (id) => `api/docs/${encodeURIComponent(id)}`;

export const api = {
  me: () => call("GET", "api/me"),
  library: () => call("GET", "api/library"),
  search: (q) => call("GET", "api/search?q=" + encodeURIComponent(q)),
  create: (req) => call("POST", "api/docs", req),
  read: (id) => call("GET", d(id)),
  save: (id, req) => call("PUT", d(id), req),
  rename: (id, title) => call("POST", d(id) + "/rename", { title }),
  move: (id, folder) => call("POST", d(id) + "/move", { folder }),
  duplicate: (id) => call("POST", d(id) + "/duplicate", {}),
  trash: (id) => call("POST", d(id) + "/delete", {}),
  restore: (id) => call("POST", d(id) + "/restore", {}),
  purge: (id) => call("POST", d(id) + "/purge", {}),
  emptyTrash: () => call("POST", "api/trash/empty", {}),
  addImage: (id, blob) => call("POST", d(id) + "/images", blob, blob.type || "image/png"),
  imageURL: (id, src) => `${d(id)}/${src}`,
  versions: (id) => call("GET", d(id) + "/versions"),
  saveVersion: (id, name) => call("POST", d(id) + "/versions", { name }),
  readVersion: (id, vid) => call("GET", `${d(id)}/versions/${encodeURIComponent(vid)}`),
  restoreVersion: (id, vid) => call("POST", `${d(id)}/versions/${encodeURIComponent(vid)}/restore`, {}),
  deleteVersion: (id, vid) => call("POST", `${d(id)}/versions/${encodeURIComponent(vid)}/delete`, {}),
  addFolder: (name) => call("POST", "api/folders", { name }),
  renameFolder: (id, name) => call("POST", `api/folders/${encodeURIComponent(id)}/rename`, { name }),
  deleteFolder: (id) => call("POST", `api/folders/${encodeURIComponent(id)}/delete`, {}),
};

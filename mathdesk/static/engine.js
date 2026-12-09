// The page's side of the engine worker. Stop ends the worker and starts a
// fresh one, so it works even when a script never returns; variables are
// lost, which the caller tells the user.
export class Engine {
  constructor({ onReady, onFailed }) {
    this.onReady = onReady;
    this.onFailed = onFailed;
    this.pending = new Map();
    this.next = 1;
    this.ready = false;
    this.spawn();
  }

  spawn() {
    this.ready = false;
    this.worker = new Worker("static/engine-worker.js");
    this.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === "ready") { this.ready = true; this.onReady?.(m); return; }
      if (m.type === "failed") { this.onFailed?.(m.message); return; }
      const wait = this.pending.get(m.id);
      if (wait) { this.pending.delete(m.id); wait.resolve(m); }
    };
    this.worker.onerror = (e) => this.onFailed?.(e.message || "the engine stopped");
  }

  send(m, transfer = []) {
    const id = this.next++;
    return new Promise((resolve) => {
      this.pending.set(id, { resolve });
      this.worker.postMessage({ ...m, id }, transfer);
    });
  }

  run(code, quiet = false) { return this.send({ type: "run", code, quiet }); }
  put(files) { return this.send({ type: "put", files }, files.map((f) => f.data.buffer)); }
  async read(name) { return (await this.send({ type: "read", name })).data; }

  // Ends the current worker, and any run waiting on it, and starts a new one.
  restart() {
    this.worker.terminate();
    for (const wait of this.pending.values()) wait.resolve({ type: "done", ok: false, stopped: true, text: [], vars: null, fig: null, files: [] });
    this.pending.clear();
    this.spawn();
  }

  close() {
    this.worker.terminate();
    this.pending.clear();
  }
}

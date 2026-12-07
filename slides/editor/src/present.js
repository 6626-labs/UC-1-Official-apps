// Presenting: the full-screen slideshow with transitions, builds, keyboard
// and clicker control, black/white screens and jump-to-slide; the presenter
// view in a second window (current and next slide, notes, timer, clock),
// synced over a BroadcastChannel; rehearsal timings; and the inspector's
// preview.
import { h, icon, reduceMotion, toast } from "./dom.js";
import { renderSlide, injectSlideCss } from "./render.js";
import { buildSteps, initiallyHidden, findObject, normalizeDeck } from "./model.js";
import { api, Media } from "./api.js";

const channelName = (id) => "uc1-slides-" + id;

// hiddenAfter: which objects are hidden once `steps` build steps ran.
export function hiddenAfter(slide, steps) {
  const hidden = initiallyHidden(slide);
  const all = buildSteps(slide);
  for (let i = 0; i < Math.min(steps, all.length); i++) for (const b of all[i]) {
    if (b.kind === "in") hidden.delete(b.obj); else hidden.add(b.obj);
  }
  return hidden;
}

// Player draws slides into a box and animates transitions and builds.
class Player {
  constructor(box, deck, media) {
    this.box = box;
    this.deck = deck;
    this.media = media;
    this.stage = h("div", { class: "pstage" });
    box.append(this.stage);
    this.fit();
    this.ro = new ResizeObserver(() => this.fit());
    this.ro.observe(box);
    this.cur = null;
  }
  fit() {
    const { w, h: H } = this.deck.size;
    const bw = this.box.clientWidth || innerWidth, bh = this.box.clientHeight || innerHeight;
    const s = Math.min(bw / w, bh / H);
    this.scale = s;
    Object.assign(this.stage.style, { width: w + "px", height: H + "px", transform: `scale(${s})`, left: (bw - w * s) / 2 + "px", top: (bh - H * s) / 2 + "px" });
  }
  el(slide, hidden) {
    return renderSlide(this.deck, slide, { mode: "show", media: (n, v) => this.media.url(n, v), hidden });
  }
  show(slide, steps = 0) {
    const el = this.el(slide, hiddenAfter(slide, steps));
    this.stage.replaceChildren(el);
    this.cur = el;
    this.startVideos(el);
    return el;
  }
  startVideos(el) {
    for (const v of el.querySelectorAll("video")) if (v.dataset.autoplay) v.play().catch(() => {});
  }
  async transition(slide, tr, back = false) {
    const old = this.cur;
    const el = this.el(slide, hiddenAfter(slide, back ? Infinity : 0));
    const type = !tr || reduceMotion() ? "none" : tr.type;
    const dur = Math.max(100, (tr && tr.dur ? tr.dur : 0.6) * 1000);
    this.cur = el;
    if (!old || type === "none") { this.stage.replaceChildren(el); this.startVideos(el); return; }
    for (const v of old.querySelectorAll("video")) v.pause();
    el.style.position = "absolute";
    el.style.left = "0";
    el.style.top = "0";
    old.style.position = "absolute";
    this.stage.append(el);
    const { w, h: H } = this.deck.size;
    const dir = tr.dir || "r";
    const off = { r: [w, 0], l: [-w, 0], b: [0, H], t: [0, -H] }[dir] || [w, 0];
    const ease = "cubic-bezier(.4,0,.2,1)";
    const anims = [];
    const tf = (x, y, s = 1) => `translate(${x}px,${y}px) scale(${s})`;
    switch (type) {
      case "fade":
        anims.push(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dur, easing: "ease-in-out" }));
        break;
      case "dissolve":
        anims.push(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dur }));
        anims.push(old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: dur, fill: "forwards" }));
        break;
      case "push":
        anims.push(el.animate([{ transform: tf(off[0], off[1]) }, { transform: tf(0, 0) }], { duration: dur, easing: ease }));
        anims.push(old.animate([{ transform: tf(0, 0) }, { transform: tf(-off[0], -off[1]) }], { duration: dur, easing: ease, fill: "forwards" }));
        break;
      case "move":
        anims.push(el.animate([{ transform: tf(off[0], off[1]) }, { transform: tf(0, 0) }], { duration: dur, easing: ease }));
        break;
      case "zoom":
        anims.push(el.animate([{ transform: tf(0, 0, 0.3), opacity: 0 }, { transform: tf(0, 0, 1), opacity: 1 }], { duration: dur, easing: ease }));
        anims.push(old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: dur, fill: "forwards" }));
        break;
    }
    this.anims = anims;
    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    if (this.cur === el) {
      old.remove();
      el.style.position = "";
      this.startVideos(el);
    }
  }
  finishAnims() {
    for (const a of this.anims || []) try { a.finish(); } catch { /* done */ }
  }
  // runStep animates one build step on the current slide.
  async runStep(slide, i) {
    const steps = buildSteps(slide);
    const step = steps[i];
    if (!step || !this.cur) return;
    let t = 0, prevEnd = 0;
    const jobs = [];
    const { w, h: H } = this.deck.size;
    for (const b of step) {
      const el = this.cur.querySelector(`:scope > .o[data-id="${CSS.escape(b.obj)}"]`);
      if (!el) continue;
      const dur = reduceMotion() || b.fx === "appear" ? 1 : Math.max(50, (b.dur || 0.5) * 1000);
      const start = (b.start === "after" ? prevEnd : t) + (b.delay || 0) * 1000;
      if (b.start !== "after") t = start - (b.delay || 0) * 1000;
      prevEnd = start + dur;
      const f = findObject(slide, b.obj);
      const o = f ? f.obj : { x: 0, y: 0, w: 0, h: 0 };
      const d = { b: [0, H - o.y + 40], t: [0, -(o.y + o.h) - 40], l: [-(o.x + o.w) - 40, 0], r: [w - o.x + 40, 0] }[b.dir || "b"];
      const rot = o.rot ? ` rotate(${o.rot}deg)` : "";
      let frames;
      if (b.fx === "fade" || b.fx === "appear") frames = [{ opacity: 0 }, { opacity: 1 }];
      else if (b.fx === "fly") frames = [{ transform: `translate(${d[0]}px,${d[1]}px)${rot}` }, { transform: `translate(0,0)${rot}` }];
      else frames = [{ transform: `scale(0.2)${rot}`, opacity: 0 }, { transform: `scale(1)${rot}`, opacity: 1 }];
      if (b.kind === "out") frames.reverse();
      jobs.push(new Promise((resolve) => setTimeout(() => {
        el.style.visibility = "visible";
        const a = el.animate(frames, { duration: dur, easing: b.fx === "fly" ? "cubic-bezier(.2,.8,.2,1)" : "ease-out", fill: "both" });
        this.anims = [...(this.anims || []), a];
        a.finished.catch(() => {}).then(() => {
          if (b.kind === "out") el.style.visibility = "hidden";
          a.cancel();
          resolve();
        });
      }, Math.max(0, start))));
    }
    await Promise.all(jobs);
  }
  destroy() { this.ro.disconnect(); this.box.remove(); }
}

// ---- the slideshow ---------------------------------------------------------------

export class Show {
  constructor(deck, media, { id, start = 0, rehearse = false, onEnd }) {
    injectSlideCss();
    this.deck = deck;
    this.media = media;
    this.id = id;
    this.list = deck.slides.filter((s) => !s.hidden);
    this.i = start;
    this.step = 0;
    this.onEnd = onEnd;
    this.rehearse = rehearse;
    this.timings = {};
    this.enteredAt = performance.now();
    this.typed = "";
    this.screen = h("div", { class: "screen" });
    this.endEl = h("div", { class: "endshow", hidden: true }, "End of slideshow. Click or press any key to exit.");
    this.hud = h("div", { class: "hud", "aria-live": "polite" });
    this.box = h("div", { class: "pbox" });
    this.el = h("div", { class: "show", tabindex: "0", role: "application", "aria-label": "Slideshow" }, this.box, this.screen, this.endEl, this.hud);
    document.body.append(this.el);
    this.player = new Player(this.box, deck, media);
    this.player.show(this.list[this.i], 0);
    this.el.focus();
    this.keys = (e) => this.key(e);
    this.el.addEventListener("keydown", this.keys);
    this.el.addEventListener("click", (e) => {
      if (e.target.closest("video")) { const v = e.target.closest("video"); v.paused ? v.play() : v.pause(); return; }
      this.next();
    });
    this.el.addEventListener("contextmenu", (e) => { e.preventDefault(); this.prev(); });
    this.el.addEventListener("pointermove", () => this.wake());
    this.wake();
    const fs = this.el.requestFullscreen ? this.el.requestFullscreen({ navigationUI: "hide" }) : Promise.reject();
    fs.then(() => { this.fs = true; }).catch(() => {
      this.flash("Full screen is not available here. Press Esc to end the show.");
    });
    this.onFs = () => { if (this.fs && !document.fullscreenElement) this.end(); };
    document.addEventListener("fullscreenchange", this.onFs);
    this.chan = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(channelName(id)) : null;
    if (this.chan) this.chan.onmessage = (e) => this.message(e.data);
    this.post();
  }

  wake() {
    this.el.classList.remove("idle");
    clearTimeout(this._idle);
    this._idle = setTimeout(() => this.el.classList.add("idle"), 2200);
  }

  flash(msg) {
    this.hud.textContent = msg;
    this.hud.classList.add("on");
    clearTimeout(this._hud);
    this._hud = setTimeout(() => this.hud.classList.remove("on"), 2200);
  }

  state() {
    const s = this.list[this.i];
    return { type: "state", i: this.i, step: this.step, steps: s ? buildSteps(s).length : 0, total: this.list.length, slide: s && s.id, screen: this.screenMode || null, ended: !this.endEl.hidden, rehearse: this.rehearse };
  }

  post() {
    if (this.chan) this.chan.postMessage(this.state());
  }

  message(m) {
    if (!m || typeof m !== "object") return;
    if (m.type === "hello") {
      this.chan.postMessage({ type: "deck", json: JSON.stringify(this.deck) });
      this.post();
    }
    if (m.type === "cmd") {
      if (m.cmd === "next") this.next();
      if (m.cmd === "prev") this.prev();
      if (m.cmd === "goto") this.goto(m.n);
      if (m.cmd === "screen") this.setScreen(m.mode);
      if (m.cmd === "end") this.end();
    }
  }

  setScreen(mode) {
    this.screenMode = this.screenMode === mode ? null : mode;
    this.screen.className = "screen" + (this.screenMode ? " " + this.screenMode : "");
    this.post();
  }

  track() {
    const s = this.list[this.i];
    const now = performance.now();
    if (s) this.timings[s.id] = (this.timings[s.id] || 0) + (now - this.enteredAt) / 1000;
    this.enteredAt = now;
  }

  async next() {
    if (this.screenMode) return this.setScreen(this.screenMode);
    if (!this.endEl.hidden) return this.end();
    this.player.finishAnims();
    const s = this.list[this.i];
    const steps = buildSteps(s);
    if (this.step < steps.length) {
      const k = this.step++;
      this.post();
      await this.player.runStep(s, k);
      // "After previous" builds that follow a step run by themselves.
      return;
    }
    if (this.i + 1 >= this.list.length) {
      this.track();
      this.endEl.hidden = false;
      this.post();
      return;
    }
    this.track();
    this.i++;
    this.step = 0;
    this.post();
    await this.player.transition(this.list[this.i], this.list[this.i].transition);
  }

  prev() {
    if (this.screenMode) return this.setScreen(this.screenMode);
    this.player.finishAnims();
    if (!this.endEl.hidden) { this.endEl.hidden = true; this.post(); return; }
    if (this.step > 0) {
      this.step--;
      this.player.show(this.list[this.i], this.step);
    } else if (this.i > 0) {
      this.track();
      this.i--;
      const s = this.list[this.i];
      this.step = buildSteps(s).length;
      this.player.show(s, this.step);
    }
    this.post();
  }

  goto(n) {
    n = Math.max(0, Math.min(this.list.length - 1, n));
    this.track();
    this.player.finishAnims();
    this.endEl.hidden = true;
    this.i = n;
    this.step = 0;
    this.player.show(this.list[n], 0);
    this.post();
  }

  key(e) {
    const k = e.key;
    e.stopPropagation();
    this.wake();
    if (/^\d$/.test(k)) { this.typed += k; this.flash("Go to slide " + this.typed); e.preventDefault(); return; }
    if (k === "Enter" && this.typed) { this.goto(+this.typed - 1); this.typed = ""; e.preventDefault(); return; }
    this.typed = "";
    switch (k) {
      case "ArrowRight": case "ArrowDown": case "PageDown": case " ": case "Enter": case "n": case "N":
        e.preventDefault(); this.next(); break;
      case "ArrowLeft": case "ArrowUp": case "PageUp": case "Backspace": case "p": case "P":
        e.preventDefault(); this.prev(); break;
      case "Home": e.preventDefault(); this.goto(0); break;
      case "End": e.preventDefault(); this.goto(this.list.length - 1); break;
      case "b": case "B": case ".": e.preventDefault(); this.setScreen("black"); break;
      case "w": case "W": case ",": e.preventDefault(); this.setScreen("white"); break;
      case "Escape": case "q": case "Q": e.preventDefault(); this.end(); break;
      case "?": this.flash("→ next · ← previous · B black · W white · number + Enter jump · Esc end"); break;
    }
  }

  end() {
    if (this.ended) return;
    this.ended = true;
    this.track();
    if (this.chan) { this.chan.postMessage({ type: "ended" }); this.chan.close(); }
    document.removeEventListener("fullscreenchange", this.onFs);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    this.player.destroy();
    this.el.remove();
    if (this.onEnd) this.onEnd(this.rehearse ? { timings: this.timings } : null);
  }
}

// ---- preview in the inspector --------------------------------------------------------

export async function previewSlide(ed, transition) {
  const wrap = ed.canvas.wrap;
  const r = ed.canvas.stage.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
  const box = h("div", { class: "preview", style: { left: r.left - wr.left + wrap.scrollLeft + "px", top: r.top - wr.top + wrap.scrollTop + "px", width: r.width + "px", height: r.height + "px" } });
  wrap.append(box);
  const p = new Player(box, ed.deck, ed.media);
  const s = ed.slide();
  const prev = ed.deck.slides[ed.cur - 1];
  try {
    if (transition) {
      if (prev) p.show(prev, Infinity); else p.cur = null;
      await new Promise((res) => setTimeout(res, 250));
      await p.transition(s, { ...s.transition, type: s.transition.type === "none" ? "fade" : s.transition.type });
      await new Promise((res) => setTimeout(res, 500));
    } else {
      p.show(s, 0);
      const steps = buildSteps(s);
      await new Promise((res) => setTimeout(res, 350));
      for (let i = 0; i < steps.length; i++) { await p.runStep(s, i); await new Promise((res) => setTimeout(res, 300)); }
      await new Promise((res) => setTimeout(res, 400));
    }
  } finally {
    p.destroy();
  }
}

// ---- presenter view ------------------------------------------------------------------

export async function runPresenter(root, id, rehearse) {
  injectSlideCss();
  document.body.classList.add("presenter-page");
  root.replaceChildren(h("p", { class: "loading" }, "Opening the presenter view…"));
  const chan = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(channelName(id)) : null;
  let deck = null, state = null, live = false;
  const media = new Media(id);
  const got = new Promise((resolve) => {
    if (!chan) return resolve();
    chan.onmessage = (e) => {
      const m = e.data;
      if (m.type === "deck") { try { deck = normalizeDeck(JSON.parse(m.json)); } catch { /* keep */ } resolve(); if (ui) ui.reload(); }
      if (m.type === "state") { state = m; live = true; if (ui) ui.update(); }
      if (m.type === "ended") { live = false; if (ui) ui.update(); }
    };
    chan.postMessage({ type: "hello" });
    setTimeout(resolve, 1500);
  });
  let ui = null;
  await got;
  if (!deck) {
    try { deck = normalizeDeck((await api.deck(id)).deck); } catch (e) { root.replaceChildren(h("p", { class: "loading err" }, e.message)); return; }
  }
  ui = new Presenter(root, () => deck, media, chan, () => state, () => live, rehearse);
  ui.update();
}

class Presenter {
  constructor(root, getDeck, media, chan, getState, isLive, rehearse) {
    this.getDeck = getDeck;
    this.media = media;
    this.chan = chan;
    this.getState = getState;
    this.isLive = isLive;
    this.rehearse = rehearse;
    this.local = { i: 0, step: 0 };
    this.started = Date.now();
    this.paused = 0;
    this.pausedAt = 0;
    this.slideStart = Date.now();
    this.lastSlide = null;
    this.fontSize = 22;
    const deck = getDeck();
    this.clock = h("span", { class: "pv-clock" });
    this.timer = h("span", { class: "pv-timer" });
    this.count = h("span", { class: "pv-count" });
    this.slideTime = h("span", { class: "pv-slidetime" });
    this.warn = h("div", { class: "pv-warn", hidden: true }, "The slideshow is not running. Start it with Play in the editor; this view follows it. Until then you can step through here.");
    this.curBox = h("div", { class: "pv-cur" });
    this.nextBox = h("div", { class: "pv-next" });
    this.notes = h("div", { class: "pv-notes", style: { fontSize: this.fontSize + "px" } });
    this.buildInfo = h("span", { class: "pv-build" });
    const btn = (ic, label, fn) => h("button", { type: "button", class: "pv-btn", title: label, onclick: fn }, icon(ic), h("span", {}, label));
    this.pauseBtn = btn("pause", "Pause", () => this.togglePause());
    root.replaceChildren(h("div", { class: "pv" },
      h("header", { class: "pv-top" }, h("span", { class: "pv-title" }, deck.title), this.count, h("span", { class: "spacer" }), h("span", { class: "pv-lbl" }, "Elapsed"), this.timer, this.pauseBtn, btn("reset", "Reset", () => { this.started = Date.now(); this.paused = 0; this.pausedAt = this.pausedAt ? Date.now() : 0; this.tick(); }), h("span", { class: "pv-lbl" }, "Clock"), this.clock),
      this.warn,
      h("div", { class: "pv-body" },
        h("div", { class: "pv-left" }, this.curBox, h("div", { class: "pv-under" }, this.buildInfo, this.slideTime)),
        h("div", { class: "pv-right" }, h("div", { class: "pv-lbl" }, "Next"), this.nextBox,
          h("div", { class: "pv-nh" }, h("span", { class: "pv-lbl" }, "Notes"), h("span", { class: "spacer" }),
            h("button", { type: "button", class: "ib", title: "Smaller notes", onclick: () => this.zoomNotes(-2) }, icon("minus")),
            h("button", { type: "button", class: "ib", title: "Bigger notes", onclick: () => this.zoomNotes(2) }, icon("plus"))),
          this.notes)),
      h("footer", { class: "pv-bottom" }, btn("chevLeft", "Previous", () => this.cmd("prev")), btn("chevRight", "Next", () => this.cmd("next")),
        btn("black", "Black screen", () => this.cmd("screen", "black")), btn("white", "White screen", () => this.cmd("screen", "white")), h("span", { class: "spacer" }), btn("exit", "End show", () => this.cmd("end"))),
    ));
    document.title = deck.title + " — Presenter view";
    this.curP = new Player(h("div", { class: "pv-pbox" }), deck, media);
    this.curBox.append(this.curP.box);
    this.nextP = new Player(h("div", { class: "pv-pbox" }), deck, media);
    this.nextBox.append(this.nextP.box);
    media.onLoad(() => this.update(true));
    addEventListener("keydown", (e) => {
      if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key)) { e.preventDefault(); this.cmd("next"); }
      if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) { e.preventDefault(); this.cmd("prev"); }
      if (e.key === "b" || e.key === "B") this.cmd("screen", "black");
      if (e.key === "w" || e.key === "W") this.cmd("screen", "white");
      if (e.key === "Escape") this.cmd("end");
    });
    this.tick();
    setInterval(() => this.tick(), 1000);
  }
  reload() {
    const d = this.getDeck();
    this.curP.deck = d; this.nextP.deck = d;
    this.update(true);
  }
  zoomNotes(d) {
    this.fontSize = Math.max(12, Math.min(48, this.fontSize + d));
    this.notes.style.fontSize = this.fontSize + "px";
  }
  togglePause() {
    if (this.pausedAt) { this.paused += Date.now() - this.pausedAt; this.pausedAt = 0; this.pauseBtn.lastChild.textContent = "Pause"; }
    else { this.pausedAt = Date.now(); this.pauseBtn.lastChild.textContent = "Resume"; }
    this.tick();
  }
  tick() {
    const now = Date.now();
    const el = Math.floor(((this.pausedAt || now) - this.started - this.paused) / 1000);
    const f = (s) => `${Math.floor(s / 3600) ? Math.floor(s / 3600) + ":" : ""}${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    this.timer.textContent = f(Math.max(0, el));
    this.clock.textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const st = Math.floor((now - this.slideStart) / 1000);
    const s = this.cur;
    this.slideTime.textContent = `On this slide ${f(st)}` + (s && s.rehearsed ? ` · rehearsed ${f(s.rehearsed)}` : "");
    this.slideTime.classList.toggle("over", !!(s && s.rehearsed && st > s.rehearsed));
  }
  cmd(c, arg) {
    if (this.isLive() && this.chan) {
      this.chan.postMessage({ type: "cmd", cmd: c, mode: arg });
      return;
    }
    // Stand-alone: step through here.
    const list = this.getDeck().slides.filter((s) => !s.hidden);
    if (c === "next") {
      const steps = buildSteps(list[this.local.i]).length;
      if (this.local.step < steps) this.local.step++;
      else if (this.local.i < list.length - 1) { this.local.i++; this.local.step = 0; }
    }
    if (c === "prev") {
      if (this.local.step > 0) this.local.step--;
      else if (this.local.i > 0) { this.local.i--; this.local.step = buildSteps(list[this.local.i]).length; }
    }
    if (c === "end") { window.close(); return; }
    this.update();
  }
  update(force = false) {
    const deck = this.getDeck();
    const list = deck.slides.filter((s) => !s.hidden);
    const st = this.isLive() ? this.getState() : null;
    this.warn.hidden = !!st;
    const i = st ? st.i : this.local.i, step = st ? st.step : this.local.step;
    const s = list[i];
    if (!s) return;
    if (s !== this.lastSlide) { this.slideStart = Date.now(); this.lastSlide = s; }
    this.cur = s;
    const key = s.id + ":" + step + ":" + (st && st.screen);
    if (force || key !== this.lastKey) {
      this.lastKey = key;
      this.curP.show(s, step);
      for (const v of this.curP.stage.querySelectorAll("video")) { v.muted = true; }
      const steps = buildSteps(s);
      const nxt = step < steps.length ? s : list[i + 1];
      if (nxt) {
        this.nextP.show(nxt, nxt === s ? step + 1 : 0);
        for (const v of this.nextP.stage.querySelectorAll("video")) { v.pause(); v.muted = true; }
      } else this.nextP.stage.replaceChildren(h("div", { class: "pv-end" }, "End of show"));
      this.notes.textContent = s.notes || "No notes for this slide.";
      this.notes.classList.toggle("muted", !s.notes);
      this.buildInfo.textContent = steps.length ? `Build ${step} of ${steps.length}` : "";
    }
    this.count.textContent = `Slide ${i + 1} of ${list.length}` + (st && st.ended ? " · end" : "") + (st && st.screen ? ` · ${st.screen} screen` : "");
    this.tick();
  }
}

export { toast };

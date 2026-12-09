// The player: one <audio> element, a queue, shuffle and repeat. It knows
// nothing about the page; the app gives it song details and a way to save.
import { shuffle, nextRound } from "./shuffle.js";

const SAVE_EVERY_MS = 15000;

export class Player extends EventTarget {
  constructor({ resolve, canPlay, save }) {
    super();
    this.resolve = resolve; // id -> track or undefined
    this.canPlay = canPlay; // track -> boolean
    this.saveState = save; // (state) -> Promise
    this.audio = new Audio();
    this.audio.preload = "metadata";
    this.queue = [];
    this.original = [];
    this.index = 0;
    this.shuffleOn = false;
    this.repeat = "off"; // off, all, one
    this.pending = null; // seek to this once metadata has loaded
    this.skipped = new Set();
    this.lastSave = 0;
    this.saveTimer = null;

    const a = this.audio;
    a.addEventListener("timeupdate", () => this.emit("time"));
    a.addEventListener("loadedmetadata", () => {
      if (this.pending != null) {
        a.currentTime = Math.min(this.pending, Math.max(0, (a.duration || 0) - 0.5));
        this.pending = null;
      }
      this.emit("time");
    });
    a.addEventListener("play", () => { this.emit("state"); this.startSaving(); });
    a.addEventListener("pause", () => { this.emit("state"); this.stopSaving(); this.save(); });
    a.addEventListener("ended", () => this.next(true));
    a.addEventListener("error", () => this.failed());
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  get current() {
    const id = this.queue[this.index];
    return id ? this.resolve(id) : undefined;
  }

  get playing() {
    return !this.audio.paused;
  }

  // load starts a list of songs. The list is kept as the original order.
  // With shuffle, the order is random and the first song is the one asked for.
  load(list, start = 0, { shuffle = false, position = 0, repeat } = {}) {
    const playable = list.filter((id) => this.resolve(id) && this.canPlay(this.resolve(id)));
    this.original = [...list];
    if (repeat) this.repeat = repeat;
    if (!playable.length) {
      this.queue = [];
      this.index = 0;
      this.shuffleOn = false;
      this.audio.removeAttribute("src");
      this.emit("change");
      this.save();
      return false;
    }
    this.skipped = new Set();
    this.shuffleOn = shuffle;
    const first = list[start] && playable.includes(list[start]) ? list[start] : playable[0];
    if (shuffle) {
      const rest = playable.filter((id) => id !== first);
      this.queue = [first, ...shuffle_(rest)];
      this.index = 0;
    } else {
      this.queue = playable;
      this.index = Math.max(0, playable.indexOf(first));
    }
    this.open(position);
    return true;
  }

  // restore sets the state saved on the device, without starting playback.
  restore(state) {
    this.original = [...(state.original || [])];
    this.queue = [...(state.queue || [])];
    this.index = Math.min(Math.max(0, state.index || 0), Math.max(0, this.queue.length - 1));
    this.shuffleOn = !!state.shuffle;
    this.repeat = ["off", "all", "one"].includes(state.repeat) ? state.repeat : "off";
    if (this.queue.length) this.open(state.position || 0, false);
    this.emit("change");
  }

  open(position = 0, autoplay = false) {
    const track = this.current;
    if (!track) return;
    this.audio.src = `media/${track.id}`;
    this.pending = position > 0 ? position : null;
    this.audio.load();
    this.emit("change");
    if (autoplay) this.play();
    this.save();
  }

  play() {
    if (!this.current) return Promise.resolve();
    if (!this.audio.getAttribute("src")) this.open(this.audio.currentTime || 0);
    return this.audio.play().catch(() => this.emit("blocked"));
  }

  pause() {
    this.audio.pause();
  }

  toggle() {
    return this.playing ? this.pause() : this.play();
  }

  seek(seconds) {
    if (!this.audio.getAttribute("src")) {
      this.pending = Math.max(0, seconds);
      return;
    }
    const max = this.audio.duration || 0;
    this.audio.currentTime = Math.min(Math.max(0, seconds), max || seconds);
  }

  // next moves on. With repeat off, the queue stops at its end.
  next(fromEnd = false) {
    if (!this.queue.length) return;
    if (this.repeat === "one" && fromEnd) {
      this.seek(0);
      this.play();
      return;
    }
    let i = this.index + 1;
    if (i >= this.queue.length) {
      if (this.repeat !== "all") {
        this.pause();
        this.emit("end");
        return;
      }
      this.newRound();
      i = 0;
    }
    this.index = i;
    this.skipUnplayable(1, true);
  }

  prev() {
    if (this.audio.currentTime > 3) {
      this.seek(0);
      return;
    }
    if (this.index > 0) {
      this.index -= 1;
      this.open(0, this.playing);
    } else {
      this.seek(0);
    }
  }

  // newRound starts another pass for repeat-all. It reshuffles when shuffle
  // is on, and never starts with the song just played.
  newRound() {
    const last = this.queue[this.queue.length - 1];
    const base = this.original.filter((id) => this.resolve(id) && this.canPlay(this.resolve(id)));
    this.queue = this.shuffleOn ? nextRound(base, last) : base;
    this.index = 0;
    this.emit("change");
  }

  // skipUnplayable steps past songs this computer cannot play.
  skipUnplayable(step, play) {
    for (let n = 0; n < this.queue.length; n++) {
      const id = this.queue[this.index];
      const t = this.resolve(id);
      if (t && this.canPlay(t) && !this.skipped.has(id)) {
        this.open(0, play || this.playing);
        return;
      }
      this.skipped.add(id);
      this.index = (this.index + step + this.queue.length) % this.queue.length;
      if (this.index === 0 && step < 0) break;
    }
    this.pause();
    this.emit("end");
  }

  failed() {
    const id = this.queue[this.index];
    if (!id) return;
    this.emit("unplayable", { id, title: this.resolve(id)?.title || "This song" });
    if (this.index + 1 < this.queue.length || this.repeat === "all") {
      this.next(false);
    } else {
      this.pause();
    }
  }

  toggleShuffle() {
    const cur = this.current?.id;
    if (!this.shuffleOn) {
      this.shuffleOn = true;
      if (cur) {
        const rest = this.queue.filter((id, i) => i !== this.index);
        this.queue = [cur, ...shuffle_(rest)];
        this.index = 0;
      }
    } else {
      this.shuffleOn = false;
      this.queue = this.original.filter((id) => this.resolve(id));
      this.index = Math.max(0, this.queue.indexOf(cur));
    }
    this.emit("change");
    this.save();
  }

  cycleRepeat() {
    this.repeat = this.repeat === "off" ? "all" : this.repeat === "all" ? "one" : "off";
    this.emit("state");
    this.save();
  }

  // snapshot is what the pop-out window needs to show the same song.
  snapshot() {
    const t = this.current;
    return {
      id: t?.id || "",
      title: t?.title || "",
      artist: t?.artist || "",
      album: t?.album || "",
      albumKey: t?.albumKey || "",
      cover: t?.cover || "",
      playing: this.playing,
      position: this.audio.currentTime || 0,
      duration: this.audio.duration || t?.duration || 0,
      shuffle: this.shuffleOn,
      repeat: this.repeat,
      index: this.index,
      count: this.queue.length,
    };
  }

  state() {
    return {
      queue: this.queue,
      original: this.original,
      index: this.index,
      position: this.audio.currentTime || 0,
      shuffle: this.shuffleOn,
      repeat: this.repeat,
    };
  }

  save() {
    this.lastSave = Date.now();
    return this.saveState?.(this.state());
  }

  startSaving() {
    this.stopSaving();
    this.saveTimer = setInterval(() => this.save(), SAVE_EVERY_MS);
  }

  stopSaving() {
    clearInterval(this.saveTimer);
    this.saveTimer = null;
  }
}

function shuffle_(list) {
  return shuffle(list);
}

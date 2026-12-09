// Random order for the music queue. Uses crypto.getRandomValues, which works
// over plain HTTP (unlike crypto.subtle).

function randomIndex(n) {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / n) * n;
  let v;
  do {
    crypto.getRandomValues(buf);
    v = buf[0];
  } while (v >= limit);
  return v % n;
}

// shuffle returns a new array in random order (Fisher-Yates).
export function shuffle(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// nextRound shuffles a list for another pass after repeat. It makes sure the
// song just played is not first, so a repeat never plays it twice in a row.
export function nextRound(list, lastPlayed) {
  if (list.length < 2) return [...list];
  for (let tries = 0; tries < 20; tries++) {
    const out = shuffle(list);
    if (out[0] !== lastPlayed) return out;
  }
  const out = shuffle(list);
  const k = out.indexOf(lastPlayed);
  if (k === 0) [out[0], out[1]] = [out[1], out[0]];
  return out;
}

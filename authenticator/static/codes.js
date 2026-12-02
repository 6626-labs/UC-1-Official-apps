// Refreshes TOTP codes from the UC-1. Secrets stay on the device: the page
// only ever receives the current code for each account.
(function () {
  "use strict";
  var list = document.querySelector(".codes");
  if (!list) return;
  var CIRC = 75.4;

  function paint(ring, left, period) {
    ring.dataset.left = left;
    ring.dataset.period = period;
    ring.querySelector(".left").style.strokeDashoffset = String(CIRC * (1 - left / period));
    ring.classList.toggle("low", left <= 5);
    ring.setAttribute("aria-label", left + " seconds left");
  }

  function refresh() {
    fetch("codes?t=" + Date.now(), { credentials: "same-origin", cache: "no-store" })
      .then(function (r) {
        if (r.status === 401) { location.reload(); throw new Error("locked"); }
        return r.json();
      })
      .then(function (data) {
        var clock = document.getElementById("clock");
        if (clock) { clock.textContent = data.clock || ""; clock.hidden = !data.clock; }
        data.codes.forEach(function (c) {
          var li = list.querySelector('li[data-id="' + c.id + '"]');
          if (!li) return;
          var btn = li.querySelector(".code");
          if (btn.dataset.code !== c.code) { btn.dataset.code = c.code; btn.textContent = c.code; }
          paint(li.querySelector(".ring"), c.remaining, c.period);
        });
      })
      .catch(function () {});
  }

  function tick() {
    var due = false;
    list.querySelectorAll(".ring").forEach(function (ring) {
      var left = Number(ring.dataset.left) - 1;
      if (left <= 0) { due = true; left = Number(ring.dataset.period); }
      paint(ring, left, Number(ring.dataset.period));
    });
    if (due) refresh();
  }

  list.addEventListener("click", function (e) {
    var btn = e.target.closest(".code");
    if (!btn || !navigator.clipboard) return;
    navigator.clipboard.writeText(btn.dataset.code).then(function () {
      var note = document.createElement("span");
      note.className = "copied";
      note.textContent = "Copied";
      btn.after(note);
      setTimeout(function () { note.remove(); }, 1200);
    });
  });

  refresh();
  setInterval(tick, 1000);
})();

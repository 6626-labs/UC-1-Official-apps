// Redaction editor: draw boxes over page previews, mark found text, and
// send the boxes to the UC-1, which burns them into the pages.
(function () {
  "use strict";
  var bar = document.getElementById("bar");
  if (!bar) return;
  var id = bar.dataset.id;
  var boxes = []; // {p, x, y, w, h, el}
  var count = document.getElementById("count");
  var status = document.getElementById("status");

  function say(msg, bad) {
    status.textContent = msg || "";
    status.className = bad ? "err" : "muted";
  }
  function refresh() { count.textContent = boxes.length + (boxes.length === 1 ? " box" : " boxes"); }

  function place(b) {
    var pg = document.querySelector('.pg[data-page="' + b.p + '"]');
    if (!pg) return;
    var el = document.createElement("div");
    el.className = "box" + (b.found ? " found" : "");
    el.style.left = b.x * 100 + "%";
    el.style.top = b.y * 100 + "%";
    el.style.width = b.w * 100 + "%";
    el.style.height = b.h * 100 + "%";
    el.title = "Click to remove";
    el.addEventListener("mousedown", function (e) { e.stopPropagation(); });
    el.addEventListener("click", function (e) {
      e.stopPropagation();
      boxes.splice(boxes.indexOf(b), 1);
      el.remove();
      refresh();
    });
    b.el = el;
    pg.appendChild(el);
    boxes.push(b);
    refresh();
  }

  document.querySelectorAll(".pg").forEach(function (pg) {
    var page = Number(pg.dataset.page);
    var start = null, ghost = null;
    function pos(e) {
      var r = pg.getBoundingClientRect();
      return { x: Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1), y: Math.min(Math.max((e.clientY - r.top) / r.height, 0), 1) };
    }
    pg.addEventListener("mousedown", function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      start = pos(e);
      ghost = document.createElement("div");
      ghost.className = "box";
      pg.appendChild(ghost);
    });
    window.addEventListener("mousemove", function (e) {
      if (!start) return;
      var p = pos(e);
      ghost.style.left = Math.min(start.x, p.x) * 100 + "%";
      ghost.style.top = Math.min(start.y, p.y) * 100 + "%";
      ghost.style.width = Math.abs(p.x - start.x) * 100 + "%";
      ghost.style.height = Math.abs(p.y - start.y) * 100 + "%";
    });
    window.addEventListener("mouseup", function (e) {
      if (!start) return;
      var p = pos(e);
      ghost.remove();
      var b = { p: page, x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
      start = null;
      if (b.w > 0.003 && b.h > 0.003) place(b);
    });
  });

  document.getElementById("undo").addEventListener("click", function () {
    var b = boxes.pop();
    if (b) { b.el.remove(); refresh(); }
  });

  var find = document.getElementById("find");
  if (find) find.addEventListener("submit", function (e) {
    e.preventDefault();
    var q = document.getElementById("q").value.trim();
    if (!q) return;
    say("Searching…");
    fetch("find?id=" + encodeURIComponent(id) + "&q=" + encodeURIComponent(q), { credentials: "same-origin" })
      .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error); return d; }); })
      .then(function (d) {
        d.boxes.forEach(function (b) { b.found = true; place(b); });
        say(d.boxes.length ? "Marked " + d.boxes.length + " place(s). Check every page: text inside pictures cannot be found." : "Not found in the text. It may be part of a picture: draw a box by hand.");
      })
      .catch(function (err) { say(err.message, true); });
  });

  document.getElementById("apply").addEventListener("click", function () {
    if (!boxes.length && !confirm("No boxes yet. Flatten the file without redacting anything?")) return;
    var btn = this;
    btn.disabled = true;
    say("Redacting… large documents take a while on the UC-1.");
    var dpi = document.getElementById("dpi");
    fetch("apply", {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: id, dpi: dpi ? Number(dpi.value) : 0, boxes: boxes.map(function (b) { return { p: b.p, x: b.x, y: b.y, w: b.w, h: b.h }; }) }),
    })
      .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error); return d; }); })
      .then(function (d) {
        bar.querySelectorAll("button, input, select").forEach(function (el) { el.disabled = true; });
        status.className = "ok";
        status.textContent = "";
        var a = document.createElement("a");
        a.className = "button";
        a.href = "../download?id=" + encodeURIComponent(d.download);
        a.textContent = "Download " + d.name;
        var note = document.createElement("span");
        note.className = "muted small";
        note.textContent = " Works once. Open it and check every page before sharing. SHA-256 " + d.sha256;
        status.append("Done. ", a, note);
        a.click();
      })
      .catch(function (err) { btn.disabled = false; say(err.message, true); });
  });
})();

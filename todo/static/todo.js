// Ticks a task without reloading the page. Without this script the same
// button submits its form and the page reloads; nothing else depends on it.
(function () {
  "use strict";
  document.addEventListener("click", function (e) {
    var b = e.target.closest("button.check");
    if (!b || !b.form) return;
    e.preventDefault();
    var form = b.form;
    var body = new URLSearchParams(new FormData(form));
    body.set("op", "toggle");
    body.set("js", "1");
    b.disabled = true;
    fetch(form.action, { method: "POST", body: body, credentials: "same-origin", cache: "no-store" })
      .then(function (r) {
        if (!r.ok) throw new Error("status " + r.status);
        return r.json();
      })
      .then(function (d) {
        b.disabled = false;
        b.setAttribute("aria-checked", d.done ? "true" : "false");
        var li = b.closest("li.task");
        li.classList.toggle("done", d.done);
        if (d.done) li.classList.remove("overdue");
        var left = document.getElementById("left");
        if (left) left.textContent = d.leftText;
        var list = form.elements.l.value;
        var count = document.querySelector('[data-count="' + list + '"]');
        if (count) count.textContent = d.left ? String(d.left) : "";
      })
      .catch(function () {
        // Fall back to the plain form post, which reloads the page.
        b.disabled = false;
        form.requestSubmit(b);
      });
  });
})();

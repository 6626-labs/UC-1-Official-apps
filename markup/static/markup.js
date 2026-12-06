// Markup editor: live preview in Split view (rendered on the UC-1 by
// POST render), unsaved-change tracking, Ctrl/Cmd+S to save, and saving
// before switching views. Without it the page still works by form posts.
(function () {
  "use strict";
  document.body.classList.add("js");
  var form = document.getElementById("edit");
  var src = document.getElementById("src");
  var preview = document.getElementById("preview");
  var status = document.getElementById("status");
  if (!form || !src) return;
  var dirty = false, submitting = false, timer = 0, seq = 0, ctrl = null;

  function say(text) { if (status) status.textContent = text; }

  function refresh() {
    var mine = ++seq;
    if (ctrl) ctrl.abort();
    ctrl = typeof AbortController === "function" ? new AbortController() : null;
    var body = new URLSearchParams();
    body.set("kind", form.dataset.kind);
    body.set("src", src.value);
    fetch("render", { method: "POST", body: body, credentials: "same-origin", signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) { return r.text(); })
      .then(function (html) { if (mine === seq) preview.innerHTML = html; })
      .catch(function () {});
  }

  src.addEventListener("input", function () {
    if (!dirty) { dirty = true; say("Unsaved changes"); }
    if (!preview) return;
    clearTimeout(timer);
    timer = setTimeout(refresh, src.value.length > 200000 ? 900 : 250);
  });

  // Keep the preview roughly level with the source while scrolling.
  if (preview) {
    src.addEventListener("scroll", function () {
      var max = src.scrollHeight - src.clientHeight;
      if (max > 0) preview.scrollTop = (src.scrollTop / max) * (preview.scrollHeight - preview.clientHeight);
    });
  }

  form.addEventListener("submit", function () { submitting = true; });

  document.addEventListener("keydown", function (e) {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      submitting = true;
      form.requestSubmit ? form.requestSubmit() : form.submit();
    }
  });

  // Switching views with unsaved changes saves them first.
  Array.prototype.forEach.call(document.querySelectorAll("nav.tabs a[data-mode]"), function (a) {
    a.addEventListener("click", function (e) {
      if (!dirty) return;
      e.preventDefault();
      form.elements.mode.value = a.dataset.mode;
      submitting = true;
      form.submit();
    });
  });

  window.addEventListener("beforeunload", function (e) {
    if (dirty && !submitting) { e.preventDefault(); e.returnValue = ""; }
  });
})();

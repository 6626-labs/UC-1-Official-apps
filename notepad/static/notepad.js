// Small helpers for the Notepad editor: Ctrl/Cmd+S saves, the counts
// follow the text, the Monospace box applies at once, and leaving with
// unsaved changes asks first. The page works fully without this script.
(function () {
  "use strict";
  var form = document.getElementById("editor");
  if (!form) return;
  var text = document.getElementById("text");
  var title = document.getElementById("title");
  var counts = document.getElementById("counts");
  var mono = document.getElementById("mono");
  var dirty = false;

  function plural(n, one, many) { return n === 1 ? "1 " + one : n + " " + many; }

  function recount() {
    var v = text.value;
    var words = v.trim() === "" ? 0 : v.trim().split(/\s+/).length;
    var chars = Array.from(v).length;
    var lines = v === "" ? 0 : v.split("\n").length - (v.endsWith("\n") ? 1 : 0);
    counts.textContent = plural(words, "word", "words") + " · " +
      plural(chars, "character", "characters") + " · " + plural(lines, "line", "lines");
  }

  function changed() { dirty = true; }
  text.addEventListener("input", function () { changed(); recount(); });
  title.addEventListener("input", changed);
  mono.addEventListener("change", function () { changed(); text.classList.toggle("mono", mono.checked); });

  form.addEventListener("submit", function () { dirty = false; });
  document.addEventListener("keydown", function (e) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === "s" || e.key === "S")) {
      e.preventDefault();
      dirty = false;
      if (form.requestSubmit) form.requestSubmit(); else form.submit();
    }
  });
  window.addEventListener("beforeunload", function (e) {
    if (dirty) { e.preventDefault(); e.returnValue = ""; }
  });
})();

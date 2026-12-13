(function () {
  var btn = document.getElementById("docs-theme-toggle");
  var label = document.getElementById("docs-theme-label");
  if (!btn || !label) return;

  function readPref() {
    try {
      var v = localStorage.getItem("holdshort-theme");
      return v === "light" || v === "dark" || v === "system" ? v : "dark";
    } catch (_) {
      return "dark";
    }
  }

  function resolveTheme(pref) {
    if (pref !== "system") return pref;
    try {
      return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    } catch (_) {
      return "dark";
    }
  }

  function apply(pref) {
    document.documentElement.dataset.themeMode = pref;
    document.documentElement.dataset.theme = resolveTheme(pref);
    label.textContent = pref === "light" ? "Light" : pref === "dark" ? "Dark" : "System";
    btn.setAttribute("aria-label", "Theme preference: " + label.textContent + ". Click to cycle Light, Dark, System.");
    btn.title = "Theme: " + label.textContent;
  }

  var current = readPref();
  apply(current);

  btn.addEventListener("click", function () {
    current = current === "light" ? "dark" : current === "dark" ? "system" : "light";
    try { localStorage.setItem("holdshort-theme", current); } catch (_) {}
    apply(current);
  });

  if (window.matchMedia) {
    var mq = window.matchMedia("(prefers-color-scheme: dark)");
    if (mq.addEventListener) {
      mq.addEventListener("change", function () {
        if (current === "system") apply("system");
      });
    }
  }
})();

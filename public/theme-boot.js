(function () {
  try {
    var stored = localStorage.getItem("holdshort-theme");
    var preference = stored === "light" || stored === "system" || stored === "dark" ? stored : "dark";
    var systemDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    var resolved = preference === "system" ? (systemDark ? "dark" : "light") : preference;
    document.documentElement.dataset.themeMode = preference;
    document.documentElement.dataset.theme = resolved;
  } catch (_) {
    document.documentElement.dataset.themeMode = "dark";
    document.documentElement.dataset.theme = "dark";
  }
})();

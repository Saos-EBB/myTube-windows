// Strg+K auf einer normalen YouTube-Seite: zurück zu SAOS YT (youtube.com/robots.txt).
// Ein gerade offenes Video wird dort als nächstes eingereiht. Die Gegenrichtung steckt in app.js.
(() => {
  if (window.top !== window || location.pathname === "/robots.txt") return;
  window.addEventListener("keydown", e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.code !== "KeyK") return;
    e.preventDefault(); e.stopImmediatePropagation();
    const v = new URLSearchParams(location.search).get("v");
    location.href = "/robots.txt" + (v ? `?v=${encodeURIComponent(v)}` : "");
  }, true);
})();

// Isolierte Welt: reicht Bass-Nachrichten, Kopfhörer-Wechsel und Meta+F1 (mark), Benachrichtigungen (notiz) und Downloads (laden) zwischen app.js (MAIN, ohne chrome.runtime) und bg.js durch.
// Nur Nachrichten dieses Fensters selbst, nicht aus den YouTube-iframes.
// Markiert die Seite für ein zusätzlich installiertes Userscript (YouTubeScript): die Erweiterung baut.
// saosYtLokal: Basis-URL der Erweiterung, darunter lokal/ (= ~/Musik/YT) und lokal-liste.json für die lokale Wiedergabe.
const markieren = () => { const d = document.documentElement.dataset; d.saosYtExt = "1"; d.saosYtLokal = chrome.runtime.getURL(""); };
if (document.documentElement) markieren();
else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); markieren(); } }).observe(document, { childList: true });
const port = chrome.runtime.connect({ name: "saos-bass" });
port.onMessage.addListener(m => window.postMessage({ saosBass: "antwort", bass: m.bass, fehler: m.fehler, mark: m.mark === true, kopfhoerer: m.kopfhoerer, geladen: m.geladen, titel: m.titel, ladefehler: m.ladefehler }, location.origin));
window.addEventListener("message", ev => {
  if (ev.source === window && ev.data?.saosBass === "befehl" && ["an", "aus", "umschalten", "status", "notiz", "laden"].includes(ev.data.cmd)) port.postMessage({ cmd: ev.data.cmd, text: String(ev.data.text ?? "").slice(0, 300) });
});

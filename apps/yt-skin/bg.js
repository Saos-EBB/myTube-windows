// Hintergrund: Verbindung zum Native-Messaging-Host saos-bass-host (systemweiter Bass-Boost,
// derselbe wie in der VOL-Kachel). Solange ein YT-Fenster offen ist, bleibt der Host verbunden
// und meldet Änderungen von außen sofort.
const fenster = new Set();
let nativ = null;
function verbinden() {
  if (nativ) return;
  nativ = chrome.runtime.connectNative("dev.saos.bass");
  nativ.onMessage.addListener(m => fenster.forEach(p => p.postMessage(m)));
  nativ.onDisconnect.addListener(() => {
    const f = chrome.runtime.lastError?.message || "host beendet";
    nativ = null; fenster.forEach(p => p.postMessage({ fehler: f }));
  });
}
chrome.runtime.onConnect.addListener(p => {
  if (p.name !== "saos-bass") return;
  fenster.add(p);
  p.onMessage.addListener(m => { verbinden(); nativ?.postMessage({ cmd: m.cmd, text: m.text }); });
  p.onDisconnect.addListener(() => { fenster.delete(p); if (!fenster.size) { nativ?.disconnect(); nativ = null; } });
});

// SAOS YT – eigenes YouTube-Fenster (läuft auf youtube.com/robots.txt, world: MAIN).
// Warum robots.txt: gleiche Herkunft wie youtube.com (Cookies/Login, /results, /youtubei, /watch im iframe
// erlaubt), aber ohne YouTubes eigenes JS und ohne CSP/Trusted Types. Die Seite wird komplett ersetzt.
//
// Wiedergabe: zwei unsichtbare iframes (/watch?v=…) = „tab 1“ (spielt) und „tab 2“ (nächster Eintrag,
// geladen, wartet bei seiner Startmarke). Ton läuft über WebAudio: je Slot ein Gain (Vorladen = stumm,
// ohne YouTubes Lautstärke-Einstellung anzufassen), dahinter ein Analyser für den Visualizer.
// Start/Ende gehören zum Queue-Eintrag, nicht zum Video: derselbe Track kann mehrfach mit anderen
// Bereichen in der Queue stehen (DJ-Sets). Queue + Loop-Modus liegen in localStorage.
(() => {
  "use strict";
  if (window.top !== window || location.pathname !== "/robots.txt") return;
  // Als Userscript (YouTubeScript.user.js, gebaut von userscript-bauen) gibt es keinen Weg zum
  // Native-Messaging-Host (Bass kommt dann nur systemweit über die VOL-Kachel), dafür im
  // Tabs-Feld einen Screen, umschaltbar zwischen Visualizer und Video.
  const USERSCRIPT = typeof SAOS_USERSCRIPT !== "undefined";
  // Erweiterung und Userscript können beide installiert sein: die Erweiterung hat Vorrang
  // (bruecke.js markiert die Seite schon bei document_start), sonst baut nur das erste.
  const wurzel = document.documentElement;
  if ((USERSCRIPT && wurzel.dataset.saosYtExt) || wurzel.dataset.saosYt) return;
  wurzel.dataset.saosYt = "1";

  // ---------- Hilfen ----------
  const h = (tag, attrs = {}, ...kinder) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "dataset") Object.assign(el.dataset, v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kinder.flat()) if (k !== null && k !== undefined && k !== false) el.append(k instanceof Node ? k : String(k));
    return el;
  };
  const txt = o => !o ? "" : typeof o === "string" ? o : o.simpleText ?? o.content ?? (o.runs || []).map(r => r.text).join("");
  function* walk(o) { if (o && typeof o === "object") { yield o; for (const v of Object.values(o)) yield* walk(v); } }
  const sek = s => (s || "").split(":").reduce((a, b) => a * 60 + (+b || 0), 0);
  const fmt = s => { s = Math.max(0, Math.floor(s)); const hh = Math.floor(s / 3600), mm = Math.floor(s / 60) % 60, ss = s % 60;
    return hh ? `${hh}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${mm}:${String(ss).padStart(2, "0")}`; };
  const zeitLesen = s => { const m = /^\s*(?:(\d+):)?(\d{1,2}):([0-5]\d)\s*$/.exec(s); return m ? (+(m[1] || 0)) * 3600 + +m[2] * 60 + +m[3] : null; };
  let nr = 0; const neueId = () => `${Date.now().toString(36)}${(nr++).toString(36)}`;

  // ---------- Zustand ----------
  const S = {
    erg: [], suche: "", sucheStatus: "",
    listen: null, listenStatus: "", offen: new Map(),   // playlistId → {status, items}
    tlisten: [], toffen: new Set(),                     // Tile-Listen (nur lokal): {id, t, items}; toffen: aufgeklappte ids
    ordnerZu: new Set(),                                // eingeklappte Ordner: "s" (timestamps/), "t" (tile-listen/), "y" (yt-listen/)
    stamps: [], soffen: new Set(),                      // Timestamps je Track (nur lokal): {id, t, k, len, items: [{sid, n, von, bis, kurz}]}
    stampAuf: null,                                     // offener Timestamp (Meta+F1): {id, t, k, len, von}
    spielBearbeite: null,                               // sid mit offenem Spielzeit-Feld
    queue: [], ix: 0, loop: "aus", bass: null,         // loop: aus | eintrag | queue; bass: systemweit, null = unbekannt
    aktiv: null, vor: null, spielt: false,
    bearbeite: null,                                    // Eintrags-id mit offenem [von → bis]
    umb: null,                                          // F2: {art: "q", eid}, {art: "l", id}, {art: "t", id} oder {art: "s", id, sid}
    wahl: null, status: "", xBestaetigen: null,
    clientVersion: "2.20261027.01.00",
    screen: "viz",        // Userscript: Screen im Tabs-Feld zeigt viz | video
    nachKopf: 0,          // so viele Einträge wurden seit dem letzten Titelwechsel „als nächstes“ eingereiht
  };
  const angemeldet = () => /(?:^|;\s*)SAPISID=/.test(document.cookie);

  function speichern() {
    try { localStorage.setItem("saos-yt", JSON.stringify({ queue: S.queue, ix: S.ix, loop: S.loop, screen: S.screen, ordnerZu: [...S.ordnerZu] })); } catch {}
  }
  try {
    const g = JSON.parse(localStorage.getItem("saos-yt") || "null");
    if (g?.queue) { S.queue = g.queue; S.ix = Math.min(g.ix || 0, Math.max(0, g.queue.length - 1)); S.loop = g.loop || "aus"; S.screen = g.screen === "video" ? "video" : "viz"; S.ordnerZu = new Set(g.ordnerZu || []); }
  } catch {}

  // Tile-Listen getrennt von Queue-Zustand und YouTube-Listen: nur hier im Browser, nichts geht zu YouTube
  function tSpeichern() {
    try { localStorage.setItem("saos-yt-listen", JSON.stringify(S.tlisten)); } catch {}
  }
  try { S.tlisten = JSON.parse(localStorage.getItem("saos-yt-listen") || "[]"); } catch {}

  // Timestamps: eigener Speicher, je Track ein Ordner mit seinen Stellen
  function sSpeichern() {
    try { localStorage.setItem("saos-yt-stamps", JSON.stringify(S.stamps)); } catch {}
  }
  try { S.stamps = JSON.parse(localStorage.getItem("saos-yt-stamps") || "[]"); } catch {}

  // von/bis/ot sind nur bei Einträgen aus Tile-Listen gesetzt: Bereich und eigener Titel bleiben erhalten
  const eintrag = v => ({ eid: neueId(), id: v.id, t: v.t, ...(v.ot ? { ot: v.ot } : {}), k: v.k || "", len: v.len || 0, von: v.von || 0, bis: v.bis || v.len || 0 });

  // ---------- YouTube lesen ----------
  async function initialData(url) {
    const r = await fetch(url, { credentials: "include" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const html = await r.text();
    const cv = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/); if (cv) S.clientVersion = cv[1];
    const m = html.match(/var ytInitialData = (\{.*?\});<\/script>/s) || html.match(/ytInitialData"\]\s*=\s*(\{.*?\});/s);
    if (!m) throw new Error("keine Seitendaten (Layout geändert?)");
    return JSON.parse(m[1]);
  }

  // Videos aus Seitendaten: alter Aufbau (videoRenderer/playlistVideoRenderer) und neuer (lockupViewModel,
  // Stand 10/2026 auf Playlist-Seiten: Titel in metadata, Kanal/Aufrufe in metadataRows, Dauer als Badge)
  function videosAus(d) {
    const aus = [], ids = new Set();
    for (const o of walk(d)) {
      const l = o.lockupViewModel;
      if (l?.contentType === "LOCKUP_CONTENT_TYPE_VIDEO" && l.contentId && !ids.has(l.contentId)) {
        let len = 0;
        for (const x of walk(l.contentImage)) {
          const t = x.thumbnailBadgeViewModel?.text;
          if (typeof t === "string" && /^\d+(:\d\d)+$/.test(t)) { len = sek(t); break; }
        }
        if (!len) continue;                                 // Live/Shorts: kein Ende
        const md = l.metadata?.lockupMetadataViewModel;
        const rows = md?.metadata?.contentMetadataViewModel?.metadataRows || [];
        const teil = (r, i) => txt(rows[r]?.metadataParts?.[i]?.text);
        ids.add(l.contentId);
        aus.push({ id: l.contentId, t: txt(md?.title), k: teil(0, 0), len, v: teil(1, 0) });
        continue;
      }
      const v = o.videoRenderer || o.playlistVideoRenderer;
      if (!v?.videoId || ids.has(v.videoId)) continue;
      const len = v.lengthSeconds ? +v.lengthSeconds : sek(txt(v.lengthText));
      if (!len) continue;                                   // Livestreams/Premieren: kein Ende
      ids.add(v.videoId);
      aus.push({ id: v.videoId, t: txt(v.title), k: txt(v.ownerText || v.shortBylineText || v.longBylineText), len,
                 v: txt(v.shortViewCountText || v.viewCountText), set: v.setVideoId });
    }
    return aus;
  }

  async function suchen(q) {
    S.suche = q; S.sucheStatus = "suche …"; render();
    try {
      S.erg = videosAus(await initialData(`/results?search_query=${encodeURIComponent(q)}&hl=de&sp=EgIQAQ%253D%253D`));
      S.sucheStatus = `${S.erg.length} treffer`;
    } catch (e) { S.erg = []; S.sucheStatus = `fehler: ${e.message}`; }
    render();
    document.querySelector(".pane .row[data-erg]")?.focus();
  }

  async function listenLaden() {
    if (!angemeldet()) { S.listen = []; S.listenStatus = "nicht angemeldet"; render(); return; }
    S.listenStatus = "lade …"; render();
    try {
      const d = await initialData("/feed/playlists?hl=de");
      const l = [], ids = new Set();
      for (const o of walk(d)) {
        let id, t, c = "";
        const lv = o.lockupViewModel;
        if (lv && /PLAYLIST|ALBUM/.test(lv.contentType || "")) {
          id = lv.contentId; t = txt(lv.metadata?.lockupMetadataViewModel?.title);
          for (const x of walk(lv.contentImage)) if (typeof x.text === "string" && /\d/.test(x.text) && /video|titel/i.test(x.text)) { c = x.text; break; }
        } else if (o.gridPlaylistRenderer || o.playlistRenderer) {
          const p = o.gridPlaylistRenderer || o.playlistRenderer;
          id = p.playlistId; t = txt(p.title); c = txt(p.videoCountShortText || p.videoCountText);
        }
        if (id && t && !ids.has(id)) { ids.add(id); l.push({ id, t, c: (c.match(/[\d.]+/) || [""])[0] }); }
      }
      if (!ids.has("WL")) l.push({ id: "WL", t: "Später ansehen", c: "" });
      if (!ids.has("LL")) l.push({ id: "LL", t: "Videos mit „Mag ich“", c: "" });
      S.listen = l; S.listenStatus = "";
    } catch (e) { S.listen = []; S.listenStatus = `fehler: ${e.message}`; }
    render();
  }

  async function listeOeffnen(id, neu = false) {
    if (S.offen.has(id) && !neu) { S.offen.delete(id); render(); return; }
    S.offen.set(id, { status: "lade …", items: [] }); render();
    try {
      const items = videosAus(await initialData(`/playlist?list=${id}&hl=de`));
      S.offen.set(id, { status: items.length ? "" : "keine titel gefunden (seitenaufbau geändert?)", items });
    }
    catch (e) { S.offen.set(id, { status: `fehler: ${e.message}`, items: [] }); }
    render();
  }

  // Ganze Liste einreihen (p, Shift+Enter, Doppelklick auf den Namen). YouTube-Listen werden
  // dafür geladen, falls sie noch nicht offen sind; auf- oder zuklappen tut sich dabei nichts.
  async function listeEinreihen(r) {
    let items, leer;
    if (r.dataset.tliste) { items = tListe(r.dataset.tliste)?.items; leer = "tile-liste ist leer"; }
    else {
      const id = r.dataset.liste;
      items = S.offen.get(id)?.items;
      if (!items?.length) {
        melden("liste wird geladen …");
        try { items = videosAus(await initialData(`/playlist?list=${id}&hl=de`)); }
        catch (e) { melden(`fehler: ${e.message}`); return; }
      }
      leer = "keine titel gefunden";
    }
    if (!items?.length) { melden(leer); return; }
    einreihen(items.map(eintrag));
    melden(`${items.length} titel eingereiht`);
  }

  // ---------- YouTube schreiben (eigene Playlists) ----------
  async function auth() {
    const sid = (document.cookie.match(/(?:^|;\s*)SAPISID=([^;]+)/) || [])[1];
    if (!sid) throw new Error("nicht angemeldet");
    const ts = Math.floor(Date.now() / 1000);
    const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(`${ts} ${sid} ${location.origin}`));
    return `SAPISIDHASH ${ts}_${[...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("")}`;
  }
  async function innertube(pfad, body) {
    const r = await fetch(`/youtubei/v1/${pfad}?prettyPrint=false`, {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json", Authorization: await auth(), "X-Origin": location.origin,
                 "X-Goog-AuthUser": "0", "X-Youtube-Client-Name": "1", "X-Youtube-Client-Version": S.clientVersion },
      body: JSON.stringify({ context: { client: { clientName: "WEB", clientVersion: S.clientVersion, hl: "de", gl: "AT" } }, ...body }),
    });
    if (!r.ok) throw new Error(`${pfad}: HTTP ${r.status}`);
    const j = await r.json();
    if (j.status && j.status !== "STATUS_SUCCEEDED") throw new Error(`${pfad}: ${j.status}`);
    return j;
  }
  async function zurListe(listeId, v) {
    try {
      await innertube("browse/edit_playlist", { playlistId: listeId, actions: [{ action: "ACTION_ADD_VIDEO", addedVideoId: v.id }] });
      melden(`„${v.t}“ → ${S.listen.find(l => l.id === listeId)?.t || listeId}`);
      if (S.offen.has(listeId)) listeOeffnen(listeId, true);
    } catch (e) { melden(`nicht hinzugefügt: ${e.message}`); }
  }
  async function neueListe(titel, v) {
    try {
      const j = await innertube("playlist/create", { title: titel, privacyStatus: "PRIVATE", videoIds: [v.id] });
      melden(`liste „${titel}“ angelegt (privat)`);
      if (j.playlistId) listenLaden();
    } catch (e) { melden(`liste nicht angelegt: ${e.message}`); }
  }
  async function ausListe(listeId, v) {
    try {
      const aktion = v.set ? { action: "ACTION_REMOVE_VIDEO", setVideoId: v.set } : { action: "ACTION_REMOVE_VIDEO_BY_VIDEO_ID", removedVideoId: v.id };
      await innertube("browse/edit_playlist", { playlistId: listeId, actions: [aktion] });
      melden(`„${v.t}“ aus der liste entfernt`); listeOeffnen(listeId, true);
    } catch (e) { melden(`nicht entfernt: ${e.message}`); }
  }

  // ---------- Bass (systemweit) ----------
  // Kein eigener Filter mehr: der Knopf schaltet saos-bassboost (dieselbe Einstellung wie die
  // VOL-Kachel), sonst wirken zwei Boosts übereinander. Weg: app.js ⇄ postMessage ⇄ bruecke.js
  // ⇄ bg.js ⇄ Native-Messaging-Host saos-bass-host. Der Host meldet auch Änderungen von außen.
  let bassUhr;
  const bassBefehl = cmd => {
    window.postMessage({ saosBass: "befehl", cmd }, location.origin);
    clearTimeout(bassUhr);
    bassUhr = setTimeout(() => melden("bass: keine verbindung zu saos-bass-host"), 3000);
  };
  window.addEventListener("message", ev => {
    if (ev.source !== window || ev.data?.saosBass !== "antwort") return;
    if (ev.data.mark) { stampUmschalten(); return; }
    if (typeof ev.data.kopfhoerer === "boolean") { kopfhoererWechsel(ev.data.kopfhoerer); return; }
    if (ev.data.geladen) { geladen(ev.data.geladen, ev.data.titel); lokalLaden(); return; }
    if (ev.data.ladefehler) { ladeOffen.delete(ev.data.ladefehler); melden(`laden fehlgeschlagen: ${ev.data.fehler || "?"}`); return; }
    clearTimeout(bassUhr);
    if (typeof ev.data.bass === "boolean") { S.bass = ev.data.bass; bassAnwenden(); renderPlayer(); }
    else if (ev.data.fehler) { S.bass = null; renderPlayer(); melden(`bass: ${ev.data.fehler}`); }
  });
  // Kopfhörer raus während der Wiedergabe: Pause. Wieder rein: weiter, aber nur wenn die Pause von hier kam.
  let kopfDrin = null, kopfPause = false;
  function kopfhoererWechsel(drin) {
    const alt = kopfDrin; kopfDrin = drin;
    if (alt === null || alt === drin) return;            // erste Meldung = Ausgangszustand
    if (!drin && S.spielt) { playPause(); kopfPause = true; melden("kopfhörer raus: pause"); }
    else if (drin && kopfPause && !S.spielt && S.aktiv) { playPause(); melden("kopfhörer drin: weiter"); }
    if (drin) kopfPause = false;
  }
  // Desktop-Benachrichtigung über den Host (Meta+F1 wird von überall gedrückt, das Fenster ist oft nicht zu sehen)
  const notiz = text => { if (!USERSCRIPT) window.postMessage({ saosBass: "befehl", cmd: "notiz", text }, location.origin); };
  // ---------- Fav bzw. oft gehört → laden ----------
  // Ein Durchlauf zählt, sobald 30 s oder die Hälfte des Bereichs [von, bis] gehört wurden (Skippen zählt nicht).
  // Wurde ein Track öfter als OFT-mal gespielt oder als Fav gemerkt, lädt saos-bass-host ihn per yt-dlp als Audio
  // nach ~/Musik/YT, und zwar nur den Bereich [von, bis] des Eintrags (ganzer Track, wenn der Bereich alles ist).
  // Zähler nur hier in localStorage; scheitert der Download (Host weg), wird es beim nächsten Durchlauf erneut versucht.
  const OFT = 5;
  let plays = {};
  try { plays = JSON.parse(localStorage.getItem("saos-yt-plays") || "{}"); } catch {}
  const pSpeichern = () => { try { localStorage.setItem("saos-yt-plays", JSON.stringify(plays)); } catch {} };
  function hoeren(a, t, ende) {
    const dt = t - (a.hoerT ?? t); a.hoerT = t;
    if (a.gezaehlt || dt <= 0 || dt > 1) return;           // Sprünge zählen nicht
    a.gehoert = (a.gehoert || 0) + dt;
    const bereich = ende - a.e.von;
    if (a.gehoert < Math.min(30, bereich > 0 ? bereich / 2 : 30)) return;
    a.gezaehlt = true;
    const p = plays[a.e.id] ||= { n: 0, t: "" };
    p.n++; p.t = a.e.ot || a.e.t; pSpeichern();
    if (p.n > OFT && !p.dl) laden(a.e);
  }
  const zehntel = x => Math.round(x * 10) / 10;
  // Kein Doppel-Download: liegt schon eine Datei, die den Eintrag abdeckt, oder läuft er gerade, passiert nichts
  // (false). Der Host prüft zusätzlich selbst, falls die Liste hier veraltet ist.
  const ladeOffen = new Set();
  function laden(e) {
    if (USERSCRIPT || lokalDatei(e)) return false;
    const len = e.len || 0, von = Math.max(0, e.von || 0), bis = e.bis || len;
    const ganz = von < 0.5 && (!len || bis >= len - 0.5);
    const text = ganz || !(bis > von) ? e.id : `${e.id}:${zehntel(von)}-${zehntel(bis)}`;
    if (ladeOffen.has(text)) return false;
    ladeOffen.add(text);
    window.postMessage({ saosBass: "befehl", cmd: "laden", text }, location.origin);
    return true;
  }
  const neuerDurchlauf = a => { if (a) { a.gezaehlt = false; a.gehoert = 0; a.hoerT = undefined; } };
  function geladen(key, titel) {
    ladeOffen.delete(key);
    const p = plays[key.slice(0, 11)];
    if (p && !p.dl) { p.dl = true; pSpeichern(); }
    const teil = key.includes(":") ? ` (${key.split(":")[1].split("-").map(x => fmt(+x)).join(" → ")})` : "";
    melden(titel ? `geladen${teil}: ${titel}` : `lag schon in ~/Musik/YT${teil}`);
  }
  function bassUmschalten() {
    if (USERSCRIPT) { melden("bass: systemweit über die VOL-kachel (Meta+#, b)"); return; }
    bassBefehl("umschalten");
  }

  // ---------- Wiedergabe ----------
  // Kette: Slots → master → analyser (Visualizer) → Lautsprecher
  let ctx = null, master = null, analyser = null, bassVor = null, bassShelf = null;
  const BASS_HIER = !USERSCRIPT && /^Win/.test(navigator.platform);
  function audio() {
    if (ctx) return;
    ctx = new AudioContext();
    master = ctx.createGain(); analyser = ctx.createAnalyser();
    analyser.fftSize = 64; analyser.smoothingTimeConstant = 0.7;
    if (BASS_HIER) {
      bassVor = ctx.createGain(); bassShelf = ctx.createBiquadFilter();
      bassShelf.type = "lowshelf"; bassShelf.frequency.value = 100;
      master.connect(bassVor); bassVor.connect(bassShelf); bassShelf.connect(analyser);
      bassAnwenden();
    } else master.connect(analyser);
    analyser.connect(ctx.destination);
  }
  // Windows (win/saos-host.py): kein PipeWire, der Host merkt sich nur an/aus. Der Filter sitzt dann hier zwischen
  // master und analyser, mit denselben Werten wie saos-bassboost (−5 dB vor, Low-Shelf 100 Hz +9 dB). Wirkt nur auf YT.
  function bassAnwenden() {
    if (!bassVor) return;
    bassVor.gain.value = S.bass ? 10 ** (-5 / 20) : 1;
    bassShelf.gain.value = S.bass ? 9 : 0;
  }

  // Im Screen soll nur das Bild zu sehen sein: Player im iframe auf volle Fläche, YouTube-Seite
  // und Bedienleisten weg (bedient wird ohnehin nur über SAOS YT, der Screen nimmt keine Eingaben)
  const SCREEN_CSS = `
    html, body { overflow: hidden !important; background: #000 !important; }
    #masthead-container, ytd-masthead, #secondary, #below, ytd-comments { display: none !important; }
    #movie_player { position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; z-index: 2147483647 !important; background: #000 !important; }
    #movie_player .html5-video-container { position: absolute !important; inset: 0 !important; width: 100% !important; height: 100% !important; }
    #movie_player video { position: absolute !important; width: 100% !important; height: 100% !important; left: 0 !important; top: 0 !important; object-fit: contain !important; }
    .ytp-chrome-top, .ytp-chrome-bottom, .ytp-gradient-top, .ytp-gradient-bottom, .ytp-ce-element, .ytp-pause-overlay,
    .ytp-endscreen-content, .ytp-watermark, .ytp-paid-content-overlay, .iv-branding, .ytp-cards-teaser, .ytp-suggested-action,
    .ytp-caption-window-container { display: none !important; }`;

  class Slot {
    constructor(e) {
      audio();
      this.e = e; this.video = null; this.bereit = false; this.willSpielen = false; this.quelle = null;
      this.gain = ctx.createGain(); this.gain.gain.value = 0; this.gain.connect(master);
      this.f = h("iframe", { src: `/watch?v=${e.id}&t=${Math.floor(e.von)}s`, allow: "autoplay", tabindex: -1 });
      document.getElementById("motor").append(this.f);
      this.uhr = setInterval(() => this.pruefen(), 30);   // schnell: Ton muss am Gain hängen, bevor YouTube losspielt
    }
    get werbung() {
      const w = !!this.f.contentDocument?.querySelector(".html5-video-player.ad-showing");
      if (w) this.letzteWerbung = Date.now();
      return w;
    }
    // Direkt nach einer Werbung meldet das Video kurz „ended“ bzw. noch die Werbezeit → nicht als Ende werten
    get kurzNachWerbung() { return Date.now() - (this.letzteWerbung || 0) < 2000; }
    pruefen() {
      if (USERSCRIPT) {
        const d = this.f.contentDocument;
        if (d?.head && !d.getElementById("saos-screen")) d.head.append(Object.assign(d.createElement("style"), { id: "saos-screen", textContent: SCREEN_CSS }));
        this.f.classList.toggle("sicht", S.aktiv === this);
      }
      const v = this.f.contentDocument?.querySelector("video");
      if (!v) return;
      if (v !== this.video) {
        this.video = v;
        try { this.quelle?.disconnect(); this.quelle = ctx.createMediaElementSource(v); this.quelle.connect(this.gain); }
        catch { this.quelle = null; }                 // ohne WebAudio: Vorladen pausiert nur
        // Ende sofort abfangen, bevor YouTubes Autoplay das nächste empfohlene Video lädt
        v.addEventListener("ended", () => { if (S.aktiv === this && S.spielt && !this.werbung && !this.kurzNachWerbung) weiterSchalten(); });
      }
      // YouTube hat im iframe auf ein anderes Video gewechselt (Autoplay/Empfehlung): nicht unseres
      try {
        const id = new URL(this.f.contentWindow.location.href).searchParams.get("v");
        if (id && id !== this.e.id && !this.fremd) { this.fremd = true; v.pause(); }
      } catch {}
      if (this.fremd) { if (S.aktiv === this && S.spielt) weiterSchalten(); return; }
      // Werbung muss durchlaufen (stumm, wenn vorgeladen). YouTube pausiert sie im unsichtbaren Player
      // immer wieder → weiterspielen. „Überspringen“ nimmt YouTube nur von echten Klicks an.
      if (this.werbung) { this.startOk = false; this.letztT = null; if (v.paused) v.play().catch(() => {}); return; }
      // YouTube merkt sich die Geschwindigkeit (z. B. 2x aus einem normalen Tab) → hier immer 1x
      if (v.playbackRate !== 1) v.playbackRate = 1;
      if (!this.bereit && v.readyState >= 2) {
        this.bereit = true;
        if (Math.abs(v.currentTime - this.e.von) > 1) v.currentTime = this.e.von;
      }
      // Vorgeladen: an der Startmarke festhalten (YouTube startet den Player gern neu und spielt los)
      if (this.bereit && !this.willSpielen) {
        if (!v.paused) v.pause();
        if (Math.abs(v.currentTime - this.e.von) > 0.5) v.currentTime = this.e.von;
      }
      if (this.bereit && this.willSpielen && v.paused && !this.angehalten) { v.play().catch(() => {}); this.gain.gain.value = 1; }
      // Startmarke in den ersten Sekunden halten: YouTube springt gern nachträglich (v. a. nach Werbung)
      // auf die „Weiterschauen“-Stelle aus dem Verlauf → Track startete mitten drin.
      if (this.bereit && this.willSpielen && !this.startOk) {
        const t = v.currentTime;
        if (t < this.e.von - 1 || t > (this.letztT ?? this.e.von) + 1.5) { v.currentTime = this.e.von; this.letztT = this.e.von; this.startSeit = 0; }
        else {
          this.letztT = t;
          if (!v.paused) { this.startSeit ||= Date.now(); if (Date.now() - this.startSeit > 4000) this.startOk = true; }
        }
      }
    }
    spielen() { this.willSpielen = true; this.angehalten = false; this.gain.gain.value = 1; if (ctx.state !== "running") ctx.resume(); this.pruefen(); }
    pause() { this.angehalten = true; this.video?.pause(); }
    weiter() { this.angehalten = false; this.video?.play().catch(() => {}); }
    weg() { clearInterval(this.uhr); try { this.quelle?.disconnect(); this.gain.disconnect(); } catch {} this.f.remove(); }
  }

  // Tab 2 erst VORLAUF Sekunden vor dem Ende (bzw. der Endmarke) des laufenden Eintrags laden
  const VORLAUF = 15;
  // ---------- Lokal: geladene Tracks aus ~/Musik/YT statt über YouTube ----------
  // Die Erweiterung reicht ~/Musik/YT als lokal/ durch (Symlink + web_accessible_resources), die Dateiliste steht in
  // lokal-liste.json (beides legt saos-ytl-liste an). Gibt es zum Eintrag eine Datei (ganzer Track oder ein Ausschnitt,
  // der [von, bis] abdeckt), spielt ein LokalSlot sie statt des /watch-iframes: kein Netz, keine Werbung. Gleiche
  // Schnittstelle wie Slot, daher mischen sich tab 1 / tab 2 beliebig. Ohne Datei bzw. im Userscript: YouTube wie bisher.
  const LOKAL = USERSCRIPT ? "" : document.documentElement.dataset.saosYtLokal || "";
  let lokal = new Map();                                   // Video-ID → [{datei, a, b}]: Ausschnitt a–b in s, b null = ganzer Track
  async function lokalLaden() {
    if (!LOKAL) return;
    try {
      const j = await (await fetch(LOKAL + "lokal-liste.json", { cache: "no-store" })).json(), m = new Map();
      for (const d of j.dateien || []) {
        const x = /\[([A-Za-z0-9_-]{11})(?: (\d+)[:꞉](\d\d)-(\d+)[:꞉](\d\d))?\]\.[^.]+$/.exec(d);   // ꞉ = Windows-Dateiname if (!x) continue;
        if (!m.has(x[1])) m.set(x[1], []);
        m.get(x[1]).push({ datei: d, a: x[2] ? +x[2] * 60 + +x[3] : 0, b: x[4] ? +x[4] * 60 + +x[5] : null });
      }
      lokal = m;
    } catch {}
  }
  lokalLaden(); setInterval(lokalLaden, 60000);
  function lokalDatei(e) {
    const l = lokal.get(e.id); if (!l) return null;
    return l.find(f => f.b === null) || l.find(f => f.a <= e.von + 1 && f.b >= (e.bis || e.len) - 1) || null;
  }
  // Sieht für den Rest aus wie das <video> im iframe; Zeiten relativ zum ganzen Track (Ausschnitt-Datei beginnt bei off)
  class LokalVideo {
    constructor(el, off) { this.el = el; this.off = off; }
    get currentTime() { return this.el.currentTime + this.off; }
    set currentTime(t) { this.el.currentTime = Math.max(0, t - this.off); }
    get duration() { return this.el.duration + this.off; }
    get ended() { return this.el.ended; }
    get paused() { return this.el.paused; }
    play() { return this.el.play(); }
    pause() { this.el.pause(); }
  }
  class LokalSlot {
    constructor(e, f) {
      audio();
      this.e = e; this.lokal = f.datei; this.bereit = false; this.willSpielen = false; this.angehalten = false;
      this.werbung = false; this.kurzNachWerbung = false; this.fremd = false;
      this.el = new Audio(); this.el.crossOrigin = "anonymous"; this.el.preload = "auto";   // CORS, sonst liefert WebAudio Stille
      this.video = new LokalVideo(this.el, f.a);
      this.gain = ctx.createGain(); this.gain.gain.value = 0; this.gain.connect(master);
      this.quelle = ctx.createMediaElementSource(this.el); this.quelle.connect(this.gain);
      this.el.addEventListener("loadedmetadata", () => {
        this.video.currentTime = this.e.von; this.bereit = true;
        if (this.willSpielen && !this.angehalten) this.el.play().catch(() => {});
      });
      this.el.addEventListener("ended", () => { if (S.aktiv === this && S.spielt) weiterSchalten(); });
      // Datei weg/kaputt: aus der Liste nehmen und über YouTube spielen
      this.el.addEventListener("error", () => {
        if (this.fremd) return;
        this.fremd = true; lokal.set(e.id, (lokal.get(e.id) || []).filter(x => x.datei !== f.datei));
        melden(`lokal nicht abspielbar, nehme youtube: ${f.datei}`);
        if (S.aktiv === this) spielenAb(S.ix);
        else if (S.vor === this) { S.vor = null; this.weg(); vorladen(); }
      });
      this.el.src = LOKAL + "lokal/" + encodeURIComponent(f.datei);
    }
    spielen() { this.willSpielen = true; this.angehalten = false; this.gain.gain.value = 1; if (ctx.state !== "running") ctx.resume(); if (this.bereit) this.el.play().catch(() => {}); }
    pause() { this.angehalten = true; this.el.pause(); }
    weiter() { this.angehalten = false; this.el.play().catch(() => {}); }
    weg() { this.fremd = true; this.el.pause(); this.el.removeAttribute("src"); this.el.load(); try { this.quelle.disconnect(); this.gain.disconnect(); } catch {} }
  }
  const neuerSlot = e => { const f = lokalDatei(e); return f ? new LokalSlot(e, f) : new Slot(e); };

  function restzeit() {
    const a = S.aktiv;
    return a?.video && a.bereit && !a.werbung ? a.e.bis - a.video.currentTime : Infinity;
  }
  function vorladen() {
    const n = naechsterIndex();
    const e = n === null ? null : S.queue[n];
    if (S.vor && S.vor.e.eid === e?.eid) return;
    const hatte = !!S.vor;
    S.vor?.weg(); S.vor = null;
    // Gleiches Video wie gerade (DJ-Set, mehrere Bereiche): kein 2. Tab, der laufende springt einfach
    if (!e || e.eid === S.aktiv?.e.eid || e.id === S.aktiv?.e.id || restzeit() > VORLAUF) { if (hatte) render(); return; }
    S.vor = neuerSlot(e);
    render();
  }
  function naechsterIndex() {
    if (S.ix + 1 < S.queue.length) return S.ix + 1;
    return S.loop === "queue" && S.queue.length > 1 ? 0 : null;
  }
  function spielenAb(i) {
    if (!S.queue[i]) return;
    S.ix = i; S.nachKopf = 0;
    const e = S.queue[i];
    const alt = S.aktiv;
    if (alt && alt.e.id !== e.id) stampTrackWechsel(alt);
    if (S.vor?.e.eid === e.eid) { S.aktiv = S.vor; S.vor = null; }
    else if (alt?.video && alt.e.id === e.id && !alt.fremd && (!alt.lokal || lokalDatei(e)?.datei === alt.lokal)) { alt.e = e; alt.video.currentTime = e.von; }   // gleiches Video: springen
    else S.aktiv = neuerSlot(e);
    if (alt && alt !== S.aktiv) alt.weg();
    neuerDurchlauf(S.aktiv);
    S.aktiv.spielen(); S.spielt = true;
    vorladen(); speichern(); render();
  }
  function weiterSchalten() {
    if (S.loop === "eintrag") {
      if (S.aktiv.fremd) { spielenAb(S.ix); return; }
      S.aktiv.video.currentTime = S.aktiv.e.von; neuerDurchlauf(S.aktiv); return;
    }
    const n = naechsterIndex();
    if (n === null) { S.aktiv.pause(); S.spielt = false; S.aktiv.video.currentTime = S.aktiv.e.von; render(); return; }
    spielenAb(n);
  }
  function playPause() {
    if (!S.queue.length) return;
    if (!S.aktiv) { spielenAb(S.ix); return; }
    if (S.spielt) { S.aktiv.pause(); S.spielt = false; } else { S.aktiv.weiter(); S.spielt = true; }
    renderPlayer();
  }

  setInterval(() => {
    const a = S.aktiv; if (!a?.video || !S.spielt || a.werbung || a.kurzNachWerbung || !a.bereit) return;
    const t = a.video.currentTime;
    if (t < a.e.von - 1) a.video.currentTime = a.e.von;
    // Ende = Endmarke, aber höchstens echtes Videoende (YouTubes Längenangabe ist gerundet)
    const d = a.video.duration, ende = Math.min(a.e.bis, Number.isFinite(d) && d > 0 ? d - 0.15 : Infinity);
    if (t >= ende - 0.08 || a.video.ended) { weiterSchalten(); return; }
    if (!S.vor && ende - t <= VORLAUF) vorladen();
    hoeren(a, t, ende);
  }, 50);

  // ---------- Queue bearbeiten ----------
  // „Als nächstes“ reiht hinter die zuvor als nächstes eingereihten Einträge ein (A, B, C bleiben in
  // Klick-Reihenfolge), nicht jedes Mal direkt hinter den laufenden Titel.
  function einreihen(neu) {
    if (!S.queue.length) { S.queue.push(...neu); S.ix = 0; spielenAb(0); return; }
    const pos = Math.min(S.queue.length, S.ix + 1 + S.nachKopf);
    S.queue.splice(pos, 0, ...neu); S.nachKopf += neu.length;
    vorladen(); speichern(); render();
  }
  function alsNaechstes(v) { einreihen([eintrag(v)]); melden(`als nächstes: ${v.t}`); }
  function anhaengen(v) {                                   // ans Ende der Queue
    if (!S.queue.length) { einreihen([eintrag(v)]); return; }
    S.queue.push(eintrag(v)); vorladen(); speichern(); render();
    melden(`hinten angehängt: ${v.t}`);
  }
  function verdoppeln(i) {
    const e = { ...S.queue[i], eid: neueId() };
    S.queue.splice(i + 1, 0, e);
    if (i < S.ix) S.ix++;                                    // Eintrag oberhalb von HEAD: HEAD rutscht mit
    else if (i < S.ix + 1 + S.nachKopf) S.nachKopf++;
    vorladen(); speichern(); render();
    fokus(`[data-eid="${e.eid}"]`);
  }
  function entfernen(i) {
    if (i === S.ix) { melden("der laufende eintrag bleibt"); return; }
    S.queue.splice(i, 1);
    if (i < S.ix) S.ix--; else if (i <= S.ix + S.nachKopf) S.nachKopf = Math.max(0, S.nachKopf - 1);
    vorladen(); speichern(); render();
    fokus(`[data-q="${Math.min(i, S.queue.length - 1)}"]`);  // Fokus bleibt in der Queue
  }
  // Auch der laufende Eintrag (HEAD) darf gezogen werden; S.ix folgt ihm, die Wiedergabe läuft weiter.
  function verschiebe(von, nach) {
    if (nach === von || nach < 0 || nach >= S.queue.length) return;
    const kopf = S.queue[S.ix];
    const [el] = S.queue.splice(von, 1); S.queue.splice(nach, 0, el);
    S.ix = S.queue.indexOf(kopf); S.nachKopf = 0; vorladen(); speichern(); render();
  }
  function bereichSpeichern(eid, ziel) {
    const e = S.queue.find(x => x.eid === eid); if (!e) return;
    const v = zeitLesen(document.getElementById(`von-${eid}`)?.value || ""), b = zeitLesen(document.getElementById(`bis-${eid}`)?.value || "");
    S.bearbeite = null;
    if (v !== null && b !== null && v < b && b <= e.len) {
      e.von = v; e.bis = b;
      if (S.aktiv?.e.eid === eid && S.aktiv.video) { const t = S.aktiv.video.currentTime; if (t < v || t >= b) S.aktiv.video.currentTime = v; }
      if (S.vor?.e.eid === eid) { S.vor.weg(); S.vor = null; vorladen(); }   // neu vorladen ab neuer Startmarke
      speichern();
    } else melden("bereich ungültig: von < bis ≤ länge, format m:ss");
    render(); fokus(ziel || `[data-eid="${eid}"]`);
  }
  // F2: Queue-Eintrag umbenennen (nur lokal, z. B. „Drop 2“ bei DJ-Sets; leer = Originaltitel)
  // eine Tile-Liste (nur lokal) oder eine eigene YouTube-Liste (schreibt auf YouTube).
  // Enter/Wegklicken speichert, Esc verwirft.
  const umbZiel = u => u.art === "s" ? `[data-strack="${u.id}"][data-sitem="${u.sid}"]` : u.art === "q" ? `[data-eid="${u.eid}"]` : u.art === "t" ? `[data-tliste="${u.id}"]:not([data-titem])` : `[data-liste="${u.id}"]:not([data-item])`;
  function umbenennenStart(u) {
    if (u.art === "l" && /^(WL|LL)$/.test(u.id)) { melden("diese liste kann youtube nicht umbenennen"); return; }
    S.umb = u; render();
  }
  function umbenennenAbbrechen() { const u = S.umb; S.umb = null; render(); fokus(umbZiel(u)); }
  async function umbenennen(neu, ziel) {
    const u = S.umb; S.umb = null; if (!u) return;
    const name = neu.trim();
    if (u.art === "q") {
      const e = S.queue.find(x => x.eid === u.eid);
      if (e) { if (!e.ot) e.ot = e.t; e.t = name || e.ot; if (e.t === e.ot) delete e.ot; speichern(); favMerken(e); }
      render(); fokus(ziel || umbZiel(u)); return;
    }
    if (u.art === "s") {                                      // leer = Name aus Track und Startzeit
      const st = sTrack(u.id)?.items.find(x => x.sid === u.sid);
      if (st) { st.n = name; sSpeichern(); }
      render(); fokus(ziel || umbZiel(u)); return;
    }
    if (u.art === "t") {
      const l = S.tlisten.find(x => x.id === u.id);
      if (l && name) { l.t = name; tSpeichern(); }
      render(); fokus(ziel || umbZiel(u)); return;
    }
    const l = S.listen?.find(x => x.id === u.id);
    render(); fokus(ziel || umbZiel(u));
    if (!l || !name || name === l.t) return;
    const alt = l.t; l.t = name; render();
    try {
      await innertube("browse/edit_playlist", { playlistId: l.id, actions: [{ action: "ACTION_SET_PLAYLIST_NAME", playlistName: name }] });
      melden(`liste umbenannt: ${name}`);
    } catch (e) { l.t = alt; render(); melden(`nicht umbenannt: ${e.message}`); }
  }

  // Umbenannte Queue-Einträge landen in der Tile-Liste „favs“ (mit Bereich und eigenem Titel).
  // Nochmal umbenennen ersetzt den Fav, Name leeren (= Originaltitel) nimmt ihn wieder raus.
  function favMerken(e) {
    let l = S.tlisten.find(x => x.id === "fav");
    const j = l ? l.items.findIndex(x => x.eid === e.eid) : -1;
    if (!e.ot) {
      if (j >= 0) { l.items.splice(j, 1); tSpeichern(); melden(`„${e.t}“ aus favs entfernt`); }
      return;
    }
    if (!l) { l = { id: "fav", t: "favs", items: [] }; S.tlisten.unshift(l); }
    if (j >= 0) l.items[j] = { ...e }; else l.items.push({ ...e });
    S.ordnerZu.delete("t"); tSpeichern(); speichern();
    melden(`„${e.t}“ in favs gespeichert${laden(e) ? " · wird geladen" : " · liegt schon lokal"}`);
  }
  // Shift+Alt+D: ganze Queue in favs (ohne Doppelte: gleicher Eintrag oder gleiche ID mit gleichem Bereich)
  // und alles laden, was noch nicht lokal liegt
  function queueLaden() {
    if (!S.queue.length) { melden("queue ist leer"); return; }
    if (USERSCRIPT) { melden("laden geht nur mit der erweiterung"); return; }
    let l = S.tlisten.find(x => x.id === "fav");
    if (!l) { l = { id: "fav", t: "favs", items: [] }; S.tlisten.unshift(l); }
    const gleich = (x, e) => x.eid === e.eid || (x.id === e.id && Math.abs(x.von - e.von) < 1 && Math.abs(x.bis - e.bis) < 1);
    let neu = 0, starten = 0, lokalSchon = 0;
    for (const e of S.queue) {
      if (!l.items.some(x => gleich(x, e))) { l.items.push({ ...e }); neu++; }
      if (laden(e)) starten++; else if (lokalDatei(e)) lokalSchon++;
    }
    S.ordnerZu.delete("t"); tSpeichern(); speichern(); render();
    melden(`queue: ${starten} werden geladen, ${lokalSchon} schon lokal · ${neu} neu in favs`);
  }

  // ---------- Tile-Listen ----------
  const tSel = id => `[data-tliste="${id}"]:not([data-titem])`;
  const tListe = id => S.tlisten.find(l => l.id === id);
  function queueAlsListe() {
    if (!S.queue.length) { melden("queue ist leer"); return; }
    const d = new Date(), zz = n => String(n).padStart(2, "0");
    const l = { id: neueId(), t: `queue ${zz(d.getDate())}.${zz(d.getMonth() + 1)}. ${zz(d.getHours())}:${zz(d.getMinutes())}`, items: S.queue.map(e => ({ ...e })) };
    S.tlisten.unshift(l); S.ordnerZu.delete("t"); speichern(); tSpeichern(); render(); fokus(tSel(l.id));
    melden(`tile-liste mit ${l.items.length} titeln angelegt · [f2] umbenennen`);
  }
  function ordnerUmschalten(o) {
    if (!S.ordnerZu.delete(o)) S.ordnerZu.add(o);
    speichern(); render();
  }
  function tListeOeffnen(id) {
    if (!S.toffen.delete(id)) S.toffen.add(id);
    render();
  }
  function tListeLoeschen(id) {
    const i = S.tlisten.findIndex(l => l.id === id); if (i < 0) return;
    const [l] = S.tlisten.splice(i, 1);
    S.toffen.delete(id); tSpeichern(); render();
    const n = S.tlisten[Math.min(i, S.tlisten.length - 1)];
    if (n) fokus(tSel(n.id)); else geheZuSeite(ui.links);
    melden(`tile-liste „${l.t}“ gelöscht`);
  }
  function ausTListe(id, j) {
    const l = tListe(id); if (!l?.items[j]) return;
    const [v] = l.items.splice(j, 1);
    tSpeichern(); render();
    fokus(l.items.length ? `[data-tliste="${id}"][data-titem="${Math.min(j, l.items.length - 1)}"]` : tSel(id));
    melden(`„${v.t}“ aus der tile-liste entfernt`);
  }

  // ---------- Timestamps (Meta+F1, global über saos-yt-mark → saos-bass-host) ----------
  // Erster Druck merkt die Stelle im laufenden Track, zweiter schließt den Timestamp dort.
  // Wechselt der Track dazwischen, endet der Timestamp an der Endmarke des alten Eintrags.
  // kurz = so viele Sekunden am Ende werden beim Abspielen weggelassen (Spielzeit = Länge − kurz).
  const sSel = (id, sid) => sid ? `[data-strack="${id}"][data-sitem="${sid}"]` : `[data-strack="${id}"]:not([data-sitem])`;
  const sTrack = id => S.stamps.find(x => x.id === id);
  const spielzeit = st => st.bis - st.von - (st.kurz || 0);
  const stampName = (tr, st) => st.n || `${tr.t} · ${fmt(st.von)}`;
  function stampUmschalten() {
    const a = S.aktiv, offen = S.stampAuf;
    if (!a?.video || !a.bereit || a.werbung) {
      if (offen) { melden("timestamp bleibt offen: gerade läuft nichts"); notiz("timestamp bleibt offen: gerade läuft nichts"); }
      else { melden("timestamp: gerade läuft nichts"); notiz("timestamp: gerade läuft nichts"); }
      return;
    }
    const t = a.video.currentTime;
    if (!offen) {
      S.stampAuf = { id: a.e.id, t: a.e.ot || a.e.t, k: a.e.k, len: a.e.len, von: t };
      melden(`timestamp offen ab ${fmt(t)}`); notiz(`● timestamp ab ${fmt(t)}\n${S.stampAuf.t}`);
      render(); return;
    }
    const bis = offen.id === a.e.id ? t : offen.bis ?? offen.len;
    S.stampAuf = null;
    if (bis - offen.von < 1) { melden("timestamp verworfen: kürzer als 1 s"); notiz("timestamp verworfen: kürzer als 1 s"); render(); return; }
    let tr = sTrack(offen.id);
    if (!tr) { tr = { id: offen.id, t: offen.t, k: offen.k, len: offen.len, items: [] }; S.stamps.unshift(tr); }
    const st = { sid: neueId(), n: "", von: offen.von, bis, kurz: 0 };
    tr.items.push(st); tr.items.sort((x, y) => x.von - y.von);
    S.soffen.add(tr.id); S.ordnerZu.delete("s");
    sSpeichern(); speichern(); render();
    melden(`timestamp ${fmt(st.von)} → ${fmt(bis)} gespeichert · [f2] benennen  [e] spielzeit`);
    notiz(`■ timestamp ${fmt(st.von)} → ${fmt(bis)}\n${tr.t}`);
  }
  // Wechselt der Track bei offenem Timestamp: Endmarke des alten Eintrags merken
  function stampTrackWechsel(alt) {
    if (S.stampAuf && alt && S.stampAuf.id === alt.e.id && S.stampAuf.bis === undefined) S.stampAuf.bis = alt.e.bis;
  }
  function sTrackOeffnen(id) {
    if (!S.soffen.delete(id)) S.soffen.add(id);
    render();
  }
  function stampLoeschen(id, sid) {
    const tr = sTrack(id); if (!tr) return;
    if (sid) {
      const j = tr.items.findIndex(x => x.sid === sid); if (j < 0) return;
      tr.items.splice(j, 1);
      if (!tr.items.length) S.stamps.splice(S.stamps.indexOf(tr), 1);
      sSpeichern(); render();
      const n = tr.items[Math.min(j, tr.items.length - 1)];
      if (n) fokus(sSel(id, n.sid)); else geheZuSeite(ui.links);
      melden("timestamp gelöscht"); return;
    }
    const i = S.stamps.indexOf(tr);
    S.stamps.splice(i, 1); S.soffen.delete(id); sSpeichern(); render();
    const n = S.stamps[Math.min(i, S.stamps.length - 1)];
    if (n) fokus(sSel(n.id)); else geheZuSeite(ui.links);
    melden(`timestamps von „${tr.t}“ gelöscht`);
  }
  // Spielzeit: „-7“ lässt die letzten 7 s weg, „0:40“ oder „40“ spielt 40 s, leer = ganze Länge
  function spielzeitSpeichern(sid, ziel) {
    S.spielBearbeite = null;
    const tr = S.stamps.find(x => x.items.some(st => st.sid === sid));
    const st = tr?.items.find(x => x.sid === sid);
    const roh = (document.getElementById(`spiel-${sid}`)?.value || "").trim();
    if (st) {
      const lang = st.bis - st.von;
      const m = /^-\s*(\d+)$/.exec(roh), z = /^\d+$/.test(roh) ? +roh : zeitLesen(roh);
      const spiel = !roh ? lang : m ? lang - +m[1] : z;
      if (spiel !== null && spiel >= 1 && spiel <= lang + 0.5) { st.kurz = Math.max(0, lang - spiel); sSpeichern(); }
      else melden(`spielzeit ungültig: 1 s bis ${fmt(lang)}, „-7“ kürzt hinten um 7 s`);
    }
    render(); fokus(ziel || (tr && st ? sSel(tr.id, sid) : ".pane .row"));
  }

  function loopUmschalten() {
    S.loop = { aus: "eintrag", eintrag: "queue", queue: "aus" }[S.loop];
    vorladen(); speichern(); renderPlayer();
  }

  // ---------- Anzeige ----------
  let meldeUhr;
  function melden(m) { S.status = m; clearTimeout(meldeUhr); meldeUhr = setTimeout(() => { S.status = ""; renderBar(); }, 4000); renderBar(); }
  function fokus(sel) { document.querySelector(sel)?.focus(); }   // sofort: die nächste Taste soll schon dort landen

  const ui = {};
  let zieh = null;                                    // Anteil 0–1 während Ziehen auf der Fortschrittsleiste
  function aufbauen() {
    document.documentElement.lang = "de";
    document.title = "YT";
    document.body.replaceChildren();
    document.body.className = "saos";
    ui.eingabe = h("input", { id: "q", placeholder: "suchen …", autocomplete: "off", spellcheck: "false" });
    ui.eingabe.addEventListener("keydown", ev => {
      if (ev.key === "Enter" && ui.eingabe.value.trim()) suchen(ui.eingabe.value.trim());
      if (ev.key === "Escape" || ev.key === "ArrowDown") { ev.preventDefault(); geheZuSeite(ui.links); }
    });
    ui.hinweis = h("span", { class: "k" });
    ui.bar = h("div", { class: "bar" }, h("span", { class: "p" }, "/"), ui.eingabe, ui.hinweis);
    ui.links = h("div", { class: "pane" }); ui.rechts = h("div", { class: "pane" });
    ui.player = h("div", { class: "player" });
    ui.motor = h("div", { id: "motor", inert: true, "aria-hidden": "true" });
    const rechts = USERSCRIPT ? h("div", { class: "spalte" }, ui.rechts, screenBauen()) : ui.rechts;
    document.body.append(ui.bar, h("div", { class: "body" }, ui.links, rechts), ui.player, ui.motor);
    // Die Player-iframes dürfen nie Eingaben bekommen (YouTube-Tasten j/k/l/m/Shift+N würden spulen
    // oder weiterschalten). inert sperrt Fokus, Klicks und Tasten; falls doch Fokus hineinrutscht: zurückholen.
    window.addEventListener("blur", () => setTimeout(() => {
      if (document.activeElement?.tagName === "IFRAME") { document.activeElement.blur(); (document.querySelector(".pane .row[tabindex='0']") || ui.eingabe).focus(); }
    }, 0));
  }

  // ---------- Screen (nur Userscript) ----------
  // Video: die unsichtbaren Player-iframes (#motor) liegen genau über der Screen-Fläche, der
  // laufende wird sichtbar. Die iframes bleiben dabei, wo sie sind (Umhängen würde sie neu laden).
  // Visualizer: Canvas mit den Frequenzbändern aus demselben Analyser wie die Leiste unten.
  function screenBauen() {
    ui.screenKnopf = h("span", { class: "schalter" });
    ui.canvas = h("canvas", { class: "viz-gross" });
    ui.schirm = h("div", { class: "schirm", title: "v · video / visualizer", onclick: screenUmschalten }, ui.canvas);
    ui.tabs = h("div", { class: "tabs-zeilen" });
    const box = h("div", { class: "screen" }, h("div", { class: "sec" }, "screen · ", ui.screenKnopf), ui.schirm, ui.tabs);
    screenAnzeigen();
    return box;
  }
  function screenAnzeigen() {
    if (!USERSCRIPT) return;
    ui.screenKnopf.replaceChildren(
      h("span", { class: S.screen === "viz" ? "on" : "" }, "viz"), " / ",
      h("span", { class: S.screen === "video" ? "on" : "" }, "video"), h("span", { class: "m" }, "  [v]"));
    ui.motor.classList.toggle("zeigt", S.screen === "video");
    ui.canvas.hidden = S.screen !== "viz";
  }
  function screenUmschalten() {
    if (!USERSCRIPT) return;
    S.screen = S.screen === "viz" ? "video" : "viz"; speichern(); screenAnzeigen(); renderPlayer();
  }
  // Pro Frame aus der Visualizer-Schleife, schreibt aber nur bei Änderung (Fenstergröße, Layout)
  let platz = "";
  function motorPlatz() {
    const r = ui.schirm.getBoundingClientRect(), neu = `${r.left}|${r.top}|${r.width}|${r.height}|${devicePixelRatio}`;
    if (neu === platz) return;
    platz = neu;
    Object.assign(ui.motor.style, { right: "auto", bottom: "auto", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    ui.canvas.width = Math.round(r.width * devicePixelRatio); ui.canvas.height = Math.round(r.height * devicePixelRatio);
  }
  function screenViz() {
    const c = ui.canvas, g = c.getContext("2d"), w = c.width, hh = c.height;
    g.clearRect(0, 0, w, hh);
    const n = vizDaten.length - 1, lw = Math.max(1, Math.floor(devicePixelRatio));
    g.fillStyle = "#2c1536";                                  // Raster wie der Desktop
    for (let y = hh - 1; y > 0; y -= Math.round(hh / 6)) g.fillRect(0, y, w, lw);
    if (!S.spielt || !analyser) return;
    const bw = w / n;
    g.fillStyle = "#cd57ff";
    for (let i = 0; i < n; i++) {
      const bh = Math.round(vizDaten[i + 1] / 255 * hh * 0.92);
      g.fillRect(Math.round(i * bw + bw * 0.12), hh - bh, Math.max(1, Math.round(bw * 0.76)), bh);
    }
  }

  // Aufruf mit ?v=ID (Strg+K auf einer YouTube-Seite im Userscript): Video als nächstes einreihen
  async function videoAusAdresse() {
    const id = new URLSearchParams(location.search).get("v");
    if (!id) return;
    history.replaceState(null, "", location.pathname);
    if (id === S.queue[S.ix]?.id) return;                  // per Strg+K hin und zurück: läuft schon
    try {
      const html = await (await fetch(`/watch?v=${encodeURIComponent(id)}&hl=de`, { credentials: "include" })).text();
      const m = html.match(/ytInitialPlayerResponse\s*=\s*(\{.*?\});(?:var |<\/script>)/s);
      const d = m && JSON.parse(m[1]).videoDetails;
      if (!d?.lengthSeconds || +d.lengthSeconds === 0) { melden("video ohne ende (live?) – nicht eingereiht"); return; }
      alsNaechstes({ id, t: d.title, k: d.author, len: +d.lengthSeconds });
    } catch (e) { melden(`video nicht geladen: ${e.message}`); }
  }

  function renderBar() {
    ui.hinweis.replaceChildren(...[
      S.status ? h("span", { class: "on" }, S.status)
      : !angemeldet() ? h("span", {}, "nicht angemeldet · ", h("a", { href: "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2Frobots.txt" }, "anmelden"))
      : legende(`[/] suchen  [n] vorne  [m] hinten  [a] zur liste  [d] doppeln  [e] bereich  [f2] umbenennen  [⌫] löschen  [l] loop  [shift+alt+l] queue → liste  ${USERSCRIPT ? "" : "[shift+alt+d] queue laden + favs  "}${USERSCRIPT ? "" : "[meta+f1] timestamp  "}${USERSCRIPT ? "[v] screen" : "[b] bass"}  [space] pause`)].flat());
  }
  // Legende: Tasten in [..] in Akzentfarbe, der Rest gedämpft
  const legende = t => t.split(/(\[[^\]]+\])/).filter(Boolean).map(x => x.startsWith("[") ? h("span", { class: "taste" }, x) : x);

  function zeileErg(v, i) {
    const pl = S.aktiv?.e.id === v.id;
    return h("div", { class: "row cols", tabindex: 0, dataset: { erg: i } },
      h("span", { class: "m" }, String(i + 1).padStart(2, "0")),
      h("span", { class: `nm ${pl ? "on" : ""}` }, v.t), h("span", { class: "m" }, v.k),
      h("span", { class: "m r" }, fmt(v.len)), h("span", { class: "m r" }, v.v));
  }

  function renderLinks() {
    const kinder = [];
    kinder.push(h("div", { class: "sec" }, S.suche ? `suche · "${S.suche}" · ${S.sucheStatus}` : "suche · [/] tippen, enter"));
    if (S.erg.length) {
      kinder.push(h("div", { class: "cols hd" }, h("span", {}, "#"), h("span", {}, "titel"), h("span", {}, "kanal"), h("span", { class: "r" }, "dauer"), h("span", { class: "r" }, "aufrufe")));
      S.erg.forEach((v, i) => kinder.push(zeileErg(v, i)));
    }
    const auf = S.stampAuf;
    kinder.push(h("div", { class: "gap" }), h("div", { class: "row", tabindex: 0, dataset: { ordner: "s" } }, h("span", { class: "m" }, S.ordnerZu.has("s") ? "▸ " : "▾ "), h("span", { class: "dir" }, "timestamps/"),
      auf ? h("span", { class: "on" }, `  ● offen ab ${fmt(auf.von)}`) : h("span", { class: "m" }, S.stamps.length ? `  ${S.stamps.length}` : USERSCRIPT ? "" : "  [meta+f1] öffnet und schließt einen timestamp")));
    if (!S.ordnerZu.has("s")) S.stamps.forEach((tr, i) => {
      const last = i === S.stamps.length - 1, offen = S.soffen.has(tr.id);
      kinder.push(h("div", { class: "row", tabindex: 0, dataset: { strack: tr.id } },
        h("span", { class: "g" }, last ? "└─ " : "├─ "), h("span", { class: "m" }, offen ? "▾ " : "▸ "),
        h("span", { class: `nm dir ${S.aktiv?.e.id === tr.id ? "on" : ""}` }, `${tr.t}/`), h("span", { class: "m" }, `  ${tr.items.length}`)));
      if (!offen) return;
      const ein = last ? "   " : "│  ";
      tr.items.forEach((st, j) => {
        const umb = S.umb?.art === "s" && S.umb.sid === st.sid, bearb = S.spielBearbeite === st.sid;
        kinder.push(h("div", { class: "row cols li st", tabindex: 0, dataset: { strack: tr.id, sitem: st.sid } },
          h("span", { class: "g" }, `${ein}${j === tr.items.length - 1 ? "└─" : "├─"}`),
          umb ? h("input", { id: "umb", class: "umb", value: st.n, placeholder: stampName(tr, st), "aria-label": "Name des Timestamps (leer = automatisch)" })
            : h("span", { class: `nm ${st.n ? "" : "m"}` }, st.n || fmt(st.von)),
          h("span", { class: "m" }, `${fmt(st.von)} → ${fmt(st.bis)}`),
          bearb ? h("span", { class: "rng" }, h("input", { id: `spiel-${st.sid}`, value: fmt(spielzeit(st)), "aria-label": "Spielzeit oder -Sekunden" }))
            : h("span", { class: `rng r ${st.kurz ? "gesetzt" : ""}`, title: "spielzeit (e) · -7 lässt die letzten 7 s weg" }, st.kurz ? `${fmt(spielzeit(st))} −${Math.round(st.kurz)}s` : fmt(spielzeit(st)))));
      });
    });
    kinder.push(h("div", { class: "gap" }), h("div", { class: "row", tabindex: 0, dataset: { ordner: "t" } }, h("span", { class: "m" }, S.ordnerZu.has("t") ? "▸ " : "▾ "), h("span", { class: "dir" }, "tile-listen/"), h("span", { class: "m" }, S.tlisten.length ? `  ${S.tlisten.length}` : "  [shift+alt+l] speichert die queue")));
    if (!S.ordnerZu.has("t")) S.tlisten.forEach((l, i) => {
      const last = i === S.tlisten.length - 1, offen = S.toffen.has(l.id);
      const umb = S.umb?.art === "t" && S.umb.id === l.id;
      kinder.push(h("div", { class: "row", tabindex: 0, dataset: { tliste: l.id } },
        h("span", { class: "g" }, last ? "└─ " : "├─ "), h("span", { class: "m" }, offen ? "▾ " : "▸ "),
        umb ? h("input", { id: "umb", class: "umb", value: l.t, "aria-label": "Neuer Listenname" }) : h("span", { class: "nm dir" }, `${l.t}/`),
        h("span", { class: "m" }, `  ${l.items.length}`)));
      if (!offen) return;
      const ein = last ? "   " : "│  ";
      if (!l.items.length) kinder.push(h("div", { class: "row" }, h("span", { class: "g" }, `${ein}└─ `), h("span", { class: "m" }, "leer")));
      l.items.forEach((v, j) => {
        const pl = S.aktiv?.e.id === v.id;
        kinder.push(h("div", { class: "row cols li", tabindex: 0, dataset: { tliste: l.id, titem: j } },
          h("span", { class: "g" }, `${ein}${j === l.items.length - 1 ? "└─" : "├─"}`),
          h("span", { class: `nm ${pl ? "on" : ""}` }, v.t), h("span", { class: "m" }, v.k), h("span", { class: "m r" }, fmt((v.bis - v.von) || v.len))));
      });
    });
    kinder.push(h("div", { class: "gap" }), h("div", { class: "row", tabindex: 0, dataset: { ordner: "y" } }, h("span", { class: "m" }, S.ordnerZu.has("y") ? "▸ " : "▾ "), h("span", { class: "dir" }, "yt-listen/"), h("span", { class: "m" }, S.listenStatus ? `  ${S.listenStatus}` : "")));
    if (!S.ordnerZu.has("y")) (S.listen || []).forEach((l, i) => {
      const last = i === S.listen.length - 1, o = S.offen.get(l.id);
      const umb = S.umb?.art === "l" && S.umb.id === l.id;
      kinder.push(h("div", { class: "row", tabindex: 0, dataset: { liste: l.id } },
        h("span", { class: "g" }, last ? "└─ " : "├─ "), h("span", { class: "m" }, o ? "▾ " : "▸ "),
        umb ? h("input", { id: "umb", class: "umb", value: l.t, "aria-label": "Neuer Listenname" }) : h("span", { class: "nm dir" }, `${l.t}/`),
        h("span", { class: "m" }, l.c ? `  ${l.c}` : "")));
      if (!o) return;
      const ein = last ? "   " : "│  ";
      if (o.status) kinder.push(h("div", { class: "row" }, h("span", { class: "g" }, `${ein}└─ `), h("span", { class: "m" }, o.status)));
      // Titel | Interpret | Zeit als Spalten (gleiche Breiten in jeder Zeile → untereinander)
      o.items.forEach((v, j) => {
        const pl = S.aktiv?.e.id === v.id;
        kinder.push(h("div", { class: "row cols li", tabindex: 0, dataset: { liste: l.id, item: j } },
          h("span", { class: "g" }, `${ein}${j === o.items.length - 1 ? "└─" : "├─"}`),
          h("span", { class: `nm ${pl ? "on" : ""}` }, v.t), h("span", { class: "m" }, v.k), h("span", { class: "m r" }, fmt(v.len))));
      });
    });
    ui.links.replaceChildren(...kinder);
  }

  function bereich(e) {
    if (S.bearbeite === e.eid) {
      return h("span", { class: "rng" }, "[",
        h("input", { id: `von-${e.eid}`, value: fmt(e.von), "aria-label": "Start" }), " → ",
        h("input", { id: `bis-${e.eid}`, value: fmt(e.bis), "aria-label": "Ende" }), "]");
    }
    const gesetzt = e.von > 0 || e.bis < e.len;
    return h("span", { class: `rng ${gesetzt ? "gesetzt" : ""}`, dataset: { rng: e.eid }, title: "Start und Ende setzen (e)" }, `[${fmt(e.von)} → ${fmt(e.bis)}]`);
  }

  function renderRechts() {
    const kinder = [h("div", { class: "sec" }, `queue · ${S.queue.length}`)];
    // Nr | Titel | Interpret | [von → bis] als Spalten
    S.queue.forEach((e, i) => {
      const pl = i === S.ix, umb = S.umb?.art === "q" && S.umb.eid === e.eid;
      kinder.push(h("div", { class: `row cols qu ${i < S.ix ? "vorbei" : ""}`, tabindex: 0, draggable: umb ? false : "true", dataset: { q: i, eid: e.eid } },
        h("span", { class: pl ? "on r" : "m r" }, pl ? `▸${i + 1}` : String(i + 1)),
        umb ? h("input", { id: "umb", class: "umb", value: e.t, "aria-label": "Neuer Titel (leer = Original)" })
          : h("span", { class: `nm ${pl ? "on" : ""}`, title: e.ot ? `original: ${e.ot}` : null }, e.t),
        h("span", { class: "m" }, e.k), bereich(e)));
    });
    if (!S.queue.length) kinder.push(h("div", { class: "m" }, "leer · enter auf einem treffer reiht ihn ein"));
    // tabs (Userscript: unter dem Screen, außerhalb der scrollenden Queue)
    const a = S.aktiv, b = S.vor;
    const tabs = USERSCRIPT ? ui.tabs : h("div", { class: "tabs" }, h("div", { class: "sec" }, "tabs"));
    if (USERSCRIPT) tabs.replaceChildren();
    tabs.append(h("div", { class: "tz" }, h("span", { class: a ? "on" : "m" }, a ? "● tab 1" : "○ tab 1"),
      h("span", { class: "nm" }, a ? a.e.t : "—"), h("span", { class: "m", id: "tab1" }, "")));
    const n = naechsterIndex(), gleich = !b && n !== null && a && S.queue[n].id === a.e.id;
    tabs.append(h("div", { class: "tz" }, h("span", { class: "m" }, "○ tab 2"),
      h("span", { class: "nm" }, b ? b.e.t : gleich ? `gleiches video, springt zu ${fmt(S.queue[n].von)}` : n !== null ? S.queue[n].t : "—"), h("span", { class: "m", id: "tab2" }, "")));
    if (!USERSCRIPT) kinder.push(tabs);
    ui.rechts.replaceChildren(...kinder);
  }

  // Player-Leiste wird einmal gebaut und danach nur noch beschrieben: neu erzeugte Elemente
  // ließen den Balken bei jedem Neuzeichnen springen (Hover-Animation von vorn, Ziehen abgebrochen).
  // Feste Spaltenbreiten (CSS), damit Titel, Zeit oder „loop eintrag“ den Balken nicht verschieben.
  function playerBauen() {
    ui.knopf = h("button", { class: "knopf", onclick: playPause, title: "space", tabindex: -1 });
    ui.ti = h("span", { class: "ti" });
    ui.gespielt = h("div", { class: "gespielt" }); ui.kopf = h("div", { class: "kopf" });
    ui.prog = h("div", { class: "prog", title: "klicken oder ziehen zum springen" }, h("div", { class: "spur" }, ui.gespielt), ui.kopf);
    ui.zeit = h("span", { class: "time" });
    ui.viz = h("span", { class: "viz" }, ...Array.from({ length: 16 }, () => h("i")));
    // Userscript: statt Bass (geht dort nur über die VOL-Kachel) der Screen-Umschalter
    ui.bass = USERSCRIPT ? h("button", { class: "knopf", onclick: screenUmschalten, title: "v · screen: visualizer / video", tabindex: -1 })
      : h("button", { class: "knopf", onclick: bassUmschalten, title: "b · gleicher bass-boost wie die VOL-kachel", tabindex: -1 });
    ui.loop = h("button", { class: "knopf", onclick: loopUmschalten, title: "l", tabindex: -1 });
    ui.player.replaceChildren(ui.knopf, ui.ti, ui.prog, ui.zeit, ui.viz, ui.bass, ui.loop);
  }
  function renderPlayer() {
    if (!ui.prog) playerBauen();
    const e = S.queue[S.ix];
    ui.knopf.textContent = S.spielt ? "❚❚" : "▶";
    ui.ti.replaceChildren(e ? e.t : "—", e?.k ? h("span", { class: "m" }, ` · ${e.k}`) : "");
    if (USERSCRIPT) { ui.bass.textContent = S.screen; ui.bass.classList.toggle("an", S.screen === "video"); }
    else { ui.bass.textContent = `bass ${S.bass === null ? "?" : S.bass ? "an" : "aus"}`; ui.bass.classList.toggle("an", !!S.bass); }
    ui.loop.textContent = `loop ${S.loop}`; ui.loop.classList.toggle("an", S.loop !== "aus");
    balken();
  }

  // Fortschritt über den Bereich des Eintrags [von, bis]: lila = gespielt, weißer Strich = Position.
  // Läuft pro Bildschirm-Frame (flüssig statt Sprünge alle 250 ms). Während Werbung bleibt er stehen.
  let letzteZeit = null;
  function balken() {
    const e = S.queue[S.ix]; if (!e || !ui.prog) return;
    const a = S.aktiv?.e.eid === e.eid ? S.aktiv : null, werbung = a?.werbung;
    const spanne = Math.max(1, e.bis - e.von);
    let t = zieh !== null ? e.von + zieh * spanne : a?.video && a.bereit && !werbung && !a.kurzNachWerbung ? a.video.currentTime : null;
    if (t === null) t = a && letzteZeit?.eid === e.eid ? letzteZeit.t : e.von;
    else if (zieh === null) letzteZeit = { eid: e.eid, t };
    const anteil = Math.min(1, Math.max(0, (t - e.von) / spanne));
    ui.gespielt.style.transform = `scaleX(${anteil})`; ui.kopf.style.left = `${anteil * 100}%`;
    const text = werbung ? "werbung …" : `${fmt(t)} / ${fmt(e.bis)}`;
    if (ui.zeit.textContent !== text) ui.zeit.textContent = text;
  }

  // Tab-Anzeige rechts (Text reicht 4× pro Sekunde)
  function tabStatus() {
    const e = S.queue[S.ix]; if (!e) return;
    const a = S.aktiv?.e.eid === e.eid ? S.aktiv : null;
    const t1 = document.getElementById("tab1"), t2 = document.getElementById("tab2");
    if (t1) t1.textContent = !a ? "" : a.werbung ? "werbung" : !a.bereit ? "lädt" : (S.spielt ? "spielt" : "pause") + (a.lokal ? " · lokal" : "");
    const n = naechsterIndex(), wartet = !S.vor && n !== null && a && S.queue[n].id !== a.e.id;
    if (t2) t2.textContent = wartet ? (restzeit() < Infinity ? `lädt in ${fmt(Math.max(0, restzeit() - VORLAUF))}` : `lädt ${VORLAUF} s vor ende`)
      : !S.vor ? "" : S.vor.werbung ? "werbung (stumm)" : S.vor.bereit ? `${S.vor.lokal ? "lokal" : "geladen"}, wartet bei ${fmt(S.vor.e.von)}` : "lädt";
  }
  setInterval(tabStatus, 250);

  // Ziehen auf der Fortschrittsleiste: Vorschau beim Bewegen, springen beim Loslassen
  // (zieh: siehe oben bei ui)
  const ziehAnteil = ev => { const p = ui.prog.getBoundingClientRect(); return Math.min(1, Math.max(0, (ev.clientX - p.left) / p.width)); };
  document.addEventListener("pointerdown", ev => {
    if (!ev.target.closest(".prog") || !S.aktiv?.video) return;
    ui.prog.setPointerCapture(ev.pointerId); ui.prog.classList.add("zieht");
    zieh = ziehAnteil(ev); balken();
  });
  document.addEventListener("pointermove", ev => { if (zieh !== null) { zieh = ziehAnteil(ev); balken(); } });
  document.addEventListener("pointerup", ev => {
    if (zieh === null) return;
    const e = S.aktiv?.e; zieh = ziehAnteil(ev);
    if (e && S.aktiv.video) S.aktiv.startOk = true;          // eigener Sprung: Startmarken-Wächter aus
    if (e && S.aktiv.video) S.aktiv.video.currentTime =Math.min(e.von + zieh * (e.bis - e.von), e.bis - 0.5);
    zieh = null; ui.prog.classList.remove("zieht"); balken();
  });

  // Visualizer
  const vizDaten = new Uint8Array(32);
  (function zeichnen() {
    balken();
    if (analyser && ui.viz && S.spielt) {
      analyser.getByteFrequencyData(vizDaten);
      [...ui.viz.children].forEach((b, i) => { b.style.height = `${Math.round(vizDaten[i + 1] / 255 * 100)}%`; });
    } else if (ui.viz) [...ui.viz.children].forEach(b => { b.style.height = "0"; });
    if (USERSCRIPT && ui.schirm) { motorPlatz(); if (S.screen === "viz") screenViz(); }
    requestAnimationFrame(zeichnen);
  })();

  // Selektor, der dieselbe Zeile nach dem Neuzeichnen wiederfindet
  const zeilenSel = z => z?.dataset?.eid ? `[data-eid="${z.dataset.eid}"]`
    : z?.dataset?.erg ? `[data-erg="${z.dataset.erg}"]`
    : z?.dataset?.ordner ? `[data-ordner="${z.dataset.ordner}"]`
    : z?.dataset?.sitem ? `[data-strack="${z.dataset.strack}"][data-sitem="${z.dataset.sitem}"]`
    : z?.dataset?.strack ? `[data-strack="${z.dataset.strack}"]:not([data-sitem])`
    : z?.dataset?.titem ? `[data-tliste="${z.dataset.tliste}"][data-titem="${z.dataset.titem}"]`
    : z?.dataset?.tliste ? `[data-tliste="${z.dataset.tliste}"]:not([data-titem])`
    : z?.dataset?.item ? `[data-liste="${z.dataset.liste}"][data-item="${z.dataset.item}"]`
    : z?.dataset?.liste ? `[data-liste="${z.dataset.liste}"]:not([data-item])` : null;

  // Neuzeichnen passiert auch nebenbei (Vorladen, Listen fertig geladen …): offene Eingabefelder
  // behalten dabei Inhalt, Fokus und Cursor, statt auf den alten Wert zurückzuspringen.
  let zeichnet = false;
  function render() {
    const f = document.activeElement;
    const felder = [...document.querySelectorAll(".pane input[id]")].map(i => [i.id, i.value]);
    const feld = f?.matches?.(".pane input[id]") ? { id: f.id, a: f.selectionStart, b: f.selectionEnd } : null;
    const merk = zeilenSel(f);
    zeichnet = true;
    renderBar(); renderLinks(); renderRechts(); renderPlayer();
    for (const [id, v] of felder) { const i = document.getElementById(id); if (i) i.value = v; }
    const neu = feld && document.getElementById(feld.id);
    if (neu) { neu.focus(); neu.setSelectionRange(feld.a, feld.b); }
    else if (S.umb) { const i = document.getElementById("umb"); i?.focus(); i?.select(); }
    else if (S.bearbeite) document.getElementById(`von-${S.bearbeite}`)?.focus();
    else if (S.spielBearbeite) { const i = document.getElementById(`spiel-${S.spielBearbeite}`); i?.focus(); i?.select(); }
    else if (merk && !S.wahl) document.querySelector(merk)?.focus();
    zeichnet = false;
  }

  // ---------- „zur liste“-Auswahl ----------
  function wahlOeffnen(v) {
    if (!angemeldet()) { melden("erst anmelden"); return; }
    if (!S.listen?.length) { melden("keine listen geladen"); return; }
    const ziele = S.listen.filter(l => l.id !== "LL");
    const eingabe = h("input", { placeholder: "neue liste: name + enter", id: "neueliste" });
    const box = h("div", { class: "box" }, h("div", { class: "sec" }, `zur liste · ${v.t}`),
      ...ziele.map(l => h("div", { class: "row", tabindex: 0, dataset: { ziel: l.id } }, h("span", { class: "g" }, "├─ "), h("span", { class: "nm dir" }, `${l.t}/`))),
      eingabe);
    const huelle = h("div", { class: "wahl" }, box);
    const zu = () => { huelle.remove(); S.wahl = null; render(); };
    huelle.addEventListener("keydown", ev => {
      ev.stopPropagation();
      if (ev.key === "Escape") return zu();
      if (ev.key === "Enter") {
        if (ev.target === eingabe) { if (eingabe.value.trim()) { neueListe(eingabe.value.trim(), v); zu(); } return; }
        const z = ev.target.dataset?.ziel; if (z) { zurListe(z, v); zu(); }
      }
      const feld = ev.target === eingabe;                   // im Namensfeld sind j/k Buchstaben
      if (ev.key === "ArrowDown" || (ev.key === "j" && !feld)) { ev.preventDefault(); (ev.target.nextElementSibling || eingabe).focus?.(); }
      if (ev.key === "ArrowUp" || (ev.key === "k" && !feld)) { ev.preventDefault(); ev.target.previousElementSibling?.focus?.(); }
    });
    huelle.addEventListener("click", ev => { if (ev.target === huelle) zu(); const z = ev.target.closest("[data-ziel]")?.dataset.ziel; if (z) { zurListe(z, v); zu(); } });
    S.wahl = huelle; document.body.append(huelle);
    box.querySelector(".row")?.focus();
  }

  // ---------- Eingabe ----------
  const stampVideo = (tr, st) => ({ id: tr.id, t: stampName(tr, st), ...(st.n ? { ot: tr.t } : {}), k: tr.k, len: tr.len, von: st.von, bis: st.von + spielzeit(st) });
  const videoVon = r => r?.dataset.sitem !== undefined ? (tr => { const st = tr?.items.find(x => x.sid === r.dataset.sitem); return st && stampVideo(tr, st); })(sTrack(r.dataset.strack))
    : r?.dataset.erg !== undefined ? S.erg[+r.dataset.erg]
    : r?.dataset.titem !== undefined ? tListe(r.dataset.tliste)?.items[+r.dataset.titem]
    : r?.dataset.item !== undefined ? S.offen.get(r.dataset.liste)?.items[+r.dataset.item]
    : r?.dataset.eid ? S.queue.find(e => e.eid === r.dataset.eid) : null;

  // Zuletzt fokussierte Zeile je Seite: ←/→ springt dorthin zurück statt an den Anfang
  const zuletzt = new Map();
  document.addEventListener("focusin", ev => {
    const p = ev.target.closest?.(".pane"), sel = zeilenSel(ev.target);
    if (p && sel) zuletzt.set(p, sel);
  });
  const geheZuSeite = p => (zuletzt.has(p) && p.querySelector(zuletzt.get(p)) || p.querySelector(".row[tabindex='0']"))?.focus();

  const hoch = t => t === "ArrowUp" || t === "k", runter = t => t === "ArrowDown" || t === "j";
  // Strg+K: zur normalen YouTube-Ansicht, mit dem laufenden Video an der aktuellen Stelle (z. B. um
  // dort ein Captcha zu lösen). Strg+K dort führt zurück (umschalten.js); die Queue bleibt in localStorage.
  window.addEventListener("keydown", ev => {
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey || ev.code !== "KeyK") return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    const e = S.aktiv?.e || S.queue[S.ix], t = Math.floor(S.aktiv?.video?.currentTime ?? e?.von ?? 0);
    location.href = e ? `/watch?v=${encodeURIComponent(e.id)}&t=${t}s` : "/";
  }, true);
  document.addEventListener("keydown", ev => {
    if (S.wahl) return;
    const imFeld = ev.target.tagName === "INPUT";
    if (imFeld && S.umb && ev.target.id === "umb") {
      if (ev.key === "Enter") { ev.preventDefault(); umbenennen(ev.target.value); }
      if (ev.key === "Escape") { ev.preventDefault(); umbenennenAbbrechen(); }
      return;
    }
    if (imFeld && S.spielBearbeite && ev.target.id === `spiel-${S.spielBearbeite}`) {
      if (ev.key === "Enter") spielzeitSpeichern(S.spielBearbeite);
      if (ev.key === "Escape") { const sid = S.spielBearbeite; S.spielBearbeite = null; render(); fokus(`[data-sitem="${sid}"]`); }
      return;
    }
    if (imFeld && S.bearbeite && ev.target.id.endsWith(S.bearbeite)) {
      if (ev.key === "Enter") bereichSpeichern(S.bearbeite);
      if (ev.key === "Escape") { const eid = S.bearbeite; S.bearbeite = null; render(); fokus(`[data-eid="${eid}"]`); }
      return;
    }
    // Shift+Alt+D: ganze Queue laden + in favs
    if (ev.code === "KeyD" && ev.shiftKey && ev.altKey && !ev.ctrlKey && !ev.metaKey) {
      ev.preventDefault();
      if (!ev.repeat) queueLaden();
      return;
    }
    // Shift+Alt+L: ganze Queue als Tile-Liste, auch aus dem Suchfeld (ev.code: Taste unabhängig von Shift/Alt)
    if (ev.code === "KeyL" && ev.shiftKey && ev.altKey && !ev.ctrlKey && !ev.metaKey) {
      ev.preventDefault();
      if (!ev.repeat) queueAlsListe();
      return;
    }
    if (imFeld) return;
    // Browser-Kürzel (Strg+R, Strg+L …) nicht als eigene Tasten werten; Alt nur für Alt+↑/↓
    const taste = ev.key === "J" || ev.key === "K" ? ev.key.toLowerCase() : ev.key;   // Shift+J/K wie j/k
    if (ev.ctrlKey || ev.metaKey || (ev.altKey && !hoch(taste) && !runter(taste))) return;
    const r = ev.target.closest?.(".row");
    const v = videoVon(r);
    const q = r?.dataset.q !== undefined ? +r.dataset.q : null;
    if (taste !== "x" && taste !== "Backspace" && taste !== "Delete") S.xBestaetigen = null;   // „x x“ / „⌫ ⌫“ nur direkt hintereinander
    // Gedrückt halten wiederholt nur das Bewegen, keine Aktionen (sonst z. B. 20× eingereiht)
    if (ev.repeat && !hoch(taste) && !runter(taste)) { if (taste === " ") ev.preventDefault(); return; }
    if (taste === "/") { ev.preventDefault(); ui.eingabe.focus(); ui.eingabe.select(); return; }
    if (taste === " ") { ev.preventDefault(); playPause(); return; }
    if (taste === "l") { loopUmschalten(); return; }
    if (taste === "b") { bassUmschalten(); return; }
    if (taste === "v" && USERSCRIPT) { screenUmschalten(); return; }
    if (hoch(taste) || runter(taste)) {
      ev.preventDefault();
      if (ev.altKey || ev.shiftKey) {                         // Shift/Alt + ↑/↓/j/k: Eintrag verschieben
        if (q === null || q === S.ix) return;
        const eid = S.queue[q].eid; verschiebe(q, q + (hoch(taste) ? -1 : 1)); fokus(`[data-eid="${eid}"]`);
        return;
      }
      const alle = [...(r?.closest(".pane") || ui.links).querySelectorAll(".row[tabindex='0']")];
      const i = alle.indexOf(r);
      alle[runter(taste) ? Math.min(alle.length - 1, i + 1) : Math.max(0, i - 1)]?.focus();
      return;
    }
    if (taste === "ArrowRight" || taste === "ArrowLeft") {       // zwischen links (suche/listen) und rechts (queue)
      ev.preventDefault();
      geheZuSeite(taste === "ArrowRight" ? ui.rechts : ui.links);
      return;
    }
    if (!r) return;
    const listenZeile = r.dataset.liste && r.dataset.item === undefined;
    const tZeile = r.dataset.tliste && r.dataset.titem === undefined;
    const sZeile = r.dataset.strack && r.dataset.sitem === undefined;
    if (taste === "Enter" && ev.shiftKey && (tZeile || listenZeile)) listeEinreihen(r);
    else if (taste === "Enter") {
      if (q !== null) spielenAb(q);
      else if (r.dataset.ordner) ordnerUmschalten(r.dataset.ordner);
      else if (sZeile) sTrackOeffnen(r.dataset.strack);
      else if (tZeile) tListeOeffnen(r.dataset.tliste);
      else if (listenZeile) listeOeffnen(r.dataset.liste);
      else if (v) alsNaechstes(v);
    } else if (taste === "F2") {
      ev.preventDefault();
      if (q !== null) umbenennenStart({ art: "q", eid: S.queue[q].eid });
      else if (r.dataset.sitem) umbenennenStart({ art: "s", id: r.dataset.strack, sid: r.dataset.sitem });
      else if (tZeile) umbenennenStart({ art: "t", id: r.dataset.tliste });
      else if (listenZeile) umbenennenStart({ art: "l", id: r.dataset.liste });
    }
    else if (taste === "n" && v && q === null) alsNaechstes(v);
    else if (taste === "m" && v && q === null) anhaengen(v);
    else if (taste === "p" && sZeile) {                        // alle Timestamps des Tracks einreihen
      const tr = sTrack(r.dataset.strack);
      einreihen(tr.items.map(st => eintrag(stampVideo(tr, st))));
      melden(`${tr.items.length} timestamps eingereiht`);
    }
    else if (taste === "e" && r.dataset.sitem) { ev.preventDefault(); S.spielBearbeite = r.dataset.sitem; render(); }   // sonst landet das e im Feld
    else if (taste === "p" && (tZeile || listenZeile)) listeEinreihen(r);   // ganze Liste einreihen
    else if (taste === "a" && v) wahlOeffnen(v);
    else if (taste === "d" && q !== null) verdoppeln(q);
    else if (taste === "e" && q !== null) { S.bearbeite = S.queue[q].eid; render(); }
    else if ((taste === "Delete" || taste === "Backspace") && q !== null) entfernen(q);
    // ⌫ löscht Timestamps und Einträge aus Tile-Listen sofort (nur lokal); YouTube-Listen wie x: zweimal
    else if ((taste === "Delete" || taste === "Backspace") && r.dataset.sitem) { ev.preventDefault(); stampLoeschen(r.dataset.strack, r.dataset.sitem); }
    else if ((taste === "Delete" || taste === "Backspace") && r.dataset.titem !== undefined) { ev.preventDefault(); ausTListe(r.dataset.tliste, +r.dataset.titem); }
    else if ((taste === "Delete" || taste === "Backspace") && r.dataset.item !== undefined && v) {
      ev.preventDefault();
      const key = `${r.dataset.liste}/${v.set || v.id}`;
      if (S.xBestaetigen === key) { S.xBestaetigen = null; ausListe(r.dataset.liste, v); }
      else { S.xBestaetigen = key; melden("nochmal ⌫: aus der youtube-liste entfernen"); }
    }
    else if (taste === "x" && r.dataset.strack) {              // nur lokal, trotzdem zweimal: x x
      const key = `s/${r.dataset.strack}/${r.dataset.sitem ?? ""}`;
      if (S.xBestaetigen !== key) { S.xBestaetigen = key; melden(sZeile ? "nochmal x: alle timestamps des tracks löschen" : "nochmal x: timestamp löschen"); return; }
      S.xBestaetigen = null;
      stampLoeschen(r.dataset.strack, r.dataset.sitem);
    }
    else if (taste === "x" && r.dataset.tliste) {              // nur lokal, trotzdem zweimal: x x
      const key = `t/${r.dataset.tliste}/${r.dataset.titem ?? ""}`;
      if (S.xBestaetigen !== key) { S.xBestaetigen = key; melden(tZeile ? "nochmal x: tile-liste löschen" : "nochmal x: aus der tile-liste entfernen"); return; }
      S.xBestaetigen = null;
      if (tZeile) tListeLoeschen(r.dataset.tliste); else ausTListe(r.dataset.tliste, +r.dataset.titem);
    }
    else if (taste === "x" && r.dataset.item !== undefined && v) {
      const key = `${r.dataset.liste}/${v.set || v.id}`;
      if (S.xBestaetigen === key) { S.xBestaetigen = null; ausListe(r.dataset.liste, v); }
      else { S.xBestaetigen = key; melden("nochmal x: aus der youtube-liste entfernen"); }
    }
  });

  // Klicks auf die Player-Leiste nehmen der Zeile den Fokus nicht weg (Tasten wirken weiter dort)
  document.addEventListener("mousedown", ev => { if (ev.target.closest(".player")) ev.preventDefault(); });

  document.addEventListener("click", ev => {
    if (S.wahl) return;
    if (ev.target.closest(".prog")) return;                  // springen: siehe pointerdown/-up
    const rng = ev.target.closest("[data-rng]");
    if (rng) { S.bearbeite = rng.dataset.rng; render(); return; }
    const r = ev.target.closest(".row"); if (!r || ev.target.tagName === "INPUT") return;
    const listenName = (r.dataset.tliste && r.dataset.titem === undefined) || (r.dataset.liste && r.dataset.item === undefined);
    if (listenName && ev.detail > 1) return;                 // zweiter Klick eines Doppelklicks: nicht wieder zuklappen
    if (r.dataset.ordner) ordnerUmschalten(r.dataset.ordner);
    else if (r.dataset.strack && r.dataset.sitem === undefined) sTrackOeffnen(r.dataset.strack);
    else if (r.dataset.tliste && r.dataset.titem === undefined) tListeOeffnen(r.dataset.tliste);
    else if (r.dataset.liste && r.dataset.item === undefined) listeOeffnen(r.dataset.liste);
    else if (r.dataset.q !== undefined) r.focus();
    else { const v = videoVon(r); if (v) alsNaechstes(v); }
  });
  document.addEventListener("dblclick", ev => {
    const r = ev.target.closest(".row"); if (!r || ev.target.tagName === "INPUT") return;
    if (r.dataset.q !== undefined) spielenAb(+r.dataset.q);
    else if ((r.dataset.tliste && r.dataset.titem === undefined) || (r.dataset.liste && r.dataset.item === undefined)) listeEinreihen(r);
  });
  // Wegklicken speichert, der Fokus bleibt auf der angeklickten Zeile. Nicht beim Neuzeichnen und
  // nicht, wenn nur das Fenster den Fokus verliert (erst danach prüfbar, daher setTimeout).
  document.addEventListener("focusout", ev => {
    if (zeichnet || ev.target.tagName !== "INPUT") return;
    const feld = ev.target, ziel = zeilenSel(ev.relatedTarget);
    setTimeout(() => {
      if (!document.hasFocus()) return;
      const jetzt = document.activeElement?.id || "";
      if (S.umb && feld.id === "umb" && jetzt !== "umb") umbenennen(feld.value, ziel);
      else if (S.bearbeite && feld.id.endsWith(S.bearbeite) && !jetzt.endsWith(S.bearbeite)) bereichSpeichern(S.bearbeite, ziel);
      else if (S.spielBearbeite && feld.id === `spiel-${S.spielBearbeite}` && jetzt !== feld.id) spielzeitSpeichern(S.spielBearbeite, ziel);
    }, 0);
  });

  // Drag & Drop in der Queue (auch HEAD)
  let gezogen = -1;
  document.addEventListener("dragstart", ev => {
    const r = ev.target.closest?.("[data-q]"); if (!r) return;
    gezogen = +r.dataset.q; r.classList.add("drag"); ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", r.dataset.q);
  });
  document.addEventListener("dragover", ev => {
    const r = ev.target.closest?.("[data-q]"); if (gezogen < 0 || !r) return;
    ev.preventDefault();
    document.querySelectorAll(".ziel").forEach(x => x.classList.remove("ziel"));
    r.classList.add("ziel");
  });
  document.addEventListener("drop", ev => {
    const r = ev.target.closest?.("[data-q]"); if (gezogen < 0 || !r) return;
    ev.preventDefault(); const g = gezogen; gezogen = -1; verschiebe(g, +r.dataset.q);
  });
  document.addEventListener("dragend", () => { gezogen = -1; document.querySelectorAll(".drag,.ziel").forEach(x => x.classList.remove("drag", "ziel")); });

  // ---------- Start ----------
  aufbauen();
  render();
  listenLaden();
  if (!USERSCRIPT) bassBefehl("status");
  videoAusAdresse();
  ui.eingabe.focus();
})();

// SAOS YT lokal: spielt die von SAOS YT geladenen Tracks aus ~/Musik/YT (Fav bzw. >5× gehört).
// Die Liste kommt aus liste.js (SAOS_LISTE = {ordner, dateien}), die saos-ytl bei jedem Start neu schreibt;
// r lädt neu. Dateinamen: „Titel [ID]“ bzw. „Titel [ID 0:15-3:30]“ (Ausschnitt).
(() => {
  const L = window.SAOS_LISTE || { ordner: "", dateien: [] };
  const h = (tag, a = {}, ...kinder) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(a)) {
      if (v == null || v === false) continue;
      if (k === "dataset") Object.assign(el.dataset, v); else if (k.startsWith("on")) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v);
    }
    el.append(...kinder.flat().filter(k => k != null && k !== false));
    return el;
  };
  const fmt = s => { if (!Number.isFinite(s)) return "–"; s = Math.max(0, Math.floor(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

  const basis = /^[A-Za-z]:\//.test(L.ordner)
    ? "file:///" + L.ordner.slice(0, 2) + L.ordner.slice(2).split("/").map(encodeURIComponent).join("/")
    : "file://" + L.ordner.split("/").map(encodeURIComponent).join("/");
  const tracks = L.dateien.map((d, i) => {
    // Unter Windows steht im Dateinamen „꞉“ (U+A789) statt „:“ (verbotenes Zeichen), der Ordner ist „C:/…“
    const m = /^(.*?)\s*\[([A-Za-z0-9_-]{11})(?: (\d+[:꞉]\d\d-\d+[:꞉]\d\d))?\]\.[^.]+$/.exec(d);
    return { i, datei: d, t: m ? m[1] : d.replace(/\.[^.]+$/, ""), bereich: (m?.[3] || "").replaceAll("꞉", ":"), url: basis + "/" + encodeURIComponent(d) };
  });
  const gespeichert = (() => { try { return JSON.parse(localStorage.getItem("saos-ytl") || "{}"); } catch { return {}; } })();
  const S = { filter: "", aktiv: null, loop: gespeichert.loop || "alle", zufall: !!gespeichert.zufall, status: "" };
  const merken = () => { try { localStorage.setItem("saos-ytl", JSON.stringify({ loop: S.loop, zufall: S.zufall, zuletzt: S.aktiv?.datei })); } catch {} };
  const audio = new Audio();

  const sichtbar = () => { const f = S.filter.toLowerCase(); return tracks.filter(t => !f || t.t.toLowerCase().includes(f)); };

  function spielen(t) {
    if (!t) return;
    S.aktiv = t; audio.src = t.url; audio.play().catch(e => melden(`spielt nicht: ${e.message}`));
    merken(); render();
  }
  function naechster(richtung = 1) {
    const l = sichtbar(); if (!l.length) return null;
    if (S.zufall && l.length > 1) { let n; do n = l[Math.floor(Math.random() * l.length)]; while (n === S.aktiv); return n; }
    const i = l.indexOf(S.aktiv);
    if (i < 0) return l[0];
    const j = i + richtung;
    if (j >= 0 && j < l.length) return l[j];
    return S.loop === "alle" ? l[(j + l.length) % l.length] : null;
  }
  audio.addEventListener("ended", () => {
    if (S.loop === "eins") { audio.currentTime = 0; audio.play(); return; }
    const n = naechster(); if (n) spielen(n); else render();
  });
  audio.addEventListener("error", () => melden(`kann ${S.aktiv?.datei || "datei"} nicht abspielen`));
  for (const ev of ["play", "pause", "loadedmetadata"]) audio.addEventListener(ev, () => renderPlayer());
  audio.addEventListener("timeupdate", fortschritt);

  function playPause() {
    if (!S.aktiv) { spielen(sichtbar()[0]); return; }
    if (audio.paused) audio.play(); else audio.pause();
  }
  let meldeUhr;
  function melden(m) { S.status = m; clearTimeout(meldeUhr); meldeUhr = setTimeout(() => { S.status = ""; renderPlayer(); }, 4000); renderPlayer(); }

  // ---------- Anzeige ----------
  const ui = {};
  ui.filter = h("input", { placeholder: "filter … ( / )", spellcheck: "false", oninput: () => { S.filter = ui.filter.value; renderListe(); } });
  ui.bar = h("div", { class: "bar" }, h("span", { class: "p" }, "yt/lokal"), ui.filter,
    h("span", { class: "k" }, h("b", {}, "enter"), " spielen  ", h("b", {}, "space"), " pause  ", h("b", {}, "n/p"), " weiter/zurück  ", h("b", {}, "←/→"), " 5 s  ", h("b", {}, "s"), " zufall  ", h("b", {}, "l"), " loop  ", h("b", {}, "r"), " neu einlesen"));
  ui.liste = h("div", { class: "liste" });
  ui.titel = h("span", { class: "titel" }); ui.zeit = h("span", { class: "m" }); ui.modus = h("span", { class: "k" });
  ui.gespielt = h("div", { class: "gespielt" }); ui.kopf = h("div", { class: "kopf" });
  ui.prog = h("div", { class: "prog", title: "klicken zum springen" }, h("div", { class: "spur" }), ui.gespielt, ui.kopf);
  ui.status = h("div", { class: "status" });
  ui.player = h("div", { class: "player" }, h("div", { class: "zeile" }, ui.titel, ui.zeit, ui.modus), ui.prog, ui.status);
  document.body.append(ui.bar, ui.liste, ui.player);

  ui.prog.addEventListener("click", ev => {
    if (!Number.isFinite(audio.duration)) return;
    const r = ui.prog.getBoundingClientRect();
    audio.currentTime = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * audio.duration;
  });

  function renderListe() {
    const l = sichtbar(), fokusDatei = document.activeElement?.dataset?.datei;
    ui.liste.replaceChildren(
      h("div", { class: "sec" }, `~/Musik/YT · ${tracks.length} tracks${S.filter ? ` · ${l.length} gefiltert` : ""}`),
      h("div", { class: "row hd" }, h("span", {}, "#"), h("span", {}, "titel"), h("span", {}, "ausschnitt"), h("span", {}, "")),
      ...(l.length ? l.map((t, j) => h("div", {
        class: "row" + (t === S.aktiv ? " on" : ""), tabindex: 0, dataset: { datei: t.datei },
        ondblclick: () => spielen(t), onclick: ev => ev.currentTarget.focus(),
      }, h("span", { class: "n m" }, t === S.aktiv ? (audio.paused ? "‖" : "▶") : String(j + 1)), h("span", { class: "t" }, t.t), h("span", { class: "m" }, t.bereich || "ganz"), h("span", {})))
      : [h("div", { class: "leer" }, tracks.length ? "nichts passt zum filter" : "noch nichts geladen – favs und tracks ab dem 6. durchlauf landen in ~/Musik/YT")]));
    if (fokusDatei) [...ui.liste.querySelectorAll(".row[data-datei]")].find(r => r.dataset.datei === fokusDatei)?.focus({ preventScroll: true });
  }
  function fortschritt() {
    const d = audio.duration, a = Number.isFinite(d) && d > 0 ? audio.currentTime / d : 0;
    ui.gespielt.style.transform = `scaleX(${a})`; ui.kopf.style.left = `${a * 100}%`;
    ui.zeit.textContent = S.aktiv ? `${fmt(audio.currentTime)} / ${fmt(d)}` : "";
  }
  function renderPlayer() {
    ui.titel.textContent = S.aktiv ? `${audio.paused ? "‖" : "▶"} ${S.aktiv.t}${S.aktiv.bereich ? `  (${S.aktiv.bereich})` : ""}` : "–";
    ui.modus.textContent = `loop: ${S.loop}${S.zufall ? " · zufall" : ""}`;
    ui.status.textContent = S.status;
    fortschritt();
    const on = ui.liste.querySelector(".row.on .n"); if (on) on.textContent = audio.paused ? "‖" : "▶";
  }
  function render() { renderListe(); renderPlayer(); }

  // ---------- Tasten ----------
  document.addEventListener("keydown", e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const imFilter = e.target === ui.filter;
    if (imFilter) {
      if (e.key === "Escape") { ui.filter.value = ""; S.filter = ""; renderListe(); ui.liste.querySelector(".row[data-datei]")?.focus(); }
      if (e.key === "Enter" || e.key === "ArrowDown") { e.preventDefault(); ui.liste.querySelector(".row[data-datei]")?.focus(); }
      return;
    }
    const zeilen = [...ui.liste.querySelectorAll(".row[data-datei]")], i = zeilen.indexOf(document.activeElement);
    const geh = j => { const z = zeilen[Math.max(0, Math.min(zeilen.length - 1, j))]; z?.focus(); z?.scrollIntoView({ block: "nearest" }); };
    const k = e.key;
    if (k === "ArrowDown" || k === "j") geh(i + 1);
    else if (k === "ArrowUp" || k === "k") geh(i - 1);
    else if (k === "Home" || k === "g") geh(0);
    else if (k === "End" || k === "G") geh(zeilen.length - 1);
    else if (k === "Enter") { const t = tracks.find(t => t.datei === document.activeElement?.dataset?.datei); if (t) spielen(t); }
    else if (k === " ") playPause();
    else if (k === "n") spielen(naechster(1));
    else if (k === "p") { if (audio.currentTime > 3) audio.currentTime = 0; else spielen(naechster(-1)); }
    else if (k === "ArrowRight") audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 5);
    else if (k === "ArrowLeft") audio.currentTime = Math.max(0, audio.currentTime - 5);
    else if (k === "s") { S.zufall = !S.zufall; merken(); renderPlayer(); }
    else if (k === "l") { S.loop = { alle: "eins", eins: "aus", aus: "alle" }[S.loop]; merken(); renderPlayer(); }
    else if (k === "r") location.reload();
    else if (k === "/") ui.filter.focus();
    else return;
    e.preventDefault();
  });

  render();
  const zuletzt = tracks.find(t => t.datei === gespeichert.zuletzt);
  (ui.liste.querySelector(zuletzt ? `.row[data-datei="${CSS.escape(zuletzt.datei)}"]` : ".row[data-datei]") || ui.filter).focus();
})();

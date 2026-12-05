# SAOS YT

**[English](#english) · [Deutsch](#deutsch)**

A keyboard-driven YouTube music player in its own window. It has no thumbnails, no recommendations and no ads, and it plays your queue without gaps.

![SAOS YT: Suche als Tabelle, Queue mit Bereichen je Eintrag, zwei Player-Tabs](docs/screen.png)

> **Windows-Port: [github.com/Saos-EBB/myTube-windows](https://github.com/Saos-EBB/myTube-windows).** Dieses Repo ist ein Windows-Ableger von [Saos-EBB/mytube-3](https://github.com/Saos-EBB/mytube-3). Die Linux-Teile (`bin/`, `install.sh`) sind unverändert, die Windows-Teile liegen in `win/`. Siehe [Windows](#windows).

---

## Windows

Die Erweiterung läuft auf Windows unverändert in Brave. Neu ist nur, was drumherum auf dem System passiert:

| Linux | Windows (`win/`) |
|---|---|
| `install.sh` | `win\install.cmd`: registriert den Native-Host in der Registry, installiert `pycaw`, legt Startmenü-Einträge an |
| `saos-yt` / `saos-ytl` (Hyprland) | Startmenü **SAOS YT** (`Strg+Alt+Y`) und **SAOS YT lokal** (`Strg+Alt+Umschalt+Y`), beide über `win\saos-yt.py`. Läuft das Fenster schon, wird es nach vorne geholt. |
| `saos-bass-host` | `win\saos-host.py`, gleiches Protokoll |
| Bass-Boost über PipeWire, systemweit | gleicher Filter (−5 dB, Low-Shelf 100 Hz +9 dB), aber in der WebAudio-Kette von `app.js`, wirkt also **nur auf YT** |
| Meta+F1 über `saos-yt-mark` | Tastatur-Hook im Host (aktiv, solange YT offen ist). Schluckt F1, damit die Windows-Hilfe nicht aufgeht |
| Kopfhörer über `pactl` | Core Audio: aktives Ausgabegerät mit Bauform Kopfhörer/Headset (Klinke und Bluetooth) |
| `notify-send` | Windows-Toast |
| `~/Musik/YT`, Symlink | Windows-Musikordner `\YT`, Junction `apps\yt-skin\lokal` |

In Dateinamen steht `꞉` (U+A789) statt `:`, weil Windows `:` nicht erlaubt, zum Beispiel `Titel [ID 0꞉15-3꞉30].opus`. Beide Player erkennen beide Schreibweisen.

**Voraussetzungen:** Brave, Python 3, dazu per winget: `winget install yt-dlp.yt-dlp Gyan.FFmpeg OpenJS.NodeJS`

**Installation:**

```bat
git clone https://github.com/Saos-EBB/myTube-windows.git %USERPROFILE%\dev\saos-yt
%USERPROFILE%\dev\saos-yt\win\install.cmd
```

Danach `brave://extensions` öffnen, den **Entwicklermodus** einschalten, **Entpackte Erweiterung laden** wählen und `apps\yt-skin` auswählen. Die ID, die Brave dort anzeigt, muss mit der übereinstimmen, die `install.cmd` ausgibt. Wenn du das Repo verschiebst, `install.cmd` erneut ausführen und die Erweiterung neu laden.

Upstream-Änderungen holen: `git pull upstream main` (der Remote `upstream` zeigt auf mytube-3, Pushen ist dort abgeschaltet).

---

## English

### What it does

SAOS YT is a Brave/Chromium extension. It replaces `youtube.com/robots.txt` with its own interface. That page is on YouTube's origin, so your login, search and playlists work, but none of YouTube's own JavaScript runs there. Playback happens in two hidden `/watch` iframes, and the sound goes through WebAudio.

- **Search as a table.** Results show as plain rows (title, channel, length) instead of a thumbnail wall.
- **Your account playlists as a tree.** Open a playlist, queue all of it or single tracks, and add or remove tracks.
- **Queue with a start/end range per entry.** You can put the same track in the queue several times with different ranges, which works well for DJ sets and favourite parts. It supports drag & drop, moving entries with Shift+↑/↓, duplicating, renaming and three loop modes (off / entry / queue).
- **Gapless playback.** The next entry is preloaded muted in a second hidden player and waits at its start mark.
- **Visualizer** in the player bar.
- **Local lists and favs.** "Tile lists" stay in the browser only and are never sent to YouTube. A renamed queue entry goes into `favs`, range included.
- **Auto-download.** Favs and tracks played more than 5 times are downloaded with `yt-dlp` as Opus with cover and metadata into `~/Music/YT` (your XDG music folder). Only the range is kept, and nothing is downloaded twice. After that the track plays from the local file instead of streaming. **Shift+Alt+D** downloads the whole queue.
- **Global timestamps.** **Meta+F1** works from any window. The first press marks a start and the second marks the end. The result is saved as a timestamp under the track, and you can queue it later.
- **System bass boost.** The `b` key switches on a PipeWire filter (−5 dB pre-gain, +9 dB low shelf at 100 Hz) that applies to the whole system.
- **Headphone awareness.** Unplugging headphones (jack or Bluetooth) pauses playback, and plugging them back in resumes it.
- **Ctrl+K** switches between normal YouTube and SAOS YT. The video you are watching is queued next.
- **Local player** (`saos-ytl`) plays everything in `~/Music/YT` offline.
- **Userscript build.** On machines without the extension, you can use the userscript instead. It has no bass and no downloads, but adds a video/visualizer screen.

### Requirements

- Linux with **Brave** (other Chromium browsers work with a different `--browser-dir`)
- `python3`, `yt-dlp`, `ffmpeg`, `node` (yt-dlp uses it as JS runtime)
- PipeWire with `pactl`, plus `jq`, `notify-send` and `xdg-user-dir`
- **Hyprland** for the launcher (`saos-yt`, `saos-ytl`) and the Meta+F1 hotkey (`saos-yt-mark`). It also works without Hyprland if you open `brave --app=https://www.youtube.com/robots.txt` yourself.

### Install

```bash
git clone https://github.com/Saos-EBB/mytube-3.git ~/dev/saos-yt
cd ~/dev/saos-yt
./install.sh
```

`install.sh` links `bin/*` into `~/.local/bin`. It also registers the native messaging host for Brave. The extension ID of an unpacked extension depends only on its path, so the script computes it for you.

Next, open `brave://extensions`, enable **Developer mode**, choose **Load unpacked** and pick `apps/yt-skin`. Log in to YouTube in the same Brave profile. Brave Shields block the ads.

If you move the repo, run `./install.sh` again and reload the extension.

Hyprland keybinds (example):

```ini
bind = SUPER, Y, exec, ~/.local/bin/saos-yt            # open / focus SAOS YT
bind = SUPER SHIFT, Y, exec, ~/.local/bin/saos-ytl     # local player
bind = SUPER, F1, exec, ~/.local/bin/saos-yt-mark      # timestamp start/end
exec-once = ~/.local/bin/saos-bassboost wiederherstellen   # restore bass boost after login
```

**Userscript:** `apps/yt-skin/userscript-bauen [target.user.js]` builds `YouTubeScript.user.js` for Tampermonkey or Violentmonkey.

### Keys

| Key | Action |
|---|---|
| `/` | search |
| `↑ ↓` / `j k` | move between rows |
| `← →` | switch between left side (search/lists) and queue |
| `Enter` | play from here / open list / queue next |
| `n` / `m` | queue next / append to the end |
| `a` | add to a playlist |
| `p` / `Shift+Enter` | queue the whole list |
| `d` | duplicate entry |
| `e` | edit range `[from → to]` |
| `F2` | rename (queue entry → saved in favs) |
| `Shift/Alt + ↑ ↓` | move queue entry |
| `⌫` / `x x` | remove (YouTube playlists need a second press) |
| `Space` | play / pause |
| `l` | loop: off / entry / queue |
| `b` | bass boost on/off |
| `Shift+Alt+L` | save the queue as a local list |
| `Shift+Alt+D` | download the whole queue and add it to favs |
| `Meta+F1` | timestamp start/end (from anywhere) |
| `Ctrl+K` | switch between YouTube and SAOS YT |

### Troubleshooting

- **It says "loading" forever and nothing plays.** YouTube is probably showing a captcha for your IP, and the hidden player can't show it. To check, run `curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" "https://www.youtube.com/watch?v=dQw4w9WgXcQ"`. If you get a 302 to `/sorry`, solve the captcha in a normal Brave tab.
- **Bass, Meta+F1 or downloads don't react.** Run `./install.sh` again and reload the extension in `brave://extensions`.

> SAOS YT uses YouTube's internal web endpoints. It is an unofficial personal project and may break when YouTube changes things.

---

## Deutsch

### Was es kann

SAOS YT ist eine Brave/Chromium-Erweiterung. Sie ersetzt `youtube.com/robots.txt` durch eine eigene Oberfläche. Die Seite liegt auf YouTubes Origin, also funktionieren Login, Suche und Playlists, aber YouTubes eigenes JavaScript läuft dort nicht. Abgespielt wird in zwei unsichtbaren `/watch`-iframes, der Ton läuft über WebAudio.

- **Suche als Tabelle.** Ergebnisse kommen als schlichte Zeilen (Titel, Kanal, Länge) statt als Thumbnail-Wand.
- **Konto-Playlists als Baum.** Du kannst eine Playlist aufklappen, ganz oder einzeln einreihen und Titel hinzufügen oder entfernen.
- **Queue mit Start/Ende je Eintrag.** Derselbe Track kann mehrfach mit verschiedenen Bereichen in der Queue stehen, praktisch für DJ-Sets und Lieblingsstellen. Dazu gibt es Drag & Drop, Verschieben mit Shift+↑/↓, Doppeln, Umbenennen und drei Loop-Modi (aus / Eintrag / Queue).
- **Nahtlose Übergänge.** Der nächste Eintrag wird stumm in einem zweiten Player vorgeladen und wartet an seiner Startmarke.
- **Visualizer** in der Player-Leiste.
- **Lokale Listen und Favs.** „Tile-Listen“ bleiben nur im Browser und gehen nie an YouTube. Ein umbenannter Queue-Eintrag landet mit Bereich in `favs`.
- **Auto-Download.** Favs und Tracks, die öfter als 5-mal gehört wurden, lädt `yt-dlp` als Opus mit Cover und Metadaten nach `~/Musik/YT` (dein XDG-Musikordner). Nur der Bereich wird behalten, nichts wird doppelt geladen. Danach spielt der Track aus der lokalen Datei statt über den Stream. **Shift+Alt+D** lädt die ganze Queue.
- **Globale Timestamps.** **Meta+F1** geht aus jedem Fenster. Der erste Druck setzt den Anfang, der zweite das Ende. Das Ergebnis wird als Timestamp unter dem Track gespeichert und lässt sich später einreihen.
- **System-Bass-Boost.** Die Taste `b` schaltet einen PipeWire-Filter (−5 dB Vorverstärkung, +9 dB Low-Shelf bei 100 Hz) für das ganze System.
- **Kopfhörer-Erkennung.** Kopfhörer raus (Klinke oder Bluetooth) pausiert, wieder rein spielt weiter.
- **Strg+K** schaltet zwischen normalem YouTube und SAOS YT um. Das gerade offene Video wird als nächstes eingereiht.
- **Lokaler Player** (`saos-ytl`) spielt alles aus `~/Musik/YT` offline.
- **Userscript-Fassung.** Auf Rechnern ohne die Erweiterung geht das Userscript. Es hat keinen Bass und keine Downloads, dafür einen Screen mit Video oder Visualizer.

### Voraussetzungen

- Linux mit **Brave** (andere Chromium-Browser gehen mit `--browser-dir`)
- `python3`, `yt-dlp`, `ffmpeg`, `node` (yt-dlp nutzt es als JS-Runtime)
- PipeWire mit `pactl`, dazu `jq`, `notify-send` und `xdg-user-dir`
- **Hyprland** für den Starter (`saos-yt`, `saos-ytl`) und den Hotkey Meta+F1 (`saos-yt-mark`). Ohne Hyprland geht es auch, wenn du `brave --app=https://www.youtube.com/robots.txt` selbst öffnest.

### Installation

```bash
git clone https://github.com/Saos-EBB/mytube-3.git ~/dev/saos-yt
cd ~/dev/saos-yt
./install.sh
```

`install.sh` verlinkt `bin/*` nach `~/.local/bin`. Außerdem registriert es den Native-Messaging-Host bei Brave. Die Erweiterungs-ID einer entpackten Erweiterung hängt nur vom Pfad ab, deshalb rechnet das Skript sie selbst aus.

Danach `brave://extensions` öffnen, den **Entwicklermodus** einschalten, **Entpackte Erweiterung laden** wählen und `apps/yt-skin` auswählen. Im selben Brave-Profil bei YouTube anmelden. Die Werbung blocken die Brave-Shields.

Wenn du das Repo verschiebst, `./install.sh` erneut ausführen und die Erweiterung neu laden.

Hyprland-Tasten: siehe Beispiel oben im englischen Teil (Meta+Y, Shift+Meta+Y, Meta+F1).

**Userscript:** `apps/yt-skin/userscript-bauen [ziel.user.js]` baut `YouTubeScript.user.js` für Tampermonkey oder Violentmonkey.

### Tasten

| Taste | Aktion |
|---|---|
| `/` | suchen |
| `↑ ↓` / `j k` | zwischen Zeilen wechseln |
| `← →` | zwischen links (Suche/Listen) und Queue wechseln |
| `Enter` | ab hier spielen / Liste öffnen / als nächstes einreihen |
| `n` / `m` | als nächstes / hinten anhängen |
| `a` | zu einer Playlist hinzufügen |
| `p` / `Shift+Enter` | ganze Liste einreihen |
| `d` | Eintrag doppeln |
| `e` | Bereich `[von → bis]` bearbeiten |
| `F2` | umbenennen (Queue-Eintrag → landet in favs) |
| `Shift/Alt + ↑ ↓` | Queue-Eintrag verschieben |
| `⌫` / `x x` | entfernen (bei YouTube-Playlists mit zweitem Drücken) |
| `Leertaste` | Play / Pause |
| `l` | Loop: aus / Eintrag / Queue |
| `b` | Bass-Boost an/aus |
| `Shift+Alt+L` | Queue als lokale Liste speichern |
| `Shift+Alt+D` | ganze Queue laden und in favs speichern |
| `Meta+F1` | Timestamp Anfang/Ende (von überall) |
| `Strg+K` | zwischen YouTube und SAOS YT umschalten |

### Wenn's hakt

- **Es steht ewig „lädt“ da und nichts spielt.** Wahrscheinlich zeigt YouTube für deine IP ein Captcha, und der unsichtbare Player kann es nicht anzeigen. Prüfen mit `curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" "https://www.youtube.com/watch?v=dQw4w9WgXcQ"`. Kommt ein 302 auf `/sorry`, das Captcha in einem normalen Brave-Tab lösen.
- **Bass, Meta+F1 oder Downloads reagieren nicht.** `./install.sh` erneut ausführen und die Erweiterung in `brave://extensions` neu laden.

> SAOS YT nutzt YouTubes interne Web-Schnittstellen. Es ist ein inoffizielles Privatprojekt und kann kaputtgehen, wenn YouTube etwas ändert.

---

MIT License · see [LICENSE](LICENSE) / siehe [LICENSE](LICENSE)

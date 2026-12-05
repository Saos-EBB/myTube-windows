# Gemeinsames für die Windows-Teile von SAOS YT: Pfade, Musikordner, Benachrichtigung, Musikliste.
import json, os, shutil, subprocess, sys, winreg

WIN = os.path.dirname(os.path.realpath(__file__))
REPO = os.path.dirname(WIN)
APPS = os.path.join(REPO, "apps")
ZUSTAND = os.path.join(os.environ.get("LOCALAPPDATA", os.path.expanduser("~")), "saos-yt")
OHNE_FENSTER = 0x08000000   # CREATE_NO_WINDOW


def musikordner():
    """Der Windows-Musikordner (auch wenn er verschoben ist, z. B. nach OneDrive), darunter YT."""
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders") as k:
            musik = os.path.expandvars(winreg.QueryValueEx(k, "My Music")[0])
    except OSError:
        musik = os.path.expanduser("~/Music")
    return os.path.join(musik, "YT")


def frischer_path():
    """PATH frisch aus der Registry: Brave lief evtl. schon, bevor yt-dlp/ffmpeg/node per winget dazukamen,
    und vererbt dann den alten PATH an den Host."""
    teile = []
    for wurzel, pfad in ((winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
                         (winreg.HKEY_CURRENT_USER, "Environment")):
        try:
            with winreg.OpenKey(wurzel, pfad) as k:
                teile += os.path.expandvars(winreg.QueryValueEx(k, "Path")[0]).split(";")
        except OSError:
            pass
    alt = os.environ.get("PATH", "").split(";")
    os.environ["PATH"] = ";".join(dict.fromkeys(t for t in teile + alt if t))


def ytdlp():
    if os.environ.get("SAOS_YTDLP"): return os.environ["SAOS_YTDLP"]
    if shutil.which("yt-dlp"): return shutil.which("yt-dlp")
    import glob
    winget = glob.glob(os.path.join(os.environ.get("LOCALAPPDATA", ""), "Microsoft", "WinGet", "Packages", "yt-dlp.yt-dlp_*", "yt-dlp.exe"))
    return winget[0] if winget else "yt-dlp"


def notiz(titel, text=""):
    """Windows-Toast über PowerShell (ohne Zusatzmodule). Text läuft über Umgebungsvariablen, nicht durch den Befehl."""
    skript = (
        "$x=[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]::GetTemplateContent(1);"
        "$t=$x.GetElementsByTagName('text');"
        "[void]$t.Item(0).AppendChild($x.CreateTextNode($env:SAOS_T));"
        "[void]$t.Item(1).AppendChild($x.CreateTextNode($env:SAOS_X));"
        "$n=[Windows.UI.Notifications.ToastNotification]::new($x);$n.ExpirationTime=[DateTimeOffset]::Now.AddSeconds(5);"
        "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("
        "'{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($n)")
    subprocess.Popen(["powershell", "-NoProfile", "-NonInteractive", "-Command", skript],
                     env=dict(os.environ, SAOS_T="YT · " + titel, SAOS_X=text),
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=OHNE_FENSTER)


AUDIO = ("opus", "m4a", "mp3", "ogg", "flac", "wav")   # kein webm: Zwischendatei, bevor yt-dlp die Tonspur auspackt


def liste_schreiben():
    """Wie bin/saos-ytl-liste: Musikliste für den lokalen Player und die Erweiterung, dazu
    apps/yt-skin/lokal → Musikordner (Junction statt Symlink, braucht unter Windows keine Adminrechte)."""
    ordner = musikordner()
    os.makedirs(ordner, exist_ok=True)
    dateien = [e for e in os.scandir(ordner) if e.is_file() and e.name.rsplit(".", 1)[-1].lower() in AUDIO]
    dateien.sort(key=lambda e: e.stat().st_mtime, reverse=True)
    daten = json.dumps({"ordner": ordner.replace("\\", "/"), "dateien": [e.name for e in dateien]}, ensure_ascii=False)

    def schreiben(pfad, text):
        with open(pfad + ".tmp", "w", encoding="utf-8") as f: f.write(text)
        os.replace(pfad + ".tmp", pfad)

    schreiben(os.path.join(APPS, "yt-lokal", "liste.js"), f"window.SAOS_LISTE = {daten};\n")
    schreiben(os.path.join(APPS, "yt-skin", "lokal-liste.json"), daten + "\n")
    link = os.path.join(APPS, "yt-skin", "lokal")
    if not os.path.lexists(link):
        subprocess.run(["cmd", "/c", "mklink", "/J", link, ordner], stdin=subprocess.DEVNULL,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=OHNE_FENSTER)


if __name__ == "__main__" and sys.argv[1:] == ["liste"]:
    liste_schreiben()

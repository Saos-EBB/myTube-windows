# Native-Messaging-Host für SAOS YT unter Windows (dev.saos.bass) – Gegenstück zu bin/saos-bass-host.
# Gleiches Protokoll (4 Byte Länge + JSON über stdin/stdout), die Erweiterung bleibt unverändert. Unterschiede:
# - Bass: Windows hat kein PipeWire. Der Host merkt sich nur an/aus (%LOCALAPPDATA%\saos-yt\bassboost) und meldet
#   es; den Filter legt app.js selbst in seine WebAudio-Kette (gleiche Werte wie saos-bassboost). Wirkt also nur auf YT.
# - Meta+F1: Tastatur-Hook (WH_KEYBOARD_LL) direkt hier im Host, er läuft ja, solange ein YT-Fenster offen ist.
#   Kein RegisterHotKey: den schlucken Vollbildspiele (siehe ktcModes). F1 wird geschluckt, sonst öffnet Windows
#   die Hilfe; eine Blindtaste verhindert, dass beim Loslassen von Meta das Startmenü aufgeht.
# - Kopfhörer: Core Audio (pycaw). Drin = ein aktives Ausgabegerät mit Bauform Kopfhörer/Headset (Klinke und Bluetooth).
# - Benachrichtigungen: Windows-Toast statt notify-send.
import ctypes, ctypes.wintypes as wt, json, os, re, struct, subprocess, sys, threading, time

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import gemeinsam as g

BASS = os.path.join(g.ZUSTAND, "bassboost")
LADEN = os.path.join(g.REPO, "bin", "saos-yt-laden")   # plattformunabhängiges Python, wird direkt wiederverwendet
ZIEL = g.musikordner()
sperre = threading.Lock()
laeuft = set()
gleichzeitig = threading.Semaphore(1)   # Download-Warteschlange: einer nach dem anderen


def senden(o):
    b = json.dumps(o).encode()
    with sperre:
        sys.stdout.buffer.write(struct.pack("=I", len(b)) + b)
        sys.stdout.buffer.flush()


# ---------- Bass (nur Zustand, Filter sitzt in app.js) ----------
def bass_an():
    try:
        with open(BASS, encoding="utf-8") as f: return f.read().strip() == "an"
    except OSError: return False


def bass_setzen(an):
    os.makedirs(g.ZUSTAND, exist_ok=True)
    with open(BASS, "w", encoding="utf-8") as f: f.write("an" if an else "aus")


def melden(): senden({"bass": bass_an()})


def mtime(pfad):
    try: return os.stat(pfad).st_mtime_ns
    except OSError: return 0


def beobachten():   # zweites YT-Fenster o. Ä. hat umgeschaltet
    alt = None
    while True:
        m = mtime(BASS)
        if alt is not None and m != alt: melden()
        alt = m
        time.sleep(0.4)


# ---------- Meta+F1 ----------
user32 = ctypes.WinDLL("user32", use_last_error=True)
WH_KEYBOARD_LL, WM_KEYUP, WM_SYSKEYUP = 13, 0x0101, 0x0105
VK_F1, VK_LWIN, VK_RWIN, VK_SHIFT, VK_CONTROL, VK_MENU = 0x70, 0x5B, 0x5C, 0x10, 0x11, 0x12
VK_BLIND, KEYEVENTF_KEYUP = 0xE8, 0x0002   # 0xE8: nicht belegt
HOOKPROC = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, ctypes.c_int, wt.WPARAM, wt.LPARAM)
user32.SetWindowsHookExW.restype = wt.HANDLE
user32.SetWindowsHookExW.argtypes = [ctypes.c_int, HOOKPROC, wt.HANDLE, wt.DWORD]
user32.CallNextHookEx.restype = ctypes.c_ssize_t
user32.CallNextHookEx.argtypes = [wt.HANDLE, ctypes.c_int, wt.WPARAM, wt.LPARAM]
user32.GetMessageW.argtypes = [ctypes.POINTER(wt.MSG), wt.HWND, wt.UINT, wt.UINT]


class KBDLLHOOKSTRUCT(ctypes.Structure):
    _fields_ = [("vkCode", wt.DWORD), ("scanCode", wt.DWORD), ("flags", wt.DWORD),
                ("time", wt.DWORD), ("dwExtraInfo", ctypes.c_void_p)]


def gedrueckt(vk): return bool(user32.GetAsyncKeyState(vk) & 0x8000)


def horchen():
    geschluckt = False   # F1 ab dem Druck bis zum Loslassen schlucken

    def proc(ncode, wparam, lparam):
        nonlocal geschluckt
        if ncode == 0:
            k = ctypes.cast(lparam, ctypes.POINTER(KBDLLHOOKSTRUCT)).contents
            if k.vkCode == VK_F1:
                if wparam in (WM_KEYUP, WM_SYSKEYUP):
                    if geschluckt: geschluckt = False; return 1
                elif geschluckt:
                    return 1   # Tastenwiederholung
                elif (gedrueckt(VK_LWIN) or gedrueckt(VK_RWIN)) and not (
                        gedrueckt(VK_SHIFT) or gedrueckt(VK_CONTROL) or gedrueckt(VK_MENU)):
                    geschluckt = True
                    user32.keybd_event(VK_BLIND, 0, 0, 0); user32.keybd_event(VK_BLIND, 0, KEYEVENTF_KEYUP, 0)
                    threading.Thread(target=senden, args=({"mark": True},), daemon=True).start()   # Hook-Rückruf kurz halten
                    return 1
        return user32.CallNextHookEx(None, ncode, wparam, lparam)

    cb = HOOKPROC(proc)   # muss leben, solange der Hook hängt
    if not user32.SetWindowsHookExW(WH_KEYBOARD_LL, cb, None, 0): return
    msg = wt.MSG()
    while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0: pass   # Hook wird in diesen Thread geliefert


# ---------- Kopfhörer ----------
def kopf_beobachten():
    try:
        import warnings; warnings.simplefilter("ignore")
        import comtypes
        from comtypes import GUID
        from pycaw.pycaw import AudioUtilities
        from pycaw.api.mmdeviceapi.depend import PROPERTYKEY
    except ImportError:
        return   # ohne pycaw keine Kopfhörer-Erkennung (install.ps1 installiert es)
    comtypes.CoInitialize()
    bauform = PROPERTYKEY(); bauform.fmtid = GUID("{1DA5D803-D492-4EDD-8C23-E0C0FFEE7F0E}"); bauform.pid = 0   # PKEY_AudioEndpoint_FormFactor
    KOPFHOERER, HEADSET, RENDER, AKTIV = 3, 5, 0, 1

    def drin():
        try:
            geraete = AudioUtilities.GetDeviceEnumerator().EnumAudioEndpoints(RENDER, AKTIV)
            for i in range(geraete.GetCount()):
                if geraete.Item(i).OpenPropertyStore(0).GetValue(bauform).GetValue() in (KOPFHOERER, HEADSET): return True
        except Exception:
            pass
        return False

    alt = drin()
    senden({"kopfhoerer": alt})
    while True:
        time.sleep(0.5)
        neu = drin()
        if neu != alt: senden({"kopfhoerer": neu})
        alt = neu


# ---------- Laden ----------
def mmss(s):
    s = int(round(s)); return f"{s // 60}:{s % 60:02d}"


def schon_da(vid, von, bis):
    # Kein Doppel-Download: ganzer Track liegt da, oder ein Ausschnitt, der [von, bis] abdeckt (±1 s, Namen sind gerundet)
    for n in os.listdir(ZIEL):
        m = re.search(r"\[([A-Za-z0-9_-]{11})(?: (\d+)[:꞉](\d\d)-(\d+)[:꞉](\d\d))?\]\.(?:opus|m4a|mp3|ogg|flac|wav)$", n)
        if not m or m[1] != vid: continue
        if not m[2]: return True
        if bis is not None and int(m[2]) * 60 + int(m[3]) <= von + 1 and int(m[4]) * 60 + int(m[5]) >= bis - 1: return True
    return False


def laden(key, vid, von, bis):
    with gleichzeitig: laden_jetzt(key, vid, von, bis)


def laden_jetzt(key, vid, von, bis):
    os.makedirs(ZIEL, exist_ok=True)
    # „:“ ist in Windows-Dateinamen verboten → „꞉“ (U+A789, sieht gleich aus); app.js erkennt beides
    marke = f"{vid} {mmss(von)}-{mmss(bis)}".replace(":", "꞉") if bis is not None else vid
    if schon_da(vid, von, bis):
        laeuft.discard(key); senden({"geladen": key, "titel": ""}); return
    zeiten = [str(von), str(bis)] if bis is not None else []
    env = dict(os.environ, PYTHONUTF8="1", PYTHONIOENCODING="utf-8", SAOS_YTDLP=g.ytdlp())
    befehl = [sys.executable, LADEN, ZIEL, marke, vid, *zeiten]
    # Eigene Prozessgruppe, möglichst außerhalb von Braves Job: schließt das Fenster, lädt es trotzdem fertig
    p = None
    for flags in (0x01000000 | 0x200 | g.OHNE_FENSTER, 0x200 | g.OHNE_FENSTER):   # BREAKAWAY_FROM_JOB, NEW_PROCESS_GROUP
        try:
            p = subprocess.Popen(befehl, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL,
                                 env=env, creationflags=flags, encoding="utf-8", errors="replace")
            break
        except OSError:
            continue
    aus, err = p.communicate()
    laeuft.discard(key)
    if p.returncode != 0:
        fehler = (err.strip().splitlines() or ["laden fehlgeschlagen"])[-1][:200]
        senden({"ladefehler": key, "fehler": fehler}); return
    titel = aus.strip() or marke
    g.notiz("geladen", titel + (f"  ({mmss(von)}–{mmss(bis)})" if bis is not None else ""))
    g.liste_schreiben()
    senden({"geladen": key, "titel": titel})


def main():
    g.frischer_path()
    threading.Thread(target=beobachten, daemon=True).start()
    threading.Thread(target=horchen, daemon=True).start()
    threading.Thread(target=kopf_beobachten, daemon=True).start()
    ein = sys.stdin.buffer
    while True:
        kopf = ein.read(4)
        if len(kopf) < 4: break
        nachricht = json.loads(ein.read(struct.unpack("=I", kopf)[0]))
        cmd = nachricht.get("cmd")
        if cmd == "notiz":
            titel, _, rest = str(nachricht.get("text", "")).partition("\n")
            g.notiz(titel, rest)
            continue
        if cmd == "laden":
            key = str(nachricht.get("text", ""))
            m = re.fullmatch(r"([A-Za-z0-9_-]{11})(?::(\d+(?:\.\d)?)-(\d+(?:\.\d)?))?", key)
            if m and key not in laeuft and (not m[2] or float(m[2]) < float(m[3])):
                laeuft.add(key)
                threading.Thread(target=laden, args=(key, m[1], float(m[2]) if m[2] else 0, float(m[3]) if m[3] else None), daemon=True).start()
            continue
        if cmd == "an": bass_setzen(True)
        elif cmd == "aus": bass_setzen(False)
        elif cmd == "umschalten": bass_setzen(not bass_an())
        if cmd in ("an", "aus", "umschalten", "status"): melden()


if __name__ == "__main__":
    main()

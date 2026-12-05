# saos-yt.py [yt|lokal] – Windows-Gegenstück zu bin/saos-yt und bin/saos-ytl (über pythonw, ohne Konsole).
# Schreibt die Musikliste neu, dann: läuft das Brave-App-Fenster schon → nach vorne holen, sonst starten.
# Erkannt wird es am Fenstertitel (app.js setzt „YT“, der lokale Player heißt „SAOS YT lokal“).
import ctypes, ctypes.wintypes as wt, os, subprocess, sys, winreg

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import gemeinsam as g

was = (sys.argv[1:] or ["yt"])[0]
g.liste_schreiben()
if was == "lokal":
    titel = "SAOS YT lokal"
    url = "file:///" + os.path.join(g.APPS, "yt-lokal", "index.html").replace("\\", "/")
else:
    titel = "YT"
    url = "https://www.youtube.com/robots.txt"

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
WNDENUMPROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)


def prozessname(hwnd):
    pid = wt.DWORD(); user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    h = kernel32.OpenProcess(0x1000, False, pid.value)   # PROCESS_QUERY_LIMITED_INFORMATION
    if not h: return ""
    try:
        puffer = ctypes.create_unicode_buffer(1024); n = wt.DWORD(1024)
        return os.path.basename(puffer.value).lower() if kernel32.QueryFullProcessImageNameW(h, 0, puffer, ctypes.byref(n)) else ""
    finally:
        kernel32.CloseHandle(h)


treffer = []


def pruefen(hwnd, _):
    if user32.IsWindowVisible(hwnd):
        n = user32.GetWindowTextLengthW(hwnd)
        puffer = ctypes.create_unicode_buffer(n + 1); user32.GetWindowTextW(hwnd, puffer, n + 1)
        if puffer.value == titel and prozessname(hwnd) == "brave.exe": treffer.append(hwnd)
    return True


user32.EnumWindows(WNDENUMPROC(pruefen), 0)
if treffer:
    hwnd = treffer[0]
    if user32.IsIconic(hwnd): user32.ShowWindow(hwnd, 9)   # SW_RESTORE
    user32.SetForegroundWindow(hwnd)
    sys.exit()


def brave():
    for wurzel in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        try:
            with winreg.OpenKey(wurzel, r"Software\Microsoft\Windows\CurrentVersion\App Paths\brave.exe") as k:
                return winreg.QueryValue(k, None)
        except OSError:
            pass
    return os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), r"BraveSoftware\Brave-Browser\Application\brave.exe")


subprocess.Popen([brave(), f"--app={url}"], close_fds=True, creationflags=0x00000008)   # DETACHED_PROCESS

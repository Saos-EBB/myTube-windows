# install.ps1 – Windows-Gegenstück zu install.sh.
# Registriert den Native-Messaging-Host bei Brave (Registry statt Ordner), installiert pycaw (Kopfhörer-Erkennung)
# und legt Startmenü-Verknüpfungen an: „SAOS YT“ (Strg+Alt+Y) und „SAOS YT lokal“ (Strg+Alt+Umschalt+Y).
# Die Erweiterungs-ID einer entpackten Erweiterung hängt nur vom Pfad ab: SHA-256 über den Pfad als UTF-16LE
# (Laufwerksbuchstabe groß), erste 32 Hex-Zeichen, 0–f → a–p. Wird das Repo verschoben: erneut ausführen.
# Aufruf: win\install.cmd   (oder: powershell -ExecutionPolicy Bypass -File win\install.ps1)
$ErrorActionPreference = 'Stop'
$win  = $PSScriptRoot
$repo = Split-Path $win -Parent
$ext  = Join-Path $repo 'apps\yt-skin'

$python  = (& python -c "import sys; print(sys.executable)").Trim()
$pythonw = Join-Path (Split-Path $python -Parent) 'pythonw.exe'
if (-not (Test-Path $pythonw)) { $pythonw = $python }

# Erweiterungs-ID
$pfad = $ext
if ($pfad -match '^[a-z]:') { $pfad = $pfad.Substring(0, 1).ToUpper() + $pfad.Substring(1) }
$hash = [Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::Unicode.GetBytes($pfad))
$hex  = -join ($hash[0..15] | ForEach-Object { $_.ToString('x2') })
$id   = -join ($hex.ToCharArray() | ForEach-Object { [char]([Convert]::ToInt32([string]$_, 16) + 97) })

# Host: .cmd-Wrapper mit festem Python-Pfad (Brave startet den Host über cmd.exe)
$hostCmd = Join-Path $win 'saos-host.cmd'
Set-Content -Path $hostCmd -Encoding Ascii -Value "@echo off`r`n`"$python`" -u `"%~dp0saos-host.py`" %*"
$daten = Join-Path $env:LOCALAPPDATA 'saos-yt'
New-Item -ItemType Directory -Force $daten | Out-Null
$json = Join-Path $daten 'dev.saos.bass.json'
@{
  name = 'dev.saos.bass'
  description = 'SAOS YT: Bass-Knopf, Downloads, Timestamp-Hotkey, Kopfhörer-Erkennung'
  path = $hostCmd
  type = 'stdio'
  allowed_origins = @("chrome-extension://$id/")
} | ConvertTo-Json | ForEach-Object { [IO.File]::WriteAllText($json, $_, [Text.UTF8Encoding]::new($false)) }   # ohne BOM
$schluessel = 'HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\dev.saos.bass'
New-Item -Force $schluessel | Out-Null
Set-ItemProperty -Path $schluessel -Name '(default)' -Value $json

# Kopfhörer-Erkennung
& $python -m pip install --user --quiet --disable-pip-version-check pycaw
# Musikliste + apps\yt-skin\lokal → Musikordner\YT
& $python (Join-Path $win 'gemeinsam.py') liste

# Startmenü
$sh = New-Object -ComObject WScript.Shell
$start = Join-Path ([Environment]::GetFolderPath('Programs')) 'SAOS YT'
New-Item -ItemType Directory -Force $start | Out-Null
foreach ($v in @(@('SAOS YT', 'yt', 'Ctrl+Alt+Y'), @('SAOS YT lokal', 'lokal', 'Ctrl+Alt+Shift+Y'))) {
  $l = $sh.CreateShortcut((Join-Path $start ($v[0] + '.lnk')))
  $l.TargetPath = $pythonw
  $l.Arguments = "`"$(Join-Path $win 'saos-yt.py')`" $($v[1])"
  $l.WorkingDirectory = $win
  $l.Hotkey = $v[2]
  $brave = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\brave.exe' -ErrorAction SilentlyContinue).'(default)'
  if ($brave) { $l.IconLocation = "$brave,0" }
  $l.Save()
}

Write-Host "Native-Host registriert für Erweiterung $id"
Write-Host "Startmenü: SAOS YT (Strg+Alt+Y), SAOS YT lokal (Strg+Alt+Umschalt+Y)"
Write-Host "Jetzt in brave://extensions (Entwicklermodus) 'Entpackte Erweiterung laden': $ext"

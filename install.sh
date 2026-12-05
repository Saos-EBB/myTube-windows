#!/usr/bin/env bash
# install.sh – verlinkt bin/ nach ~/.local/bin und registriert den Native-Messaging-Host bei Brave.
# Die Erweiterungs-ID einer entpackten Erweiterung hängt nur vom Pfad ab (sha256 → a–p), daher
# lässt sie sich hier ausrechnen. Wird das Repo verschoben: install.sh erneut ausführen.
# Nutzung: ./install.sh [--browser-dir DIR]   (Standard: ~/.config/BraveSoftware/Brave-Browser)
set -eu
repo=$(cd "$(dirname "$0")" && pwd)
browser=${HOME}/.config/BraveSoftware/Brave-Browser
[ "${1:-}" = "--browser-dir" ] && browser=$2

mkdir -p "$HOME/.local/bin"
for f in "$repo"/bin/*; do ln -sfn "$f" "$HOME/.local/bin/$(basename "$f")"; done

ext="$repo/apps/yt-skin"
id=$(printf %s "$ext" | sha256sum | cut -c1-32 | tr 0-9a-f a-p)
mkdir -p "$browser/NativeMessagingHosts"
sed -e "s|@HOST@|$repo/bin/saos-bass-host|" -e "s|@ID@|$id|" "$repo/native-host/dev.saos.bass.json.in" \
  > "$browser/NativeMessagingHosts/dev.saos.bass.json"

"$repo/bin/saos-ytl-liste"   # Musikliste + Symlink apps/yt-skin/lokal → ~/Musik/YT

echo "Skripte verlinkt nach ~/.local/bin"
echo "Native-Host registriert für Erweiterung $id"
echo "Jetzt in brave://extensions (Entwicklermodus) „Entpackte Erweiterung laden“: $ext"

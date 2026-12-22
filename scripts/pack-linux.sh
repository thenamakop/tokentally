#!/usr/bin/env bash
# Packs the Linux widget that `tauri build` just made as a portable tarball, next to the .deb.
set -euo pipefail
cd "$(dirname "$0")/.."

version="$(node -p "require('./package.json').version")"
name="TokenTally_${version}_linux_x64"
release=apps/widget/src-tauri/target/release
out="$release/bundle/tar"

mkdir -p "$out/$name"
install -m 755 "$release/tokentally-widget" "$out/$name/tokentally-widget"
install -m 644 apps/widget/src-tauri/icons/128x128.png "$out/$name/tokentally.png"
install -m 644 LICENSE "$out/$name/LICENSE"
cat > "$out/$name/INSTALL.txt" <<'TXT'
TokenTally desktop widget for Linux (x86_64, beta)

Run it:        ./tokentally-widget
Open it:       click the tray icon, then Open
Needs:         glibc 2.39 or later, GTK 3, WebKitGTK 4.1, Ayatana AppIndicator 3

Debian/Ubuntu: sudo apt install libgtk-3-0 libwebkit2gtk-4.1-0 libayatana-appindicator3-1
Fedora:        sudo dnf install gtk3 webkit2gtk4.1 libayatana-appindicator-gtk3
Arch:          sudo pacman -S gtk3 webkit2gtk-4.1 libayatana-appindicator

GNOME has no tray of its own: enable the AppIndicator extension (Ubuntu ships with it on).
More: https://github.com/thenamakop/tokentally
TXT
tar -C "$out" -czf "$out/$name.tar.gz" "$name"
echo "$out/$name.tar.gz"

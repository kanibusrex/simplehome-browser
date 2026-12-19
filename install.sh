#!/bin/bash
# Installs SimpleHome Browser for this user. Run it again to update. A 1.x installed before it is kept,
# as "SimpleHome Browser (old)" and simplehome-browser-old.
set -euo pipefail
here="$(dirname "$(readlink -f "$0")")"; home="${HOME:?}"
lib="$home/.local/lib/simplehome-next"; bin="$home/.local/bin/simplehome-browser"; apps="$home/.local/share/applications"; icons="$home/.local/share/icons/hicolor/256x256/apps"
compgen -c electron | grep -qE '^electron[0-9]+$' || echo "Note: it needs Electron to run:  sudo pacman -S electron43"
mkdir -p "$lib" "$home/.local/bin" "$apps" "$icons"
if [[ -f $bin && ! -L $bin ]]; then  # 1.x: a small script that starts its AppImage
  mv "$bin" "$bin-old"
  if [[ -f $icons/simplehome-browser.png ]]; then cp "$icons/simplehome-browser.png" "$icons/simplehome-browser-old.png"; fi
  if [[ -f $apps/simplehome-browser.desktop ]]; then
    sed -e "s#$bin#$bin-old#; s#^Name=SimpleHome Browser#& (old)#; s#^Icon=simplehome-browser#&-old#; /^MimeType=/d" "$apps/simplehome-browser.desktop" >"$apps/simplehome-browser-old.desktop"
  fi
  echo "Kept the old version as SimpleHome Browser (old)"
fi
for part in app lib ui home; do install -Dm644 -t "$lib/$part" $(find "$here/$part" -maxdepth 1 -type f); done
cp "$here"/{main.js,package.json,icon.png,run} "$lib/"
chmod 755 "$lib/run"
ln -sfn "$lib/run" "$bin"
cp "$here/icon.png" "$icons/simplehome-browser.png"
cat >"$apps/simplehome-browser.desktop" <<D
[Desktop Entry]
Type=Application
Name=SimpleHome Browser
GenericName=Web Browser
Comment=A tabbed web browser with SimpleHome as its new tab page
Exec=$bin %U
Icon=simplehome-browser
Terminal=false
Categories=Network;WebBrowser;
MimeType=text/html;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;x-scheme-handler/about;x-scheme-handler/unknown;
StartupWMClass=simplehome-browser
StartupNotify=true
Keywords=web;browser;internet;tabs;
Actions=new-window;private-window;

[Desktop Action new-window]
Name=New Window
Exec=$bin --new-window

[Desktop Action private-window]
Name=New Private Window
Exec=$bin --private-window
D
update-desktop-database "$apps" 2>/dev/null || true
echo "Installed. Start it from the app launcher (SimpleHome Browser) or with: simplehome-browser"

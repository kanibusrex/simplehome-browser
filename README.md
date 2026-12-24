# SimpleHome Browser

A tabbed web browser for Linux with [SimpleHome](https://github.com/kanibusrex/SimpleHome) as its new tab page. Made on
and for [Omarchy](https://omarchy.org) (Hyprland), it runs on Chromium's engine through the system's Electron.

## Install

    sudo pacman -S electron43     # what it runs on; 1password-cli, mpv and yt-dlp are optional
    git clone https://github.com/kanibusrex/simplehome-browser && cd simplehome-browser
    ./install.sh                  # for your user only; run it again after a `git pull` to update

`./run` starts it without installing. To open links from other apps in it, choose Make Default Browser in its menu.

## Coming from version 1

Version 1 (tag `v1.11.2`, and the commit before 2.0.0) was written in Python on WebKitGTK and came as an AppImage.
Version 2 is a rewrite. On an Atom E3950, seconds from launch: YouTube's search page 9–13, was 14–18; Gmail's inbox
16–17.5, was 11.5–12 (turning Chat and Meet off in Gmail's settings helps).

The installer keeps version 1 as "SimpleHome Browser (old)". The first start copies settings, history, bookmarks,
pinned tabs and SimpleHome's own settings from it, changing nothing there. Sign-ins aren't copied, so sign in to
sites once.

## Signing in to Google

Google refuses sign-ins from Electron browsers, so those happen in a small WebKitGTK window of their own, which
the browser offers when a page reaches Google's sign-in. It needs `python-gobject` and `webkit2gtk-4.1`.

## What it does

- Tabs on the side or on top, pinned tabs, drag to reorder, several windows, private windows
- Background tabs sleep, right away or after a while; waking brings back history, scroll position and typed text
- Toolbar and tabs that hide until the pointer touches the top or left edge
- Ad and tracker blocking with EasyList, EasyPrivacy, uBlock Origin's own filters (the parts that don't need its scripts) and Fanboy's Annoyances, refreshed every 4 days; off per site
- Fill and save logins with 1Password (`op`, through the 1Password desktop app, which it opens if it's closed), only when you ask and only on the login's own site
- YouTube videos in mpv (Ctrl+Shift+M), bookmarks, downloads, find, zoom per site, remembered permissions
- Follows the Omarchy theme live; pages on a workspace you've left stop working in the background

## Keys

| | |
|---|---|
| Ctrl+T, W, Shift+T | new, close, reopen tab |
| Ctrl+Tab, 1–9, PgUp/PgDn | switch tab (with Shift, PgUp/PgDn move it) |
| Ctrl+L, Ctrl+K, Alt+D, F6 | address bar |
| Ctrl+R, F5 (Shift: skip the cache) | reload |
| Alt+←, →, Home | back, forward, SimpleHome |
| Ctrl+F, G, Shift+G | find, next, previous |
| Ctrl+D, Ctrl+Shift+O | bookmark, bookmarks |
| Ctrl+Shift+L, Ctrl+Shift+M | fill from 1Password, play in mpv |
| Ctrl+N, Shift+N, Shift+W, Q | window, private window, close window, quit |
| Ctrl +, −, 0 · Ctrl+P · Ctrl+S | zoom · print · save page |
| F11, F12 | full screen, developer tools |

## Where things are

`main.js` is the browser; `app/` holds its Electron parts (windows, tabs, blocking, downloads, passwords), `lib/` the
parts that don't need Electron, `ui/` the toolbar, tabs and pop-ups, `home/` a copy of SimpleHome.
Everything it keeps is in `~/.local/share/simplehome-next` (its name while it was being built). Tests: `node --test test/*.test.js`.

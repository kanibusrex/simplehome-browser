#!/usr/bin/env python3
"""A small window to sign in to Google with, for app/google.js.

Google refuses sign-ins from Electron's engine but takes them from WebKitGTK, so the signing in
happens here, in WebKitGTK as itself. What to open comes as JSON on stdin; when the sign-in is done
the session's cookies go to stdout, to the browser that started this, and nowhere else. The window
keeps nothing on disk.
"""
import ctypes
import json
import os
import resource
import signal
import sys
from urllib.parse import urlsplit

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2

# the answer's pipe is for this process only: WebKit's helpers would inherit it and hold it open
ANSWER = os.fdopen(os.dup(1), "w")
os.dup2(os.open(os.devnull, os.O_WRONLY), 1)
# a password is typed here: if this or a WebKit helper ever crashes, its memory isn't saved to disk
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
ctypes.CDLL(None).prctl(1, signal.SIGTERM)  # go when the browser goes


def within(host, domains):
    host = (host or "").lstrip(".")
    return any(host == d or host.endswith("." + d) for d in domains)


class SignIn:
    def __init__(self, job):
        self.job, self.done = job, False
        self.context = WebKit2.WebContext.new_ephemeral()  # kept, so it outlives the view
        self.view = WebKit2.WebView(web_context=self.context)
        self.cookies = self.view.get_website_data_manager().get_cookie_manager()
        # where you are, always in sight: this window has no address bar to check
        self.where = Gtk.Label(xalign=0, margin=8, ellipsize=3)
        self.bar = Gtk.ProgressBar()
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        for w, grow in ((self.where, False), (self.bar, False), (self.view, True)):
            box.pack_start(w, grow, grow, 0)
        win = Gtk.Window(title="Sign in to Google")
        win.set_default_size(560, 760)
        win.add(box)
        win.connect("destroy", lambda _w: Gtk.main_quit())
        win.connect("key-press-event", lambda w, e: e.keyval == 0xFF1B and (w.destroy() or True))  # Esc
        self.win = win
        self.view.connect("load-changed", self.on_load)
        self.view.connect("notify::uri", lambda *_: self.show_where())
        self.view.connect("notify::estimated-load-progress", lambda v, _p: self.bar.set_fraction(v.get_estimated_load_progress() % 1))
        self.view.connect("create", self.on_create)
        win.show_all()
        self.view.load_uri(job["start"])

    def show_where(self):
        u = urlsplit(self.view.get_uri() or "")
        self.where.set_text(("\U0001f512 " if u.scheme == "https" else "") + (u.hostname or ""))

    def on_create(self, view, action):  # help pages and the like: here, there are no tabs
        view.load_uri(action.get_request().get_uri())

    def on_load(self, view, event):
        if event == WebKit2.LoadEvent.COMMITTED and urlsplit(view.get_uri() or "").hostname == self.job["done"]:
            self.cookies.get_all_cookies(None, self.got)

    def got(self, manager, result):
        if self.done:
            return
        out = []
        for c in manager.get_all_cookies_finish(result):
            if within(c.get_domain(), self.job["domains"]):
                t = c.get_expires()
                out.append({"name": c.get_name(), "value": c.get_value(), "domain": c.get_domain(), "path": c.get_path(),
                            "expires": t.to_unix() if t else None, "secure": c.get_secure(), "httpOnly": c.get_http_only(),
                            "sameSite": int(c.get_same_site_policy())})
        if not any(c["name"] == self.job["need"] for c in out):
            return  # that page opened without a sign-in: leave the window for it
        self.done = True
        ANSWER.write(json.dumps(out) + "\n")
        ANSWER.flush()
        # not from in here: WebKit is still using what closing the window frees, and crashes
        GLib.idle_add(self.win.destroy)


if __name__ == "__main__":
    GLib.set_prgname("simplehome-browser-signin")
    window = SignIn(json.load(sys.stdin))
    Gtk.main()

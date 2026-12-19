"""Builds the compiled ad-block filter in a program of its own, at the lowest CPU priority.

Downloading, converting and compiling ~136,000 rules takes about a minute of CPU on an Atom.
Inside the browser that minute fell on the first pages after launch, and converting (Python)
also stopped the window from answering for over a second at a time. Here it only gets CPU time
nothing else wants, and the browser just loads the finished file.

    python3 filterbuild.py '{"keys": ["easylist"], "force": false, "generic": false,
                             "lists_dir": "…", "store_dir": "…", "id": "…", "max_age": 345600,
                             "agent": "…"}'

Prints one line of JSON: {"rules": N, "failed": [names]} or {"error": text, "failed": [...]}.
"""

import json
import os
import sys
import threading
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import adblock  # noqa: E402


def step_aside():
    """Lowest priority (WebKit's helper processes inherit it), and never outlive the browser.
    Not with PR_SET_PDEATHSIG: GLib may start us from a worker thread, and that signal comes
    when the thread ends, not the browser."""
    os.nice(19)
    parent = os.getppid()

    def watch():
        while os.getppid() == parent:
            time.sleep(1)
        os._exit(1)
    threading.Thread(target=watch, daemon=True).start()


def private_stdout():
    """The pipe to the browser, kept from WebKit's helper processes: if this program died while
    one of them still held it open, the browser would wait for the answer forever."""
    pipe = os.fdopen(os.dup(1), "w")  # dup'd descriptors aren't inherited by programs we start
    os.dup2(2, 1)
    return pipe


def fetch(keys, lists_dir, max_age, force, agent):
    """(list texts, names of the lists that couldn't be refreshed). A list that fails to
    download is used from its last copy, if there is one."""
    os.makedirs(lists_dir, exist_ok=True)
    texts, failed = [], []
    for k in keys:
        path = os.path.join(lists_dir, k + ".txt")
        fresh = os.path.exists(path) and time.time() - os.path.getmtime(path) < max_age
        if force or not fresh:
            try:
                req = urllib.request.Request(adblock.LISTS[k]["url"], headers={"User-Agent": agent})
                with urllib.request.urlopen(req, timeout=40) as r:
                    body = r.read().decode("utf-8", "replace")
                if "[Adblock" not in body[:200] and "!" not in body[:50]:
                    raise ValueError("not a filter list")
                with open(path + ".tmp", "w") as f:
                    f.write(body)
                os.replace(path + ".tmp", path)
            except (OSError, ValueError):
                failed.append(adblock.LISTS[k]["name"])
        try:
            with open(path) as f:
                texts.append(f.read())
        except OSError:
            pass
    return texts, failed


def invalid_selectors(rules):
    """WebKit skips a whole selector list over one selector it can't parse, so find those first
    with WebKit's own parser, in a page no one sees."""
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("WebKit2", "4.1")
    from gi.repository import GLib, Gtk, WebKit2
    if not Gtk.init_check([])[0]:
        return set()
    sels = set()
    for s in adblock.selectors_of(rules):
        sels.update(adblock.split_selectors(s))
    script = ("(() => { const bad = []; for (const s of %s) { try { document.querySelector(s) }"
              " catch (e) { bad.push(s) } } return JSON.stringify(bad) })()" % json.dumps(sorted(sels)))
    loop, bad = GLib.MainLoop(), set()
    view = WebKit2.WebView(web_context=WebKit2.WebContext.new_ephemeral())

    def done(v, res):
        try:
            bad.update(json.loads(v.evaluate_javascript_finish(res).to_string()))
        except (GLib.Error, ValueError):
            pass
        loop.quit()

    def loaded(v, ev):
        if ev == WebKit2.LoadEvent.FINISHED:
            v.disconnect_by_func(loaded)
            v.evaluate_javascript(script, -1, None, None, None, done)
    view.connect("load-changed", loaded)
    view.connect("web-process-terminated", lambda *_: loop.quit())
    view.load_html("<!doctype html><title>check</title>", "about:blank")
    loop.run()
    view.terminate_web_process()
    view.destroy()
    return bad


def drop_partials(store_dir, ident):
    """Quitting the browser mid-compile leaves WebKit's half-written file (~40 MB) behind."""
    for name in os.listdir(store_dir):
        if name.startswith("ContentRuleList-") and name != "ContentRuleList-" + ident:
            os.unlink(os.path.join(store_dir, name))


def save(rules, store_dir, ident):
    """Compile into store_dir (WebKit replaces the old file only once the new one is whole)."""
    import gi
    gi.require_version("WebKit2", "4.1")
    from gi.repository import GLib, WebKit2
    os.makedirs(store_dir, exist_ok=True)
    drop_partials(store_dir, ident)
    loop, error = GLib.MainLoop(), []

    def saved(store, res):
        try:
            store.save_finish(res)
        except GLib.Error as e:
            error.append(e.message)
        loop.quit()
    data = GLib.Bytes.new(json.dumps(rules, separators=(",", ":")).encode())
    WebKit2.UserContentFilterStore.new(store_dir).save(ident, data, None, saved)
    loop.run()
    return error[0] if error else None


def main(job):
    texts, failed = fetch(job["keys"], job["lists_dir"], job["max_age"], job["force"], job["agent"])
    if not texts:
        return {"error": "Couldn't download the filter lists", "failed": failed}
    rules, _ = adblock.build(texts, generic_hide=job["generic"])
    rules = adblock.drop_selectors(rules, invalid_selectors(rules))
    error = save(rules, job["store_dir"], job["id"])
    if error:
        return {"error": "Couldn't compile the filter lists: " + error, "failed": failed}
    return {"rules": len(rules), "failed": failed}


if __name__ == "__main__":
    step_aside()
    answer = private_stdout()
    print(json.dumps(main(json.loads(sys.argv[1]))), file=answer, flush=True)

// One tab: a title and address that always exist, and a page (a sandboxed WebContentsView) that only
// exists while the tab is awake. Sleeping ends the page's process; waking gives a new page the old
// one's back/forward list, with how far down you were and what you'd typed.
import { WebContentsView } from 'electron';
import path from 'node:path';
import { HOME, hostOf, isWeb, siteKey } from '../lib/address.js';
import { googleSignIn } from './google.js';
import { ROOT } from './paths.js';

let nextId = 1;
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const BAD_CERT = code => code <= -200 && code > -300;

export class Tab {
  constructor(win, { url, title, icon, pinned } = {}) {
    Object.assign(this, { id: nextId++, win, url, title: title || (url === HOME ? 'New tab' : url), icon: icon || '', pinned: !!pinned, pinUrl: pinned ? url : '', loading: false,
      blocked: 0, view: null, asleep: false, history: null, hiddenAt: Date.now(), busyChecks: 0, crashedAt: 0, prompts: [], filledHost: '' });
  }

  get app() { return this.win.app; }
  get contents() { const c = this.view?.webContents; return c && !c.isDestroyed() ? c : null; }
  get isHome() { return this.url.startsWith(HOME); }
  get audible() { return !!this.contents?.isCurrentlyAudible(); }
  changed() { this.win.send(); }

  load(url) {
    if (!this.view) this.makeView();
    this.url = url;
    this.history = null;
    this.asleep = false;
    this.contents.loadURL(url).catch(() => {});  // did-fail-load reports it
    this.changed();
  }
  reload(fresh) { if (this.asleep || !this.contents) this.wake(); else if (fresh) this.contents.reloadIgnoringCache(); else this.contents.reload(); }

  // -- sleeping
  wake() {
    const h = this.history;
    if (this.contents) return;
    if (!h?.entries.length) return this.load(this.url);
    this.makeView();
    this.asleep = false;
    this.history = null;
    this.contents.navigationHistory.restore(h).catch(() => {});
    this.changed();
  }
  canSleep() {
    return !this.pinned && !!this.contents && this !== this.win.current && !this.audible && !this.loading && (isWeb(this.url) || this.isHome) &&
      !this.prompts.length && !this.contents.isDevToolsOpened();
  }
  sleep() {
    const c = this.contents, nav = c.navigationHistory;
    this.history = { entries: nav.getAllEntries(), index: nav.getActiveIndex() };
    this.asleep = true;
    this.busyChecks = 0;
    this.drop();
    this.changed();
  }
  // Let go of the page, if there is one
  drop() {
    const { view, contents } = this;
    this.view = null;  // first, so the page's going isn't taken for window.close()
    this.loading = false;
    this.answerAll();
    if (view && !this.win.closed) this.win.base.contentView.removeChildView(view);
    contents?.close();
  }

  // -- questions a page asks (permissions, sign-ins): shown when the tab is in front, one at a time
  ask(q) {
    return new Promise(resolve => { this.prompts.push({ ...q, resolve }); if (this === this.win.current) this.win.showAsk(); });
  }
  answer(a) { this.prompts.shift()?.resolve(a); }
  answerAll() { for (const p of this.prompts.splice(0)) p.resolve(null); if (this === this.win.current) this.win.closePop('ask'); }

  // -- the page
  makeView(adopt) {
    const view = this.view = new WebContentsView(adopt ? { webContents: adopt } : { webPreferences: this.win.webPreferences() });
    const c = view.webContents;
    view.setVisible(this === this.win.current);
    view.setBackgroundColor(this.isHome ? this.app.theme.vars.bg : '#ffffff');
    this.win.base.contentView.addChildView(view);
    this.win.stack();
    const mine = f => (...a) => { if (this.view === view) f(...a); };  // not from a page already let go
    const on = (name, f) => c.on(name, mine(f));

    on('did-start-navigation', e => {
      if (!e.isMainFrame || e.isSameDocument) return;
      this.blocked = 0;
      this.answerAll();
      if (siteKey(e.url) !== siteKey(this.url)) { this.icon = ''; this.filledHost = ''; }
      this.win.hideSaveFor(this, e.url);
    });
    on('did-start-loading', () => { this.loading = true; this.changed(); });
    on('did-stop-loading', () => { this.loading = false; if (this !== this.win.current) this.hidden(); this.changed(); });
    on('did-navigate', (_e, url, status) => {
      this.url = url;
      view.setBackgroundColor(this.isHome ? this.app.theme.vars.bg : '#ffffff');
      const css = this.app.blocker.css(url);
      if (css) c.insertCSS(css, { cssOrigin: 'user' }).catch(() => {});
      c.setZoomFactor(this.zoomFor(url));
      if (!this.win.private && status < 400) this.app.history.add(url);
      googleSignIn(this, url);
      this.win.saveSoon();
      this.changed();
    });
    on('did-navigate-in-page', (_e, url, main) => {
      if (!main) return;
      this.url = url;
      if (!this.win.private) this.app.history.add(url);
      googleSignIn(this, url);
      this.win.saveSoon();
      this.changed();
    });
    on('page-title-updated', (_e, title) => { this.title = title; if (!this.win.private) this.app.history.setTitle(this.url, title); this.win.saveSoon(); this.changed(); });
    on('page-favicon-updated', (_e, icons) => { this.icon = icons.find(i => isWeb(i) || /^data:image\//.test(i) && i.length < 20000) || ''; this.changed(); });
    on('audio-state-changed', () => { this.changed(); this.app.checkOnScreen(); });
    on('dom-ready', () => { if (this.isHome) this.app.homeReady(this); });
    on('enter-html-full-screen', () => this.win.pageFullScreen(true));
    on('leave-html-full-screen', () => this.win.pageFullScreen(false));
    on('update-target-url', (_e, url) => this.win.hover(url));
    on('before-mouse-event', (_e, m) => { if (m.type === 'mouseMove') this.win.pointer(m.x, m.y); });
    on('before-input-event', (e, input) => { if (this.win.key(input)) e.preventDefault(); });
    on('zoom-changed', (_e, way) => this.zoom(way === 'in' ? 1 : -1));
    on('found-in-page', (_e, r) => { if (r.finalUpdate) this.win.ui.webContents.send('found', { n: r.activeMatchOrdinal, of: r.matches }); });
    on('context-menu', (_e, p) => this.win.pageMenu(this, p));
    on('did-fail-load', (_e, code, text, url, main) => { if (main && code !== -3) this.failed(code, text, url); });
    on('render-process-gone', (_e, d) => this.crashed(d.reason));
    on('will-prevent-unload', e => { if (this.app.confirmLeave(this.win)) e.preventDefault(); });
    on('destroyed', () => this.win.closeTab(this));  // the page closed itself
    // web pages stay on the web: they can't send a tab to a file or to SimpleHome
    on('will-navigate', e => { if (/^(file|simplehome|chrome|devtools|data):/i.test(e.url) && !this.url.startsWith('file:') && !(this.isHome && e.url.startsWith(HOME))) e.preventDefault(); });
    c.setWindowOpenHandler(({ url, disposition }) => {
      if (!isWeb(url) && !/^(about:blank|blob:|$)/i.test(url)) return { action: 'deny' };
      // from SimpleHome a click opens here, the way an address bar does
      if (this.isHome && disposition !== 'background-tab') { this.load(url); return { action: 'deny' }; }
      const make = o => this.win.newTab(url || 'about:blank', { background: disposition === 'background-tab', after: this, adopt: o.webContents }).view.webContents;
      // a tab still connected to the page that opened it, which sign-in windows need
      return { action: 'allow', outlivesOpener: true, createWindow: make };
    });
    this.win.layout();
  }

  hidden() { this.hiddenAt = Date.now(); this.app.sleepLater(this); }

  // -- zoom, remembered per site
  zoomFor(url) { return this.app.prefs.data.zoom?.[hostOf(url)] || this.app.prefs.data.default_zoom || 1; }
  zoom(way) {
    const c = this.contents, host = hostOf(this.url);
    if (!c) return;
    const normal = this.app.prefs.data.default_zoom || 1, now = c.getZoomFactor();
    const steps = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
    const z = !way ? normal : way > 0 ? steps.find(s => s > now + 0.01) : steps.findLast(s => s < now - 0.01);
    if (!z) return;
    c.setZoomFactor(z);
    if (host && !this.win.private) {
      const all = this.app.prefs.data.zoom ??= {};
      if (Math.abs(z - normal) < 0.01) delete all[host]; else all[host] = z;
      this.app.prefs.changed();
    }
    this.changed();
  }

  // -- when things go wrong
  failed(code, text, url) {
    this.url = url;
    this.title = siteKey(url) || url;
    const cert = BAD_CERT(code);
    this.message(cert ? `${hostOf(url)} doesn’t have a certificate this browser trusts` : 'This page didn’t open',
      cert ? 'Someone could be pretending to be this site or reading what you send it.' : { '-105': `There’s no site called ${hostOf(url)}. Check the spelling.`, '-106': 'You seem to be offline.',
        '-102': `${hostOf(url)} refused the connection.`, '-118': `${hostOf(url)} took too long to answer.`, '-6': 'That file doesn’t exist.' }[code] || text, text);
    if (cert && this.badCert?.host === hostOf(url)) {
      const { key } = this.badCert;
      this.ask({ text: `Open ${hostOf(url)} anyway?`, detail: 'Continue only if you know why its certificate isn’t trusted (a device on your own network, say).', buttons: ['Go back', 'Continue anyway'] })
        .then(a => { if (a?.button === 1) { this.app.trusted.add(key); this.load(url); } else if (a && this.contents?.navigationHistory.canGoBack()) this.contents.navigationHistory.goBack(); });
    }
    this.changed();
  }
  message(title, line, small = '') {
    const html = `<title>${esc(this.title)}</title><style>body{font:16px system-ui;padding:15vh 10vw;color:#b9bec8;background:#14161b}h2{color:#e6e8ec;font-weight:600}small{color:#7a808c}</style>` +
      `<h2>${esc(title)}</h2><p>${esc(line)}</p><p>Press Ctrl+R to try again.</p><small>${esc(small)}</small>`;
    this.contents?.executeJavaScript(`document.documentElement.innerHTML=${JSON.stringify(html)}`).catch(() => {});
  }
  crashed(reason) {
    if (reason === 'clean-exit') return;
    const again = Date.now() - this.crashedAt > 60e3 && reason !== 'oom';
    this.crashedAt = Date.now();
    this.loading = false;
    if (again) setTimeout(() => { if (this.contents) this.contents.reload(); }, 100);  // a one-off: load it again by itself
    else { this.title = reason === 'oom' ? 'Page ran out of memory' : 'Page stopped'; this.win.toast('This page stopped. Press Ctrl+R to load it again.', 8000); }
    this.changed();
  }
}

export const PRELOAD = path.join(ROOT, 'app/page-preload.cjs');

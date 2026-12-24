// One browser window. Its own page (ui/) draws the toolbar, tabs and pop-ups and covers the whole
// window, see-through where it has nothing to show. Web pages lie on top of it; it's raised above them
// only while something of its own has to be over a page: a pop-up, or the chrome when that auto-hides.
import { BaseWindow, Menu, WebContentsView, clipboard, session } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ENGINES, HOME, bare, hostOf, isWeb, siteKey } from '../lib/address.js';
import * as mpv from '../lib/mpv.js';
import { which } from '../lib/onepassword.js';
import { LISTS } from './blocker.js';
import { DATA, NAME, ROOT } from './paths.js';
import { PRELOAD, Tab } from './tab.js';

const SIDE = 230, BAR = 44, ROW = 38, STRIP = 44;  // tab column, toolbar, row of tabs, find/save bar
const SLIDE_OUT = 160;  // ms; the same as in ui.css
let privates = 0;

export class Window {
  constructor(app, { private: priv = false, bounds } = {}) {
    Object.assign(this, { app, private: priv, tabs: [], closedTabs: [], current: null, closed: false, over: new Set(), shown: null, strips: new Set(),
      fullScreen: false, pageFull: false, pending: null, offScreen: false, ready: false, queue: [] });
    this.session = priv ? session.fromPartition('private-' + ++privates) : session.defaultSession;
    if (priv) app.prepare(this.session);
    const { vars } = app.theme;
    const base = this.base = new BaseWindow({ width: 1500, height: 920, ...bounds, title: NAME, backgroundColor: vars.bg, icon: path.join(ROOT, 'icon.png') });
    this.ui = this.chromeView('index.html');
    this.ui.webContents.on('before-input-event', (e, input) => { if (this.key(input)) e.preventDefault(); });
    this.ui.webContents.on('did-finish-load', () => { this.ready = true; this.ui.webContents.send('theme', app.theme.vars); for (const m of this.queue.splice(0)) this.ui.webContents.send(...m); this.send(); });
    base.on('resize', () => this.layout());
    base.on('focus', () => { if (!priv) app.lastUsed = this; });
    base.on('enter-full-screen', () => { this.fullScreen = true; this.layout(); });
    base.on('leave-full-screen', () => { this.fullScreen = false; if (this.pageFull) this.current?.contents?.executeJavaScript('document.exitFullscreen()').catch(() => {}); this.layout(); });
    base.on('close', () => this.closing());
    base.on('closed', () => app.windowClosed(this));
    this.layout();
  }

  get prefs() { return this.app.prefs.data; }
  get sideways() { return this.prefs.vertical_tabs !== false; }  // tabs in a column on the left
  get hides() { return !!this.prefs.autohide || this.fullScreen; }
  get topHeight() { return BAR + (this.sideways ? 0 : ROW); }

  chromeView(file) {
    const v = new WebContentsView({ webPreferences: { preload: path.join(ROOT, 'ui/preload.cjs'), sandbox: true, contextIsolation: true, session: this.session, backgroundThrottling: false } });
    v.setBackgroundColor('#00000000');
    this.base.contentView.addChildView(v);
    v.webContents.loadFile(path.join(ROOT, 'ui', file));
    v.webContents.on('will-navigate', e => e.preventDefault());
    v.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    return v;
  }
  webPreferences() { return { session: this.session, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true, plugins: true, focusOnNavigation: false, preload: PRELOAD }; }

  closing() {
    if (this.closed) return;
    this.app.windowClosing(this);
    this.closed = true;
    // a window made of views doesn't take its pages with it, and the app can't quit while they live
    for (const t of this.tabs.splice(0)) t.drop();
    for (const v of [this.ui, this.float]) v?.webContents?.close();
    if (this.pending) this.pending.password = '';
  }

  // -- what goes where
  layout() {
    if (this.closed) return;
    const { width, height } = this.base.getContentBounds(), bars = this.strips.size * STRIP, top = this.topHeight;
    const docked = !this.hides || bars > 0;
    let page = { x: !this.hides && this.sideways ? SIDE : 0, y: docked ? top + bars : 0 };
    if (this.pageFull) page = { x: 0, y: 0 };
    for (const t of this.tabs) t.view?.setBounds({ ...page, width: Math.max(0, width - page.x), height: Math.max(0, height - page.y) });
    const strip = !this.over.size && this.hides && this.shown;
    this.ui.setBounds({ x: 0, y: 0, width: strip === 'side' ? SIDE : width, height: strip === 'top' ? top + bars : height });
    this.mode = !this.hides ? 'docked' : (!this.leaving && this.shown) || (bars ? 'top' : 'none');
    this.post('mode', this.pageFull ? 'none' : this.mode);  // at once: what's hidden can't take the focus that may come next
    this.stack();
    this.send();
  }
  // which view is on top
  stack() {
    const up = !this.pageFull && (this.over.size > 0 || (this.hides && !!this.shown));
    if (up !== this.raised || up) this.base.contentView.addChildView(this.ui, up ? undefined : 0);
    this.raised = up;
    if (this.float && this.floating) this.base.contentView.addChildView(this.float);
  }
  setOver(what, on) {
    if (on === this.over.has(what)) return;
    if (on) this.over.add(what); else this.over.delete(what);
    this.layout();
  }

  // -- auto-hide: the top and left edges bring the chrome out over the page
  pointer(x, y) {
    if (!this.hides || this.pageFull) return;
    if (!this.shown && y <= 2) this.reveal('top');
    else if (!this.shown && x <= 2 && this.sideways) this.reveal('side');
    else if (this.shown && !this.keep() && !this.hideTimer) this.hideSoon();  // the page only hears the pointer once it's off the chrome
  }
  keep() { return this.over.size > 0 || this.typing || this.editing; }
  reveal(which) {
    this.stay();
    if (!this.hides || this.pageFull || this.shown === which) return;
    this.shown = which;
    this.layout();
  }
  hideSoon(ms = 250) {
    if (this.leaving) return;
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => { this.hideTimer = null; if (!this.keep()) this.leave(); }, ms);
  }
  // Slide out: the chrome stays over the page until it's out of sight, then goes back underneath
  leave() {
    if (!this.shown || this.leaving) return;
    this.leaving = setTimeout(() => { this.leaving = null; this.shown = null; this.layout(); }, SLIDE_OUT + 40);
    this.layout();
  }
  // Don't hide after all, even when half way out
  stay() {
    clearTimeout(this.hideTimer);
    this.hideTimer = null;
    if (!this.leaving) return;
    clearTimeout(this.leaving);
    this.leaving = null;
    this.layout();
  }
  peek() { if (this.hides && this.sideways && this.ready && !this.shown) { this.reveal('side'); this.hideSoon(1200); } }
  pageFullScreen(on) { this.pageFull = on; if (on !== this.base.isFullScreen()) this.base.setFullScreen(on); this.layout(); }

  // -- tell the chrome
  post(...m) { if (this.closed) return; if (this.ready) this.ui.webContents.send(...m); else this.queue.push(m); }
  send() {
    this.sendTimer ??= setTimeout(() => {
      this.sendTimer = null;
      if (this.closed || !this.ready) return;
      const t = this.current, c = t?.contents, b = this.app.blocker, z = c ? c.getZoomFactor() : 1;
      const title = t?.title ? `${t.title} — ${NAME}${this.private ? ' (private)' : ''}` : NAME;
      if (title !== this.base.getTitle()) { this.base.setTitle(title); this.app.checkOnScreen(); }
      this.ui.webContents.send('state', {
        tabs: this.tabs.map(t => ({ id: t.id, title: t.title || t.url, icon: t.icon, loading: t.loading, audio: t.audible, pinned: t.pinned, asleep: t.asleep || !t.view })),
        current: t?.id, url: !t || t.isHome ? '' : t.url, loading: !!t?.loading, back: !!c?.navigationHistory.canGoBack(), forward: !!c?.navigationHistory.canGoForward(),
        web: isWeb(t?.url), secure: /^https:/.test(t?.url || ''), block: b.on(t?.url || ''), ready: !!b.engine, blocked: t?.blocked || 0, starred: !!t && this.app.bookmarks.find(t.url) !== null,
        downloads: this.app.downloads.active, anyDownloads: this.app.downloads.items.length > 0, zoom: Math.abs(z - 1) > 0.01 ? Math.round(z * 100) : 0,
        private: this.private, sideways: this.sideways, mode: this.pageFull ? 'none' : this.mode, key: this.app.passwords.enabled, side: SIDE,
      });
    }, 30);
  }

  // -- pop-ups
  pop(kind, data = {}) {
    this.stay();
    if (this.hides && this.shown !== 'top') { this.shown = 'top'; if (this.over.has('pop')) this.layout(); }
    this.setOver('pop', true);
    this.post('pop', kind, data);
    this.ui.webContents.focus();
  }
  closePop(kind) { this.post('close-pop', kind); }
  popClosed(kind) {
    this.setOver('pop', false);
    if (kind === 'ask') this.current?.answer(null);
    if (this.shown) this.hideSoon(600);
    if (!this.typing) this.current?.contents?.focus();
    if (this.current?.prompts.length) this.showAsk();
  }
  showAsk() { const q = this.current?.prompts[0]; if (q) { const { resolve, ...rest } = q; this.pop('ask', rest); } }

  open(kind) {  // the toolbar's buttons and their shortcuts
    const t = this.current, { app } = this, b = app.blocker;
    if (!t) return;
    if (kind === 'shield') {
      const site = isWeb(t.url) ? siteKey(t.url) : '';
      this.pop('shield', { on: this.prefs.block !== false, site, off: !!site && b.offFor(t.url), blocked: t.blocked, status: b.status(), busy: b.busy, everywhere: !!this.prefs.hide_everywhere,
        lists: Object.entries(LISTS).map(([id, [name, about]]) => ({ id, name, about, on: b.wanted.includes(id) })) });
    } else if (kind === 'star') {
      if (!isWeb(t.url) && !t.url.startsWith('file:')) return this.toast('There’s nothing to bookmark here');
      const isNew = !app.bookmarks.find(t.url), mark = app.bookmarks.add(t.url, t.title);
      app.refresh();
      this.pop('star', { url: mark.u, title: app.bookmarks.titleOf(mark), isNew });
    } else if (kind === 'bookmarks') this.pop('bookmarks', { items: app.bookmarks.items.map(m => ({ url: m.u, title: app.bookmarks.titleOf(m) })) });
    else if (kind === 'downloads') this.pop('downloads', { items: app.downloads.list() });
    else if (kind === 'site') {
      if (!isWeb(t.url)) return;
      const host = siteKey(t.url);
      this.pop('site', { host, secure: t.url.startsWith('https:'), perms: Object.entries(this.prefs.perms?.[host] || {}).map(([k, v]) => `${k} ${v ? 'allowed' : 'blocked'}`) });
    }
  }

  // Short notes and the address of the link under the pointer, over the page's bottom left corner
  note(text, ms, kind) {
    if (this.closed) return;
    clearTimeout(this.noteTimer);
    if (!text) { if (this.floating === 'link' || kind === 'toast') { this.floating = null; this.float?.setVisible(false); } return; }
    if (kind === 'link' && this.floating === 'toast') return;
    this.floating = kind;
    const show = () => { if (!this.closed) this.float.webContents.send('note', text, this.app.theme.vars); };
    if (this.float) show();
    else { this.float = this.chromeView('float.html'); this.float.setVisible(false); this.float.webContents.once('did-finish-load', show); }
    if (ms) this.noteTimer = setTimeout(() => this.note('', 0, 'toast'), ms);
  }
  noteSize(w, h) {
    if (!this.floating || this.closed) return;
    const { width, height } = this.base.getContentBounds(), x = !this.hides && this.sideways && !this.pageFull ? SIDE : 0;
    this.float.setBounds({ x: x + 8, y: height - h - 8, width: Math.min(w, width - x - 16), height: h });
    this.float.setVisible(true);
    this.stack();
  }
  toast(text, ms = 4000) { this.note(text, ms, 'toast'); }
  hover(url) {
    clearTimeout(this.hoverTimer);
    if (!url) return this.note('', 0, 'link');
    this.hoverTimer = setTimeout(() => { this.app.preconnect(this, url); this.note(decodeURI2(url), 0, 'link'); }, 150);  // a passing pointer does nothing
  }

  // -- tabs
  nPinned() { return this.tabs.filter(t => t.pinned).length; }
  newTab(url = HOME, { background, after, at, title, icon, pinned, lazy, adopt } = {}) {
    const t = new Tab(this, { url, title, icon, pinned });
    let i = at ?? (after ? this.tabs.indexOf(after) + 1 : this.tabs.length);
    i = pinned ? Math.min(i, this.nPinned()) : Math.max(i, this.nPinned());
    this.tabs.splice(i, 0, t);
    if (adopt) t.makeView(adopt);
    else if (!lazy) t.load(url);
    if (background) { if (t.view) t.hidden(); } else this.show(t);
    this.saveSoon();
    this.send();
    return t;
  }
  show(t, { focus = true } = {}) {
    if (!t || this.closed) return;
    const old = this.current;
    if (old !== t) {
      this.closePop();
      if (this.strips.has('find')) this.findClose();
      this.current = t;
      if (old && this.tabs.includes(old)) { old.view?.setVisible(false); old.hidden(); }
      if (!t.view) t.wake();
      this.peek();
    }
    this.offScreen = false;
    t.view.setVisible(true);
    if (focus) this.focusPage();
    if (t.prompts.length) this.showAsk();
    this.saveSoon();
    this.send();
  }
  focusPage() { const t = this.current; if (!t) return; t.contents?.focus(); if (t.isHome) this.app.focusHome(t); }

  closeTab(t) {
    const i = this.tabs.indexOf(t);
    if (i < 0) return;
    if (!t.isHome && !this.private) { this.closedTabs.push({ url: t.url, at: i, pinned: t.pinned, title: t.title }); this.closedTabs.splice(0, this.closedTabs.length - 25); }
    if (this.tabs.length === 1) return this.base.close();
    this.tabs.splice(i, 1);
    if (this.pending?.tab === t) this.saveAnswer('later');
    if (this.current === t) this.show(this.tabs[Math.min(i, this.tabs.length - 1)]);
    t.drop();
    this.saveSoon();
    this.send();
  }
  reopen() { const c = this.closedTabs.pop(); if (c) this.newTab(c.url, c); }
  step(n) { this.show(this.tabs[(this.tabs.indexOf(this.current) + n + this.tabs.length) % this.tabs.length]); }
  move(t, to) {
    const from = this.tabs.indexOf(t);
    if (from < 0) return;
    this.tabs.splice(from, 1);
    const pins = this.nPinned();  // pinned tabs stay together at the start
    this.tabs.splice(t.pinned ? Math.min(Math.max(to, 0), pins) : Math.min(Math.max(to, pins), this.tabs.length), 0, t);
    this.saveSoon();
    this.send();
  }
  pin(t, on = !t.pinned) {
    if (t.pinned === on) return;
    t.pinned = on;
    t.pinUrl = on ? t.url : '';
    this.tabs.splice(this.tabs.indexOf(t), 1);
    this.tabs.splice(this.nPinned(), 0, t);
    if (on) this.toast(`Pinned: ${t.title} stays loaded and opens with the browser`);
    else if (t !== this.current) t.hidden();
    this.saveSoon();
    this.send();
  }
  go(text) {
    const url = this.app.resolve(text);
    this.typing = false;
    if (this.current) { this.current.load(url); this.current.contents?.focus(); }
    if (this.shown) this.hideSoon(100);
  }

  session_() { return { tabs: this.tabs.filter(t => !t.pinned && t.url).map(t => ({ url: t.url, title: t.title, icon: isWeb(t.icon) ? t.icon : '' })), active: Math.max(0, this.tabs.filter(t => !t.pinned).indexOf(this.current)) }; }
  saveSoon() { if (!this.private && !this.closed) this.app.saveSession(); }

  // -- find
  find() { this.strips.add('find'); this.layout(); this.ui.webContents.focus(); this.post('find-open'); }
  findText(text, way) {
    const c = this.current?.contents;
    if (!c) return;
    if (!text) { c.stopFindInPage('clearSelection'); this.post('found', null); return; }
    c.findInPage(text, { forward: way !== -1, findNext: !way });  // findNext: true starts a new search
  }
  findClose() { this.strips.delete('find'); this.post('find-close'); this.current?.contents?.stopFindInPage('keepSelection'); this.layout(); }

  // -- the "save this login?" bar
  offerSave(tab, p) {
    if (tab !== this.current) return;
    this.pending = { ...p, tab };
    clearTimeout(this.pendingTimer);
    this.pendingTimer = setTimeout(() => this.saveAnswer('later'), 120e3);  // forget it if left unanswered
    this.strips.add('save');
    this.post('save-offer', { text: `Save your login for ${bare(p.host)}${p.username ? ' as ' + p.username : ''} to 1Password?` });
    this.layout();
  }
  saveAnswer(what) {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    clearTimeout(this.pendingTimer);
    this.strips.delete('save');
    this.post('save-offer', null);
    this.layout();
    if (what === 'save') this.app.passwords.save(this, p);
    else { p.password = ''; if (what === 'never') this.app.passwords.never(p.host); }
  }
  hideSaveFor(tab, url) { if (this.pending?.tab === tab && siteKey(url) !== bare(this.pending.host)) this.saveAnswer('later'); }

  // -- mpv
  async playInMpv(link) {
    const page = this.current, v = mpv.videoOf(link || page?.url);
    if (!v) return this.toast('This works on a YouTube video’s page');
    if (!which('mpv')) return this.toast('mpv isn’t installed: sudo pacman -S mpv yt-dlp', 8000);
    let { start } = v;
    if (!link && page.contents) {  // carry on from where the page was, and stop it
      const at = await page.contents.executeJavaScript(`(() => { const v = document.querySelector('video.html5-main-video, video'); if (!v) return 0; v.pause(); return v.currentTime; })()`).catch(() => 0);
      if (at >= 1) start = at;
    }
    const log = path.join(DATA, 'mpv.log'), out = fs.openSync(log, 'w');
    const p = spawn('mpv', mpv.args(v.url, start), { detached: true, stdio: ['ignore', out, out] });
    fs.closeSync(out);
    p.on('error', e => this.toast('mpv didn’t start: ' + e.message, 8000));
    p.on('exit', code => { if (code && code !== 4) this.toast('mpv couldn’t play it: ' + (mpv.failure(fs.readFileSync(log, 'utf8')) || 'error ' + code), 8000); });
    p.unref();
    this.toast('Opening in mpv…');
  }

  // -- keys, wherever the cursor is. true: it was one of ours
  key(i) {
    if (i.type !== 'keyDown') return false;
    const k = i.key.toLowerCase(), t = this.current, c = t?.contents, nav = c?.navigationHistory, mods = (i.control ? 'c' : '') + (i.shift ? 's' : '') + (i.alt ? 'a' : '') + (i.meta ? 'm' : '');
    const keys = {
      'c+t': () => this.newTab(), 'c+w': () => t && this.closeTab(t), 'c+l': () => this.focusAddress(), 'c+k': () => this.focusAddress(), 'c+r': () => t?.reload(), 'c+f': () => this.find(),
      'c+n': () => this.app.newWindow(), 'c+q': () => this.app.quit(), 'c+p': () => c?.print(), 'c+g': () => this.post('find-step', 1), 'c+=': () => t?.zoom(1), 'c++': () => t?.zoom(1),
      'c+-': () => t?.zoom(-1), 'c+0': () => t?.zoom(0), 'c+tab': () => this.step(1), 'c+pagedown': () => this.step(1), 'c+pageup': () => this.step(-1), 'c+d': () => this.open('star'),
      'c+s': () => isWeb(t?.url) && c.downloadURL(t.url),
      'cs+t': () => this.reopen(), 'cs+n': () => this.app.newWindow({ private: true }), 'cs+l': () => this.app.passwords.enabled && this.app.passwords.fill(this), 'cs+r': () => t?.reload(true),
      'cs+i': () => this.inspect(), 'cs+j': () => this.inspect(), 'cs+tab': () => this.step(-1), 'cs+g': () => this.post('find-step', -1), 'cs+w': () => this.base.close(),
      'cs+pageup': () => this.move(t, this.tabs.indexOf(t) - 1), 'cs+pagedown': () => this.move(t, this.tabs.indexOf(t) + 1), 'cs++': () => t?.zoom(1), 'cs+_': () => t?.zoom(-1),
      'cs+m': () => this.playInMpv(), 'cs+o': () => this.open('bookmarks'),
      'a+arrowleft': () => nav?.canGoBack() && nav.goBack(), 'a+arrowright': () => nav?.canGoForward() && nav.goForward(), 'a+home': () => t?.load(HOME), 'a+d': () => this.focusAddress(),
      '+f5': () => t?.reload(), 's+f5': () => t?.reload(true), '+f6': () => this.focusAddress(), '+f11': () => this.base.setFullScreen(!this.base.isFullScreen()), '+f12': () => this.inspect(),
    };
    const act = keys[mods + '+' + k];
    if (act) { act(); return true; }
    if (mods === 'c' && /^[1-9]$/.test(k)) { const to = k === '9' ? this.tabs.at(-1) : this.tabs[k - 1]; if (to) this.show(to); return true; }
    if (mods === '' && k === 'escape' && t?.loading && !this.over.size) c?.stop();  // and the page still hears it
    return false;
  }
  focusAddress() { if (this.hides) { this.typing = true; this.reveal('top'); } this.ui.webContents.focus(); this.post('focus-address'); }
  inspect() { const c = this.current?.contents; if (!c) return; if (c.isDevToolsOpened()) c.closeDevTools(); else c.openDevTools({ mode: 'detach' }); }

  // -- menus
  pageMenu(t, p) {
    const c = t.contents, items = [], sep = { type: 'separator' }, link = isWeb(p.linkURL) ? p.linkURL : '', nav = c.navigationHistory;
    if (link) {
      if (mpv.videoOf(link)) items.push({ label: 'Play Link in mpv', click: () => this.playInMpv(link) }, sep);
      items.push({ label: 'Open Link in New Tab', click: () => this.newTab(link, { background: true, after: t }) },
        { label: 'Open Link in New Window', click: () => this.app.newWindow({ urls: [link], private: this.private }) },
        { label: 'Copy Link', click: () => clipboard.writeText(link) }, { label: 'Save Link…', click: () => c.downloadURL(link) }, sep);
    }
    if (p.mediaType === 'image' && p.hasImageContents) items.push({ label: 'Open Image in New Tab', enabled: isWeb(p.srcURL), click: () => this.newTab(p.srcURL, { background: true, after: t }) },
      { label: 'Copy Image', click: () => c.copyImageAt(p.x, p.y) }, { label: 'Save Image', click: () => c.downloadURL(p.srcURL) }, sep);
    if (p.isEditable) {
      for (const s of p.dictionarySuggestions.slice(0, 4)) items.push({ label: s, click: () => c.replaceMisspelling(s) });
      if (p.misspelledWord) items.push({ label: 'Add to Dictionary', click: () => this.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, sep);
      items.push({ label: 'Undo', click: () => c.undo(), enabled: p.editFlags.canUndo }, sep, { label: 'Cut', click: () => c.cut(), enabled: p.editFlags.canCut }, { label: 'Copy', click: () => c.copy(), enabled: p.editFlags.canCopy },
        { label: 'Paste', click: () => c.paste(), enabled: p.editFlags.canPaste }, { label: 'Select All', click: () => c.selectAll() }, sep);
    } else if (p.selectionText.trim()) {
      const words = p.selectionText.trim();
      items.push({ label: 'Copy', click: () => c.copy() }, { label: `Search for “${words.length > 24 ? words.slice(0, 24) + '…' : words}”`,
        click: () => this.newTab((ENGINES[this.prefs.engine] || ENGINES.google)[1] + encodeURIComponent(words.slice(0, 500)), { after: t }) }, sep);
    }
    if (!link && !p.isEditable) items.push({ label: 'Back', enabled: nav.canGoBack(), click: () => nav.goBack() }, { label: 'Forward', enabled: nav.canGoForward(), click: () => nav.goForward() },
      { label: 'Reload', click: () => t.reload() }, sep);
    if (!link && mpv.videoOf(t.url)) items.push({ label: 'Play Video in mpv', click: () => this.playInMpv() });
    if (!t.isHome) items.push({ label: 'Copy Page Address', click: () => this.copyAddress() });
    items.push({ label: 'Inspect', click: () => c.inspectElement(p.x, p.y) });
    Menu.buildFromTemplate(items).popup({ window: this.base });
  }
  editMenu({ selected, any, secret }) {  // for the chrome's own text boxes
    const c = this.ui.webContents, act = what => () => { c.focus(); c[what](); };
    this.editing = true;  // an auto-hidden toolbar stays out while the menu is up
    Menu.buildFromTemplate([
      { label: 'Cut', enabled: selected && !secret, click: act('cut') }, { label: 'Copy', enabled: selected && !secret, click: act('copy') },
      { label: 'Paste', enabled: clipboard.availableFormats().some(f => f.startsWith('text/')), click: act('paste') }, { type: 'separator' },
      { label: 'Select All', enabled: any, click: act('selectAll') },
    ]).popup({ window: this.base, callback: () => { this.editing = false; if (this.shown && !this.keep()) this.hideSoon(600); } });
  }
  tabMenu(t) {
    Menu.buildFromTemplate([
      { label: t.pinned ? 'Unpin Tab' : 'Pin Tab', click: () => this.pin(t) }, { label: 'Reload', click: () => t.reload() },
      { label: 'Duplicate', click: () => this.newTab(t.url, { after: t }) }, { type: 'separator' },
      { label: 'Close Tab', click: () => this.closeTab(t) }, { label: 'Close Other Tabs', enabled: this.tabs.some(o => o !== t && !o.pinned), click: () => { this.show(t); for (const o of [...this.tabs]) if (o !== t && !o.pinned) this.closeTab(o); } },
    ]).popup({ window: this.base });
  }
  copyAddress() { const t = this.current; if (t && !t.isHome) { clipboard.writeText(t.url); this.toast('Address copied'); } }
}

// 'https://x/%C3%A9' -> 'https://x/é', when it can be read that way
function decodeURI2(url) { try { return decodeURI(url); } catch { return url; } }

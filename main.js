// SimpleHome Browser, on Chromium's engine, through the system's Electron.
import { app, Menu, dialog, ipcMain, net, protocol, session } from 'electron';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Blocker, LISTS } from './app/blocker.js';
import { Downloads } from './app/downloads.js';
import { Passwords } from './app/passwords.js';
import { DATA, DESKTOP_ID, NAME, OLD_DATA, ROOT } from './app/paths.js';
import { attachPermissions } from './app/permissions.js';
import { Theme } from './app/theme.js';
import { Window } from './app/window.js';
import { ENGINES, HOME, hostOf, isWeb, resolve } from './lib/address.js';
import { Bookmarks } from './lib/bookmarks.js';
import { History } from './lib/history.js';
import { Watcher } from './lib/hypr.js';
import { hints, languages, userAgent } from './lib/identity.js';
import { importOld } from './lib/importer.js';
import { Store } from './lib/store.js';

const SLEEP_NOW = -1;  // the sleep_minutes value for "Right away"
const GRACE = +(process.env.SIMPLEHOME_NEXT_GRACE || 10) * 1000;  // still a few seconds, so glancing back doesn't reload
const SLEEP_CHOICES = [[SLEEP_NOW, 'Right away'], [5, 'After 5 minutes'], [10, 'After 10 minutes'], [30, 'After 30 minutes'], [0, 'Never']];
const BUSY = 10, BUSY_CHECKS = 2, CHECK = 30e3;  // a hidden page using 10% of a core for two checks doesn't wait out a timed sleep

fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
app.setName(NAME);
app.setDesktopName?.(DESKTOP_ID);
app.setPath('userData', DATA);
app.commandLine.appendSwitch('password-store', 'gnome-libsecret');  // encrypts the cookies, as Chromium does here
app.commandLine.appendSwitch('enable-features', 'AcceleratedVideoDecodeLinuxGL,AcceleratedVideoDecodeLinuxZeroCopyGL');
app.userAgentFallback = userAgent(app.userAgentFallback);
protocol.registerSchemesAsPrivileged([{ scheme: 'simplehome', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }]);

class Browser {
  constructor() {
    this.windows = [];
    this.lastUsed = null;
    this.trusted = new Set();  // certificates the person chose to continue with, until the browser quits
    this.quitting = false;
    this.pinsPlaced = false;
    const first = !fs.existsSync(path.join(DATA, 'prefs.json')), old = first && OLD_DATA ? importOld(OLD_DATA) : null;
    this.prefs = new Store(path.join(DATA, 'prefs.json'), { engine: 'google', restore: true, block: true, session: [], pinned: [], ...old?.prefs });
    const saved = new Store(path.join(DATA, 'bookmarks.json'), old?.bookmarks || []), seen = new Store(path.join(DATA, 'history.json'), old?.history || []);
    this.bookmarks = new Bookmarks(saved);
    this.history = new History(seen);
    this.homeStorage = old?.home && Object.keys(old.home).length ? old.home : null;  // put in place when SimpleHome first opens
    if (first) for (const s of [this.prefs, saved, seen]) s.flush();
    this.stores = [this.prefs, saved, seen];
    this.theme = new Theme(vars => { for (const w of this.windows) { w.post('theme', vars); w.base.setBackgroundColor(vars.bg); } });
    this.blocker = new Blocker(this.prefs, path.join(DATA, 'filters'), { changed: () => this.refresh(), isLoading: () => this.tabs().some(t => t.loading) });
    this.downloads = new Downloads(() => { for (const w of this.windows) { w.send(); w.post('downloads', this.downloads.list()); } });
    this.passwords = new Passwords(this.prefs);
  }

  tabs() { return this.windows.flatMap(w => w.tabs); }
  tabOf(c) { return c && this.tabs().find(t => t.view?.webContents === c); }
  refresh() { for (const w of this.windows) { w.send(); w.post('blocker', { status: this.blocker.status(), busy: this.blocker.busy }); } }
  resolve(text) { return resolve(text, this.prefs.data.engine, os.homedir()); }

  // -- every session (the everyday one, and one per private window)
  prepare(s) {
    const extra = hints(process.versions.chrome);
    s.setUserAgent(app.userAgentFallback, languages(app.getLocale()));
    s.webRequest.onBeforeSendHeaders({ urls: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'] }, (d, reply) => reply({ requestHeaders: { ...extra, ...d.requestHeaders } }));
    const home = pathToFileURL(path.join(ROOT, 'home/index.html')).href;
    s.protocol.handle('simplehome', async r => {
      if (new URL(r.url).pathname !== '/') return new Response('', { status: 404 });
      return new Response((await net.fetch(home)).body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    });
    this.blocker.attach(s, c => { const t = this.tabOf(c); if (t) { t.blocked++; if (t === t.win.current) t.win.send(); } });
    this.downloads.attach(s);
    attachPermissions(s, { prefs: this.prefs, tabOf: c => this.tabOf(c) });
  }

  // -- SimpleHome
  homeReady(tab) {
    const c = tab.contents;
    if (this.homeStorage && !tab.win.private) {
      const all = this.homeStorage;
      this.homeStorage = null;
      c.executeJavaScript(`for (const [k, v] of Object.entries(${JSON.stringify(all)})) if (localStorage.getItem(k) === null || k !== 'homepage.visits') localStorage.setItem(k, v); location.reload()`).catch(() => {});
      return;
    }
    // the address bar searches with whatever SimpleHome is set to
    c.executeJavaScript(`localStorage.getItem('homepage.engine') || ''`).then(v => {
      const key = Object.keys(ENGINES).find(k => ENGINES[k][1] === v);
      if (key && !tab.win.private && key !== this.prefs.data.engine) { this.prefs.data.engine = key; this.prefs.changed(); }
    }).catch(() => {});
    if (tab === tab.win.current && !tab.win.typing && !tab.win.over.size) this.focusHome(tab);
  }
  focusHome(tab) { tab.contents?.executeJavaScript(`document.getElementById('searchInput')?.focus()`).catch(() => {}); }
  setEngine(key) {
    this.prefs.data.engine = key;
    this.prefs.changed();
    const url = JSON.stringify(ENGINES[key][1]);
    for (const t of this.tabs()) if (t.isHome) t.contents?.executeJavaScript(`localStorage.setItem('homepage.engine', ${url}); var s = document.getElementById('engineSelect'); if (s) s.value = ${url};`).catch(() => {});
  }

  // Get a connection ready (name lookup, TCP, TLS); nothing is requested until the page is opened
  preconnect(win, url) {
    if (!isWeb(url)) return;
    const { origin } = new URL(url), now = Date.now();
    if (now - ((this.warmed ??= new Map()).get(origin) || 0) < 10e3) return;
    if (this.warmed.size > 200) this.warmed.clear();
    this.warmed.set(origin, now);
    win.session.preconnect({ url: origin, numSockets: 1 });
  }

  // -- sleeping tabs
  get sleepMinutes() { const m = this.prefs.data.sleep_minutes; return SLEEP_CHOICES.some(c => c[0] === m) ? m : SLEEP_NOW; }
  sleepLater(t) {
    if (this.sleepMinutes !== SLEEP_NOW) return;
    clearTimeout(t.sleepTimer);
    t.sleepTimer = setTimeout(() => { if (this.sleepMinutes === SLEEP_NOW && t.canSleep() && !this.sharesPage(t)) t.sleep(); }, GRACE);
  }
  sharesPage(t) { const pid = t.contents?.getOSProcessId(); return !!pid && this.tabs().some(o => o !== t && o.contents?.getOSProcessId() === pid); }
  sleepCheck() {
    const minutes = this.sleepMinutes, now = Date.now();
    if (!minutes) return;
    const cpu = new Map(app.getAppMetrics().map(m => [m.pid, m.cpu.percentCPUUsage]));
    for (const t of this.tabs()) {
      if (!t.canSleep()) { t.busyChecks = 0; continue; }
      t.busyChecks = cpu.get(t.contents.getOSProcessId()) >= BUSY ? t.busyChecks + 1 : 0;
      const waited = now - t.hiddenAt >= (minutes === SLEEP_NOW ? GRACE : minutes * 60e3);
      if ((waited || t.busyChecks >= BUSY_CHECKS) && !this.sharesPage(t)) t.sleep();
    }
  }

  // -- windows Hyprland isn't showing: hide the page, so it stops its timers and animations
  async checkOnScreen() {
    const titles = await this.watcher?.titles(process.pid);
    if (!titles) {  // Hyprland can't say: show everything
      for (const w of this.windows) if (w.offScreen) { w.offScreen = false; w.current?.view?.setVisible(true); }
      return;
    }
    for (const w of this.windows) {
      if (w.closed) continue;
      const on = titles[w.base.getTitle()];  // undefined: its title is just changing
      if (on === false && !w.offScreen) w.parkTimer ??= setTimeout(() => {
        w.parkTimer = null;
        if (!w.closed && !w.current?.audible) { w.offScreen = true; w.current?.view?.setVisible(false); }
      }, 2000);
      else if (on) {
        clearTimeout(w.parkTimer);
        w.parkTimer = null;
        if (w.offScreen) { w.offScreen = false; w.current?.view?.setVisible(true); }
      }
    }
  }

  // -- windows
  newWindow({ urls = [], private: priv = false, saved } = {}) {
    const w = new Window(this, { private: priv });
    this.windows.push(w);
    if (!priv) this.lastUsed = w;
    if (!priv && !this.pinsPlaced) {  // pinned tabs come back at every start, in the first ordinary window
      this.pinsPlaced = true;
      for (const p of this.prefs.data.pinned) { const url = typeof p === 'string' ? p : p?.url; if (url) w.newTab(url, { title: p.title, icon: p.icon, pinned: true, background: true, lazy: true }); }
      if (w.tabs.length) this.loadPins(w);
    }
    const pins = w.tabs.length;
    for (const t of saved?.tabs || []) w.newTab(t.url, { title: t.title, icon: t.icon, background: true, lazy: true });  // they load when opened
    for (const u of urls) w.newTab(u);
    if (!urls.length) { if (w.tabs.length > pins) w.show(w.tabs[pins + saved.active] || w.tabs[pins]); else w.newTab(); }
    return w;
  }
  // in the background, once the page in front has loaded
  loadPins(w, tries = 0) {
    setTimeout(() => {
      if (w.closed) return;
      if (w.current?.loading && tries < 12) return this.loadPins(w, tries + 1);
      for (const t of w.tabs) if (t.pinned && !t.view) t.load(t.url);
    }, tries ? 1000 : 3000);
  }
  saveSession() {
    if (this.quitting) return;
    const normal = this.windows.filter(w => !w.private && !w.closed && w.tabs.length);
    if (!normal.length) return;  // the last one closing: keep it for next time
    this.prefs.data.session = normal.map(w => w.session_());
    if (this.pinsPlaced) this.prefs.data.pinned = normal.flatMap(w => w.tabs.filter(t => t.pinned).map(t => ({ url: t.pinUrl,  // not where it is now: signed out, that's a sign-in page
      title: t.title, icon: isWeb(t.icon) ? t.icon : '' })));
    this.prefs.changed();
  }
  windowClosing(w) {
    if (w.private) return;
    const others = this.windows.some(o => o !== w && !o.private && !o.closed);
    if (others && w.nPinned()) {  // its pinned tabs move to another window rather than being lost
      const to = this.windows.find(o => o !== w && !o.private && !o.closed);
      for (const t of w.tabs.filter(t => t.pinned)) to.newTab(t.pinUrl, { title: t.title, icon: t.icon, pinned: true, background: true });
    }
    if (!others) this.saveSession();
  }
  windowClosed(w) {
    this.windows = this.windows.filter(o => o !== w);
    if (this.lastUsed === w) this.lastUsed = this.windows.find(o => !o.private) || null;
    if (w.private) w.session.closeAllConnections().catch(() => {});
    if (!this.windows.length) { this.flush(); app.quit(); } else this.saveSession();
  }
  flush() { for (const s of this.stores) s.flush(); }
  quit() { this.saveSession(); this.quitting = true; for (const w of [...this.windows]) w.base.close(); }

  // -- another start, or a link from another app
  open(args, { first } = {}) {
    const priv = args.some(a => ['--private-window', '--incognito', '--private', '-private'].includes(a)), fresh = args.some(a => ['--new-window', '-new-window'].includes(a));
    const urls = args.filter(a => a && !a.startsWith('-')).map(a => /^[a-z][a-z0-9+.-]*:/i.test(a) && !fs.existsSync(a) ? a : fs.existsSync(a) ? pathToFileURL(path.resolve(a)).href : a).map(a => this.resolve(a));
    const session = this.prefs.data.session;
    if (first && !priv && this.prefs.data.restore !== false && session.some(s => s.tabs?.length)) {
      const wins = session.filter(s => s.tabs?.length).map(saved => this.newWindow({ saved }));
      for (const u of urls) wins[0].newTab(u);
    } else if (first || priv || fresh || !urls.length || !this.lastUsed) this.newWindow({ urls, private: priv });
    else for (const u of urls) this.lastUsed.newTab(u);
    if (!first) this.raise();
  }
  // Hyprland doesn't let a window raise itself, so ask it to
  raise() {
    (this.lastUsed || this.windows.at(-1))?.base.focus();
    if (process.env.HYPRLAND_INSTANCE_SIGNATURE) setTimeout(() => spawn('omarchy-hyprland-focus-app', [`^${path.parse(DESKTOP_ID).name}$`], { stdio: 'ignore' }).on('error', () => {}), 150);
  }

  confirm(win, message, detail, ok) { return dialog.showMessageBoxSync(win.base, { type: 'question', message, detail, buttons: ['Cancel', ok], defaultId: 0, cancelId: 0, noLink: true }) === 1; }
  confirmLeave(win) { return this.confirm(win, 'Leave this page?', 'What you’ve typed on it may not be saved.', 'Leave'); }
  say(win, message, detail) { dialog.showMessageBox(win.base, { message, detail, buttons: ['OK'] }); }

  async clearData(win) {
    if (!this.confirm(win, 'Clear cookies and site data?', 'You’ll be signed out of websites. SimpleHome’s shortcuts and settings are kept.', 'Clear')) return;
    await session.defaultSession.clearData({ excludeOrigins: ['simplehome://home'], originMatchingMode: 'origin-in-all-contexts' });
    win.toast('Cookies and site data cleared');
  }
  makeDefault(win) {
    const env = { ...process.env, XDG_CURRENT_DESKTOP: '' };
    delete env.BROWSER;
    execFile('xdg-settings', ['set', 'default-web-browser', DESKTOP_ID], { env, timeout: 10e3 }, e => {
      if (e) return this.say(win, 'Couldn’t change the default browser', 'Run ./install.sh first, so the app launcher knows this browser.');
      execFile('xdg-mime', ['default', DESKTOP_ID, 'x-scheme-handler/http', 'x-scheme-handler/https', 'text/html', 'application/xhtml+xml'], () => {});
      this.say(win, `${NAME} is now your default browser`, 'Links from other apps open here.');
    });
  }

  // -- the menu button
  menu(w, x, y) {
    const t = w.current, p = this.prefs.data, sep = { type: 'separator' };
    const flag = (label, key, on, then) => ({ label, type: 'checkbox', checked: on, click: () => { p[key] = !on; this.prefs.changed(); then?.(); } });
    const relayout = () => { for (const o of this.windows) { o.shown = null; o.layout(); } };
    Menu.buildFromTemplate([
      { label: 'New Tab', accelerator: 'Ctrl+T', registerAccelerator: false, click: () => w.newTab() },
      { label: 'New Window', accelerator: 'Ctrl+N', registerAccelerator: false, click: () => this.newWindow() },
      { label: 'New Private Window', accelerator: 'Ctrl+Shift+N', registerAccelerator: false, click: () => this.newWindow({ private: true }) },
      { label: 'Reopen Closed Tab', accelerator: 'Ctrl+Shift+T', registerAccelerator: false, enabled: w.closedTabs.length > 0, click: () => w.reopen() },
      { label: 'Pin This Tab', type: 'checkbox', checked: !!t?.pinned, click: () => t && w.pin(t) }, sep,
      { label: 'Bookmark This Page', accelerator: 'Ctrl+D', registerAccelerator: false, click: () => w.open('star') },
      { label: 'Bookmarks', accelerator: 'Ctrl+Shift+O', registerAccelerator: false, click: () => w.open('bookmarks') },
      { label: 'Find on Page', accelerator: 'Ctrl+F', registerAccelerator: false, click: () => w.find() },
      { label: 'Zoom', submenu: [['Zoom In', 'Ctrl+=', 1], ['Zoom Out', 'Ctrl+-', -1], ['Actual Size', 'Ctrl+0', 0]].map(([label, accelerator, way]) => ({ label, accelerator, registerAccelerator: false, click: () => t?.zoom(way) })) },
      { label: 'Print…', accelerator: 'Ctrl+P', registerAccelerator: false, click: () => t?.contents?.print() },
      { label: 'Downloads', click: () => w.open('downloads') }, sep,
      { label: 'Search With', submenu: Object.entries(ENGINES).map(([key, [label]]) => ({ label, type: 'radio', checked: p.engine === key, click: () => this.setEngine(key) })) },
      { label: '1Password', enabled: this.passwords.op.available, submenu: [
        { label: 'Open the 1Password App', enabled: !!this.passwords.op.app, click: () => this.passwords.op.openApp() }, sep,
        flag('Fill Logins (Ctrl+Shift+L)', 'op_fill', p.op_fill !== false, () => this.refresh()), flag('Offer to Save New Logins', 'op_save', p.op_save !== false)] },
      { label: 'Sleep Background Tabs', submenu: SLEEP_CHOICES.map(([m, label]) => ({ label, type: 'radio', checked: this.sleepMinutes === m,
        click: () => { p.sleep_minutes = m; this.prefs.changed(); for (const o of this.tabs()) if (o !== o.win.current) this.sleepLater(o); } })) },
      flag('Tabs on the Side', 'vertical_tabs', p.vertical_tabs !== false, relayout),
      flag('Auto-hide Toolbar and Tabs', 'autohide', !!p.autohide, relayout),
      flag('Reopen Last Session’s Tabs', 'restore', p.restore !== false),
      { label: 'Clear History…', click: () => { if (this.confirm(w, 'Clear browsing history?', 'The address bar forgets every site it has seen.', 'Clear')) this.history.clear(); } },
      { label: 'Clear Cookies and Site Data…', click: () => this.clearData(w) },
      { label: 'Make Default Browser', click: () => this.makeDefault(w) }, sep,
      { label: 'Developer Tools', accelerator: 'F12', registerAccelerator: false, click: () => w.inspect() },
      { label: 'About', click: () => this.say(w, `${NAME} ${this.version}`, `Chromium ${process.versions.chrome} · Electron ${process.versions.electron}`) },
      { label: 'Quit', accelerator: 'Ctrl+Q', registerAccelerator: false, click: () => this.quit() },
    ]).popup({ window: w.base, x, y });
  }

  // -- what the chrome's buttons and fields ask for
  handle(w, what, a) {
    const t = w.current, c = t?.contents, b = this.blocker, p = this.prefs.data, tab = id => w.tabs.find(o => o.id === id);
    const relist = () => { this.prefs.changed(); this.refresh(); };
    const acts = {
      back: () => c?.navigationHistory.goBack(), forward: () => c?.navigationHistory.goForward(), home: () => t?.load(HOME), reload: () => t?.loading ? c?.stop() : t?.reload(),
      'new-tab': () => w.newTab(), menu: () => this.menu(w, Math.round(a.x), Math.round(a.y)), fill: () => this.passwords.fill(w), copy: () => w.copyAddress(), zoom: () => t?.zoom(0), open: () => w.open(String(a)),
      show: () => { w.show(tab(a)); if (w.shown === 'side') w.hideSoon(400); }, close: () => { const o = tab(a); if (o) w.closeTab(o); }, 'edit-menu': () => w.editMenu(a), 'tab-menu': () => { const o = tab(a); if (o) w.tabMenu(o); }, move: () => { const o = tab(a.id); if (o) w.move(o, a.to); },
      go: () => w.go(String(a)), visit: () => { w.popClosed(); if (a.newTab) w.newTab(String(a.url), { background: true, after: t }); else { t?.load(String(a.url)); c?.focus(); } },
      typing: () => { w.typing = !!a; if (a) this.preconnect(w, ENGINES[p.engine]?.[1]); else if (w.shown) w.hideSoon(); },
      typed: () => { w.post('suggest', { for: a, items: w.typing ? this.history.suggest(String(a), this.bookmarks) : [] }); if (String(a).length > 2) this.preconnect(w, this.resolve(String(a))); },
      'forget-visit': () => { this.history.byUrl.delete(String(a)); this.history.save(); },
      over: () => w.setOver('suggest', !!a), 'pop-closed': () => w.popClosed(a), page: () => w.focusPage(), pointer: () => { if (a) w.stay(); else if (w.shown && !w.keep()) w.hideSoon(); },
      answer: () => { t?.answer({ button: a.button, remember: !!a.remember, fields: a.fields }); },
      block: () => { p.block = !!a; relist(); t?.reload(); },
      'block-here': () => { const s = new URL(t.url).hostname.replace(/^www\./, ''); p.allow = a ? (p.allow || []).filter(x => s !== x && !s.endsWith('.' + x)) : [...(p.allow || []), s]; relist(); t.reload(); },
      list: () => { if (!Object.hasOwn(LISTS, a.id)) return; p.lists = a.on ? [...new Set([...b.wanted, a.id])] : b.wanted.filter(l => l !== a.id); this.prefs.changed(); b.rebuild(); },
      everywhere: () => { p.hide_everywhere = !!a; this.prefs.changed(); b.load(); this.refresh(); },
      'update-lists': () => b.rebuild(true),
      rename: () => { this.bookmarks.rename(String(a.url), String(a.title)); }, unmark: () => { this.bookmarks.remove(String(a)); this.refresh(); },
      download: () => this.downloads.act(a.id, a.what), 'downloads-folder': () => execFile('xdg-open', [this.downloads.folder], () => {}),
      'forget-perms': () => { if (p.perms) delete p.perms[String(a)]; this.prefs.changed(); },
      login: () => this.passwords.choose(w, a), 'login-again': () => this.passwords.fill(w, true), 'open-1password': () => this.passwords.op.openApp(), 'save-login': () => w.saveAnswer(a),
      find: () => w.findText(String(a.text), a.way), 'key-find': () => w.find(), 'find-close': () => { w.findClose(); w.focusPage(); }, size: () => w.noteSize(Math.ceil(a.w), Math.ceil(a.h)),
    };
    if (Object.hasOwn(acts, what)) acts[what]();
  }
}

// ---- start
const args = process.argv.slice(1).filter(a => path.resolve(a) !== ROOT && path.resolve(a) !== path.join(ROOT, 'main.js'));
if (!app.requestSingleInstanceLock({ args, cwd: process.cwd() })) app.exit(0);
else {
  const browser = new Browser();
  browser.version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  if (process.env.SIMPLEHOME_NEXT_TEST) globalThis.browser = browser;

  app.on('second-instance', (_e, _argv, _cwd, more) => browser.open((more?.args || []).map(a => !a.startsWith('-') && more.cwd && fs.existsSync(path.resolve(more.cwd, a)) ? path.resolve(more.cwd, a) : a)));
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { if (!browser.quitting) { browser.saveSession(); browser.quitting = true; } browser.flush(); });
  app.on('certificate-error', (e, c, url, _error, cert, reply, main) => {
    const key = hostOf(url) + ' ' + cert.fingerprint;
    if (browser.trusted.has(key)) { e.preventDefault(); reply(true); return; }
    const t = browser.tabOf(c);
    if (t && main) t.badCert = { host: hostOf(url), key };
    reply(false);
  });
  app.on('login', (e, c, details, info, reply) => {
    const t = browser.tabOf(c);
    if (!t) return;
    e.preventDefault();
    t.ask({ text: `${info.isProxy ? 'The proxy ' : ''}${info.host} asks for a name and password`, detail: info.realm, fields: ['Name', 'Password'], buttons: ['Cancel', 'Sign in'] })
      .then(a => a?.button === 1 ? reply(String(a.fields?.[0] ?? ''), String(a.fields?.[1] ?? '')) : reply());
  });
  ipcMain.on('do', (e, what, a) => {
    const w = browser.windows.find(w => !w.closed && (e.sender === w.ui.webContents || e.sender === w.float?.webContents));
    if (w) try { browser.handle(w, what, a); } catch (err) { console.error(what, err); }
  });
  ipcMain.on('login-seen', (e, m) => { const t = browser.tabOf(e.sender); if (t && e.senderFrame && !e.senderFrame.parent) browser.passwords.seen(t, e.senderFrame.url, m); });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    browser.prepare(session.defaultSession);
    await browser.theme.read();
    browser.theme.watch();
    browser.blocker.start();
    browser.open(args, { first: true });
    browser.watcher = new Watcher(() => browser.checkOnScreen());
    setInterval(() => browser.sleepCheck(), CHECK);
  });
}

// Filling and saving logins with 1Password (lib/onepassword.js has the `op` side).
//
// Filling only ever happens when the person asks, only into the tab's top-level page, and only when
// that page's host is the login's own site or a subdomain of it: checked here, again when 1Password
// has answered, and again inside the page. The scripts run in an isolated world, so the page's own
// scripts can't see or wrap them.
import { clipboard } from 'electron';
import path from 'node:path';
import { bare, hostOf, isLocal } from '../lib/address.js';
import { OnePassword, hostMatches } from '../lib/onepassword.js';
import { FILL } from './fill-script.js';
import { DATA } from './paths.js';

const WORLD = 1701;

export class Passwords {
  constructor(prefs) {
    this.prefs = prefs;
    this.op = new OnePassword({ account: prefs.data.op_account, log: path.join(DATA, '1password.log') });
    this.users = new Map();  // host -> {name, at}: the first step of a two-step sign-in
  }
  get enabled() { return this.op.available && this.prefs.data.op_fill !== false; }
  get offers() { return this.enabled && this.prefs.data.op_save !== false; }

  // From a page's preload script; `url` is the frame's real address, not what the message says
  seen(tab, url, m) {
    const host = hostOf(url);
    if (!host || typeof m?.username !== 'string' || hostOf(tab.url) !== host) return;
    if (m.kind === 'user') { this.users.set(host, { name: m.username, at: Date.now() }); return; }
    if (m.kind !== 'login' || typeof m.password !== 'string' || !m.password || !this.offers) return;
    const first = this.users.get(host);
    const username = m.username || (first && Date.now() - first.at < 600e3 ? first.name : '');
    if ((this.prefs.data.op_never || []).includes(bare(host)) || tab.filledHost === host || this.op.known(host, username)) return;
    tab.win.offerSave(tab, { host, url: new URL(url).origin + '/', username, password: m.password });
  }

  async fill(win, refresh = false) {
    const tab = win.current, say = (text, more) => win.pop('login', { text, ...more });
    if (!tab) return;
    if (!this.op.available) return say('The 1Password command-line tool isn’t installed.', { detail: 'sudo pacman -S 1password-cli' });
    const url = tab.url, host = hostOf(url);
    if (!/^https?:/.test(url) || !host) return say('There’s nothing to fill on this page.');
    if (url.startsWith('http:') && !isLocal(host)) return say(`${host} isn’t using a secure connection, so 1Password won’t fill it.`);
    say('Looking in 1Password…', { busy: true, detail: this.op.list ? '' : !this.op.running() ? 'Opening the 1Password app: unlock it when it asks.' : '1Password may ask to allow the browser (it calls it “electron”) to get CLI access: click Authorize.' });
    try {
      const found = this.op.matching(host, await this.op.logins(refresh));
      if (tab.url !== url) return win.closePop('login');
      if (!found.length) return say(`No 1Password logins for ${bare(host)}.`, { again: 'Look again', app: !!this.op.app });
      if (found.length === 1) return await this.fillItem(win, tab, found[0]);
      win.choices = { tab, url, found };
      say('Fill with', { items: found.slice(0, 12).map(i => ({ id: i.id, title: i.title, username: i.username || '(no username)' })) });
    } catch (e) { this.failed(win, e); }
  }

  choose(win, id) {
    const c = win.choices, item = c?.found.find(i => i.id === id);
    win.choices = null;
    if (item && c.tab === win.current && c.tab.url === c.url) this.fillItem(win, c.tab, item).catch(e => this.failed(win, e));
    else win.closePop('login');
  }

  failed(win, e) {
    if (e.kind === 'cancelled') { win.closePop('login'); win.toast(e.message); return; }
    if (!e.kind) console.error(e);
    win.pop('login', { text: e.message, detail: e.raw && e.raw !== e.message ? e.raw : '', again: 'Try again', app: !!this.op.app });
  }

  async fillItem(win, tab, item) {
    const url = tab.url, host = hostOf(url);
    if (!item.urls.some(u => hostMatches(host, u))) return win.pop('login', { text: 'That login isn’t for this site.' });
    win.pop('login', { text: `Filling ${item.title}…`, busy: true });
    const cred = await this.op.credentials(item.id);
    const moved = () => win.pop('login', { text: 'The page changed before 1Password answered, so nothing was filled.' });
    // again: the tab may have moved on while 1Password was unlocking
    if (tab.url !== url || !tab.contents || !(cred.urls.length ? cred.urls : item.urls).some(u => hostMatches(hostOf(tab.url), u))) return moved();
    const { username, password, totp } = cred;
    const what = await tab.contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `(${FILL})(${JSON.stringify({ host, username, password, totp })})` }]);
    if (what === 'moved') return moved();
    if (what === 'nothing') return win.pop('login', { text: 'There’s no login form on this page to fill.' });
    tab.filledHost = host;
    win.closePop('login');
    tab.contents?.focus();
    if (totp && !what.includes('code')) { clipboard.writeText(totp); win.toast('One-time code copied, for the next step'); }
  }

  async save(win, p) {
    win.toast('Saving to 1Password…');
    try {
      await this.op.logins(true);  // it may already hold this login
      const known = this.op.known(p.host, p.username);
      if (!known) await this.op.save(p.url, p.username, p.password);
      win.toast(known ? 'Already in 1Password' : `Saved to 1Password: ${bare(p.host)}`);
    } catch (e) { win.toast(e.message, 8000); } finally { p.password = ''; }
  }
  never(host) { (this.prefs.data.op_never ??= []).push(bare(host)); this.prefs.changed(); }
}

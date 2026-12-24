// 1Password through its command-line tool, `op`, unlocked by the 1Password desktop app.
//
// The browser never sees the 1Password account password: `op` asks the desktop app, which shows its
// own unlock prompt. This module only runs `op` and decides which logins belong to which site.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { bare, isLocal } from './address.js';

const LIST_TTL = 300e3;  // how long a list of logins (titles, usernames, websites: no secrets) is reused

export class OPError extends Error {
  // kind: missing | setup | retry | cancelled | other; raw: op's own words
  constructor(message, kind = 'other', raw = '') { super(message); this.kind = kind; this.raw = raw; }
}

export const rawError = text => ((text || '').trim().split('\n')[0] || '').replace(/^\[ERROR\]\s*\S+\s+\S+\s*/, '');

// op's error output -> [message for a person, kind]
export function friendly(stderr) {
  const low = (stderr || '').trim().toLowerCase();
  // first: a slow answer. op words its timeout like the integration being off, which it usually isn't
  if (low.includes('timed out') || (low.includes('timeout') && !low.includes('authorization')))
    return ["1Password didn't answer in time. Make sure the 1Password app is open (unlock it if it's locked), then try again.", 'retry'];
  if (/dismiss|cancel|authorization timeout|user did not/.test(low))
    return ["1Password didn't allow it. When 1Password asks to allow the browser to get CLI access, click Authorize.", 'retry'];
  if (/connection reset|broken pipe|\beof\b/.test(low))
    return ['1Password closed the connection. If a 1Password window asked to allow the browser, click Authorize, then try again.', 'retry'];
  if (/no accounts configured|desktop app integration/.test(low))
    return ["1Password isn't connected yet. In the 1Password app, turn on Settings → Developer → Integrate with 1Password CLI, then try again.", 'setup'];
  if (/connecting to desktop app|cannot connect to 1password|not currently signed in|account is not signed in/.test(low))
    return ["Couldn't reach the 1Password app. Make sure it's open and signed in, then try again.", 'retry'];
  if (low.includes('multiple accounts'))
    return ['More than one 1Password account is signed in. Set "op_account" in prefs.json to the one to use.', 'setup'];
  return [rawError(stderr) || "1Password didn't answer.", 'other'];
}

export function itemHost(url) {
  const u = (url || '').trim();
  if (!u) return '';
  try { return new URL(u.includes('://') ? u : 'https://' + u).hostname.toLowerCase().replace(/\.$/, ''); } catch { return ''; }
}

// Whether a login saved for itemUrl may be filled on pageHost. Strict on purpose, since this is what
// stops a look-alike site getting a password: the page must be the login's own host or a subdomain of
// it, never the other way round, and never 'example.com.evil.net' or 'notexample.com'.
export function hostMatches(pageHost, itemUrl) {
  const item = bare(itemHost(itemUrl)), page = bare((pageHost || '').toLowerCase().replace(/\.$/, ''));
  return !!item && !!page && (page === item || page.endsWith('.' + item));
}

export function which(name) {
  for (const d of (process.env.PATH || '').split(':')) { const f = path.join(d || '.', name); try { fs.accessSync(f, fs.constants.X_OK); return f; } catch {} }
  return null;
}

// Whether the 1Password desktop app is running
function appRunning() {
  try { return fs.readdirSync('/proc').some(p => { try { return /^\d+$/.test(p) && fs.readFileSync(`/proc/${p}/comm`, 'utf8') === '1password\n'; } catch { return false; } }); } catch { return true; }
}

export class OnePassword {
  // app: the desktop app's program; running(): whether it's open; wait: how long it may take to start
  constructor({ exe, account, log, app, running = appRunning, wait = 40e3 } = {}) {
    Object.assign(this, { app: app || which('1password'), running, wait });
    this.exe = exe || process.env.SIMPLEHOME_OP || which('op');
    this.account = account;
    this.logFile = log;  // each call: when, which command, how it ended; never values
    this.list = null;
    this.listAt = 0;
  }
  get available() { return !!this.exe; }

  // Bring up the 1Password app's window (starting it if it's closed)
  openApp() {
    if (!this.app) return false;
    // the flag its own launcher uses: without it, a text size other than 100% cuts its small windows short
    spawn(this.app, ['--force-device-scale-factor=1'], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    return true;
  }

  // op only answers through the desktop app, so with that closed, open it and ask again until it's up
  async run(args, stdin = '') {
    if (!this.exe || !this.app || this.running()) return this.ask(args, stdin);
    this.openApp();
    for (const end = Date.now() + this.wait; ;) {
      await new Promise(r => setTimeout(r, Math.min(1500, this.wait / 10)));
      try { return await this.ask(args, stdin); } catch (e) { if (!e.unreachable || Date.now() > end) throw e; }
    }
  }

  async ask(args, stdin = '', retried = false) {
    if (!this.exe) throw new OPError("The 1Password command-line tool (op) isn't installed: sudo pacman -S 1password-cli", 'missing');
    const started = Date.now();
    const r = await new Promise(done => {
      const p = spawn(this.exe, [...args, ...(this.account ? ['--account', this.account] : [])], { env: { ...process.env, OP_FORMAT: 'json' } });
      let out = '', err = '', late = false;
      const timer = setTimeout(() => { late = true; p.kill(); }, 120e3);
      p.stdout.setEncoding('utf8').on('data', d => { out += d; });
      p.stderr.setEncoding('utf8').on('data', d => { err += d; });
      p.on('error', e => { clearTimeout(timer); done({ code: -1, missing: e.message }); });
      p.on('close', code => { clearTimeout(timer); done({ code, out, err, late }); });
      p.stdin.on('error', () => {});
      p.stdin.end(stdin);
    });
    this.note(args, started, r.missing ? 'not started' : r.late ? 'timeout' : r.code, r.code ? r.missing || rawError(r.err) : '');
    if (r.missing) throw new OPError(r.missing, 'missing');
    if (r.late) throw new OPError('1Password took too long to answer.', 'cancelled');
    if (r.code !== 0) {
      const text = r.err || r.out;
      if (/timed out/i.test(text) && !retried) return this.ask(args, stdin, true);  // a busy machine: once more
      // nothing was asked of the person yet, so asking again is harmless
      throw Object.assign(new OPError(...friendly(text), rawError(text)), { unreachable: /connecting to desktop app|cannot connect to 1password|connection refused/i.test(text) && !/reset|dismiss|cancel/i.test(text) });
    }
    return r.out;
  }

  note(args, started, result, err) {
    if (!this.logFile) return;
    try {
      if (fs.existsSync(this.logFile) && fs.statSync(this.logFile).size > 200_000) fs.renameSync(this.logFile, this.logFile + '.old');
      // 'item list', 'item get': never ids or values
      fs.appendFileSync(this.logFile, `${new Date().toISOString()} op ${args.slice(0, 2).join(' ')}: ${result} after ${((Date.now() - started) / 1000).toFixed(1)}s ${err}\n`, { mode: 0o600 });
    } catch {}
  }

  static parse(text) { try { return JSON.parse(text || '[]'); } catch { throw new OPError("1Password's answer couldn't be read."); } }
  static urls(item) { return (item.urls || []).map(u => u.href).filter(Boolean); }

  // Every login as {id, title, username, urls}. May show 1Password's unlock prompt.
  async logins(refresh = false) {
    if (!refresh && this.list && Date.now() - this.listAt < LIST_TTL) return this.list;
    const items = OnePassword.parse(await this.run(['item', 'list', '--categories', 'Login', '--format', 'json']));
    this.list = items.filter(i => i.id).map(i => ({ id: i.id, title: i.title || '', username: i.additional_information || '', urls: OnePassword.urls(i) }));
    this.listAt = Date.now();
    return this.list;
  }

  matching(host, logins = this.list || []) {
    const exact = i => i.urls.some(u => bare(itemHost(u)) === bare(host)) ? 0 : 1;
    return logins.filter(i => i.urls.some(u => hostMatches(host, u))).sort((a, b) => exact(a) - exact(b) || a.title.toLowerCase().localeCompare(b.title.toLowerCase()));
  }

  async credentials(id) {
    const item = OnePassword.parse(await this.run(['item', 'get', id, '--reveal', '--format', 'json']));
    const f = item.fields || [];
    return { username: f.find(x => x.purpose === 'USERNAME')?.value || '', password: f.find(x => x.purpose === 'PASSWORD')?.value || '',
      totp: f.find(x => x.type === 'OTP')?.totp || '', urls: OnePassword.urls(item) };
  }

  // The password goes in on stdin, never on the command line, where other programs could read it
  async save(url, username, password) {
    const item = { title: bare(itemHost(url)), category: 'LOGIN', fields: [
      { id: 'username', type: 'STRING', purpose: 'USERNAME', label: 'username', value: username },
      { id: 'password', type: 'CONCEALED', purpose: 'PASSWORD', label: 'password', value: password }] };
    await this.run(['item', 'create', '-', '--url', url, '--format', 'json'], JSON.stringify(item));
    this.list = null;
  }

  // Whether a list already fetched holds this login (null: no list yet)
  known(host, username) {
    return this.list && this.matching(host).some(i => i.username.toLowerCase() === (username || '').toLowerCase());
  }
}
export { isLocal };

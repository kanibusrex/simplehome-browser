import { onward, signInStep, toElectron } from '../lib/google.js';
import { hints, languages, userAgent } from '../lib/identity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HOME, isLocal, normal, resolve, shown } from '../lib/address.js';
import { Bookmarks } from '../lib/bookmarks.js';
import { History } from '../lib/history.js';
import { shownTitles } from '../lib/hypr.js';
import { importOld } from '../lib/importer.js';
import { args, failure, parseTime, videoOf } from '../lib/mpv.js';
import { OnePassword, friendly, hostMatches, rawError } from '../lib/onepassword.js';
import { Store } from '../lib/store.js';

const temp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'shn-')); t.after(() => fs.rmSync(d, { recursive: true })); return d; };
const memory = data => ({ data, changed() {}, flush() {} });

test('typed text becomes an address or a search', () => {
  assert.equal(resolve(''), HOME);
  assert.equal(resolve('example.com/a?b'), 'https://example.com/a?b');
  assert.equal(resolve('localhost:3000'), 'http://localhost:3000');
  assert.equal(resolve('192.168.0.1/admin'), 'http://192.168.0.1/admin');
  assert.equal(resolve('nas.local'), 'http://nas.local');
  assert.equal(resolve('two words.com'), 'https://www.google.com/search?q=two+words.com');
  assert.equal(resolve('c++ & rust', 'duckduckgo'), 'https://duckduckgo.com/?q=c%2B%2B+%26+rust');
  assert.equal(resolve('~/a b.html', 'google', '/home/me'), 'file:///home/me/a%20b.html');
  assert.equal(resolve('javascript:alert(1)'), 'https://www.google.com/search?q=javascript%3Aalert(1)');
  assert.equal(resolve('data:text/html,x').startsWith('https://www.google.com/'), true);
});
test('addresses compared and shown', () => {
  assert.equal(normal('https://Example.com/#top'), normal('https://example.com'));
  assert.notEqual(normal('https://example.com/a'), normal('https://example.com/b'));
  assert.equal(shown('https://www.example.com/a/'), 'example.com/a');
  assert.ok(isLocal('192.168.0.1') && isLocal('nas.local') && !isLocal('example.com') && !isLocal('10.evil.com'));
});
test('bookmarks', () => {
  const b = new Bookmarks(memory([{ u: 'https://old.example/', ti: 'Old' }, null, { x: 1 }]));
  b.add('https://new.example/page#x', 'New page');
  b.add('https://new.example/page', 'Again');
  assert.deepEqual(b.items.map(i => i.ti), ['New page', 'Old']);
  assert.equal(b.search('page new').length, 1);
  b.rename('https://old.example', 'Older');
  assert.equal(b.find('https://old.example').ti, 'Older');
  assert.ok(b.remove('https://old.example') && !b.remove('https://old.example'));
});
test('suggestions: bookmarks, then what starts with the text, then the most used', () => {
  const now = Date.now() / 1000;
  const h = new History(memory([{ u: 'https://news.example/', ti: 'News', n: 2, t: now }, { u: 'https://b.example/news', ti: 'B', n: 50, t: now },
    { u: 'https://old.example/news', ti: 'C', n: 50, t: now - 90 * 86400 }, { u: 'https://saved.example/', ti: 'Saved news', n: 1, t: now }]));
  const b = new Bookmarks(memory([{ u: 'https://saved.example', ti: 'Saved news' }]));
  assert.deepEqual(h.suggest('news', b).map(s => s.url), ['https://saved.example', 'https://news.example/', 'https://b.example/news', 'https://old.example/news']);
  h.add('simplehome://home/', 'Home');
  assert.equal(h.suggest('simplehome', b).length, 0);
});
test('YouTube addresses for mpv', () => {
  const id = 'aqz-KE-bpKQ', url = 'https://www.youtube.com/watch?v=' + id;
  assert.deepEqual(videoOf(url + '&t=1m5s'), { url, start: 65 });
  assert.deepEqual(videoOf('https://youtu.be/' + id + '?t=9'), { url, start: 9 });
  assert.equal(videoOf('https://www.youtube.com/shorts/' + id).url, url);
  for (const u of ['https://www.youtube.com/', 'https://evil.example/watch?v=' + id, 'https://youtu.be/--help', 'nonsense', '']) assert.equal(videoOf(u), null);
  assert.equal(parseTime(''), null);
  assert.deepEqual(args(url, 65).slice(-3), ['--start=65', '--', url]);
  assert.equal(failure('a\n[ytdl_hook] ERROR: [youtube] x: Private video\nexit'), '[youtube] x: Private video');
});
test('1Password: which page may get a login', () => {
  assert.ok(hostMatches('github.com', 'https://github.com/login') && hostMatches('www.github.com', 'github.com') && hostMatches('gist.github.com', 'https://github.com'));
  for (const p of ['github.com.evil.net', 'notgithub.com', 'github.co', 'evil.net', '']) assert.ok(!hostMatches(p, 'https://github.com'), p);
  assert.ok(!hostMatches('example.com', 'https://login.example.com') && !hostMatches('a.com', ''));
  const op = new OnePassword({ exe: '/bin/false' });
  assert.deepEqual(op.matching('mail.example.com', [{ id: '1', title: 'A parent', urls: ['example.com'] }, { id: '2', title: 'Z exact', urls: ['https://mail.example.com'] },
    { id: '3', title: 'Other', urls: ['https://other.com'] }]).map(i => i.id), ['2', '1']);
});
test("1Password: op's errors in plain words", () => {
  const kind = t => friendly('[ERROR] 2026/11/06 17:31:08 ' + t)[1];
  assert.equal(kind('No accounts configured for use with 1Password CLI.'), 'setup');
  assert.equal(kind('authorization prompt dismissed, please try again'), 'retry');
  assert.equal(kind("connecting to desktop app: connection reset, make sure 'Integrate with 1Password CLI' is on"), 'retry');
  assert.equal(kind('connecting to desktop app timed out, make sure it is installed, running and CLI integration is enabled'), 'retry');
  assert.deepEqual(friendly('[ERROR] 2026/11/06 17:00:00 something odd'), ['something odd', 'other']);
  assert.equal(rawError('[ERROR] a b boom\nmore'), 'boom');
});
test('1Password: the password goes in on stdin only', async t => {
  const d = temp(t), exe = path.join(d, 'op');
  fs.writeFileSync(exe, `#!/bin/sh\necho "$@" >> ${d}/args\ncat > ${d}/stdin\necho '[{"id":"a","title":"T","additional_information":"me","urls":[{"href":"https://x.example"}]}]'\n`, { mode: 0o755 });
  const op = new OnePassword({ exe, log: path.join(d, 'log') });
  assert.equal((await op.logins())[0].username, 'me');
  assert.ok(op.known('x.example', 'ME') && !op.known('x.example', 'you'));
  await op.save('https://x.example/', 'me', 'hunter2');
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'stdin'), 'utf8')).fields[1].value, 'hunter2');
  assert.ok(!fs.readFileSync(path.join(d, 'args'), 'utf8').includes('hunter2') && !fs.readFileSync(path.join(d, 'log'), 'utf8').includes('hunter2'));
});
test('1Password: with the desktop app closed, it is opened and asked again until it answers', async t => {
  const d = temp(t), exe = path.join(d, 'op'), app = path.join(d, 'app');
  fs.writeFileSync(exe, `#!/bin/sh\necho x >> ${d}/tries\nif [ -f ${d}/opened ] && [ $(wc -l < ${d}/tries) -ge 3 ]; then echo '[]'; else echo "[ERROR] 2026/12/23 22:00:00 connecting to desktop app: cannot connect to 1Password app, make sure it is running" >&2; exit 1; fi\n`, { mode: 0o755 });
  fs.writeFileSync(app, `#!/bin/sh\necho "$@" >> ${d}/opened\n`, { mode: 0o755 });
  const op = new OnePassword({ exe, app, running: () => false, wait: 5000 });
  assert.deepEqual(await op.logins(), []);
  assert.equal(fs.readFileSync(path.join(d, 'opened'), 'utf8'), '--force-device-scale-factor=1\n');  // opened once
  fs.writeFileSync(exe, `#!/bin/sh\necho x >> ${d}/no\necho 'authorization prompt dismissed' >&2; exit 1\n`, { mode: 0o755 });
  await assert.rejects(op.logins(true), { kind: 'retry' });
  assert.equal(fs.readFileSync(path.join(d, 'no'), 'utf8'), 'x\n');  // a "no" isn't asked again
});
test('which windows Hyprland shows', () => {
  const mon = [{ activeWorkspace: { id: 1 }, specialWorkspace: { id: 0 } }];
  const c = (title, ws, more) => ({ pid: 7, title, address: title, workspace: { id: ws }, ...more });
  assert.deepEqual(shownTitles([c('a', 1), c('b', 2), c('h', 1, { hidden: true }), { ...c('x', 1), pid: 8 }], mon, 7), { a: true, b: false, h: false });
  assert.deepEqual(shownTitles([c('a', 1), c('f', 1, { fullscreen: 2 })], mon, 7), { a: false, f: true });
  assert.deepEqual(shownTitles([c('a', 1), c('m', 1, { fullscreen: 1 })], mon, 7), { a: true, m: true });
});
test('a store survives a broken file and keeps its defaults', t => {
  const f = path.join(temp(t), 'x/prefs.json');
  const s = new Store(f, { a: 1, b: 2 });
  s.data.b = 3; s.flush();
  assert.deepEqual(new Store(f, { a: 1, b: 2, c: 4 }).data, { a: 1, b: 3, c: 4 });
  fs.writeFileSync(f, '{broken');
  assert.deepEqual(new Store(f, { a: 1 }).data, { a: 1 });
});
test('bringing over the old browser', t => {
  const d = temp(t);
  assert.equal(importOld(d), null);
  fs.mkdirSync(path.join(d, 'web/localstorage'), { recursive: true });
  fs.writeFileSync(path.join(d, 'prefs.json'), JSON.stringify({ autohide: true, pinned: ['https://a.example'], blockinfo: {} }));
  const db = new DatabaseSync(path.join(d, 'web/localstorage/simplehome_home_0.localstorage'));
  db.exec('CREATE TABLE ItemTable (key TEXT, value BLOB)');
  db.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('homepage.theme', Buffer.from('“dark”', 'utf16le'));
  db.close();
  assert.deepEqual(importOld(d), { prefs: { autohide: true, pinned: ['https://a.example'] }, history: [], bookmarks: [], home: { 'homepage.theme': '“dark”' } });
});

test('identity: the brand list and user agent Chromium itself would give', () => {
  assert.equal(hints('150.0.7871.250')['sec-ch-ua'], '"Not;A=Brand";v="8", "Chromium";v="150"');
  const ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ';
  for (const name of ['simplehome-browser/2.0.0 ', 'SimpleHome Browser/2.0.0 ', '']) assert.equal(userAgent(`${ua}${name}Chrome/150.0.7871.250 Electron/43.8.9 Safari/537.36`), ua + 'Chrome/150.0.0.0 Safari/537.36');
  assert.equal(languages('en-US'), 'en-US,en');
});

test('Google sign-in: when to offer the window, where to go on to, and whose cookies to take', () => {
  const id = 'https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Fmail.google.com%2Fmail%2F&service=mail&dsh=1';
  assert.equal(signInStep(id), 'ask');
  assert.equal(signInStep('https://accounts.google.com/v3/signin/rejected?x=1'), 'refused');
  for (const u of ['https://accounts.google.com.evil.example/v3/signin/identifier', 'http://accounts.google.com/v3/signin/identifier', 'https://accounts.google.com/v3/signin/accountchooser', 'https://mail.google.com/', '']) assert.equal(signInStep(u), '');
  assert.equal(onward(id), 'https://accounts.google.com/ServiceLogin?service=mail&continue=https%3A%2F%2Fmail.google.com%2Fmail%2F');
  const c = { name: 'SID', value: 'v', domain: '.google.com', path: '/', expires: 2e9, secure: true, httpOnly: true, sameSite: 0 };
  assert.deepEqual(toElectron(c), { url: 'https://google.com/', name: 'SID', value: 'v', path: '/', secure: true, httpOnly: true, domain: '.google.com', expirationDate: 2e9, sameSite: 'no_restriction' });
  assert.ok(!('domain' in toElectron({ ...c, domain: 'accounts.google.com' })));
  assert.equal(toElectron({ ...c, domain: '.notgoogle.com' }), null);
  assert.equal(toElectron({ ...c, expires: 5 }), null);
});

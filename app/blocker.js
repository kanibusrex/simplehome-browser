// Ad and tracker blocking: keeps the compiled lists up to date and answers for every request.
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { isWeb, siteKey } from '../lib/address.js';
import { Engine, FORMAT } from '../lib/engine.js';

export const LISTS = { easylist: ['EasyList', 'Ads'], easyprivacy: ['EasyPrivacy', 'Trackers and analytics'], ublock: ['uBlock filters', 'More ads, fixes for pages'],
  annoyances: ['Annoyances', 'Cookie notices, pop-ups, social widgets'] };
const USUAL = ['easylist', 'easyprivacy', 'ublock'];
const MAX_AGE = 4 * 86400e3;  // what EasyList's own "Expires" line asks for
const QUIET = 60e3;           // a routine refresh waits until no page has been loading for this long

export class Blocker {
  // isLoading(): whether any page is loading now
  constructor(prefs, dir, { changed, isLoading }) {
    Object.assign(this, { prefs, dir, changed, isLoading, engine: null, count: 0, busy: false, error: '', lastLoading: Date.now() });
    // uBlock's list is newer than the setting: turned on once for those who had chosen their lists before it
    const p = prefs.data;
    if (!p.ublock_added) { if (Array.isArray(p.lists) && p.lists.length && !p.lists.includes('ublock')) p.lists.push('ublock'); p.ublock_added = true; prefs.changed(); }
  }

  get wanted() { const l = this.prefs.data.lists; return (Array.isArray(l) ? l : USUAL).filter(k => Object.hasOwn(LISTS, k)).sort(); }
  get file() { return path.join(this.dir, 'compiled.json'); }
  age() { try { return Date.now() - fs.statSync(this.file).mtimeMs; } catch { return Infinity; } }

  offFor(url) { const s = siteKey(url); return (this.prefs.data.allow || []).some(a => s === a || s.endsWith('.' + a)); }
  on(url) { return this.prefs.data.block !== false && !this.offFor(url); }
  css(url) { return this.engine && isWeb(url) && this.on(url) ? this.engine.css(url) : ''; }

  status() {
    if (this.busy) return 'Updating the filter lists…';
    if (this.error) return this.error;
    if (!this.wanted.length) return 'No lists turned on';
    if (!this.engine) return 'Not set up yet';
    const h = this.age() / 3600e3;
    return `${this.count.toLocaleString('en')} rules · lists updated ${h < 1 ? 'just now' : h < 48 ? Math.floor(h) + ' h ago' : Math.floor(h / 24) + ' days ago'}`;
  }

  load() {
    const json = name => JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8'));
    try {
      const data = json('compiled.json');
      if (data.format !== FORMAT && data.format !== 2) return false;  // 2 still works, until it's been made again
      this.engine = new Engine(data, this.prefs.data.hide_everywhere ? json('generic.json') : []);
      this.count = data.count;
      return data.format === FORMAT && data.lists.join() === this.wanted.join();
    } catch { return false; }
  }

  start() {
    if (!this.load()) this.rebuild();
    setInterval(() => {
      if (this.isLoading()) this.lastLoading = Date.now();
      if (!this.busy && this.age() > MAX_AGE && Date.now() - this.lastLoading > QUIET) this.rebuild();
    }, 10e3);
  }

  rebuild(force = false) {
    if (this.busy) { this.again = true; return; }
    Object.assign(this, { busy: true, error: '', again: false });
    this.changed();
    const done = m => {
      if (!this.busy) return;
      this.busy = false;
      if (m.error) { this.error = m.error; this.lastLoading = Date.now() + 3600e3; }  // try again in an hour, not in a minute
      else { this.load(); if (m.failed?.length) this.error = 'Couldn’t refresh ' + m.failed.map(k => LISTS[k][0]).join(', '); }
      this.changed();
      if (this.again) this.rebuild();
    };
    const w = new Worker(new URL('../lib/build-worker.js', import.meta.url), { workerData: { dir: this.dir, maxAge: MAX_AGE, lists: this.wanted, force } });
    w.on('message', done);
    w.on('error', e => { console.error('filters:', e); done({ error: 'Couldn’t build the filter lists' }); });
    w.on('exit', () => done({ error: 'Couldn’t build the filter lists' }));
  }

  // blocked(webContents): called for each request stopped
  attach(session, blocked) {
    session.webRequest.onBeforeRequest((d, reply) => {
      let cancel = false;
      try {
        const page = d.webContents?.getURL() || '';
        if (this.engine && d.resourceType !== 'mainFrame' && isWeb(page) && this.on(page)) {
          let from = d.referrer;
          try { from = (d.resourceType === 'subFrame' ? d.frame?.parent?.url : d.frame?.url) || from; } catch {}
          cancel = this.engine.blocks(d.url, d.resourceType, isWeb(from) ? from : page, page);
          if (cancel) blocked(d.webContents);
        }
      } catch (e) { console.error('blocker:', e); }
      reply({ cancel });
    });
  }
}

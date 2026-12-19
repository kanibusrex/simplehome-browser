// Sites visited (never in private windows), ranked by how often and how lately.
// Each is {u: address, ti: title, n: visits, t: last visit, in seconds}.
import { isWeb, normal, shown } from './address.js';

const LIMIT = 5000;

export class History {
  constructor(store) {
    this.store = store;
    this.byUrl = new Map(store.data.filter(h => h && typeof h.u === 'string').map(h => [h.u, h]));
  }
  score(h, now = Date.now() / 1000) { return (h.n || 1) / (1 + (now - (h.t || 0)) / 86400 / 7); }

  add(url, title = '') {
    if (!isWeb(url)) return;
    const h = this.byUrl.get(url);
    if (h) { h.n = (h.n || 0) + 1; h.t = Date.now() / 1000; if (title) h.ti = title; }
    else this.byUrl.set(url, { u: url, ti: title, n: 1, t: Date.now() / 1000 });
    this.save();
  }
  setTitle(url, title) {
    const h = this.byUrl.get(url);
    if (h && title && h.ti !== title) { h.ti = title; this.save(); }
  }
  save() {
    if (this.byUrl.size > LIMIT) this.byUrl = new Map([...this.byUrl.values()].sort((a, b) => this.score(b) - this.score(a)).slice(0, LIMIT).map(h => [h.u, h]));
    this.store.data = [...this.byUrl.values()];
    this.store.changed(2000);
  }
  clear() { this.byUrl.clear(); this.store.data = []; this.store.flush(); }

  // What the address bar offers for the text typed so far: bookmarks first
  suggest(text, bookmarks, max = 8) {
    const key = text.toLowerCase().trim();
    if (!key) return [];
    const words = key.split(/\s+/), whole = /^https?:\/\//.test(key);
    const fits = (url, title) => { const hay = whole ? url.toLowerCase() : (shown(url) + ' ' + title).toLowerCase(); return words.every(w => hay.includes(w)); };
    const starts = url => shown(url).toLowerCase().startsWith(key) ? 1 : 0;
    const out = [], seen = new Set();
    for (const b of bookmarks?.items || []) if (fits(b.u, b.ti || '')) { out.push({ url: b.u, title: bookmarks.titleOf(b), star: true }); seen.add(normal(b.u)); }
    const now = Date.now() / 1000;
    const visited = [...this.byUrl.values()].filter(h => !seen.has(normal(h.u)) && fits(h.u, h.ti || ''))
      .sort((a, b) => starts(b.u) - starts(a.u) || this.score(b, now) - this.score(a, now));
    for (const h of visited) { const k = normal(h.u); if (!seen.has(k)) { seen.add(k); out.push({ url: h.u, title: h.ti || '', star: false }); } if (out.length >= max) break; }
    return out.slice(0, max);
  }
}

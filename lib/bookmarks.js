// Bookmarks, newest first. Each is {u: address, ti: title, t: when added, in seconds}.
import { normal, shown } from './address.js';

export class Bookmarks {
  constructor(store) {
    this.store = store;
    this.store.data = store.data.filter(b => b && typeof b.u === 'string' && b.u);
  }
  get items() { return this.store.data; }
  find(url) { const k = normal(url); return this.items.find(b => normal(b.u) === k) || null; }
  titleOf(b) { return b.ti || shown(b.u) || b.u; }

  add(url, title = '') {
    let b = this.find(url);
    if (b) { if (title && !b.ti) b.ti = title; } else this.items.unshift(b = { u: url, ti: title.trim(), t: Date.now() / 1000 });
    this.store.changed();
    return b;
  }
  remove(url) {
    const k = normal(url), kept = this.items.filter(b => normal(b.u) !== k), gone = kept.length !== this.items.length;
    this.store.data = kept;
    this.store.changed();
    return gone;
  }
  rename(url, title) { const b = this.find(url); if (b) { b.ti = title.trim(); this.store.changed(); } }
  search(query) {
    const words = (query || '').toLowerCase().split(/\s+/).filter(Boolean);
    return this.items.filter(b => { const hay = (b.ti + ' ' + shown(b.u)).toLowerCase(); return words.every(w => hay.includes(w)); });
  }
}

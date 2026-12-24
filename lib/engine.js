// The ad blocker's matcher. compile() turns filter lists into plain data that can be saved as
// JSON; Engine answers "block this request?" from that data.
//
// Most filters are '||domain^', which is a set lookup on the request's host. Every other filter
// is filed under one word its pattern must contain, so a request is only compared with filters
// filed under the words in its own URL, and a filter's regular expression is only made the first
// time it's needed.
import { filterKey, isCommentLine, linesFor, parseCosmeticFilter, parseNetworkFilter, patternToUrlFilter, plainBlockDomain, regexToFilter } from './parser.js';

export const FORMAT = 3;

// Electron's resource types -> the parser's
const TYPES = { mainFrame: 'main_frame', subFrame: 'sub_frame', stylesheet: 'stylesheet', script: 'script', image: 'image',
  font: 'font', object: 'object', xhr: 'xmlhttprequest', ping: 'ping', cspReport: 'other', media: 'media', webSocket: 'websocket', other: 'other' };

const words = url => url.match(/[a-z0-9%]+/g) || [];

// The words that any URL matching the pattern must contain whole: those with a separator (or an
// anchor) on both sides. 'ads' in '/ads*' could be the start of 'adserver', so it doesn't count.
export function wordsOf(pattern) {
  const host = pattern.startsWith('||'), start = !host && pattern.startsWith('|'), end = pattern.endsWith('|');
  const body = pattern.slice(host ? 2 : start ? 1 : 0, end ? -1 : undefined).toLowerCase();
  const out = [];
  for (const m of body.matchAll(/[a-z0-9%]+/g)) {
    const before = body[m.index - 1], after = body[m.index + m[0].length];
    if (before === '*' || after === '*') continue;
    if (before === undefined && !host && !start) continue;
    if (after === undefined && !end) continue;
    out.push(m[0]);
  }
  return out;
}

export function toRegExp(pattern, matchCase) {
  let p = pattern, out = '';
  if (p.startsWith('||')) { out = '^[a-z][a-z0-9.+-]*://(?:[^/?#]*\\.)?'; p = p.slice(2); }
  else if (p.startsWith('|')) { out = '^'; p = p.slice(1); }
  let end = '';
  if (p.endsWith('|')) { end = '$'; p = p.slice(0, -1); }
  p = p.replace(/\*+/g, '*').replace(/^\*|\*$/g, '');
  for (const ch of p) out += ch === '*' ? '.*' : ch === '^' ? '(?:[^a-zA-Z0-9_.%-]|$)' : ch.replace(/[.+?()[\]{}\\$|/]/, '\\$&');
  return new RegExp(out + end, matchCase ? '' : 'i');
}

export function compile(texts) {
  const domains = new Set(), found = [], seen = new Set(), generic = new Set(), hide = {}, unhide = {};
  let count = 0;
  const lines = texts.flatMap(linesFor);
  const cancelled = new Set(lines.filter(l => l.includes('badfilter') && !isCommentLine(l)).map(filterKey).filter(f => f.cancels).map(f => f.key));
  for (const line of lines) {
    if (isCommentLine(line)) continue;
    const c = parseCosmeticFilter(line);
    if (c) {
      if (c.skip) continue;
      // hiding meant for every site is kept apart: 40,000 selectors cost every page about a
      // second in the WebKit version, so they're only used if asked for
      if (c.hide && !c.domains.length) { generic.add(c.selector); for (const d of c.excludedDomains) (unhide[d] ??= []).push(c.selector); continue; }
      for (const d of c.domains) ((c.hide ? hide : unhide)[d] ??= []).push(c.selector);
      if (c.hide && c.domains.length) for (const d of c.excludedDomains) (unhide[d] ??= []).push(c.selector);
      count++;
      continue;
    }
    if (seen.has(line)) continue;
    seen.add(line);
    if (cancelled.size && cancelled.has(filterKey(line).key)) continue;
    const f = parseNetworkFilter(line);
    if (f.skip) continue;
    if (!f.isException && f.types.size === 1 && f.types.has('main_frame')) continue;  // whole pages are never blocked, only what they load
    const plain = plainBlockDomain(f);
    if (plain) { domains.add(plain); count++; continue; }
    const source = f.isRegex ? regexToFilter(f.pattern) : f.pattern === '*' ? '*' : patternToUrlFilter(f.pattern);
    if (!source) continue;
    const r = { p: source };
    if (f.isRegex) r.x = 1;
    if (f.matchCase) r.c = 1;
    if (f.types.size) r.t = [...f.types];
    if (f.excludedTypes.size) r.nt = [...f.excludedTypes];
    if (f.domainType) r.o = f.domainType === 'thirdParty' ? 3 : 1;
    if (f.initiatorDomains.length) r.d = f.initiatorDomains;
    if (f.excludedInitiatorDomains.length) r.nd = f.excludedInitiatorDomains;
    if (f.to.length) r.to = f.to;
    if (f.notTo.length) r.nto = f.notTo;
    found.push([f.isException ? (f.isDocument ? 'pages' : 'allow') : f.important ? 'important' : 'block', r]);
    count++;
  }
  // a domain whose parent is blocked anyway adds nothing
  const kept = [...domains].filter(d => { for (let i = d.indexOf('.'); i > 0; i = d.indexOf('.', i + 1)) if (domains.has(d.slice(i + 1))) return false; return true; });
  // file each filter under its rarest word
  const freq = new Map();
  for (const [, r] of found) if (!r.x) for (const w of (r.w = wordsOf(r.p))) freq.set(w, (freq.get(w) || 0) + 1);
  const data = { format: FORMAT, count, domains: kept, hide, unhide, block: {}, allow: {}, important: {}, pages: {}, generic: [...generic] };
  for (const [kind, r] of found) {
    const ws = r.w || [];
    delete r.w;
    const w = ws.length ? ws.reduce((a, b) => (freq.get(b) < freq.get(a) || (freq.get(b) === freq.get(a) && b.length > a.length) ? b : a)) : '';
    (data[kind][w] ??= []).push(r);
  }
  return data;
}

// domain: 'example.com', or 'example.*' for that name under any ending ('example.co.uk', 'www.example.net')
export const under = (host, domain) => domain.endsWith('.*') ? entities(host).includes(domain) : host === domain || (host.endsWith(domain) && host[host.length - domain.length - 1] === '.');

// 'www.example.co.uk' -> ['example.*', 'www.example.*']
const cached = f => { const m = new Map(); return h => { let v = m.get(h); if (v === undefined) { if (m.size > 500) m.clear(); m.set(h, v = f(h)); } return v; }; };
export const entities = cached(host => {
  const site = siteOf(host), name = site.split('.')[0], out = [];
  if (site.includes('.') && !/^[\d.]+$/.test(host)) {
    const before = host.slice(0, host.length - site.length).split('.').filter(Boolean);
    let e = name + '.*';
    out.push(e);
    for (const p of before.reverse()) out.push(e = p + '.' + e);
  }
  return out;
});
// every way a list can name a page on this host: itself, the domains it's under, and its entities
const namesOf = cached(host => { const out = [...entities(host)]; for (let h = host; h; h = h.includes('.') ? h.slice(h.indexOf('.') + 1) : '') out.push(h); return out; });

// 'a.b.example.co.uk' -> 'example.co.uk': near enough to the public suffix list for "third party"
export function siteOf(host) {
  const p = host.split('.');
  if (p.length <= 2 || /^[\d.]+$/.test(host)) return host;
  return p.slice(p.at(-1).length === 2 && /^(co|com|net|org|gov|ac|edu)$/.test(p.at(-2)) ? -3 : -2).join('.');
}

export function hostOf(url) {
  const m = /^[a-z][a-z0-9.+-]*:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i.exec(url || '');
  return m ? m[1].toLowerCase() : '';
}

export class Engine {
  // generic: the selectors for every site, when that's turned on
  constructor(data, generic = []) {
    this.data = data;
    this.generic = generic;
    this.domains = new Set(data.domains);
    this.maps = {};
    // filters with no word to file them under, but only for some sites, go under those sites instead
    this.sites = {};
    for (const k of ['block', 'allow', 'important', 'pages']) {
      const map = this.maps[k] = new Map(Object.entries(data[k])), sites = this.sites[k] = new Map(), rest = [];
      for (const r of map.get('') || []) {
        if (!r.d) { rest.push(r); continue; }
        for (const d of r.d) { const l = sites.get(d); if (l) l.push(r); else sites.set(d, [r]); }
      }
      map.set('', rest);
    }
    this.pageCache = new Map();
  }

  hit(kind, q) {
    const map = this.maps[kind];
    for (const w of q.words) {
      const list = map.get(w);
      if (list) for (const r of list) if (this.matches(r, q)) return r;
    }
    const sites = this.sites[kind];
    if (sites.size) for (const n of q.names) { const list = sites.get(n); if (list) for (const r of list) if (this.matches(r, q)) return r; }
    return null;
  }

  matches(r, q) {
    if (r.t ? !r.t.includes(q.type) : q.type === 'main_frame') return false;
    if (r.nt && r.nt.includes(q.type)) return false;
    if (r.o && (r.o === 3) !== q.third) return false;
    if (r.d && !r.d.some(d => under(q.from, d))) return false;
    if (r.nd && r.nd.some(d => under(q.from, d))) return false;
    if (r.to && !r.to.some(d => under(q.host, d))) return false;
    if (r.nto && r.nto.some(d => under(q.host, d))) return false;
    r.re ??= r.x ? new RegExp(r.p, r.c ? '' : 'i') : toRegExp(r.p, r.c);
    return r.re.test(q.url);
  }

  query(url, type, from) {
    const host = hostOf(url);
    return { url, type, from, host, names: namesOf(from), third: !!from && siteOf(host) !== siteOf(from), words: new Set(['', ...words(url.toLowerCase())]) };
  }

  // '@@||site^$document': nothing is blocked on that page
  pageAllowed(page) {
    let v = this.pageCache.get(page);
    if (v === undefined) {
      if (this.pageCache.size > 500) this.pageCache.clear();
      this.pageCache.set(page, v = !!this.hit('pages', this.query(page, 'main_frame', hostOf(page))));
    }
    return v;
  }

  // url: the request. resourceType: Electron's name for it. from: URL of the frame asking. page: the tab's URL.
  blocks(url, resourceType, from, page) {
    const type = TYPES[resourceType] || 'other';
    if (type === 'main_frame' || !/^(https?|wss?):/i.test(url)) return false;
    const q = this.query(url, type, hostOf(from) || hostOf(page));
    if (this.hit('important', q)) return true;
    let blocked = false;
    for (let h = q.host; h; h = h.includes('.') ? h.slice(h.indexOf('.') + 1) : '') if (this.domains.has(h)) { blocked = true; break; }
    if (!blocked && !this.hit('block', q)) return false;
    return !this.hit('allow', q) && !(page && this.pageAllowed(page));
  }

  // The style sheet that hides leftover ad boxes on one site ('' when there's none for it)
  css(page) {
    if (this.pageAllowed(page)) return '';
    const on = new Set(this.generic), off = new Set();
    for (const h of namesOf(hostOf(page))) {
      for (const s of (Object.hasOwn(this.data.hide, h) ? this.data.hide[h] : [])) on.add(s);
      for (const s of (Object.hasOwn(this.data.unhide, h) ? this.data.unhide[h] : [])) off.add(s);
    }
    // a rule each, so one selector the engine can't read doesn't take the others with it
    return [...on].filter(s => !off.has(s)).map(s => s + '{display:none!important}').join('\n');
  }
}

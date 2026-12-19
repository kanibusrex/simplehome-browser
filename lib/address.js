// Addresses: what typed text means, and the forms addresses are compared and shown in.
import { pathToFileURL } from 'node:url';

export const HOME = 'simplehome://home/';
export const ENGINES = {
  google: ['Google', 'https://www.google.com/search?q='],
  duckduckgo: ['DuckDuckGo', 'https://duckduckgo.com/?q='],
  bing: ['Bing', 'https://www.bing.com/search?q='],
};

export const isWeb = url => /^https?:\/\//i.test(url || '');

export function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

// 'www.example.com' -> 'example.com': what "on this site" means
export const bare = host => host.replace(/^www\./, '');
export const siteKey = url => bare(hostOf(url));

export const isLocal = host => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host) ||
  /\.(local|lan|home\.arpa|localhost)$/.test(host) || /^(10|127)(\.\d+){3}$|^192\.168(\.\d+){2}$|^172\.(1[6-9]|2\d|3[01])(\.\d+){2}$/.test(host);

// The form two addresses are compared in: no fragment, no bare trailing slash
export function normal(url) {
  try {
    const u = new URL(url);
    return u.protocol + '//' + u.host + (u.pathname === '/' ? '' : u.pathname) + u.search;
  } catch { return (url || '').trim(); }
}

// 'https://www.example.com/a/' -> 'example.com/a'
export const shown = url => (url || '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');

export function resolve(text, engine = 'google', homeDir = '') {
  const t = (text || '').trim();
  if (!t) return HOME;
  if (/^(https?|file|simplehome):/i.test(t) || /^about:blank$/i.test(t)) return t;
  if (t.startsWith('/')) return pathToFileURL(t).href;
  if (t.startsWith('~/') && homeDir) return pathToFileURL(homeDir + t.slice(1)).href;
  if (!/\s/.test(t)) {
    const host = t.split(/[/?#]/)[0].replace(/:\d+$/, '');
    if (host === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || /\.(local|lan|home\.arpa)$/i.test(host)) return 'http://' + t;
    if (/^([\p{L}\d-]+\.)+\p{L}[\p{L}\d-]{1,62}$/iu.test(host)) return 'https://' + t;
  }
  return (ENGINES[engine] || ENGINES.google)[1] + encodeURIComponent(t).replace(/%20/g, '+');
}

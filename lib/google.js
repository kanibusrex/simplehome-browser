// Google's sign-in, the parts that don't need Electron. See app/google.js.
export const DOMAINS = ['google.com', 'youtube.com'];

const parse = u => { try { return new URL(u); } catch { return null; } };

// 'ask': the page wanting an address, 'refused': Google has said no, '': anything else
export function signInStep(url) {
  const u = parse(url);
  if (u?.protocol !== 'https:' || u.hostname !== 'accounts.google.com') return '';
  return /\/signin\/rejected\b/.test(u.pathname) ? 'refused' : /\/signin\/(v\d\/)?identifier\b/.test(u.pathname) ? 'ask' : '';
}

// Once signed in, where the page that wanted it should go on to: Google's own front door, which
// passes someone who's signed in straight to the place they were heading for
export function onward(url) {
  const from = parse(url)?.searchParams, out = new URL('https://accounts.google.com/ServiceLogin');
  for (const k of ['service', 'continue', 'followup']) if (from?.get(k)) out.searchParams.set(k, from.get(k));
  if (!from?.get('continue')) out.searchParams.set('continue', 'https://myaccount.google.com/');
  return out.href;
}

// A cookie from the sign-in window, for Electron's cookies.set; null for any other site's, or an old one
export function toElectron(c, domains = DOMAINS, now = Date.now() / 1000) {
  const host = String(c.domain || '').replace(/^\./, '');
  if (!domains.some(d => host === d || host.endsWith('.' + d)) || (c.expires != null && c.expires <= now)) return null;
  return { url: `https://${host}${c.path || '/'}`, name: c.name, value: c.value, path: c.path || '/', secure: !!c.secure, httpOnly: !!c.httpOnly,
    ...(c.domain.startsWith('.') ? { domain: c.domain } : {}), ...(c.expires != null ? { expirationDate: c.expires } : {}),
    sameSite: c.sameSite === 0 && c.secure ? 'no_restriction' : c.sameSite === 2 ? 'strict' : 'unspecified' };
}

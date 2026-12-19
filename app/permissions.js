// Camera, microphone, location, notifications, clipboard and screen are asked once per site and
// remembered. A few harmless things are always allowed, and anything unknown is refused.
import { desktopCapturer, shell, webContents } from 'electron';
import { HOME, bare, hostOf, isWeb } from '../lib/address.js';

const ALWAYS = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'storage-access', 'top-level-storage-access']);
const WORDS = { camera: 'use your camera', microphone: 'use your microphone', 'camera+mic': 'use your camera and microphone', location: 'know your location',
  notifications: 'show notifications', clipboard: 'read your clipboard', screen: 'see your screen' };
const KINDS = { geolocation: 'location', notifications: 'notifications', 'clipboard-read': 'clipboard' };

const mediaKind = types => types.includes('video') ? (types.includes('audio') ? 'camera+mic' : 'camera') : 'microphone';

// tabOf(webContents) -> the Tab it belongs to, or undefined
export function attachPermissions(session, { prefs, tabOf }) {
  const saved = (host, kind) => {
    const p = prefs.data.perms?.[host] || {};
    if (kind in p) return p[kind];
    if (kind === 'camera+mic' && p.camera && p.microphone) return true;
    if ((kind === 'camera' || kind === 'microphone') && p['camera+mic']) return true;
  };

  session.setPermissionCheckHandler((_c, what, origin, details) => {
    if (ALWAYS.has(what)) return true;
    const kind = what === 'media' ? (details.mediaType === 'video' ? 'camera' : 'microphone') : KINDS[what];
    if (kind === 'notifications' && origin.startsWith('simplehome://home')) return true;
    return !!kind && saved(bare(hostOf(details.securityOrigin || origin)), kind) === true;
  });

  async function ask(c, kind, url) {
    const tab = tabOf(c), host = bare(hostOf(url));
    if (!tab || !host || !isWeb(url)) return false;
    const before = saved(host, kind);
    if (before !== undefined) return before;
    const a = await tab.ask({ text: `${host} wants to ${WORDS[kind]}`, buttons: ['Block', 'Allow'], remember: !tab.win.private });
    if (!a) return false;  // the page went away, or the question was closed: not an answer to keep
    if (a.remember && !tab.win.private) { ((prefs.data.perms ??= {})[host] ??= {})[kind] = a.button === 1; prefs.changed(); }
    return a.button === 1;
  }

  session.setPermissionRequestHandler((c, what, reply, details) => {
    if (ALWAYS.has(what) || what === 'display-capture') return reply(true);  // sharing a screen is asked about below
    const url = details.requestingUrl || details.securityOrigin || '';
    if (what === 'openExternal') {  // mailto:, tel: and other programs' links
      const link = details.externalURL || '', scheme = link.split(':')[0];
      reply(false);  // opened below instead, so nothing but a yes starts another program
      if (!/^[a-z][a-z0-9+.-]*$/i.test(scheme) || /^(https?|file|simplehome|javascript|data|chrome)$/i.test(scheme)) return;
      tabOf(c)?.ask({ text: `Open this ${scheme}: link in another app?`, detail: link.slice(0, 200), buttons: ['Cancel', 'Open'] })
        .then(a => { if (a?.button === 1) shell.openExternal(link).catch(() => {}); });
      return;
    }
    const kind = what === 'media' ? mediaKind(details.mediaTypes || []) : KINDS[what];
    if (kind === 'notifications' && url.startsWith(HOME)) return reply(true);
    if (!kind) return reply(false);
    ask(c, kind, url).then(reply, () => reply(false));
  });

  // Screen sharing: on Wayland, asking for the sources shows the desktop's own picker
  session.setDisplayMediaRequestHandler(async (request, reply) => {
    try {
      const c = webContents.fromFrame(request.frame);
      if (!c || !await ask(c, 'screen', request.securityOrigin)) return reply({});
      const [video] = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      reply(video ? { video } : {});
    } catch { reply({}); }
  });
}

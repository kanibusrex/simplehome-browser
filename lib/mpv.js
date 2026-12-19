// Play YouTube videos in mpv (which looks them up with yt-dlp) instead of on the page.
// H.264 first (hardware-decoded nearly everywhere), then VP9; never AV1, which older GPUs can't decode
const FORMAT = 'bv*[height<=1080][vcodec^=avc1]+ba[acodec^=mp4a]/bv*[height<=1080][vcodec^=vp09]+ba/' +
  'bv*[height<=1080][vcodec!^=av01]+ba/b[height<=1080]/b';
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);

// YouTube's t= / start= ('90', '90s', '1h2m3s') -> seconds, or null
export function parseTime(t) {
  if (/^\d+$/.test(t || '')) return +t;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t || '');
  return m && m[0] ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : null;
}

// A YouTube video address -> {url, start}; anything else -> null
export function videoOf(uri) {
  let u;
  try { u = new URL(uri); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const parts = u.pathname.split('/').filter(Boolean);
  let id = null;
  if (u.hostname === 'youtu.be') id = parts[0];
  else if (HOSTS.has(u.hostname)) id = u.pathname === '/watch' ? u.searchParams.get('v') : ['shorts', 'live', 'embed', 'v'].includes(parts[0]) ? parts[1] : null;
  if (!/^[A-Za-z0-9_-]{11}$/.test(id || '')) return null;
  return { url: 'https://www.youtube.com/watch?v=' + id, start: parseTime((u.searchParams.get('t') || u.searchParams.get('start') || '').trim()) };
}

export const args = (url, start) => ['--force-window=immediate', '--hwdec=auto-safe', '--profile=fast', '--ytdl-format=' + FORMAT,
  ...(start >= 1 ? ['--start=' + Math.floor(start)] : []), '--', url];

// The line worth showing from mpv's output when it gave up, or ''
export function failure(text) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean).reverse();
  const e = lines.find(l => l.includes('ERROR:'));
  return e ? e.split('ERROR:').slice(1).join('ERROR:').trim() : lines.find(l => /fail|error/i.test(l)) || lines[0] || '';
}

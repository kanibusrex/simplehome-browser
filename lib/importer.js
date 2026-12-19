// The first start brings over what the WebKit version of SimpleHome Browser kept: bookmarks, history,
// settings, pinned tabs, and SimpleHome's own shortcuts, theme and notes. Its files are only read.
// Cookies stay behind (the two engines store them differently), so sites ask you to sign in once.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const KEEP = ['engine', 'restore', 'block', 'allow', 'zoom', 'perms', 'lists', 'hide_everywhere', 'autohide', 'vertical_tabs',
  'sleep_minutes', 'pinned', 'op_fill', 'op_save', 'op_never', 'op_account'];

export function importOld(from) {
  const prefs = read(path.join(from, 'prefs.json'));
  if (!prefs) return null;
  const out = { prefs: {}, history: read(path.join(from, 'history.json')) || [], bookmarks: read(path.join(from, 'bookmarks.json')) || [], home: homeStorage(from) };
  for (const k of KEEP) if (k in prefs) out.prefs[k] = prefs[k];
  return out;
}

// WebKit keeps a site's localStorage in a small database: key, and value as UTF-16
export function homeStorage(from) {
  const out = {};
  let db;
  try {
    db = new DatabaseSync(path.join(from, 'web/localstorage/simplehome_home_0.localstorage'), { readOnly: true });
    for (const { key, value } of db.prepare('SELECT key, value FROM ItemTable').all()) out[key] = typeof value === 'string' ? value : Buffer.from(value).toString('utf16le');
  } catch { return out; } finally { db?.close(); }
  return out;
}

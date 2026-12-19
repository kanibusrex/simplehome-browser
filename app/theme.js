// The toolbar, tabs and pop-ups take the current Omarchy theme's colours and font, live.
import { nativeTheme } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STATE = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local/state'), 'omarchy/current');
const run = (cmd, args) => new Promise(done => execFile(cmd, args, { timeout: 5000 }, (e, out) => done(e ? '' : out)));
const HEX = /^#[0-9a-f]{6}/i;

export function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export class Theme {
  constructor(changed) {
    this.vars = { bg: '#14161b', fg: '#d7dae0', accent: '#6ea8fe', private: '#b48ead', red: '#e06c75', font: '' };
    this.changed = changed;
  }
  async read() {
    const pal = Object.fromEntries((await run('omarchy-theme-color', ['--all'])).split('\n').map(l => l.split('\t').map(s => s.trim())).filter(p => p.length === 2));
    const pick = (...names) => names.map(n => pal[n]).find(v => HEX.test(v || ''));
    if (pick('background') && pick('foreground')) {
      const fg = pick('foreground'), accent = pick('accent', 'blue') || fg;
      const font = (await run('fc-match', ['monospace', '-f', '%{family}'])).split(',')[0].replace(/["\\;{}<>]/g, '').trim();
      this.vars = { bg: pick('background'), fg, accent, private: pick('magenta', 'purple') || accent, red: pick('red') || '#e06c75', font };
    }
    nativeTheme.themeSource = luminance(this.vars.bg) < 0.5 ? 'dark' : 'light';
    this.changed(this.vars);
  }
  watch() {
    let timer;
    try { fs.watch(STATE, () => { clearTimeout(timer); timer = setTimeout(() => this.read(), 400); }).on('error', () => {}); } catch {}
  }
}

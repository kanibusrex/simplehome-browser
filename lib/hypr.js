// Which of the browser's windows Hyprland is actually showing.
//
// Hyprland keeps a window on a workspace you've left running as if it were on screen, so a page
// there never learns it's hidden and keeps animating. The browser asks Hyprland which windows are
// showing, and hides the page in one that isn't. Anywhere else this does nothing.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

// events after which a window may have come into or gone out of view
const EVENTS = new Set(['workspace', 'workspacev2', 'focusedmon', 'focusedmonv2', 'activespecial', 'activespecialv2', 'movewindow', 'movewindowv2',
  'fullscreen', 'openwindow', 'closewindow', 'moveworkspace', 'moveworkspacev2', 'monitoradded', 'monitoraddedv2', 'monitorremoved',
  'monitorremovedv2', 'changefloatingmode', 'togglegroup', 'moveintogroup', 'moveoutofgroup', 'activewindowv2']);

// {title: on screen} for this process's windows. On screen: its workspace shows on some monitor, it
// isn't a hidden tab of a group, and no other window is full screen over it.
export function shownTitles(clients, monitors, pid) {
  const showing = new Set(monitors.flatMap(m => [m.activeWorkspace?.id, m.specialWorkspace?.id]).filter(Boolean));
  const covered = new Map();
  for (const c of clients) if (c.fullscreen === true || c.fullscreen === 2) covered.set(c.workspace?.id, c.address);
  const out = {};
  for (const c of clients) {
    if (c.pid !== pid) continue;
    const ws = c.workspace?.id;
    const on = showing.has(ws) && !c.hidden && c.mapped !== false && (covered.get(ws) ?? c.address) === c.address;
    out[c.title || ''] = out[c.title || ''] || on;
  }
  return out;
}

export class Watcher {
  constructor(changed) {
    const sig = process.env.HYPRLAND_INSTANCE_SIGNATURE, run = process.env.XDG_RUNTIME_DIR;
    this.dir = sig && run ? path.join(run, 'hypr', sig) : null;
    if (!this.dir || !fs.existsSync(path.join(this.dir, '.socket2.sock'))) { this.dir = null; return; }
    let rest = '', timer = null;
    const s = net.connect(path.join(this.dir, '.socket2.sock'));
    s.setEncoding('utf8');
    s.on('error', () => { this.dir = null; });
    s.on('close', () => { this.dir = null; });
    s.on('data', d => {
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      if (lines.some(l => EVENTS.has(l.split('>>')[0]))) timer ??= setTimeout(() => { timer = null; changed(); }, 50);
    });
    this.socket = s;
  }
  ask(what) {
    return new Promise(done => {
      let data = '';
      const s = net.connect(path.join(this.dir, '.socket.sock'), () => s.write(what));
      s.setEncoding('utf8');
      s.setTimeout(500, () => s.destroy());
      s.on('data', d => { data += d; });
      s.on('error', () => {});
      s.on('close', () => { try { done(JSON.parse(data)); } catch { done(null); } });
    });
  }
  async titles(pid) {
    if (!this.dir) return null;
    const [clients, monitors] = await Promise.all([this.ask('j/clients'), this.ask('j/monitors')]);
    return clients && monitors ? shownTitles(clients, monitors, pid) : null;
  }
}

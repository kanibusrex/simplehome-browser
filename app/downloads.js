// Downloads go to the Downloads folder under their own name, '(2)' added when it's taken.
import { Notification, app, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { DOWNLOADS } from './paths.js';

export class Downloads {
  constructor(changed) { this.items = []; this.changed = changed; this.nextId = 1; this.taken = new Set(); }
  get folder() { return DOWNLOADS || app.getPath('downloads'); }
  get active() { return this.items.filter(i => i.state === 'progressing').length; }

  free(name) {
    const { name: base, ext } = path.parse(path.basename(name || '') || 'download');
    for (let n = 1; ; n++) {
      const file = path.join(this.folder, (n > 1 ? `${base} (${n})` : base) + ext);
      if (!this.taken.has(file) && !fs.existsSync(file)) { this.taken.add(file); return file; }
    }
  }

  attach(session) {
    session.on('will-download', (_e, item) => {
      fs.mkdirSync(this.folder, { recursive: true });
      const file = this.free(item.getFilename());
      item.setSavePath(file);
      const it = { id: this.nextId++, name: path.basename(file), file, state: 'progressing', got: 0, total: item.getTotalBytes(), item };
      this.items.unshift(it);
      this.items.length = Math.min(this.items.length, 30);
      item.on('updated', (_e, state) => { it.state = state; it.got = item.getReceivedBytes(); it.total = item.getTotalBytes(); this.changed(); });
      item.once('done', (_e, state) => {
        this.taken.delete(file);
        Object.assign(it, { state, got: item.getReceivedBytes(), item: null });
        this.changed();
        if (state === 'cancelled') return;
        const n = new Notification(state === 'completed' ? { title: 'Download finished', body: it.name } : { title: 'Download failed', body: it.name });
        n.on('click', () => this.act(it.id, 'open'));
        n.show();
      });
      this.changed();
    });
  }

  act(id, what) {
    const it = this.items.find(i => i.id === id);
    if (!it) return;
    if (what === 'cancel') it.item?.cancel();
    else if (what === 'open' && it.state === 'completed') shell.openPath(it.file);
    else if (what === 'folder') shell.showItemInFolder(it.file);
  }
  list() { return this.items.map(({ id, name, state, got, total }) => ({ id, name, state, got, total })); }
}

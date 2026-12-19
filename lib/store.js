// A JSON file, written a moment after the last change.
import fs from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(file, initial) {
    this.file = file;
    this.data = initial;
    this.timer = null;
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(initial) ? Array.isArray(saved) : saved && typeof saved === 'object' && !Array.isArray(saved)) {
        this.data = Array.isArray(initial) ? saved : { ...initial, ...saved };
      }
    } catch {}
  }

  changed(delay = 800) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), delay);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }
}

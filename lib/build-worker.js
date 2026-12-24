// Downloads the lists when they're old and writes the compiled filter, away from the main thread.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { compile } from './engine.js';

const LISTS = { easylist: 'https://easylist.to/easylist/easylist.txt', easyprivacy: 'https://easylist.to/easylist/easyprivacy.txt',
  annoyances: 'https://easylist.to/easylist/fanboy-annoyance.txt',
  ublock: ['filters', 'badware', 'privacy', 'unbreak', 'quick-fixes'].map(n => `https://ublockorigin.github.io/uAssets/filters/${n}.min.txt`) };
const { dir, maxAge, lists, force } = workerData;

try { os.setPriority(0, 19); } catch {}  // on Linux, 0 is this thread only
await fs.mkdir(dir, { recursive: true });
const texts = [];
const failed = [];
for (const name of lists.filter(n => Object.hasOwn(LISTS, n))) {
  const urls = [LISTS[name]].flat();
  const file = path.join(dir, name + '.txt');
  const age = await fs.stat(file).then(s => Date.now() - s.mtimeMs, () => Infinity);
  if (force || age > maxAge) {
    try {
      const body = (await Promise.all(urls.map(async url => {
        const r = await fetch(url, { signal: AbortSignal.timeout(40000) });
        const part = r.ok ? await r.text() : '';
        if (!part.slice(0, 200).includes('[Adblock') && !part.slice(0, 50).includes('!')) throw new Error('not a filter list');
        return part;
      }))).join('\n');
      await fs.writeFile(file + '.tmp', body);
      await fs.rename(file + '.tmp', file);
    } catch (e) { failed.push(name); console.error('filter list', name, e.message); }
  }
  try { texts.push(await fs.readFile(file, 'utf8')); } catch {}
}
if (texts.length || !lists.length) {
  const { generic, ...data } = compile(texts);
  data.lists = [...lists].sort();
  for (const [name, content] of [['generic.json', generic], ['compiled.json', data]]) {
    const file = path.join(dir, name);
    await fs.writeFile(file + '.tmp', JSON.stringify(content));
    await fs.rename(file + '.tmp', file);
  }
  parentPort.postMessage({ count: data.count, failed });
} else parentPort.postMessage({ error: 'Couldn’t download the filter lists', failed });

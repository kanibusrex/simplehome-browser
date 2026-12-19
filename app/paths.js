// Where things are kept. SIMPLEHOME_NEXT_DATA points a test run somewhere other than the real profile.
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.join(import.meta.dirname, '..');
const share = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share');
// 'simplehome-next' was its name while it was being built; SimpleHome Browser 1.x has the other folder
export const DATA = process.env.SIMPLEHOME_NEXT_DATA || path.join(share, 'simplehome-next');
export const OLD_DATA = process.env.SIMPLEHOME_NEXT_IMPORT ?? path.join(share, 'simplehome-browser');
export const DOWNLOADS = process.env.SIMPLEHOME_NEXT_DOWNLOADS || null;  // else the Downloads folder
export const NAME = 'SimpleHome Browser';
export const DESKTOP_ID = 'simplehome-browser.desktop';

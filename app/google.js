// Signing in to Google. Google refuses sign-ins from Electron browsers ("This browser or app may not
// be secure"), whatever they say about themselves, so the signing in is done in a small WebKitGTK
// window (google-signin.py) and the session it ends with is put in the window that asked.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { DOMAINS, onward, signInStep, toElectron } from '../lib/google.js';
import { ROOT } from './paths.js';

const JOB = { start: 'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmyaccount.google.com%2F', done: 'myaccount.google.com', need: 'SID', domains: DOMAINS };
let open = null;  // one sign-in window at a time

export function signInWindow(job = JOB) {
  open?.kill();
  return new Promise((resolve, reject) => {
    const p = open = spawn('python3', [path.join(ROOT, 'app/google-signin.py')], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.setEncoding('utf8').on('data', d => { out += d; if (d.includes('\n')) finish(); });
    p.stderr.setEncoding('utf8').on('data', d => { err = (err + d).slice(-4000); });
    p.on('error', reject);
    // on 'exit' and not 'close': WebKit's helper processes keep stderr open for many seconds more
    p.on('exit', () => setTimeout(finish, 100));
    function finish() {
      if (open === p) open = null;
      if (out) try { return resolve(JSON.parse(out)); } catch { /* cut short */ }
      if (/ModuleNotFoundError|Namespace \w+ not available/.test(err)) return reject(new Error('It needs: sudo pacman -S python-gobject webkit2gtk-4.1'));
      if (/^\w*(Error|Exception)\b/m.test(err)) return reject(new Error(err.trim().split('\n').at(-1)));
      resolve(null);  // closed without signing in
    }
    p.stdin.on('error', () => {});
    p.stdin.end(JSON.stringify(job));
  });
}

export async function putCookies(session, cookies, domains) {
  let n = 0;
  for (const c of cookies.map(c => toElectron(c, domains)).filter(Boolean)) await session.cookies.set(c).then(() => n++, () => {});
  await session.cookies.flushStore();
  return n;
}

// A tab has gone to `url`
export async function googleSignIn(tab, url) {
  const step = signInStep(url), { win } = tab;
  if (!step || tab.google || (step === 'ask' && tab.googleNo)) return;
  tab.google = true;
  try {
    const { session } = win, had = (await session.cookies.get({ domain: 'google.com', name: 'SID' })).length;
    const a = await tab.ask({ text: 'Sign in to Google in its own window', buttons: ['Not now', 'Open sign-in window'],
      detail: 'Google doesn’t accept sign-ins typed here. Sign in there once, and this page carries on by itself.' + (had ? ' It replaces the Google account this browser is signed in to now.' : '') });
    if (a?.button !== 1) { tab.googleNo = true; return; }
    const cookies = await signInWindow();
    if (!cookies || win.closed) return;
    await putCookies(session, cookies);
    win.toast('Signed in to Google');
    // from inside the page, so a site's sign-in pop-up stays connected to the page that opened it
    tab.contents?.executeJavaScript(`location.replace(${JSON.stringify(onward(url))})`).catch(() => {});
  } catch (e) { win.toast('The Google sign-in window didn’t open. ' + e.message, 12000); } finally { tab.google = false; }
}

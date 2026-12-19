// Fills the page's login form. Runs inside the page, in its own world, with {host, username, password, totp}.
// Answers what it filled ('username,password'), 'nothing', or 'moved' when the page isn't the one meant.
export const FILL = String.raw`function (d) {
  if (location.hostname.toLowerCase() !== d.host) return 'moved';
  const shown = (e) => {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !e.disabled && !e.readOnly;
  };
  const all = [...document.querySelectorAll('input')].filter(shown);
  const words = (i) => [i.name, i.id, i.placeholder, i.getAttribute('aria-label'), i.autocomplete].join(' ');
  const textish = (i) => ['text', 'email', 'tel', ''].includes(i.type);
  const isOtp = (i) => i.autocomplete === 'one-time-code' ||
    (textish(i) || i.type === 'number') && /\b(otp|totp|2fa|mfa|one.?time|verification|security.?code|auth(entication)?.?code|code)\b/i.test(words(i));
  const set = (el, v) => {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const done = [];
  const pw = all.find((i) => i.type === 'password' && !/new-password/.test(i.autocomplete || '')) ||
             all.find((i) => i.type === 'password');
  const otp = all.filter(isOtp);
  let user = null;
  if (pw) {
    const near = [...(pw.form || document).querySelectorAll('input')].filter(shown)
      .filter((i) => textish(i) && !isOtp(i) && (i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING));
    user = near.pop() || null;
  } else if (!(otp.length && d.totp)) {
    user = all.find((i) => /username|email/.test(i.autocomplete || '')) || all.find((i) => i.type === 'email') ||
           all.find((i) => textish(i) && !isOtp(i) && /user|email|login|account|identifier|e-mail/i.test(words(i)));
  }
  if (user && d.username) { set(user, d.username); done.push('username'); }
  if (pw && d.password) { set(pw, d.password); done.push('password'); }
  if (!pw && otp.length && d.totp) {
    const boxes = otp.filter((i) => i.maxLength === 1);
    if (boxes.length >= d.totp.length) d.totp.split('').forEach((c, n) => set(boxes[n], c));
    else set(otp[0], d.totp);
    done.push('code');
  }
  if (pw && done.includes('password')) pw.focus();
  return done.join(',') || 'nothing';
}`;

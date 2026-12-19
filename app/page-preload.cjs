// Runs beside every page, in a world the page can't reach: notices a login being sent, so the browser
// can offer to save it in 1Password. It only reports; the browser checks which page it came from.
const { ipcRenderer } = require('electron');
if (window.top === window && location.protocol.startsWith('http')) (() => {
  let last = '';
  const post = (m) => ipcRenderer.send('login-seen', m);
  const textish = (i) => ['text', 'email', 'tel'].includes(i.type);
  const look = (root) => {
    root = root && root.querySelectorAll ? root : document;
    const pw = [...root.querySelectorAll('input[type=password]')].find((i) => i.value);
    if (!pw) {
      // the first step of a two-step sign-in: remember who, for when the password comes
      const u = [...root.querySelectorAll('input')].find((i) => textish(i) && i.value &&
        (/username|email/.test(i.autocomplete || '') || i.type === 'email' || /user|email|login|identifier/i.test(i.name + ' ' + i.id)));
      if (u) post({ kind: 'user', username: u.value });
      return;
    }
    const before = [...(pw.form || document).querySelectorAll('input')]
      .filter((i) => textish(i) && i.value && (i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING));
    const u = before.pop();
    const key = (u ? u.value : '') + '\n' + pw.value;
    if (key === last) return;
    last = key;
    post({ kind: 'login', username: u ? u.value : '', password: pw.value });
  };
  addEventListener('submit', (e) => look(e.target), true);
  addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('button, input[type=submit], input[type=button], [role=button]');
    if (b) look(b.form || document);
  }, true);
  addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target && e.target.tagName === 'INPUT') look(e.target.form || document); }, true);
})();

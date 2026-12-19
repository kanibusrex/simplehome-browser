const p = document.getElementById('note');
browser.on('note', (text, vars) => {
  for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty('--' + k, k === 'font' ? JSON.stringify(v || 'monospace') : v);
  p.textContent = text;
  const r = p.getBoundingClientRect();
  browser.do('size', { w: r.width, h: r.height });
});

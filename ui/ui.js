// The browser's chrome. It only draws what it's told ('state', 'pop', …) and reports what was clicked.
const $ = id => document.getElementById(id), tell = (what, a) => browser.do(what, a), url = $('url'), root = document.body;
let state = { tabs: [] };

// -- small helpers
const icon = name => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = document.createElementNS(s.namespaceURI, 'use'); s.classList.add('icon'); u.setAttribute('href', '#i-' + name); s.append(u); return s; };
function el(tag, props = {}, ...kids) { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(k => k != null && k !== false)); return e; }
const button = (text, onclick, props = {}) => el('button', { type: 'button', onclick, ...props }, ...(props.icon ? [icon(props.icon)] : []), text);
for (const b of document.querySelectorAll('[data-icon]')) b.prepend(icon(b.dataset.icon));
for (const b of document.querySelectorAll('[data-do]')) b.onclick = () => tell(b.dataset.do);
for (const b of document.querySelectorAll('[data-open]')) b.onclick = () => tell('open', b.dataset.open);
for (const b of document.querySelectorAll('[data-save]')) b.onclick = () => tell('save-login', b.dataset.save);
$('menu').onclick = () => { const r = $('menu').getBoundingClientRect(); tell('menu', { x: r.left, y: r.bottom + 4 }); };
document.addEventListener('mouseleave', () => tell('pointer', false));
document.addEventListener('mouseenter', () => tell('pointer', true));
browser.on('theme', vars => { for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty('--' + k, k === 'font' ? JSON.stringify(v || 'monospace') : v); });

// -- tabs
const rows = new Map();  // id -> element, kept so a redraw doesn't reload icons or lose a drag
let held = null;
function row(t) {
  let r = rows.get(t.id);
  if (!r) {
    const d = el('div', { className: 'tab', tabIndex: 0, role: 'tab' }), name = el('span'), x = button('', e => { e.stopPropagation(); tell('close', t.id); });
    d.append(icon('page'), name, x);
    r = { d, name, x, lead: 'page', tail: '' };
    d.onpointerdown = e => {
      if (e.button || x.contains(e.target)) return;
      tell('show', t.id);
      held = { id: t.id, x: e.clientX, y: e.clientY, moved: false, to: null };
      d.setPointerCapture(e.pointerId);
    };
    d.onpointermove = e => drag(e, d);
    d.onpointerup = d.onpointercancel = e => drop(e, d);
    d.onauxclick = e => { if (e.button === 1 && !rows.get(t.id).pinned) tell('close', t.id); };
    d.oncontextmenu = e => { e.preventDefault(); tell('tab-menu', t.id); };
    d.onkeydown = e => { if (e.key === 'Enter' && e.target === d) tell('show', t.id); };
    rows.set(t.id, r);
  }
  const lead = t.loading ? 'reload' : t.icon || 'page', tail = t.pinned ? 'pin' : 'close';
  if (lead !== r.lead) {
    r.lead = lead;
    let i = icon(lead === 'reload' ? 'reload' : 'page');
    if (!t.loading && t.icon) { i = el('img', { alt: '', draggable: false, src: t.icon }); i.onerror = () => i.replaceWith(icon('page')); }
    r.d.firstChild.replaceWith(i);
  }
  if (tail !== r.tail) { r.tail = tail; r.x.replaceChildren(icon(tail)); r.x.title = t.pinned ? 'Pinned' : 'Close (Ctrl+W)'; }
  const name = (t.audio ? '♪ ' : '') + t.title;
  if (r.name.textContent !== name) { r.name.textContent = name; r.d.title = t.title; }
  r.pinned = t.pinned;
  r.d.ariaSelected = t.id === state.current;
  for (const [c, on] of Object.entries({ on: t.id === state.current, loading: t.loading, pinned: t.pinned, asleep: t.asleep && t.id !== state.current })) r.d.classList.toggle(c, on);
  return r.d;
}
function drag(e, d) {
  if (!held) return;
  if (!held.moved && Math.hypot(e.clientX - held.x, e.clientY - held.y) < 6) return;
  held.moved = true;
  d.classList.add('held');
  const all = state.tabs.map(t => rows.get(t.id).d), side = state.sideways;
  let to = all.findIndex(o => { const r = o.getBoundingClientRect(); return side ? e.clientY < r.top + r.height / 2 : e.clientX < r.left + r.width / 2; });
  if (to < 0) to = all.length;
  all.forEach((o, i) => o.classList.toggle('before', i === to));
  held.to = to;
}
function drop(e, d) {
  const h = held;
  held = null;
  d.classList.remove('held');
  for (const r of rows.values()) r.d.classList.remove('before');
  if (h?.moved && e.type === 'pointerup' && h.to != null) { const from = state.tabs.findIndex(t => t.id === h.id); tell('move', { id: h.id, to: h.to > from ? h.to - 1 : h.to }); }
}

// The loading bar creeps towards the end, in two small moves a second (see ui.css)
let creep = null, crept = 0;
function progress(on, again) {
  if (on && creep && !again) return;
  clearInterval(creep);
  creep = null;
  const draw = () => { $('progress').style.width = crept + '%'; };
  crept = on ? 12 : 0;
  draw();
  if (on) creep = setInterval(() => { crept += (92 - crept) * 0.12; draw(); if (crept > 90) { clearInterval(creep); creep = true; } }, 500);
}

browser.on('mode', m => { root.dataset.mode = m; });
browser.on('state', s => {
  const switched = s.current !== state.current, count = s.tabs.length;
  state = s;
  document.documentElement.style.setProperty('--side', s.side + 'px');
  root.dataset.mode = s.mode;
  for (const [c, on] of Object.entries({ private: s.private, loading: s.loading, row: !s.sideways })) root.classList.toggle(c, on);
  progress(s.loading, switched);
  const at = s.sideways ? $('side') : $('row');
  if ($('tabs').parentNode !== at) at.append(...(s.sideways ? [$('new'), $('tabs')] : [$('tabs'), $('new')]));
  for (const id of rows.keys()) if (!s.tabs.some(t => t.id === id)) rows.delete(id);
  const want = s.tabs.map(row), have = [...$('tabs').children];
  if (want.length !== have.length || want.some((d, i) => d !== have[i])) $('tabs').replaceChildren(...want);
  if (switched || want.length !== have.length) rows.get(s.current)?.d.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (document.activeElement !== url || switched) { url.value = s.url; typed = false; }
  document.querySelector('[data-do=back]').disabled = !s.back;
  document.querySelector('[data-do=forward]').disabled = !s.forward;
  const r = s.loading ? 'close' : 'reload';
  $('reload').querySelector('use').setAttribute('href', '#i-' + r);
  $('reload').title = s.loading ? 'Stop (Esc)' : 'Reload (Ctrl+R)';
  $('site').hidden = !s.web; $('copy').hidden = $('star').hidden = !s.url; $('key').hidden = !s.web || !s.key;
  $('site').querySelector('use').setAttribute('href', s.secure ? '#i-lock' : '#i-open');
  $('site').title = s.secure ? 'The connection is secure' : 'The connection isn’t secure';
  $('star').classList.toggle('on', s.starred);
  $('zoom').hidden = !s.zoom; $('zoom').textContent = s.zoom + '%';
  $('shield').classList.toggle('on', s.block && s.ready);
  $('shield').querySelector('span').textContent = s.web && s.block && s.blocked ? s.blocked : '';
  $('down').hidden = !s.anyDownloads; $('down').querySelector('span').textContent = s.downloads || '';
});

// -- right-click in any of the chrome's text boxes: Cut, Copy, Paste
let menuUp = false;  // coming back from that menu mustn't change what's selected in the address bar
document.addEventListener('contextmenu', e => {
  const i = e.target.closest('input:not([type=checkbox])');
  if (!i) return;
  e.preventDefault();
  setTimeout(() => {  // after the address bar has selected its text, when this click is what focused it
    menuUp = i === url;
    tell('edit-menu', { selected: i.selectionStart !== i.selectionEnd, any: !!i.value, secret: i.type === 'password' });
  });
});
for (const what of ['pointerdown', 'keydown']) document.addEventListener(what, () => { menuUp = false; }, true);

// -- the address bar and its suggestions
let typed = false, offers = [], pick = -1;
const list = $('suggest');
function suggest(items) {
  offers = items; pick = -1;
  const r = $('box').getBoundingClientRect();
  list.style.left = r.left + 'px'; list.style.width = r.width + 'px';
  list.replaceChildren(...items.map((o, i) => {
    const d = el('div', { className: 'offer' + (o.star ? ' star' : ''), role: 'option' }, icon(o.star ? 'star' : 'page'), el('b', { textContent: o.title || short(o.url) }), el('small', { textContent: short(o.url) }));
    d.onmousedown = e => { e.preventDefault(); if (e.button === 0) go(offers[i].url); };
    return d;
  }));
  if (list.hidden === !!items.length) { list.hidden = !items.length; tell('over', !!items.length); }
}
const short = u => u.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
const go = text => { typed = false; suggest([]); url.blur(); tell('go', text); };
browser.on('suggest', s => { if (document.activeElement === url && typed && url.value === s.for) suggest(s.items); });
browser.on('focus-address', () => { url.focus(); url.select(); });
url.onfocus = () => { const back = menuUp; menuUp = false; tell('typing', true); if (!back) setTimeout(() => { if (!typed) url.select(); }); };
url.onblur = () => { suggest([]); tell('typing', false); if (!typed) url.value = state.url; };
let wait;
url.oninput = () => { typed = true; clearTimeout(wait); wait = setTimeout(() => tell('typed', url.value), 40); };
url.onkeydown = e => {
  if (e.key === 'Enter') { e.preventDefault(); go(pick >= 0 ? offers[pick].url : url.value); }
  else if (e.key === 'Escape') { e.preventDefault(); if (offers.length) suggest([]); else { typed = false; url.value = state.url; url.blur(); tell('page'); } }
  else if (e.key === 'Delete' && e.shiftKey && pick >= 0 && !offers[pick].star) { e.preventDefault(); tell('forget-visit', offers[pick].url); tell('typed', url.value); }
  else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && offers.length) {
    e.preventDefault();
    pick = (pick + (e.key === 'ArrowDown' ? 1 : -1) + offers.length + 1 + 1) % (offers.length + 1) - 1;
    [...list.children].forEach((d, i) => d.classList.toggle('on', i === pick));
  }
};

// -- find, and the "save this login?" bar
const find = $('find-text');
browser.on('find-open', () => { $('find').hidden = false; find.focus(); find.select(); if (find.value) tell('find', { text: find.value }); });
browser.on('find-close', () => { $('find').hidden = true; });
browser.on('find-step', way => $('find').hidden ? tell('key-find') : tell('find', { text: find.value, way }));
browser.on('found', r => { $('find-count').textContent = r ? `${r.n} of ${r.of}` : ''; $('find').classList.toggle('none', !!r && !r.of); });
find.oninput = () => tell('find', { text: find.value });
find.onkeydown = e => { if (e.key === 'Escape') tell('find-close'); else if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); tell('find', { text: find.value, way: -1 }); } };
$('find').onsubmit = e => { e.preventDefault(); if (find.value) tell('find', { text: find.value, way: 1 }); };
$('find-up').onclick = () => find.value && tell('find', { text: find.value, way: -1 });
$('find-x').onclick = () => tell('find-close');
browser.on('save-offer', o => { $('save').hidden = !o; if (o) $('save').querySelector('span').textContent = o.text; });

// -- pop-ups: one at a time, under the button they belong to
const pop = $('pop'), cover = $('cover');
let open = null, data = null;
const under = { shield: 'shield', bookmarks: 'marks', downloads: 'down', star: 'star', login: 'key', site: 'site', ask: 'site' };
function close() {
  if (!open) return;
  const was = open;
  open = null;
  pop.hidden = cover.hidden = true;
  if (was === 'star' && data && !data.removed) { const t = pop.querySelector('input')?.value; if (t !== data.title) tell('rename', { url: data.url, title: t }); }
  pop.replaceChildren();
  tell('pop-closed', was);
}
cover.onmousedown = close;
document.addEventListener('keydown', e => { if (e.key === 'Escape' && open) { e.preventDefault(); close(); } });
browser.on('close-pop', kind => { if (!kind || kind === open) close(); });
browser.on('pop', (kind, d) => {
  open = kind; data = d;
  pop.replaceChildren(...draw[kind](d).filter(Boolean));
  pop.hidden = cover.hidden = false;
  const b = $(under[kind]), r = (b.hidden || !b.offsetWidth ? url : b).getBoundingClientRect(), left = kind === 'ask' || kind === 'site';
  pop.style.left = Math.max(8, Math.min(innerWidth - pop.offsetWidth - 8, left ? r.left : r.right - pop.offsetWidth)) + 'px';
  (pop.querySelector('[autofocus], input:not([type=checkbox])') || pop.querySelector('.item, button') || pop).focus();
});
const check = (label, small, checked, onchange, disabled) => el('label', {}, el('input', { type: 'checkbox', checked, disabled, onchange: e => onchange(e.target.checked) }), el('span', {}, label, small && el('small', { textContent: ' ' + small })));
const item = (title, small, onopen, ...more) => {
  const d = el('div', { className: 'item', tabIndex: 0 }, el('div', {}, el('b', { textContent: title }), small instanceof Node ? small : el('small', { textContent: small })), ...more);
  d.onclick = e => { if (!e.target.closest('button')) onopen(e.ctrlKey); };
  d.onauxclick = e => { if (e.button === 1) onopen(true); };
  d.onkeydown = e => {
    if (e.target !== d) return;
    if (e.key === 'Enter') onopen(e.ctrlKey);
    else if (e.key === 'ArrowDown') { e.preventDefault(); d.nextElementSibling?.focus(); } else if (e.key === 'ArrowUp') { e.preventDefault(); (d.previousElementSibling || pop.querySelector('input'))?.focus(); }
  };
  return d;
};
const visit = (u, newTab) => { if (newTab) { tell('visit', { url: u, newTab }); close(); } else { const was = open; open = null; pop.hidden = cover.hidden = true; tell('visit', { url: u }); } };
const size = n => n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.ceil(n / 1e3) + ' kB';

const draw = {
  shield: d => [
    check('Block ads and trackers', '', d.on, on => { tell('block', on); close(); }),
    d.site && d.on && button(d.off ? `Turn back on for ${d.site}` : `Turn off on ${d.site}`, () => { tell('block-here', d.off); close(); }),
    d.site && el('p', { textContent: d.off || !d.on ? 'Nothing is blocked on this site.' : `${d.blocked} blocked on this page.` }),
    ...d.lists.map(l => check(l.name, l.about, l.on, on => tell('list', { id: l.id, on }), d.busy)),
    check('Also hide leftover ad spaces on every site', 'slower', d.everywhere, on => tell('everywhere', on), d.busy),
    el('p', { id: 'status', textContent: d.status }), button('Update the lists now', () => tell('update-lists')),
  ],
  star: d => [
    el('h2', { textContent: d.isNew ? 'Bookmarked' : 'Bookmark' }), el('input', { value: d.title, onkeydown: e => { if (e.key === 'Enter') close(); } }), el('p', { textContent: short(d.url) }),
    el('div', { className: 'buttons' }, button('Remove', () => { d.removed = true; tell('unmark', d.url); close(); }), button('Done', close, { className: 'yes' })),
  ],
  bookmarks: d => {
    const all = el('div', { className: 'list' });
    const fill = q => {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean), hits = d.items.filter(b => words.every(w => (b.title + ' ' + short(b.url)).toLowerCase().includes(w)));
      all.replaceChildren(...hits.map(b => item(b.title, short(b.url), t => visit(b.url, t), button('', () => { tell('unmark', b.url); d.items = d.items.filter(x => x !== b); fill(q); }, { icon: 'close', title: 'Delete' }))));
      if (!hits.length) all.append(el('p', { textContent: d.items.length ? 'No bookmark matches.' : 'No bookmarks yet. Ctrl+D saves the page you’re on.' }));
    };
    fill('');
    return [el('input', { placeholder: 'Search bookmarks', oninput: e => fill(e.target.value), onkeydown: e => { if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); const f = all.querySelector('.item'); if (e.key === 'Enter') f?.click(); else f?.focus(); } } }), all];
  },
  downloads: d => [
    el('div', { className: 'list' }, ...(d.items.length ? d.items.map(i => {
      const act = what => () => tell('download', { id: i.id, what }), going = i.state === 'progressing';
      return item(i.name, going ? el('progress', i.total ? { max: i.total, value: i.got } : {}) : i.state === 'completed' ? size(i.got) : i.state === 'cancelled' ? 'Cancelled' : 'Failed', act('open'),
        going ? button('', act('cancel'), { icon: 'close', title: 'Cancel' }) : i.state === 'completed' && button('', act('folder'), { icon: 'folder', title: 'Show in folder' }));
    }) : [el('p', { textContent: 'Nothing downloaded since the browser started.' })])),
    button('Open the Downloads folder', () => { tell('downloads-folder'); close(); }),
  ],
  site: d => [
    el('h2', { textContent: d.host }), el('p', { textContent: d.secure ? 'The connection is secure.' : 'The connection isn’t secure: others on the network can read it.' }),
    d.perms.length && el('p', { textContent: 'Permissions: ' + d.perms.join(', ') }), d.perms.length && button('Forget its permissions', () => { tell('forget-perms', d.host); close(); }),
  ],
  ask: d => {
    const keep = d.remember && el('input', { type: 'checkbox', checked: true }), fields = (d.fields || []).map(f => el('input', { placeholder: f, type: f === 'Password' ? 'password' : 'text' }));
    const answer = n => { open = null; pop.hidden = cover.hidden = true; tell('answer', { button: n, remember: !!keep?.checked, fields: fields.map(f => f.value) }); pop.replaceChildren(); tell('pop-closed', 'answered'); };
    for (const f of fields) f.onkeydown = e => { if (e.key === 'Enter') answer(1); };
    return [el('h2', { textContent: d.text }), d.detail && el('p', { textContent: d.detail }), ...fields, keep && el('label', {}, keep, 'Remember for this site'),
      el('div', { className: 'buttons' }, ...d.buttons.map((b, n) => button(b, () => answer(n), { className: n ? 'yes' : '', autofocus: !n && !fields.length })))];
  },
  login: d => [
    el('h2', { textContent: d.text }), d.detail && el('p', { textContent: d.detail }),
    d.items && el('div', { className: 'list' }, ...d.items.map(i => item(i.title, i.username, () => tell('login', i.id)))),
    (d.again || d.app) && el('div', { className: 'buttons' }, d.app && button('Open 1Password', () => { tell('open-1password'); close(); }), d.again && button(d.again, () => tell('login-again'))),
  ],
};
browser.on('downloads', items => { if (open === 'downloads') pop.replaceChildren(...draw.downloads({ items })); });
browser.on('blocker', b => { if (open === 'shield') { $('status').textContent = b.status; for (const c of [...pop.querySelectorAll('input')].slice(1)) c.disabled = b.busy; } });

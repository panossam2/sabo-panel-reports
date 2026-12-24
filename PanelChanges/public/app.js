'use strict';
{
// Requests are no longer offered in the form; their names stay so that earlier ones still read correctly.
const KIND = { change: 'Αλλαγή', problem: 'Πρόβλημα', request: 'Αίτημα' };
const SUB = {
  change: { device: 'Αλλαγή Υλικού', wiring: 'Αλλαγή Καλωδίωσης', layout: 'Αλλαγή Διάταξης', other: 'Άλλη Αλλαγή' },
  request: { material: 'Παραγγελία Υλικού', labels: 'Ταμπελάκια', ask: 'Άλλο Αίτημα' } };
const kindName = r => SUB[r.kind]?.[r.sub] || KIND[r.kind] || SUB.change[r.kind]; // early reports have the kind of change itself as their category
const whatName = r => r.kind === 'problem' ? 'Περιγραφή' : r.kind !== 'request' ? 'Αλλαγή' : r.sub === 'material' ? 'Υλικό' : 'Αίτημα';
const STATUS = { info: 'Ενημέρωση', pending: 'Ανοιχτό πρόβλημα', resolved: 'Λύθηκε', withdrawn: 'Αποσύρθηκε', approved: 'Εγκρίθηκε', rejected: 'Απορρίφθηκε' };
const asksApproval = r => r.stage === 'stopped' && !['problem', 'request'].includes(r.kind); // the technician stopped until it is approved
const statusName = r => r.status === 'pending' && asksApproval(r) ? 'Θέλει έγκριση' : STATUS[r.status];
const REASONS = ['Δεν υπάρχει στην αποθήκη', 'Δεν χωράει', 'Λάθος στο σχέδιο', 'Άλλο']; // for the last one the person writes the problem
const ROLES = { technician: 'Τεχνικός', quality: 'Μηχανικός Ελέγχου Ποιότητας', engineer: 'Μελετητής' }; // quality control has the technicians' rights
const as = role => ({ technician: 'τεχνικός', quality: 'μηχανικός ελέγχου ποιότητας' }[role] || 'μελετητής');
const DEMO = window.DEMO_API;
const app = document.getElementById('app');
let me = null, reports = [], filter = 'main', query = '', draft = null, sending = false, note = '', pushOn = false, freshCode = null;

// Everything typed by people goes in as text, never as HTML.
function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.'), el = document.createElement(name);
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(x => x != null && x !== false));
  return el;
}
const go = to => { if (location.hash.slice(1) === to) render(); else location.hash = to; };
const time = t => new Date(t).toLocaleString('el-GR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const photo = (r, i) => DEMO ? DEMO.photo(r, i) : `api/photos/${r.number}/${i}`;

async function api(path, body, method) {
  if (DEMO) return DEMO.call(path, body, method);
  let res;
  try {
    res = await fetch('api/' + path, body === undefined && !method ? {} : { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  } catch { throw Object.assign(new Error('Δεν υπάρχει σύνδεση. Δοκίμασε ξανά σε λίγο.'), { offline: true }); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !['login', 'signup', 'forgot'].includes(path)) { me = null; render(); }
    throw Object.assign(new Error(data.error || 'Ο διακομιστής δεν απαντά. Δοκίμασε ξανά.'), { status: res.status });
  }
  return data;
}

// ---------- unsent report, kept on the phone with its photos ----------
const store = mode => new Promise((ok, no) => {
  const q = indexedDB.open('panel', 1);
  q.onupgradeneeded = () => q.result.createObjectStore('d');
  q.onerror = () => no(q.error);
  q.onsuccess = () => ok(q.result.transaction('d', mode).objectStore('d'));
});
const newDraft = () => ({ clientId: Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''),
  kind: 'change', sub: 'device', project: '', panel: '', tag: '', was: '', now: '', why: '', reason: '', other: '', photos: [] });
async function loadDraft() {
  try { const s = await store('readonly'); return await new Promise(ok => { const q = s.get('draft'); q.onsuccess = () => ok(q.result || newDraft()); q.onerror = () => ok(newDraft()); }); }
  catch { return newDraft(); }
}
let saving;
const keep = now => { clearTimeout(saving); saving = setTimeout(async () => { try { const s = await store('readwrite'); if (draft) s.put(draft, 'draft'); } catch {} }, now ? 0 : 400); };

// A person's photo in a circle, or the first letters of the name.
const face = (u, big) => h('span.face' + (big ? '.big' : ''), { 'aria-hidden': 'true' }, u.face ? h('img', { src: `api/faces/${u.id}/${u.face}`, alt: '' }) : u.name.split(' ').slice(0, 2).map(x => x[0]).join('').toLocaleUpperCase('el'));
const who = (u, ...more) => h('div.who', null, face(u), h('div', null, h('h2', null, u.name), more));
async function square(file) { // the middle of the picture, small enough to load quickly
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const a = Math.min(img.naturalWidth, img.naturalHeight), c = document.createElement('canvas'), size = Math.min(480, a);
    c.width = c.height = size;
    c.getContext('2d').drawImage(img, (img.naturalWidth - a) / 2, (img.naturalHeight - a) / 2, a, a, 0, 0, size, size);
    return c.toDataURL('image/jpeg', .85);
  } finally { URL.revokeObjectURL(url); }
}
const showPhoto = (src, alt) => { const d = h('dialog', { onclose: () => d.remove() }, h('img', { src, alt }), h('button', { onclick: () => d.close() }, 'Κλείσιμο')); document.body.append(d); d.showModal(); };
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', .8);
  } finally { URL.revokeObjectURL(url); }
}

// ---------- notifications ----------
const iphone = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const canPush = !DEMO && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const keyBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function checkPush() {
  if (!canPush || !me) return;
  const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription();
  pushOn = !!sub && Notification.permission === 'granted';
  if (pushOn) await api('push/subscribe', { sub: sub.toJSON() }); // keeps the server's copy current
}
async function enablePush() {
  note = '';
  try {
    if (await Notification.requestPermission() !== 'granted') throw new Error('Οι ειδοποιήσεις είναι κλειστές. Άνοιξέ τες από τις ρυθμίσεις του κινητού για αυτή την εφαρμογή.');
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(me.pushKey) });
    await api('push/subscribe', { sub: sub.toJSON() });
    pushOn = true;
    const { sent } = await api('push/test', {});
    if (!sent) note = 'Η δοκιμαστική ειδοποίηση δεν στάλθηκε. Δοκίμασε ξανά αργότερα.';
  } catch (e) { note = e.message; }
  render();
}

// ---------- screens ----------
const lamp = s => h('span.lamp.' + s, { 'aria-hidden': 'true' });
const err = () => h('p.err', { role: 'alert' }, note);
const back = () => h('button.plain', { type: 'button', onclick: () => go('') }, '‹ Πίσω');

function installHelp() {
  return h('div.card', null, h('h2', null, 'Βάλε την εφαρμογή στο κινητό'),
    iphone ? h('ol', null, h('li', null, 'Άνοιξε αυτή τη σελίδα στο Safari.'), h('li', null, 'Πάτησε το κουμπί κοινοποίησης (τετράγωνο με βέλος).'), h('li', null, 'Διάλεξε «Προσθήκη στην οθόνη Αφετηρίας».'), h('li', null, 'Άνοιξε την εφαρμογή από το νέο εικονίδιο και συνδέσου από εκεί.'))
      : h('ol', null, h('li', null, 'Άνοιξε αυτή τη σελίδα στο Chrome.'), h('li', null, 'Πάτησε το μενού με τις τρεις τελείες.'), h('li', null, 'Διάλεξε «Προσθήκη στην αρχική οθόνη» ή «Εγκατάσταση».'), h('li', null, 'Άνοιξε την εφαρμογή από το νέο εικονίδιο.')));
}

const newCred = () => ({ name: '', password: '', setup: '', role: '', phone: '', phoneOpen: false, kept: false, pin: '' });
const DOTS = '••••••••••'; // stands for the password of a remembered sign-in, which the device itself never has
const keepCred = name => { cred = { ...newCred(), name: name || '', password: name ? DOTS : '', kept: !!name }; };
let auth = 'login', cred = newCred(), welcome = '', needSetup = false, trial = !!DEMO, showPassword = false;
const passwordField = (id, label, auto) => {
  const input = h('input', { id, type: showPassword ? 'text' : 'password', autocomplete: auto, autocapitalize: 'none', spellcheck: 'false', required: true, maxlength: 200, minlength: auto === 'new-password' ? 8 : null, value: cred.password, oninput: e => { cred.password = e.target.value; cred.kept = false; show.hidden = false; } });
  input.addEventListener('beforeinput', () => { if (cred.kept) { forget(); input.value = ''; } });
  const forget = () => { cred.kept = false; cred.password = ''; show.hidden = false; };
  const show = h('label.show', { for: 'show', hidden: cred.kept }, h('input', { type: 'checkbox', id: 'show', checked: showPassword, onchange: e => { showPassword = e.target.checked; input.type = showPassword ? 'text' : 'password'; } }), 'Εμφάνιση κωδικού');
  return h('div.pass', null, h('label.f', { for: id }, label, input), show);
};
// 4 numbers, for a forgotten password; hidden: when it is used, not when it is chosen
const pinField = (o, id, label, hidden) => h('label.f', { for: id }, label, h('input.pin', { id, type: hidden ? 'password' : 'text', inputmode: 'numeric', autocomplete: 'off', required: true, minlength: 4, maxlength: 4, pattern: '[0-9]{4}', title: '4 αριθμοί', value: o.pin, oninput: e => { o.pin = e.target.value; } }));
const pinHelp = () => h('p.soft', null, 'Με αυτό βάζεις μόνος σου νέο κωδικό, αν τον ξεχάσεις. Μην το πεις σε κανέναν.');
const submit = work => async e => {
  e.preventDefault(); if (sending) return;
  sending = true; note = welcome = '';
  const b = e.target.querySelector('.main'); b.disabled = true;
  try { await work(); } catch (x) { note = x.message; }
  sending = false; render();
};
const enter = async () => { cred = newCred(); showPassword = false; await start(); };
const turn = to => { auth = to; note = welcome = ''; cred.password = ''; cred.pin = ''; if (cred.kept) cred = { ...newCred(), name: to === 'forgot' ? cred.name : '' }; render(); };

function loginView() {
  const isNew = auth === 'signup', forgot = auth === 'forgot';
  const name = h('input', { id: 'name', autocomplete: 'username', autocapitalize: 'words', spellcheck: 'false', required: true, maxlength: 60, value: cred.name, oninput: e => { cred.name = e.target.value; if (cred.kept) { const x = document.getElementById('pass'); x.value = ''; x.dispatchEvent(new Event('input')); } } });
  const own = isNew && h('fieldset.own', { hidden: needSetup || cred.role === 'engineer', disabled: needSetup || cred.role === 'engineer' }, pinField(cred, 'new-pin', 'Διάλεξε PIN (4 αριθμοί)'), pinHelp());
  return h('main', null, h('div.narrow', null, h('h1', null, isNew ? 'Νέος χρήστης' : forgot ? 'Νέος κωδικός' : 'SABO Panel Reports System'),
    welcome && h('div.card', { role: 'status' }, h('p', null, welcome)),
    isNew ? h('form.card', { onsubmit: submit(async () => {
      const { phoneOpen, kept, pin, ...rest } = cred, data = needSetup || rest.role === 'engineer' ? rest : { ...rest, pin }, r = await api('signup', data);
      if (r.pending) { welcome = `Το προφίλ σου είναι έτοιμο, ${cred.name}. Μόλις το εγκρίνει ο μελετητής, μπες με το ονοματεπώνυμο και τον κωδικό σου.`; auth = 'login'; cred = { ...newCred(), name: cred.name }; } else await enter();
    }) }, !needSetup && h('fieldset', null, h('legend', null, 'Είμαι'), h('div.opts.roles', null, Object.entries(ROLES).map(([v, t]) =>
      h('label', null, h('input', { type: 'radio', name: 'role', id: 'role-' + v, value: v, required: true, checked: cred.role === v, onchange: () => { cred.role = v; own.hidden = own.disabled = v === 'engineer'; } }), v === 'quality' ? h('span', null, 'Μηχανικός Ελέγχου', h('br'), 'Ποιότητας') : t)))), h('label.f', { for: 'name' }, 'Ονοματεπώνυμο', name), passwordField('new-pass', 'Διάλεξε κωδικό (τουλάχιστον 8 χαρακτήρες)', 'new-password'), own,
      h('details.more', { open: cred.phoneOpen, ontoggle: e => { cred.phoneOpen = e.target.open; } }, h('summary', null, 'Προσθήκη αριθμού τηλεφώνου'),
        h('label.f', { for: 'new-phone' }, 'Κινητό τηλέφωνο (προαιρετικά)', h('input', { id: 'new-phone', type: 'tel', inputmode: 'tel', autocomplete: 'tel', maxlength: 40, placeholder: 'π.χ. 69XXXXXXXX', value: cred.phone, oninput: e => { cred.phone = e.target.value; } })), h('p.soft', null, 'Το βλέπουν όλοι οι χρήστες της εφαρμογής.')),
      needSetup && h('label.f', { for: 'setup' }, 'Κωδικός εγκατάστασης, από το παράθυρο στον υπολογιστή', h('input', { id: 'setup', autocomplete: 'off', required: true, value: cred.setup, oninput: e => { cred.setup = e.target.value; } })),
      note && err(), h('button.main', null, 'Δημιουργία προφίλ'))
      : forgot ? h('form.card', { onsubmit: submit(async () => {
        try { await api('forgot', { name: cred.name, pin: cred.pin, password: cred.password }); } catch (x) { if (x.status === 401) cred.pin = ''; throw x; }
        auth = 'login'; await enter();
      }) }, h('label.f', { for: 'name' }, 'Όνομα χρήστη (ονοματεπώνυμο)', name), pinField(cred, 'pin', 'PIN (4 αριθμοί)', true), passwordField('new-pass', 'Νέος κωδικός (τουλάχιστον 8 χαρακτήρες)', 'new-password'),
        note && err(), h('button.main', null, 'Αλλαγή και σύνδεση'), h('p.soft', null, 'Ξέχασες και το PIN; Ζήτησε προσωρινό κωδικό από τον μελετητή.'))
      : h('form.card', { onsubmit: submit(async () => { try { await api('login', cred.kept ? { name: cred.name, kept: true } : { name: cred.name, password: cred.password }); } catch (x) { if (cred.kept && x.status === 401) { cred.kept = false; cred.password = ''; } throw x; } await enter(); }) },
        h('label.f', { for: 'name' }, 'Όνομα χρήστη (ονοματεπώνυμο)', name), passwordField('pass', 'Κωδικός', 'current-password'), note && err(), h('button.main', null, 'Σύνδεση')),
    h('button.new', { type: 'button', onclick: () => turn(isNew || forgot ? 'login' : 'signup') }, isNew ? 'Έχω ήδη προφίλ' : forgot ? 'Επιστροφή στη σύνδεση' : 'Νέος χρήστης'),
    !isNew && !forgot && h('button.plain', { type: 'button', onclick: () => turn('forgot') }, 'Ξέχασα τον κωδικό'),
    !isNew && !forgot && h('div.soft.purpose', null, h('p', null, 'Σκοπός της εφαρμογής είναι η διευκόλυνση των τεχνικών και μελετητών για την γρηγορότερη και ευκολότερη επίλυση των προβλημάτων.', h('br'), 'Παρακαλώ χρησιμοποιήστε την για κάθε αλλαγή ή πρόβλημα που συναντάτε, όσο μικρό κι αν είναι, ώστε να βρίσκουμε τη λύση μαζί.')),
    trial && !isNew && !forgot && h('div.card', null, h('h2', null, 'Για τη δοκιμή'), h('p.soft', null, 'Μπες κατευθείαν με έτοιμο λογαριασμό. Μη γράψεις εδώ πραγματικό κωδικό σου.'),
      h('div.bar', null, ...(DEMO ? ['g', 'e'] : ['g', 'q', 'e']).map(id => h('button', { type: 'button', onclick: async () => { note = welcome = ''; filter = 'main'; try { if (DEMO) DEMO.enter(id); else await api('trial', { role: { g: 'technician', q: 'quality', e: 'engineer' }[id] }); await enter(); } catch (x) { note = x.message; render(); } } }, { g: 'Ως τεχνικός', q: 'Ως μηχανικός ελέγχου ποιότητας', e: 'Ως μελετητής' }[id])))),
    !installed && /Android|iPhone|iPad/.test(navigator.userAgent) && !DEMO && installHelp()));
}
function chooseView() {
  return h('main', null, h('div.narrow', null, h('h1', null, 'Διάλεξε νέο κωδικό'), h('p', null, `${me.name}, μπήκες με προσωρινό κωδικό. Διάλεξε τώρα τον δικό σου.`),
    h('form.card', { onsubmit: submit(async () => { await api('password', { password: cred.password, ...(me.role !== 'engineer' && { pin: cred.pin }) }); await enter(); }) }, passwordField('new-pass', 'Νέος κωδικός (τουλάχιστον 8 χαρακτήρες)', 'new-password'), me.role !== 'engineer' && [pinField(cred, 'new-pin', 'Νέο PIN (4 αριθμοί)'), pinHelp()], note && err(), h('button.main', null, 'Αποθήκευση'))));
}

function pushNotice() {
  if (DEMO || pushOn) return null;
  if (canPush) return h('div.notice', null, h('span', null, me.role === 'engineer' ? 'Άνοιξε τις ειδοποιήσεις για να μαθαίνεις αμέσως κάθε αλλαγή.' : 'Άνοιξε τις ειδοποιήσεις για να βλέπεις αμέσως την απάντηση.'),
    h('button', { onclick: enablePush }, 'Άνοιγμα ειδοποιήσεων'));
  if (iphone && !installed) return installHelp();
  return null;
}

function binIcon() {
  const icon = h('span.bin', { 'aria-hidden': 'true' });
  icon.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg>';
  return icon;
}
function camIcon() {
  const icon = h('span.bin', { 'aria-hidden': 'true' });
  icon.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.7"/></svg>';
  return icon;
}
function trashButton(r, current) {
  const ask = () => {
    const fail = h('p.err', { role: 'alert' });
    const d = h('dialog.ask', { onclose: () => d.remove(), 'aria-labelledby': 'ask-title' }, h('h2', { id: 'ask-title' }, `Διαγραφή αναφοράς #${r.number};`), h('p', null, h('b', null, panelName(r)), h('br'), h('span.clip', null, r.now)), h('p.soft', null, 'Θα φύγει από την εφαρμογή για όλους.'), fail,
      h('div.bar', null, h('button.bad', { onclick: async e => {
        const btn = e.currentTarget; btn.disabled = true;
        try { await api('reports/' + r.number, {}, 'DELETE'); } catch (x) { if (x.status !== 404) { btn.disabled = false; fail.textContent = x.message; return; } }
        reports = reports.filter(x => x.number !== r.number); delete replies[r.number]; d.close(); if (r.number === current) go(''); else render();
      } }, 'Διαγραφή'), h('button', { autofocus: true, onclick: () => d.close() }, 'Άκυρο')));
    document.body.append(d); d.showModal();
  };
  return h('button.trash', { 'aria-label': `Διαγραφή αναφοράς #${r.number}, ${panelName(r)}`, title: 'Διαγραφή', onclick: ask }, binIcon());
}
function listView(current) {
  const eng = me.role === 'engineer', q = query.toLocaleLowerCase('el');
  const main = r => r.status === 'pending' && (eng || r.by.id === me.id); // the yellow ones, the rest are under all
  const shown = reports.filter(r => (filter === 'all' || main(r)) && [projectName(r), panelName(r), panelName(r).replace(/Τ(?=\d{5}$)/, 'T'), r.tag, r.now, r.was, r.by.name, r.assigned?.name, '#' + r.number].join(' ').toLocaleLowerCase('el').includes(q));
  if (eng && filter === 'main') shown.sort((a, b) => (b.stage === 'stopped') - (a.stage === 'stopped') || b.number - a.number);
  const chip = (id, t) => h('button.chip', { 'aria-pressed': String(filter === id), onclick: () => { filter = id; render(); } }, t);
  const waiting = reports.filter(r => r.status === 'pending').length;
  const grouped = filter === 'all';
  const row = r => h('li', null, h('button.row', { 'aria-current': String(r.number === current), onclick: () => go('r-' + r.number) }, lamp(r.status),
    h('span', null, h('b', null, (grouped ? kindName(r) : panelName(r)) + (r.tag ? '  ' + r.tag : '')), h('span.clip', null, r.now),
      h('small.soft', null, r.stage === 'stopped' && r.status === 'pending' && h('span.urgent', null, 'Σταμάτησε η δουλειά. '), [statusName(r), !grouped && projectName(r), r.by.name, time(r.at), r.status === 'pending' && r.assigned && 'Ανάθεση: ' + r.assigned.name].filter(Boolean).join(', ')), gone(r))), trashButton(r, current));
  return h('section.narrow' + (current ? '.hide' : ''), null, !current && pushNotice(), note && !current && err(),
    h('div.bar', null, chip('main', eng ? `Σε αναμονή (${waiting})` : 'Δικές μου'), chip('all', 'Όλες'),
      h('input', { id: 'q', type: 'search', value: query, placeholder: 'Αναζήτηση', 'aria-label': 'Αναζήτηση', oninput: e => { query = e.target.value; render('q'); } })),
    !grouped ? h('ul.list', null, shown.slice(0, 200).map(row)) : shown.length > 0 && h('div.panels', null, [['rwait', true, 'Σε αναμονή', 'Δεν περιμένει κάτι απάντηση.'], ['rdone', false, 'Ολοκληρώθηκε', 'Εδώ πάνε όσες απαντήθηκαν ή ήταν μόνο για ενημέρωση.']].map(([kind, first, title, none]) =>
      part(kind, first, title, shown.filter(r => (r.status === 'pending') === first), none, list => h('ul.list', null, list.map(row)), { open: list => list.length > 0 && (!!q || list.some(r => r.number === current)), brief: !!q }))),
    !shown.length && h('div.card', null, h('h2', null, q ? 'Δεν βρέθηκε κάτι' : filter === 'main' && (eng || reports.length) ? 'Δεν περιμένει κάτι απάντηση' : 'Δεν υπάρχουν αναφορές ακόμα'),
      h('p.soft', null, q ? 'Δοκίμασε άλλη λέξη.' : eng ? filter === 'main' ? 'Εδώ μένουν τα προβλήματα και οι αλλαγές που θέλουν έγκριση. Οι υπόλοιπες είναι στο «Όλες».' : 'Οι νέες αναφορές των τεχνικών εμφανίζονται εδώ.' : filter === 'main' && reports.length ? !eng ? 'Στο «Όλες» είναι οι υπόλοιπες δικές σου και όσες αφορούν τα έργα σου.' : 'Οι υπόλοιπες αναφορές είναι στο «Όλες».' : 'Πάτησε «Νέα αναφορά» όταν κάτι διαφέρει από το σχέδιο.')),
    !eng && h('button.main.fab', { onclick: () => go('new') }, 'Νέα αναφορά'));
}

const replies = {}; // message being typed, per report
function detailView(r) {
  const item = (t, d) => d ? h('div', null, h('dt', null, t), h('dd', null, d)) : null;
  const comment = h('textarea', { id: 'comment', value: replies[r.number] || '', maxlength: 1000, 'aria-describedby': 'cm', oninput: e => { replies[r.number] = e.target.value; } }), msg = h('p.err', { id: 'cm', role: 'alert' });
  const act = async (path, body, btn) => {
    if (path === 'message' && !comment.value.trim()) { msg.textContent = 'Γράψε ένα μήνυμα.'; comment.focus(); return; }
    if (path === 'reject' && !comment.value.trim()) { msg.textContent = 'Γράψε τι πρέπει να κάνει ο τεχνικός.'; comment.focus(); return; }
    btn.disabled = true;
    try { const n = await api(`reports/${r.number}/${path}`, { ...body, comment: path === 'withdraw' ? '' : comment.value }); delete replies[r.number]; reports = reports.map(x => x.number === n.number ? n : x); note = ''; render(); }
    catch (e) { btn.disabled = false; msg.textContent = e.message; }
  };
  const problem = r.kind === 'problem', eng = me.role === 'engineer', own = r.by.id === me.id, open = r.status === 'pending', approval = asksApproval(r), closed = r.status === 'resolved' || (approval && ['approved', 'rejected'].includes(r.status));
  const step = x => x.status && (x.status === 'pending' ? (approval ? 'Άνοιξε ξανά' : 'Δεν λύθηκε, άνοιξε ξανά') : STATUS[x.status]);
  const talk = ((open && eng) || r.history.length > 0) && h('div.card', null, h('h2', null, approval ? 'Έγκριση αλλαγής' : open || closed ? 'Επίλυση προβλήματος' : 'Ιστορικό'),
    r.history.length > 0 && h('ul.log', null, r.history.map(x => h('li', null, h('small.soft', null, x.name + ', ' + time(x.at)), step(x) && h('b', null, step(x)), x.comment && h('span', null, x.comment)))),
    open && (eng || own) && [h('label.f', { for: 'comment' }, own ? 'Μήνυμα στον μελετητή' : 'Μήνυμα στον τεχνικό', comment), msg,
      h('div.bar', null, !(eng && approval) && h('button.main', { onclick: e => act('message', {}, e.currentTarget) }, 'Αποστολή'), eng && !approval && h('button.good', { onclick: e => act('resolve', {}, e.currentTarget) }, 'Το πρόβλημα λύθηκε'),
        eng && approval && h('button.good', { onclick: e => act('approve', {}, e.currentTarget) }, 'Έγκριση'), eng && approval && h('button.bad', { onclick: e => act('reject', {}, e.currentTarget) }, 'Απόρριψη'))],
    closed && (eng || own) && h('details.more', null, h('summary', null, approval ? 'Χρειάζεται αλλαγή;' : 'Δεν λύθηκε;'), h('label.f', { for: 'comment' }, 'Τι συμβαίνει ακόμα; (προαιρετικά)', comment), msg, h('button', { onclick: e => act('reopen', {}, e.currentTarget) }, 'Άνοιγμα ξανά')));
  const others = leads.filter(u => u.id !== (r.assigned ? r.assigned.id : me.id));
  let assign = null;
  if (me.role === 'engineer' && r.status === 'pending' && others.length) {
    const to = h('select', { id: 'assign-to', required: true }, h('option', { value: '' }, 'Διάλεξε μελετητή'), others.map(u => h('option', { value: u.id }, u.name))), fail = h('p.err', { role: 'alert' });
    assign = h('form.card', { onsubmit: async e => {
      e.preventDefault(); const btn = e.currentTarget.querySelector('button'); btn.disabled = true;
      try {
        const n = await api(`reports/${r.number}/assign`, { to: to.value });
        reports = reports.map(x => x.number === n.number ? n : x); note = ''; render();
      } catch (x) { btn.disabled = false; fail.textContent = x.message; }
    } }, h('label.f', { for: 'assign-to' }, 'Ανάθεση σε άλλον μελετητή', to), fail, h('button', null, 'Αποστολή στον μελετητή'));
  }
  const zoom = i => showPhoto(photo(r, i), `Φωτογραφία ${i}`);
  return h('section.narrow', null, h('div', null, back()),
    h('div.card', null, h('div.head', null, lamp(r.status), h('div', null, h('h1', null, panelName(r)), h('p', null, `${statusName(r)}, αναφορά #${r.number}`))),
      r.stage === 'stopped' && r.status === 'pending' && h('p.urgent', null, asksApproval(r) ? 'Σταμάτησε η δουλειά. Περιμένει έγκριση.' : 'Σταμάτησε η δουλειά. Περιμένει απάντηση.'),
      h('dl', null, item('Έργο', gone(r) ? h('span', null, projectName(r), ' ', gone(r)) : requests.some(q => q.reports.includes(r.number)) ? h('span', null, projectName(r), h('small.gone', null, ' Περιμένει να ανοίξει το έργο')) : projectName(r)), item(leadsLabel(projectOf(r)), leadNames(projectOf(r))), item('Ανατέθηκε σε', r.assigned && `${r.assigned.name}, από ${r.assigned.by}`), item('Υπεύθυνοι τεχνικοί', projectOf(r)?.techs.map(crewName).join(', ')), item('Είδος', kindName(r)), item('Στοιχείο', r.tag),
        !problem && r.was ? h('div.swap', null, item('Στο σχέδιο', r.was), h('i', { 'aria-hidden': 'true' }, '→'), item('Αλλαγή', r.now)) : item(whatName(r), r.now),
        item('Πρόβλημα που υπήρξε', r.reason), item('Περιγραφή αλλαγής', r.why), !problem && r.kind !== 'request' && r.stage && r.stage !== 'stopped' && item('Στάδιο', r.stage === 'done' ? 'Έγινε ήδη' : 'Δεν έχει γίνει ακόμα'), item('Από', `${r.by.name}, ${time(r.at)}`)),
      r.photos > 0 && h('div.photos', null, Array.from({ length: r.photos }, (_, i) => h('button', { onclick: () => zoom(i + 1), 'aria-label': `Άνοιγμα φωτογραφίας ${i + 1}` }, h('img', { src: photo(r, i + 1), alt: '', loading: 'lazy' }))))),
    talk, assign,
    h('div', null, h('div.bar', null, h('button.main', { onclick: () => go('') }, 'Επιστροφή στις αναφορές'),
      own && ['info', 'pending'].includes(r.status) && h('button.bad', { onclick: e => act('withdraw', {}, e.currentTarget) }, 'Απόσυρση αναφοράς')), own && !(talk && (open || closed)) && msg));
}

function formView() {
  const d = draft;
  d.ask = me.role !== 'engineer';
  if (d.kind === 'request') d.kind = 'change'; // an unsent request keeps its text and photos
  if (!KIND[d.kind]) { d.sub = d.kind; d.kind = 'change'; } // kept on the phone from an earlier version
  if (!SUB[d.kind]?.[d.sub]) d.sub = Object.keys(SUB[d.kind] || {})[0] || '';
  if (d.approval !== 'yes') d.approval = 'no';
  if (!REASONS.includes(d.reason)) d.reason = '';
  d.other ??= '';
  const problem = d.kind === 'problem';
  const field = (k, label, props = {}, area) => h('label.f', { for: 'f-' + k }, label, h(area ? 'textarea' : 'input', { id: 'f-' + k, value: d[k], autocomplete: 'off', maxlength: area ? 1000 : 80, oninput: e => { d[k] = e.target.value; keep(); }, ...props }));
  const radio = (k, v, t) => h('label', null, h('input', { type: 'radio', name: k, id: `f-${k}-${v}`, value: v, checked: d[k] === v, onchange: () => { d[k] = v; keep(); if (k === 'kind' || k === 'sub') render(`f-${k}-${v}`); } }), t);
  const add = async e => {
    note = '';
    for (const f of [...e.target.files]) {
      if (d.photos.length >= 10) { note = 'Έως 10 φωτογραφίες.'; break; }
      try { d.photos.push(await shrink(f)); (d.shots ||= [])[d.photos.length - 1] = e.target === cam ? Date.now() : f.lastModified || Date.now(); } catch { note = 'Μια φωτογραφία δεν άνοιξε. Δοκίμασε να τη βγάλεις ξανά.'; }
    }
    keep(true); if (draft === d && location.hash === '#new') render();
  };
  const cam = h('input', { id: 'f-cam', type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: add });
  const pick = h('input', { id: 'f-pick', type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: add });
  const send = async e => {
    e.preventDefault(); if (sending) return;
    sending = true; note = ''; render();
    try {
      const r = await api('reports', { ...d, shots: undefined, shotAt: d.shots?.[0] || 0, ...placeOf(d), stage: !problem && d.approval === 'yes' ? 'stopped' : '', tag: '', was: '', reason: d.reason === 'Άλλο' ? d.other : d.reason, other: undefined, ...(problem && { why: '', reason: '' }) }); // fields hidden for this category are not sent
      await loadLists().catch(() => {});
      reports = [r, ...reports.filter(x => x.number !== r.number)];
      const next = newDraft(); next.pick = d.pick; next.project = d.project; next.panel = d.panel; draft = next; keep(true);
      sending = false; go('r-' + r.number);
    } catch (x) { sending = false; note = x.offline ? 'Δεν υπάρχει σύνδεση. Η αναφορά κρατήθηκε στο κινητό, πάτησε «Αποστολή» όταν έχεις σήμα.' : x.message; render(); }
  };
  const what = field('now', problem ? 'Ποιο είναι το πρόβλημα;' : 'Τι βάζεις ή αλλάζεις', { required: true, class: problem ? null : 'low' }, true);
  return h('section.narrow', null, h('div', null, back()), h('h1', null, 'Νέα αναφορά'), h('form', { onsubmit: send },
    h('fieldset', null, h('legend', null, 'Τι συνέβη;'), h('div.opts', null, ['change', 'problem'].map(v => radio('kind', v, KIND[v])))),
    SUB[d.kind] && h('fieldset', null, h('legend', null, 'Τι είδους αλλαγή;'), h('div.opts', null, Object.entries(SUB[d.kind]).map(([v, t]) => radio('sub', v, t)))),
    placeFields(d, 'f', { freePanel: true, saved: keep }),
    what,
    !problem && field('why', 'Περιγραφή αλλαγής (προαιρετικά)', {}, true),
    h('fieldset', null, h('legend', null, 'Φωτογραφίες'), h('div.shoot', null, h('button', { type: 'button', onclick: () => cam.click() }, 'Βγάλε φωτογραφία'), h('button', { type: 'button', onclick: () => pick.click() }, 'Από τη Συλλογή')), cam, pick,
      d.photos.length > 0 && h('div.photos', null, d.photos.map((src, i) => h('div', null, h('img', { src, alt: `Φωτογραφία ${i + 1}` }), h('button.x', { type: 'button', 'aria-label': `Αφαίρεση φωτογραφίας ${i + 1}`, onclick: () => { d.photos.splice(i, 1); d.shots?.splice(i, 1); keep(true); render(); } }, '×'))))),
    !problem && h('fieldset', null, h('legend', null, 'Ποιο από τα παρακάτω προβλήματα υπήρξε; (προαιρετικά)'), h('div.chips', null, REASONS.map((t, i) =>
      h('button.chip', { type: 'button', id: 'f-reason-' + i, 'aria-pressed': String(d.reason === t), onclick: () => { d.reason = d.reason === t ? '' : t; keep(); render(d.reason === 'Άλλο' ? 'f-other' : 'f-reason-' + i); } }, t))),
      d.reason === 'Άλλο' && field('other', 'Ποιο ήταν το πρόβλημα;', { required: true, maxlength: 100, pattern: '.*\\S.*', title: 'Γράψε το πρόβλημα' }), h('p.soft', null, 'Αν διαλέξεις κάποιο, ο μελετητής θα ασχοληθεί μαζί σου μέχρι να λυθεί.')),
    !problem && h('fieldset', null, h('legend', null, 'Θέλει έγκριση από τον μελετητή;'), h('div.opts', null, radio('approval', 'no', 'Όχι'), radio('approval', 'yes', 'Ναι')), h('p.soft', null, 'Με «Ναι» φαίνεται «Σταμάτησε η δουλειά» μέχρι να απαντήσει.')),
    note && err(), h('button.main', { disabled: sending }, sending ? 'Αποστολή…' : 'Αποστολή στον μελετητή')));
}

// ---------- checklist and missing materials ----------
const MATERIAL = { open: 'Λείπει', replace: 'Αντικατάσταση, για παραγγελία', order: 'Για παραγγελία', ordered: 'Παραγγέλθηκε', arrived: 'Ήρθε' }; // replace, order: only on materials from before, a new one goes straight to ordered
const MLAMP = { open: 'rejected', order: 'pending', ordered: 'pending', replace: 'pending', arrived: 'approved' };
const newId = () => newDraft().clientId;
let tasks = [], materials = [], showDone = false, busy = false, confirmDelete = null;
const newTask = () => ({ id: newId(), panel: '', text: '', to: '' }), newMaterial = () => ({ id: newId(), name: '', qty: '', panel: '' });
let task = newTask(), material = newMaterial();
const answers = {}; // replacement being typed, per material
async function loadLists() { const eng = me.role === 'engineer'; [tasks, materials, projects, techs, leads, chats, requests] = await Promise.all([api('tasks'), api('materials'), api('projects'), api('technicians'), eng ? api('leads') : [], api('chat'), api('requests')]); }
let queue = Promise.resolve(), waiting = 0; // quick taps are sent one after the other, none is dropped
function change(path, body, method, after) {
  busy = true; waiting++; note = '';
  return queue = queue.then(async () => {
    try { await api(path, body, method); after?.(); if (waiting === 1) await loadLists(); }
    catch (e) { note = e.message; await loadLists().catch(() => {}); }
    if (--waiting) return;
    busy = false; render();
  });
}
// ---------- projects ----------
let projects = [], requests = [], leads = [], plan = null, editing = { id: '' };
const newPanel = () => ({ code: '', title: '', order: '' });
const leadNames = p => p?.leads.map(u => u.name).join(', '), leadsLabel = p => p?.leads.length > 1 ? 'Υπεύθυνοι μελετητές' : 'Υπεύθυνος μελετητής';
const newPlan = () => ({ id: newId(), name: '', found: [], leads: [me.id], rows: [newPanel()], open: false });
// one box for each engineer; on: the chosen ones
function leadBoxes(id, all, on, pick) {
  return h('fieldset', null, h('legend', null, 'Υπεύθυνοι μελετητές'), h('p.soft', null, 'Τσέκαρε όσους συμμετέχουν. Όλοι παίρνουν τις ειδοποιήσεις του έργου.'),
    h('div.opts', null, all.map(u => h('label', null, h('input', { type: 'checkbox', id: `${id}-${u.id}`, checked: on.includes(u.id), onchange: e => pick(u.id, e.target.checked) }), h('span', null, u.name)))));
}
// code, name and technical order of a panel
function panelFields(o, id, { required, paste } = {}) {
  const field = (key, label, props) => h('label.f', { for: `${id}-${key}` }, label, h('input', { id: `${id}-${key}`, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', value: o[key], oninput: e => { o[key] = e.target.value; }, ...props }));
  return h('div.trio', null, field('code', 'Κωδικός', { maxlength: 80, required, placeholder: 'ex. K04959-0001', onpaste: paste }),
    field('title', 'Όνομα πίνακα', { maxlength: 60, placeholder: 'ex. 10BLA10' }), field('order', 'Τεχνική εντολή', { maxlength: 7, placeholder: 'ex. T12345', pattern: '[TΤtτ]?\\s?[0-9]{5}', title: 'Τ και 5 ψηφία, π.χ. Τ12345' }));
}
// panels read from an order in PDF. They wait in o.found, each one until its own "save" is pressed. there: the codes the project already has
const sameCode = s => s.toLocaleUpperCase('el').replace(/Κ/g, 'K').replace(/\s/g, '');
function fileBox(o, id, there, save) {
  const read = async files => {
    if (o.reading || !files.length) return;
    o.reading = true; o.fail = ''; render();
    try {
      for (const f of files) {
        if (f.size > 15e6) throw new Error('Το αρχείο είναι πολύ μεγάλο. Έως 15 MB.');
        const url = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error('Το αρχείο δεν διαβάστηκε')); r.readAsDataURL(f); });
        for (const x of await api('projects/read', { file: url.slice(url.indexOf(',') + 1) })) if (!o.found.some(y => sameCode(y.code) === sameCode(x.code))) o.found.push(x);
      }
    } catch (e) { o.fail = e.message; }
    o.reading = false; render();
  };
  const pick = h('input', { id: id + '-file', type: 'file', accept: '.pdf,application/pdf', multiple: true, hidden: true, onchange: e => read([...e.target.files]) }), over = on => e => { e.preventDefault(); zone.classList.toggle('over', on); };
  const zone = h('div.drop', { ondragover: over(true), ondragleave: over(false), ondrop: e => { over(false)(e); read([...e.dataTransfer.files]); } }, pick,
    h('button', { type: 'button', disabled: !!o.reading, onclick: () => pick.click() }, o.reading ? 'Διαβάζεται...' : 'Πίνακες από αρχείο PDF'), h('p.soft', null, 'Διάλεξε την παραγγελία ή ρίξε την εδώ. Τίποτα δεν αποθηκεύεται πριν το πατήσεις.'));
  const wait = o.found.filter(x => !x.saved).length, row = (x, i) => {
    const drop = h('button.plain.bad', { type: 'button', 'aria-label': 'Αφαίρεση: ' + x.code, onclick: () => { o.found.splice(o.found.indexOf(x), 1); render(); } }, 'Αφαίρεση');
    if (x.saved) return h('div.prow.kept', null, h('span', null, '✓ ' + x.code, h('small.soft', null, [x.title, x.order].filter(Boolean).join(' / '))), h('button.plain', { type: 'button', 'aria-label': 'Αλλαγή: ' + x.code, onclick: () => { x.saved = false; render(`${id}-f${i}-code`); } }, 'Αλλαγή'), drop);
    const keep = () => {
      if (![...box.querySelectorAll('input')].every(y => y.reportValidity())) return;
      x.fail = there.concat(o.found.filter(y => y.saved).map(y => y.code)).some(c => sameCode(c) === sameCode(x.code)) ? 'Υπάρχει ήδη πίνακας με αυτόν τον κωδικό' : '';
      if (x.fail) render(); else save(x);
    };
    const box = h('div.prow', { onkeydown: e => { if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); keep(); } } }, h('b', null, x.about || x.code), there.some(c => sameCode(c) === sameCode(x.code)) && h('p.soft', null, 'Υπάρχει ήδη στο έργο.'),
      panelFields(x, `${id}-f${i}`, { required: true }), x.fail && h('p.err', { role: 'alert' }, x.fail), h('div.bar', null, h('button.good', { type: 'button', 'aria-label': 'Αποθήκευση: ' + x.code, onclick: keep }, 'Αποθήκευση'), drop));
    return box;
  };
  return h('div.found', null, zone, o.fail && h('p.err', { role: 'alert' }, o.fail),
    wait > 0 && h('p', { role: 'status' }, h('b', null, wait === 1 ? '1 πίνακας περιμένει' : wait + ' πίνακες περιμένουν'), '. Πάτησε «Αποθήκευση» σε όσους θέλεις.'), o.found.map(row));
}
// several panels pasted at once, one on each line, also straight from Excel
const pastedPanels = text => text.split(/\r?\n/).filter(x => x.trim()).map(line => {
  const c = line.includes('\t') ? line.split('\t').map(x => x.trim()) : (/^\s*(\S+)(?:\s+(.*?))??(?:\s+([TΤtτ]?\d{5}))?\s*$/.exec(line) || []).slice(1);
  return { code: c[0] || '', title: c[1] || '', order: c[2] || '' };
});
const running = () => projects.filter(p => !p.done);
const projectOf = x => projects.find(p => p.id === x.projectId);
const projectName = x => projectOf(x)?.name || x.project || '';
const panelInfo = x => x.projectId && projects.find(p => p.id === x.projectId)?.details?.find(y => y.code === x.panel);
const shortPanel = x => { const d = panelInfo(x); return d?.title ? `${x.panel} (${d.title})` : x.panel; }; // K04813-0001 (10BJH81)
const panelName = x => [shortPanel(x), panelInfo(x)?.order].filter(Boolean).join(' / ');
const gone = x => projectOf(x)?.deleted && h('small.gone', null, 'Διαγραμμένο έργο'); // a quiet note on what is left of a deleted project
const whereText = x => [projectName(x), panelName(x)].filter(Boolean).join(', ');
const pickOf = o => { // o.ask: a technician's report, where a project that is not listed becomes a request to open it
  if (!running().length && !o.ask) return 'other';
  const v = o.pick ?? (o.project || o.panel ? 'other' : '');
  return v === 'other' || running().some(p => p.id === v) ? v : '';
};
function placeOf(o) {
  const v = pickOf(o), p = running().find(x => x.id === v), panel = o.panel || '';
  if (p) return { projectId: p.id, project: p.name, panel: p.panels.length && !p.panels.includes(panel) ? '' : panel };
  return v === 'other' ? { projectId: '', project: o.project || '', panel } : { projectId: '', project: '', panel: '' };
}
// project and panel: chosen from the running projects, or typed when it is not listed
function placeFields(o, id, { optional, freePanel, saved = () => {} } = {}) {
  const v = pickOf(o), p = running().find(x => x.id === v), some = running().length > 0 || o.ask;
  const list = (sid, label, options, value, required, pick) => {
    const el = h('select', { id: sid, required, disabled: !pick, onchange: e => pick(e.target.value) }, options.map(([k, t]) => h('option', { value: k }, t)));
    el.value = value; return h('label.f', { for: sid }, label, el);
  };
  const text = (key, label, props) => entry(o, key, `${id}-${key}`, label, { maxlength: 80, oninput: e => { o[key] = e.target.value; saved(); }, ...props });
  return h('div.two', null,
    some && list(id + '-work', 'Έργο', [['', optional ? 'Γενικά, χωρίς έργο' : 'Διάλεξε έργο'], ...running().map(x => [x.id, x.name]), ['other', o.ask ? 'Δεν υπάρχει το έργο μου' : 'Άλλο, δεν είναι στη λίστα']], v, !optional, k => { o.pick = k; o.panel = o.project = ''; saved(); render(id + '-work'); }),
    v === 'other' && text('project', some ? 'Όνομα έργου' : 'Έργο', { required: !!o.ask, placeholder: o.ask ? 'ex. K04959' : null }),
    some && !v && list(id + '-panel', 'Πίνακας', [['', 'Διάλεξε πρώτα έργο']], ''), // in its place from the start
    p?.panels.length > 0 && list(id + '-panel', 'Πίνακας', [['', optional ? 'Όλο το έργο' : 'Διάλεξε πίνακα'], ...p.panels.map(x => [x, panelName({ projectId: p.id, panel: x })])], placeOf(o).panel, !optional, k => { o.panel = k; saved(); }),
    (v === 'other' || (p && !p.panels.length)) && text('panel', 'Πίνακας', { required: p ? !optional : freePanel, placeholder: 'ex. K04959-0001 (10BLA10)' }),
    o.ask && !running().length && !v && h('p.soft.all', null, 'Δεν τρέχει κάποιο έργο αυτή τη στιγμή.'),
    o.ask && v === 'other' && h('p.soft.all', null, 'Μαζί με την αναφορά στέλνεται αίτημα στους μελετητές να ανοίξουν το έργο.'));
}

// projects that technicians asked for, on top of the projects
function openRequest(q) {
  const typed = plan.request ? [] : plan.rows.filter(x => x.code || x.title || x.order), has = c => typed.some(x => sameCode(x.code) === sameCode(c)); // what was being typed is not lost
  const asked = q.panels.map(x => { const [, code, title] = x.match(/^(.*?)\s*\(([^()]*)\)\s*$/) || [0, x, '']; return { ...newPanel(), code: code || x, title }; });
  Object.assign(plan, { name: q.name, request: q.id, open: true, rows: [...typed, ...asked.filter(x => !has(x.code))] });
  render('pr-name'); document.getElementById('pr-name')?.scrollIntoView({ block: 'center' });
}
function requestCards(eng) {
  return requests.length > 0 && h('div.card', null, h('h2', null, `${eng ? 'Αιτήματα για νέο έργο' : 'Τα αιτήματά μου για νέο έργο'} (${requests.length})`), h('ul.lines.asks', null, requests.map(q => h('li.pline', null,
    h('span', null, h('b', null, q.name), h('small.soft', null, eng ? `Πίνακας: ${q.panels.join(', ')}` : 'Περιμένει να το ανοίξει μελετητής'), h('small.soft', null, (eng ? 'Από ' + q.from.map(crewName).join(', ') + ', ' : '') + time(q.at))),
    h('div.bar', null, eng && h('button.main', { onclick: () => openRequest(q) }, 'Άνοιγμα έργου'), q.reports.filter(n => reports.some(x => x.number === n)).slice(-1).map(n => h('button', { onclick: () => go('r-' + n) }, 'Αναφορά')), remove('requests/' + q.id, 'αίτημα ' + q.name))))));
}
let allProjects = false; // engineers start with their own projects
function projectsView() {
  plan ||= newPlan();
  const eng = me.role === 'engineer', kept = projects.filter(p => !p.deleted), own = kept.filter(p => p.leads.some(u => u.id === me.id)), mine = eng && !allProjects, list = mine ? own : kept;
  const shown = list.filter(p => showDone || !p.done), done = list.filter(p => p.done).length;
  const chip = (all, text, of) => h('button.chip', { 'aria-pressed': String(allProjects === all), onclick: () => { allProjects = all; render(); } }, `${text} (${of.filter(p => !p.done).length})`);
  return h('section.narrow', null, h('h1', null, 'Έργα που τρέχουν'), note && err(), requestCards(eng),
    eng && h('div.bar', null, chip(false, 'Έργα μου', own), chip(true, 'Συνολικά Έργα', kept)),
    eng && h('details.card', { open: plan.open || !kept.length, ontoggle: e => { plan.open = e.target.open; } }, h('summary', null, 'Νέο έργο'),
      h('form', { onsubmit: e => { e.preventDefault(); const left = plan.found.filter(x => !x.saved).length; if (left) askLeft(left, makeProject); else makeProject(); } },
        entry(plan, 'name', 'pr-name', 'Όνομα έργου', { required: true, maxlength: 80 }), leadBoxes('pr-lead', leads, plan.leads, (id, yes) => { plan.leads = yes ? [...plan.leads, id] : plan.leads.filter(x => x !== id); }),
        h('fieldset', null, h('legend', null, 'Πίνακες'), plan.rows.map((o, i) => h('div.prow', null, panelFields(o, 'pr-' + i, { paste: e => {
          const text = e.clipboardData.getData('text'); if (!/[\t\n]/.test(text.trim())) return;
          e.preventDefault(); plan.rows.splice(i, 1, ...pastedPanels(text)); render();
        } }), plan.rows.length > 1 && h('button.plain.bad', { type: 'button', 'aria-label': 'Αφαίρεση πίνακα ' + (o.code || i + 1), onclick: () => { plan.rows.splice(i, 1); render(); } }, 'Αφαίρεση'))),
          h('button', { type: 'button', onclick: () => { plan.rows.push(newPanel()); render(`pr-${plan.rows.length - 1}-code`); } }, 'Προσθήκη κι άλλου πίνακα'),
          h('p.soft', null, 'Μπορείς να επικολλήσεις πολλούς μαζί από Excel, στο πεδίο «Κωδικός».'),
          fileBox(plan, 'pr', plan.rows.map(x => x.code).filter(Boolean), x => { x.saved = true; render(); })), h('button.main', null, 'Δημιουργία έργου'))),
    h('ul.list', null, shown.map(p => h('li', null, h('button.row', { onclick: () => go('p-' + p.id) }, h('span', null, h('b', null, p.name), h('span', null, leadsLabel(p) + ': ' + leadNames(p)),
      h('small.soft', null, [p.done && 'Ολοκληρώθηκε', p.panels.length === 1 ? '1 πίνακας' : `${p.panels.length} πίνακες`, p.techs.length ? 'Τεχνικοί: ' + p.techs.map(crewName).join(', ') : 'Κανένας τεχνικός ακόμα'].filter(Boolean).join('. '))))))),
    !shown.length && h('div.card', null, h('h2', null, mine ? 'Δεν έχεις έργο που τρέχει' : 'Δεν τρέχει κάποιο έργο'), h('p.soft', null, mine && kept.length ? 'Εδώ εμφανίζονται τα έργα που συμμετέχεις. Όλα του τμήματος είναι στα «Συνολικά Έργα».' : eng ? 'Φτιάξε το πρώτο έργο πιο πάνω.' : 'Τα έργα που ανοίγει ο μελετητής εμφανίζονται εδώ.')),
    done > 0 && h('button', { onclick: () => { showDone = !showDone; render(); } }, showDone ? 'Απόκρυψη ολοκληρωμένων' : `Εμφάνιση ολοκληρωμένων (${done})`));
}

const makeProject = () => change('projects', { id: plan.id, request: plan.request, name: plan.name, leadIds: plan.leads, panels: [...plan.rows, ...plan.found.filter(x => x.saved)] }, 'POST', () => { if (!plan.leads.includes(me.id)) allProjects = true; plan = newPlan(); });
function askLeft(n, then) { // panels from the file that were not saved
  const d = h('dialog.ask', { onclose: () => d.remove(), 'aria-labelledby': 'ask-title' }, h('h2', { id: 'ask-title' }, 'Είσαι σίγουρος;'),
    h('p', null, n === 1 ? '1 πίνακας από το αρχείο δεν έχει αποθηκευτεί και δεν θα μπει στο έργο.' : n + ' πίνακες από το αρχείο δεν έχουν αποθηκευτεί και δεν θα μπουν στο έργο.'),
    h('div.bar', null, h('button.good', { onclick: () => { d.close(); then(); } }, 'Δημιουργία χωρίς αυτούς'), h('button', { autofocus: true, onclick: () => d.close() }, 'Άκυρο')));
  document.body.append(d); d.showModal();
}
function askFinish(p, path) {
  const d = h('dialog.ask', { onclose: () => d.remove(), 'aria-labelledby': 'ask-title' }, h('h2', { id: 'ask-title' }, 'Είσαι σίγουρος;'),
    h('p', null, 'Θα ολοκληρωθεί το έργο ', h('b', null, p.name), '.'), h('p.soft', null, 'Δεν θα εμφανίζεται πια σε νέες αναφορές, εργασίες και υλικά. Μπορείς να το ανοίξεις ξανά με το «Τρέχει ξανά».'),
    h('div.bar', null, h('button.good', { onclick: () => { d.close(); change(path, { done: true }); } }, 'Ναι, ολοκλήρωση'), h('button', { autofocus: true, onclick: () => d.close() }, 'Άκυρο')));
  document.body.append(d); d.showModal();
}
function askDelete(p, path) {
  const used = [...reports, ...tasks, ...materials].some(x => x.projectId === p.id);
  const d = h('dialog.ask', { onclose: () => d.remove(), 'aria-labelledby': 'ask-title' }, h('h2', { id: 'ask-title' }, 'Είσαι σίγουρος;'),
    h('p', null, 'Θα διαγραφεί το έργο ', h('b', null, p.name), '.'),
    h('p.soft', null, (used ? 'Οι αναφορές, οι εργασίες και τα υλικά του μένουν, με τη σημείωση «Διαγραμμένο έργο». ' : '') + 'Δεν θα μπορείς να το ανοίξεις ξανά.'),
    h('div.bar', null, h('button.bad', { onclick: () => { d.close(); change(path, {}, 'DELETE', () => go('projects')); } }, 'Ναι, διαγραφή'), h('button', { autofocus: true, onclick: () => d.close() }, 'Άκυρο')));
  document.body.append(d); d.showModal();
}
function projectView(p) {
  const eng = me.role === 'engineer', path = 'projects/' + p.id;
  if (editing.id !== p.id) editing = { id: p.id, name: p.name, add: newPanel(), found: [], panel: null }; // panel: the one being changed, was: its code until now
  const cross = (label, body) => eng && h('button.plain.bad', { 'aria-label': 'Αφαίρεση: ' + label, onclick: () => change(path, body) }, 'Αφαίρεση');
  return h('section.narrow', null, h('div', null, h('button.plain', { onclick: () => go('projects') }, '‹ Έργα')), h('h1', null, p.name), p.done && h('p.soft', null, 'Ολοκληρώθηκε ' + time(p.done)), note && err(),
    eng && h('form.card', { onsubmit: e => { e.preventDefault(); change(path, { name: editing.name }); } }, entry(editing, 'name', 'pe-name', 'Όνομα έργου', { required: true, maxlength: 80 }), h('div.bar', null, h('button', null, 'Αποθήκευση ονόματος'),
      h('button.plain.bad', { type: 'button', onclick: () => askDelete(p, path) }, 'Διαγραφή'), h('button.end' + (p.done ? '' : '.good'), { type: 'button', onclick: () => p.done ? change(path, { done: false }) : askFinish(p, path) }, p.done ? 'Τρέχει ξανά' : 'Ολοκλήρωση έργου'))),
    h('div.card', null, h('h2', null, 'Υπεύθυνοι'),
      eng ? leadBoxes('pe-lead', [...leads, ...p.leads.filter(u => !leads.some(l => l.id === u.id))], p.leads.map(u => u.id), (id, yes) => change(path, yes ? { addLead: id } : { removeLead: id })) : h('dl', null, h('div', null, h('dt', null, leadsLabel(p)), h('dd', null, leadNames(p)))),
      h('div', null, h('b', null, 'Υπεύθυνοι τεχνικοί'), p.techs.length ? h('ul.lines', null, p.techs.map(t => h('li', null, h('span', null, crewName(t), h('small.soft', null, ' από ' + time(t.at))), cross(t.name, { removeTech: t.id })))) : null,
        h('p.soft', null, 'Κάθε τεχνικός μπαίνει εδώ αυτόματα μόλις κάνει κάτι στο έργο.'))),
    h('div.card', null, h('h2', null, `Πίνακες (${p.panels.length})`), p.panels.length > 0 && h('ul.lines', null, p.panels.map((x, i) => {
      const d = p.details?.find(y => y.code === x), open = eng && editing.panel?.was === x;
      return h('li.pline', null, h('span', null, x, h('small.soft', null, [d?.title, d?.order].filter(Boolean).join(' / ') || (eng ? 'Χωρίς όνομα και τεχνική εντολή' : ''))),
        eng && h('button.plain', { 'aria-expanded': String(open), 'aria-label': 'Αλλαγή: ' + x, onclick: () => { editing.panel = open ? null : { was: x, code: x, title: d?.title || '', order: d?.order || '' }; render(open ? null : `ps-${i}-code`); } }, 'Αλλαγή'), cross(x, { removePanel: x }),
        open && h('form.prow', { onsubmit: e => { e.preventDefault(); change(path, { setPanel: editing.panel }, 'POST', () => { editing.panel = null; }); } }, panelFields(editing.panel, 'ps-' + i, { required: true }), h('p.soft', null, 'Ο νέος κωδικός μπαίνει και στις αναφορές, τις εργασίες και τα υλικά του πίνακα.'), h('button.main', null, 'Αποθήκευση')));
    })),
      eng && h('form.prow', { onsubmit: e => { e.preventDefault(); change(path, { addPanel: editing.add }, 'POST', () => { editing.add = newPanel(); }).then(() => document.getElementById('pe-add-code')?.focus()); } }, h('b', null, 'Νέος πίνακας'), panelFields(editing.add, 'pe-add', { required: true }), h('button.main', null, 'Προσθήκη')),
      eng && fileBox(editing, 'pe', p.panels, x => change(path, { addPanel: { code: x.code, title: x.title, order: x.order } }, 'POST', () => { editing.found = editing.found.filter(y => y !== x); }).then(() => { if (note && editing.found.includes(x)) { x.fail = note; note = ''; render(); } }))));
}

const entry = (obj, key, id, label, props) => h('label.f', { for: id }, label, h('input', { id, value: obj[key], autocomplete: 'off', oninput: e => { obj[key] = e.target.value; }, ...props }));
const remove = (path, label) => h('button.plain.bad', { type: 'button', onclick: () => {
  if (confirmDelete !== path) { confirmDelete = path; return render(); }
  confirmDelete = null; change(path, {}, 'DELETE');
}, 'aria-label': (confirmDelete === path ? 'Σίγουρα διαγραφή: ' : 'Διαγραφή: ') + label }, confirmDelete === path ? 'Σίγουρα;' : 'Διαγραφή');

const crewName = t => t.name + (techs.find(u => u.id === t.id)?.role === 'quality' ? ' (Έλεγχος Ποιότητας)' : '');
let techs = [], moving = {}; // moving: the technician chosen for a task, by task id
function techSelect(id, value, first, skip, pick) {
  const el = h('select', { id, required: !first, 'aria-label': first ? null : 'Τεχνικός', onchange: e => pick(e.target.value) }, h('option', { value: '' }, first || 'Διάλεξε τεχνικό'), techs.filter(u => u.id !== skip).map(u => h('option', { value: u.id }, crewName(u))));
  el.value = techs.some(u => u.id === value && u.id !== skip) ? value : ''; return el;
}
// reports, tasks and materials: two lists, waiting and finished, each with its projects and their panels
const turned = new Set(); // lists that are not as they start, see fold()
const NO_WORK = 'Γενικά, χωρίς έργο', workOf = x => projectName(x) || NO_WORK, panelOf = x => shortPanel(x) || 'Χωρίς πίνακα';
// first: open at the start; o.open: lists to show open anyway, for a search or the report being read; o.brief: do not remember it. What is closed is filled in when it opens.
const fold = (cls, key, first, o, list, head, fill) => {
  const open = first !== turned.has(key) || !!o.open?.(list), inside = () => fill().filter(Boolean);
  const d = h('details' + cls, { open, ontoggle: () => { if (!o.brief) turned[d.open === first ? 'delete' : 'add'](key); if (d.open && d.children.length === 1) d.append(...inside()); } }, h('summary', null, head), ...(open ? inside() : []));
  return d;
};
const split = (list, name) => { const by = new Map(); for (const x of list) by.set(name(x), [...(by.get(name(x)) || []), x]); return [...by].sort(([a], [b]) => (b === NO_WORK) - (a === NO_WORK) || a.localeCompare(b, 'el', { numeric: true })); };
const part = (kind, first, title, list, none, body, o = {}) => fold('.panel', kind, first, o, list, h('span', null, h('b', null, `${title} (${list.length})`)), () => [
  ...split(list, workOf).map(([work, all]) => fold('.sub', JSON.stringify([kind, work]), true, o, all, [`${work} (${all.length})`, all.every(gone) && gone(all[0])], () =>
    all.some(x => x.panel) ? split(all, panelOf).map(([panel, some]) => fold('.sub.deep', JSON.stringify([kind, work, panel]), false, o, some, `${panel} (${some.length})`, () => [body(some)])) : [body(all)])),
  !list.length && h('p.soft.none', null, none)]);
const adder = (key, title, form) => fold('.panel', key, false, {}, null, h('span', null, h('b', null, title)), () => [form()]); // the form for a new one, closed until it is needed
const unfold = (kind, x) => { turned.delete(kind); turned.delete(JSON.stringify([kind, workOf(x)])); turned.add(JSON.stringify([kind, workOf(x), panelOf(x)])); }; // shows where a new one went
function tasksView() {
  const eng = me.role === 'engineer', left = tasks.filter(t => !t.done), past = tasks.filter(t => t.done).sort((a, b) => b.done.at - a.done.at); // the others get only what they ticked in the last minutes
  const who = t => t.done ? 'Έγινε. Αν πατήθηκε κατά λάθος, ξετίκαρέ το.' : [t.to ? (t.to.id !== me.id && 'Ανάθεση: ' + t.to.name) : eng && 'Δεν έχει ανατεθεί', t.byId !== me.id && t.by && 'Από ' + t.by].filter(Boolean).join('. ');
  const step = s => ({ add: 'Την έβαλε: ' + s.name, assign: (s.from ? `Μετάθεση από ${s.from} σε ${s.to}` : 'Ανάθεση σε ' + s.to) + ', από ' + s.name, done: 'Έγινε από: ' + s.name, undo: 'Αναίρεση από: ' + s.name })[s.what] + ', ' + time(s.at);
  const item = t => {
    const path = 'tasks/' + t.id, sure = confirmDelete === path, verb = t.to ? 'Μετάθεση' : 'Ανάθεση', open = t.id in moving;
    return h('li', null,
      h('label', null, h('input', { type: 'checkbox', id: 't-' + t.id, checked: !!t.done, onchange: e => change(path + '/done', { done: e.target.checked }) }),
        h('span', null, h('span' + (t.done ? '.done' : ''), null, t.text), who(t) && h('small.soft', null, who(t)), gone(t))),
      !t.done && h('button.move', { type: 'button', id: 'mv-' + t.id, 'aria-expanded': String(open), 'aria-label': `${verb} σε ${t.to ? 'άλλον ' : ''}τεχνικό: ${t.text}`, onclick: () => { if (open) delete moving[t.id]; else moving[t.id] = ''; render(open ? 'mv-' + t.id : 'to-' + t.id); } },
        verb, h('span.wide', null, t.to ? ' σε άλλον τεχνικό' : ' σε τεχνικό')),
      !t.done && (eng || t.byId === me.id) && h('button.trash' + (sure ? '.sure' : ''), { type: 'button', title: 'Διαγραφή', 'aria-label': (sure ? 'Σίγουρα διαγραφή: ' : 'Διαγραφή: ') + t.text, onclick: () => {
        if (!sure) { confirmDelete = path; return render(); }
        confirmDelete = null; change(path, {}, 'DELETE');
      } }, sure ? 'Σίγουρα;' : binIcon()),
      !t.done && open && h('form.bar', { onsubmit: e => { e.preventDefault(); change(path + '/assign', { to: moving[t.id] }, 'POST', () => { delete moving[t.id]; }); } },
        techSelect('to-' + t.id, moving[t.id], '', t.to?.id, v => { moving[t.id] = v; }), h('button.main', null, verb)));
  };
  const log = t => h('li', null, h('b', null, t.text), h('span', null, `Έγινε από: ${t.done.name}, ${time(t.done.at)}`), gone(t),
    (t.history || [{ what: 'add', name: t.by, at: t.at }]).slice(0, t.history?.at(-1).what === 'done' ? -1 : undefined).map(s => h('small.soft', null, step(s))),
    h('div', null, h('button.plain', { 'aria-label': 'Δεν έγινε: ' + t.text, onclick: () => change(`tasks/${t.id}/done`, { done: false }) }, 'Δεν έγινε, επιστροφή στη λίστα')));
  return h('section.narrow', null, h('h1', null, 'Εργασίες'), note && err(),
    adder('new-task', 'Νέα εργασία', () => h('form.card', { onsubmit: e => { e.preventDefault(); change('tasks', { ...task, ...placeOf(task) }, 'POST', () => { unfold('left', placeOf(task)); task = { ...task, id: newId(), text: '', to: '' }; }).then(() => document.getElementById('t-text')?.focus()); } },
      entry(task, 'text', 't-text', 'Τι πρέπει να γίνει', { required: true, maxlength: 300 }), placeFields(task, 't', { optional: true }),
      h('label.f', { for: 't-to' }, 'Ανάθεση σε τεχνικό', techSelect('t-to', task.to, me.role !== 'engineer' ? 'Σε εμένα' : 'Χωρίς ανάθεση', me.id, v => { task.to = v; })), h('button.main', null, 'Προσθήκη'))),
    tasks.length > 0 && h('div.panels', null, part('left', true, 'Σε αναμονή', left, 'Όλα έγιναν.', list => h('ul.checks', null, list.map(item))),
      part('past', false, 'Ολοκληρώθηκε', past, eng ? 'Όσες εργασίες γίνονται θα μένουν εδώ, με το ποιος τις έκανε και πότε.' : 'Ό,τι τικάρεις μένει εδώ για 10 λεπτά, μήπως πατήθηκε κατά λάθος.', list => eng ? h('ul.log', null, list.map(log)) : h('ul.checks', null, list.map(item)))),
    !tasks.length && h('div.card', null, h('h2', null, 'Δεν υπάρχουν εργασίες ακόμα'), h('p.soft', null, eng ? 'Πάτα πιο πάνω «Νέα εργασία» για να βάλεις την πρώτη.' : 'Εδώ βλέπεις όσες βάζεις εσύ και όσες σου αναθέτουν.')));
}

const swapping = new Set(); // materials whose replacement field is open
const waits = m => m.status !== 'arrived';
function materialsView() {
  const eng = me.role === 'engineer';
  const shown = [...materials].sort((a, b) => b.at - a.at); // newest first; an answer does not move a material inside its list
  const set = (m, status, cls, text) => h('button' + cls, { onclick: () => change(`materials/${m.id}/status`, { status }) }, text);
  const item = m => h('li.card', null,
      h('div.head', null, lamp(MLAMP[m.status]), h('div', null, h('h2', null, (m.qty ? m.qty + ' x ' : '') + m.name), h('p.soft', null, [MATERIAL[m.status], m.by.name, time(m.at)].filter(Boolean).join(', ')), gone(m))),
      m.replacement && h('dl', null, h('div', null, h('dt', null, 'Βάλε στη θέση του'), h('dd', null, h('b', null, m.replacement)))),
      h('div.bar', null, eng && ['open', 'order', 'replace'].includes(m.status) && set(m, 'ordered', '.main', 'Παραγγέλθηκε'), eng && ['order', 'replace', 'ordered'].includes(m.status) && set(m, 'arrived', '.good', 'Ήρθε'),
        eng && m.status !== 'open' && set(m, 'open', '.plain', 'Αλλαγή απάντησης'),
        eng && m.status === 'open' && h('button', { type: 'button', id: 'sw-' + m.id, 'aria-expanded': String(swapping.has(m.id)), onclick: () => { const open = !swapping.has(m.id); swapping[open ? 'add' : 'delete'](m.id); render(open ? 'a-' + m.id : 'sw-' + m.id); } }, 'Εγκεκριμένη αντικατάσταση'),
        (eng || (m.by.id === me.id && m.status === 'open')) && remove('materials/' + m.id, m.name)),
      eng && m.status === 'open' && swapping.has(m.id) &&
        h('form.reply', { onsubmit: e => { e.preventDefault(); change(`materials/${m.id}/status`, { status: 'ordered', replacement: answers[m.id] || '' }, 'POST', () => { delete answers[m.id]; swapping.delete(m.id); }); } },
          entry(answers, m.id, 'a-' + m.id, 'Ποιο υλικό να μπει στη θέση του;', { required: true, maxlength: 200, value: answers[m.id] || '' }), h('button.good', null, 'Παραγγελία')));
  const rows = list => h('ul.list', null, list.map(item));
  return h('section.narrow', null, h('h1', null, 'Υλικά που λείπουν'), note && err(),
    adder('new-material', 'Νέο υλικό που λείπει', () => h('form.card', { onsubmit: e => { e.preventDefault(); change('materials', { ...material, ...placeOf(material) }, 'POST', () => { unfold('wait', placeOf(material)); material = { ...material, id: newId(), name: '', qty: '' }; }); } },
      h('div.what', null, entry(material, 'name', 'm-name', 'Ποιο υλικό λείπει', { required: true, maxlength: 200, placeholder: 'Τύπος ή κωδικός' }),
      entry(material, 'qty', 'm-qty', 'Ποσότητα', { maxlength: 11, inputmode: 'decimal', pattern: '[0-9]{1,7}(,[0-9]{1,3})?', title: 'Μόνο αριθμός, για παράδειγμα 5 ή 2,5', oninput: e => {
        const v = e.target.value.replace(/\./g, ',').replace(/[^\d,]/g, '').replace(/^,+/, '').replace(/(,.*?),/g, '$1'); // letters never get in
        if (v !== e.target.value) e.target.value = v; material.qty = v;
      } })), placeFields(material, 'm'), h('button.main', null, 'Προσθήκη'))),
    shown.length > 0 && h('div.panels', null, part('wait', true, 'Σε αναμονή', shown.filter(waits), 'Δεν περιμένει κάτι.', rows), part('done', false, 'Ολοκληρώθηκε', shown.filter(m => !waits(m)), 'Εδώ πάνε όσα ήρθαν.', rows)),
    !shown.length && h('div.card', null, h('h2', null, eng ? 'Δεν λείπει κάτι' : 'Δεν έχεις βάλει κάτι που λείπει'), h('p.soft', null, 'Όταν λείπει ένα υλικό, πάτα πιο πάνω «Νέο υλικό που λείπει».')));
}

let people = [];
async function loadPeople() { try { people = await api(me.role === 'engineer' ? 'users' : 'colleagues'); } catch (e) { note = e.message; } if (location.hash === '#people') render(); }
let group = ''; // the role chosen at the top of "Atoma", empty = everyone
const inGroup = u => !group || u.role === group;
function groupBar(list) {
  return h('div.bar', { role: 'group', 'aria-label': 'Ποιους θέλεις να δεις' }, [['', 'Όλοι'], ['technician', 'Τεχνικοί'], ['quality', 'Μηχανικοί Ελέγχου Ποιότητας'], ['engineer', 'Μελετητές']].map(([v, t]) =>
    h('button.chip', { 'aria-pressed': String(group === v), onclick: () => { group = v; render(); } }, `${t} (${list.filter(u => !v || u.role === v).length})`)));
}
function colleaguesView() {
  const shown = people.filter(inGroup);
  return h('section.narrow', { 'aria-label': 'Άτομα' }, h('div', null, back()), groupBar(people), note && err(),
    h('ul.list', null, shown.map(u => h('li.card', null, who(u), h('dl', null,
      h('div', null, h('dt', null, 'Ρόλος'), h('dd', null, ROLES[u.role])),
      h('div', null, h('dt', null, 'Κινητό τηλέφωνο'), h('dd', null, u.phone ? h('a.tel', { href: 'tel:' + u.phone.replace(/[^+\d]/g, '') }, u.phone) : 'Δεν έχει προστεθεί')),
      h('div', null, h('dt', null, u.projects?.length > 1 ? 'Έργα' : 'Έργο'), u.projects?.length ? u.projects.map(x => h('dd', null, x)) : h('dd', null, 'Δεν έχει αναλάβει έργο ακόμα')))))),
    !shown.length && h('div.card', null, h('p.soft', null, people.length ? 'Κανείς σε αυτή την κατηγορία ακόμα.' : 'Δεν υπάρχουν άλλα άτομα ακόμα.')));
}
function peopleView() {
  const make = async (path, body, method) => { note = ''; freshCode = null; try { const r = await api(path, body, method); if (r.code) freshCode = r; } catch (e) { note = e.message; } await loadPeople(); };
  const ask = u => h('button.bad', { onclick: () => {
    const fail = h('p.err', { role: 'alert' });
    const d = h('dialog.ask', { onclose: () => d.remove(), 'aria-labelledby': 'ask-title' }, h('h2', { id: 'ask-title' }, 'Σίγουρα;'),
      h('p', null, u.pending ? 'Απορρίπτεις το αίτημα εγγραφής:' : 'Διαγράφεις το προφίλ:', h('br'), h('b', null, u.name), ', ' + as(u.role)),
      h('p.soft', null, (u.pending ? 'Για να μπει, θα πρέπει να κάνει ξανά εγγραφή.' : 'Θα αποσυνδεθεί και δεν θα μπορεί να ξαναμπεί. Οι αναφορές του μένουν.') + ' Δεν αναιρείται.'), fail,
      h('div.bar', null, h('button.bad', { onclick: async e => {
        const btn = e.currentTarget; btn.disabled = true; fail.textContent = '';
        try { await api('users/' + u.id, {}, 'DELETE'); } catch (x) { if (x.status !== 404) { btn.disabled = false; fail.textContent = x.message; return; } }
        note = ''; freshCode = null; d.close(); await loadPeople();
      } }, u.pending ? 'Απόρριψη' : 'Διαγραφή'), h('button', { autofocus: true, onclick: () => d.close() }, 'Άκυρο')));
    document.body.append(d); d.showModal();
  } }, u.pending ? 'Απόρριψη' : 'Αφαίρεση');
  const wait = people.filter(u => u.pending), active = people.filter(u => !u.pending), shown = active.filter(inGroup); // those waiting always show
  return h('section.narrow', null, h('div', null, back()), h('h1', null, 'Άτομα'), groupBar(active), note && err(),
    freshCode && h('div.card', { role: 'status' }, h('p', null, `Προσωρινός κωδικός για ${freshCode.name}`), h('p.code', null, freshCode.code), h('p.soft', null, 'Ισχύει για μία σύνδεση, έως 7 ημέρες. Μετά διαλέγει δικό του κωδικό.')),
    wait.length > 0 && h('h2', null, 'Περιμένουν έγκριση'),
    wait.length > 0 && h('ul.list', null, wait.map(u => h('li.card', null, who(u, h('p.soft', null, 'Ζήτησε να μπει ως ' + as(u.role)), u.phone && h('a.tel', { href: 'tel:' + u.phone.replace(/[^+\d]/g, '') }, u.phone)), h('div.bar', null, [u.role, ...Object.keys(ROLES).filter(x => x !== u.role)].map((role, i) =>
      h('button' + (i ? '' : '.good'), { onclick: () => make(`users/${u.id}/approve`, { role }) }, (i ? 'Ως ' : 'Έγκριση ως ') + as(role))), ask(u))))),
    wait.length > 0 && h('h2', null, 'Χρήστες'),
    !shown.length && h('div.card', null, h('p.soft', null, 'Κανείς σε αυτή την κατηγορία ακόμα.')),
    h('ul.list', null, shown.map(u => h('li.card', null, who(u, h('p.soft', null, `${ROLES[u.role]}, ${!u.active ? 'δεν είναι συνδεδεμένος' : u.alerts ? 'ειδοποιήσεις ανοιχτές' : 'χωρίς ειδοποιήσεις'}`), u.phone && h('a.tel', { href: 'tel:' + u.phone.replace(/[^+\d]/g, '') }, u.phone)),
      h('div.bar', null, u.id !== me.id && h('button', { onclick: () => make(`users/${u.id}/code`, {}) }, 'Ξέχασε τον κωδικό'), u.id !== me.id && ask(u))))));
}

// ---------- chat: engineers with everyone, technicians and quality control only with engineers ----------
let chats = [], conv = null, typed = {}; // conv: the open conversation; typed: unsent text and photos per conversation
const inChat = () => location.hash.startsWith('#c-') && me && !me.choose;
function bubble() {
  const n = chats.reduce((sum, c) => sum + c.unread, 0);
  return h('button.bubble', { 'aria-label': 'Συνομιλίες' + (n ? `, ${n} αδιάβαστα` : ''), onclick: () => go('chat') }, h('span.balloon', { 'aria-hidden': 'true' }), n > 0 && h('span.count', { 'aria-hidden': 'true' }, n > 99 ? '99+' : n));
}
function chatsView() {
  const row = c => h('li', null, h('button.row', { onclick: () => go('c-' + c.id) }, c.id !== 'all' && face(c), h('span.grow', null, h('b', null, c.unread > 0 ? crewName(c) : c.name),
    h('span.clip', null, c.last ? (c.last.by.id === me.id ? 'Εσύ: ' : c.id === 'all' ? c.last.by.name + ': ' : '') + c.last.text : 'Κανένα μήνυμα ακόμα'), c.last && h('small.soft', null, time(c.last.at))), c.unread > 0 && h('span.count', null, c.unread > 99 ? '99+' : c.unread)));
  const eng = me.role === 'engineer', pick = f => chats.filter(c => c.id !== 'all' && f(c)).sort((a, b) => (b.last?.at || 0) - (a.last?.at || 0) || a.name.localeCompare(b.name, 'el'));
  const unread = pick(c => c.unread > 0), read = role => pick(c => !c.unread && c.role === role); // unread ones on top, whoever wrote them
  return h('section.narrow', null, h('div', null, back()), h('h1', null, 'Συνομιλίες'), note && err(),
    eng ? h('ul.list', null, chats.filter(c => c.id === 'all').map(row)) : h('p.soft', null, 'Διάλεξε σε ποιον μελετητή θέλεις να γράψεις.'),
    [['Νέα μηνύματα', unread], ['Μελετητές', read('engineer')], ['Τεχνικοί', read('technician')], ['Μηχανικοί Ελέγχου Ποιότητας', read('quality')]].flatMap(([title, list]) => list.length > 0 && [h('h2', null, title), h('ul.list', null, list.map(row))]));
}
const message = m => h('li' + (m.by.id === me.id ? '.mine' : ''), null, conv.id === 'all' && m.by.id !== me.id && h('b', null, m.by.name), m.photos > 0 && h('div.photos' + (m.photos > 1 ? '' : '.one'), null, Array.from({ length: m.photos }, (_, i) => {
  const src = `api/chat/${conv.id}/${m.n}/${i + 1}`, alt = `Φωτογραφία ${i + 1}, ${m.by.name}`;
  return h('button', { type: 'button', 'aria-label': 'Άνοιγμα: ' + alt, onclick: () => showPhoto(src, alt) }, h('img', { src, alt: '', loading: 'lazy' }));
})), m.text && h('span', null, m.text), h('small', null, time(m.at)));
function chatView(c) {
  if (conv?.id !== c.id) conv = { id: c.id, list: [], loaded: false };
  const mine = conv, draftOf = typed[c.id] ||= { id: newId(), text: '', photos: [] };
  const box = h('textarea', { id: 'say', rows: 1, maxlength: 2000, 'aria-label': 'Μήνυμα', placeholder: 'Μήνυμα', value: draftOf.text, oninput: e => { draftOf.text = e.target.value; },
    onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer:fine)').matches) { e.preventDefault(); e.target.form.requestSubmit(); } } });
  const fail = h('p.err', { id: 'say-err', role: 'alert' });
  const strip = h('div.photos', { id: 'say-photos' }), draw = () => { strip.hidden = !draftOf.photos.length; strip.replaceChildren(...draftOf.photos.map((src, i) => h('div', null, h('img', { src, alt: `Φωτογραφία ${i + 1}` }),
    h('button.x', { type: 'button', 'aria-label': `Αφαίρεση φωτογραφίας ${i + 1}`, onclick: () => { draftOf.photos = draftOf.photos.filter(x => x !== src); draw(); } }, '×')))); };
  draw();
  const add = async e => {
    const input = e.target, btn = document.getElementById('say-send'); fail.textContent = ''; ways.hidden = true; if (btn) btn.disabled = true;
    for (const f of [...input.files]) {
      if (draftOf.photos.length >= 10) { fail.textContent = 'Έως 10 φωτογραφίες.'; break; }
      try { const src = await shrink(f); if (!draftOf.photos.includes(src)) draftOf.photos = [...draftOf.photos, src]; } catch { fail.textContent = 'Μια φωτογραφία δεν άνοιξε. Δοκίμασε άλλη.'; }
    }
    input.value = ''; if (btn) btn.disabled = false; // the same photo can be chosen again
    if (strip.isConnected) draw(); else if (inChat() && conv === mine) render(); // the page was drawn again while the camera was open
  };
  const cam = h('input', { id: 'say-cam', type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: add }), pick = h('input', { id: 'say-pick', type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: add });
  const ways = h('div.ways', { hidden: true }, h('button', { type: 'button', onclick: () => cam.click() }, 'Βγάλε φωτογραφία'), h('button', { type: 'button', onclick: () => pick.click() }, 'Από τη Συλλογή'));
  setTimeout(pull);
  return h('section.narrow.talk', null, h('div', null, h('button.plain', { onclick: () => go('chat') }, '‹ Συνομιλίες')), h('h1', null, crewName(c)),
    h('ul.msgs', { id: 'msgs', 'aria-live': 'polite' }, mine.list.map(message)),
    h('form.say', { onsubmit: async e => {
      e.preventDefault(); const btn = document.getElementById('say-send');
      if (btn.disabled || (!draftOf.text.trim() && !draftOf.photos.length)) return;
      btn.disabled = true; ways.hidden = true; fail.textContent = ''; const { text, photos } = draftOf;
      try {
        await api('chat/' + c.id, { id: draftOf.id, text, photos });
        draftOf.id = newId(); draftOf.text = draftOf.text === text ? '' : draftOf.text; box.value = draftOf.text; draftOf.photos = draftOf.photos.filter(x => !photos.includes(x)); draw();
        await pull(true);
      } catch (x) { fail.textContent = x.message; }
      btn.disabled = false; if (box.isConnected) box.focus();
    } }, fail, strip, ways, cam, pick, h('div.sayrow', null,
      box, h('button.shot', { type: 'button', 'aria-label': 'Φωτογραφία', title: 'Φωτογραφία', onclick: () => { if (matchMedia('(pointer:fine)').matches) pick.click(); else ways.hidden = !ways.hidden; } }, camIcon()), h('button.main', { id: 'say-send' }, 'Αποστολή'))));
}
let pulling = Promise.resolve();
function pull(own) { // fetches only what is new and adds it, so the text being typed is never touched
  return pulling = pulling.then(async () => {
    const c = conv;
    if (!c || !inChat() || document.hidden) return;
    const fresh = await api(`chat/${c.id}?after=${c.list.at(-1)?.n || 0}`);
    const first = !c.loaded; c.loaded = true; c.list.push(...fresh);
    const info = chats.find(x => x.id === c.id); if (info) info.unread = 0;
    const ul = document.getElementById('msgs');
    if (c !== conv || !ul) return;
    const end = document.documentElement, low = end.scrollHeight - scrollY - innerHeight < 160;
    if (first && !c.list.length) ul.replaceChildren(h('li.none', null, 'Κανένα μήνυμα ακόμα'));
    else if (fresh.length) { ul.querySelector('.none')?.remove(); ul.append(...fresh.map(message)); }
    if (first || (fresh.length && (low || own === true))) scrollTo(0, end.scrollHeight);
  }).catch(() => {});
}
setInterval(() => { if (inChat() && conv) pull(); }, 3000);

// ---------- own profile ----------
const newPass = () => ({ open: false, current: '', password: '', show: false, error: '', saved: false });
let pass = newPass();
const newOwn = () => ({ open: false, current: '', pin: '', error: '', saved: false });
let own = newOwn(); // the PIN being typed in the profile
function pinCard() {
  return h('details.card', { open: own.open, ontoggle: e => { own.open = e.target.open; } }, h('summary', null, me.pin ? 'Αλλαγή PIN' : 'Δημιουργία PIN'),
    h('form', { onsubmit: submit(async () => {
      own.error = ''; own.saved = false;
      try { await api('profile/pin', { current: own.current, pin: own.pin }); me.pin = true; own = { ...newOwn(), open: true, saved: true }; } catch (x) { own.error = x.message; }
    }) }, pinField(own, 'own-pin', 'Νέο PIN (4 αριθμοί)'), pinHelp(),
      h('label.f', { for: 'own-current' }, 'Ο κωδικός σου, για επιβεβαίωση', h('input', { id: 'own-current', type: 'password', autocomplete: 'current-password', autocapitalize: 'none', required: true, maxlength: 200, value: own.current, oninput: e => { own.current = e.target.value; } })),
      own.error && h('p.err', { role: 'alert' }, own.error), own.saved && h('p', { role: 'status' }, 'Το PIN αποθηκεύτηκε.'), h('button.main', null, 'Αποθήκευση PIN')));
}
function passwordCard() {
  const field = (key, id, label, props) => h('label.f', { for: id }, label, h('input', { id, type: pass.show ? 'text' : 'password', autocapitalize: 'none', spellcheck: 'false', required: true, maxlength: 200, value: pass[key], oninput: e => { pass[key] = e.target.value; pass.saved = false; }, ...props }));
  return h('details.card', { open: pass.open, ontoggle: e => { pass.open = e.target.open; } }, h('summary', null, 'Αλλαγή κωδικού'),
    h('form', { onsubmit: submit(async () => {
      pass.error = ''; pass.saved = false;
      try { await api('password', { current: pass.current, password: pass.password }); pass = { ...newPass(), open: true, saved: true }; } catch (x) { pass.error = x.message; }
    }) }, field('current', 'pw-current', 'Τωρινός κωδικός', { autocomplete: 'current-password' }), field('password', 'pw-new', 'Νέος κωδικός (τουλάχιστον 8 χαρακτήρες)', { autocomplete: 'new-password', minlength: 8 }),
      h('label.show', { for: 'show' }, h('input', { type: 'checkbox', id: 'show', checked: pass.show, onchange: e => { pass.show = e.target.checked; for (const id of ['pw-current', 'pw-new']) document.getElementById(id).type = pass.show ? 'text' : 'password'; } }), 'Εμφάνιση κωδικών'),
      h('p.soft', null, 'Θα χρειαστεί να ξανασυνδεθείς στις άλλες συσκευές σου. Αν δεν θυμάσαι τον τωρινό κωδικό, ' + (me.role === 'engineer' ? 'ζήτησε προσωρινό από άλλον μελετητή.' : 'πάτησε «Έξοδος» και μετά «Ξέχασα τον κωδικό».')),
      pass.error && h('p.err', { role: 'alert' }, pass.error), pass.saved && h('p', { role: 'status' }, 'Ο κωδικός άλλαξε.'), h('button.main', null, 'Αλλαγή κωδικού')));
}
let faceBusy = false;
async function setFace(file) {
  faceBusy = true; note = ''; render();
  try {
    let photo = '';
    if (file) try { photo = await square(file); } catch { throw new Error('Η φωτογραφία δεν άνοιξε. Δοκίμασε άλλη.'); }
    me.face = (await api('profile/photo', { photo })).face;
  } catch (e) { note = e.message; }
  faceBusy = false; render();
}
function faceCard() {
  const add = e => { const f = e.target.files[0]; if (f) setFace(f); };
  const cam = h('input', { id: 'face-cam', type: 'file', accept: 'image/*', capture: 'user', hidden: true, onchange: add }), pick = h('input', { id: 'face-pick', type: 'file', accept: 'image/*', hidden: true, onchange: add });
  return h('div.card', null, h('div.who', null, face(me, true), h('div', null, h('h2', null, 'Φωτογραφία προφίλ'), h('p.soft', null, 'Τη βλέπουν όλοι οι χρήστες της εφαρμογής.'))), cam, pick,
    h('div.bar', null, h('button', { type: 'button', disabled: faceBusy, onclick: () => cam.click() }, 'Βγάλε φωτογραφία'), h('button', { type: 'button', disabled: faceBusy, onclick: () => pick.click() }, 'Από τη Συλλογή'),
      me.face ? h('button.bad', { type: 'button', disabled: faceBusy, onclick: () => setFace(null) }, 'Αφαίρεση') : null),
    faceBusy && h('p.soft', { role: 'status' }, 'Αποθήκευση...'));
}
let phone = null, phoneSaved = false; // phone: the number being typed, null when untouched
function profileView() {
  return h('section.narrow', null, h('div', null, back()), h('h1', null, 'Το προφίλ μου'), faceCard(),
    h('div.card', null, h('dl', null, h('div', null, h('dt', null, 'Ονοματεπώνυμο'), h('dd', null, me.name)), h('div', null, h('dt', null, 'Ρόλος'), h('dd', null, ROLES[me.role])))),
    h('form.card', { onsubmit: submit(async () => { me.phone = (await api('profile', { phone: phone ?? me.phone })).phone; phone = null; phoneSaved = true; }) },
      h('label.f', { for: 'phone' }, 'Κινητό τηλέφωνο (προαιρετικά)', h('input', { id: 'phone', type: 'tel', inputmode: 'tel', autocomplete: 'tel', maxlength: 40, placeholder: 'π.χ. 69XXXXXXXX', value: phone ?? me.phone ?? '', oninput: e => { phone = e.target.value; phoneSaved = false; } })),
      h('p.soft', null, 'Το βλέπουν όλοι οι χρήστες στα «Άτομα». Άφησέ το κενό για να το σβήσεις.'), note && err(), phoneSaved && h('p', { role: 'status' }, 'Αποθηκεύτηκε.'), h('button.main', null, 'Αποθήκευση')), passwordCard(), me.role !== 'engineer' && pinCard());
}

// The copyright line: the last thing on every page, it does not follow the scrolling.
const legal = () => h('footer', null, '© 2026 Panagiotis Samaras, Power Distribution Department. All rights reserved.');
// signing out leaves nothing half-done behind: no unsent report, task, material, project or message, and no open lists or searches
async function forgetAll() {
  clearTimeout(saving); draft = null; task = newTask(); material = newMaterial(); plan = null; editing = { id: '' }; moving = {}; typed = {}; conv = null;
  for (const k in replies) delete replies[k];
  for (const k in answers) delete answers[k];
  phone = null; phoneSaved = false; pass = newPass(); own = newOwn(); note = welcome = query = ''; filter = 'main'; freshCode = confirmDelete = null;
  allProjects = showDone = false; group = ''; for (const x of [turned, swapping]) x.clear();
  reports = []; tasks = []; materials = []; projects = []; requests = []; leads = []; techs = []; people = []; chats = [];
  try { const s = await store('readwrite'); await new Promise(ok => { const q = s.delete('draft'); q.onsuccess = q.onerror = ok; }); } catch {} // the report kept on the phone, with its photos
}
let lastRoute;
function render(focusId) {
  const route = location.hash.slice(1), caret = focusId && document.getElementById(focusId)?.selectionStart;
  document.body.dataset.view = !me || me.choose ? 'login' : /^(projects|people|p-)/.test(route) ? 'projects' : ['tasks', 'materials'].includes(route) ? route : 'reports'; // the photo behind the page
  if (!me) { app.replaceChildren(loginView(), legal()); return; }
  if (me.choose) { app.replaceChildren(chooseView(), legal()); return; }
  const eng = me.role === 'engineer', num = /^r-(\d+)$/.exec(route)?.[1], r = num && reports.find(x => x.number === +num);
  const project = route.startsWith('p-') && projects.find(p => p.id === route.slice(2) && !p.deleted);
  const talk = route.startsWith('c-') && chats.find(c => c.id === route.slice(2));
  if (!talk) conv = null;
  let body;
  if (talk) body = h('main.chat', null, chatView(talk));
  else if (route === 'chat' || route.startsWith('c-')) body = h('main', null, chatsView());
  else if (route === 'new' && draft) body = h('main', null, formView());
  else if (route === 'tasks') body = h('main', null, tasksView());
  else if (route === 'materials') body = h('main', null, materialsView());
  else if (project) body = h('main', null, projectView(project));
  else if (route === 'projects' || route.startsWith('p-')) body = h('main', null, projectsView());
  else if (route === 'profile') body = h('main', null, profileView());
  else if (route === 'people') body = h('main', null, eng ? peopleView() : colleaguesView());
  else if (r) body = h('main.split', null, listView(r.number), detailView(r));
  else body = h('main', null, listView());
  const tab = (to, text, n) => h('button', { 'aria-current': (to ? route === to || (to === 'projects' && route.startsWith('p-')) : !/^(tasks|materials|people|profile|projects|chat|p-.*|c-.*)$/.test(route)) && 'page', onclick: () => go(to) }, text + (n ? ` (${n})` : ''));
  const nav = h('nav', { 'aria-label': 'Ενότητες' }, tab('', 'Αναφορές'), tab('tasks', 'Εργασίες', tasks.filter(t => !t.done).length), tab('materials', 'Υλικά', materials.filter(waits).length), tab('projects', 'Έργα', me.role === 'engineer' && requests.length));
  app.replaceChildren(h('header', null, h('b', null, h('img', { src: 'app-192.png', alt: '', width: 48, height: 48 }), 'SABO Panel Reports System'), h('button', { onclick: () => go('people') }, 'Άτομα'),
    h('button', { onclick: () => go('profile') }, 'Προφίλ'),
    h('button', { onclick: async () => { try { const out = await api('logout', {}); keepCred(out?.kept); me = null; await forgetAll(); auth = 'login'; history.replaceState(null, '', location.pathname); } catch (e) { note = e.message; } render(); } }, 'Έξοδος')), nav, body, legal(), ...(!talk && route !== 'chat' ? [bubble()] : []));
  if (route !== lastRoute || talk) { scrollTo(0, talk ? document.documentElement.scrollHeight : 0); lastRoute = route; }
  if (focusId) { const el = document.getElementById(focusId); el?.focus(); if (caret != null && el?.type !== 'radio') try { el.setSelectionRange(caret, caret); } catch {} }
}
document.addEventListener('touchstart', () => {}, { passive: true }); // lets iPhones show a button being pressed
addEventListener('hashchange', () => { note = ''; confirmDelete = null; showDone = false; phone = null; phoneSaved = false; pass = newPass(); own = newOwn(); if (location.hash !== '#people') freshCode = null; else if (me) loadPeople(); if (me && location.hash !== '#new') refresh(); render(); });

async function refresh() {
  if (!me || me.choose || document.hidden) return;
  try {
    const was = JSON.stringify([reports, tasks, materials, projects, leads, chats, requests]);
    if (!busy) await loadLists();
    reports = await api('reports');
    if (JSON.stringify([reports, tasks, materials, projects, leads, chats, requests]) === was) return;
    if (inChat() && conv) return; // an open conversation updates itself
    document.querySelector('.bubble')?.replaceWith(bubble());
    if (/^#(tasks|materials|projects|p-)/.test(location.hash) && document.activeElement?.matches('input:not([type=checkbox]),textarea,select')) return; // not while typing
    const typing = document.getElementById('comment')?.value || document.getElementById('assign-to')?.value || ['new', 'people', 'profile'].includes(location.hash.slice(1));
    if (!typing) render(document.activeElement?.id === 'q' ? 'q' : undefined);
  } catch {}
}
async function start() {
  try { me = await api('me'); note = ''; }
  catch (e) { if (e.status !== 401) { app.replaceChildren(h('main', null, h('div.narrow', null, h('h1', null, 'SABO Panel Reports System'), h('p', null, e.message), h('button.main', { onclick: start }, 'Δοκίμασε ξανά'))), legal()); return; } me = null; }
  if (!me) { try { const s = await api('setup'); needSetup = s.setup; if (!DEMO) trial = !!s.trial; if (needSetup) auth = 'signup'; else if (!cred.name && !cred.password) keepCred(s.kept); } catch {} }
  if (me && !DEMO) trial = !!me.trial;
  if (me && !me.choose) { draft ||= await loadDraft(); try { reports = await api('reports'); await loadLists(); } catch (e) { note = e.message; } if (location.hash === '#people') loadPeople(); checkPush().then(() => { if (pushOn && !location.hash) render(); }).catch(() => {}); }
  render();
}
if (!DEMO && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', e => { if (typeof e.data?.go === 'string') { refresh().then(() => go(e.data.go)); } });
}
for (const t of ['dragover', 'drop']) addEventListener(t, e => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); }); // a file dropped beside the box must not replace the app
setInterval(refresh, 20000);
document.addEventListener('visibilitychange', refresh);
start();
}

'use strict';
/* Panel changes: technicians report changes and problems, engineers approve or reject.
   Reports and photos are plain files in the data folder (OneDrive if this PC has it).
   Sign-ins and notification keys stay in ./private and are never put in OneDrive. */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const webpush = require('web-push'), { panelsOf } = require('./pdf.js');

// ---------- settings ----------
const settings = {};
try {
  for (const line of fs.readFileSync(path.join(__dirname, 'settings.txt'), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = /^\s*([a-z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) settings[m[1]] = m[2];
  }
} catch {}
const expand = s => s.replace(/%([^%]+)%/g, (all, n) => process.env[n] || all);
const oneDrive = process.env.OneDriveCommercial || process.env.OneDrive;
// --trial, for the developer: sign-in without a password, for this PC only and with its own data, never the real reports
const TRIAL = process.argv.includes('--trial'), trialDir = path.join(__dirname, 'trial');
if (TRIAL) fs.mkdirSync(trialDir, { recursive: true });
const DATA = path.resolve(expand(process.env.DATA_FOLDER || (TRIAL ? path.join(trialDir, 'data') : settings.data_folder) ||
  (oneDrive ? path.join(oneDrive, 'SABO Panel Reports System') : path.join(__dirname, 'data'))));
const PRIVATE = path.resolve(process.env.PRIVATE_FOLDER || (TRIAL ? path.join(trialDir, 'private') : path.join(__dirname, 'private')));
const PORT = Number(process.env.PORT || Number(settings.port || 3000) + (TRIAL ? 1 : 0));
const HOST = TRIAL ? '127.0.0.1' : process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
const CONTACT = process.env.CONTACT_EMAIL || settings.contact_email || '';

if (!fs.existsSync(path.dirname(DATA))) {
  console.error('\nThe folder does not exist: ' + path.dirname(DATA) + '\nCorrect data_folder in settings.txt and start again.\n');
  process.exit(1);
}
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(PRIVATE, { recursive: true });

// ---------- files ----------
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function save(file, content) { // write beside, then swap; OneDrive can hold a file for a moment
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, content);
  for (let i = 0; ; i++) {
    try { return fs.renameSync(tmp, file); }
    catch (e) { if (i >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; sleep(60); }
  }
}
function loadPrivate(name, empty) {
  const f = path.join(PRIVATE, name);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : empty;
}
const savePrivate = (name, v) => save(path.join(PRIVATE, name), JSON.stringify(v, null, 1));

let users = loadPrivate('users.json', []);       // {id,name,role,code?:{hash,until}}
if (TRIAL && !users.length) savePrivate('users.json', users = [['Μελετητής Δοκιμής', 'engineer'], ['Δεύτερος Μελετητής', 'engineer'], ['Τεχνικός Δοκιμής', 'technician']].map(([name, role]) => ({ id: crypto.randomUUID(), name, role })));
if (TRIAL && !users.some(u => u.role === 'quality')) savePrivate('users.json', users = [...users, { id: crypto.randomUUID(), name: 'Ποιοτικός Έλεγχος Δοκιμής', role: 'quality' }]);
// quality control engineers are treated exactly as technicians everywhere: ask for 'engineer' or not, never for 'technician'
const ROLES = { technician: 'τεχνικός', quality: 'μηχανικός ελέγχου ποιότητας', engineer: 'μελετητής' };
for (const u of users) delete u.ask; // the personal question, replaced by the PIN
const goodRole = v => typeof v === 'string' && Object.hasOwn(ROLES, v) ? v : 'technician';
let sessions = loadPrivate('sessions.json', []); // {hash,userId,at}
// a device that signed in with the password may sign the same person in again for 30 days after signing out, without the password being stored on it
const KEEP = 30 * 864e5;
let kept = loadPrivate('kept.json', []); // {hash,userId,at}, at: when the password was last typed
let subs = loadPrivate('subscriptions.json', []); // {userId,session,sub}
// the chat, kept in ./private because the OneDrive folder may be shared
let chat = loadPrivate('chat.json', { last: 0, rooms: {}, read: {} }); // rooms: {key:[{n,id,by:{id,name},text,photos?,at}]}, read: {userId:{key:n}}
const saveChat = next => { savePrivate('chat.json', next); chat = next; };
const CHAT_PICS = path.join(PRIVATE, 'chat-photos'), chatPic = (n, i) => path.join(CHAT_PICS, `${n}-${i}.jpg`); // n: the number of the message
fs.mkdirSync(CHAT_PICS, { recursive: true });
const says = m => m.text || (m.photos > 1 ? m.photos + ' φωτογραφίες' : 'Φωτογραφία'); // in the list and the notification
const roomKey = (me, other) => other === 'all' ? 'all' : [me, other].sort().join('~');
let keys = loadPrivate('push-keys.json', null);
if (!keys) savePrivate('push-keys.json', keys = webpush.generateVAPIDKeys());
webpush.setVapidDetails(CONTACT.includes('@') ? 'mailto:' + CONTACT : 'mailto:panel-changes@example.com', keys.publicKey, keys.privateKey);

// a report only informs the engineer, unless there is a problem to solve together or the technician stopped and asks for approval
function asksApproval(r) { return r.stage === 'stopped' && r.kind !== 'problem' && r.kind !== 'request'; }
function needsHelp(r) { return r.kind === 'problem' || r.kind === 'request' || !!r.reason || asksApproval(r); }
const TRASH = 'Διαγραμμένες'; // deleted reports are moved here with their photos, so a slip can be put right
const reports = new Map();
let lastNumber = loadPrivate('last-number.json', { n: 0 }).n; // a number is not given again when a folder is deleted
// Reports are in project / panel / Change_panel_date. Early ones are directly in the data folder.
try { // the name this folder had at first
  const old = path.join(DATA, 'Διαγραμμένες αναφορές');
  if (fs.existsSync(old) && !fs.existsSync(path.join(DATA, TRASH))) fs.renameSync(old, path.join(DATA, TRASH));
} catch (e) { console.error('Folder of deleted reports not renamed: ' + e.message); }
(function find(dir, depth) {
  const f = path.join(DATA, dir, 'report.json');
  if (dir && fs.existsSync(f)) {
    try {
      const r = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (!Number.isInteger(r.number)) throw new Error('no report number');
      if (reports.has(r.number)) throw new Error('report ' + r.number + ' is also in ' + reports.get(r.number).dir + ', this copy is left out');
      if (r.status === 'pending' && !needsHelp(r)) r.status = 'info'; // from when every report waited for approval
      delete r.deleted; // put back by hand
      r.dir = dir; reports.set(r.number, r); lastNumber = Math.max(lastNumber, r.number);
    } catch (e) { console.error('Could not read ' + f + ': ' + e.message); }
  } else if (depth < 3) for (const x of fs.readdirSync(path.join(DATA, dir), { withFileTypes: true })) if (x.isDirectory() && (dir || x.name !== TRASH)) find(path.join(dir, x.name), depth + 1);
})('', 0);
// a name as Windows and OneDrive accept it
function folderName(text, max, empty) {
  const s = text.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').replace(/^[ .~]+/, '').slice(0, max).replace(/[ .]+$/, '');
  return !s ? empty : /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) ? '_' + s : s;
}
function reportFolder(r, day) {
  const panel = folderName(r.panel, 40, 'Χωρίς πίνακα'), project = folderName(r.project, 50, 'Χωρίς έργο'), parent = path.join(project === TRASH ? project + '_' : project, panel);
  const [d, m, y] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Athens', day: '2-digit', month: '2-digit', year: 'numeric' }).format(day).split('/');
  const name = (r.kind === 'problem' ? 'Problem_' : 'Change_') + panel + '_' + d + m + y;
  fs.mkdirSync(path.join(DATA, parent), { recursive: true });
  for (let i = 1; ; i++) { // a second report for the same panel on the same day gets _2
    const dir = path.join(parent, i > 1 ? name + '_' + i : name);
    try { fs.mkdirSync(path.join(DATA, dir)); return dir; } catch (e) { if (e.code !== 'EEXIST' || i > 999) throw e; }
  }
}

// checklist and missing materials: one file each, beside the reports
function loadList(name) {
  const f = path.join(DATA, name);
  if (!fs.existsSync(f)) return [];
  try { const v = JSON.parse(fs.readFileSync(f, 'utf8')); if (Array.isArray(v)) return v; throw new Error('not a list'); }
  catch (e) { console.error('\nCould not read ' + f + ': ' + e.message + '\nRestore an older version of this file from OneDrive and start again.\n'); process.exit(1); }
}
const saveList = (name, v) => save(path.join(DATA, name), JSON.stringify(v, null, 1));
let tasks = loadList('checklist.json');       // {id,panel,text,by,at,done?:{name,at}}
let materials = loadList('materials.json');   // {id,name,qty,panel,by,at,status,replacement,history}
let projects = loadList('projects.json')      // earlier projects had one engineer, in lead
  .map(({ lead, ...p }) => ({ ...p, leads: p.leads || [lead] })); // {id,name,panels:[code],details:[{code,title,order}],leads:[{id,name}],techs:[{id,name,at}],at,done?}
let requests = loadList('project-requests.json'); // projects a technician did not find: {id,name,panels:[code],from:[{id,name}],reports:[number],at}
const saveRequests = next => { saveList('project-requests.json', next); requests = next; };
// a panel is kept by its code; its name and technical order are looked up in the project, so they can be filled in later
function panelName(x) {
  const d = x.projectId && projects.find(p => p.id === x.projectId)?.details?.find(y => y.code === x.panel);
  return [x.panel, d?.title, d?.order].filter(Boolean).join(' / ');
}
const saveProject = (p, next) => { const all = projects.map(x => x === p ? next : x); saveList('projects.json', all); projects = all; };
// where a report, task or material belongs: a running project and one of its panels, or free text
function place(b, panelNeeded) {
  const id = str(b.projectId, 40), panel = str(b.panel, 80);
  if (!id) return { project: str(b.project, 80), panel };
  const p = projects.find(x => x.id === id);
  if (!p || p.done || (panel && p.panels.length && !p.panels.includes(panel)) || (panelNeeded && !panel)) throw new Stop(400, 'Διάλεξε ξανά έργο και πίνακα');
  return { projectId: p.id, project: p.name, panel };
}
// a technician or quality control engineer who works on a project is listed there by himself
function present(user, projectId) {
  const p = projectId && projects.find(x => x.id === projectId);
  if (!p || user.role === 'engineer' || p.techs.some(t => t.id === user.id)) return;
  try { saveProject(p, { ...p, techs: [...p.techs, { id: user.id, name: user.name, at: Date.now() }] }); }
  catch (e) { console.error('Technician not added to project: ' + e.message); } // the work itself is saved
}
// a report for a project that is not in the list also asks the engineers to open it; true: the first one to ask
function askProject(user, r) {
  const q = requests.find(x => nameKey(x.name) === nameKey(r.project)), add = (list, v, same) => list.some(same) ? list : [...list, v];
  const next = { ...(q || { id: crypto.randomBytes(16).toString('hex'), name: r.project, panels: [], from: [], reports: [], at: Date.now() }) };
  next.panels = add(next.panels, r.panel, y => nameKey(y) === nameKey(r.panel)); next.from = add(next.from, { id: user.id, name: user.name }, y => y.id === user.id); next.reports = [...next.reports, r.number];
  try { saveRequests(q ? requests.map(x => x === q ? next : x) : [next, ...requests]); return !q; }
  catch (e) { console.error('Request for a project not saved: ' + e.message); return false; } // the report itself is saved
}
// the project was opened: the reports sent for it move into it, and those who asked are told
function answerRequests(p, id, by) {
  const mine = requests.filter(x => x.id === id || nameKey(x.name) === nameKey(p.name));
  if (!mine.length) return;
  for (const n of mine.flatMap(x => x.reports)) {
    const r = reports.get(n); if (!r || r.projectId) continue;
    const code = nameKey(r.panel.replace(/\s*\([^()]*\)\s*$/, '')), panel = p.panels.includes(r.panel) ? r.panel : p.panels.find(y => nameKey(y) === code) || r.panel; // typed as code (name)
    const next = { ...r, projectId: p.id, project: p.name, panel };
    try { saveReport(next); reports.set(n, next); } catch (e) { console.error('Report ' + n + ' not moved to the project: ' + e.message); continue; }
    const u = users.find(y => y.id === r.by.id); if (u) present(u, p.id);
  }
  saveRequests(requests.filter(x => !mine.includes(x)));
  notify([...new Set(mine.flatMap(x => x.from.map(y => y.id)))].filter(y => y !== by.id), { title: 'Άνοιξε το έργο: ' + p.name, body: 'Το ζήτησες με αναφορά. Τώρα υπάρχει στη λίστα.', to: 'p-' + p.id });
}
// engineers see all reports, the others their own and those of the projects they work on
const seesReport = (user, r) => user.role === 'engineer' || r.by.id === user.id || (!!r.projectId
  && (!!projects.find(p => p.id === r.projectId)?.techs.some(t => t.id === user.id) || tasks.some(t => t.projectId === r.projectId && t.to?.id === user.id)));
const MATERIAL = { open: 'Λείπει', replace: 'Αντικατάσταση', order: 'Για παραγγελία', ordered: 'Παραγγέλθηκε', arrived: 'Ήρθε' };

const KIND = { change: 'Αλλαγή', problem: 'Πρόβλημα', request: 'Αίτημα' };
const SUB = {
  change: { device: 'Αλλαγή Υλικού', wiring: 'Αλλαγή Καλωδίωσης', layout: 'Αλλαγή Διάταξης', other: 'Άλλη Αλλαγή' },
  request: { material: 'Παραγγελία Υλικού', labels: 'Ταμπελάκια', ask: 'Άλλο Αίτημα' } };
const kindName = r => SUB[r.kind]?.[r.sub] || KIND[r.kind] || SUB.change[r.kind]; // early reports have the kind of change itself as their category
const whatName = r => r.kind === 'problem' ? 'Περιγραφή' : r.kind !== 'request' ? 'Αλλαγή' : r.sub === 'material' ? 'Υλικό' : 'Αίτημα';
const STATUS = { info: 'Ενημέρωση', pending: 'Ανοιχτό πρόβλημα', resolved: 'Λύθηκε', withdrawn: 'Αποσύρθηκε', approved: 'Εγκρίθηκε', rejected: 'Απορρίφθηκε' };
// no longer asked in the form, reports from before still have it
const STAGE = { wait: 'Περιμένει απάντηση', done: 'Έγινε ήδη', stopped: 'Η δουλειά σταμάτησε' };
const when = t => new Date(t).toLocaleString('el-GR', { timeZone: 'Europe/Athens', dateStyle: 'short', timeStyle: 'short' });

function saveReport(r) {
  const { dir, ...clean } = r;
  save(path.join(DATA, dir, 'report.json'), JSON.stringify(clean, null, 1));
  const row = (a, b) => b ? a + ': ' + b : null;
  const text = ['ΑΝΑΦΟΡΑ ' + r.number, row('Κατάσταση', r.status === 'pending' && asksApproval(r) ? 'Θέλει έγκριση' : STATUS[r.status]), '', row('Είδος', kindName(r)), row('Έργο', r.project),
    row('Πίνακας', panelName(r)), row('Στοιχείο', r.tag), row('Στο σχέδιο', r.was), row(whatName(r), r.now),
    row('Πρόβλημα που υπήρξε', r.reason), row('Περιγραφή αλλαγής', r.why), row('Στάδιο', STAGE[r.stage]), row('Τεχνικός', r.by.name), row('Ανατέθηκε σε', r.assigned?.name), row('Ημερομηνία', when(r.at)),
    row('Φωτογραφίες', String(r.photos)), row('Διαγράφηκε από', r.deleted && r.deleted.name + ', ' + when(r.deleted.at)), '', ...r.history.map(h => when(h.at) + '  ' + h.name + ': ' + (h.status ? (h.status === 'pending' ? (asksApproval(r) ? 'Άνοιξε ξανά' : 'Δεν λύθηκε, άνοιξε ξανά') : STATUS[h.status]) + (h.comment ? ' (' + h.comment + ')' : '') : h.comment))];
  try { save(path.join(DATA, dir, 'anafora.txt'), '\uFEFF' + text.filter(x => x !== null).join('\r\n')); }
  catch (e) { console.error('Text copy not saved: ' + e.message); } // report.json is the record
}

function trashReport(r, name) {
  fs.mkdirSync(path.join(DATA, TRASH), { recursive: true });
  const base = r.number + '_' + path.basename(r.dir);
  let dir = path.join(TRASH, base);
  for (let i = 2; fs.existsSync(path.join(DATA, dir)); i++) dir = path.join(TRASH, base + '_' + i);
  for (let i = 0; ; i++) { // OneDrive can hold a folder for a moment
    try { fs.renameSync(path.join(DATA, r.dir), path.join(DATA, dir)); break; }
    catch (e) { if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; if (i >= 8) throw new Stop(503, 'Ο φάκελος χρησιμοποιείται αυτή τη στιγμή. Δοκίμασε ξανά.'); sleep(60); }
  }
  reports.delete(r.number);
  const at = Date.now(), list = path.join(DATA, TRASH, TRASH + '.txt'), said = r.now.replace(/\s+/g, ' ').slice(0, 100);
  const line = when(at) + '  ' + ['Αναφορά ' + r.number, r.project, panelName(r), 'από ' + r.by.name, 'διαγράφηκε από ' + name].filter(Boolean).join(', ') + ': ' + said + '\r\n';
  try { saveReport({ ...r, dir, deleted: { name, at } }); } catch (e) { console.error('Who deleted report ' + r.number + ' not saved: ' + e.message); }
  try { fs.appendFileSync(list, (fs.existsSync(list) ? '' : '\uFEFF') + line); } catch (e) { console.error('List of deleted reports not saved: ' + e.message + '\n' + line); }
  for (let up = path.dirname(r.dir); up !== '.'; up = path.dirname(up)) try { fs.rmdirSync(path.join(DATA, up)); } catch { break; } // only folders left empty
}

// ---------- sign-in ----------
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32, no 0 O 1 I
function newCode(user) {
  const c = [...crypto.randomBytes(8)].map(b => LETTERS[b & 31]).join('');
  user.code = { hash: sha(c), until: Date.now() + 7 * 864e5 };
  savePrivate('users.json', users);
  return c.slice(0, 4) + '-' + c.slice(4);
}
// People sign in with their full name; accents, capitals and extra spaces don't matter.
const nameKey = s => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleUpperCase('el').replace(/\s+/g, ' ').trim();
const byName = name => users.find(u => nameKey(u.name) === nameKey(name));
const scrypt = (password, salt) => new Promise((ok, no) => crypto.scrypt(password.normalize('NFC'), salt, 32, (e, k) => e ? no(e) : ok(k)));
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return { salt: salt.toString('hex'), hash: (await scrypt(password, salt)).toString('hex') };
}
const NOBODY = { salt: '00'.repeat(16), hash: '00'.repeat(32) };
async function rightPassword(password, stored) { // unknown names take as long as known ones
  const s = stored || NOBODY, k = await scrypt(password, Buffer.from(s.salt, 'hex'));
  return crypto.timingSafeEqual(k, Buffer.from(s.hash, 'hex')) && !!stored;
}
const goodPassword = v => {
  if (typeof v !== 'string' || v.length < 8) throw new Stop(400, 'Ο κωδικός θέλει τουλάχιστον 8 χαρακτήρες');
  if (v.length > 200) throw new Stop(400, 'Ο κωδικός είναι πολύ μεγάλος');
  return v;
};
// profile photos are in the data folder: Users / full name.jpg
const FACES = path.join(DATA, 'Users');
const faceFile = u => path.join(FACES, u.faceFile);
function saveFace(u, data) {
  fs.mkdirSync(FACES, { recursive: true });
  if (!u.faceFile) { // never over another person's photo or a file someone else put there
    const name = folderName(u.name, 60, 'Χωρίς όνομα'), taken = f => fs.existsSync(path.join(FACES, f)) || users.some(x => x.faceFile?.toLowerCase() === f.toLowerCase());
    let f = name + '.jpg';
    for (let i = 2; taken(f); i++) f = name + '_' + i + '.jpg';
    u.faceFile = f;
  }
  save(faceFile(u), data);
}
function removeFace(u) { if (u.faceFile) fs.rmSync(faceFile(u), { force: true }); delete u.faceFile; delete u.face; }
for (const u of users) { // photos from an earlier version were beside the sign-ins
  const old = path.join(PRIVATE, 'faces', u.id + '.jpg');
  if (!u.face || u.faceFile || !fs.existsSync(old)) continue;
  try { saveFace(u, fs.readFileSync(old)); savePrivate('users.json', users); fs.rmSync(old, { force: true }); }
  catch (e) { console.error('Profile photo not moved: ' + e.message); }
}
// the PIN for a forgotten password, stored like a password; after a few wrong tries only an engineer's temporary password helps
const MAX_WRONG = 5;
async function goodPin(v) {
  if (typeof v !== 'string' || !/^\d{4}$/.test(v)) throw new Stop(400, 'Το PIN θέλει 4 αριθμούς');
  if (/^(\d)\1{3}$/.test(v) || v === '1234' || v === '4321') throw new Stop(400, 'Το PIN είναι πολύ εύκολο. Διάλεξε άλλους 4 αριθμούς.');
  return { ...await hashPassword(v), wrong: 0 };
}
const goodPhone = v => {
  const phone = str(v, 40).replace(/\s+/g, ' '), digits = phone.replace(/\D/g, '').length;
  if (phone && (!/^\+?[\d ().-]+$/.test(phone) || digits < 8 || digits > 15)) throw new Stop(400, 'Γράψε ένα σωστό τηλέφωνο, π.χ. 69XXXXXXXX');
  return phone;
};
let attempts = []; // {key, at}, wrong sign-ins of the last 10 minutes
let setupCode = null; // printed at the first start, makes the first account an engineer

const PUSH_HOSTS = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;
async function notify(userIds, message) {
  const targets = subs.filter(s => userIds.includes(s.userId));
  let sent = 0;
  await Promise.all(targets.map(async s => {
    try { await webpush.sendNotification(s.sub, JSON.stringify(message), { TTL: 86400, urgency: 'high', timeout: 15000 }); sent++; }
    catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) { subs = subs.filter(x => x !== s); savePrivate('subscriptions.json', subs); }
      else console.error('Notification failed: ' + (e.statusCode || '') + ' ' + (e.body || e.message));
    }
  }));
  return sent;
}
const engineers = () => users.filter(u => u.role === 'engineer' && !u.pending).map(u => u.id);
// who hears about something new: the project's engineers; everyone when there is no project or they have all left
function responsible(projectId) {
  const all = engineers(), leads = ((projectId && projects.find(p => p.id === projectId)?.leads) || []).map(u => u.id).filter(id => all.includes(id));
  return leads.length ? leads : all;
}

// ---------- http ----------
class Stop extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const readBody = (req, max) => new Promise((ok, no) => {
  const parts = []; let n = 0;
  req.on('data', c => { n += c.length; if (n > max) { no(new Stop(413, 'Πολύ μεγάλες φωτογραφίες')); req.pause(); } else parts.push(c); });
  req.on('end', () => { try { const v = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); if (!v || typeof v !== 'object') throw 0; ok(v); } catch { no(new Stop(400, 'Λάθος δεδομένα')); } });
  req.on('error', no);
});
const str = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max) : '';
const jpegs = list => { // the photos of a report or a message
  const photos = (Array.isArray(list) ? list : []).map(x => Buffer.from(String(x).replace(/^data:image\/jpeg;base64,/, ''), 'base64'));
  if (photos.length > 10) throw new Stop(400, 'Έως 10 φωτογραφίες');
  if (photos.some(x => x.length < 100 || x[0] !== 0xff || x[1] !== 0xd8 || x[2] !== 0xff)) throw new Stop(400, 'Μια φωτογραφία δεν διαβάζεται');
  return photos;
};
const pub = r => { const { dir, clientId, ...x } = r; return x; };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const PUBLIC = path.join(__dirname, 'public');
const publicFiles = new Set(fs.readdirSync(PUBLIC));

function currentSession(req) {
  const m = /(?:^|;\s*)sid=([A-Za-z0-9_-]{43})/.exec(req.headers.cookie || '');
  if (!m) return null;
  const s = sessions.find(x => x.hash === sha(m[1]));
  const user = s && users.find(u => u.id === s.userId);
  return user && !user.pending ? { s, user } : null;
}

function keptSignIn(req) {
  const m = /(?:^|;\s*)kept=([A-Za-z0-9_-]{43})/.exec(req.headers.cookie || ''), k = m && kept.find(x => x.hash === sha(m[1]));
  const user = k && k.at > Date.now() - KEEP && users.find(u => u.id === k.userId && !u.pending);
  return user ? { k, user } : null;
}

async function api(req, res, url) {
  const p = url.pathname.slice(5).split('/'), GET = req.method === 'GET', POST = req.method === 'POST';
  if (!GET) {
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin') throw new Stop(403, 'Δεν επιτρέπεται');
    if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new Stop(415, 'Λάθος δεδομένα');
  }
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';

  const signIn = (user, extra, keep) => {
    const token = crypto.randomBytes(32).toString('base64url');
    sessions.push({ hash: sha(token), userId: user.id, at: Date.now(), ...extra });
    savePrivate('sessions.json', sessions);
    const cookies = [`sid=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=34560000${secure}`];
    if (keep) cookies.push(keepDevice(user));
    res.setHeader('Set-Cookie', cookies);
    return { ok: true };
  };
  const keepDevice = user => {
    const token = crypto.randomBytes(32).toString('base64url'), old = keptSignIn(req)?.k;
    kept = [...kept.filter(x => x !== old && x.at > Date.now() - KEEP), { hash: sha(token), userId: user.id, at: Date.now() }];
    savePrivate('kept.json', kept);
    return `kept=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${KEEP / 1000}${secure}`;
  };
  const attempt = key => { // counted before the check, so parallel tries count too
    attempts = attempts.filter(t => t.at > Date.now() - 6e5);
    if (attempts.length > 300 || attempts.filter(t => t.key === key).length >= 10) throw new Stop(429, 'Πολλές προσπάθειες. Δοκίμασε σε 10 λεπτά.');
    const t = { key, at: Date.now() }; attempts.push(t);
    return () => { attempts = attempts.filter(x => x !== t); };
  };
  if (p[0] === 'setup' && GET) return { setup: !!setupCode, trial: TRIAL, kept: keptSignIn(req)?.user.name || '' };
  if (TRIAL && p[0] === 'trial' && POST) {
    const role = (await readBody(req, 1000)).role, u = users.find(x => x.role === role && !x.pending);
    if (!u) throw new Stop(404, 'Δεν βρέθηκε');
    return signIn(u);
  }
  if (p[0] === 'login' && POST) {
    const b = await readBody(req, 2000), name = str(b.name, 60), password = typeof b.password === 'string' ? b.password.slice(0, 200) : '';
    if (b.kept === true) {
      const k = keptSignIn(req);
      if (!k || nameKey(k.user.name) !== nameKey(name)) throw new Stop(401, 'Πέρασαν 30 μέρες ή άλλαξε ο κωδικός. Γράψε ξανά τον κωδικό σου.');
      return signIn(k.user);
    }
    const ok = attempt(nameKey(name)), user = byName(name);
    const right = await rightPassword(password, user?.password);
    if (!user || !users.includes(user)) throw new Stop(401, 'Λάθος όνομα χρήστη ή κωδικός');
    if (right) {
      ok();
      if (user.pending) throw new Stop(403, 'Το προφίλ σου περιμένει έγκριση από τον μελετητή.');
      if (user.pin?.wrong) { user.pin.wrong = 0; savePrivate('users.json', users); }
      return signIn(user, {}, true);
    }
    // a temporary password from the engineer works once, then the person chooses their own
    if (user.code && user.code.until > Date.now() && user.code.hash === sha(password.toUpperCase().replace(/[^A-Z0-9]/g, ''))) {
      ok(); delete user.code; savePrivate('users.json', users);
      return signIn(user, { choose: true });
    }
    throw new Stop(401, 'Λάθος όνομα χρήστη ή κωδικός');
  }
  // forgotten password: the person proves who they are with their PIN; engineers are left out, they approve people and changes
  if (p[0] === 'forgot' && POST) {
    const b = await readBody(req, 3000), name = str(b.name, 60), password = goodPassword(b.password);
    if (!/^\d{4}$/.test(b.pin)) throw new Stop(400, 'Το PIN θέλει 4 αριθμούς');
    attempt('*forgot ' + nameKey(name)); // every try counts, also the ones that work
    const allowed = () => {
      const u = byName(name);
      if (!u) throw new Stop(404, 'Δεν υπάρχει χρήστης με αυτό το όνομα');
      if (u.pending) throw new Stop(403, 'Το προφίλ σου περιμένει έγκριση από τον μελετητή.');
      if (u.role === 'engineer') throw new Stop(403, 'Οι μελετητές ζητούν προσωρινό κωδικό από άλλον μελετητή.');
      if (!u.pin) throw new Stop(403, 'Δεν έχεις βάλει PIN. Ζήτησε προσωρινό κωδικό από τον μελετητή.');
      return u;
    };
    const user = allowed(), pin = user.pin, locked = () => new Stop(403, 'Έγιναν πολλές λάθος προσπάθειες. Ζήτησε προσωρινό κωδικό από τον μελετητή.');
    if (pin.wrong >= MAX_WRONG) throw locked();
    pin.wrong++; savePrivate('users.json', users); // before the check, so parallel tries count too
    const right = await rightPassword(b.pin, pin), left = MAX_WRONG - pin.wrong;
    if (!right) throw left <= 0 ? locked() : new Stop(401, 'Λάθος PIN. ' + (left === 1 ? 'Έχεις ακόμα 1 προσπάθεια.' : `Έχεις ακόμα ${left} προσπάθειες.`));
    const hashed = await hashPassword(password);
    if (allowed() !== user || user.pin !== pin) throw new Stop(409, 'Κάτι άλλαξε στο προφίλ. Δοκίμασε ξανά.');
    user.password = hashed; delete user.code; pin.wrong = 0;
    sessions = sessions.filter(x => x.userId !== user.id); subs = subs.filter(x => x.userId !== user.id); kept = kept.filter(x => x.userId !== user.id);
    savePrivate('users.json', users); savePrivate('subscriptions.json', subs);
    return signIn(user, {}, true);
  }
  if (p[0] === 'signup' && POST) {
    const b = await readBody(req, 2000), name = str(b.name, 60).replace(/\s+/g, ' ');
    if (!/^\S+ \S+/.test(name)) throw new Stop(400, 'Γράψε όνομα και επώνυμο');
    const password = goodPassword(b.password), phone = goodPhone(b.phone);
    const role = goodRole(b.role); // only a wish: an engineer confirms or changes it when approving
    const first = !!setupCode;
    if (first) {
      const ok = attempt('*setup');
      if (str(b.setup, 40).toUpperCase().replace(/[^A-Z0-9]/g, '') !== setupCode) throw new Stop(401, 'Λάθος κωδικός εγκατάστασης. Είναι στο παράθυρο της εφαρμογής στον υπολογιστή.');
      ok();
    }
    const free = () => {
      if (byName(name)) throw new Stop(409, 'Υπάρχει ήδη χρήστης με αυτό το όνομα');
      if (users.filter(u => u.pending).length >= 50) throw new Stop(429, 'Περιμένουν ήδη πολλοί έγκριση. Μίλησε με τον μελετητή.');
      if (first && !setupCode) throw new Stop(409, 'Ο πρώτος λογαριασμός έγινε ήδη. Δοκίμασε ξανά.');
    };
    free();
    const pin = !first && role !== 'engineer' && b.pin !== undefined ? await goodPin(b.pin) : null;
    const hashed = await hashPassword(password);
    free();
    const user = { id: crypto.randomUUID(), name, role: first ? 'engineer' : role, password: hashed, ...(phone && { phone }), ...(pin && { pin }), ...(first ? {} : { pending: true }) };
    users.push(user); savePrivate('users.json', users);
    if (first) { setupCode = null; return signIn(user, {}, true); }
    notify(engineers(), { title: 'Νέος χρήστης περιμένει έγκριση', body: name + ', ως ' + ROLES[role], to: 'people' });
    return { pending: true };
  }

  const cur = currentSession(req);
  if (!cur) throw new Stop(401, 'Χρειάζεται σύνδεση');
  const { user, s } = cur, engineer = user.role === 'engineer';
  const onlyEngineer = () => { if (!engineer) throw new Stop(403, 'Μόνο για μελετητές'); };

  if (p[0] === 'me' && GET) return { id: user.id, name: user.name, role: user.role, phone: user.phone || '', face: user.face || 0, choose: !!s.choose, pin: !!user.pin, trial: TRIAL, pushKey: keys.publicKey };
  if (p[0] === 'logout' && POST) {
    sessions = sessions.filter(x => x !== s); subs = subs.filter(x => x.session !== s.hash);
    savePrivate('sessions.json', sessions); savePrivate('subscriptions.json', subs);
    res.setHeader('Set-Cookie', 'sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' + secure);
    return { ok: true, kept: keptSignIn(req)?.user.name || '' };
  }

  if (p[0] === 'password' && POST) { // after a temporary password, or from the profile with the current one
    const b = await readBody(req, 3000), password = goodPassword(b.password);
    if (!s.choose) {
      const ok = attempt('*password ' + user.id);
      if (!await rightPassword(typeof b.current === 'string' ? b.current.slice(0, 200) : '', user.password)) throw new Stop(400, 'Ο τωρινός κωδικός δεν είναι σωστός');
      ok();
      if (b.current === password) throw new Stop(400, 'Ο νέος κωδικός είναι ίδιος με τον τωρινό');
    }
    const pin = s.choose && user.role !== 'engineer' && b.pin !== undefined ? await goodPin(b.pin) : null; // whoever needed a temporary password has forgotten the PIN too
    const hashed = await hashPassword(password);
    if (!users.includes(user) || !sessions.includes(s)) throw new Stop(401, 'Χρειάζεται σύνδεση');
    user.password = hashed; delete user.code; delete s.choose; if (pin) user.pin = pin; else if (user.pin) user.pin.wrong = 0;
    sessions = sessions.filter(x => x.userId !== user.id || x === s); // signs out this person's other devices
    subs = subs.filter(x => x.userId !== user.id || x.session === s.hash);
    savePrivate('users.json', users); savePrivate('sessions.json', sessions); savePrivate('subscriptions.json', subs);
    kept = kept.filter(x => x.userId !== user.id); res.setHeader('Set-Cookie', keepDevice(user)); // the old password no longer opens any device
    return { ok: true };
  }
  if (s.choose) throw new Stop(403, 'Διάλεξε πρώτα τον κωδικό σου');
  if (p[0] === 'profile' && p[1] === 'photo' && POST) { // own photo; an empty one removes it
    const { photo } = await readBody(req, 800000);
    if (photo) {
      const x = Buffer.from(String(photo).replace(/^data:image\/jpeg;base64,/, ''), 'base64');
      if (x.length < 100 || x[0] !== 0xff || x[1] !== 0xd8 || x[2] !== 0xff) throw new Stop(400, 'Η φωτογραφία δεν διαβάζεται');
      saveFace(user, x);
      user.face = Math.max(Date.now(), (user.face || 0) + 1); // part of the address, so phones fetch the new photo
    } else removeFace(user);
    savePrivate('users.json', users);
    return { face: user.face || 0 };
  }
  if (p[0] === 'faces' && GET) { // the same people as in "Atoma": everyone approved; those still waiting only for engineers
    const u = users.find(x => x.id === p[1]);
    if (!u?.face || !u.faceFile || (u.pending && !engineer)) throw new Stop(404, 'Δεν βρέθηκε');
    const data = await fs.promises.readFile(faceFile(u)).catch(() => { throw new Stop(404, 'Δεν βρέθηκε'); });
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' });
    res.end(data); return undefined;
  }
  if (p[0] === 'profile' && p[1] === 'pin' && POST) { // with the password, so that nobody sets it from someone else's open phone
    if (user.role === 'engineer') throw new Stop(403, 'Οι μελετητές ζητούν προσωρινό κωδικό από άλλον μελετητή.');
    const b = await readBody(req, 3000), ok = attempt('*password ' + user.id);
    if (!await rightPassword(typeof b.current === 'string' ? b.current.slice(0, 200) : '', user.password)) throw new Stop(400, 'Ο κωδικός δεν είναι σωστός');
    ok();
    const pin = await goodPin(b.pin);
    if (!users.includes(user) || !sessions.includes(s)) throw new Stop(401, 'Χρειάζεται σύνδεση');
    user.pin = pin; savePrivate('users.json', users);
    return { ok: true };
  }
  if (p[0] === 'profile' && !p[1] && POST) { // each person changes only their own
    const phone = goodPhone((await readBody(req, 1000)).phone);
    if (phone) user.phone = phone; else delete user.phone;
    savePrivate('users.json', users);
    return { phone };
  }

  if (p[0] === 'reports' && !p[1]) {
    if (GET) return [...reports.values()].filter(r => seesReport(user, r)).sort((a, b) => b.number - a.number).map(pub);
    if (POST) {
      const b = await readBody(req, 30e6);
      const clientId = str(b.clientId, 60);
      if (clientId.length < 16) throw new Stop(400, 'Λάθος δεδομένα');
      // a retry after a lost connection must not make a second report
      const same = () => [...reports.values()].find(r => r.clientId === clientId && r.by.id === user.id);
      if (same()) return pub(same());
      const r = { kind: str(b.kind, 20), sub: str(b.sub, 20), ...place(b, true), tag: str(b.tag, 80), was: str(b.was, 500),
        now: str(b.now, 2000), why: str(b.why, 1000), reason: str(b.reason, 100), stage: str(b.stage, 20) };
      if (Object.hasOwn(SUB.change, r.kind)) { r.sub = r.kind; r.kind = 'change'; } // a phone that has not updated yet
      if (!Object.hasOwn(KIND, r.kind) || (r.stage && !Object.hasOwn(STAGE, r.stage)) || (r.sub && !Object.hasOwn(SUB[r.kind] || {}, r.sub))) throw new Stop(400, 'Λάθος δεδομένα');
      if (r.sub === 'labels' && !r.now) r.now = SUB.request.labels; // the details are optional
      if (!r.panel || !r.now) throw new Stop(400, 'Συμπλήρωσε πίνακα και περιγραφή');
      const known = !engineer && !r.projectId && r.project && projects.find(x => !x.done && nameKey(x.name) === nameKey(r.project)); // typed, but it does run
      if (known) Object.assign(r, { projectId: known.id, project: known.name });
      const photos = jpegs(b.photos);
      const number = ++lastNumber;
      savePrivate('last-number.json', { n: number });
      const shot = Number(b.shotAt), day = photos.length && shot > Date.UTC(2020, 0) && shot < Date.now() ? shot : Date.now(); // the day of the first photo
      const full = { number, clientId, ...r, photos: photos.length, by: { id: user.id, name: user.name }, at: Date.now(), status: needsHelp(r) ? 'pending' : 'info', history: [],
        dir: reportFolder(r, day) };
      photos.forEach((x, i) => save(path.join(DATA, full.dir, `photo-${i + 1}.jpg`), x));
      saveReport(full);
      reports.set(number, full);
      present(user, full.projectId);
      const asks = !engineer && !full.projectId && full.project && askProject(user, full);
      notify(responsible(full.projectId).filter(id => id !== user.id), {
        title: (asksApproval(r) ? 'Θέλει έγκριση, ' : (r.stage === 'stopped' ? 'ΕΠΕΙΓΟΝ, ' : '') + (r.reason ? 'Πρόβλημα, ' : '')) + kindName(r) + ': ' + panelName(r),
        body: user.name + ': ' + (asks ? 'Ζητάει να ανοίξει το έργο «' + r.project + '». ' : '') + (asksApproval(r) ? 'Σταμάτησε η δουλειά. ' : '') + (r.reason ? r.reason + '. ' : '') + (r.tag ? r.tag + ' ' : '') + r.now.slice(0, 140), to: 'r-' + number });
      return pub(full);
    }
  }
  if (p[0] === 'reports' && p[1] && !p[2] && req.method === 'DELETE') { // anyone may delete any report he sees
    const r = reports.get(Number(p[1]));
    if (!r || !seesReport(user, r)) throw new Stop(404, 'Δεν βρέθηκε. Ίσως έχει διαγραφεί.');
    trashReport(r, user.name);
    return { ok: true };
  }
  if (p[0] === 'reports' && p[1] && POST) {
    const b = await readBody(req, 10000), r = reports.get(Number(p[1])); // read after the wait, so two messages at once are both kept
    if (!r) throw new Stop(404, 'Δεν βρέθηκε');
    const comment = str(b.comment, 1000);
    if (p[2] === 'assign') { // hand an open problem to another engineer; the project's engineers stay the same
      onlyEngineer();
      if (r.status !== 'pending') throw new Stop(409, 'Δεν περιμένει απάντηση');
      const to = users.find(u => u.id === b.to && u.role === 'engineer' && !u.pending);
      if (!to) throw new Stop(400, 'Διάλεξε μελετητή');
      if (r.assigned?.id === to.id) return pub(r);
      const next = { ...r, assigned: { id: to.id, name: to.name, by: user.name, at: Date.now() } };
      saveReport(next); reports.set(r.number, next);
      notify([to.id].filter(id => id !== user.id), { title: (r.stage === 'stopped' ? 'ΕΠΕΙΓΟΝ, ' : '') + 'Σου ανατέθηκε: ' + panelName(r), body: 'Από ' + user.name + ': ' + (r.tag ? r.tag + ' ' : '') + r.now.slice(0, 140), to: 'r-' + r.number });
      return pub(next);
    }
    const own = r.by.id === user.id;
    let status; // stays empty for a message
    if (p[2] === 'withdraw') {
      if (!own) throw new Stop(403, 'Δεν είναι δική σου αναφορά');
      if (!['info', 'pending'].includes(r.status)) throw new Stop(409, 'Δεν μπορεί πια να αποσυρθεί');
      status = 'withdrawn';
    } else if (p[2] === 'message') {
      if (!engineer && !own) throw new Stop(403, 'Δεν επιτρέπεται');
      if (r.status !== 'pending') throw new Stop(409, 'Δεν περιμένει απάντηση');
      if (!comment) throw new Stop(400, 'Γράψε ένα μήνυμα');
    } else if (p[2] === 'resolve') {
      onlyEngineer();
      if (r.status !== 'pending') throw new Stop(409, 'Δεν περιμένει απάντηση');
      if (asksApproval(r)) throw new Stop(409, 'Θέλει έγκριση ή απόρριψη');
      status = 'resolved';
    } else if (p[2] === 'approve' || p[2] === 'reject') {
      onlyEngineer();
      if (r.status !== 'pending' || !asksApproval(r)) throw new Stop(409, 'Δεν περιμένει έγκριση');
      if (p[2] === 'reject' && !comment) throw new Stop(400, 'Γράψε τι πρέπει να κάνει ο τεχνικός');
      status = p[2] === 'approve' ? 'approved' : 'rejected';
    } else if (p[2] === 'reopen') {
      if (!engineer && !own) throw new Stop(403, 'Δεν επιτρέπεται');
      if (r.status !== 'resolved' && !(asksApproval(r) && ['approved', 'rejected'].includes(r.status))) throw new Stop(409, 'Δεν μπορεί να ανοίξει ξανά');
      status = 'pending';
    } else throw new Stop(404, 'Δεν βρέθηκε');
    const next = { ...r, ...(status && { status }), history: [...r.history, { ...(status && { status }), comment, name: user.name, at: Date.now() }] };
    saveReport(next); reports.set(r.number, next);
    if (p[2] !== 'withdraw') { // the technician and whoever handles it: the engineer it was handed to, or those of the project
      const handles = engineers().includes(r.assigned?.id) ? [r.assigned.id] : responsible(r.projectId);
      notify((engineer && !own ? [r.by.id] : handles).filter(id => id !== user.id), { title: (status === 'pending' ? (asksApproval(r) ? 'Άνοιξε ξανά' : 'Δεν λύθηκε') : STATUS[status] || 'Μήνυμα') + ': ' + panelName(r), body: user.name + ': ' + (comment || r.now).slice(0, 160), to: 'r-' + r.number, tag: 'r-' + r.number });
    }
    return pub(next);
  }
  if (p[0] === 'photos' && GET) {
    const r = reports.get(Number(p[1])), i = Number(p[2]);
    if (!r || !seesReport(user, r) || !Number.isInteger(i) || i < 1 || i > r.photos) throw new Stop(404, 'Δεν βρέθηκε');
    const data = await fs.promises.readFile(path.join(DATA, r.dir, `photo-${i}.jpg`)).catch(() => { throw new Stop(404, 'Δεν βρέθηκε'); });
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' });
    res.end(data); return undefined;
  }

  if (p[0] === 'tasks') {
    // engineers see everything and the history; the others what they added or were given, and for a few minutes what they just ticked, to undo a slip
    const mine = t => engineer || t.byId === user.id || t.to?.id === user.id, slip = t => t.done.id === user.id && Date.now() - t.done.at < 10 * 60e3;
    if (GET) return engineer ? tasks : tasks.filter(t => t.done ? slip(t) : mine(t)).map(({ history, ...t }) => t);
    const technician = id => { const u = users.find(x => x.id === id && x.role !== 'engineer' && !x.pending); if (!u) throw new Stop(400, 'Διάλεξε τεχνικό'); return { id: u.id, name: u.name }; };
    const tell = t => t.to && t.to.id !== user.id && notify([t.to.id], { title: 'Σου ανατέθηκε εργασία' + (t.panel ? ': ' + panelName(t) : ''), body: user.name + ': ' + t.text.slice(0, 140), to: 'tasks', tag: 'task-' + t.id });
    const event = (what, more) => ({ what, name: user.name, at: Date.now(), ...more });
    const b = await readBody(req, 5000), t = p[1] && tasks.find(x => x.id === p[1]);
    if (POST && !p[1]) {
      const id = str(b.id, 40), text = str(b.text, 300);
      if (!/^[0-9a-f]{32}$/.test(id)) throw new Stop(400, 'Λάθος δεδομένα');
      if (!text) throw new Stop(400, 'Γράψε τι πρέπει να γίνει');
      if (!tasks.some(x => x.id === id)) { // a retry must not add it twice
        const to = b.to ? technician(b.to) : user.role !== 'engineer' ? { id: user.id, name: user.name } : null;
        const t = { id, ...place(b), text, by: user.name, byId: user.id, at: Date.now(), ...(to && { to }), history: [event('add'), ...(to && to.id !== user.id ? [event('assign', { to: to.name })] : [])] }, next = [...tasks, t];
        saveList('checklist.json', next); tasks = next; present(user, t.projectId); tell(t);
      }
      return { ok: true };
    }
    if (!t) throw new Stop(404, 'Δεν βρέθηκε. Ίσως έχει διαγραφεί.');
    let next;
    if (POST && p[2] === 'done') {
      if (!mine(t) || (!engineer && t.done && !slip(t))) throw new Stop(403, 'Δεν επιτρέπεται');
      if (!!b.done === !!t.done) return { ok: true };
      const { done, ...rest } = t;
      next = tasks.map(x => x === t ? { ...rest, ...(b.done && { done: { id: user.id, name: user.name, at: Date.now() } }), history: [...(t.history || [{ what: 'add', name: t.by, at: t.at }]), event(b.done ? 'done' : 'undo')] } : x);
    } else if (POST && p[2] === 'assign') { // to a technician, or from one to another
      if (!mine(t)) throw new Stop(403, 'Δεν επιτρέπεται');
      if (t.done) throw new Stop(400, 'Η εργασία έχει ήδη γίνει');
      const to = technician(b.to);
      if (t.to?.id === to.id) return { ok: true };
      const given = { ...t, to, history: [...(t.history || [{ what: 'add', name: t.by, at: t.at }]), event('assign', { ...(t.to && { from: t.to.name }), to: to.name })] };
      next = tasks.map(x => x === t ? given : x); saveList('checklist.json', next); tasks = next; tell(given);
      return { ok: true };
    } else if (req.method === 'DELETE') { // engineers remove any open task, the rest only their own; what is done stays in the history
      if (t.done) throw new Stop(403, 'Έχει γίνει και μένει στο ιστορικό');
      if (!engineer && t.byId !== user.id) throw new Stop(403, 'Δεν επιτρέπεται');
      next = tasks.filter(x => x !== t);
    }
    else throw new Stop(404, 'Δεν βρέθηκε');
    saveList('checklist.json', next); tasks = next;
    if (p[2] === 'done' && b.done) present(user, t.projectId);
    return { ok: true };
  }

  if (p[0] === 'materials') {
    if (GET) return engineer ? materials : materials.filter(m => m.by.id === user.id); // the others see only what they added themselves
    const b = await readBody(req, 5000), m = p[1] && materials.find(x => x.id === p[1]);
    if (POST && !p[1]) {
      const id = str(b.id, 40), name = str(b.name, 200), qty = str(b.qty, 30);
      if (qty && !/^\d{1,7}(,\d{1,3})?$/.test(qty)) throw new Stop(400, 'Στην ποσότητα γράψε μόνο αριθμό');
      if (!/^[0-9a-f]{32}$/.test(id)) throw new Stop(400, 'Λάθος δεδομένα');
      if (!name) throw new Stop(400, 'Γράψε ποιο υλικό λείπει');
      if (!materials.some(x => x.id === id)) {
        const where = place(b, true), { panel } = where;
        const next = [{ id, name, qty, ...where, by: { id: user.id, name: user.name }, at: Date.now(), status: 'open', replacement: '', history: [] }, ...materials];
        saveList('materials.json', next); materials = next;
        present(user, where.projectId);
        notify(responsible(where.projectId).filter(x => x !== user.id), { title: 'Λείπει υλικό' + (panel ? ': ' + panelName(where) : ''), body: user.name + ': ' + (qty ? qty + ' x ' : '') + name.slice(0, 140), to: 'materials' });
      }
      return { ok: true };
    }
    if (!m) throw new Stop(404, 'Δεν βρέθηκε. Ίσως έχει διαγραφεί.');
    let next;
    if (POST && p[2] === 'status') {
      onlyEngineer();
      const status = str(b.status, 20), swap = status === 'replace' || (status === 'ordered' && b.replacement !== undefined); // swap: a replacement is approved and, from the app, ordered at once
      const replacement = swap ? str(b.replacement, 200) : status === 'open' ? '' : m.replacement;
      if (!Object.hasOwn(MATERIAL, status)) throw new Stop(400, 'Λάθος δεδομένα');
      if (swap && !replacement) throw new Stop(400, 'Γράψε με τι αντικαθίσταται');
      next = materials.map(x => x === m ? { ...m, status, replacement, history: [...m.history, { status, replacement, name: user.name, at: Date.now() }] } : x);
      if (status !== 'open' && m.by.id !== user.id) notify([m.by.id], { title: MATERIAL[status] + ': ' + m.name.slice(0, 80), body: replacement ? 'Βάλε: ' + replacement : panelName(m), to: 'materials' });
    } else if (req.method === 'DELETE') {
      if (!engineer && !(m.by.id === user.id && m.status === 'open')) throw new Stop(403, 'Δεν επιτρέπεται');
      next = materials.filter(x => x !== m);
    } else throw new Stop(404, 'Δεν βρέθηκε');
    saveList('materials.json', next); materials = next;
    return { ok: true };
  }

  if (p[0] === 'technicians' && GET) return users.filter(u => u.role !== 'engineer' && !u.pending).map(u => ({ id: u.id, name: u.name, role: u.role })); // whom a task can be given to
  if (p[0] === 'leads' && GET) { onlyEngineer(); return users.filter(u => u.role === 'engineer' && !u.pending).map(u => ({ id: u.id, name: u.name })); }
  if (p[0] === 'chat') { // one room for all engineers, and one for each pair of people; technicians and quality control write only to engineers, not to each other
    const others = users.filter(u => !u.pending && u.id !== user.id && (engineer || u.role === 'engineer'));
    const seen = key => chat.read[user.id]?.[key] || 0;
    if (GET && !p[1]) return [...(engineer ? [{ id: 'all', name: 'Όλοι οι μελετητές' }] : []), ...others.map(u => ({ id: u.id, name: u.name, role: u.role, face: u.face || 0 }))].map(x => {
      const key = roomKey(user.id, x.id), list = chat.rooms[key] || [], last = list.at(-1);
      return { ...x, unread: list.filter(m => m.n > seen(key) && m.by.id !== user.id).length, last: last && { by: last.by, text: says(last).slice(0, 120), at: last.at } };
    });
    if (p[1] === 'all') onlyEngineer(); else if (!others.some(u => u.id === p[1])) throw new Stop(404, 'Δεν βρέθηκε');
    const key = roomKey(user.id, p[1]), list = chat.rooms[key] || [];
    if (GET && p[2]) { // a photo, only for those in the conversation
      const m = list.find(x => x.n === Number(p[2])), i = Number(p[3]);
      if (!m || !Number.isInteger(i) || i < 1 || i > (m.photos || 0)) throw new Stop(404, 'Δεν βρέθηκε');
      const data = await fs.promises.readFile(chatPic(m.n, i)).catch(() => { throw new Stop(404, 'Δεν βρέθηκε'); });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' });
      res.end(data); return undefined;
    }
    if (GET) { // the app asks only while the conversation is on screen, so this also marks it as read
      const last = list.at(-1)?.n || 0;
      if (last > seen(key)) saveChat({ ...chat, read: { ...chat.read, [user.id]: { ...chat.read[user.id], [key]: last } } });
      const after = Number(url.searchParams.get('after')) || 0;
      return list.filter(m => m.n > after).slice(-300);
    }
    if (POST) {
      const b = await readBody(req, 30e6), id = str(b.id, 40), text = str(b.text, 2000), photos = jpegs(b.photos);
      if (!/^[0-9a-f]{32}$/.test(id)) throw new Stop(400, 'Λάθος δεδομένα');
      if (!text && !photos.length) throw new Stop(400, 'Γράψε ένα μήνυμα ή βάλε φωτογραφία');
      const now = chat.rooms[key] || []; // read again: another message may have arrived meanwhile
      if (now.some(m => m.id === id && m.by.id === user.id)) return { ok: true };
      const n = chat.last + 1, m = { n, id, by: { id: user.id, name: user.name }, text, ...(photos.length && { photos: photos.length }), at: Date.now() }, full = [...now, m];
      photos.forEach((x, i) => save(chatPic(n, i + 1), x)); // the photos first, so a message never points at one that is missing
      saveChat({ ...chat, last: n, rooms: { ...chat.rooms, [key]: full.slice(-2000) } });
      for (const old of full.slice(0, -2000)) for (let i = 1; i <= (old.photos || 0); i++) fs.rmSync(chatPic(old.n, i), { force: true });
      const all = p[1] === 'all';
      notify(all ? others.filter(u => u.role === 'engineer').map(u => u.id) : [p[1]], { title: all ? user.name + ', σε όλους' : user.name, body: says(m).slice(0, 160), to: 'c-' + (all ? 'all' : user.id) });
      return { ok: true };
    }
    throw new Stop(404, 'Δεν βρέθηκε');
  }

  if (p[0] === 'requests') { // engineers see all of them, the others what they asked for
    if (GET) return engineer ? requests : requests.filter(x => x.from.some(y => y.id === user.id)).map(({ from, reports: all, panels, ...x }) => ({ ...x, from: from.filter(y => y.id === user.id), reports: all.filter(n => reports.get(n)?.by.id === user.id) }));
    const q = requests.find(x => x.id === p[1]);
    if (!q || req.method !== 'DELETE' || (!engineer && !q.from.some(y => y.id === user.id))) throw new Stop(404, 'Δεν βρέθηκε. Ίσως το έργο άνοιξε ήδη.');
    const from = engineer ? [] : q.from.filter(y => y.id !== user.id); // a technician takes back only his own
    saveRequests(from.length ? requests.map(x => x === q ? { ...q, from } : x) : requests.filter(x => x !== q));
    if (engineer) notify(q.from.map(y => y.id), { title: 'Δεν άνοιξε το έργο: ' + q.name, body: 'Από ' + user.name + '. Η αναφορά σου μένει κανονικά.', to: 'r-' + q.reports.at(-1) });
    return { ok: true };
  }

  if (p[0] === 'projects') {
    if (GET) return projects;
    onlyEngineer();
    if (POST && p[1] === 'read') { // the panels written in an order; only shown, the engineer saves the ones they want
      const { file } = await readBody(req, 21e6), data = Buffer.from(typeof file === 'string' ? file : '', 'base64');
      if (!data.subarray(0, 1024).includes('%PDF-')) throw new Stop(400, 'Αυτό το αρχείο δεν είναι PDF');
      if (data.includes('/Encrypt')) throw new Stop(400, 'Το PDF είναι κλειδωμένο με κωδικό και δεν διαβάζεται');
      let found = [];
      try { found = panelsOf(data).slice(0, 200); } catch (e) { console.error('PDF not read: ' + e.message); }
      if (!found.length) throw new Stop(400, 'Δεν βρέθηκαν πίνακες σε αυτό το αρχείο. Αν είναι σκαναρισμένο, δεν διαβάζεται.');
      return found;
    }
    const b = await readBody(req, 80000), x = p[1] && projects.find(y => y.id === p[1]);
    const goodName = v => {
      const name = str(v, 80);
      if (!name) throw new Stop(400, 'Γράψε το όνομα του έργου');
      if (projects.some(y => y !== x && !y.done && nameKey(y.name) === nameKey(name))) throw new Stop(409, 'Τρέχει ήδη έργο με αυτό το όνομα');
      return name;
    };
    const goodLead = id => {
      const u = users.find(y => y.id === id && y.role === 'engineer' && !y.pending);
      if (!u) throw new Stop(400, 'Διάλεξε υπεύθυνο μελετητή');
      return { id: u.id, name: u.name };
    };
    const goodLeads = ids => {
      const list = [...new Set((Array.isArray(ids) ? ids : []).slice(0, 100))].map(goodLead);
      if (!list.length) throw new Stop(400, 'Διάλεξε τουλάχιστον έναν μελετητή');
      return list;
    };
    const goodPanel = v => { // only the code, or {code,title,order}
      const o = v && typeof v === 'object' ? v : { code: v }, code = str(o.code, 80), title = str(o.title, 60), raw = str(o.order, 20).replace(/\s+/g, '');
      if (!code && (title || raw)) throw new Stop(400, 'Γράψε τον κωδικό του πίνακα');
      if (raw && !/^[TΤtτ]?\d{5}$/.test(raw)) throw new Stop(400, 'Η τεχνική εντολή γράφεται με Τ και 5 ψηφία, π.χ. Τ12345');
      return { code, title, order: raw && 'Τ' + raw.slice(-5) };
    };
    const goodPanels = list => { // the codes, and what else is known about each
      const out = [];
      for (const v of (Array.isArray(list) ? list : []).slice(0, 1000)) { const n = goodPanel(v); if (n.code && !out.some(y => nameKey(y.code) === nameKey(n.code))) out.push(n); }
      if (out.length > 200) throw new Stop(400, 'Έως 200 πίνακες');
      return { panels: out.map(y => y.code), details: out.filter(y => y.title || y.order) };
    };
    if (POST && !p[1]) {
      const id = str(b.id, 40);
      if (!/^[0-9a-f]{32}$/.test(id)) throw new Stop(400, 'Λάθος δεδομένα');
      if (!projects.some(y => y.id === id)) {
        const next = [{ id, name: goodName(b.name), ...goodPanels(b.panels), leads: goodLeads(b.leadIds), techs: [], at: Date.now() }, ...projects];
        saveList('projects.json', next); projects = next;
        answerRequests(next[0], str(b.request, 40), user);
      }
      return { ok: true };
    }
    if (!x || x.deleted) throw new Stop(404, 'Δεν βρέθηκε. Ίσως έχει διαγραφεί.');
    if (POST) {
      const next = { ...x };
      let from = x;
      if ('name' in b) next.name = goodName(b.name);
      if ('addLead' in b && !x.leads.some(u => u.id === b.addLead)) next.leads = [...x.leads, goodLead(b.addLead)];
      if ('removeLead' in b) {
        next.leads = x.leads.filter(u => u.id !== b.removeLead);
        if (!next.leads.length) throw new Stop(400, 'Το έργο χρειάζεται τουλάχιστον έναν μελετητή. Τσέκαρε πρώτα κάποιον άλλον.');
      }
      if ('addPanel' in b) {
        const n = goodPanel(b.addPanel);
        if (!n.code) throw new Stop(400, 'Γράψε τον κωδικό του πίνακα');
        next.panels = goodPanels([...x.panels, n.code]).panels;
        if (n.title || n.order) next.details = [...(x.details || []), n];
        if (next.panels.length === x.panels.length) throw new Stop(409, 'Ο πίνακας υπάρχει ήδη στο έργο');
      }
      if ('setPanel' in b) { // code, name and technical order of a panel already there; was: the code it had
        const n = goodPanel(b.setPanel), was = str(b.setPanel?.was, 80) || n.code, known = n.title || n.order ? [n] : [];
        if (!x.panels.includes(was)) throw new Stop(404, 'Δεν βρέθηκε ο πίνακας');
        if (!n.code) throw new Stop(400, 'Γράψε τον κωδικό του πίνακα');
        next.panels = x.panels.map(y => y === was ? n.code : y);
        next.details = [...(x.details || []).filter(y => y.code !== was && y.code !== n.code), ...known];
        if (n.code !== was) { // what was sent under the old code follows; the project comes last, so if a file cannot be written, saving again finishes the rest
          if (x.panels.some(y => y !== was && nameKey(y) === nameKey(n.code))) throw new Stop(409, 'Υπάρχει ήδη πίνακας με αυτόν τον κωδικό');
          const here = y => y.projectId === x.id && y.panel === was, move = y => here(y) ? { ...y, panel: n.code } : y;
          from = { ...x, details: [...(x.details || []).filter(y => y.code !== n.code), ...known] }; saveProject(x, from); // the text copies look the name up here
          for (const r of [...reports.values()].filter(here)) { const moved = move(r); saveReport(moved); reports.set(r.number, moved); }
          if (tasks.some(here)) { const all = tasks.map(move); saveList('checklist.json', all); tasks = all; }
          if (materials.some(here)) { const all = materials.map(move); saveList('materials.json', all); materials = all; }
        }
      }
      if ('removePanel' in b) { next.panels = x.panels.filter(y => y !== b.removePanel); next.details = (x.details || []).filter(y => y.code !== b.removePanel); }
      if ('removeTech' in b) next.techs = x.techs.filter(y => y.id !== b.removeTech);
      if ('done' in b) { if (b.done) next.done = Date.now(); else { goodName(x.name); delete next.done; } }
      saveProject(from, next);
      return { ok: true };
    }
    if (req.method === 'DELETE') {
      if ([...reports.values(), ...tasks, ...materials].some(y => y.projectId === x.id)) {
        saveProject(x, { ...x, done: x.done || Date.now(), deleted: { name: user.name, at: Date.now() } }); // only hidden: what was sent for it still needs its name, panels and people
        return { ok: true };
      }
      const next = projects.filter(y => y !== x);
      saveList('projects.json', next); projects = next;
      return { ok: true };
    }
    throw new Stop(404, 'Δεν βρέθηκε');
  }

  if (p[0] === 'colleagues' && GET) { // what technicians and quality control see in "Atoma": everyone's profile and running projects, engineers first
    const order = ['engineer', 'quality', 'technician'];
    return users.filter(u => !u.pending && u.id !== user.id).sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role))
      .map(u => ({ id: u.id, name: u.name, role: u.role, phone: u.phone || '', face: u.face || 0, projects: projects.filter(x => !x.done && (u.role === 'engineer' ? x.leads.some(l => l.id === u.id) : x.techs.some(t => t.id === u.id))).map(x => x.name) }));
  }
  if (p[0] === 'users') {
    onlyEngineer();
    if (GET) return users.map(u => ({ id: u.id, name: u.name, role: u.role, phone: u.phone || '', face: u.face || 0, pending: !!u.pending, active: sessions.some(x => x.userId === u.id), alerts: subs.some(x => x.userId === u.id) }));
    const u = users.find(x => x.id === p[1]);
    if (!u) throw new Stop(404, 'Δεν βρέθηκε');
    if (POST && p[2] === 'approve') {
      const b = await readBody(req, 1000);
      if (!u.pending) return { ok: true };
      u.role = goodRole(b.role); delete u.pending;
      savePrivate('users.json', users);
      return { ok: true };
    }
    if (POST && p[2] === 'code') return { code: newCode(u), name: u.name };
    if (req.method === 'DELETE') {
      if (u.id === user.id) throw new Stop(400, 'Δεν μπορείς να αφαιρέσεις τον εαυτό σου');
      users = users.filter(x => x !== u); sessions = sessions.filter(x => x.userId !== u.id); subs = subs.filter(x => x.userId !== u.id);
      savePrivate('users.json', users); savePrivate('sessions.json', sessions); savePrivate('subscriptions.json', subs);
      kept = kept.filter(x => x.userId !== u.id); savePrivate('kept.json', kept);
      removeFace(u);
      return { ok: true };
    }
  }

  if (p[0] === 'push' && POST) {
    if (p[1] === 'test') return { sent: await notify([user.id], { title: 'Οι ειδοποιήσεις λειτουργούν', body: 'Θα σε ειδοποιούμε εδώ.', to: '' }) };
    if (p[1] === 'subscribe') {
      const { sub } = await readBody(req, 5000);
      let host = ''; try { const u = new URL(sub.endpoint); if (u.protocol === 'https:' && !u.port) host = u.hostname; } catch {}
      if (!PUSH_HOSTS.test(host) || typeof sub.keys?.p256dh !== 'string' || typeof sub.keys?.auth !== 'string') throw new Stop(400, 'Η συσκευή δεν υποστηρίζεται');
      subs = subs.filter(x => x.sub.endpoint !== sub.endpoint && x.session !== s.hash);
      subs.push({ userId: user.id, session: s.hash, sub: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } } });
      savePrivate('subscriptions.json', subs);
      return { ok: true };
    }
  }
  throw new Stop(404, 'Δεν βρέθηκε');
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) {
      const out = await api(req, res, url);
      if (out !== undefined) { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(out)); }
      return;
    }
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!['GET', 'HEAD'].includes(req.method) || !publicFiles.has(name)) throw new Stop(404, 'Δεν βρέθηκε');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(fs.readFileSync(path.join(PUBLIC, name)));
  } catch (e) {
    if (!(e instanceof Stop)) console.error(e);
    if (res.headersSent) return res.end();
    res.writeHead(e instanceof Stop ? e.code : 500, { 'Content-Type': 'application/json', ...(e.code === 413 ? { Connection: 'close' } : {}) });
    res.end(JSON.stringify({ error: e instanceof Stop ? e.message : 'Κάτι πήγε στραβά. Δοκίμασε ξανά.' }));
  }
});
server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `\nPort ${PORT} is in use. The app is probably already running in another window.\n` : e);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log('\nPanel changes is running. Keep this window open.\n');
  console.log('  On this PC:       http://localhost:' + PORT);
  console.log('  Reports saved in: ' + DATA);
  if (!CONTACT.includes('@')) console.log('  Note: put your email in settings.txt (contact_email), Apple and Google ask for a contact for notifications.');
  const first = users.find(u => u.role === 'engineer' && !u.pending);
  if (TRIAL) console.log('\n  TRIAL: sign in with the buttons under the sign-in form. Nothing here touches the real app.');
  else if (!first) {
    setupCode = [...crypto.randomBytes(8)].map(b => LETTERS[b & 31]).join('');
    console.log(`\n  First start: open the app, press "Neos xristis" (new user) and enter`);
    console.log(`  this setup code: ${setupCode.slice(0, 4)}-${setupCode.slice(4)}   (it makes you the engineer)`);
  } else if (process.argv.includes('--code') || !first.password) {
    console.log(`\n  Sign in as:         ${first.name}\n  Temporary password: ${newCode(first)}   (works once, then you choose your own)`);
  }
  console.log('');
});

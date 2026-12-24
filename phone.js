// Far Desk on the iPhone: a web app on the Home Screen. The keys of the pairings are kept by the phone in a form that
// even this page cannot read out (only use).
import { h, icon, toast, sheet } from './ui/dom.js';
import { card, addSheet, wakeVia, WAKING } from './ui/computers.js';
import { Boards } from './core/mqtt.js';
import { Presence } from './core/viewer.js';
import { lockSecret, hex, unhex, random, b64, unb64 } from './core/crypto.js';
import { SessionUI } from './ui/session.js';

const db = await new Promise((yes, no) => { const r = indexedDB.open('far-desk', 1); r.onupgradeneeded = () => r.result.createObjectStore('computers', { keyPath: 'id' }); r.onsuccess = () => yes(r.result); r.onerror = () => no(r.error); }).catch(() => null);
const tx = (mode, f) => new Promise((yes, no) => { const t = db.transaction('computers', mode), r = f(t.objectStore('computers')); t.oncomplete = () => yes(r?.result); t.onerror = t.onabort = () => no(t.error); });
const kind = /iPad|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1 ? 'iPad' : /iPhone/.test(navigator.userAgent) ? 'iPhone' : 'Phone', home = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let did = localStorage.getItem('did'); if (!did) localStorage.setItem('did', did = hex(random(8)));
const list = document.getElementById('list'), place = document.getElementById('s'), awake = new Map(); let computers = db ? await tx('readonly', o => o.getAll()) : [], ui = null, boards, presence;
const line = () => (boards ||= new Boards());
async function look() { if (!computers.length) return; presence ||= new Presence(line(), (id, on, info) => { awake.set(id, on); if (Array.isArray(info?.more)) take(id, info.more); const c = computers.find(x => x.id === id); if (on === true && c) { c.seen = Date.now(); if (Array.isArray(info?.macs)) c.macs = info.macs.slice(0, 6).map(String); tx('readwrite', o => o.put(c)).catch(() => {}); } if (!ui) draw(); }); await presence.set(computers); }
const watch = () => { if (document.visibilityState === 'visible') { boards?.kick(); if (!ui) presence?.start(); } else presence?.stop(); };
async function change(f) { await tx('readwrite', f); computers = await tx('readonly', o => o.getAll()); await (presence ? presence.set(computers) : look()); watch(); draw(); }

/** The master computer hands over the computers it controls, so the phone needs only one code. */
let taking = false;
async function take(from, list) {
  if (taking) return; taking = true;
  try {
    const good = list.slice(0, 20).filter(x => /^[0-9a-f]{16}$/.test(x?.id) && /^[0-9a-f]{64}$/.test(x.secret)), fresh = good.filter(x => !computers.some(c => c.id === x.id));
    if (fresh.length) { const rows = []; for (const x of fresh) rows.push({ id: x.id, name: String(x.name || 'Computer').slice(0, 60), os: x.os === 'win' ? 'win' : 'mac', did: String(x.did || ''), secret: await lockSecret(unhex(x.secret)), at: Date.now() }); await change(o => { let r; for (const x of rows) { for (const c of computers) if (x.did && c.did === x.did) o.delete(c.id); r = o.put(x); } return r; }); toast(rows.map(r => r.name).join(', ') + (rows.length > 1 ? ' were added' : ' was added')); }
    await presence.send(from, { type: 'moreok', ids: good.map(x => x.id) });
  } finally { taking = false; }
}
function add() {
  addSheet({ boards: line, both: false, me: () => ({ name: kind, os: 'phone', did }), done: async c => { const same = computers.filter(x => c.did && x.did === c.did); const secret = await lockSecret(c.secret); await change(o => { for (const x of same) o.delete(x.id); return o.put({ id: c.id, name: c.name, os: c.os, did: c.did, secret, at: Date.now() }); }); navigator.storage?.persist?.().catch(() => {}); } });
}
function open(c) {
  presence.stop(); list.hidden = true;
  ui = new SessionUI(place, { presence, computer: { ...c }, env: { os: 'phone', shareClip: false, readClip, writeClip: (t, pic) => (pic ? navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([unb64(pic)], { type: 'image/png' }) })]) : navigator.clipboard.writeText(t)), saver, learned: i => { if (i.os !== c.os) change(o => o.put({ ...c, os: i.os })); }, onClose: () => { ui = null; place.className = ''; list.hidden = false; draw(); watch(); } } });
}
/** The iPhone asks for permission at every look, so this looks only once. */
async function readClip() {
  if (!navigator.clipboard.read) { const s = await navigator.clipboard.readText(); return { s, mark: s }; }
  const [i] = await navigator.clipboard.read(), has = t => i?.types.includes(t), blob = has('text/plain') ? null : has('image/png') ? await i.getType('image/png') : null;
  if (blob) return blob.size > 8e6 ? { s: '', large: true } : { s: '', pic: b64(new Uint8Array(await blob.arrayBuffer())), mark: 'pic' }; const s = has('text/plain') ? await (await i.getType('text/plain')).text() : ''; return { s, mark: s };
}
/** A file that came over waits here until it is saved: the iPhone only opens its save sheet after a tap. */
async function saver(name) { const parts = []; return { write: async b => { parts.push(b); }, done: async ok => { if (!ok) return null; const f = new File(parts, name); parts.length = 0; return { save: async () => { try { if (navigator.canShare?.({ files: [f] })) return await navigator.share({ files: [f] }); } catch (e) { if (e.name === 'AbortError') return; } const u = URL.createObjectURL(f), a = h('a', { href: u, download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); } }; } }; }
function draw() {
  const how = () => sheet('Put it on the Home Screen', h('ol.steps', {}, h('li', {}, 'Tap the Share button of Safari.'), h('li', {}, 'Choose “Add to Home Screen”.'), h('li', {}, 'Open Far Desk from there, and only then add your computers. Safari and the Home Screen app keep separate lists.')));
  list.replaceChildren(h('main.pocket', {}, h('header', {}, h('h1', {}, 'My computers'), computers.length > 0 && h('button.main.row', { onclick: add }, icon('plus'), 'Add')), !db && h('p.bad', {}, 'This browser window does not let Far Desk remember anything. Private browsing does that.'),
    !home && h('div.need', {}, h('b', {}, 'First put Far Desk on the Home Screen'), h('span', {}, 'There it fills the whole screen and remembers your computers.'), h('div', {}, h('button', { onclick: how }, 'Show me how'))),
    computers.length ? h('div.grid', {}, [...computers].sort((a, b) => a.at - b.at).map(c => card(c, awake.get(c.id), { open: () => open(c), rename: n => n.trim() && change(o => o.put({ ...c, name: n.trim() })), forget: async () => { await presence?.send(c.id, { type: 'forget' }); await change(o => o.delete(c.id)); },
      wake: c.macs?.length && computers.length > 1 ? async () => { const n = await wakeVia(presence, c, awake); toast(n ? WAKING : 'To wake it, another of your computers has to be awake in the same network.', 7000); } : null }))) : h('div.empty', {}, h('h2', {}, 'Add your first computer'), h('ol.steps', {}, h('li', {}, 'Open Far Desk on the Mac or PC.'), h('li', {}, 'Press “Add a device”. It shows a code.'), h('li', {}, 'Type that code here.')), h('div', {}, h('button.main', { onclick: add }, 'Type the code')))));
}
document.addEventListener('visibilitychange', watch); addEventListener('online', () => boards?.kick()); draw(); await look(); watch(); setInterval(() => { if (!ui && !document.querySelector('dialog[open]') && document.visibilityState === 'visible') draw(); }, 60000);
if ('serviceWorker' in navigator && !location.search.includes('nosw')) navigator.serviceWorker.register('sw.js').catch(() => {}); if (location.hash === '#test') window.fdTest = { add, open, get ui() { return ui; }, computers: () => computers };

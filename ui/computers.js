// "My computers": the cards, and the box where a code is typed. Shared by the window on the computer and the iPhone.
import { h, icon, desk, toast, sheet, sure } from './dom.js';
import { readCode, prettyCode } from '../core/crypto.js';
import { pairWith } from '../core/pair.js';
const ago = t => { const m = (Date.now() - t) / 60000; return m < 2 ? 'just now' : m < 90 ? Math.round(m) + ' minutes ago' : m < 2880 ? Math.round(m / 60) + ' hours ago' : Math.round(m / 1440) + ' days ago'; };

/** `on`: true awake, false silent, 'gone' this device was removed over there, undefined not known yet. `wake` may be missing. */
export function card(c, on, { open, rename, forget, wake }) {
  const more = () => { const i = h('input', { value: c.name, maxlength: '60', 'aria-label': 'Name' }), d = sheet(c.name, h('form.field', { onsubmit: e => { e.preventDefault(); rename(i.value); d.close(); } }, h('small', {}, 'Name'), h('div.row', {}, i, h('button.main', { type: 'submit' }, 'Rename'))),
    h('div.row', {}, h('span.grow.soft', {}, 'Take it off this list. This device can then no longer use it, until it is added again with a new code.'), h('button.quiet.bad', { onclick: async () => { if (await sure(`Remove ${c.name} from this list?`, 'Remove')) { forget(); d.close(); } } }, 'Remove'))); };
  return h('div.pc', {}, h('button.round', { 'aria-label': 'Options for ' + c.name, onclick: more }, icon('more')), desk(c.os, on === true), h('div.txt', {}, h('h3', {}, c.name), h('small', {}, on === true ? 'Awake' : on === 'gone' ? 'This device was removed there. Add it again with a new code.' : on === false ? 'Not reachable' + (c.seen ? ', last seen ' + ago(c.seen) : '') : 'Looking…')),
    on === 'gone' ? h('button.quiet', { onclick: forget }, 'Take it off the list') : on !== false ? h('button.main', { onclick: open }, 'Connect') : wake ? h('div.row', {}, h('button.main', { onclick: wake }, 'Wake it'), h('button.quiet', { onclick: open }, 'Connect')) : h('button.quiet', { onclick: open }, 'Try anyway'));
}
/** The sheet for adding a computer. `done(entry)` stores it. */
export function addSheet({ boards, me, both, done }) {
  const input = h('input.codein', { placeholder: 'XXXX-XXXX-XXXX', autocomplete: 'off', autocapitalize: 'characters', spellcheck: false, maxlength: '20', 'aria-label': 'Code' }), note = h('p.soft', { role: 'status' }, 'On the other computer open Far Desk and press “Add a device”. It shows this code.'), stop = new AbortController(); let back = both;
  input.addEventListener('input', () => { const raw = input.value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 12), at = input.selectionStart === input.value.length; const v = raw.replace(/(.{4})(?=.)/g, '$1-'); if (at) input.value = v; });
  const go = h('button.main', { type: 'submit' }, 'Add'), form = h('form.stack', { onsubmit: async e => {
    e.preventDefault(); const code = readCode(input.value); if (!code) { note.textContent = 'A code has 12 letters and digits. Please check it.'; note.className = 'bad'; return input.focus(); }
    note.className = 'soft'; note.textContent = 'Looking for that computer…'; go.disabled = input.disabled = true;
    try { const c = await pairWith({ boards: boards(), code, me: await me(), back, signal: stop.signal }); await done(c); d.close(); toast(`${c.name} was added`); }
    catch (x) { if (x.message === 'stopped') return; console.warn('pairing', x.message); note.className = 'bad'; note.textContent = { 'no-answer': 'No computer answered. Is the code still on its screen, exactly like this?', offline: 'This device is not online.' }[x.message] || 'That did not work. Please try once more.'; go.disabled = input.disabled = false; }
  } }, input, both && h('label.toggle', {}, h('span', {}, h('b', {}, 'Both ways'), h('small', {}, 'That computer may use this one too')), h('input', { type: 'checkbox', checked: true, role: 'switch', onchange: e => { back = e.target.checked; } })), note, go);
  const d = sheet('Add a computer', form); d.addEventListener('close', () => stop.abort()); input.value = ''; input.focus(); return d;
}
/** Asks every computer that is awake to wake the sleeping one: the signal only works inside its own network. */
export async function wakeVia(presence, c, awake) { let n = 0; for (const [id, on] of awake) if (on === true && id !== c.id) { n++; await presence.send(id, { type: 'wake', macs: c.macs }); } return n; }
export const WAKING = 'Wake signal sent. This can take a minute. It works when that computer sleeps in the same network as one that is awake.';
export { prettyCode };

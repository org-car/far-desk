/** h('button.big', { onclick }, 'text', child) */
export function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.'), el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (k === 'style') el.style.cssText = v; else if (k in el && typeof v !== 'string') el[k] = v; else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter(x => x !== null && x !== undefined && x !== false)); return el;
}
export const $ = (s, r = document) => r.querySelector(s);
const P = {
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6 10h.01M9 10h.01M12 10h.01M15 10h.01M18 10h.01M6 14h.01M18 14h.01M9 14h6"/>',
  keys: '<path d="M9 9h6v6H9zM9 9H7a2 2 0 1 1 2-2zM15 9V7a2 2 0 1 1 2 2zM15 15h2a2 2 0 1 1-2 2zM9 15v2a2 2 0 1 1-2-2z"/>',
  files: '<path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.5h8.5A1.5 1.5 0 0 1 21 10v7.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/>',
  more: '<path d="M4 8h9M17 8h3M4 16h3M11 16h9"/><circle cx="15" cy="8" r="2"/><circle cx="9" cy="16" r="2"/>',
  end: '<path d="M7 7l10 10M17 7L7 17"/>', full: '<path d="M8 4H4v4M16 4h4v4M8 20H4v-4M16 20h4v-4"/>',
  pad: '<path d="M6 3.5l12 8.7-5.3.9-2.7 5z"/>', touch: '<path d="M9 12V5.5a1.5 1.5 0 0 1 3 0V11l5 1.3a2 2 0 0 1 1.5 2.3l-.8 4.4H10l-3.7-5a1.5 1.5 0 0 1 2.2-2z"/>',
  clip: '<rect x="5" y="4.5" width="14" height="16" rx="2"/><path d="M9 3h6v3.5H9z"/>',
  up: '<path d="M12 19V6M6.5 11.5L12 6l5.5 5.5"/>', down: '<path d="M12 5v13M6.5 12.5L12 18l5.5-5.5"/>', back: '<path d="M14.5 5.5L8 12l6.5 6.5"/>', plus: '<path d="M12 5v14M5 12h14"/>', file: '<path d="M6 3h8l4 4v14H6zM14 3v4h4"/>', phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
};
export function icon(name) { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'icon'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = P[name] || ''; return s; }
/** A little desk: the screen is lit when that computer is awake. */
export function desk(os, on) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 120 78'); s.setAttribute('class', 'desk' + (on ? ' on' : '')); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<radialGradient id="glow"><stop class="g1" offset=".35"/><stop class="g2" offset="1"/></radialGradient><ellipse class="glow" cx="60" cy="38" rx="72" ry="48" fill="url(#glow)"/>' + (os === 'mac'
    ? '<rect class="case" x="25" y="8" width="70" height="47" rx="5"/><rect class="screen" x="29" y="12" width="62" height="39" rx="2"/><path class="case" d="M14 57h92l-3.5 5.5a4 4 0 0 1-3.4 1.9H20.9a4 4 0 0 1-3.4-1.9z"/>'
    : '<rect class="case" x="18" y="6" width="84" height="50" rx="4"/><rect class="screen" x="22" y="10" width="76" height="42" rx="1.5"/><path class="case" d="M53 56h14l2 9H51zM42 65h36v3.5H42z"/>');
  return s;
}
export const size = n => (n < 1000 ? n + ' B' : n < 1e6 ? Math.round(n / 1e3) + ' KB' : n < 1e9 ? (n / 1e6).toFixed(n < 1e7 ? 1 : 0) + ' MB' : (n / 1e9).toFixed(1) + ' GB');
let toastTimer; export function toast(text, ms = 3200) { let t = $('.toast'); if (!t) { t = h('div.toast', { role: 'status' }); document.body.append(t); } t.textContent = text; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms); }
/** Asks before something that cannot be undone. */
export function sure(text, yes) {
  return new Promise(done => { const d = h('dialog.sheet.small', { onclose: () => { d.remove(); done(d.returnValue === 'yes'); } }, h('p', {}, text), h('div.row.end', {}, h('button.quiet', { onclick: () => d.close('no') }, 'Cancel'), h('button.danger', { onclick: () => d.close('yes') }, yes))); document.body.append(d); d.showModal(); });
}
export function sheet(title, ...kids) { const d = h('dialog.sheet', { onclose: () => d.remove(), onclick: e => { if (e.target === d) d.close(); } }, h('header', {}, h('h2', {}, title), h('button.round', { 'aria-label': 'Close', onclick: () => d.close() }, icon('end'))), h('div.body', {}, kids)); document.body.append(d); d.showModal(); return d; }
export function toggle(label, note, on, change) { const i = h('input', { type: 'checkbox', role: 'switch', checked: !!on, onchange: () => change(i.checked) }); return h('label.toggle', {}, h('span', {}, h('b', {}, label), note && h('small', {}, note)), i); }

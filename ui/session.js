// The screen of the other computer, with everything around it. The same code runs in the window on a Mac or PC
// (mouse and real keyboard) and on the iPhone (fingers).
//
// env: { os, readClip() -> { s, pic, mark, large }, writeClip(text, picture) -> mark, saver(name, size, sub), newFolder(name),
//        onClose(), learned(info), shareClip, reveal(where) }
import { Session } from '../core/viewer.js';
import { h, icon, desk, size, sure, toast } from './dom.js';
import { KeySender, SoftKeys, diff, COMBO_NAMES } from './keys.js';
import { Touch } from './touch.js';
import { Transfers, sort, picked } from './transfers.js';

const ENDS = {
  'no-answer': n => [`${n} does not answer`, 'It may be asleep, switched off or without internet.'],
  'no-path': n => [`No way through to ${n}`, `Both sides are online, but their networks do not let them connect directly. Try again once or twice. If that does not help, set up the relay on ${n}: Far Desk, Settings, Away from home.`],
  refused: n => [`${n} said no`, 'Nobody agreed there, or this device was removed from its list.'], busy: n => [`${n} is busy`, 'Four devices are using it already.'],
  dropped: n => [`The line to ${n} was lost`, 'It could not be opened again.'], closed: n => ['Session ended', `It was ended on ${n}.`], error: () => ['That did not work', 'Something went wrong while connecting.'],
};
const QUALITIES = [['auto', 'Automatic'], ['sharp', 'Sharpest'], ['smooth', 'Smoothest'], ['saver', 'Save data']];
const FILL = '\u00a0'.repeat(24);          // so that deleting on the phone always has something to delete
const pref = { get: k => { try { return JSON.parse(localStorage.getItem('fd.' + k)); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem('fd.' + k, JSON.stringify(v)); } catch {} } };

export class SessionUI {
  constructor(root, { presence, computer, env }) {
    Object.assign(this, { root, computer, env, presence }); this.z = 1; this.pan = [0, 0]; this.cur = [0.5, 0.5]; this.off = new AbortController(); this.info = null;
    this.fingers = matchMedia('(pointer: coarse)').matches; this.#build(); this.#listen(); this.#open();
  }
  // ---- connection
  #open() {
    const wants = pref.get('wants.' + this.computer.id) || {};
    this.session = new Session({ presence: this.presence, id: this.computer.id, wants, on: {
      state: (s, why) => this.#state(s, why), video: st => this.#media(st),
      hello: i => this.#hello(i), message: m => this.#message(m), chunk: (r, b) => this.files.chunk(r, b) } });
    this.files = new Transfers(this.session, { saver: this.env.saver, newFolder: this.env.newFolder, onChange: () => this.#jobs() });
    const send = m => this.session.send(m); this.soft = new SoftKeys(send, m => this.#mods(m)); this.keys = new KeySender(send, { mine: this.env.os === 'win' ? 'win' : 'mac', theirs: this.computer.os === 'win' ? 'win' : 'mac' }); this.session.start();
  }
  #state(s, why) {
    const n = this.computer.name; this.up = s === 'up'; this.badge.hidden = s !== 'weak'; if (s === 'weak') { this.badge.textContent = 'Weak line…'; return; }
    if (s === 'up') { this.veil.hidden = true; this.dark = false; return; }
    if (s === 'again') this.files?.dropped();
    if (s !== 'ended') return this.#veil({ calling: `Calling ${n}…`, connecting: 'Opening the line…', waiting: `Waiting for somebody at ${n} to allow it…`, again: 'Trying again…' }[s] || '', '', [['Cancel', () => this.close()]], true);
    this.files.dropped(); this.#pop(null); if (why === 'you') return;
    const [t, p] = (ENDS[why] || ENDS.error)(n); this.#veil(t, p, [['Try again', () => { this.session = null; this.#open(); }, 'main'], ['Close', () => this.close()]]);
  }
  #veil(title, text, buttons = [], calling = false, more = null) { this.veil.replaceChildren(h(calling ? 'div.calling' : 'div', {}, desk(this.computer.os, false)), h('h2', {}, title), text && h('p', {}, text), ...[more].flat().filter(Boolean), h('div.row', {}, buttons.map(([t, f, c]) => h('button.' + (c || 'quiet'), { onclick: f }, t)))); this.veil.classList.toggle('solid', !!this.lockShown); this.veil.hidden = false; }
  #hello(i) {
    this.info = i; this.screen = i.screen; this.quality = i.quality; this.computer.os = i.os === 'win' ? 'win' : 'mac'; this.keys.theirs = this.computer.os; this.env.learned?.(i);
    this.root.classList.toggle('win', i.os === 'win'); if (this.sound) this.session.send({ t: 'sound', on: true });
    if (i.canSee === false) this.#veil(`${i.name} does not show its screen yet`, 'On that Mac open Far Desk and press Allow next to “Show the screen”.', [['Close', () => this.close()]]); else if (i.canControl === false) toast('You can look, but not click yet: on that Mac open Far Desk and press Allow next to “Use mouse and keyboard”.', 8000);
    if (i.locked) this.#locked(true); else { this.lockShown = false; if (i.os === 'win' && i.feat >= 4) this.session.send({ t: 'door' }); } this.#share();
    if (this.fingers && !pref.get('knows')) { pref.set('knows', true); toast('Slide to move the pointer, tap to click, hold for the right button. Two fingers scroll, pinch to zoom.', 9000); }
  }
  #message(m) {
    if (this.files.message(m)) return;
    if (m.t === 'clip') this.#clip(m); else if (m.t === 'clipok') toast('The picture can be pasted there now.');
    else if (m.t === 'screens') { this.info.screens = m.screens; this.screen = m.screen; this.#refresh(); } else if (m.t === 'dark') { this.dark = true; setTimeout(() => { if (this.dark && this.up && this.veil.hidden) { this.badge.hidden = false; this.badge.textContent = 'Waiting for the picture…'; } }, 1500); }
    else if (m.t === 'light') { this.dark = false; this.badge.hidden = true; } else if (m.t === 'locked') this.#locked(m.on); else if (m.t === 'door') { this.door = m; if (this.lockShown) this.#signIn(); } else if (m.t === 'unlocked') this.#signedIn(m); else if (m.t === 'nosound') { this.sound = false; this.voice.pause(); toast('That computer cannot send its sound.'); this.#refresh(); }
  }
  /** A locked Mac takes its password like any other text; Windows only through the helper that was set up there. */
  #locked(on) {
    if (!on) { if (this.lockShown) { this.lockShown = false; this.veil.hidden = true; } return; }
    this.lockShown = true; const n = this.computer.name;
    if (this.info?.os === 'win') {
      if (!(this.info.feat >= 4)) return this.#veil(`${n} is locked`, 'The Far Desk on that PC is too old to sign in from here. It updates itself within a few hours; then try again.', [['Close', () => this.close()]]);
      this.#veil(`${n} is locked`, 'Looking at its sign-in screen…', [['Close', () => this.close()]]); return this.session.send({ t: 'door' });
    }
    const pw = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Password of that Mac', 'aria-label': 'Password of that Mac' });
    const go = e => { e.preventDefault(); const s = pw.value; pw.value = ''; if (!s) return; this.session.send({ t: 'key', k: 'Shift', c: 'ShiftLeft', d: true }); this.session.send({ t: 'key', k: 'Shift', c: 'ShiftLeft', d: false }); setTimeout(() => { this.session.send({ t: 'text', s }); this.session.send({ t: 'key', k: 'Enter', c: 'Enter', d: true, once: true, m: {} }); }, 900); };
    this.#veil(`${n} is locked`, 'Type its password to unlock it. It goes straight to that Mac and is not kept.', [['See the screen', () => { this.veil.hidden = true; }], ['Close', () => this.close()]], false, h('form.row', { onsubmit: go }, pw, h('button.main', { type: 'submit' }, 'Unlock'))); if (!this.fingers) pw.focus();
  }
  /** User name and password for a locked Windows PC. `said`: what came of the last try. */
  #signIn(said) {
    const n = this.computer.name, d = this.door || {}, close = ['Close', () => this.close()], again = ['Try again', () => this.#locked(true)];
    if (!d.ready) return this.#veil(`${n} is locked`, 'To sign in from here, that PC needs one step first: open Far Desk on it, go to Settings and press “Set up” next to “Sign in from afar”. Windows asks for an administrator there. Do it at the PC, or once with Remote Desktop.', [again, close]);
    if (d.what === 'away') return this.#veil(`Somebody else is using ${n}`, 'Another person is signed in at its screen. When they lock it or sign out, you can sign in from here.', [again, close]);
    const key = 'user.' + this.computer.id, field = (label, p) => { const i = h('input', { 'aria-label': label, placeholder: label, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: false, ...p }); return i; };
    const user = field('User name', { type: 'text', value: pref.get(key) || d.user || '' }), pw = field('Password', { type: 'password' }), go = h('button.main', { type: 'submit' }, 'Sign in');
    const send = e => { e.preventDefault(); if (!pw.value) return pw.focus(); const u = user.value.trim(); if (u && u !== d.user) pref.set(key, u); else pref.set(key, null); const ok = this.session.send({ t: 'unlock', user: u, pw: pw.value }); pw.value = ''; if (!ok) return; this.signing = true; this.#veil(`Signing in on ${n}…`, 'This takes a few seconds.', [close], true); };
    this.#veil(`${n} is locked`, said?.text || 'Sign in with the user name and password of that PC. They go straight to it and the password is not kept.', [close], false, [said?.pic && h('img.shot', { alt: `The sign-in screen of ${n}`, src: 'data:image/jpeg;base64,' + said.pic }), h('form.stack', { onsubmit: send }, user, pw, go)]);
    if (said) this.veil.querySelector('p').classList.add('bad'); if (!this.fingers) (user.value ? pw : user).focus();
  }
  #signedIn(m) {
    this.signing = false; if (!this.lockShown) return; const n = this.computer.name;
    if (m.why === 'ok' || m.why === 'open') return this.#veil('Signed in', 'The picture comes in a moment…', [['Close', () => this.close()]], true);
    if (m.why === 'missing') this.door = {}; if (m.why === 'away') this.door = { ...this.door, what: 'away' };
    this.#signIn({ pic: m.pic, text: { no: `${m.text || 'Windows did not accept that.'} If that PC normally asks for a PIN, type the PIN as the password.`, other: `Far Desk on that PC belongs to ${m.text}. Sign in with that user name.`, user: 'That PC also asks for the user name.', none: `${n} has no screen to sign in on right now.`, old: 'The helper on that PC is too old. Press “Set up” again there: Far Desk, Settings, “Sign in from afar”.' }[m.why] || (m.pic ? 'That did not work. This is what the PC shows now:' : 'That did not work. Try once more.') });
  }
  close() { if (this.closed) return; this.closed = true; this.off.abort(); clearInterval(this.tick); this.wake?.release?.().catch(() => {}); this.keys?.blur(); this.session?.end(); this.video.srcObject = this.voice.srcObject = null; this.root.replaceChildren(); this.env.onClose(); }
  /** Picture and sound each get their own element: when the loudspeaker of this device fails, an element that plays both stops for good, and the picture with it. */
  #media(st) {
    for (const [el, tracks] of [[this.video, st.getVideoTracks()], [this.voice, st.getAudioTracks()]]) if (tracks[0] && el.srcObject?.getTracks()[0] !== tracks[0]) el.srcObject = new MediaStream([tracks[0]]);
    this.#play();
  }
  #play() { this.video.play().catch(() => {}); if (this.sound) this.voice.play().catch(() => {}); }
  // ---- page
  #build() {
    this.voice = h('audio');
    this.video = h('video', { muted: true, autoplay: true }); this.video.setAttribute('playsinline', ''); this.video.playsInline = true; this.ring = h('div.ring', { hidden: true }); this.stage = h('div.stage', {}, this.video, this.ring);
    this.veil = h('div.veil', { hidden: true }); this.badge = h('div.badge', { hidden: true }); this.pop = h('div.pop', { hidden: true }); this.kb = h('textarea.kb', { autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', spellcheck: false, tabindex: '-1', 'aria-label': 'Type on the other computer' }); this.kb.setAttribute('spellcheck', 'false');
    const b = (name, label, f) => { const x = h('button', { 'aria-label': label, title: label, onclick: f }, icon(name)); (this.btns ||= {})[name] = x; return x; };
    this.bar = h('div.bar', { role: 'toolbar', 'aria-label': 'Session' }, !this.fingers && h('span.name', {}, this.computer.name), this.fingers && b('keyboard', 'Keyboard', () => (this.typing ? this.kb.blur() : this.kb.focus({ preventScroll: true }))), this.fingers && b('pad', 'Mouse or finger', () => this.#mode()),
      b('keys', 'Shortcuts', () => this.#pop('keys')), b('files', 'Files', () => this.#pop('files')), b('more', 'Screen, quality and sound', () => this.#pop('more')), !this.fingers && b('full', 'Full screen', () => this.#full()), b('end', 'End session', () => this.close()));
    const k = (t, f, id) => h('button', { onpointerdown: e => e.preventDefault(), onclick: f, 'data-m': id }, t), mod = (t, m) => k(t, () => this.soft.toggle(m), m), key = (t, c) => k(t, () => this.soft.key(c));
    this.row = h('div.softkeys', { hidden: true }, key('esc', 'Escape'), key('tab', 'Tab'), mod('ctrl', 'ctrl'), mod('alt', 'alt'), mod('cmd', 'meta'), mod('shift', 'shift'), key('←', 'ArrowLeft'), key('↑', 'ArrowUp'), key('↓', 'ArrowDown'), key('→', 'ArrowRight'), key('del', 'Delete'), key('home', 'Home'), key('end', 'End'), key('pg↑', 'PageUp'), key('pg↓', 'PageDown'), Array.from({ length: 12 }, (_, i) => key('F' + (i + 1), 'F' + (i + 1))));
    this.root.className = 'session ' + (this.fingers ? 'fingers' : 'mouse'); this.root.replaceChildren(this.stage, this.badge, this.veil, this.pop, this.row, this.kb, this.bar);
    if (this.fingers) { this.touchMode = pref.get('fingers') || 'mouse'; this.#modeIcon(); }
  }
  #listen() {
    const o = { signal: this.off.signal }, on = (t, n, f, x = {}) => t.addEventListener(n, f, { ...o, ...x }); const relay = () => this.layout();
    on(window, 'resize', relay); if (window.visualViewport) { on(visualViewport, 'resize', relay); on(visualViewport, 'scroll', relay); } on(this.video, 'resize', relay); on(this.video, 'loadedmetadata', relay);
    on(this.root, 'contextmenu', e => { if (!e.target.closest('input')) e.preventDefault(); }); for (const g of ['gesturestart', 'gesturechange']) on(document, g, e => e.preventDefault(), { passive: false });
    this.#mouse(on); this.#keyboard(on); if (this.fingers) this.#touch(on); this.#dropping(on);
    on(document, 'visibilitychange', () => { if (document.visibilityState === 'visible') { this.presence.boards.kick(); this.session?.wake(); this.#play(); this.#stay(); this.#share(); } else this.keys?.blur(); });
    for (const el of [this.video, this.voice]) on(el, 'error', () => setTimeout(() => { const st = el.srcObject; if (this.closed || !st) return; el.srcObject = null; el.srcObject = st; this.#play(); }, 1000));
    this.tick = setInterval(() => this.#stats(), 2000); this.#stay();
  }
  async #stay() { try { this.wake = await navigator.wakeLock?.request('screen'); } catch {} }
  // ---- picture
  room() { const v = this.fingers ? window.visualViewport : null, W = v?.width || innerWidth, H = v?.height || innerHeight; if (!this.fingers) return { x: 0, y: 0, w: W, h: H }; const wide = this.root.classList.contains('wide'), typing = this.typing, b = this.bar.getBoundingClientRect(); return { x: 0, y: v?.offsetTop || 0, w: wide && !typing ? W - b.width : W, h: H - (typing ? this.row.offsetHeight : wide ? 0 : b.height) }; }
  layout() {
    if (this.closed) return; if (this.fingers) { this.root.classList.toggle('wide', innerWidth > innerHeight); const v = window.visualViewport; if (this.typing && v) this.row.style.top = v.offsetTop + v.height - this.row.offsetHeight + 'px'; }
    const r = this.r = this.room(), vw = this.video.videoWidth || 1600, vh = this.video.videoHeight || 1000, f = Math.min(r.w / vw, r.h / vh); this.w = vw * f * this.z; this.h = vh * f * this.z; this.video.style.width = vw * f + 'px'; this.video.style.height = vh * f + 'px';
    const keep = (p, room, len) => (len <= room ? (room - len) / 2 : Math.min(0, Math.max(room - len, p))); this.pan = [keep(this.pan[0], r.w, this.w), keep(this.pan[1], r.h, this.h)];
    this.video.style.transform = `translate(${r.x + this.pan[0]}px, ${r.y + this.pan[1]}px) scale(${this.z})`; this.ring.style.transform = `translate(${r.x + this.pan[0] + this.cur[0] * this.w}px, ${r.y + this.pan[1] + this.cur[1] * this.h}px)`;
  }
  spot(x, y) { const r = this.r || this.room(), c = v => Math.max(0, Math.min(1, v)); return [c((x - r.x - this.pan[0]) / this.w), c((y - r.y - this.pan[1]) / this.h)]; }
  #point(x, y) { this.cur = [x, y]; this.session?.point(x, y); }
  #button(b, d) { this.keys?.flush && this.keys.alt && this.keys.flush(); this.session?.send({ t: 'btn', b, d: d ? 1 : 0, x: this.cur[0], y: this.cur[1], n: this.session.seq }); }
  #mouse(on) {
    let hide; const show = y => { if (this.fingers) return; if (y < 60) { this.bar.classList.add('show'); clearTimeout(hide); hide = null; } else if (!hide && this.pop.hidden) hide = setTimeout(() => { this.bar.classList.remove('show'); hide = null; }, 900); };
    this.bar.classList.add('show'); hide = setTimeout(() => { hide = null; this.bar.classList.remove('show'); }, 4000);
    // While it moves, the pointer is this computer's own and follows the hand at once. When it rests, the one in the picture has arrived
    // and shows its real shape, so ours becomes a small dot.
    let rest; const moving = () => { clearTimeout(rest); this.root.classList.remove('rest'); rest = setTimeout(() => this.root.classList.add('rest'), 700); };
    on(window, 'pointermove', e => { if (e.pointerType === 'touch') return; show(e.clientY); moving(); if (e.target === this.video || e.target === this.stage || this.held) this.#point(...this.spot(e.clientX, e.clientY)); });
    on(this.stage, 'pointerdown', e => { if (e.pointerType === 'touch') return; e.preventDefault(); if (document.activeElement !== this.kb) document.activeElement?.blur?.(); this.#pop(null); this.held = (this.held || 0) + 1; this.stage.setPointerCapture(e.pointerId); this.cur = this.spot(e.clientX, e.clientY); this.#button(e.button, true); });
    // with a second button held, the browser reports it as a move: compare what is pressed instead
    let was = 0; const BIT = [[1, 0], [4, 1], [2, 2], [8, 3], [16, 4]]; on(this.stage, 'pointermove', e => { if (e.pointerType === 'touch') return; if (this.held) for (const [bit, b] of BIT) if ((e.buttons ^ was) & bit && was) this.#button(b, e.buttons & bit); was = e.buttons; });
    const up = e => { if (e.pointerType === 'touch' || !this.held) return; this.held = 0; was = 0; this.cur = this.spot(e.clientX, e.clientY); this.#button(e.button < 0 ? 0 : e.button, false); }; on(this.stage, 'pointerup', up); on(this.stage, 'pointercancel', up);
    on(this.stage, 'wheel', e => { e.preventDefault(); if (e.ctrlKey && !this.keys?.sent?.size) return; const k = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1; this.session?.send({ t: 'wheel', dx: e.deltaX * k, dy: e.deltaY * k }); }, { passive: false });
  }
  #touch(on) {
    const t = this.touch = new Touch({ move: (x, y) => { this.#point(x, y); this.#follow(); }, button: (b, d) => this.#button(b, d), click: b => { this.#button(b, true); this.#button(b, false); }, wheel: (dx, dy) => this.session?.send({ t: 'wheel', dx, dy }), pan: (x, y) => { this.pan[0] += x; this.pan[1] += y; this.layout(); },
      zoom: (f, x, y) => { const [u, v] = this.spot(x, y), r = this.r; this.z = Math.max(1, Math.min(8, this.z * f)); this.layout(); this.pan = [x - r.x - u * this.w, y - r.y - v * this.h]; this.layout(); }, spot: (x, y) => this.spot(x, y), pic: () => [this.w || 1, this.h || 1], buzz: () => navigator.vibrate?.(12) }, { mode: this.touchMode });
    const pts = e => [...e.targetTouches].map(p => [p.clientX, p.clientY]); this.ring.hidden = this.touchMode !== 'mouse';
    for (const [n, f] of [['touchstart', 'start'], ['touchmove', 'move'], ['touchend', 'end']]) on(this.stage, n, e => { e.preventDefault(); if (n === 'touchstart') this.#pop(null); t[f](pts(e), e.timeStamp); }, { passive: false }); on(this.stage, 'touchcancel', () => t.reset());
  }
  /** Zoomed in, the picture moves along so the pointer stays in sight. */
  #follow() { const r = this.r; if (!r) return; for (const [i, room, len] of [[0, r.w, this.w], [1, r.h, this.h]]) { const p = this.pan[i] + this.cur[i] * len, m = room * 0.18; if (len > room) { if (p < m) this.pan[i] += m - p; else if (p > room - m) this.pan[i] -= p - room + m; } } this.layout(); }
  #mode() { this.touchMode = this.touchMode === 'mouse' ? 'finger' : 'mouse'; pref.set('fingers', this.touchMode); this.touch.mode = this.touchMode; this.#modeIcon(); this.ring.hidden = this.touchMode !== 'mouse'; toast(this.touchMode === 'mouse' ? 'Mouse: slide to move the pointer, tap to click' : 'Finger: tap where you want to click, slide to scroll'); }
  #modeIcon() { this.btns.pad.replaceChildren(icon(this.touchMode === 'mouse' ? 'pad' : 'touch')); }
  // ---- typing
  #keyboard(on) {
    const mine = () => { const a = document.activeElement; return this.up && this.veil.hidden && !document.querySelector('dialog[open]') && (!a || a === document.body || a === this.stage || (!a.matches('input, textarea') && !this.pop.contains(a) && !this.bar.contains(a))); };
    on(window, 'keydown', e => { if (e.key === 'Escape' && !this.pop.hidden) { this.#pop(null); e.preventDefault(); return; } if (document.activeElement === this.kb) return this.#hard(e); if (!mine()) return; e.preventDefault(); this.keys.down(e); });
    on(window, 'keyup', e => { if (document.activeElement === this.kb || !this.keys) return; this.keys.up(e); }); on(window, 'blur', () => { this.keys?.blur(); this.touch?.reset(); if (this.up && !this.fingers && this.env.shareClip && this.info?.feat >= 2) this.session.send({ t: 'copy', quiet: true }); }); on(window, 'focus', () => this.#share());
    let text = FILL; const fresh = () => { text = FILL; this.kb.value = FILL; this.kb.setSelectionRange(FILL.length, FILL.length); };
    on(this.kb, 'focus', () => { this.typing = true; this.btns.keyboard?.classList.add('on'); this.row.hidden = false; this.#pop(null); fresh(); setTimeout(() => this.layout(), 60); setTimeout(() => this.layout(), 400); });
    on(this.kb, 'blur', () => { this.typing = false; this.btns.keyboard?.classList.remove('on'); this.row.hidden = true; setTimeout(() => this.layout(), 60); });
    on(this.kb, 'input', e => { const now = this.kb.value; this.soft.typed(diff(text, now)); text = now; if (!e.isComposing && (now.length < 6 || now.length > 400 || now.endsWith('\n'))) fresh(); });
  }
  /** A real keyboard joined to the phone: the keys that leave no text behind. */
  #hard(e) { if (['Escape', 'Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Delete'].includes(e.key)) { e.preventDefault(); this.session?.send({ t: 'key', k: e.key, c: e.key, d: true, once: true, m: { ...this.soft.mods, shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey } }); } else if ((e.metaKey || e.ctrlKey) && e.key.length === 1) { e.preventDefault(); this.keys.down(e); } }
  #mods(m) { for (const b of this.row.querySelectorAll('[data-m]')) { b.classList.toggle('on', !!m[b.dataset.m]); b.setAttribute('aria-pressed', !!m[b.dataset.m]); } }
  /** What was copied here can be pasted there. On the iPhone this needs a tap, because the phone asks each time. */
  async #share() { if (this.fingers || !this.env.shareClip || !this.up && !this.info) return; try { await this.#lend(false); } catch {} }
  async #lend(asked) {
    const c = await this.env.readClip(), old = !(this.info?.feat >= 2); if (!c.s && !c.pic) return asked && toast(c.large ? 'That picture is too large to copy over. Send it as a file.' : 'Nothing is copied here.');
    if (!asked && c.mark === this.clipSeen) return; if (c.pic && old) return asked && toast(`Pictures need the newest Far Desk on ${this.computer.name} too.`);
    this.clipSeen = c.mark; this.session.send(c.pic ? { t: 'clip', s: '', pic: c.pic } : { t: 'clip', s: c.s }); if (asked) toast(c.pic ? 'The picture is on its way.' : 'Copied over. Paste it there.');
  }
  /** Something copied over there. Unasked it only comes when sharing is on. */
  async #clip({ s, pic, asked, large, off }) {
    if (!asked && (this.fingers || !this.env.shareClip)) return; const n = this.computer.name;
    if (!s && !pic) return asked && toast(off ? `${n} does not share what is copied there. Switch it on there in Settings.` : large ? 'That picture is too large to copy over. Get it as a file.' : 'Nothing is copied over there.');
    try { this.clipSeen = await this.env.writeClip(s, pic) ?? s; if (asked) toast(pic ? 'The picture is copied here.' : 'Copied here.'); } catch { if (asked) { this.clipWait = [s, pic]; toast('Tap “Copy from there” once more.'); } }
  }
  async #full() { if (document.fullscreenElement) return document.exitFullscreen(); try { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); await navigator.keyboard?.lock?.(); toast('Hold Esc to leave full screen'); } catch (e) { console.warn('full screen', e.message); } }
  // ---- panels
  #pop(what) { const same = this.open === what && !this.pop.hidden; for (const [n, b] of Object.entries(this.btns)) if (['keys', 'files', 'more'].includes(n)) b.classList.toggle('on', n === what && !same); this.bar.classList.toggle('open', !!what && !same); if (!what || same) { this.pop.hidden = true; this.open = null; return; } if (this.typing) this.kb.blur(); this.open = what; this.pop.hidden = false; this.#refresh(true); }
  #refresh(first) { if (!this.open || !this.info) { if (first && this.open) this.pop.replaceChildren(h('p.soft', {}, 'Not connected yet.')); return; } if (this.open === 'more') this.#more(); else if (this.open === 'keys') this.#combos(); else if (first) this.#files(); }
  #combos() {
    const send = n => async () => { if (n === 'lock' && this.info.os === 'win' && !this.door?.ready && !(await sure('Signing in from here is not set up on that PC. It can then only be unlocked at the computer itself.', 'Lock it'))) return; this.session.send({ t: 'combo', name: n }); if (!this.fingers) this.#pop(null); }; const paste = () => this.#lend(true).catch(() => toast('This device did not allow it.'));
    this.pop.replaceChildren(h('div', {}, h('h3', {}, 'Shortcuts'), h('div.chips', {}, COMBO_NAMES[this.computer.os].map(([n, t]) => h('button', { onclick: send(n) }, t)))), h('div', {}, h('h3', {}, 'Copied text and pictures'), h('div.chips', {}, h('button', { onclick: paste }, 'Send mine over'), h('button', { onclick: () => { if (this.clipWait) { const w = this.clipWait; this.clipWait = null; return this.env.writeClip(...w).then(() => toast('Copied here.'), () => toast('This device did not allow it.')); } this.session.send({ t: 'copy' }); } }, 'Copy from there'))));
  }
  #more() {
    const keep = () => pref.set('wants.' + this.computer.id, { screen: this.screen, quality: this.quality }), i = this.info; const chip = (t, on, f) => h('button', { onclick: f, 'aria-pressed': String(!!on), class: on ? 'on' : null }, t);
    this.pop.replaceChildren(...[i.screens.length > 1 && h('div', {}, h('h3', {}, 'Screen'), h('div.chips', {}, i.screens.map(s => chip(s.name + (s.main ? ' (main)' : ''), s.id === this.screen, () => { this.screen = s.id; this.session.send({ t: 'screen', id: s.id }); keep(); this.#more(); })))),
      h('div', {}, h('h3', {}, 'Picture'), h('div.chips', {}, QUALITIES.map(([q, t]) => chip(t, q === this.quality, () => { this.quality = q; this.session.send({ t: 'quality', q }); keep(); this.#more(); })))),
      h('div', {}, h('h3', {}, 'Sound'), h('div.chips', {}, chip('Off', !this.sound, () => this.#hear(false)), chip('On', this.sound, () => this.#hear(true)))), this.line = h('p.soft', {}, this.lineText || 'Measuring…')].filter(Boolean));
  }
  #hear(on) { this.sound = on; if (!on) this.voice.pause(); this.#play(); this.session.send({ t: 'sound', on }); this.#more(); }
  async #stats() {
    if (!this.up) return; const s = await this.session?.stats().catch(() => null); if (!s?.at) return; const p = this.prev; this.prev = s; const rate = p && s.bytes >= p.bytes ? (s.bytes - p.bytes) * 8 / (s.at - p.at) / 1000 : 0;
    this.lineText = [s.w ? `${s.w} × ${s.h}` : '', `${Math.round(s.fps)} pictures a second`, `${s.ms} ms`, `${rate.toFixed(1)} Mbit/s`, s.path === 'relay' ? 'through the relay' : 'direct'].filter(Boolean).join(' · '); if (this.open === 'more' && this.line) this.line.textContent = this.lineText;
  }
  #files() {
    this.names = h('div.names'); this.where = h('b', {}, ''); this.goUp = h('button.round', { 'aria-label': 'Up one folder', onclick: () => this.#look(this.upTo) }, icon('back')); this.jobBox = h('div.stack');
    const pick = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => { this.#put([...pick.files]); pick.value = ''; } });
    const folder = !this.fingers && h('input', { type: 'file', hidden: true, onchange: () => { const f = picked(folder.files); folder.value = ''; if (f) this.#putFolder(f); else toast('This folder is empty.'); } }); if (folder) folder.webkitdirectory = true;
    this.pop.replaceChildren(h('div.path', {}, this.goUp, this.where, h('button.quiet', { onclick: () => pick.click() }, this.fingers ? 'Send a file' : 'Send files'), folder && h('button.quiet', { onclick: () => folder.click() }, 'Folder'), pick, folder || ''), this.names, this.jobBox); this.#look(this.path || ''); this.#jobs();
  }
  async #look(p, quiet) {
    if (!quiet) this.names.replaceChildren(h('p.soft', {}, 'Looking…')); let l; try { l = await this.files.look(p); } catch { return this.names.replaceChildren(h('p.soft', {}, 'No answer. Try once more.')); } if (this.open !== 'files') return;
    if (quiet && l.path !== this.path) return; this.path = l.path; this.upTo = l.up; this.goUp.disabled = l.up === null; this.where.textContent = l.path ? l.path.split(/[\\/]/).filter(Boolean).pop() || l.path : this.computer.name; this.where.title = l.path;
    const row = (f, b) => (f.dir && l.path && !this.fingers && this.info.feat >= 2 ? h('div.pair', {}, b, h('button.round', { 'aria-label': `Get the folder ${f.name}`, title: 'Get this folder', onclick: () => this.files.getFolder(f.path, f.name) }, icon('down'))) : b);
    this.names.replaceChildren(...(l.items.length ? l.items.map(f => row(f, h('button', { onclick: () => (f.dir ? this.#look(f.path) : this.files.get(f.path, f.name, f.size)), title: f.dir ? 'Open' : 'Get this file' }, icon(f.dir ? 'files' : 'file'), h('span.grow', {}, f.name), f.dir ? '' : h('small', {}, size(f.size))))) : [h('p.soft', {}, l.error || 'Nothing in here.')]));
  }
  /** Files go into the folder that is open in the panel, otherwise into Downloads. */
  #put(list) { for (const f of list) this.files.put(f, this.#into()); }
  #into() { return this.open === 'files' && this.path ? this.path : null; }
  #putFolder(f) { if (!(this.info?.feat >= 2)) return toast(`Folders need the newest Far Desk on ${this.computer.name} too.`); this.files.putFolder(f.name, f.list, this.#into()); }
  #jobs() {
    const l = this.files?.list || []; const last = l[0]; if (last?.state !== 'going' && last && last !== this.told && this.open !== 'files') { this.told = last; toast(last.state === 'done' ? (last.way === 'out' ? `${last.name} is there now` : `${last.name} has arrived`) : `${last.name}: ${last.text}`); } if (this.open !== 'files' || !this.jobBox) return;
    const sent = l.filter(j => j.way === 'out' && j.state === 'done').length; if (sent !== this.sentSeen) { this.sentSeen = sent; if (sent && this.path) { clearTimeout(this.again); this.again = setTimeout(() => this.open === 'files' && this.#look(this.path, true), 200); } }
    this.jobBox.replaceChildren(...l.slice(0, 6).map(j => h('div.job', {}, h('div.row', {}, icon(j.way === 'in' ? 'down' : 'up'), h('span.grow', {}, j.name + (j.count > 1 ? ` (${j.count} files)` : '')), j.state === 'going' ? h('button.quiet', { onclick: () => this.files.stop(j) }, 'Stop') : j.state === 'failed' ? h('small.bad', {}, j.text) : j.way === 'in' && j.result?.save ? h('button.main', { onclick: () => j.result.save() }, 'Save') : j.way === 'in' && this.env.reveal ? h('button.quiet', { onclick: () => this.env.reveal(j.result) }, 'Show') : h('small', {}, 'Done')), j.state === 'going' && h('progress', { max: Math.max(1, j.size), value: j.done }))));
  }
  #dropping(on) {
    let sign; const has = e => [...(e.dataTransfer?.types || [])].includes('Files'), gone = () => { sign?.remove(); sign = null; }; on(window, 'dragover', e => { e.preventDefault(); if (has(e) && this.up && !sign) { sign = h('div.drop', {}, `Drop to send to ${this.computer.name}`); this.root.append(sign); } }); on(window, 'dragleave', e => { if (!e.relatedTarget) gone(); });
    on(window, 'drop', async e => {
      e.preventDefault(); gone(); if (!this.up) return; const items = [...(e.dataTransfer?.items || [])].filter(i => i.kind === 'file').map(i => ({ entry: i.webkitGetAsEntry?.(), file: i.getAsFile() })); if (!items.length) return; if (this.open !== 'files') this.#pop('files');
      try { const { files, folders } = await sort(items); this.#put(files); for (const f of folders) this.#putFolder(f); } catch (x) { console.warn('drop', x); toast(x.message || 'This could not be read.'); }
    });
  }
}

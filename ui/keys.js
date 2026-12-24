// What is typed here -> what the other computer should do. No page needed, so it can be tested on its own.
const MOD = { ShiftLeft: 'shift', ShiftRight: 'shift', ControlLeft: 'ctrl', ControlRight: 'ctrl', AltLeft: 'alt', AltRight: 'alt', MetaLeft: 'meta', MetaRight: 'meta' };

/** A real keyboard. Cmd on a Mac and Ctrl on Windows are the same thing to the fingers, so they are exchanged. */
export class KeySender {
  constructor(send, { mine, theirs }) { this.send = send; this.mine = mine; this.theirs = theirs; this.alt = null; this.altSent = false; this.altUsed = false; this.altgr = false; this.sent = new Set(); }
  code(c) {
    if (this.mine === 'mac' && this.theirs === 'win') return { MetaLeft: 'ControlLeft', MetaRight: 'ControlRight' }[c] || c;
    if (this.mine === 'win' && this.theirs === 'mac') return { ControlLeft: 'MetaLeft', ControlRight: 'MetaRight', MetaLeft: 'ControlLeft', MetaRight: 'ControlRight' }[c] || c;
    return c;
  }
  mods(e) {
    let { ctrlKey: ctrl, metaKey: meta } = e; if (this.altgr) ctrl = false;
    if (this.mine === 'mac' && this.theirs === 'win') { ctrl = ctrl || meta; meta = false; } else if (this.mine === 'win' && this.theirs === 'mac') [ctrl, meta] = [meta, ctrl];
    return { shift: !!e.shiftKey, ctrl: !!ctrl, alt: !!e.altKey && !this.altgr, meta: !!meta };
  }
  #put(k, c, d, more) { this.send({ t: 'key', k, c, d, ...more }); }
  /** Alt is only passed on once it is clear that it is not being used to write a sign like @ or €. */
  flush() { if (this.alt && !this.altSent) { this.altSent = true; this.#put('Alt', this.alt, true); } this.altUsed = true; }
  down(e) {
    if (e.isComposing || !e.code || ['Dead', 'Process', 'Unidentified', 'CapsLock'].includes(e.key)) return;
    const code = this.code(e.code);
    if (MOD[e.code]) {
      if (e.key === 'AltGraph') { this.altgr = true; const c = this.code('ControlLeft'); if (this.sent.delete(c)) this.#put('Control', c, false); return; }   // Windows sends Ctrl+Alt for AltGr
      if (e.repeat) return;
      if (MOD[code] === 'alt') { this.alt = code; this.altSent = this.altUsed = false; return; }
      this.sent.add(code); return this.#put(e.key, code, true);
    }
    const sign = [...e.key].length === 1;
    if (sign && e.key !== ' ' && !e.metaKey && (this.altgr || (this.mine === 'mac' && e.altKey && !e.ctrlKey))) { this.altUsed = true; return this.#put(e.key, code, true, { m: {}, typed: true }); }
    if (this.alt) this.flush();
    const m = this.mods(e);
    // a Mac never reports letting go of a key while Cmd is held, so such a key is pressed and released in one go
    if (this.mine === 'mac' && e.metaKey) return this.#put(e.key, code, true, { m, once: true });
    this.sent.add(code); this.#put(e.key, code, true, { m });
  }
  up(e) {
    const code = this.code(e.code);
    if (e.key === 'AltGraph' || (this.altgr && e.code === 'AltRight')) { this.altgr = false; return; }
    if (MOD[code] === 'alt' && this.alt) { if (!this.altUsed) this.flush(); if (this.altSent) this.#put('Alt', this.alt, false); this.alt = null; return; }
    if (this.sent.delete(code)) this.#put(e.key, code, false);
  }
  /** The window lost the keyboard: nothing may stay pressed over there. */
  blur() { this.sent.clear(); this.alt = null; this.altgr = false; this.send({ t: 'release' }); }
}

/** What changed in the hidden text box -> signs to delete and signs to add. Works with dictation and accents too. */
export function diff(was, now) {
  const a = [...was], b = [...now]; let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return { back: a.length - i, add: b.slice(i).join('') };
}
/** The keyboard of the phone, with keys that stay down for one sign (Ctrl, Cmd...). */
export class SoftKeys {
  constructor(send, onMods = () => {}) { this.send = send; this.mods = {}; this.onMods = onMods; }
  toggle(m) { if (this.mods[m]) delete this.mods[m]; else this.mods[m] = true; this.onMods(this.mods); }
  #done() { if (Object.keys(this.mods).length) { this.mods = {}; this.onMods(this.mods); } }
  key(code) { this.send({ t: 'key', k: code, c: code, d: true, once: true, m: { ...this.mods } }); this.#done(); }
  typed({ back, add }) {
    for (let i = 0; i < back; i++) this.key('Backspace');
    for (const part of add.split(/(\n)/)) {
      if (!part) continue; if (part === '\n') { this.key('Enter'); continue; }
      const m = this.mods, held = Object.keys(m).some(x => x !== 'shift');
      if (held) { const [first, ...rest] = [...part]; this.send({ t: 'key', k: first, c: '', d: true, once: true, m: { ...m } }); this.#done(); if (rest.length) this.send({ t: 'text', s: rest.join('') }); }
      else { this.send({ t: 'text', s: m.shift ? part.toUpperCase() : part }); this.#done(); }
    }
  }
}
export const COMBO_NAMES = {
  mac: [['search', 'Spotlight'], ['apps', 'Switch app'], ['windows', 'Mission Control'], ['desktop', 'Show desktop'], ['copy', 'Copy'], ['paste', 'Paste'], ['cut', 'Cut'], ['undo', 'Undo'], ['all', 'Select all'], ['save', 'Save'], ['find', 'Find'], ['close', 'Close window'], ['quit', 'Quit app'], ['forcequit', 'Force quit'], ['shot', 'Screenshot'], ['lock', 'Lock it']],
  win: [['start', 'Start'], ['search', 'Search'], ['apps', 'Switch app'], ['windows', 'Task view'], ['desktop', 'Show desktop'], ['copy', 'Copy'], ['paste', 'Paste'], ['cut', 'Cut'], ['undo', 'Undo'], ['all', 'Select all'], ['save', 'Save'], ['find', 'Find'], ['files', 'File Explorer'], ['close', 'Close tab'], ['quit', 'Close app'], ['forcequit', 'Task Manager'], ['shot', 'Screenshot'], ['lock', 'Lock it']],
};

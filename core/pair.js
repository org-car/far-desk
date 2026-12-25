// Pairing: how two devices come to share a secret.
//
// The computer shows a 12-letter code that works once and for ten minutes. The code itself never travels: both
// sides turn it into a meeting place and a key (slowly, so it cannot be guessed), swap fresh public keys there,
// and mix the result with the code. What they end up with is the lasting secret of this pairing.

import { Seal, newCode, newExchange, exchange, b64, unb64, hex, random } from './crypto.js';

export const CODE_MINUTES = 10;
const clean = (s, n = 60) => String(s || '').replace(/[\u0000-\u001f<>]/g, '').slice(0, n).trim();
export function cleanWho(w) {
  // did: a random number each device gives itself, so pairing the same one again replaces its old entry
  return { name: clean(w?.name) || 'A device', os: ['mac', 'win', 'phone', 'web'].includes(w?.os) ? w.os : 'web', did: /^[0-9a-f]{8,32}$/.test(w?.did) ? w.did : '' };
}

/** The computer's side: show a code, wait for one device. */
export class PairHost {
  constructor({ boards, me, onPaired, onEnd, rounds, minutes = CODE_MINUTES }) {
    Object.assign(this, { boards, me, onPaired, onEnd: onEnd || (() => {}), rounds });
    this.code = newCode(); this.until = Date.now() + minutes * 60000;
    this.timer = setTimeout(() => this.stop('expired'), minutes * 60000);
  }
  async start() {
    this.seal = await Seal.forCode(this.code, 'h', this.rounds);
    if (this.over) return this;
    this.boards.on(this.seal.inbox, d => this.#note(d));
    return this;
  }
  async #note(d) {
    const m = await this.seal.open(d);
    if (!m || m.type !== 'pair' || this.over) return;
    if (this.done) {                       // the same device asking again: our answer got lost
      if (m.pub === this.done.pub) this.boards.post(this.seal.outbox, await this.seal.close(this.done.reply));
      return;
    }
    if (this.busy) return;
    this.busy = true;
    try {
      const theirs = unb64(m.pub), mine = await newExchange();
      const secret = await exchange(mine, theirs, this.seal.codeKey, theirs, mine.pub);
      const back = m.back ? await exchange(mine, theirs, this.seal.codeKey, theirs, mine.pub, true) : null;
      const id = hex(random(8)), who = cleanWho(m.who);
      const reply = { type: 'paired', to: m.pub, pub: b64(mine.pub), id, who: this.me() };
      this.done = { pub: m.pub, reply };
      await this.onPaired({ id, ...who, secret: hex(secret), at: Date.now() },
        back && { id: id + 'b', ...who, secret: hex(back), at: Date.now() });
      this.boards.post(this.seal.outbox, await this.seal.close(reply));
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.stop('paired'), 30000);   // stay a moment in case the answer got lost
      this.onEnd('paired', who);
    } catch (e) { this.done = null; console.warn('pairing', e); } finally { this.busy = false; }
  }
  stop(why = 'stopped') {
    if (this.over) return;
    this.over = true; clearTimeout(this.timer);
    if (this.seal) this.boards.off(this.seal.inbox);
    if (!this.done) this.onEnd(why);
  }
}

/** The other side: type the code. Gives { id, name, os, secret, back? } or throws. */
export async function pairWith({ boards, code, me, back = false, rounds, seconds = 40, signal }) {
  const seal = await Seal.forCode(code, 'v', rounds), mine = await newExchange(), pub = b64(mine.pub);
  let stop;
  try {
    const m = await new Promise((yes, no) => {
      boards.on(seal.inbox, async d => { const x = await seal.open(d); if (x?.type === 'paired' && x.to === pub) yes(x); });
      const ask = async () => boards.post(seal.outbox, await seal.close({ type: 'pair', pub, who: me, back }), 3000);
      ask(); const t = setInterval(ask, 2500);
      const end = setTimeout(() => no(new Error(boards.up ? 'no-answer' : 'offline')), seconds * 1000);
      signal?.addEventListener('abort', () => no(new Error('stopped')));
      stop = () => { clearInterval(t); clearTimeout(end); };
    });
    const theirs = unb64(m.pub);
    const make = r => exchange(mine, theirs, seal.codeKey, mine.pub, theirs, r);
    return { id: String(m.id), ...cleanWho(m.who), secret: await make(false), back: back ? await make(true) : null, at: Date.now() };
  } finally { stop?.(); boards.off(seal.inbox); }
}

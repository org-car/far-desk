// Messages on the control line. One message may not be larger than 256 KB, and a large one would hold up the mouse.
// So large ones (a long folder, a copied picture) travel in parts, with room in between for everything else.
export const PART = 24000, MOST = 12e6;

export class Wire {
  /** `max`: larger ones are cut. Far Desk 1.0 cannot put parts together, so until the other end says it can, only the largest are. */
  constructor(ch, max = 80000) { this.ch = ch; this.max = max; this.n = 0; this.line = Promise.resolve(); this.half = new Map(); }
  get open() { return this.ch.readyState === 'open'; }
  send(m) {
    if (!this.open) return false;
    const s = JSON.stringify(m); if (s.length <= this.max) { this.ch.send(s); return true; }
    if (s.length > MOST) return false;
    const id = ++this.n, k = Math.ceil(s.length / PART);
    this.line = this.line.then(async () => {
      for (let i = 0; i < k; i++) {
        while (this.open && this.ch.bufferedAmount > 100000) await new Promise(r => setTimeout(r, 10));
        if (!this.open) return; this.ch.send(JSON.stringify({ t: 'part', id, i, k, s: s.slice(i * PART, (i + 1) * PART) }));
      }
    }).catch(() => {});
    return true;
  }
  /** The message, or null while parts are still missing or when it makes no sense. */
  read(text) {
    let m; try { m = JSON.parse(text); } catch { return null; }
    if (!m || typeof m !== 'object') return null; if (m.t !== 'part') return m;
    if (!(m.k > 0 && m.k <= MOST / PART + 1) || typeof m.s !== 'string') return null;
    if (m.i === 0) this.half.set(m.id, []); const p = this.half.get(m.id); if (!p || p.length !== m.i) { this.half.delete(m.id); return null; }
    p.push(m.s); if (p.length < m.k) { if (this.half.size > 8) this.half.delete(this.half.keys().next().value); return null; }
    this.half.delete(m.id); try { return JSON.parse(p.join('')); } catch { return null; }
  }
}

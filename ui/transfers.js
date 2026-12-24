// Files during a session. `saver(name, size)` gives a place to put a file that comes over: { write(bytes), done(ok) }.
export class Transfers {
  constructor(session, { saver, onChange = () => {} }) { Object.assign(this, { session, saver, onChange }); this.next = 1; this.jobs = new Map(); this.asks = new Map(); this.list = []; }
  look(path) {
    return new Promise((yes, no) => { const r = this.next++; if (!this.session.send({ t: 'ls', r, path })) return no(new Error('not connected')); this.asks.set(r, { yes, no }); setTimeout(() => { if (this.asks.delete(r)) no(new Error('no answer')); }, 20000); });
  }
  #job(j) { const r = this.next++; Object.assign(j, { r, done: 0, state: 'going' }); this.jobs.set(r, j); this.list.unshift(j); this.onChange(); return j; }
  get(path, name, size) { const j = this.#job({ way: 'in', name, size, line: Promise.resolve() }); if (!this.session.send({ t: 'get', r: j.r, path })) this.#fail(j, 'Not connected.'); return j; }
  put(file, dir = null) { const j = this.#job({ way: 'out', name: file.name, size: file.size, file }); if (!this.session.send({ t: 'put', r: j.r, name: file.name, size: file.size, dir })) this.#fail(j, 'Not connected.'); return j; }
  stop(j) { if (j.state !== 'going') return; this.session.send({ t: j.way === 'in' ? 'stop' : 'drop', r: j.r }); j.stopped = true; this.#fail(j, 'Stopped.'); }
  #fail(j, text) { if (j.state !== 'going') return; j.state = 'failed'; j.text = text; this.jobs.delete(j.r); j.line = j.line?.then(() => j.sink?.done(false)).catch(() => {}); this.onChange(); }
  #tick() { const n = Date.now(); if (n - (this.at || 0) > 150) { this.at = n; this.onChange(); } }
  /** True when the message was about files. */
  message(m) {
    if (m.t === 'ls') { const a = this.asks.get(m.r); this.asks.delete(m.r); a?.yes(m); return true; }
    const j = this.jobs.get(m.r); if (!['getok', 'putok', 'putdone', 'fail'].includes(m.t)) return false; if (!j) return true;
    if (m.t === 'getok') { j.size = m.size; j.name = m.name; j.line = j.line.then(async () => { j.sink = await this.saver(m.name, m.size); }).catch(e => this.#fail(j, e.message)); }
    else if (m.t === 'putok') this.session.sendFile(j.r, { size: j.file.size, slice: (a, b) => { if (j.stopped) throw new Error('Stopped.'); return j.file.slice(a, b); } }, o => { j.done = o; this.#tick(); }).catch(e => this.#fail(j, e.message === 'dropped' ? 'The line dropped.' : e.message));
    else if (m.t === 'putdone') { j.state = 'done'; j.done = j.size; j.where = m.where; this.jobs.delete(m.r); this.onChange(); }
    else this.#fail(j, m.text || 'It did not work.');
    return true;
  }
  chunk(r, bytes) {
    const j = this.jobs.get(r); if (!j || j.way !== 'in') return; const b = bytes.slice();
    j.line = j.line.then(async () => {
      if (j.state !== 'going') return;
      if (b.length) { await j.sink.write(b); j.done += b.length; return this.#tick(); }
      const ok = j.done === j.size; j.result = await j.sink.done(ok); j.sink = null; this.jobs.delete(r);
      if (ok) { j.state = 'done'; this.onChange(); } else this.#fail(j, 'The file did not arrive whole.');
    }).catch(e => this.#fail(j, e.message));
  }
  dropped() { for (const j of [...this.jobs.values()]) this.#fail(j, 'The line dropped.'); for (const a of this.asks.values()) a.no(new Error('The line dropped.')); this.asks.clear(); }
}

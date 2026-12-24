// Files and folders during a session. `saver(name, size, sub)` gives a place to put a file that comes over:
// { write(bytes), done(ok) }; `newFolder(name)` makes a folder here and gives its name.
const AT_ONCE = 4;
export class Transfers {
  constructor(session, { saver, newFolder, onChange = () => {} }) { Object.assign(this, { session, saver, newFolder, onChange }); this.next = 1; this.jobs = new Map(); this.asks = new Map(); this.list = []; }
  /** Asks the other side something and waits for the answer with the same number. */
  #ask(m, ms = 20000) {
    return new Promise((yes, no) => { const r = this.next++; if (!this.session.send({ ...m, r })) return no(new Error('Not connected.')); this.asks.set(r, { yes, no }); setTimeout(() => { if (this.asks.delete(r)) no(new Error('No answer.')); }, ms); })
      .then(a => { if (a.error && m.t !== 'ls') throw new Error(a.error); return a; });
  }
  look(path) { return this.#ask({ t: 'ls', path }); }
  #job(j) { const r = this.next++; Object.assign(j, { r, done: 0, state: 'going' }); j.over = new Promise(f => { j.finish = f; }); if (!j.files) this.jobs.set(r, j); if (!j.part) this.list.unshift(j); this.onChange(); return j; }
  get(path, name, size, sub = '', part = null) {
    // the data has its own lane and may be here before the message that announces it: it waits in line until the file is open
    let open; const line = new Promise(f => { open = f; }), j = this.#job({ way: 'in', name, size, sub, part, line, open }); if (!this.session.send({ t: 'get', r: j.r, path })) this.#fail(j, 'Not connected.'); return j; }
  put(file, dir = null, sub = '', part = null) { const j = this.#job({ way: 'out', name: file.name, size: file.size, file, part }); if (!this.session.send({ t: 'put', r: j.r, name: file.name, size: file.size, dir, sub })) this.#fail(j, 'Not connected.'); return j; }
  /** list: [{ file, sub }], where `sub` is the place inside the folder ('' or '/a/b'). */
  putFolder(name, list, dir = null) {
    return this.#folder({ way: 'out', name, size: list.reduce((n, x) => n + x.file.size, 0) }, async () => { const to = (await this.#ask({ t: 'mkdir', name, dir })).name; return list.map(x => j => this.put(x.file, dir, to + x.sub, j)); });
  }
  getFolder(path, name) {
    return this.#folder({ way: 'in', name, size: 0 }, async j => {
      const t = await this.#ask({ t: 'tree', path }, 60000); j.size = t.size; const to = j.result = await this.newFolder(name);
      return t.items.map(x => p => this.get(x.path, x.name, x.size, to + (x.sub.includes('/') ? x.sub.slice(x.sub.indexOf('/')) : ''), p));
    });
  }
  /** A folder is one line in the list; its files travel a few at a time. */
  #folder(job, plan) {
    const j = this.#job({ ...job, files: [] });
    (async () => {
      const todo = (await plan(j)); let i = 0, whole = 0; j.count = todo.length;
      const lane = async () => { while (i < todo.length && j.state === 'going') { const f = todo[i++](j); j.files.push(f); await f.over; j.files.splice(j.files.indexOf(f), 1); if (f.state !== 'done') throw new Error(f.name + ': ' + f.text); whole += f.size; j.whole = whole; this.#tick(); } };
      await Promise.all(Array.from({ length: AT_ONCE }, lane)); if (j.state === 'going') { j.done = j.size; j.state = 'done'; j.finish(); this.onChange(); }
    })().catch(e => { this.#halt(j); this.#fail(j, e.message); });
    return j;
  }
  #halt(j) { for (const f of [...(j.files || [])]) this.stop(f); }
  stop(j) { if (j.state !== 'going') return; if (j.files) { this.#fail(j, 'Stopped.'); return this.#halt(j); } this.session.send({ t: j.way === 'in' ? 'stop' : 'drop', r: j.r }); j.stopped = true; this.#fail(j, 'Stopped.'); }
  #fail(j, text) { if (j.state !== 'going') return; j.state = 'failed'; j.text = text; this.jobs.delete(j.r); j.line = j.line?.then(() => j.sink?.done(false)).catch(() => {}); j.finish(); this.onChange(); }
  #tick() { for (const j of this.list) if (j.files && j.state === 'going') j.done = (j.whole || 0) + j.files.reduce((n, f) => n + f.done, 0); const n = Date.now(); if (n - (this.at || 0) > 150) { this.at = n; this.onChange(); } }
  /** True when the message was about files. */
  message(m) {
    if (['ls', 'tree', 'mkdirok'].includes(m.t)) { const a = this.asks.get(m.r); this.asks.delete(m.r); a?.yes(m); return true; }
    const j = this.jobs.get(m.r); if (!['getok', 'putok', 'putdone', 'fail'].includes(m.t)) return false; if (!j) return true;
    if (m.t === 'getok') { j.size = m.size; j.name = m.name; j.open((async () => { j.sink = await this.saver(m.name, m.size, j.sub); })().catch(e => this.#fail(j, e.message))); }
    else if (m.t === 'putok') this.session.sendFile(j.r, { size: j.file.size, slice: (a, b) => { if (j.stopped) throw new Error('Stopped.'); return j.file.slice(a, b); } }, o => { j.done = o; this.#tick(); }).catch(e => { if (e.message !== 'dropped') this.session.send({ t: 'drop', r: j.r }); this.#fail(j, e.message === 'dropped' ? 'The line dropped.' : e.name === 'NotReadableError' || e.name === 'NotFoundError' ? 'This file could not be read.' : e.message); });
    else if (m.t === 'putdone') { j.state = 'done'; j.done = j.size; j.where = m.where; this.jobs.delete(m.r); j.finish(); this.onChange(); }
    else this.#fail(j, m.text || 'It did not work.');
    return true;
  }
  chunk(r, bytes) {
    const j = this.jobs.get(r); if (!j || j.way !== 'in') return; const b = bytes.slice();
    j.line = j.line.then(async () => {
      if (j.state !== 'going') return;
      if (b.length) { await j.sink.write(b); j.done += b.length; return this.#tick(); }
      const ok = j.done === j.size; j.result = await j.sink.done(ok); j.sink = null; this.jobs.delete(r);
      if (ok) { j.state = 'done'; j.finish(); this.onChange(); } else this.#fail(j, 'The file did not arrive whole.');
    }).catch(e => this.#fail(j, e.message));
  }
  dropped() { for (const a of this.asks.values()) a.no(new Error('The line dropped.')); this.asks.clear(); for (const j of [...this.jobs.values()]) this.#fail(j, 'The line dropped.'); }
}
/** What was dropped on the window or picked -> single files and whole folders. */
export async function sort(items) {
  const files = [], folders = [], walk = async (dir, sub, out) => {
    const r = dir.createReader(); for (;;) { const part = await new Promise((yes, no) => r.readEntries(yes, no)); if (!part.length) return out;
      for (const e of part) { if (e.name === '.DS_Store') continue; if (e.isDirectory) await walk(e, sub + '/' + e.name, out); else out.push({ sub, file: await new Promise((yes, no) => e.file(yes, no)) }); if (out.length > 20000) throw new Error('This folder holds more than 20,000 files. Zip it first.'); } }
  };
  for (const { entry, file } of items) if (entry?.isDirectory) folders.push({ name: entry.name, list: await walk(entry, '', []) }); else if (file) files.push(file);
  return { files, folders };
}
/** The same for the "choose a folder" button of the browser, which gives one flat list. */
export function picked(list) { const all = [...list].filter(f => f.name !== '.DS_Store'); if (!all.length) return null; const cut = f => f.webkitRelativePath.split('/'); return { name: cut(all[0])[0], list: all.map(file => ({ file, sub: cut(file).slice(1, -1).map(x => '/' + x).join('') })) }; }

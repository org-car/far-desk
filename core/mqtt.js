// The meeting point. Two devices that do not know each other's address leave sealed notes for each other on
// public MQTT message boards. Only a handful of small notes are needed to start; the screen, the keyboard and
// the files never pass here. Several boards are used at once, so one being down does not matter.
//
// This is a small MQTT 3.1.1 client: connect, subscribe, publish (at most once), stay alive.

const enc = new TextEncoder(), dec = new TextDecoder();

export const BOARDS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
  'wss://public:public@public.cloud.shiftr.io/mqtt',      // on the normal web port: some hotels and offices allow nothing else
];

export function str(s) { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; }
export function packet(type, body) {
  const head = [type]; let n = body.length;
  do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; head.push(d); } while (n);
  const out = new Uint8Array(head.length + body.length); out.set(head); out.set(body, head.length);
  return out;
}
/** Takes whole packets off the front of `buf`. Returns [packets, rest]. */
export function unpack(buf) {
  const out = []; let o = 0;
  while (o + 2 <= buf.length) {
    let n = 0, m = 1, p = o + 1, d;
    do {
      if (p >= buf.length) return [out, buf.subarray(o)];
      d = buf[p++]; n += (d & 127) * m; m *= 128;
      if (m > 128 ** 4) throw new Error('bad packet');
    } while (d & 128);
    if (p + n > buf.length) break;
    out.push({ type: buf[o] >> 4, flags: buf[o] & 15, body: buf.subarray(p, p + n) });
    o = p + n;
  }
  return [out, buf.subarray(o)];
}

export class Board {
  constructor(url, onMessage, onState) {
    const u = new URL(url); this.user = u.username; this.pass = u.password; u.username = u.password = ''; this.url = u.href; this.onMessage = onMessage; this.onState = onState || (() => {});
    this.topics = new Set(); this.up = false; this.tries = 0; this.closed = false; this.mid = 1;
  }
  open() {
    if (this.closed || this.ws) return;
    clearTimeout(this.again);
    let ws; try { ws = new WebSocket(this.url, 'mqtt'); } catch { return this.#later(); }
    this.ws = ws; ws.binaryType = 'arraybuffer';
    let rest = new Uint8Array(0);
    const slow = setTimeout(() => this.#drop(ws), 15000);
    ws.onopen = () => {
      const id = 'fd' + Array.from(crypto.getRandomValues(new Uint8Array(9)), b => (b % 36).toString(36)).join('');
      ws.send(packet(0x10, [...str('MQTT'), 4, this.user ? 0xC2 : 2, 0, 45, ...str(id), ...(this.user ? [...str(this.user), ...str(this.pass)] : [])]));
    };
    ws.onmessage = e => {
      this.last = Date.now();
      let list;
      try {
        const u8 = new Uint8Array(e.data), all = new Uint8Array(rest.length + u8.length);
        all.set(rest); all.set(u8, rest.length);
        [list, rest] = unpack(all);
      } catch { return this.#drop(ws); }
      for (const p of list) {
        if (p.type === 2) {
          if (p.body[1] !== 0) return this.#drop(ws);
          clearTimeout(slow); this.up = true; this.tries = 0;
          if (this.topics.size) this.#sub([...this.topics]);
          clearInterval(this.beat);
          this.beat = setInterval(() => {
            if (Date.now() - this.last > 75000) return this.#drop(ws);
            try { ws.send(packet(0xC0, [])); } catch { this.#drop(ws); }
          }, 25000);
          this.onState(this);
        } else if (p.type === 3) {
          const n = (p.body[0] << 8) | p.body[1];
          this.onMessage(dec.decode(p.body.subarray(2, 2 + n)), p.body.slice(2 + n + ((p.flags >> 1) & 3 ? 2 : 0)));
        }
      }
    };
    ws.onclose = ws.onerror = () => { clearTimeout(slow); this.#drop(ws); };
  }
  #sub(topics) {
    this.mid = this.mid % 65000 + 1;
    this.ws.send(packet(0x82, [this.mid >> 8, this.mid & 255, ...topics.flatMap(t => [...str(t), 0])]));
  }
  #drop(ws) {
    if (this.ws !== ws) return;
    this.ws = null; clearInterval(this.beat);
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try { ws.close(); } catch {}
    if (this.up) { this.up = false; this.onState(this); }
    this.#later();
  }
  #later() {
    if (this.closed) return;
    const wait = Math.min(60000, 1000 * 2 ** Math.min(6, this.tries++)) * (0.7 + Math.random() * 0.6);
    this.again = setTimeout(() => this.open(), wait);
  }
  /** Try again now, for example after the computer woke up. */
  kick() { this.tries = 0; if (this.ws && this.up && Date.now() - this.last > 40000) this.#drop(this.ws); if (!this.ws) this.open(); }
  subscribe(t) { this.topics.add(t); if (this.up) this.#sub([t]); }
  unsubscribe(t) {
    if (!this.topics.delete(t) || !this.up) return;
    this.mid = this.mid % 65000 + 1;
    this.ws.send(packet(0xA2, [this.mid >> 8, this.mid & 255, ...str(t)]));
  }
  publish(t, data) {
    if (!this.up) return false;
    const head = str(t), body = new Uint8Array(head.length + data.length); body.set(head); body.set(data, head.length);
    try { this.ws.send(packet(0x30, body)); return true; } catch { return false; }
  }
  close() { this.closed = true; clearTimeout(this.again); clearInterval(this.beat); const ws = this.ws; this.ws = null; this.up = false; if (ws) { ws.onclose = null; try { ws.close(); } catch {} } }
}

/** All the boards together. A note is posted on every board that is up; copies are thrown away by the seal. */
export class Boards {
  constructor(urls = BOARDS, onState) {
    this.handlers = new Map(); this.onState = onState || (() => {}); this.waiting = [];
    this.list = urls.map(u => new Board(u, (t, d) => this.handlers.get(t)?.(d), b => {
      if (b.up) for (const [t, d, until] of this.waiting) if (Date.now() < until) b.publish(t, d);
      this.waiting = this.waiting.filter(x => Date.now() < x[2]);
      this.onState(this.up);
    }));
    this.list.forEach(b => b.open());
  }
  get up() { return this.list.filter(b => b.up).length; }
  on(topic, fn) { this.handlers.set(topic, fn); this.list.forEach(b => b.subscribe(topic)); }
  off(topic) { this.handlers.delete(topic); this.list.forEach(b => b.unsubscribe(topic)); }
  /** Posts now, and also on boards that come up during the next few seconds. */
  post(topic, data, keep = 8000) {
    this.list.forEach(b => b.publish(topic, data));
    if (this.up < this.list.length) this.waiting.push([topic, data, Date.now() + keep]);
    if (this.waiting.length > 60) this.waiting.splice(0, 30);
  }
  kick() { this.list.forEach(b => b.kick()); }
  close() { this.list.forEach(b => b.close()); }
}

/**
 * One connection for all windows of the program. The engine holds it (ShareLine); the other windows use it through
 * SharedBoards, which behaves like Boards. A window opens faster that way, because the line is already up.
 */
export class ShareLine {
  constructor(boards, change = () => {}) {
    this.boards = boards; this.change = change; this.clients = new Map(); this.bc = new BroadcastChannel('far-desk-line');
    this.bc.onmessage = ({ data: m }) => {
      if (m.to !== 'line') return; if (m.t === 'leave') { const c = this.clients.get(m.id); this.clients.delete(m.id); for (const t of c || []) this.#free(t); return this.change(); }
      if (!this.clients.has(m.id)) this.clients.set(m.id, new Set()); const mine = this.clients.get(m.id), b = this.boards();
      if (m.t === 'join') this.tell(); else if (m.t === 'on') { mine.add(m.topic); b.on(m.topic, d => this.bc.postMessage({ t: 'note', topic: m.topic, d })); } else if (m.t === 'off') { mine.delete(m.topic); this.#free(m.topic); } else if (m.t === 'post') b.post(m.topic, m.d, m.keep); else if (m.t === 'kick') b.kick();
    };
    this.bc.postMessage({ t: 'hello' });
  }
  #free(t) { if (![...this.clients.values()].some(c => c.has(t))) this.boards(true)?.off(t); }
  tell() { this.bc.postMessage({ t: 'up', n: this.boards(true)?.up || 0 }); }
}
export class SharedBoards {
  constructor() {
    this.id = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16)).join('-'); this.handlers = new Map(); this.up = 0; this.bc = new BroadcastChannel('far-desk-line');
    this.bc.onmessage = ({ data: m }) => { if (m.t === 'note') this.handlers.get(m.topic)?.(m.d); else if (m.t === 'up') this.up = m.n; else if (m.t === 'hello') { this.#say({ t: 'join' }); for (const t of this.handlers.keys()) this.#say({ t: 'on', topic: t }); } };
    this.#say({ t: 'join' });
  }
  #say(m) { this.bc.postMessage({ to: 'line', id: this.id, ...m }); }
  on(topic, fn) { this.handlers.set(topic, fn); this.#say({ t: 'on', topic }); }
  off(topic) { this.handlers.delete(topic); this.#say({ t: 'off', topic }); }
  post(topic, d, keep) { this.#say({ t: 'post', topic, d, keep }); }
  kick() { this.#say({ t: 'kick' }); }
  close() { this.#say({ t: 'leave' }); setTimeout(() => this.bc.close(), 50); }
}

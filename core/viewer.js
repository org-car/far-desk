// The side that looks: finds out which of your computers are awake, and opens a session with one of them.

import { guess } from './guess.js';
import { Seal, hex, random } from './crypto.js';
import { Wire, PART } from './wire.js';

/** Safari calls the variant of H.264 that the chip of the computer makes "640c", Chromium calls it "6400". The pictures are
 *  the same, but the two only agree when the name is the same. `mine`: what this browser can receive. */
export function sameWords(mine) {
  const has = p => mine.some(c => new RegExp('profile-level-id=' + p, 'i').test(c.sdpFmtpLine || '')), swap = !has('6400') && has('640c');
  return { hear: sdp => (swap ? sdp.replace(/profile-level-id=6400/gi, 'profile-level-id=640c') : sdp), say: sdp => (swap ? sdp.replace(/profile-level-id=640c/gi, 'profile-level-id=6400') : sdp) };
}

/** Which computers answer right now. */
export class Presence {
  constructor(boards, onChange) { this.boards = boards; this.onChange = onChange; this.map = new Map(); this.routes = new Map(); }
  async set(computers) {
    for (const [id, c] of this.map) if (!computers.some(x => x.id === id)) { this.boards.off(c.seal.inbox); this.map.delete(id); }
    for (const c of computers) if (!this.map.has(c.id)) {
      const seal = await Seal.forSecret(c.secret, 'v'), entry = { seal, last: 0, on: null };
      this.map.set(c.id, entry);
      this.boards.on(seal.inbox, async d => {
        const m = await seal.open(d);
        if (!m) return;
        if (m.type === 'pong') { entry.last = Date.now(); entry.since = 0; const news = entry.on !== true || String(m.macs) !== entry.macs || m.role !== entry.role || !!m.more; entry.macs = String(m.macs); entry.role = m.role; entry.on = true; if (news) this.onChange(c.id, true, m); }
        else if (m.type === 'friendok') this.onFriend?.(c.id, m); else if (m.type === 'gone') { entry.on = 'gone'; this.onChange(c.id, 'gone'); }
        else this.routes.get(c.id)?.(m);
      });
    }
    await this.ask(true);
  }
  /** Silence counts as "not reachable" only after a while, however often was asked in between. */
  async ask(onlyNew = false) {
    for (const [id, e] of this.map) {
      const now = Date.now(); if (onlyNew && e.since !== undefined) continue;
      if (!e.since) e.since = now; else if (now - e.since > 12000 && e.on !== false && e.on !== 'gone') { e.on = false; this.onChange(id, false); }
      this.boards.post(e.seal.outbox, await e.seal.close({ type: 'ping' }), 4000);
    }
  }
  start(ms = 6000) { this.stop(); for (const e of this.map.values()) e.since = 0; this.ask(); this.timer = setInterval(() => this.ask(), ms); }
  stop() { clearInterval(this.timer); }
  async send(id, msg) { const e = this.map.get(id); if (e) this.boards.post(e.seal.outbox, await e.seal.close(msg)); }
}

/**
 * One connection to one computer. Calls again by itself when the line drops.
 * Events (on.*): state(name, detail), video(stream), hello(info), message(m), chunk(id, bytes)
 */
export class Session {
  constructor({ presence, id, on, RTC = globalThis.RTCPeerConnection, wants = {} }) {
    Object.assign(this, { presence, id, on, RTC, wants });
    this.tries = 0; this.seq = 0; this.ended = false;
  }
  start() { this.presence.routes.set(this.id, m => this.#note(m)); this.#call(); }
  async #call() {
    if (this.ended) return;
    this.#clear();
    this.sid = hex(random(8)); this.hn = null; this.early = [];
    this.on.state(this.wasUp ? 'again' : 'calling');
    const ask = () => this.presence.send(this.id, { type: 'call', sid: this.sid, wants: { ...this.wants, feat: 2 } });
    ask();
    // small notes may get lost: ask once more, then give up on this attempt
    this.nag = setInterval(() => { if (!this.hn && !this.waiting) ask(); }, 2000);
    this.limit = setTimeout(() => this.#retry('no-answer'), this.waiting ? 60000 : 20000);
  }
  async #note(m) {
    if (m.sid !== this.sid || this.ended) return;
    if (m.type === 'wait') { this.waiting = true; this.on.state('waiting'); clearTimeout(this.limit); this.limit = setTimeout(() => this.#retry('no-answer'), 60000); }
    else if (m.type === 'no') { this.end(m.why || 'refused'); }
    else if (m.type === 'offer' && !this.hn) {
      this.hn = m.hn; clearInterval(this.nag);
      clearTimeout(this.limit); this.limit = setTimeout(() => this.#retry('no-path'), 25000);
      this.on.state('connecting');
      try { await this.#answer(m); } catch (e) { console.warn('answer', e); this.#retry('error'); }
    } else if (m.type === 'ice') {
      if (!this.pc?.remoteDescription) this.early.push(...m.c); else for (const c of m.c) this.pc.addIceCandidate(c).catch(() => {});
    } else if (m.type === 'bye') this.end('closed');
  }
  async #answer(m) {
    const sid = this.sid, pc = this.pc = new this.RTC({ iceServers: m.ice || [], bundlePolicy: 'max-bundle' });
    let out = [], timer; const all = [], more = [], told = new Set();
    pc.onicecandidate = e => {
      if (!e.candidate) return; const c = e.candidate.toJSON ? e.candidate.toJSON() : e.candidate;
      const g = guess([...all, c], told); if (g.length) this.guessed = true; more.push(...g); out.push(c, ...g); all.push(c); clearTimeout(timer);
      timer = setTimeout(() => { if (this.sid === sid) this.presence.send(this.id, { type: 'ice', sid, hn: m.hn, c: out.splice(0) }); }, 120);
    };
    pc.ontrack = e => {
      try { e.receiver.jitterBufferTarget = 0; } catch {}
      try { e.receiver.playoutDelayHint = 0; } catch {}
      this.stream ||= new MediaStream();
      if (!this.stream.getTracks().includes(e.track)) this.stream.addTrack(e.track);
      this.on.video(this.stream);
    };
    pc.ondatachannel = e => {
      const ch = e.channel; ch.binaryType = 'arraybuffer'; if (!['ctl', 'move', 'file'].includes(ch.label)) return; this[ch.label] = ch;
      if (ch.label === 'ctl') {
        const wire = this.wire = new Wire(ch);
        ch.onmessage = ev => {
          const x = wire.read(ev.data); if (!x) return; this.heard = Date.now(); if (x.t === 'pong') return;
          if (x.t === 'hello') { if (x.feat >= 2) wire.max = PART; clearTimeout(this.limit); this.wasUp = true; this.tries = 0; this.on.state('up'); this.on.hello(x); }
          else if (x.t === 'bye') this.end('closed');
          else this.on.message(x);
        };
        ch.onclose = () => { if (this.pc === pc) this.#retry('dropped'); };
      } else if (ch.label === 'file') ch.onmessage = ev => {
        const v = new DataView(ev.data); this.on.chunk(v.getUint32(0), new Uint8Array(ev.data, 4));
      };
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      clearTimeout(this.lost);
      if (pc.connectionState === 'failed') this.#retry(this.wasUp ? 'dropped' : 'no-path');
      else if (pc.connectionState === 'disconnected') { this.on.state('weak'); this.lost = setTimeout(() => this.#retry('dropped'), 5000); }
      else if (pc.connectionState === 'connected' && this.ctl?.readyState === 'open') this.on.state('up');
    };
    const words = sameWords(globalThis.RTCRtpReceiver?.getCapabilities?.('video')?.codecs || []);
    await pc.setRemoteDescription({ type: 'offer', sdp: words.hear(String(m.sdp)) });
    await pc.setLocalDescription(await pc.createAnswer());
    const answer = () => this.presence.send(this.id, { type: 'answer', sid, hn: m.hn, sdp: words.say(pc.localDescription.sdp) }); await answer(); if (this.pc !== pc) return;
    let n = 0; this.repeat = setInterval(() => { if (this.pc !== pc || pc.connectionState === 'connected') return clearInterval(this.repeat); answer(); if (all.length) this.presence.send(this.id, { type: 'ice', sid, hn: m.hn, c: n++ < 2 ? [...all, ...more] : all }); }, 1500);
    for (const c of this.early.splice(0)) pc.addIceCandidate(c).catch(() => {});
  }
  #clear() {
    clearInterval(this.nag); clearInterval(this.repeat); clearTimeout(this.limit); clearTimeout(this.lost); this.waiting = false;
    const pc = this.pc; this.pc = this.ctl = this.wire = this.move = this.file = this.stream = null;
    if (pc) { pc.onconnectionstatechange = pc.ontrack = pc.ondatachannel = pc.onicecandidate = null; pc.close(); }
  }
  #retry(why) {
    if (this.ended) return;
    if (++this.tries > (this.wasUp ? 8 : this.guessed ? 5 : 2)) return this.end(why);
    this.#clear(); this.sid = null; this.on.state('again', why);
    this.lost = setTimeout(() => this.#call(), Math.min(5000, 400 * 2 ** this.tries));
  }
  /** The phone came back from sleep: do not wait for the timeouts. */
  wake() {
    if (this.ended || !this.pc) return; this.tries = 0; if (this.pc.connectionState !== 'connected') return this.#call();
    // it may look connected although the line died while the phone slept: ask, and do not wait long for the answer
    const pc = this.pc, at = Date.now(); this.send({ t: 'ping' }); setTimeout(() => { if (this.pc === pc && !(this.heard >= at)) this.#call(); }, 1800);
  }
  send(m) { return !!this.wire?.send(m); }
  /** Pointer moves go on their own quick lane; a late one is worth nothing and is dropped. */
  point(x, y) {
    if (this.move?.readyState !== 'open' || this.move.bufferedAmount > 2000) return;
    const v = new DataView(new ArrayBuffer(12)); v.setFloat32(0, x); v.setFloat32(4, y); v.setUint32(8, ++this.seq);
    this.move.send(v.buffer);
  }
  async sendFile(id, blob, onPart) {
    const ch = this.file; await pump(ch, id, blob.size, async (o, n) => new Uint8Array(await blob.slice(o, o + n).arrayBuffer()), onPart);
  }
  async stats() {
    if (!this.pc) return null;
    const all = await this.pc.getStats(), out = {}; const by = {};
    all.forEach(r => { by[r.id] = r; });
    all.forEach(r => {
      if (r.type === 'inbound-rtp' && r.kind === 'video') { out.fps = r.framesPerSecond || 0; out.w = r.frameWidth; out.h = r.frameHeight; out.bytes = r.bytesReceived; out.at = r.timestamp; out.lost = r.packetsLost; out.codec = by[r.codecId]?.mimeType; out.decoded = r.framesDecoded; }
      if (r.type === 'transport' && r.selectedCandidatePairId) out.pair = by[r.selectedCandidatePairId];
      if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') out.pair ||= r;
    });
    if (out.pair) {
      out.ms = Math.round((out.pair.currentRoundTripTime || 0) * 1000);
      const kinds = [by[out.pair.localCandidateId]?.candidateType, by[out.pair.remoteCandidateId]?.candidateType];
      out.path = kinds.includes('relay') ? 'relay' : 'direct'; delete out.pair;
    }
    return out;
  }
  end(why = 'you') {
    if (this.ended) return;
    if (this.ctl?.readyState === 'open') try { this.ctl.send('{"t":"bye"}'); } catch {}
    this.presence.send(this.id, { type: 'bye', sid: this.sid });
    this.ended = true; const pc = this.pc;
    if (pc) { this.pc = null; setTimeout(() => pc.close(), 150); }
    this.#clear(); this.presence.routes.delete(this.id);
    this.on.state('ended', why);
  }
}

export const CHUNK = 64 * 1024 - 4;
/** Sends a file in pieces without filling the memory. An empty piece means "that was all". */
export async function pump(ch, id, size, read, onPart) {
  ch.bufferedAmountLowThreshold = 1 << 20;
  const piece = data => { const u = new Uint8Array(4 + data.length); new DataView(u.buffer).setUint32(0, id); u.set(data, 4); ch.send(u); };
  for (let o = 0; o < size;) {
    if (ch.readyState !== 'open') throw new Error('dropped');
    if (ch.bufferedAmount > 4 << 20) { await new Promise(r => { const t = setTimeout(r, 1000); ch.addEventListener('bufferedamountlow', () => { clearTimeout(t); r(); }, { once: true }); }); continue; }
    const d = await read(o, Math.min(CHUNK, size - o));
    if (!d.length) throw new Error('the file got shorter while it was being sent');
    piece(d); o += d.length; onPart?.(o, size);
  }
  piece(new Uint8Array(0));
}

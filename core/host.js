// The computer's side: answers calls from devices that were paired with it, shows them the screen, and passes on
// what they type. Nothing is captured until the other end has proved, over the encrypted line itself, who it is.
//
// `desk` is what this needs from the program around it (see src/boot.js):
//   ice() info() screens() capture(screenId) input(msg) release() allow(who) began(who, sid) finished(sid)
//   clip(text, picture) readClip(quiet) list(path) openRead(path) read(id, offset, n) closeRead(id)
//   openWrite(name, size, dir, sub) write(id, bytes) closeWrite(id, ok) tree(path) mkdir(name, dir)
//   forgotten(id) wake(macs) door() unlock(who, user, password)

import { guess } from './guess.js';
import { Seal, hex, random } from './crypto.js';
import { pump } from './viewer.js';
import { Wire, PART } from './wire.js';
import { Pace, SIZES } from './pace.js';

export const QUALITY = {
  //        widest picture, pictures a second, most bits a second, what matters
  auto:   { width: 2560, fps: 30, rate: 14e6, hint: 'detail' },
  sharp:  { width: 5120, fps: 30, rate: 40e6, hint: 'detail' },
  smooth: { width: 1920, fps: 60, rate: 25e6, hint: 'motion' },
  saver:  { width: 1280, fps: 20, rate: 1.2e6, hint: 'detail' },
};
const MAX_SESSIONS = 4;

/** Computers have a chip for H.264, and so has every iPhone. Chromium only gives the work to the chip for the variant
 *  "High" (64....); the others run on the processor and are several times slower. The rest is there in case it is missing. */
export function preferCodecs(codecs) {
  const rank = c => {
    const m = c.mimeType.toLowerCase();
    if (m === 'video/h264') return /packetization-mode=1/.test(c.sdpFmtpLine || '') ? (/profile-level-id=64/i.test(c.sdpFmtpLine) ? 0 : /profile-level-id=4d/i.test(c.sdpFmtpLine) ? 1 : 2) : 3;
    return m === 'video/vp9' ? 4 : m === 'video/vp8' ? 5 : m === 'video/av1' ? 6 : 7;
  };
  return [...codecs].sort((a, b) => rank(a) - rank(b));
}
/** WebRTC starts at a crawl and speeds up, and takes every hiccup of a Wi-Fi for a thin line. Start at a sensible speed, and
 *  do not go below FLOOR because of hiccups; #look notices when the line really is thinner. */
export const FLOOR = 1500;
export function quickStart(sdp, kbps = 4000, least = FLOOR) {
  return sdp.replace(/^(a=fmtp:\d+ .*(?:profile-level-id|profile-id).*)$/gm, `$1;x-google-start-bitrate=${kbps};x-google-min-bitrate=${least}`);
}

export class Host {
  constructor({ boards, desk, RTC = globalThis.RTCPeerConnection }) {
    Object.assign(this, { boards, desk, RTC }); this.links = new Map(); this.sessions = new Map(); this.calls = [];
  }
  /** Who may connect. A device that was removed is cut off at once. */
  async set(pairings) {
    for (const [id, l] of this.links) if (!pairings.some(p => p.id === id)) {
      this.boards.off(l.seal.inbox); this.links.delete(id);
      for (const s of [...this.sessions.values()]) if (s.who.id === id) s.end('removed');
    }
    for (const p of pairings) if (!this.links.has(p.id)) {
      const seal = await Seal.forSecret(p.secret, 'h'), link = { who: { id: p.id, name: p.name, os: p.os }, seal, calls: [] };
      this.links.set(p.id, link);
      this.boards.on(seal.inbox, async d => { const m = await seal.open(d); if (m && this.links.get(p.id) === link) this.#note(link, m); });
    }
  }
  async #send(link, m) { this.boards.post(link.seal.outbox, await link.seal.close(m)); }
  async #note(link, m) {
    if (m.type === 'ping') { const more = link.who.os === 'phone' && (await this.desk.gifts?.(link.who.id)); return this.#send(link, { type: 'pong', ...(await this.desk.info()), ...(more?.length ? { more: more.map(({ from, ...x }) => x) } : {}) }); }
    if (m.type === 'moreok') return this.desk.given?.(link.who.id, [].concat(m.ids || []).slice(0, 50).map(String));    // the phone has the computers it was given
    if (m.type === 'role') return this.desk.role?.(link.who, m.role);
    if (m.type === 'friend') { const ok = await this.desk.friend?.(link.who, m.entry); return ok && this.#send(link, { type: 'friendok', id: m.entry.id, known: ok === 'known' }); }
    if (m.type === 'unfriend') return this.desk.unfriend?.(link.who, String(m.did || ''));
    if (m.type === 'forget') return this.desk.forgotten(link.who.id);              // removed over there: remove it here too
    if (m.type === 'wake') return this.desk.wake(m.macs);                          // wake another computer in this network
    const sid = typeof m.sid === 'string' ? m.sid.slice(0, 32) : null;
    if (!sid) return;
    if (m.type === 'call') {
      if (this.sessions.has(sid)) return;
      const now = Date.now(); link.calls = link.calls.filter(t => now - t < 10000);
      if (link.calls.length >= 6) return;
      link.calls.push(now);
      for (const s of [...this.sessions.values()]) if (s.who.id === link.who.id) s.end('replaced');  // one line per device
      if (this.sessions.size >= MAX_SESSIONS) return this.#send(link, { type: 'no', sid, why: 'busy' });
      const s = new HostSession(this, link, sid, m.wants || {}, x => this.#send(link, { ...x, sid }));
      this.sessions.set(sid, s);
      s.start().catch(e => { console.warn('session', e); s.end('error'); });
    } else { const s = this.sessions.get(sid); if (s && s.who.id === link.who.id) s.note(m); }
  }
  tellAll(m) { for (const s of this.sessions.values()) if (s.live) s.tell(m); }
  /** Tells a device that it may no longer come in, so it does not keep trying. */
  async dismiss(id) { const l = this.links.get(id); if (l) await this.#send(l, { type: 'gone' }); }
  gone(s) { if (this.sessions.get(s.sid) === s) this.sessions.delete(s.sid); }
  endAll(why = 'closed') { for (const s of [...this.sessions.values()]) s.end(why); }
}

class HostSession {
  constructor(host, link, sid, wants, send) {
    Object.assign(this, { host, desk: host.desk, who: link.who, sid, wants, send });
    this.hn = hex(random(16)); this.early = []; this.files = new Map(); this.lastSeq = 0; this.quality = QUALITY[wants.quality] ? wants.quality : 'auto';
  }
  async start() {
    const yes = await this.desk.allow(this.who, () => this.send({ type: 'wait' }));
    if (this.over) return;
    if (!yes) { await this.send({ type: 'no', why: 'refused' }); return this.end('refused'); }
    const ice = await this.desk.ice();
    if (this.over) return;
    const pc = this.pc = new this.host.RTC({ iceServers: ice, bundlePolicy: 'max-bundle' });
    this.limit = setTimeout(() => this.end('no-path'), 30000);
    this.ctl = pc.createDataChannel('ctl', { priority: 'high' }); this.wire = new Wire(this.ctl, this.wants.feat >= 2 ? PART : undefined);
    this.move = pc.createDataChannel('move', { ordered: false, maxRetransmits: 0, priority: 'high' });
    this.file = pc.createDataChannel('file', { priority: 'very-low' });
    this.move.binaryType = this.file.binaryType = 'arraybuffer';
    this.ctl.onopen = () => this.#up().catch(e => { console.warn('start', e); this.#again(); });
    this.ctl.onmessage = e => { const m = this.wire.read(e.data); if (m) this.#message(m).catch(x => console.warn('message', m.t, x)); };
    this.ctl.onclose = () => this.end('dropped');       // no goodbye: the other end will call again
    this.move.onmessage = e => {
      const v = new DataView(e.data), n = v.getUint32(8);
      if (n <= this.lastSeq || !this.live) return;
      this.lastSeq = n; this.#input({ t: 'move', x: v.getFloat32(0), y: v.getFloat32(4) });
    };
    this.file.onmessage = e => { const v = new DataView(e.data); this.#chunk(v.getUint32(0), new Uint8Array(e.data, 4)); };
    this.video = pc.addTransceiver('video', { direction: 'sendonly' });
    this.audio = pc.addTransceiver('audio', { direction: 'sendonly' });
    try { this.video.setCodecPreferences(preferCodecs(RTCRtpSender.getCapabilities('video').codecs)); } catch (e) { console.warn('codecs', e); }
    let out = [], timer, n = 0; const all = [], more = [], told = new Set();
    pc.onicecandidate = e => {
      if (!e.candidate) return; const c = e.candidate.toJSON ? e.candidate.toJSON() : e.candidate;
      const g = guess([...all, c], told); more.push(...g); out.push(c, ...g); all.push(c); clearTimeout(timer);
      timer = setTimeout(() => this.send({ type: 'ice', c: out.splice(0) }), 120);
    };
    pc.onconnectionstatechange = () => {
      clearTimeout(this.lost);
      if (pc.connectionState === 'failed') this.end('dropped');
      if (pc.connectionState === 'disconnected') { this.desk.release(); this.lost = setTimeout(() => this.end('dropped'), 15000); }
    };
    await pc.setLocalDescription(await pc.createOffer());
    const offer = () => this.send({ type: 'offer', hn: this.hn, sdp: pc.localDescription.sdp, ice }); await offer();
    // a note can get lost: say everything again until the line is up (the other end does the same)
    this.repeat = setInterval(() => { if (!this.answered) offer(); else if (all.length) this.send({ type: 'ice', c: n++ < 2 ? [...all, ...more] : all }); }, 1500);
  }
  async note(m) {
    if (m.type === 'bye') return this.end('closed');
    if (m.hn !== this.hn || !this.pc) return;                       // an old note, or meant for another call
    if (m.type === 'answer' && !this.answered) {
      this.answered = true;
      await this.pc.setRemoteDescription({ type: 'answer', sdp: quickStart(String(m.sdp)) });
      for (const c of this.early.splice(0)) this.pc.addIceCandidate(c).catch(() => {});
    } else if (m.type === 'ice') for (const c of m.c || []) if (this.pc.remoteDescription) this.pc.addIceCandidate(c).catch(() => {}); else this.early.push(c);
  }
  tell(m) { this.wire?.send(m); }
  async #up() {
    clearTimeout(this.limit); clearInterval(this.repeat); this.live = true;
    this.desk.began(this.who, this.sid);
    const [info, screens] = await Promise.all([this.desk.info(), this.desk.screens()]);
    this.screen = (screens.find(s => s.id === this.wants.screen) || screens.find(s => s.main) || screens[0])?.id;
    this.tell({ t: 'hello', ...info, screens, screen: this.screen, quality: this.quality });
    this.watch = setInterval(() => this.#look().catch(() => {}), 2500);
    await this.#show();
  }
  /** The screens of this computer changed. If the one that is shown is gone, show another. */
  screens(list) { this.tell({ t: 'screens', screens: list, screen: this.screen }); if (!list.some(s => s.id === this.screen)) this.#change(); }
  /** Looks at the line, and makes the picture smaller or larger when "Automatic" is chosen. */
  async #look() {
    if (this.quality !== 'auto' || !this.pc) return;
    let room = 0, tight = false, out = 0, made = 0, lost = 0, trip = 0; (await this.pc.getStats()).forEach(r => { if (r.type === 'candidate-pair' && r.nominated && r.availableOutgoingBitrate) { room = r.availableOutgoingBitrate; trip = r.currentRoundTripTime || 0; } if (r.type === 'remote-inbound-rtp' && r.kind === 'video') lost = r.fractionLost || 0; if (r.type === 'outbound-rtp' && r.kind === 'video') { tight = r.qualityLimitationReason === 'bandwidth'; out = r.framesPerSecond || 0; } if (r.type === 'media-source' && r.kind === 'video') made = r.framesPerSecond || 0; });
    this.best = Math.min(this.best ?? 9, trip || 9);
    if (room && room < FLOOR * 1150 && (lost > 0.1 || trip > this.best + 0.6)) { room = 4e5; tight = true; }       // even the least is too much for this line
    const behind = made >= 12 && out < made * 0.65;      // this computer cannot pack the pictures as fast as they come
    if ((room || behind) && this.pace?.step({ room, tight, behind }, Date.now())) await this.#tune();
  }
  /** True once the screen is shown; false if a newer call took over, which then has to see to it. */
  async #show() {
    const q = QUALITY[this.quality], turn = this.turn = (this.turn || 0) + 1, old = () => !!this.over || turn !== this.turn;
    try { return await this.#grab(q, old); } catch (e) { if (old()) return false; throw e; }
  }
  async #grab(q, late) {
    // a second capture of the same screen is never larger than the first, so the old one has to go before a larger one
    if (this.stream && q.width > this.width) this.stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
    this.width = q.width;
    // the screen that was shown may be unplugged by now: then the main one
    const screens = await this.desk.screens();
    if (screens.length && !screens.some(s => s.id === this.screen)) { this.screen = (screens.find(s => s.main) || screens[0]).id; this.tell({ t: 'screens', screens, screen: this.screen }); }
    const stream = await this.desk.capture(this.screen, { ...q, sound: !!this.sound }, late);
    if (late()) { stream.getTracks().forEach(t => t.stop()); return false; }
    const old = this.stream, track = stream.getVideoTracks()[0]; this.stream = stream;
    track.contentHint = q.hint;
    track.onended = () => { if (this.stream === stream) this.#again(); };  // the screen slept or was unplugged
    await this.video.sender.replaceTrack(track);
    await this.audio.sender.replaceTrack(stream.getAudioTracks()[0] || null);
    old?.getTracks().forEach(t => { t.onended = null; t.stop(); });
    this.pace ||= new Pace(Date.now()); await this.#tune(); if (late()) return false;
    if (this.dark) { this.dark = false; clearTimeout(this.back); this.tell({ t: 'light' }); } return true;
  }
  #change() { return this.#show().catch(e => { console.warn('show', e); this.#again(300); }); }
  /** Shows the screen again as soon as it can be captured, however long that takes. */
  #again(wait = 1500) {
    if (this.over) return;
    this.dark = true; this.tell({ t: 'dark' }); clearTimeout(this.back);
    const turn = this.back = setTimeout(() => this.#show().catch(() => { if (this.back === turn) this.#again(Math.min(10000, wait * 1.5)); }), wait);
  }
  /** Somebody just signed in, so there is a screen again: look now, not at the end of a long wait. */
  lit() { if (this.dark) this.#again(300); }
  async #tune() {
    const q = QUALITY[this.quality], s = this.video.sender, p = s.getParameters(), set = s.track?.getSettings?.() || {};
    if (!p.encodings?.length) return;
    Object.assign(p.encodings[0], { maxBitrate: this.quality === 'auto' && this.pace.i === SIZES.length - 1 ? 7e5 : q.rate, maxFramerate: q.fps, scaleResolutionDownBy: Math.max(1, (set.width || q.width) / q.width) * (this.quality === 'auto' ? this.pace.by : 1), networkPriority: 'high', priority: 'high' });
    p.degradationPreference = q.hint === 'detail' ? 'maintain-resolution' : 'balanced';
    await s.setParameters(p);
  }
  #input(m) { this.desk.input({ ...m, screen: this.screen }); }
  async #message(m) {
    if (!this.live) return;
    switch (m.t) {
      case 'btn': this.lastSeq = Math.max(this.lastSeq, m.n || 0);     // a move sent before the click must not arrive after it
      // falls through
      case 'key': case 'text': case 'wheel': case 'combo': return this.#input(m);
      case 'release': return this.desk.release();
      case 'screen': {
        const list = await this.desk.screens();
        if (list.some(s => s.id === m.id)) { this.screen = m.id; this.tell({ t: 'screens', screens: list, screen: m.id }); await this.#change(); }
        return;
      }
      case 'quality': if (QUALITY[m.q]) { this.quality = m.q; await this.#change(); } return;
      case 'sound': this.sound = !!m.on; return this.#show().catch(e => { this.sound = false; this.tell({ t: 'nosound' }); return this.#change(); });
      case 'ping': return this.tell({ t: 'pong' });
      case 'clip': await this.desk.clip(String(m.s || '').slice(0, 1e6), typeof m.pic === 'string' ? m.pic : null); return m.pic && this.tell({ t: 'clipok' });
      case 'copy': { const c = await this.desk.readClip(!!m.quiet); if (c) this.tell({ t: 'clip', ...c, asked: !m.quiet }); return; }
      case 'door': return this.tell({ t: 'door', ...(await this.desk.door()) });
      case 'unlock': return this.tell({ t: 'unlocked', ...(await this.desk.unlock(this.who, String(m.user || '').slice(0, 256), String(m.pw || '').slice(0, 256)).catch(() => ({ why: 'stuck' }))) });
      case 'ls': return this.tell({ t: 'ls', r: m.r, ...(await this.desk.list(m.path ?? null)) });
      case 'tree': return this.tell({ t: 'tree', r: m.r, ...(await this.desk.tree(m.path).catch(e => ({ error: e.message }))) });
      case 'mkdir': return this.tell({ t: 'mkdirok', r: m.r, ...(await this.desk.mkdir(String(m.name), m.dir ?? null).then(name => ({ name }), e => ({ error: e.message }))) });
      case 'get': return this.#give(m);
      case 'put': return this.#take(m);
      case 'stop': this.stopped = (this.stopped || new Set()).add(m.r); return;      // the other end does not want this file any more
      case 'drop': { const f = this.files.get(m.r); if (f) { this.files.delete(m.r); await this.desk.closeWrite(f.id, false); } return; }
      case 'bye': return this.end('closed', true);
    }
  }
  async #give({ r, path }) {
    let f;
    try {
      f = await this.desk.openRead(path);
      this.tell({ t: 'getok', r, name: f.name, size: f.size });
      await pump(this.file, r, f.size, (o, n) => { if (this.over || this.stopped?.delete(r)) throw new Error('Stopped.'); return this.desk.read(f.id, o, n); });
    } catch (e) { this.tell({ t: 'fail', r, text: e.message }); } finally { if (f) this.desk.closeRead(f.id); }
  }
  async #take({ r, name, size, dir, sub }) {
    try {
      const f = await this.desk.openWrite(String(name), Number(size) || 0, dir ?? null, typeof sub === 'string' ? sub : '');
      this.files.set(r, { id: f.id, line: Promise.resolve(), got: 0, size: Number(size) || 0, name: f.name });
      this.tell({ t: 'putok', r });
    } catch (e) { this.tell({ t: 'fail', r, text: e.message }); }
  }
  #chunk(r, data) {
    const f = this.files.get(r);
    if (!f) return;
    const bytes = data.slice();
    f.line = f.line.then(async () => {
      if (!this.files.has(r)) return;
      f.got += bytes.length;
      if (bytes.length && f.got <= f.size) return this.desk.write(f.id, bytes);
      this.files.delete(r);
      const ok = !bytes.length && f.got === f.size, where = await this.desk.closeWrite(f.id, ok);
      this.tell(ok ? { t: 'putdone', r, name: f.name, where } : { t: 'fail', r, text: 'The file did not arrive whole.' });
    }).catch(e => { this.files.delete(r); this.desk.closeWrite(f.id, false); this.tell({ t: 'fail', r, text: e.message }); });
  }
  end(why = 'closed') {
    if (this.over) return;
    this.over = true; clearTimeout(this.limit); clearInterval(this.repeat); clearTimeout(this.lost); clearTimeout(this.back); clearInterval(this.watch);
    if (why !== 'refused' && why !== 'dropped') this.send({ type: 'bye' });
    this.stream?.getTracks().forEach(t => { t.onended = null; t.stop(); });
    for (const f of this.files.values()) this.desk.closeWrite(f.id, false);
    if (this.live) { this.live = false; this.desk.release(); this.desk.finished(this.sid, why); }
    const pc = this.pc; if (pc) { pc.onconnectionstatechange = null; this.ctl.onclose = null; try { this.tell({ t: 'bye' }); } catch {} setTimeout(() => pc.close(), 150); }
    this.host.gone(this);
  }
}

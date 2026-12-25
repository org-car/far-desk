// Everything that keeps strangers out.
//
// Two of your devices share one secret, made once while pairing. Every message that travels through the
// public meeting point is sealed with it (AES-256-GCM), and that includes the fingerprints WebRTC uses to check
// who is at the other end of the video. So whoever runs the meeting point can see that something was sent,
// but cannot read it, change it, or stand in the middle.

const enc = new TextEncoder(), dec = new TextDecoder();
const S = () => globalThis.crypto.subtle;

// Letters that cannot be mistaken for one another (no I, L, O, U). 12 of them = 60 bits.
export const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LEN = 12;

export function random(n) { return globalThis.crypto.getRandomValues(new Uint8Array(n)); }
export function hex(u8) { return Array.from(u8, b => b.toString(16).padStart(2, '0')).join(''); }
export function unhex(s) { return new Uint8Array((s.match(/../g) || []).map(h => parseInt(h, 16))); }
export function b64(u8) { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); }
export function unb64(s) { return Uint8Array.from(atob(s), c => c.charCodeAt(0)); }
export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export function newCode() { return Array.from(random(CODE_LEN), b => ALPHABET[b & 31]).join(''); }
export function prettyCode(c) { return c.replace(/(.{4})(?=.)/g, '$1-'); }
/** What a person typed, tidied up; null when it cannot be a code. */
export function readCode(text) {
  const c = String(text || '').toUpperCase().replace(/[\s-]/g, '')
    .replace(/O/g, '0').replace(/[IL]/g, '1').replace(/U/g, 'V');
  return c.length === CODE_LEN && [...c].every(x => ALPHABET.includes(x)) ? c : null;
}

export const PAIR_ROUNDS = 600000;
/** The meeting place and the key that a pairing code stands for. Slow on purpose: it makes guessing hopeless. */
export async function fromCode(code, rounds = PAIR_ROUNDS) {
  const base = await S().importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await S().deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('far-desk/pair/1'), iterations: rounds }, base, 384));
  return { room: hex(bits.subarray(0, 16)), key: bits.slice(16) };
}

/** A lasting secret in the form a web page may keep: usable, but impossible to read out or copy. */
export function lockSecret(u8) { return S().importKey('raw', u8, 'HKDF', false, ['deriveBits', 'deriveKey']); }
async function hkdfKey(ikm) { return ikm instanceof CryptoKey ? ikm : lockSecret(typeof ikm === 'string' ? unhex(ikm) : ikm); }
export async function hkdf(ikm, info, salt = new Uint8Array(0), len = 32) {
  const k = await hkdfKey(ikm);
  return new Uint8Array(await S().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode(info) }, k, len * 8));
}

export async function sha256(u8) { return new Uint8Array(await S().digest('SHA-256', u8)); }

export async function newExchange() {
  const pair = await S().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  return { pub: new Uint8Array(await S().exportKey('raw', pair.publicKey)), priv: pair.privateKey };
}
/** The lasting secret of a pairing: needs the one-time code AND the exchange, so a code read later is useless. */
export async function exchange(mine, theirPub, pairKey, viewerPub, hostPub, reverse = false) {
  const pub = await S().importKey('raw', theirPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await S().deriveBits({ name: 'ECDH', public: pub }, mine.priv, 256));
  const salt = await sha256(concat(viewerPub, hostPub));
  return hkdf(concat(shared, pairKey), reverse ? 'far-desk/key-back/1' : 'far-desk/key/1', salt);
}

/** Seals and opens messages for one meeting place. `side` is who I am: 'h' (the computer) or 'v' (who looks). */
export class Seal {
  constructor(room, key, side) { this.room = room; this.k = key; this.side = side; this.seen = new Set(); }
  static async forCode(code, side, rounds) {
    const { room, key } = await fromCode(code, rounds);
    const s = new Seal(room, await S().importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']), side);
    s.codeKey = key;   // goes into the lasting secret, see exchange()
    return s;
  }
  /** `secret` is 64 hex letters (kept by a computer) or a locked key (kept by a web page). */
  static async forSecret(secret, side) {
    const base = await hkdfKey(secret);
    const [room, key] = await Promise.all([hkdf(base, 'far-desk/room/1', undefined, 16),
      S().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode('far-desk/seal/1') },
        base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])]);
    return new Seal(hex(room), key, side);
  }
  get inbox() { return 'fd1/' + this.room + '/' + this.side; }
  get outbox() { return 'fd1/' + this.room + '/' + this.other; }
  #aad(from) { return enc.encode('far-desk/1|' + this.room + '|' + from); }
  get other() { return this.side === 'h' ? 'v' : 'h'; }
  async close(msg) {
    const iv = random(12), body = enc.encode(JSON.stringify({ ...msg, i: hex(random(8)) }));
    const ct = await S().encrypt({ name: 'AES-GCM', iv, additionalData: this.#aad(this.side) }, this.k, body);
    return concat(iv, new Uint8Array(ct));
  }
  /** The message, or null when it is not from the other side, was changed on the way, or was seen before. */
  async open(u8) {
    if (!u8 || u8.length < 29 || u8.length > 200000) return null;
    let msg;
    try {
      const pt = await S().decrypt({ name: 'AES-GCM', iv: u8.subarray(0, 12), additionalData: this.#aad(this.other) },
        this.k, u8.subarray(12));
      msg = JSON.parse(dec.decode(pt));
    } catch { return null; }
    if (!msg || typeof msg !== 'object' || typeof msg.i !== 'string' || this.seen.has(msg.i)) return null;
    this.seen.add(msg.i);
    if (this.seen.size > 4000) for (const x of [...this.seen].slice(0, 2000)) this.seen.delete(x);
    return msg;
  }
}

// Some routers give every connection a new outside port, so the port that the STUN server saw is not the one the other
// end will see, and nothing gets through. The port can be guessed though: many providers give each home a small block of
// ports (seen for real: 128, picked at random inside it), others count upwards. The other end then knocks at all of
// them, which opens its own router for the right one. This often saves the relay.
const BLOCK = 128, AFTER = 40, WIDE = 300;

/** `all`: the addresses of this device so far. Returns further ones that are likely, the most likely first.
 *  Nothing when the port stays the same (no need) or jumps about (no use). `told` remembers what was already said. */
export function guess(all, told = new Set()) {
  const by = new Map(), out = [];
  for (const c of all) {
    const p = String(c.candidate || '').split(' '); if (p[7] !== 'srflx' || p[2]?.toLowerCase() !== 'udp' || !/^\d+\.\d+\.\d+\.\d+$/.test(p[4])) continue;
    const x = by.get(p[4]) || by.set(p[4], { c, p, ports: new Set() }).get(p[4]); x.ports.add(+p[5]);
  }
  for (const [ip, { c, p, ports }] of by) {
    const low = Math.min(...ports), top = Math.max(...ports); if (ports.size < 2 || top - low > WIDE) continue;
    const list = []; for (let i = top + 1; i <= top + AFTER; i++) list.push(i); for (const b of new Set([...ports].map(x => Math.floor(x / BLOCK)))) for (let i = 0; i < BLOCK; i++) list.push(b * BLOCK + i);
    for (const port of list) {
      if (port < 1024 || port > 65535 || ports.has(port) || told.has(ip + port)) continue; told.add(ip + port);
      const q = p.slice(0, 8); q[5] = port; out.push({ candidate: q.join(' ') + ' raddr 0.0.0.0 rport 0', sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null });
    }
  }
  return out;
}

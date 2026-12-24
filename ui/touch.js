// Fingers on the picture -> mouse. No page needed, so it can be tested on its own.
//
//   mouse mode   slide = move the pointer (like a trackpad) · tap = click · tap, then hold and slide = drag
//   finger mode  tap = click right there · slide = scroll · tap, then hold and slide = drag
//   both         hold still = right click · two fingers tapped = right click · pinch = zoom
//                two fingers sliding = scroll (mouse mode) or move the picture (finger mode)
//
// act: move(x, y) button(b, down) click(b) wheel(dx, dy) zoom(factor, x, y) pan(dx, dy) spot(x, y) -> [0..1, 0..1] pic() -> [w, h] buzz()
const SLOP = 9, TAP = 260, AGAIN = 320, HOLD = 520;

export class Touch {
  constructor(act, { mode = 'mouse', later = (f, ms) => setTimeout(f, ms), never = t => clearTimeout(t) } = {}) { Object.assign(this, { act, mode, later, never }); this.at = [0.5, 0.5]; this.reset(); this.lastTap = null; }
  reset() { this.never(this.hold); this.n = 0; this.moved = false; this.kind = null; if (this.dragging) { this.dragging = false; this.act.button(0, false); } }
  #go(dx, dy, dt) {
    const [w, h] = this.act.pic(), v = Math.hypot(dx, dy) / Math.max(8, dt), k = 1 + Math.min(1.8, v * 0.9);         // faster fingers go further
    this.at = [Math.max(0, Math.min(1, this.at[0] + dx * k / w)), Math.max(0, Math.min(1, this.at[1] + dy * k / h))]; this.act.move(...this.at);
  }
  start(pts, t) {
    this.never(this.hold); this.never(this.coast);
    if (pts.length === 1 && !this.n) {
      this.t0 = t; this.moved = false; this.kind = null; this.max = 1; this.p0 = this.p = pts[0];
      const again = this.lastTap && t - this.lastTap.t < AGAIN && Math.hypot(pts[0][0] - this.lastTap.p[0], pts[0][1] - this.lastTap.p[1]) < 40;
      this.mayDrag = !!again; if (this.mode === 'finger' && !again) this.at = this.act.spot(...pts[0]);
      if (!again) this.hold = this.later(() => { if (this.moved || this.n !== 1) return; this.kind = 'done'; if (this.mode === 'finger') this.act.move(...this.at); this.act.click(2); this.act.buzz?.(); }, HOLD);
    } else if (pts.length === 2) { if (this.dragging) { this.dragging = false; this.act.button(0, false); } this.two = { d: dist(pts), c: mid(pts), d0: dist(pts), c0: mid(pts) }; this.kind = this.kind === 'done' ? 'done' : null; this.max = 2; }
    else this.max = pts.length;
    this.n = pts.length; this.t = t;
  }
  move(pts, t) {
    const dt = t - this.t; this.t = t; if (this.kind === 'done') return;
    if (pts.length === 1 && this.max === 1) {
      const p = pts[0]; if (!this.moved) { if (Math.hypot(p[0] - this.p0[0], p[1] - this.p0[1]) < SLOP) return; this.moved = true; this.p = this.p0 = p; this.never(this.hold); if (this.mayDrag) { this.dragging = true; this.act.button(0, true); } return; }
      const dx = p[0] - this.p[0], dy = p[1] - this.p[1]; this.p = p;
      if (this.mode === 'mouse') this.#go(dx, dy, dt); else if (this.dragging) { this.at = this.act.spot(...p); this.act.move(...this.at); } else this.#scroll(dx, dy, dt);
    } else if (pts.length === 2 && this.two) {
      const d = dist(pts), c = mid(pts), g = this.two;
      if (!this.kind) { if (Math.abs(d - g.d0) > 22) this.kind = 'zoom'; else if (Math.hypot(c[0] - g.c0[0], c[1] - g.c0[1]) > SLOP) this.kind = this.mode === 'mouse' ? 'scroll' : 'zoom'; else return; this.moved = true; g.d = d; g.c = c; return; }
      if (this.kind === 'zoom') { this.act.zoom(d / g.d, c[0], c[1]); this.act.pan(c[0] - g.c[0], c[1] - g.c[1]); } else this.#scroll(c[0] - g.c[0], c[1] - g.c[1], dt);
      g.d = d; g.c = c;
    }
  }
  #scroll(dx, dy, dt) { if (!this.scrolled) { this.scrolled = true; if (this.mode === 'finger') this.act.move(...this.at); } this.act.wheel(-dx * 1.6, -dy * 1.6); this.v = [dx / Math.max(8, dt), dy / Math.max(8, dt)]; this.vt = this.t; }
  end(pts, t) {
    if (pts.length) { this.n = pts.length; return; }                       // wait until the last finger is up
    this.never(this.hold); const quick = t - this.t0 < TAP + (this.max > 1 ? 120 : 0);
    if (this.dragging) { this.dragging = false; this.act.button(0, false); this.lastTap = null; }
    else if (!this.moved && quick && this.kind !== 'done') {
      if (this.max === 1) { if (this.mode === 'finger') this.act.move(...this.at); this.act.click(0); this.lastTap = { t, p: this.p0 }; } else if (this.max === 2) { this.act.click(2); this.lastTap = null; }
    } else { this.lastTap = null; if (this.scrolled && t - this.vt < 60 && Math.hypot(...this.v) > 0.25) this.#roll(...this.v); }
    this.n = 0; this.kind = null; this.scrolled = false; this.two = null;
  }
  /** Scrolling runs on for a moment, as fingers expect. */
  #roll(vx, vy) { this.coast = this.later(() => { this.act.wheel(-vx * 16 * 1.6, -vy * 16 * 1.6); if (Math.hypot(vx, vy) > 0.04) this.#roll(vx * 0.93, vy * 0.93); }, 16); }
}
const dist = p => Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]), mid = p => [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2];

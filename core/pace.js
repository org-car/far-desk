// "Automatic": how large the picture may be on the line there is right now, and on a computer this busy. A smaller
// picture that moves is better than a large one that stands still. No connection needed, so it can be tested on its own.
//
// step  1 = full size, then smaller; `need` is what each size wants, in bits a second.
export const SIZES = [{ by: 1, need: 5e6 }, { by: 4 / 3, need: 2.4e6 }, { by: 2, need: 9e5 }, { by: 8 / 3, need: 0 }];

export class Pace {
  constructor(now = 0) { this.i = 0; this.low = this.high = 0; this.since = now; this.patience = 30000; }
  get by() { return SIZES[this.i].by; }
  /** `room`: bits a second the line has; `tight`: the picture is being held back by the line;
   *  `behind`: by the computer, which cannot keep up. True when the size changed. */
  step({ room, tight, behind = false }, now) {
    if (now - this.since < 5000) return false;                          // a new size needs a moment to settle
    this.low = behind || (tight && room < SIZES[this.i].need * 0.85) ? this.low + 1 : 0; const free = !tight && !behind;
    this.high = this.i && free && !this.slow && room > SIZES[this.i - 1].need * 1.25 ? this.high + 1 : 0;
    // the measured room only grows when it is used, so with a quiet picture just try a larger one now and then
    const tryUp = this.i && free && now - this.since > this.patience;
    if (this.low >= 2 && this.i < SIZES.length - 1) { this.slow = behind; if (this.tried) this.patience = Math.min(300000, this.patience * 2); return this.#to(this.i + 1, now, false); }
    if (this.high >= 3 || tryUp) return this.#to(this.i - 1, now, true);
    return false;
  }
  #to(i, now, tried) { this.i = i; this.low = this.high = 0; this.since = now; this.tried = tried; return true; }
}

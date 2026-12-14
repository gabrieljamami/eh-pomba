/**
 * The 50+ message (GDD §8.6): when someone makes CHEER_SCORE points (solo: the run; a room:
 * anyone, or any team's total, and then everyone in the room sees it), a short scene plays
 * before the game over panel or the race results: the message's lines drop in one after
 * another over the sky and the ground, a confetti burst once the last one lands, held to CHEER_MS.
 */
import type { BitmapFont } from './font';
import type { Draw2D } from './sprites';
import { L } from './views';

/** The final score that plays it: solo, the run's; in a room, anyone's (team rooms: any team's total), for everyone. */
export const CHEER_SCORE = 50;
/** How long the scene lasts (ms). */
export const CHEER_MS = 3000;

/** The message: its top (lp from the play top), line spacing, and each line's delay (ms). */
const MSG_Y = 92;
const MSG_LINE = 30;
const MSG_STEP_MS = 250;
/** Each line drops this far into place over MSG_DROP_MS. */
const MSG_DROP = 10;
const MSG_DROP_MS = 180;
const MSG_SCALE = 2;

const clamp01 = (k: number) => Math.max(0, Math.min(1, k));
const easeOut = (k: number) => 1 - Math.pow(1 - k, 2);

export class CheerView {
  private t = Infinity;
  private message: readonly string[] = [];

  get active(): boolean {
    return this.t < CHEER_MS;
  }

  /** Where the confetti bursts: the middle of the message (lp from the play top). */
  get burstY(): number {
    return MSG_Y + (this.message.length * MSG_LINE) / 2;
  }

  /** `message`: one entry per line (pt.cheer). */
  start(message: readonly string[]): void {
    this.message = message;
    this.t = 0;
  }

  stop(): void {
    this.t = Infinity;
  }

  /** Advances it; true on the frame the last line lands (the confetti's moment). */
  update(dtMs: number): boolean {
    if (!this.active) return false;
    const landed = Math.max(0, this.message.length - 1) * MSG_STEP_MS + MSG_DROP_MS;
    const before = this.t;
    this.t += dtMs;
    return before < landed && this.t >= landed;
  }

  /** The message, one line after another, centred, the first in gold, into the low-res pass. */
  draw(d: Draw2D, font: BitmapFont, viewW: number, reducedMotion: boolean): void {
    if (!this.active) return;
    this.message.forEach((text, i) => {
      const lt = this.t - (reducedMotion ? 0 : i * MSG_STEP_MS);
      if (lt < 0) return;
      const drop = reducedMotion ? 0 : Math.round((1 - easeOut(clamp01(lt / MSG_DROP_MS))) * MSG_DROP);
      const x = Math.round(viewW / 2 - (font.width(text) * MSG_SCALE) / 2);
      font.drawOutlinedGL(d, L.hud, text, x, MSG_Y + i * MSG_LINE - drop, MSG_SCALE, i === 0);
    });
  }
}

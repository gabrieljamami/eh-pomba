/**
 * Easter egg (GDD §8.6): when someone makes KISS_SCORE points (solo: the run; a room: anyone, or
 * any team's total, and then everyone in the room sees it), this scene plays before the game
 * over panel or the race results. KISS_MS
 * long, in three parts: the message alone with Japinha standing on the right (INTRO_MS), then the
 * animation (ANIM_MS: Cayo runs in from the left, stops beside her and says "UAU, QUE JAPINHA
 * GATA EM!" (his recorded voice, KISS_VOICE) in a speech balloon typed out in step with it, then
 * kisses her and a heart pops up between them), then the last frame held (HOLD_MS). Japinha
 * never moves.
 */
import { GROUND_Y } from '../config';
import type { Frame } from '../assets/loader';
import type { BitmapFont } from './font';
import type { Draw2D } from './sprites';
import { L, texelPx, type CharacterArt, type CharPass } from './views';

/** The final score that plays it: solo, the run's; in a room, anyone's (team rooms: any team's total), for everyone. */
export const KISS_SCORE = 50;
/** Who runs in from the left. */
export const KISS_RUNNER = 'cayo';
/** Who stands on the right: Japinha, an NPC (roles.npcs in assets.json), not a playable character. */
export const KISS_PARTNER = 'japinha';
/** Cayo saying the balloon's line (served from the `assets/` folder). */
export const KISS_VOICE = './sounds/cayo-to-japinha.mp3';
/**
 * When Cayo says each word of the balloon in KISS_VOICE (ms from the clip's start, read off its
 * loudness): UAU, / QUE / JAPINHA / GATA / EM!. Each word's letters type in while he says it.
 * A balloon with another number of words types at the even TYPE_ rhythm instead.
 */
const VOICE_WORDS: [number, number][] = [[160, 380], [460, 660], [720, 960], [960, 1120], [1220, 1440]];
/** The message alone, then the animation, then the last frame held. */
const INTRO_MS = 2000;
const ANIM_MS = 5000;
const HOLD_MS = 3000;
export const KISS_MS = INTRO_MS + ANIM_MS + HOLD_MS;

/** The animation's timeline (ms from its start, after INTRO_MS). */
const RUN_END = 1500; // Cayo arrives beside Japinha
const BALLOON_AT = 1650; // the balloon opens…
const VOICE_AT = 1750; // …and he says it (the clip starts), the letters typing in with his voice
const BALLOON_END = 3850; // the balloon goes, just before the kiss
const KISS_AT = 4050; // he leans in, and the heart pops
const KISS_END = 4850; // he straightens up; the rest is held
/**
 * The fallback typing rhythm (a balloon that doesn't match VOICE_WORDS): the wait after each
 * character (ms). Letters come quickly, a little uneven like speech; the comma is a breath.
 */
const TYPE_LETTER = 48;
const TYPE_JITTER = 10;
const TYPE_SPACE = 70;
const TYPE_COMMA = 260;
const TYPE_END = 220;
/** Cayo's stride: one move frame this long, with a small bounce. */
const STRIDE_MS = 130;
const STRIDE_BOUNCE = 2;
/** Japinha stands this far right of the middle (lp); Cayo stops PAIR_DX left of her. */
const PARTNER_DX = 26;
const PAIR_DX = 34;
/** How far Cayo leans in to kiss (lp and degrees). */
const LEAN_DX = 6;
const LEAN_DEG = 7;
/** The heart's pixel size (lp per heart pixel) at its peak and once settled. */
const HEART_POP = 3;
const HEART_REST = 2;
/** It sits this far above the feet line (lp), between the two faces, and drifts up after. */
const HEART_Y = 66;
const HEART_RISE = 10;

/** The message: its top (lp from the play top), line spacing, and each line's delay (ms). */
const MSG_Y = 92;
const MSG_LINE = 30;
const MSG_STEP_MS = 250;
/** Each line drops this far into place over MSG_DROP_MS. */
const MSG_DROP = 10;
const MSG_DROP_MS = 180;
const MSG_SCALE = 2;

/** The speech balloon: its bottom sits this far above Cayo's feet (lp, the tail below it). */
const BALLOON_BOTTOM = 66;
const BALLOON_PAD = 4;
const BALLOON_LINE = 11;
const BALLOON_TAIL = 5;
/** Kept this far inside the screen edges. */
const BALLOON_MARGIN = 3;
const BALLOON_POP_MS = 120;

/** The big heart: o outline, r red, w highlight. */
const HEART = [
  '..ooo.ooo..',
  '.orrrorrro.',
  'orwwrrrrrro',
  'orwrrrrrrro',
  'orrrrrrrrro',
  '.orrrrrrro.',
  '..orrrrro..',
  '...orrro...',
  '....oro....',
  '.....o.....',
];
/** The little hearts that float up after the kiss. */
const SMALL_HEART = [
  '.r.r.',
  'rrrrr',
  'rrrrr',
  '.rrr.',
  '..r..',
];
const HEART_COLOURS: Record<string, number> = { o: 0x5a0f1e, r: 0xe8303c, w: 0xffc6cf };
/** The little hearts: start (lp from the big heart's centre) and delay after the kiss (ms). */
const SMALL_HEARTS = [
  { dx: -14, delay: 250 },
  { dx: 13, delay: 650 },
  { dx: -4, delay: 1050 },
];
const SMALL_RISE_MS = 1100;
const SMALL_RISE = 26;

type Anim = CharacterArt['idle'];
export type KissEvent = 'balloon' | 'voice' | 'kiss';

/**
 * When each character of `text` shows, ms after the voice clip starts: each word's characters
 * spread evenly over the time he says it (a space shows with the next word).
 */
function typeTimes(text: string): number[] {
  const words = text.split(' ');
  if (words.length !== VOICE_WORDS.length) return evenTypeTimes(text);
  const at: number[] = [];
  words.forEach((word, k) => {
    const [start, end] = VOICE_WORDS[k];
    if (k > 0) at.push(start);
    for (let j = 0; j < word.length; j++) at.push(start + ((end - start) * j) / word.length);
  });
  return at;
}

/** The even rhythm, from the clip's first word on. */
function evenTypeTimes(text: string): number[] {
  const at: number[] = [];
  let t = VOICE_WORDS[0][0];
  [...text].forEach((ch, i) => {
    at.push(t);
    // An even, slightly uneven beat: −1, 0 or +1 jitter step by position (no randomness).
    const jitter = (((i * 7) % 3) - 1) * TYPE_JITTER;
    t += ch === ',' ? TYPE_COMMA : ch === ' ' ? TYPE_SPACE : '!?.'.includes(ch) ? TYPE_END : TYPE_LETTER + jitter;
  });
  return at;
}

/** Horizontal runs of one colour per row, so a heart is a few rects, not one per pixel. */
function runs(rows: string[]): { x: number; y: number; w: number; c: number }[] {
  const out: { x: number; y: number; w: number; c: number }[] = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const ch = row[x];
      let n = 1;
      while (row[x + n] === ch) n++;
      if (ch !== '.') out.push({ x, y, w: n, c: HEART_COLOURS[ch] });
      x += n;
    }
  });
  return out;
}

const BIG = runs(HEART);
const SMALL = runs(SMALL_HEART);

const DEG = Math.PI / 180;
const clamp01 = (k: number) => Math.max(0, Math.min(1, k));
const easeOut = (k: number) => 1 - Math.pow(1 - k, 2);

export class KissView {
  private t = Infinity;
  /** The balloon's lines typed as one text (a line break counts as a space), and when each character shows. */
  private typeAt: number[];

  /** `balloon`: what Cayo says, one entry per line. */
  constructor(private runner: CharacterArt, private partner: CharacterArt, private balloon: readonly string[]) {
    this.typeAt = typeTimes(balloon.join(' '));
  }

  get active(): boolean {
    return this.t < KISS_MS;
  }

  start(): void {
    this.t = 0;
  }

  stop(): void {
    this.t = Infinity;
  }

  /** Advances it; returns what happened this frame (for its sounds). */
  update(dtMs: number): KissEvent[] {
    if (!this.active) return [];
    const before = this.t - INTRO_MS;
    this.t += dtMs;
    const after = this.t - INTRO_MS;
    const ev: KissEvent[] = [];
    const crossed = (at: number) => before < at && after >= at;
    if (crossed(BALLOON_AT)) ev.push('balloon');
    if (crossed(VOICE_AT)) ev.push('voice');
    if (crossed(KISS_AT)) ev.push('kiss');
    return ev;
  }

  /** How many characters of the balloon show at animation time `a`. */
  private typed(a: number): number {
    let n = 0;
    while (n < this.typeAt.length && a >= VOICE_AT + this.typeAt[n]) n++;
    return n;
  }

  /** The animation's clock: 0 at its start, held at ANIM_MS after it (negative before). */
  private get a(): number {
    return Math.min(this.t - INTRO_MS, ANIM_MS);
  }

  /** Cayo's and Japinha's x (lp) and how far into the kiss lean Cayo is (0–1). */
  private positions(viewW: number): { xL: number; xR: number; lean: number } {
    const a = this.a;
    const xR = viewW / 2 + PARTNER_DX;
    const start = -40;
    const stop = xR - PAIR_DX;
    const lean = a < KISS_AT - 200 || a > KISS_END ? 0 : a < KISS_AT ? (a - (KISS_AT - 200)) / 200 : a > KISS_END - 200 ? (KISS_END - a) / 200 : 1;
    const xL = start + (stop - start) * easeOut(clamp01(a / RUN_END)) + LEAN_DX * lean;
    return { xL, xR, lean };
  }

  /** Draws both characters and the hearts into the character pass. */
  draw(p: CharPass, viewW: number, reducedMotion: boolean, layer: number = L.player): void {
    if (!this.active) return;
    const a = this.a;
    const { xL, xR, lean } = this.positions(viewW);
    // Japinha: still, facing left (the art faces right, so mirrored).
    const pi = this.partner.idle;
    this.drawChar(p, layer, pi, pi.frames[pi.seq[0]], xR, GROUND_Y, true, 0);
    if (a < 0) return;
    // Cayo: his move frames as a run, then standing; a small hop of joy on the kiss.
    const running = a < RUN_END;
    const stride = Math.floor(a / STRIDE_MS);
    const run = this.runner.doubleJump ?? this.runner.jump;
    const anim = running && run ? run : this.runner.idle;
    const f = anim.frames[anim.seq[running ? stride % anim.seq.length : 0]];
    const bounce = running && !reducedMotion && stride % 2 === 0 ? STRIDE_BOUNCE : 0;
    const hop = reducedMotion || lean < 1 ? 0 : Math.round(Math.sin(clamp01((a - KISS_AT) / 300) * Math.PI) * 3);
    this.drawChar(p, layer, anim, f, xL, GROUND_Y - bounce - hop, false, LEAN_DEG * lean);

    if (a < KISS_AT) return;
    // The hearts run on the real clock: they keep floating and beating while the end is held.
    const ht = this.t - INTRO_MS - KISS_AT;
    // The big heart pops (small → big → settled), drifts up a little and keeps beating.
    const px = reducedMotion ? HEART_REST : ht < 90 ? 1 : ht < 260 ? HEART_POP : HEART_REST;
    const rise = reducedMotion ? 0 : Math.round(clamp01((ht - 260) / (KISS_MS - INTRO_MS - KISS_AT - 260)) * HEART_RISE);
    const beatT = this.t - INTRO_MS - KISS_AT - 400;
    const beat = !reducedMotion && beatT > 0 && Math.floor(beatT / 350) % 2 === 0 ? 1 : 0;
    const hx = (xL - LEAN_DX * lean + xR) / 2;
    const hy = GROUND_Y - HEART_Y - rise;
    this.drawHeart(p.draw, layer + 1, BIG, HEART[0].length, HEART.length, hx, hy, px, 1, beat);
    for (const s of SMALL_HEARTS) {
      const st = ht - s.delay;
      if (st < 0 || st > SMALL_RISE_MS || reducedMotion) continue;
      const sk = st / SMALL_RISE_MS;
      const sx = hx + s.dx + Math.round(Math.sin(sk * Math.PI * 2) * 2);
      const sy = hy - 6 - Math.round(sk * SMALL_RISE);
      this.drawHeart(p.draw, layer + 1, SMALL, SMALL_HEART[0].length, SMALL_HEART.length, sx, sy, 1, 1 - sk * sk, 0);
    }
  }

  /**
   * The message (one line after another, centred, the first in gold) and Cayo's speech balloon,
   * into the low-res pass.
   */
  drawText(d: Draw2D, font: BitmapFont, viewW: number, message: readonly string[], reducedMotion: boolean): void {
    if (!this.active) return;
    message.forEach((text, i) => {
      const lt = this.t - (reducedMotion ? 0 : i * MSG_STEP_MS);
      if (lt < 0) return;
      const drop = reducedMotion ? 0 : Math.round((1 - easeOut(clamp01(lt / MSG_DROP_MS))) * MSG_DROP);
      const x = Math.round(viewW / 2 - (font.width(text) * MSG_SCALE) / 2);
      font.drawOutlinedGL(d, L.hud, text, x, MSG_Y + i * MSG_LINE - drop, MSG_SCALE, i === 0);
    });
    const a = this.a;
    if (a >= BALLOON_AT && a < BALLOON_END) this.drawBalloon(d, font, viewW, this.typed(a), a - BALLOON_AT, reducedMotion);
  }

  /**
   * A white speech balloon over Cayo's head, its tail pointing at him, kept on screen. It opens
   * at its full size; the first `shown` characters of its text are typed in it so far.
   */
  private drawBalloon(d: Draw2D, font: BitmapFont, viewW: number, shown: number, bt: number, reducedMotion: boolean): void {
    const lines = this.balloon;
    if (!reducedMotion && bt < BALLOON_POP_MS / 2) return;
    const cx = Math.round(this.positions(viewW).xL);
    const textW = Math.max(...lines.map((s) => font.width(s)));
    const w = textW + BALLOON_PAD * 2;
    const h = lines.length * BALLOON_LINE + BALLOON_PAD * 2 - 1;
    const x = Math.round(Math.max(BALLOON_MARGIN, Math.min(viewW - BALLOON_MARGIN - w, cx - w / 2)));
    const bottom = GROUND_Y - BALLOON_BOTTOM;
    const y = bottom - h;
    const ink = 0x1a1a1a;
    const paper = 0xffffff;
    const layer = L.hud;
    // Rounded box: the outline, then the paper inside it.
    d.rect(layer, x + 1, y, w - 2, h, ink);
    d.rect(layer, x, y + 1, w, h - 2, ink);
    d.rect(layer, x + 2, y + 1, w - 4, h - 2, paper);
    d.rect(layer, x + 1, y + 2, w - 2, h - 4, paper);
    // The tail: a little triangle down to Cayo, inside the box's width.
    const tx = Math.max(x + 6, Math.min(x + w - 6, cx));
    for (let k = 0; k < BALLOON_TAIL; k++) {
      const half = BALLOON_TAIL - 1 - k;
      d.rect(layer, tx - half - 1, bottom - 1 + k, half * 2 + 2, 1, ink);
      if (half > 0) d.rect(layer, tx - half, bottom - 1 + k, half * 2, 1, paper);
    }
    // Left-aligned, so the letters type in from the left like a typewriter.
    let first = 0;
    lines.forEach((s, i) => {
      const part = s.slice(0, Math.max(0, shown - first));
      first += s.length + 1;
      if (part) font.drawGL(d, layer + 0.5, part, x + BALLOON_PAD, y + BALLOON_PAD + i * BALLOON_LINE, 1, 'black');
    });
  }

  /** One character, feet on `feetY`, anchored bottom-centre like PlayerView. */
  private drawChar(p: CharPass, layer: number, a: Anim, f: Frame, x: number, feetY: number, flip: boolean, deg: number): void {
    const s = p.scale;
    const dx = texelPx(a.kx, s, 1);
    const dy = texelPx(a.ky, s, 1);
    const w = (f.w * dx) / s;
    const h = (f.h * dy) / s;
    // Rotating about the frame's centre would swing the feet: shift back so they stay planted.
    const shift = (h / 2) * Math.sin(deg * DEG);
    const left = Math.round((x + shift - w / 2) * s) / s;
    const top = Math.round((feetY + ((1 + a.feet) * dy) / s - h) * s) / s;
    p.draw.sprite(layer, f, left + w / 2, top + h / 2, { w, h, flipX: flip, rot: deg * DEG });
  }

  /** A pixel heart centred on (cx, cy), `px` lp per heart pixel, `grow` extra pixels each side. */
  private drawHeart(d: Draw2D, layer: number, rects: ReturnType<typeof runs>, cols: number, rows: number, cx: number, cy: number, px: number, alpha: number, grow: number): void {
    const sx = px + grow / cols;
    const sy = px + grow / rows;
    const x0 = Math.round(cx - (cols * sx) / 2);
    const y0 = Math.round(cy - (rows * sy) / 2);
    for (const r of rects) {
      d.rect(layer, x0 + Math.round(r.x * sx), y0 + Math.round(r.y * sy), Math.round((r.x + r.w) * sx) - Math.round(r.x * sx), Math.round((r.y + 1) * sy) - Math.round(r.y * sy), r.c, alpha);
    }
  }
}

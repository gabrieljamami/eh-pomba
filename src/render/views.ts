/**
 * World views: read WorldState (previous and current tick), interpolate, round to whole lp and
 * draw through Draw2D. Nothing here changes the sim.
 */
import type { AnimRef, Assets, CharacterAnims, CharacterDef, Frame, PillarSkinDef, TileRow } from '../assets/loader';
import {
  FLAP_IMPULSE, GRAVITY, GROUND_Y, HITBOX_H, PILLAR_WIDTH, PLAYER_X, ROT_DOWN, ROT_LERP, ROT_UP, SAW_VISUAL,
  TERMINAL_VY,
} from '../config';
import { slideOffset } from '../sim/course';
import { sawCentre, type WorldState } from '../sim/world';
import type { Team } from '../net/protocol';
import type { BitmapFont } from './font';
import type { Draw2D } from './sprites';

export const L = {
  sky: 0,
  clouds: 1,
  outline: 2,
  saw: 3,
  pillar: 4,
  chain: 5,
  particle: 6,
  player: 7,
  groundOutline: 8,
  ground: 9,
  fx: 10,
  hud: 11,
  overlay: 13,
} as const;

const DEG = Math.PI / 180;
/** The characters' feet are this far below the hitbox centre (lp, at zoom 1). */
export const FEET_DY = HITBOX_H / 2 + 2;
/** The middle of the ~53 lp body, relative to the hitbox centre (for effects such as Appearing). */
export const BODY_DY = FEET_DY - 27;
/** Render-only gravity for the death fall (lp/s²) and the pop height before it (lp). */
const DEATH_GRAVITY = GRAVITY * 3600;
const DEATH_POP = 32;

export interface ViewCtx {
  viewW: number;
  viewH: number;
  topExtra: number;
  reducedMotion: boolean;
  hazardOutline: boolean;
}

// ---------------------------------------------------------------------------
// Sky (z 0) and the ground (z 7)
// ---------------------------------------------------------------------------

/** The sky picture's size on screen: lp per texel (one texel per art pixel). */
const SKY_SCALE = 3;
/** The sky moves at this fraction of the world's speed (far away: slowly, as the players go). */
const SKY_PARALLAX = 0.08;

/**
 * The doves crossing the sky (scenery, behind the pillars): a pair, now and then, far away: the
 * small far dove (`roles.doveFar`) with chunky texels (FAR_DOVE_SCALE lp each) and a soft outline,
 * flapping lazily. They fly right at FAR_DOVE_SPEED while the world goes by at FAR_DOVE_PARALLAX of
 * its speed (far, so slowly), so they drift back across the screen during a run and fly on ahead
 * when it stops. Render-only (Math.random is fine here).
 */
const FAR_DOVE_SCALE = 2;
const FAR_DOVE_SPEED = 6; // lp/s
const FAR_DOVE_PARALLAX = 0.3;
const FAR_DOVE_FLAP_MS = 220;
/** The title doves' wing frame lasts this long. */
export const DOVE_FLAP_MS = 200;
/** The follower flies this far behind and below the leader (lp): 9 × 4 texels, as in the logo. */
const DOVE_FOLLOW_X = 18, DOVE_FOLLOW_Y = 8;
/** Waits before a pair crosses: the first one, then between crossings (ms, random in the range). */
const DOVE_FIRST_WAIT: [number, number] = [2000, 5000];
const DOVE_WAIT: [number, number] = [6000, 14000];
/** The band of sky they cross, lp from the play top. */
const DOVE_Y: [number, number] = [28, 140];
const between = ([a, b]: [number, number]) => a + Math.random() * (b - a);

export class BackgroundView {
  private sky: Frame;
  /** The colour under the sky picture, for views taller than it. */
  private skyFill: number;
  /** How far the sky has moved left (lp), and the scroll it last followed. */
  private skyX = 0;
  private lastScroll: number | null = null;
  private groundTop: Frame;
  private groundFill: Frame;
  private dove: Frame[];
  /** The crossing pair: the leader's top-left (lp), or waiting `waitMs` until the next one. */
  private flock = { active: false, x: 0, y: 0, waitMs: between(DOVE_FIRST_WAIT), t: 0 };

  constructor(assets: Assets) {
    this.sky = assets.frames(assets.roles.sky)[0];
    const fill = (assets.entry(assets.roles.sky) as { fillBelow?: string }).fillBelow;
    this.skyFill = fill ? parseInt(fill.slice(1), 16) : 0x71a3ff;
    const g = assets.roles.groundTiles;
    this.groundTop = assets.tile(assets.roles.obstacleTileset, g.top[0], g.top[1]);
    this.groundFill = assets.tile(assets.roles.obstacleTileset, g.fill[0], g.fill[1]);
    this.dove = assets.frames(assets.roles.doveFar);
  }

  /** scroll is the world scroll in lp (the menus' ground scroll included). */
  draw(d: Draw2D, v: ViewCtx, dtMs: number, scroll: number): void {
    // The sky follows the world's forward steps only: a new run resets the scroll, and the sky
    // must not jump back with it.
    const ds = this.lastScroll === null ? 0 : scroll - this.lastScroll;
    this.lastScroll = scroll;
    if (ds > 0 && ds < 64) this.skyX += ds * SKY_PARALLAX * (v.reducedMotion ? 0.5 : 1);
    // The picture from the top of the view, every other copy mirrored so the edges meet
    // seamlessly; its bottom colour fills the rest down to the ground.
    const tw = this.sky.w * SKY_SCALE;
    const th = this.sky.h * SKY_SCALE;
    const top = -v.topExtra;
    const x0 = -(Math.round(this.skyX) % (2 * tw));
    for (let n = 0, x = x0; x < v.viewW; n++, x += tw) {
      if (x + tw > 0) d.spriteTL(L.sky, this.sky, x, top, { scale: SKY_SCALE, flipX: n % 2 === 1 });
    }
    if (top + th < GROUND_Y) d.rect(L.sky, 0, top + th, v.viewW, GROUND_Y - top - th, this.skyFill);
    this.drawDoves(d, v, dtMs, ds > 0 && ds < 64 ? ds : 0);
    // Ground: grass row + dirt fill to the bottom of the view.
    const off = -(Math.round(scroll) % 16);
    if (v.hazardOutline) {
      d.rect(L.groundOutline, 0, GROUND_Y - 2, v.viewW, 1, 0x000000);
      d.rect(L.groundOutline, 0, GROUND_Y - 1, v.viewW, 1, 0xffffff);
    }
    const bottom = v.viewH - v.topExtra;
    for (let x = off; x < v.viewW; x += 16) {
      d.spriteTL(L.ground, this.groundTop, x, GROUND_Y);
      for (let y = GROUND_Y + 16; y < bottom; y += 16) d.spriteTL(L.ground, this.groundFill, x, y);
    }
  }

  /** The pair of far doves crossing the sky: moves, flaps and draws it; `ds` is this frame's world scroll. */
  private drawDoves(d: Draw2D, v: ViewCtx, dtMs: number, ds: number): void {
    const f = this.flock;
    const slow = v.reducedMotion ? 0.5 : 1;
    const vx = (FAR_DOVE_SPEED * dtMs) / 1000 * slow - ds * FAR_DOVE_PARALLAX;
    const fw = this.dove[0].w * FAR_DOVE_SCALE;
    const left = -DOVE_FOLLOW_X - fw; // the pair's extent around the leader's x
    if (!f.active) {
      f.waitMs -= dtMs;
      if (f.waitMs > 0) return;
      // In from the side they are heading to: the right while the world goes by, else the left.
      f.active = true;
      f.x = vx < 0 ? v.viewW - left : -fw;
      f.y = Math.round(between(DOVE_Y));
      f.t = 0;
    }
    f.x += vx;
    f.t += dtMs;
    if (f.x + fw < left || f.x + left > v.viewW + fw) {
      f.active = false;
      f.waitMs = between(DOVE_WAIT);
      return;
    }
    const flap = FAR_DOVE_FLAP_MS / slow;
    const bob = (phase: number) => (v.reducedMotion ? 0 : Math.round(Math.sin(f.t / 700 + phase)) * FAR_DOVE_SCALE);
    const frame = (phase: number) => this.dove[Math.floor(f.t / flap + phase) % 2];
    const x = Math.round(f.x);
    const o = { scale: FAR_DOVE_SCALE };
    d.spriteTL(L.clouds, frame(1), x - DOVE_FOLLOW_X, f.y + DOVE_FOLLOW_Y + bob(2), o);
    d.spriteTL(L.clouds, frame(0), x, f.y + bob(0), o);
  }
}

// ---------------------------------------------------------------------------
// Pillars, saws and chains (z 4)
// ---------------------------------------------------------------------------

interface SkinTiles {
  bottomCap: Frame[];
  bottomBody: Frame[][];
  topCap: Frame[];
  topBody: Frame[][];
  flipTopCap: boolean;
}

export class CourseView {
  private skins: Record<string, SkinTiles> = {};
  private saw: Frame[];
  private chain: Frame;
  private t = 0;

  constructor(assets: Assets) {
    const ts = assets.roles.obstacleTileset;
    const row = (r: TileRow) => r.map(([c, rr]) => assets.tile(ts, c, rr));
    for (const [name, s] of Object.entries(assets.roles.pillarSkins) as [string, PillarSkinDef][]) {
      this.skins[name] = {
        bottomCap: row(s.bottomCap),
        bottomBody: s.bottomBody.map(row),
        topCap: row(s.topCap),
        topBody: s.topBody.map(row),
        flipTopCap: s.flipTopCap,
      };
    }
    this.saw = assets.frames('traps.saw.on');
    this.chain = assets.frames('traps.platforms.chain')[0];
  }

  draw(d: Draw2D, v: ViewCtx, s: WorldState, alpha: number, dtMs: number, frozen: boolean): void {
    if (!frozen) this.t += dtMs;
    const scroll = s.prevScroll + (s.scroll - s.prevScroll) * alpha;
    const viewTop = -v.topExtra;
    const sawFrame = this.saw[Math.floor(this.t / 50) % this.saw.length];
    for (const p of s.pairs) {
      if (!p.active) continue;
      const x = Math.round(p.x - scroll);
      if (x > v.viewW || x + PILLAR_WIDTH < 0) continue;
      const dy = Math.round(slideOffset(p, s.tick));
      const top = Math.round(p.gapTop) + dy; // bottom edge of the top pillar
      const bot = Math.round(p.gapBottom) + dy; // top edge of the bottom pillar
      const skin = this.skins[p.skin] ?? this.skins.grass;

      if (v.hazardOutline) {
        d.rect(L.outline, x - 2, viewTop, PILLAR_WIDTH + 4, top - viewTop + 2, 0x000000);
        d.rect(L.outline, x - 1, viewTop, PILLAR_WIDTH + 2, top - viewTop + 1, 0xffffff);
        d.rect(L.outline, x - 2, bot - 2, PILLAR_WIDTH + 4, GROUND_Y - bot + 2, 0x000000);
        d.rect(L.outline, x - 1, bot - 1, PILLAR_WIDTH + 2, GROUND_Y - bot + 1, 0xffffff);
      }

      // Top pillar: cap at its bottom end, body repeating upward to the view top.
      for (let k = 0; k < 2; k++) d.spriteTL(L.pillar, skin.topCap[k], x + k * 16, top - 16, { flipY: skin.flipTopCap });
      let n = 0;
      for (let y = top - 32; y > viewTop - 16; y -= 16, n++) {
        const r = skin.topBody[n % skin.topBody.length];
        for (let k = 0; k < 2; k++) d.spriteTL(L.pillar, r[k], x + k * 16, y);
      }
      // Bottom pillar: cap on top, body down to the ground (the ground covers the rest).
      for (let k = 0; k < 2; k++) d.spriteTL(L.pillar, skin.bottomCap[k], x + k * 16, bot);
      n = 0;
      for (let y = bot + 16; y < GROUND_Y; y += 16, n++) {
        const r = skin.bottomBody[n % skin.bottomBody.length];
        for (let k = 0; k < 2; k++) d.spriteTL(L.pillar, r[k], x + k * 16, y);
      }

      // Saw half-embedded in one lip (drawn behind the pillar).
      if (p.sawSide !== 0) {
        const cx = x + PILLAR_WIDTH / 2;
        const cy = Math.round(sawCentre(p, dy));
        if (v.hazardOutline) {
          d.sprite(L.outline, sawFrame, cx, cy, { w: SAW_VISUAL + 4, h: SAW_VISUAL + 4, r: 0, g: 0, b: 0 });
          d.sprite(L.outline, sawFrame, cx, cy, { w: SAW_VISUAL + 2, h: SAW_VISUAL + 2, flash: 1 });
        }
        d.sprite(L.saw, sawFrame, cx, cy);
      }
      // Sliding pairs: chains down the top pillar's face as a "this moves" tell.
      if (p.kind === 'sliding') {
        for (const cx of [x + 4, x + PILLAR_WIDTH - 12]) {
          for (let y = top - 24; y > viewTop - 8; y -= 8) d.spriteTL(L.chain, this.chain, cx, y);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Player (z 6)
// ---------------------------------------------------------------------------

interface Anim {
  frames: Frame[];
  seq: number[];
  fps: number;
  /** lp per texel on each axis (1 for the 64 × 64 move frames). */
  kx: number;
  ky: number;
  /** Texel rows the frame hangs below the feet line (a picture around the character). */
  feet: number;
}

export interface CharacterArt {
  def: CharacterDef;
  idle: Anim;
  doubleJump: Anim | null;
  jump: Anim | null;
  fall: Anim | null;
  hit: Anim | null;
  dazed: { frame: Frame; kx: number; ky: number; feet: number };
}

export function loadCharacterArt(assets: Assets, def: CharacterDef): CharacterArt {
  const set: CharacterAnims = def.anims;
  const anim = (ref?: AnimRef): Anim | null => {
    if (!ref || !assets.has(ref.key) || !assets.isLoaded(ref.key)) return null;
    const e = assets.entry(ref.key);
    const frames = assets.frames(ref.key);
    return {
      frames, seq: ref.frames ?? frames.map((_, i) => i), fps: ref.fps ?? assets.defaultFps,
      kx: e.lpPerTexelX ?? 1, ky: e.lpPerTexelY ?? 1, feet: e.feetTexels ?? 0,
    };
  };
  const idle = anim(set.idle)!;
  const dz = set.dazed;
  let dazed = { frame: idle.frames[0], kx: idle.kx, ky: idle.ky, feet: idle.feet };
  if (dz && assets.has(dz.key) && assets.isLoaded(dz.key)) {
    const e = assets.entry(dz.key);
    const f = assets.frames(dz.key)[dz.frame];
    if (f) dazed = { frame: f, kx: e.lpPerTexelX ?? 1, ky: e.lpPerTexelY ?? 1, feet: e.feetTexels ?? 0 };
  }
  return {
    def, idle, dazed,
    doubleJump: anim(set.doubleJump), jump: anim(set.jump), fall: anim(set.fall), hit: anim(set.hit),
  };
}

/** The character pass: its batch and the screen scale (device px per lp). */
export interface CharPass {
  draw: Draw2D;
  scale: number;
}

/** Device px per texel on one axis (whole pixels keep the art crisp). */
export function texelPx(k: number, scale: number, zoom: number): number {
  return Math.max(1, Math.round(scale * zoom * k));
}

function frameAt(a: Anim, ms: number, loop: boolean): Frame {
  let k = Math.floor((ms / 1000) * a.fps);
  k = loop ? k % a.seq.length : Math.min(k, a.seq.length - 1);
  return a.frames[a.seq[k]];
}

export type PlayerMode = 'idle' | 'fly' | 'dead' | 'celebrate';

/** Celebrate mode: one bounce every CELEBRATE_MS, CELEBRATE_HEIGHT lp high. */
const CELEBRATE_MS = 500;
const CELEBRATE_HEIGHT = 12;

export class PlayerView {
  art!: CharacterArt;
  mode: PlayerMode = 'idle';
  private t = 0; // ms in mode
  private hopT = Infinity; // ms since last hop
  private rot = 0; // degrees
  private air: 'jump' | 'fall' = 'jump';
  private deadT = 0;
  private deadY = 0;
  private deadVy = 0;
  private deadRot = 0;
  /** Multiplayer, out of the race: the fall stops on the ground and it stays there, dazed. */
  private grounded = false;
  private landed = false;
  private flashMs = 0;
  hidden = false;

  setCharacter(art: CharacterArt): void {
    this.art = art;
  }

  setMode(m: PlayerMode): void {
    this.mode = m;
    this.t = 0;
    if (m !== 'fly') this.rot = 0;
    this.hopT = Infinity;
  }

  hop(): void {
    this.hopT = 0;
  }

  /**
   * Starts the death sequence at the player's current y (render-only animation). `ground`: out
   * of the race, so it lands on the ground and stays there in its dazed pose (see ground()).
   */
  die(y: number, reducedMotion: boolean, ground = false): void {
    this.mode = 'dead';
    this.deadT = 0;
    this.deadY = y;
    this.deadVy = -Math.sqrt(2 * DEATH_GRAVITY * DEATH_POP); // pops up, then falls with gravity
    this.deadRot = this.rot;
    this.flashMs = reducedMotion ? 0 : 34; // 2 frames of pure white
    this.grounded = ground;
    this.landed = false;
  }

  /** A death turned out to be the last (no life left): the fall now stops on the ground. */
  ground(): void {
    this.grounded = true;
  }

  /** Lies on the ground for good (or is falling there). */
  get isGrounded(): boolean {
    return this.mode === 'dead' && this.grounded;
  }

  update(dtMs: number, frozen: boolean): void {
    this.t += dtMs;
    this.hopT += dtMs;
    if (this.flashMs > 0) this.flashMs -= dtMs;
    if (this.mode === 'dead' && !frozen) {
      this.deadT += dtMs;
      if (this.landed) return;
      const dt = dtMs / 1000;
      this.deadVy += DEATH_GRAVITY * dt;
      this.deadY += this.deadVy * dt;
      // Off the screen it turns to +90°; one that stays on the ground falls upright.
      this.deadRot += ((this.grounded ? 0 : 90) - this.deadRot) * Math.min(1, dt * 6);
      // On the ground: sits there dazed (feet on the ground line).
      const floor = GROUND_Y - FEET_DY;
      if (this.grounded && this.deadY >= floor && this.deadVy > 0) {
        this.deadY = floor;
        this.deadRot = 0;
        this.landed = true;
      }
    }
  }

  /** The lp y of the character while dead (for off-screen checks). */
  get deathY(): number {
    return this.deadY;
  }

  /**
   * Draws the character into the full-resolution character pass. In 'fly' mode, y/vy come from
   * the sim (interpolated); y is the hitbox centre. Frames are anchored bottom-centre on the feet
   * line (FEET_DY below y, ×zoom) and snapped to whole device pixels.
   */
  draw(p: CharPass, x: number, y: number, vy: number, o: { zoom?: number; layer?: number; alpha?: number; tint?: number; still?: boolean } = {}): void {
    if (this.hidden) return;
    const a = this.art;
    const zoom = o.zoom ?? 1;
    const layer = o.layer ?? L.player;
    let anim: Anim = a.idle;
    let f: Frame;
    let rot = 0;
    let sx = 1;
    let sy = 1;
    let cy = y;
    if (this.mode === 'idle') {
      f = frameAt(a.idle, this.t, true);
    } else if (this.mode === 'celebrate') {
      // Bounces in place playing its hop (still: reduced motion, the hop pose without bouncing).
      const dj = a.doubleJump ?? a.jump ?? a.idle;
      anim = dj;
      const ph = (this.t % CELEBRATE_MS) / CELEBRATE_MS;
      f = frameAt(dj, this.t, true);
      if (!o.still) {
        cy = y - Math.round(Math.sin(ph * Math.PI) * CELEBRATE_HEIGHT * (o.zoom ?? 1));
        // Squash on landing.
        if (ph > 0.9 || ph < 0.06) {
          sx = 1.15;
          sy = 0.85;
        }
      }
    } else if (this.mode === 'fly') {
      // Rotation from vy, smoothed (visual only).
      const k = (vy - FLAP_IMPULSE) / (TERMINAL_VY - FLAP_IMPULSE);
      const target = ROT_UP + (ROT_DOWN - ROT_UP) * Math.min(1, Math.max(0, k));
      this.rot += (target - this.rot) * ROT_LERP;
      rot = this.rot;
      // Hop: doubleJump plays once, then jump (vy < −60 lp/s) or fall (vy > +60 lp/s).
      if (vy < -1) this.air = 'jump';
      else if (vy > 1) this.air = 'fall';
      const dj = a.doubleJump;
      const djLen = dj ? (dj.seq.length / dj.fps) * 1000 : 0;
      if (dj && this.hopT < djLen) {
        anim = dj;
        f = frameAt(dj, this.hopT, false);
      } else {
        anim = (this.air === 'jump' ? a.jump : a.fall) ?? a.idle;
        f = anim.frames[0];
      }
      // Squash and stretch: (0.8, 1.25) for 80 ms, then ease back over 120 ms.
      if (this.hopT < 80) {
        sx = 0.8;
        sy = 1.25;
      } else if (this.hopT < 200) {
        const e = 1 - Math.pow(1 - (this.hopT - 80) / 120, 3);
        sx = 0.8 + 0.2 * e;
        sy = 1.25 - 0.25 * e;
      }
    } else if (this.landed) {
      // Out of the race: sitting dazed on the ground (crash pose 6, stars circling).
      const z = a.dazed;
      anim = { frames: [z.frame], seq: [0], fps: 1, kx: z.kx, ky: z.ky, feet: z.feet };
      f = z.frame;
      cy = this.deadY;
    } else {
      const hit = a.hit;
      if (hit) anim = hit;
      f = hit ? frameAt(hit, this.deadT, false) : a.idle.frames[0];
      if (!hit) {
        // Procedural fallback: a small shake.
        x += this.deadT < 200 ? (Math.floor(this.deadT / 33) % 2 ? 2 : -2) : 0;
      }
      rot = this.deadRot;
      cy = this.deadY;
    }
    const s = p.scale;
    const dx = texelPx(anim.kx, s, zoom);
    const dy = texelPx(anim.ky, s, zoom);
    const w = (f.w * dx) / s;
    const h = (f.h * dy) / s;
    // Frames keep one empty texel row under the feet.
    const feet = cy + FEET_DY * zoom;
    const left = Math.round((x - w / 2) * s) / s;
    const top = Math.round((feet + ((1 + anim.feet) * dy) / s - h) * s) / s;
    p.draw.sprite(layer, f, left + w / 2, top + h / 2, {
      w, h, sx, sy,
      rot: Math.round(rot) * DEG,
      flash: this.flashMs > 0 ? 1 : 0,
      alpha: o.alpha,
      ...(o.tint === undefined ? {} : { r: ((o.tint >> 16) & 255) / 255, g: ((o.tint >> 8) & 255) / 255, b: (o.tint & 255) / 255 }),
    });
  }

  /** The top of the head in lp (for markers above the character), at zoom 1. */
  headTop(y: number): number {
    const a = this.art.idle;
    return y + FEET_DY - (a.frames[0].h - a.feet) * a.ky;
  }
}

// ---------------------------------------------------------------------------
// Particles (z 5): dust puffs and confetti, pooled.
// ---------------------------------------------------------------------------

interface Particle {
  active: boolean;
  kind: 0 | 1; // 0 dust, 1 confetti
  x: number;
  y: number;
  vx: number;
  vy: number;
  t: number;
  life: number;
  seed: number;
  gravity: number;
}

export class Particles {
  private pool: Particle[] = [];
  private next = 0;
  private dust: Frame;
  private confetti: Frame[];

  constructor(assets: Assets) {
    this.dust = assets.frames('other.dustParticle')[0];
    this.confetti = assets.frames('other.confetti');
    for (let i = 0; i < 64; i++) {
      this.pool.push({ active: false, kind: 0, x: 0, y: 0, vx: 0, vy: 0, t: 0, life: 1, seed: 0, gravity: 0 });
    }
  }

  private take(): Particle {
    for (let k = 0; k < this.pool.length; k++) {
      const p = this.pool[(this.next + k) % this.pool.length];
      if (!p.active) {
        this.next = (this.next + k + 1) % this.pool.length;
        return p;
      }
    }
    // Full: reuse the oldest.
    let oldest = this.pool[0];
    for (const p of this.pool) if (p.t / p.life > oldest.t / oldest.life) oldest = p;
    return oldest;
  }

  /** 3 dust puffs 6 lp below the character, drifting down-left (GDD §8.1). */
  puff(x: number, y: number): void {
    for (let k = 0; k < 3; k++) {
      const p = this.take();
      const speed = 20 + Math.random() * 20;
      const ang = (100 + Math.random() * 50) * DEG; // down-left
      Object.assign(p, {
        active: true, kind: 0, x: x - 4 + k * 4, y: y + 6, vx: Math.cos(ang) * speed - 10, vy: Math.sin(ang) * speed,
        t: 0, life: 300, seed: Math.random(), gravity: 0,
      });
    }
  }

  /** 12 confetti pieces for 600 ms; with reduced motion they sparkle in place. */
  confettiBurst(x: number, y: number, reducedMotion: boolean): void {
    for (let k = 0; k < 12; k++) {
      const p = this.take();
      const ang = (-160 + Math.random() * 140) * DEG;
      const speed = reducedMotion ? 0 : 60 + Math.random() * 80;
      Object.assign(p, {
        active: true, kind: 1,
        x: x + (reducedMotion ? (Math.random() - 0.5) * 60 : 0),
        y: y + (reducedMotion ? (Math.random() - 0.5) * 30 : 0),
        vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed, t: 0, life: 600,
        seed: Math.random(), gravity: reducedMotion ? 0 : 260,
      });
    }
  }

  clear(): void {
    for (const p of this.pool) p.active = false;
  }

  update(dtMs: number): void {
    const dt = dtMs / 1000;
    for (const p of this.pool) {
      if (!p.active) continue;
      p.t += dtMs;
      if (p.t >= p.life) {
        p.active = false;
        continue;
      }
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  draw(d: Draw2D): void {
    for (const p of this.pool) {
      if (!p.active) continue;
      const k = p.t / p.life;
      if (p.kind === 0) {
        const s = 1 - 0.5 * k;
        d.sprite(L.particle, this.dust, Math.round(p.x), Math.round(p.y), { scale: s, alpha: 1 - k });
      } else {
        const f = this.confetti[Math.floor(p.seed * 6 + p.t / 50) % this.confetti.length];
        d.sprite(L.fx, f, Math.round(p.x), Math.round(p.y), { alpha: k > 0.7 ? (1 - k) / 0.3 : 1 });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// HUD: the score (z 8), the only element while playing.
// ---------------------------------------------------------------------------

export class Hud {
  private popT = Infinity;
  private goldT = Infinity;

  constructor(private font: BitmapFont) {}

  pop(): void {
    this.popT = 0;
  }

  gold(): void {
    this.goldT = 0;
  }

  update(dtMs: number): void {
    this.popT += dtMs;
    this.goldT += dtMs;
  }

  /** `below`: extra lp to push the score down (multiplayer draws the names bar above it). */
  draw(d: Draw2D, v: ViewCtx, score: number, safeTopLp: number, reducedMotion: boolean, below = 0): void {
    const text = String(score);
    const pop = !reducedMotion && this.popT < 150 ? 1.3 - 0.3 * (this.popT / 150) : 1;
    const scale = 3 * pop;
    const w = text.length * 8 * scale;
    const x = Math.round(v.viewW / 2 - w / 2);
    const yTop = -v.topExtra + Math.max(10, Math.ceil(safeTopLp) + 6) + below;
    const y = Math.round(yTop - (pop - 1) * 15);
    this.font.drawOutlinedGL(d, L.hud, text, x, y, scale, this.goldT < 400);
  }
}

/** Multiplayer: every racer's name at the top, green while alive and grey once dead. */
export const NAME_ALIVE = 0x6cc33f;
export const NAME_DEAD = 0x8a8a8a;
/** Players waiting for the next round. */
export const NAME_WAITING = 0x7fd0ff;
/** Vaquinha: waiting to respawn (a life was used). */
export const NAME_RESPAWN = 0xf0a040;
export const NAME_WATCHED = 0xf6c343;
const NAME_ROW = 13;

/** Team rooms: each team's colour (names, chips, result bars). */
export const TEAM_COLOR: Record<Team, number> = { red: 0xe8303c, blue: 0x4fa8e8 };
export function teamCss(t: Team): string {
  return `#${TEAM_COLOR[t].toString(16).padStart(6, '0')}`;
}
/** 0xRRGGBB as r/g/b multipliers (0..1). */
export function rgb(c: number): { r: number; g: number; b: number } {
  return { r: ((c >> 16) & 255) / 255, g: ((c >> 8) & 255) / 255, b: (c & 255) / 255 };
}

export class NamesBar {
  constructor(private font: BitmapFont) {}

  /** Height in lp of the bar for n names (2 columns). */
  static height(n: number): number {
    return Math.ceil(n / 2) * NAME_ROW;
  }

  /**
   * Draws the names in 2 columns (green alive, grey dead, light blue waiting for the next round,
   * orange waiting to respawn in Vaquinha,
   * gold the player you watch), each racer's score at the right of its column; returns the
   * bar's bottom y. Your own name is underlined. Team rooms: the team's colour instead of green,
   * faded while waiting (to respawn or for the next round).
   */
  draw(
    d: Draw2D, v: ViewCtx,
    names: { name: string; state: 'alive' | 'dead' | 'waiting' | 'respawn'; me: boolean; watched: boolean; score?: number; team?: Team }[],
    safeTopLp: number,
  ): number {
    const top = -v.topExtra + Math.max(4, Math.ceil(safeTopLp) + 2);
    const colW = Math.floor(v.viewW / 2);
    names.forEach((n, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = col * colW + 6;
      // The score at the right end of the column; a long name is cut to leave room for it.
      const score = n.score === undefined ? '' : String(n.score);
      const scoreW = score ? this.font.width(score) : 0;
      const room = colW - 6 - 4 - (score ? scoreW + 4 : 0);
      let label = n.name;
      while (label.length > 1 && this.font.width(label) > room) label = label.slice(0, -1);
      const y = top + row * NAME_ROW;
      const c = n.watched ? NAME_WATCHED
        : n.team && n.state !== 'dead' ? TEAM_COLOR[n.team]
          : n.state === 'alive' ? NAME_ALIVE : n.state === 'waiting' ? NAME_WAITING : n.state === 'respawn' ? NAME_RESPAWN : NAME_DEAD;
      const faded = !!n.team && !n.watched && (n.state === 'waiting' || n.state === 'respawn');
      const tint = { ...rgb(c), alpha: faded ? 0.55 : 1 };
      for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) this.font.drawGL(d, L.hud, label, x + ox, y + oy, 1, 'black');
      this.font.drawGL(d, L.hud + 0.5, label, x, y, 1, 'white', tint);
      if (score) {
        const sx = (col + 1) * colW - 4 - scoreW;
        for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) this.font.drawGL(d, L.hud, score, sx + ox, y + oy, 1, 'black');
        this.font.drawGL(d, L.hud + 0.5, score, sx, y, 1, 'white', tint);
      }
      if (n.me) {
        // Your own name is underlined.
        const w = this.font.width(label);
        d.rect(L.hud, x - 1, y + 9, w + 2, 3, 0x000000);
        d.rect(L.hud + 0.5, x, y + 10, w, 1, c);
      }
    });
    return top + NamesBar.height(names.length);
  }
}

export function fullscreenRect(d: Draw2D, v: ViewCtx, color: number, alpha: number): void {
  d.rect(L.overlay, -8, -v.topExtra - 8, v.viewW + 16, v.viewH + 16, color, alpha);
}

export { PLAYER_X };

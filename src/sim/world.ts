/**
 * The deterministic world (GDD §11.8): advanced only by step(state, hop).
 * No Math.random, Date, DOM or Three.js in here.
 */
import {
  ACTIVATE_X,
  CEILING_Y,
  FLAP_IMPULSE,
  GRAVITY,
  GROUND_Y,
  HITBOX_H,
  HITBOX_W,
  PAIR_POOL,
  PILLAR_INSET,
  PILLAR_WIDTH,
  PLAYER_START_Y,
  PLAYER_X,
  RECYCLE_X,
  SAW_INTRUSION,
  SAW_RADIUS,
  SPEED_EASE_PER_TICK,
  TERMINAL_VY,
  TICK_HZ,
} from '../config';
import { aabbOverlap, circleAabb } from './collide';
import { difficulty, pairAt, slideOffset, type PairSpec, type RunOptions } from './course';

export interface RunConfig extends RunOptions {
  seed: number;
}

export interface PairState extends PairSpec {
  active: boolean;
  scored: boolean;
}

export type DeathCause = 'none' | 'pillar' | 'saw' | 'ground';

export interface WorldState {
  cfg: RunConfig;
  tick: number;
  // player
  y: number;
  vy: number;
  prevY: number;
  alive: boolean;
  death: DeathCause;
  hops: number;
  lastHopTick: number;
  /** Vaquinha: obstacles can't kill before this tick (after a respawn). 0 = never invulnerable. */
  invulnUntil: number;
  // course
  scroll: number; // world x at the screen's left edge
  prevScroll: number;
  speed: number; // lp/tick
  score: number;
  pairs: PairState[];
  nextIndex: number;
  last: PairSpec | null;
}

function emptyPair(): PairState {
  return {
    i: -1, x: 0, centre: 0, gapTop: 0, gapBottom: 0, kind: 'normal', sawSide: 0,
    slideAmp: 0, slidePhase: 0, skin: 'grass', spacing: 0, active: false, scored: false,
  };
}

export function createWorld(cfg: RunConfig): WorldState {
  const pairs: PairState[] = [];
  for (let k = 0; k < PAIR_POOL; k++) pairs.push(emptyPair());
  return {
    cfg,
    tick: 0,
    y: PLAYER_START_Y,
    vy: 0,
    prevY: PLAYER_START_Y,
    alive: true,
    death: 'none',
    hops: 0,
    lastHopTick: -1,
    invulnUntil: 0,
    scroll: 0,
    prevScroll: 0,
    speed: difficulty(0, cfg.assist).speed / TICK_HZ,
    score: 0,
    pairs,
    nextIndex: 0,
    last: null,
  };
}

/** Player physics for one tick (shared with the fairness bot). */
export function playerStep(y: number, vy: number, hop: boolean, out: { y: number; vy: number }): void {
  vy += GRAVITY;
  if (hop) vy = FLAP_IMPULSE;
  if (vy > TERMINAL_VY) vy = TERMINAL_VY;
  y += vy;
  if (y - HITBOX_H / 2 < CEILING_Y) {
    y = CEILING_Y + HITBOX_H / 2;
    vy = 0;
  }
  out.y = y;
  out.vy = vy;
}

/** Advances scroll and the pair pool by one tick (independent of the player). */
export function stepCourse(s: WorldState): void {
  // Ease speed toward the difficulty of the next pair to pass (= score).
  const target = difficulty(s.score, s.cfg.assist).speed / TICK_HZ;
  const d = target - s.speed;
  s.speed += d > SPEED_EASE_PER_TICK ? SPEED_EASE_PER_TICK : d < -SPEED_EASE_PER_TICK ? -SPEED_EASE_PER_TICK : d;
  s.prevScroll = s.scroll;
  s.scroll += s.speed;

  // Recycle and score.
  for (const p of s.pairs) {
    if (!p.active) continue;
    const sx = p.x - s.scroll;
    if (!p.scored && sx + PILLAR_WIDTH < PLAYER_X) {
      p.scored = true;
      s.score++;
    }
    if (sx + PILLAR_WIDTH < RECYCLE_X) p.active = false;
  }

  // Activate pairs in order.
  for (;;) {
    const nextX = s.last ? s.last.x + s.last.spacing : -1;
    if (s.last && nextX - s.scroll > ACTIVATE_X) break;
    let slot: PairState | null = null;
    for (const p of s.pairs) if (!p.active) { slot = p; break; }
    if (!slot) break;
    const spec = pairAt(s.cfg.seed, s.nextIndex, s.last, s.cfg);
    Object.assign(slot, spec);
    slot.active = true;
    slot.scored = false;
    s.last = spec;
    s.nextIndex++;
  }
}

/** Does the player hitbox centred at (PLAYER_X, y) overlap anything at the state's current tick? */
export function collides(s: WorldState, y: number): DeathCause {
  const hx0 = PLAYER_X - HITBOX_W / 2;
  const hx1 = PLAYER_X + HITBOX_W / 2;
  const hy0 = y - HITBOX_H / 2;
  const hy1 = y + HITBOX_H / 2;
  if (hy1 >= GROUND_Y) return 'ground';
  for (const p of s.pairs) {
    if (!p.active) continue;
    const px0 = p.x - s.scroll;
    if (px0 > hx1 + 24 || px0 + PILLAR_WIDTH < hx0 - 24) continue;
    const dy = slideOffset(p, s.tick);
    const x0 = px0 + PILLAR_INSET;
    const x1 = px0 + PILLAR_WIDTH - PILLAR_INSET;
    if (aabbOverlap(hx0, hy0, hx1, hy1, x0, -1e6, x1, p.gapTop + dy - PILLAR_INSET)) return 'pillar';
    if (aabbOverlap(hx0, hy0, hx1, hy1, x0, p.gapBottom + dy + PILLAR_INSET, x1, 1e6)) return 'pillar';
    if (p.sawSide !== 0) {
      const sc = sawCentre(p, dy);
      if (circleAabb(px0 + PILLAR_WIDTH / 2, sc, SAW_RADIUS, hx0, hy0, hx1, hy1)) return 'saw';
    }
  }
  return 'none';
}

/** Saw centre y: its collision circle reaches SAW_INTRUSION into the gap. */
export function sawCentre(p: PairSpec, dy: number): number {
  return p.sawSide < 0
    ? p.gapTop + dy + SAW_INTRUSION - SAW_RADIUS
    : p.gapBottom + dy - SAW_INTRUSION + SAW_RADIUS;
}

const scratch = { y: 0, vy: 0 };

/** One fixed 60 Hz tick: course, then player physics, then collision. */
export function step(s: WorldState, hop: boolean): void {
  if (!s.alive) return;
  s.tick++;
  stepCourse(s);
  s.prevY = s.y;
  playerStep(s.y, s.vy, hop, scratch);
  s.y = scratch.y;
  s.vy = scratch.vy;
  if (hop) {
    s.hops++;
    s.lastHopTick = s.tick;
  }
  if (s.tick < s.invulnUntil) {
    // Invulnerable (Vaquinha respawn): obstacles pass through; the ground holds you up.
    const floor = GROUND_Y - HITBOX_H / 2 - 1;
    if (s.y > floor) {
      s.y = floor;
      s.vy = 0;
    }
    return;
  }
  const hit = collides(s, s.y);
  if (hit !== 'none') {
    s.alive = false;
    s.death = hit;
  }
}

/** Where a respawn is safe at the state's tick: the middle of the gap the player is in or next reaches. */
export function safeY(s: WorldState): number {
  let best: PairState | null = null;
  for (const p of s.pairs) {
    if (!p.active || p.x - s.scroll + PILLAR_WIDTH < PLAYER_X - HITBOX_W / 2) continue;
    if (!best || p.x < best.x) best = p;
  }
  const lo = CEILING_Y + HITBOX_H / 2;
  const hi = GROUND_Y - HITBOX_H / 2 - 2;
  if (!best) return Math.min(hi, Math.max(lo, PLAYER_START_Y));
  const dy = slideOffset(best, s.tick);
  const centre = (best.gapTop + best.gapBottom) / 2 + dy;
  // The centre clears the pillars (the gap is wider than the hitbox); nudge away from a saw.
  for (const off of [0, 8, -8, 16, -16, 24, -24]) {
    const y = Math.min(hi, Math.max(lo, centre + off));
    if (collides(s, y) === 'none') return y;
  }
  return Math.min(hi, Math.max(lo, centre));
}

/**
 * Vaquinha: brings a dead player back at the same point of the course (the same tick: the
 * course waited for them), in a safe spot, at rest, invulnerable for `invulnTicks`.
 */
export function respawn(s: WorldState, invulnTicks: number): void {
  s.alive = true;
  s.death = 'none';
  s.y = safeY(s);
  s.prevY = s.y;
  s.vy = 0;
  s.invulnUntil = s.tick + invulnTicks;
}

/**
 * One tick of the course only, for a player who has died but keeps watching a multiplayer race:
 * the course scrolls on exactly as it does for the players still alive.
 */
export function spectateStep(s: WorldState): void {
  s.tick++;
  stepCourse(s);
  s.prevY = s.y;
}

/** Copies the course part of a world (for look-ahead without touching the real one). */
export function cloneWorld(s: WorldState): WorldState {
  return {
    ...s,
    pairs: s.pairs.map((p) => ({ ...p })),
    last: s.last ? { ...s.last } : null,
  };
}

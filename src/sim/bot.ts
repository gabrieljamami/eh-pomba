/**
 * Headless fairness bot (GDD §5.3 rule 6). Plans hop/no-hop per tick with a breadth-first
 * search over the next LOOKAHEAD ticks, using the exact player physics and the exact course.
 * Used by tests only; it is pure, like the rest of the sim.
 */
import { GROUND_Y, HITBOX_H, HITBOX_W, PILLAR_INSET, PILLAR_WIDTH, PLAYER_X, SAW_RADIUS } from '../config';
import { slideOffset } from './course';
import { cloneWorld, createWorld, playerStep, sawCentre, step, stepCourse, type RunConfig, type WorldState } from './world';

const LOOKAHEAD = 30;
const REPLAN = 5;
/** A hop is only considered once the previous one has mostly decayed (prunes the search). */
const HOP_MIN_VY = -2;
const BEAM = 64;
const EPS = 0.05;

interface Band { lo: number; hi: number; target: number }

/** Allowed interval for the player's centre y at the course state's current tick. */
function band(c: WorldState, out: Band): void {
  const hx0 = PLAYER_X - HITBOX_W / 2;
  const hx1 = PLAYER_X + HITBOX_W / 2;
  const half = HITBOX_H / 2;
  let lo = -1e9;
  let hi = GROUND_Y - half - EPS;
  let target = 168;
  let targetX = 1e9;
  for (const p of c.pairs) {
    if (!p.active) continue;
    const px0 = p.x - c.scroll;
    const dy = slideOffset(p, c.tick);
    if (px0 + PILLAR_WIDTH > hx0 && px0 < targetX) {
      targetX = px0;
      target = (p.gapTop + p.gapBottom) / 2 + dy + (p.sawSide * 6);
    }
    const x0 = px0 + PILLAR_INSET;
    const x1 = px0 + PILLAR_WIDTH - PILLAR_INSET;
    if (hx0 < x1 && hx1 > x0) {
      lo = Math.max(lo, p.gapTop + dy - PILLAR_INSET + half + EPS);
      hi = Math.min(hi, p.gapBottom + dy + PILLAR_INSET - half - EPS);
    }
    if (p.sawSide !== 0) {
      const cx = px0 + PILLAR_WIDTH / 2;
      const dx = cx < hx0 ? hx0 - cx : cx > hx1 ? cx - hx1 : 0;
      if (dx < SAW_RADIUS) {
        const h = Math.sqrt(SAW_RADIUS * SAW_RADIUS - dx * dx);
        const cy = sawCentre(p, dy);
        if (p.sawSide < 0) lo = Math.max(lo, cy + h + half + EPS);
        else hi = Math.min(hi, cy - h - half - EPS);
      }
    }
  }
  out.lo = lo;
  out.hi = hi;
  out.target = target;
}

const bands: Band[] = Array.from({ length: LOOKAHEAD + 1 }, () => ({ lo: 0, hi: 0, target: 0 }));
const tmp = { y: 0, vy: 0 };

/** Returns the plan's first REPLAN actions (true = hop), or null if every branch dies. */
function plan(s: WorldState): boolean[] | null {
  const c = cloneWorld(s);
  for (let k = 1; k <= LOOKAHEAD; k++) {
    c.tick++;
    stepCourse(c);
    band(c, bands[k]);
  }
  // Frontier: y, vy, the action path as a bitmask (LOOKAHEAD ≤ 30 fits in an int).
  let ys = [s.y];
  let vys = [s.vy];
  let paths = [0];
  let bestDepth = 0;
  let bestPath = 0;
  for (let k = 1; k <= LOOKAHEAD; k++) {
    const b = bands[k];
    const seen = new Map<number, number>();
    const ny: number[] = [];
    const nvy: number[] = [];
    const np: number[] = [];
    for (let n = 0; n < ys.length; n++) {
      for (let a = 0; a < 2; a++) {
        if (a === 1 && vys[n] < HOP_MIN_VY) continue;
        playerStep(ys[n], vys[n], a === 1, tmp);
        if (tmp.y < b.lo || tmp.y > b.hi) continue;
        const key = Math.round(tmp.y) * 4096 + Math.round(tmp.vy * 4);
        if (seen.has(key)) continue;
        seen.set(key, ny.length);
        ny.push(tmp.y);
        nvy.push(tmp.vy);
        np.push(paths[n] | (a << (k - 1)));
      }
    }
    if (ny.length === 0) break;
    bestDepth = k;
    // Rank survivors by distance to the target (gap centre), favouring a gentle vy; keep a beam.
    const order = ny.map((_, n) => n);
    const cost = ny.map((y, n) => Math.abs(y - b.target) + Math.abs(nvy[n]) * 2);
    order.sort((p, q) => cost[p] - cost[q]);
    if (order.length > BEAM) order.length = BEAM;
    ys = order.map((n) => ny[n]);
    vys = order.map((n) => nvy[n]);
    paths = order.map((n) => np[n]);
    bestPath = paths[0];
  }
  if (bestDepth === 0) return null;
  const out: boolean[] = [];
  for (let k = 0; k < Math.min(REPLAN, bestDepth); k++) out.push(((bestPath >> k) & 1) === 1);
  return out;
}

export interface BotResult {
  score: number;
  ticks: number;
  presses: number[];
  alive: boolean;
}

export function botRun(cfg: RunConfig, targetScore: number, maxTicks = 60 * 60 * 20): BotResult {
  const s = createWorld(cfg);
  const presses: number[] = [];
  let queue: boolean[] = [];
  while (s.alive && s.score < targetScore && s.tick < maxTicks) {
    if (queue.length === 0) queue = plan(s) ?? [false];
    const hop = queue.shift()!;
    step(s, hop);
    if (hop) presses.push(s.tick);
  }
  return { score: s.score, ticks: s.tick, presses, alive: s.alive };
}

/** Autopilot for debug builds (?debug&auto): returns this tick's planned action. */
export function createAutopilot(): (s: WorldState) => boolean {
  let queue: boolean[] = [];
  let lastTick = -1;
  return (s) => {
    if (s.tick !== lastTick + 1) queue = [];
    lastTick = s.tick;
    if (queue.length === 0) queue = plan(s) ?? [false];
    return queue.shift()!;
  };
}

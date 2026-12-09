/**
 * Course generation (GDD §5.2, §5.3, §6). Pure and deterministic: a pair depends only on
 * (seed, i, options) and the previous pair's centre/type, which `courseFrom` recomputes.
 */
import {
  ASSIST,
  FIRST_PAIR_X,
  GAP_MIN,
  GAP_START,
  GROUND_Y,
  ONBOARD_CENTRE,
  ONBOARD_CENTRE_JITTER,
  ONBOARD_DELTA,
  ONBOARD_EASY_GAP,
  ONBOARD_GAP,
  PILLAR_MIN_LEN,
  SAW_INTRUSION,
  SLIDE_PERIOD_TICKS,
  type Skin,
} from '../config';
import { hash32, mulberry32 } from './rng';

export interface RunOptions {
  /** Assist mode (§12): slower, wider, gentler; caps reached 2× later. */
  assist: boolean;
  /** Comeback help after 3 zero-score runs (§6.2): pairs 0–1 use gap 128. */
  easyStart: boolean;
}

export interface Difficulty {
  speed: number; // lp/s
  gap: number; // safe gap height, lp
  spacing: number; // leading edge to leading edge, lp
  deltaMax: number; // max change of gap centre, lp
  sawChance: number;
  slideChance: number;
  slideAmp: number;
}

export type PairKind = 'normal' | 'saw' | 'sliding';

export interface PairSpec {
  i: number;
  /** World x of the leading (left) edge. */
  x: number;
  /** Centre of the safe gap (before sliding). */
  centre: number;
  /** Bottom of the top pillar (before sliding). */
  gapTop: number;
  /** Top of the bottom pillar (before sliding). */
  gapBottom: number;
  kind: PairKind;
  /** -1: saw on the top pillar's lip, +1: on the bottom pillar's lip, 0: none. */
  sawSide: number;
  slideAmp: number;
  slidePhase: number; // ticks
  skin: Skin;
  /** Spacing from this pair's leading edge to the next pair's. */
  spacing: number;
}

/** §6.1 ramp, evaluated at pair index i. */
export function difficulty(i: number, assist = false): Difficulty {
  const k = assist ? Math.floor(i / ASSIST.indexDiv) : i;
  const f5 = Math.floor(k / 5);
  const speed = Math.min(96, 72 + 2 * f5) * (assist ? ASSIST.speedMul : 1);
  const gap = Math.max(GAP_MIN, GAP_START - 2 * f5) + (assist ? ASSIST.gapAdd : 0);
  const spacing = Math.max(128, 144 - 2 * Math.floor(k / 10));
  const deltaMax = (k < 5 ? 48 : k < 20 ? 80 : 100) * (assist ? ASSIST.deltaMul : 1);
  const sawChance = k < 15 ? 0 : k < 40 ? 0.15 : 0.25;
  const slideChance = k < 25 ? 0 : k < 50 ? 0.15 : 0.25;
  const slideAmp = k < 50 ? 12 : 20;
  return { speed, gap, spacing, deltaMax, sawChance, slideChance, slideAmp };
}

const SKIN_BANDS: [number, Skin[]][] = [
  [100, ['grass', 'brick', 'stone', 'gold']],
  [50, ['grass', 'brick', 'stone']],
  [25, ['grass', 'brick']],
  [0, ['grass']],
];

function skinPool(i: number): Skin[] {
  for (const [min, pool] of SKIN_BANDS) if (i >= min) return pool;
  return ['grass'];
}

export interface PrevPair {
  centre: number;
  kind: PairKind;
  slideAmp: number;
  x: number;
  spacing: number;
}

/**
 * Generates pair i given the previous pair (null for i = 0).
 * Draw order from the pair's own RNG stream is fixed, so the result is reproducible.
 */
export function pairAt(seed: number, i: number, prev: PrevPair | null, opts: RunOptions): PairSpec {
  const rnd = mulberry32(hash32(seed, i));
  const d = difficulty(i, opts.assist);
  const assistGap = opts.assist ? ASSIST.gapAdd : 0;

  // Onboarding overrides (§6.2).
  let gap = d.gap;
  let deltaMax = d.deltaMax;
  if (i <= 2) {
    gap = (opts.easyStart && i <= 1 ? ONBOARD_EASY_GAP : ONBOARD_GAP) + assistGap;
    deltaMax = ONBOARD_DELTA;
  }

  // Special type roll: never two specials in a row (§5.2).
  const rollSpecial = rnd();
  let kind: PairKind = 'normal';
  if (!prev || prev.kind === 'normal') {
    if (rollSpecial < d.sawChance) kind = 'saw';
    else if (rollSpecial < d.sawChance + d.slideChance) kind = 'sliding';
  }
  const sawSide = kind === 'saw' ? (rnd() < 0.5 ? -1 : 1) : 0;
  const slideAmp = kind === 'sliding' ? d.slideAmp : 0;
  const slidePhase = kind === 'sliding' ? Math.floor(rnd() * SLIDE_PERIOD_TICKS) : 0;

  // Centre bounds keep each pillar ≥ PILLAR_MIN_LEN, including the saw's widening and the slide range.
  const topExtra = sawSide === -1 ? SAW_INTRUSION : 0;
  const bottomExtra = sawSide === 1 ? SAW_INTRUSION : 0;
  const lo = PILLAR_MIN_LEN + gap / 2 + topExtra + slideAmp;
  const hi = GROUND_Y - PILLAR_MIN_LEN - gap / 2 - bottomExtra - slideAmp;

  // Δ budget: the slide's worst case counts against it, and so does the previous pair's slide (§5.3).
  const budget = Math.max(0, deltaMax - slideAmp - (prev ? prev.slideAmp : 0));

  let centre: number;
  if (i === 0 || !prev) {
    centre = ONBOARD_CENTRE + (rnd() * 2 - 1) * ONBOARD_CENTRE_JITTER;
  } else {
    centre = lo + rnd() * (hi - lo);
    for (let tries = 1; tries < 8 && Math.abs(centre - prev.centre) > budget; tries++) {
      centre = lo + rnd() * (hi - lo);
    }
    if (centre > prev.centre + budget) centre = prev.centre + budget;
    if (centre < prev.centre - budget) centre = prev.centre - budget;
  }
  if (centre < lo) centre = lo;
  if (centre > hi) centre = hi;
  centre = Math.round(centre);

  const pool = skinPool(i);
  const skin = pool[Math.floor(rnd() * pool.length)];

  const x = prev ? prev.x + prev.spacing : FIRST_PAIR_X;
  return {
    i,
    x,
    centre,
    gapTop: centre - gap / 2 - topExtra,
    gapBottom: centre + gap / 2 + bottomExtra,
    kind,
    sawSide,
    slideAmp,
    slidePhase,
    skin,
    spacing: d.spacing,
  };
}

/** Triangle wave in [-1, 1] over SLIDE_PERIOD_TICKS (no Math.sin: §11.8). */
export function triangle(tick: number, phase: number): number {
  const p = ((tick + phase) % SLIDE_PERIOD_TICKS) / SLIDE_PERIOD_TICKS;
  return 4 * Math.abs(p - 0.5) - 1;
}

/** Vertical offset of a pair at a given tick. */
export function slideOffset(p: { slideAmp: number; slidePhase: number }, tick: number): number {
  return p.slideAmp === 0 ? 0 : p.slideAmp * triangle(tick, p.slidePhase);
}

/** Generates pairs 0..count-1 directly (tests, late joiners, the fairness bot). */
export function courseFrom(seed: number, count: number, opts: RunOptions): PairSpec[] {
  const out: PairSpec[] = [];
  let prev: PairSpec | null = null;
  for (let i = 0; i < count; i++) {
    prev = pairAt(seed, i, prev, opts);
    out.push(prev);
  }
  return out;
}

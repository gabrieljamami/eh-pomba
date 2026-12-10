/**
 * Every tuning constant from docs/GDD.md §4 and §6 (single source of truth).
 * Units: lp = logical pixel, tick = 1/60 s. Values in lp/s and lp/s² are converted
 * to per-tick values here so the sim never divides by 60 itself.
 */

/** Bump whenever a constant that changes the course or physics changes (input logs record it). */
export const CONFIG_VERSION = 2;

export const TICK_HZ = 60;
export const TICK_MS = 1000 / TICK_HZ;

// Playfield (§4, §11.6)
export const PLAY_W = 216;
export const PLAY_H = 384;
export const GROUND_Y = 352;
export const GROUND_H = 32;
export const MAX_VIEW_W = 240;
export const MAX_VIEW_H = 520;

// Physics (§4)
// Sized for the 64 × 64 characters (~53 lp tall): hop apex v²/2g ≈ 58 lp (≈ 1.1 body heights),
// 0.30 s to the apex, the same rhythm as the 32 × 32 tuning.
export const GRAVITY = 1250 / (TICK_HZ * TICK_HZ); // lp/tick²
export const FLAP_IMPULSE = -380 / TICK_HZ; // lp/tick
export const TERMINAL_VY = 480 / TICK_HZ; // lp/tick
export const CEILING_Y = -32; // the hitbox top is clamped here

export const PLAYER_X = 56;
export const PLAYER_START_Y = 168;
export const HITBOX_W = 22;
export const HITBOX_H = 42;
export const SPRITE_SIZE = 64;

// Obstacles (§4, §5)
/** Safe gap height at the start of the ramp and its floor (§6.1). */
export const GAP_START = 142;
export const GAP_MIN = 120;
export const PILLAR_WIDTH = 32;
export const PILLAR_MIN_LEN = 40;
export const PILLAR_INSET = 2;
export const SAW_RADIUS = 15; // collision radius
export const SAW_VISUAL = 38; // sprite frame size
export const SAW_INTRUSION = 12; // how far the saw juts into the gap (gap is widened by this)
export const SLIDE_PERIOD_TICKS = 144; // 2.4 s triangle wave
export const FIRST_PAIR_X = PLAYER_X + 180; // reaches the player 2.5 s after the first tap
/** Pairs are activated when their leading edge is this far right (max view width + 16). */
export const ACTIVATE_X = MAX_VIEW_W + 16;
export const RECYCLE_X = -16;
export const PAIR_POOL = 6;

// Onboarding (§6.2)
export const ONBOARD_GAP = 150;
export const ONBOARD_EASY_GAP = 158;
export const ONBOARD_CENTRE = 168;
export const ONBOARD_CENTRE_JITTER = 16;
export const ONBOARD_DELTA = 32;
export const ZERO_RUNS_FOR_HELP = 3;

// Speed easing: each 2 lp/s step eases in over 0.5 s.
export const SPEED_EASE_PER_TICK = 2 / TICK_HZ / 30;

// Assist mode (§12)
export const ASSIST = {
  speedMul: 0.8,
  gapAdd: 16,
  deltaMul: 0.8,
  indexDiv: 2,
};

// Game feel (§4, §8)
// A tall character tilts less, so the body stays close to the hitbox.
export const ROT_UP = -10;
export const ROT_DOWN = 30;
export const ROT_LERP = 0.25;
export const HOVER_AMP = 4;
export const HOVER_PERIOD = 0.8;
export const DEATH_FREEZE_MS = 80;
export const CRASH_MS = 600;
export const GAMEOVER_LOCK_MS = 400;
export const APPEAR_MS = 350;
export const PANEL_SLIDE_MS = 200;
export const SHAKE_AMP = 6;
export const SHAKE_MS = 250;
export const MILESTONES = [10, 25, 50, 100];

// Vaquinha (multiplayer shared-lives mode, GDD §11.8). Not part of the solo course or physics.
/** A player who used a life comes back this long after dying (3 s). */
export const RESPAWN_TICKS = 3 * TICK_HZ;
/** Then can't die for this long (2 s, blinking). */
export const INVULN_TICKS = 2 * TICK_HZ;

export function isMilestone(score: number): boolean {
  return MILESTONES.includes(score) || (score > 100 && score % 100 === 0);
}

export type Skin = 'grass' | 'brick' | 'stone' | 'gold';

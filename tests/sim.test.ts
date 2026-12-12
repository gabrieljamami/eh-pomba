import { describe, expect, it } from 'vitest';
import { CONFIG_VERSION, INVULN_TICKS, FLAP_IMPULSE, GAP_MIN, GAP_START, GRAVITY, GROUND_Y, PLAYER_START_Y, PILLAR_MIN_LEN, SAW_INTRUSION } from '../src/config';
import { courseFrom, difficulty, triangle } from '../src/sim/course';
import { hash32, mulberry32 } from '../src/sim/rng';
import { replay } from '../src/sim/replay';
import { collides, createWorld, respawn, step } from '../src/sim/world';
import { botRun } from '../src/sim/bot';

describe('rng', () => {
  it('is deterministic', () => {
    const a = mulberry32(hash32(42, 7));
    const b = mulberry32(hash32(42, 7));
    for (let k = 0; k < 100; k++) expect(a()).toBe(b());
  });
  it('differs per index and stays in [0,1)', () => {
    expect(hash32(1, 0)).not.toBe(hash32(1, 1));
    const r = mulberry32(hash32(9, 9));
    for (let k = 0; k < 1000; k++) {
      const v = r();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe('difficulty', () => {
  it('matches the §6.1 table', () => {
    expect(difficulty(0)).toMatchObject({ speed: 72, gap: GAP_START, spacing: 144, deltaMax: 48 });
    expect(difficulty(60).speed).toBe(96);
    expect(difficulty(70).gap).toBe(GAP_MIN);
    expect(difficulty(80).spacing).toBe(128);
    expect(difficulty(1000)).toMatchObject({ speed: 96, gap: GAP_MIN, spacing: 128, deltaMax: 100 });
  });
  it('triangle wave stays in [-1, 1]', () => {
    for (let t = 0; t < 300; t++) {
      expect(Math.abs(triangle(t, 17))).toBeLessThanOrEqual(1);
    }
  });
});

describe('course invariants (§5.3)', () => {
  for (const opts of [
    { assist: false, easyStart: false },
    { assist: true, easyStart: false },
    { assist: false, easyStart: true },
  ]) {
    it(`holds over 300 seeds × 250 pairs ${JSON.stringify(opts)}`, { timeout: 60_000 }, () => {
      const bad: string[] = [];
      const check = (ok: boolean, what: string) => {
        if (!ok && bad.length < 10) bad.push(what);
      };
      for (let seed = 1; seed <= 300; seed++) {
        const c = courseFrom((seed * 2654435761) >>> 0, 250, opts);
        for (let i = 0; i < c.length; i++) {
          const p = c[i];
          const tag = `seed ${seed} pair ${i}`;
          const intrusion = p.sawSide !== 0 ? SAW_INTRUSION : 0;
          check(p.gapBottom - p.gapTop - intrusion >= GAP_MIN, `${tag}: gap`);
          check(p.gapTop - p.slideAmp >= PILLAR_MIN_LEN, `${tag}: top pillar too short`);
          check(GROUND_Y - p.gapBottom - p.slideAmp >= PILLAR_MIN_LEN, `${tag}: bottom pillar too short`);
          if (i > 0) {
            const q = c[i - 1];
            const dMax = i <= 2 ? 32 : difficulty(i, opts.assist).deltaMax;
            check(Math.abs(p.centre - q.centre) + p.slideAmp + q.slideAmp <= dMax + 0.5, `${tag}: delta`);
            check(p.kind === 'normal' || q.kind === 'normal', `${tag}: two specials in a row`);
            check(p.x - q.x === q.spacing, `${tag}: spacing`);
          }
          if (i < 15) check(p.kind === 'normal', `${tag}: special too early`);
        }
        check(Math.abs(c[0].centre - 168) <= 16, `seed ${seed}: pair 0 centre`);
      }
      expect(bad).toEqual([]);
    });
  }
});

describe('world', () => {
  it('a single hop from rest rises about v²/2g', () => {
    const s = createWorld({ seed: 1, assist: false, easyStart: false });
    let minY = s.y;
    step(s, true);
    for (let k = 0; k < 40; k++) {
      step(s, false);
      minY = Math.min(minY, s.y);
    }
    // Discrete steps overshoot the continuous apex by up to one tick's travel.
    const apex = (FLAP_IMPULSE * FLAP_IMPULSE) / (2 * GRAVITY);
    expect(PLAYER_START_Y - minY).toBeGreaterThan(apex);
    expect(PLAYER_START_Y - minY).toBeLessThan(apex - FLAP_IMPULSE);
  });
  it('dies on the ground without input', () => {
    const s = createWorld({ seed: 1, assist: false, easyStart: false });
    while (s.alive) step(s, false);
    expect(s.death).toBe('ground');
    expect(s.score).toBe(0);
  });
  it('replay reproduces the score (input log)', () => {
    for (const seed of [3, 77, 4242]) {
      const cfg = { seed, assist: false, easyStart: false };
      const run = botRun(cfg, 30);
      const s = replay({ ...cfg, configVersion: CONFIG_VERSION, presses: run.presses });
      expect(s.score).toBeGreaterThanOrEqual(run.score);
      expect(s.hops).toBe(run.presses.length);
    }
  });
});

describe('solo extra lives replay', () => {
  it('replays a run with respawns (InputLog.respawns)', () => {
    const cfg = { seed: 9, assist: false, easyStart: false };
    // Live: no input, so it hits the ground; two lives bring it back each time.
    const live = createWorld(cfg);
    const respawns: number[] = [];
    while (live.tick < 2000) {
      if (!live.alive) {
        if (respawns.length === 2) break;
        respawns.push(live.tick);
        respawn(live, INVULN_TICKS);
      }
      step(live, false);
    }
    expect(respawns.length).toBe(2);
    expect(live.alive).toBe(false);
    const s = replay({ ...cfg, configVersion: CONFIG_VERSION, presses: [], respawns });
    expect(s.alive).toBe(false);
    expect(s.tick).toBe(live.tick);
    expect(s.score).toBe(live.score);
    // Without the respawns the replay stops at the first death.
    expect(replay({ ...cfg, configVersion: CONFIG_VERSION, presses: [] }).tick).toBe(respawns[0]);
  });
});

describe('vaquinha respawn', () => {
  /** Flies into the first pillar (no input after a few hops) and returns the dead world. */
  function crashed(seed: number) {
    const s = createWorld({ seed, assist: false, easyStart: false });
    for (let t = 0; s.alive && t < 2000; t++) step(s, t % 26 === 0 && t < 60);
    expect(s.alive).toBe(false);
    return s;
  }

  it('comes back at the same tick, in a safe spot, at rest', () => {
    for (const seed of [1, 9, 123, 4242, 99999]) {
      const s = crashed(seed);
      const tick = s.tick;
      const scroll = s.scroll;
      respawn(s, INVULN_TICKS);
      expect(s.alive).toBe(true);
      expect(s.tick).toBe(tick);
      expect(s.scroll).toBe(scroll);
      expect(s.vy).toBe(0);
      expect(collides(s, s.y)).toBe('none');
    }
  });

  it('is invulnerable for INVULN_TICKS, then obstacles kill again', () => {
    const s = crashed(7);
    respawn(s, INVULN_TICKS);
    const until = s.invulnUntil;
    for (let t = 0; t < INVULN_TICKS - 1; t++) step(s, false);
    expect(s.alive).toBe(true); // no input for ~2 s: rests on the ground, never dies
    for (let t = 0; s.alive && t < 600; t++) step(s, false);
    expect(s.alive).toBe(false);
    expect(s.tick).toBeGreaterThanOrEqual(until);
  });

  it('keeps the points scored before the death', () => {
    const s = createWorld({ seed: 5, assist: false, easyStart: false });
    let t = 0;
    // A bot-ish flight that passes a few pairs, then crashes.
    while (s.alive && t < 3000) {
      const next = s.pairs.filter((p) => p.active && p.x - s.scroll + 32 > 40).sort((a, b) => a.x - b.x)[0];
      const target = next ? (next.gapTop + next.gapBottom) / 2 + 10 : 168;
      step(s, s.score < 3 && s.y > target && s.vy > 0);
      t++;
    }
    const score = s.score;
    respawn(s, INVULN_TICKS);
    expect(s.score).toBe(score);
  });
});

import { describe, expect, it } from 'vitest';
import { CONFIG_VERSION, FLAP_IMPULSE, GAP_MIN, GAP_START, GRAVITY, GROUND_Y, PLAYER_START_Y, PILLAR_MIN_LEN, SAW_INTRUSION } from '../src/config';
import { courseFrom, difficulty, triangle } from '../src/sim/course';
import { hash32, mulberry32 } from '../src/sim/rng';
import { replay } from '../src/sim/replay';
import { createWorld, step } from '../src/sim/world';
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

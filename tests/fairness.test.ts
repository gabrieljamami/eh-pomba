import { describe, expect, it } from 'vitest';
import { botRun } from '../src/sim/bot';

/**
 * GDD §5.3 rule 6: the bot must clear every seed to score 200; a failure is a generator bug.
 * `npm test` runs a quick sample. `npm run test:fairness` runs all 10,000 seeds, sharded
 * over CPU cores by tools/fairness.mjs (FAIRNESS_SHARD=k/N).
 */
const SEEDS = Number(process.env.FAIRNESS_SEEDS ?? 6);
const TARGET = Number(process.env.FAIRNESS_TARGET ?? 200);
const [shard, shards] = (process.env.FAIRNESS_SHARD ?? '0/1').split('/').map(Number);

export function fairnessSeed(n: number): number {
  return (Math.imul(n + 1, 2654435761) ^ 0x5bd1e995) >>> 0;
}

describe(`fairness bot: ${SEEDS} seeds to score ${TARGET} (shard ${shard}/${shards})`, () => {
  it('clears every seed', { timeout: 0 }, () => {
    const failed: string[] = [];
    for (let n = shard; n < SEEDS; n += shards) {
      const seed = fairnessSeed(n);
      // Every 10th seed is also played in assist mode.
      for (const assist of n % 10 === 0 ? [false, true] : [false]) {
        const r = botRun({ seed, assist, easyStart: n % 7 === 0 }, TARGET);
        if (r.score < TARGET) failed.push(`seed ${seed}${assist ? ' (assist)' : ''}: died at ${r.score}`);
      }
    }
    expect(failed).toEqual([]);
  });
});

// Runs the fairness bot over FAIRNESS_SEEDS (default 10,000) seeds, one vitest process per CPU core.
// Usage: npm run test:fairness   (FAIRNESS_SEEDS / FAIRNESS_TARGET env vars override)
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';

const seeds = process.env.FAIRNESS_SEEDS ?? '10000';
const n = Math.max(1, availableParallelism() - 1);
const started = Date.now();
console.log(`fairness: ${seeds} seeds on ${n} workers`);

const runs = Array.from({ length: n }, (_, k) => new Promise((resolve) => {
  const child = spawn('npx', ['vitest', 'run', 'tests/fairness.test.ts', '--reporter=dot'], {
    env: { ...process.env, FAIRNESS_SEEDS: seeds, FAIRNESS_SHARD: `${k}/${n}` },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  child.on('close', (code) => {
    console.log(`shard ${k}/${n}: ${code === 0 ? 'ok' : 'FAILED'}`);
    if (code !== 0) console.log(out);
    resolve(code);
  });
}));

const codes = await Promise.all(runs);
console.log(`done in ${((Date.now() - started) / 60000).toFixed(1)} min`);
process.exit(codes.some((c) => c !== 0) ? 1 : 0);

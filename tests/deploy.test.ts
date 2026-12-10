import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The settings lines of a wrangler.toml (no comments or blank lines). */
function settings(path: string): string[] {
  return readFileSync(path, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

describe('room server deploy config', () => {
  it('deploys the room server from the repo root too (never the static site)', () => {
    const root = settings('wrangler.toml');
    const server = settings('server/wrangler.toml');
    expect(root).toContain('main = "server/src/index.ts"');
    expect(server).toContain('main = "src/index.ts"');
    // Everything else (name, date, Durable Object binding, migrations) is the same.
    const rest = (lines: string[]) => lines.filter((l) => !l.startsWith('main ='));
    expect(rest(root)).toEqual(rest(server));
    expect(root).toContain('class_name = "Room"');
  });
});

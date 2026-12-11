import { existsSync, readFileSync } from 'node:fs';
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

describe('static site build', () => {
  it('leaves the source art out of the published site, but keeps everything the game loads', async () => {
    const { unpublishedSources } = await import('../vite.config');
    const dropped = unpublishedSources('assets').map((p) => p.split(/[\\/]/).join('/'));
    const chars = 'pixel-adventure/Main Characters/custom characters/';
    const index = JSON.parse(readFileSync('assets/assets.json', 'utf8'));
    // Every custom character's originals and the sky source are dropped...
    for (const c of Object.values(index.images.mainCharacters) as { custom?: boolean; normal: { path: string }; moves: { path: string }; crashing: { path: string } }[]) {
      if (!c.custom) continue;
      for (const s of [c.normal, c.moves, c.crashing]) expect(dropped).toContain(s.path);
    }
    expect(dropped).toContain(index.images.background.skySource.path);
    // ...and the creator's logo picture (the dove's reference)...
    const logo = 'pixel-adventure/logo';
    if (existsSync(`assets/${logo}`)) expect(dropped).toContain(logo);
    // ...and nothing the game loads (the generated frames, the sky, the dove) is.
    expect(dropped.some((p) => p.includes('/game'))).toBe(false);
    expect(dropped).not.toContain(index.images.background.sky.path);
    expect(dropped.some((p) => index.images.other.dove.path.startsWith(p))).toBe(false);
    expect(dropped.every((p) => p.startsWith(chars) || p === index.images.background.skySource.path || p === logo)).toBe(true);
  });
});

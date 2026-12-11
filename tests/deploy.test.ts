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
    const roots = ['pixel-adventure/Main Characters/custom characters/', 'pixel-adventure/NPCs/'];
    const index = JSON.parse(readFileSync('assets/assets.json', 'utf8'));
    // Every custom character's and NPC's originals and the sky source are dropped...
    type Art = { custom?: boolean; normal: { path: string }; moves: { path: string }; crashing: { path: string } };
    const art = [...Object.values(index.images.mainCharacters), ...Object.values(index.images.npcs ?? {})] as Art[];
    expect(art.some((c) => c.normal?.path.startsWith(roots[1]))).toBe(true);
    for (const c of art) {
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
    expect(dropped.every((p) => roots.some((r) => p.startsWith(r)) || p === index.images.background.skySource.path || p === logo)).toBe(true);
  });
});

describe('netlify ignore rule', () => {
  it('builds for what players download and skips the rest', async () => {
    const { needsDeploy } = await import('../tools/netlify-ignore.mjs');
    const sky = 'assets/pixel-adventure/Background/sky.jpg';
    const chars = 'assets/pixel-adventure/Main Characters/custom characters/';
    const npcs = 'assets/pixel-adventure/NPCs/';
    for (const f of ['src/fsm.ts', 'index.html', 'assets/assets.json', 'assets/sw.js', 'package.json', '.env.production',
      'netlify.toml', 'vite.config.ts', `${chars}bia/game/Idle (64x64).png`, `${npcs}japinha/game/Idle (64x64).png`,
      'assets/sounds/cayo-to-japinha.mp3', 'assets/pixel-adventure/Other/Dove (22x14).png']) {
      expect(needsDeploy(f, sky), f).toBe(true);
    }
    for (const f of ['server/src/roomCore.ts', 'wrangler.toml', 'docs/GDD.md', 'CLAUDE.md', 'tests/sim.test.ts',
      'tools/make_dove.mjs', `${chars}bia/idle.png`, `${chars}biel/option 2/normal.png`, `${npcs}japinha/idle.png`, sky,
      'assets/pixel-adventure/logo/logo.jpeg']) {
      expect(needsDeploy(f, sky), f).toBe(false);
    }
  });

  it('skips exactly the source art the build leaves out', async () => {
    const { needsDeploy } = await import('../tools/netlify-ignore.mjs');
    const { unpublishedSources } = await import('../vite.config');
    // A dropped path may be a file or a folder: try the path itself and a file inside it.
    for (const p of unpublishedSources('assets').map((p) => 'assets/' + p.split(/[\\/]/).join('/'))) {
      expect(needsDeploy(p) && needsDeploy(p + '/x.png'), p).toBe(false);
    }
  });
});

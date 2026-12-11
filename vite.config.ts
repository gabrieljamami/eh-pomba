import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * Source art the game never loads, which must not be published: the custom characters' and NPCs'
 * full-size originals (everything in `custom characters/<name>/` and `NPCs/<name>/` except the
 * generated `game/` frames), the
 * sky picture's source (`background.skySource`) and the creator's logo picture (`logo/`, the
 * reference for tools/make_dove.mjs). They stay in assets/ for `npm run sprites`;
 * this only drops them from the build output.
 */
/** The folders (under assets/) holding one folder per custom character or NPC: source art plus its generated `game/`. */
export const CUSTOM_ART = ['pixel-adventure/Main Characters/custom characters', 'pixel-adventure/NPCs'];

export function unpublishedSources(publicDir: string): string[] {
  const out: string[] = [];
  for (const root of CUSTOM_ART) {
    const chars = path.join(publicDir, ...root.split('/'));
    for (const name of fs.existsSync(chars) ? fs.readdirSync(chars) : []) {
      const dir = path.join(chars, name);
      if (!fs.statSync(dir).isDirectory()) continue;
      for (const f of fs.readdirSync(dir)) if (f !== 'game') out.push(path.relative(publicDir, path.join(dir, f)));
    }
  }
  const index = JSON.parse(fs.readFileSync(path.join(publicDir, 'assets.json'), 'utf8'));
  const sky = index.images?.background?.skySource?.path;
  if (sky) out.push(path.normalize(sky));
  const logo = path.join(publicDir, 'pixel-adventure', 'logo');
  if (fs.existsSync(logo)) out.push(path.relative(publicDir, logo));
  return out;
}

function dropSources(): Plugin {
  let outDir = 'dist';
  return {
    name: 'drop-unpublished-sources',
    apply: 'build',
    configResolved(c) {
      outDir = path.resolve(c.root, c.build.outDir);
    },
    closeBundle() {
      for (const rel of unpublishedSources(path.resolve('assets'))) {
        fs.rmSync(path.join(outDir, rel), { recursive: true, force: true });
      }
    },
  };
}

// assets/ is the public dir: assets.json is served at ./assets.json and its entry paths
// (pixel-adventure/...) resolve relative to it, exactly as the index specifies.
export default defineConfig({
  base: './',
  publicDir: 'assets',
  server: { host: true },
  plugins: [dropSources()],
  // three.js core is ~580 kB minified (~150 kB gzipped); one chunk is fine for this game.
  build: { target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 800 },
  test: { include: ['tests/**/*.test.ts'] },
});

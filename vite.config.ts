import { defineConfig } from 'vitest/config';

// assets/ is the public dir: assets.json is served at ./assets.json and its entry paths
// (pixel-adventure/...) resolve relative to it, exactly as the index specifies.
export default defineConfig({
  base: './',
  publicDir: 'assets',
  server: { host: true },
  // three.js core is ~580 kB minified (~150 kB gzipped); one chunk is fine for this game.
  build: { target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 800 },
  test: { include: ['tests/**/*.test.ts'] },
});

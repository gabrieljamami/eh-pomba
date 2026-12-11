# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project status

The game is implemented (GDD MVP + v1.0): Vite + TypeScript + Three.js, static build for Netlify.

## Commands

- `npm install`: install dependencies.
- `npm run dev`: dev server (http://localhost:5173). Add `?debug` for hitboxes, FPS, draw calls and `window.__game`; `?debug&auto` lets the fairness bot play.
- `npm run build`: type check (client and `server/`) and production build into `dist/`. The build leaves the source art out of `dist/` (the custom characters' and NPCs' full-size originals, everything in `custom characters/<name>/` and `NPCs/<name>/` but `game/`, and the sky's `skySource`): the game only loads the generated frames, and the originals must not be published (the creator's decision, 2026-12-10; `unpublishedSources` in `vite.config.ts`, checked by `tests/deploy.test.ts`). `npm run preview` serves it (the service worker only registers in production builds).
- Netlify deploys cost credits (15 per production deploy), so `netlify.toml`'s `ignore` runs `tools/netlify-ignore.mjs`: a push that changes only the room server, docs, tests, tools or unpublished source art skips the site build. Batch pushes to main.
- `npm run server:dev`: the multiplayer room server locally with `wrangler dev` on http://localhost:8787 (the dev client's `VITE_MP_URL` in `.env.development`). Open several tabs to play a room; `?sala=CODE` opens a room's join screen. Pushing to `main` deploys it: the `ehpomba-rooms` Worker is connected to the GitHub repo with Cloudflare Workers Builds (deploy command `npx wrangler deploy --config server/wrangler.toml`, from the repo root because the server imports `src/`), just as Netlify builds the client. The root `wrangler.toml` is the same config with `main = "server/src/index.ts"`, so a plain `npx wrangler deploy` from the root also deploys the room server: without it, wrangler auto-detects the Vite site and uploads it to `ehpomba-rooms` in place of the server (every room creation then fails). Keep the two files in step; `tests/deploy.test.ts` checks it. `npm run server:deploy` still deploys by hand (needs `npx wrangler login` once). Its workers.dev URL is in `.env.production`.
- `npm run dove`: regenerates the grey doves (GDD §10.1.1) with `tools/make_dove.mjs`: one small dove, hand-drawn there, as `other.doveFar` (the pair crossing the sky, 2 lp per texel), the logo `other.dove` (the pair in one picture, title screen), the browser tab icon `icons/favicon.png` and the link preview `og-image.png` (the `og:` tags in `index.html` point at it by absolute URL). The creator's earlier logo picture is in `assets/pixel-adventure/logo/`, left out of the published site like the other source art.
- `npm test`: vitest (RNG, course invariants, physics, input-log replay, a 6-seed fairness sample, room rules, race clock, spectating, Vaquinha, team rooms and the deploy config). One file: `npx vitest run tests/sim.test.ts`.
- `npm run test:fairness`: the full GDD §5.3 check, 10,000 seeds to score 200, sharded over CPU cores by `tools/fairness.mjs` (`FAIRNESS_SEEDS`/`FAIRNESS_TARGET` override). Takes a long time.
- `npm run sprites`: regenerates the frames of every character in `roles.characters` and every NPC in `roles.npcs`, the PWA icons (Bia and Biel) and the sky (`background.sky`, from `Background/sky.jpg`) from the source art (`tools/make_custom_sprites.mjs`, uses `sharp`): native-resolution strips (one texel per source art pixel, grid detected per sheet unless its `assets.json` entry sets `grid`), 64×64 move frames at 1 texel = 1 lp (bigger with the character's `frameSize`, lowered by each sheet's `feetInset` for a character inside a picture: Zé Rafael's elevator), crash frames scaled by `lpPerTexelX/Y`. A character's `slim` entry makes its build slimmer below the head (Bia's). The game draws characters in a full-resolution pass (`Stage.hdScene`). It overwrites hand edits to those PNGs.

## Code layout

- `src/sim/`: the pure deterministic sim (no DOM, Three.js, `Math.random` or `Date`). `world.ts` (`step(state, hop)`), `course.ts` (`pairAt`, `difficulty`), `rng.ts`, `collide.ts`, `replay.ts` (input logs), `bot.ts` (fairness bot / debug autopilot). Keep it pure: multiplayer and replays depend on it.
- `src/config.ts`: every tuning constant (GDD §4/§6). Bump `CONFIG_VERSION` when a change alters the course or physics.
- `src/render/`: `stage.ts` (low-res render target + integer upscale), `sprites.ts` (`Draw2D`: one InstancedMesh per layer × texture), `views.ts` (sky, pillars, ground, player, particles, HUD), `font.ts` (bitmap font).
- `src/render/kiss.ts`: the 50-point easter egg, a scene before the game over panel or the race results (Cayo runs to Japinha, says his line and kisses her; GDD §8.6). The `kissScene` state in `src/fsm.ts` (`kissOr`) plays it, for everyone in a room, and stops the music while it plays.
- `src/ui/`: DOM overlay screens laid out in logical pixels and scaled to the canvas; text is bitmap text drawn to canvases. `icons.ts` holds the few pixel icons the pack lacks.
- `src/fsm.ts`: the game state machine (solo and multiplayer states), fixed 60 Hz loop, audio cues, juice and save writes. `src/main.ts` boots it.
- `src/net/`: multiplayer protocol and text filter (shared with `server/`), WebSocket client, server clock sync, and `voice.ts` (WebRTC voice chat mesh, signalled through the room server, STUN only). `src/mp/`: `race.ts` (one race, driven by the shared clock; others as interpolated snapshots, drawn in colour with their names where they are on the course. Racers set off one after another, `START_STAGGER_TICKS` (0.75 s) apart in a random order the server draws (`RaceStart.starts`): a racer's course runs its start tick behind the clock (its initial `lag`), and the countdown is to the own start, "SUA VEZ EM n") and `session.ts` (one room connection). `src/ui/mp.ts`: the multiplayer menu, lobby (with the host's Normal / Vaquinha mode row), countdown, spectate bar, Vaquinha pool counter and results (bar chart, then back to the lobby) screens. Vaquinha (shared lives, respawn where you died) is GDD §9 and §11.8: `respawn`/`safeY` in `src/sim/world.ts`, the lag and offsets in `src/mp/race.ts`, the pool in `server/src/roomCore.ts`. Team rooms (TIME X TIME on the title, red x blue, team scores add up, one Vaquinha pool per team) are GDD §9 and §11.8: a room kind fixed at creation (`POST /rooms?teams=1`, `RoomCore.teams`), `PlayerInfo.team` and the `team` message in `src/net/protocol.ts`, the per-team pool in `MpRace.pools`/`viewTeam`.
- `server/`: Cloudflare Worker + Durable Object (one per room code). `roomCore.ts` holds the room rules with no Cloudflare APIs, so vitest tests it; `index.ts` wires sockets and timers to it. GDD §11.8.
- Colour is pass-through (no colour management): textures and output use `NoColorSpace`/`LinearSRGBColorSpace` with `ColorManagement` off, so pack colours render byte-exact.

## Goal

A simple, original, multiplayer tap-to-flap side-scroller in the browser, playable on iPhone and Android (mobile web, touch input, portrait). It belongs to the same genre as Flappy Bird but must not copy that game: use original name, characters, art, sounds and look.

## Design document

`docs/GDD.md` is the game design document for **EH POMBA!** (the game's title). It is the source of truth for mechanics, tuning values, difficulty curve, screens, art/audio, technical design and milestones. Follow it when implementing, and update it when a design decision changes. All player-facing text is pt-BR (see GDD §9.1).

## Repository contents

- `assets/pixel-adventure/`: the Pixel Adventure pixel-art pack (no sounds). Most files are horizontal animation strips, and a `(WxH)` in a filename gives the frame size. `Main Characters/custom characters/` holds the user's own custom characters at about 1024px: `bia/`, `biel/`, `adaibas/`, `marquinho/`, `cayo/`, `jao/`, `prince/`, `gaga/`, `ze rafael/` (id `zerafael`, drawn inside an elevator, which is part of his sprite), `ballani/`, `xandao/` and `joacir/`. They are not 32×32 strips: Each has `normal` (1 pose), `moves` (8 unevenly spaced poses) and `crashing` (6 poses). Adaibas's files are named differently (`idle.png` is normal, the `Gemini_Generated_Image_…png` sheet is moves, and `moves.png` holds the crash poses), and so are Marquinho's (three `Gemini_Generated_Image_…` files: base = normal, `(1)` = moves, `(2)` = crashing), and Bia's, Biel's, Cayo's, Jão's, Prince's, Gaga's, Ballani's, Xandão's and Joacir's are `idle.png`, `moving.png` and `crashing.png` (Zé Rafael's moves are `running.png`), so follow the paths in `assets.json`. `assets.json` lists every pose box. The PNGs are transparent: some viewers show grey, but those pixels have alpha 0. Bia's and Biel's earlier art is in their `option 2/` folders, unused. The pose mapping is in GDD §10.3.
- **Japinha is not a character: she is an NPC.** She only appears in the 50-point easter egg (GDD §8.6), standing still while Cayo runs to her. Never add her to `roles.characters`: she must not be in the carousel, the lobby or a race. Her art is in `assets/pixel-adventure/NPCs/japinha/` (`idle.png`, `moving.png`, `crashing.png`, laid out like Cayo's), indexed under `images.npcs.japinha` and listed in `roles.npcs` (same shape as a character entry). `npm run sprites` builds her frames into `NPCs/japinha/game/` like a character's; the game preloads only her idle frame and draws her through `KISS_PARTNER` in `src/render/kiss.ts`. Other NPCs go in `NPCs/<name>/` the same way.
- `assets/pixel-adventure/Menu/Text/Text Accents (White|Black) (8x14).png`: custom pt-BR accented capitals (Á À Â Ã É Ê Í Ó Ô Õ Ú Ç) matching the pack's bitmap font. They are generated by `tools/make_accent_font.py` (`python -I tools/make_accent_font.py [preview.png]`). Draw them 2 px higher than base glyphs (`offsetY: -2`). Font entries in `assets.json` carry a `chars` array giving each glyph's grid position.
- `assets/` is Vite's public dir, so `assets.json` is served at `./assets.json`. `assets/manifest.webmanifest`, `assets/sw.js` and `assets/icons/` are the PWA files.
- `assets/assets.json`: index of every image, originally generated by a script (not in the repo) and since edited by hand, so regenerating it would drop the custom entries. Game-specific roles: `pillarSkins` (terrain tile pairs per skin), `groundTiles`, `characters` (carousel order: Bia, Biel, Adaibas, Marquinho, Cayo, Jão, Prince, Gaga, Zé Rafael, Ballani, Xandão, Joacir, and each character's animation keys), `sky` (`background.sky`). `npm run sprites` writes `mainCharacters.<id>.sprites` for every character in `roles.characters`. It is nested by folder in camelCase (`images.mainCharacters.ninjaFrog.doubleJump`). Each entry has `path` (relative to the `assets/` folder the index sits in, e.g. `pixel-adventure/...`), size, and `type`:
  - `image`: one frame.
  - `animation`: a horizontal strip with `frames`, `frameWidth` and `frameHeight`.
  - `grid`: a tileset or bitmap font with `columns` and `rows`.

  `roles` maps game concepts (player skins and their flap, fall and death animations, background tiles, obstacle tileset, hazards, collectibles, font) to these keys. Game code should look assets up through `assets.json`, not hardcoded paths. Render pixel art with smoothing disabled and integer scaling. Animations default to 20 fps.
- `src/audio/sound.js`: all game audio (SFX and the music loop "Céu Aberto"), synthesized with the Web Audio API. The only audio file is the easter egg's voice clip, `assets/sounds/cayo-to-japinha.mp3` (the creator's recording, played with `loadClip`/`playClip`; the balloon's typing is timed to it by `VOICE_WORDS` in `src/render/kiss.ts`). API and cue list are in GDD §10.4.
- `tools/audio-lab.html`: a page to preview every sound. ES modules don't load over `file://`, so serve the repo first (`python -m http.server`, then open `/tools/audio-lab.html`).
- `.agents/skills/threejs-*`: Three.js agent skills (from `CloudAI-X/threejs-skills`, pinned in `skills-lock.json`). They are only useful if the game is rendered with Three.js. A 2D Canvas or a 2D library would not use them.

## Core game logic (genre reference)

- The player's horizontal position is fixed while the world scrolls left. The player controls only vertical movement.
- Each fixed-timestep tick: `vy += GRAVITY`, a tap sets `vy = FLAP_IMPULSE` (it replaces the velocity, it does not add to it), `y += vy`, clamped to a terminal velocity. Sprite rotation follows `vy`.
- Obstacles come in top and bottom pairs with a fixed gap height and a random gap center within min and max bounds. They spawn at a fixed horizontal spacing and are removed once offscreen.
- The score goes up by 1 when an obstacle pair's trailing edge passes the player's x position.
- Death comes from an AABB or circle hit with an obstacle or the ground. Use a slightly smaller hitbox than the sprite. The game has three states: ready, playing and game over.
- Scale everything from a fixed logical resolution so it behaves the same on all phone screen sizes.

## Multiplayer and deployment constraints

- Use a deterministic, seeded RNG for obstacle generation. All clients in a room then share one obstacle course from the seed. Only player inputs and state (y, vy, alive, score) go over the network.
- Netlify hosts only static files and serverless functions. It cannot hold WebSocket connections, so the rooms run on a Cloudflare Worker + Durable Object (`server/`, Worker name `ehpomba-rooms`). The static client is hosted on Netlify, on the site `ehpomba-jamamigames`.

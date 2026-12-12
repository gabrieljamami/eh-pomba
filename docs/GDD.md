# EH POMBA!: Game Design Document

| | |
|---|---|
| Version | 0.3 (implemented: MVP + v1.0) |
| Title | **EH POMBA!** (written exactly like this: all capitals, no accent, exclamation mark) |
| Language | **Português (pt-BR) only.** Every player-facing string is pt-BR (§9.1). This document stays in English for the developer. |
| Date | 2026-12-09 |
| Platform | Mobile web (iOS Safari, Android Chrome), portrait. Desktop browsers also work. |
| Engine | Three.js (orthographic 2D), TypeScript, Vite |
| Art | Pixel Adventure pack + custom chibi characters (Bia, Biel, Adaibas, Marquinho, Cayo, Jão, Prince, Gaga, Zé Rafael, Ballani, Xandão, Joacir) + the creator's sky picture |
| Monetization | None |
| Hosting | Netlify, site name `ehpomba-jamamigames` (→ `ehpomba-jamamigames.netlify.app`) |

**Units used throughout:** `lp` = logical pixel (the game renders at a fixed logical resolution and is scaled up by an integer factor). `tick` = one fixed simulation step at 60 Hz (16.67 ms). Velocities are in lp/s and accelerations in lp/s². The code converts them to per-tick values (`v_tick = v / 60`, `a_tick = a / 3600`).

---

## 1. Overview

### Elevator pitch
Pick your favourite chibi hero (Bia, Biel, Adaibas, Marquinho, Cayo, Jão, Prince, Gaga, Zé Rafael, Ballani, Xandão or Joacir) and keep them airborne with mid-air double-jumps through an endless sky of floating earth-and-brick pillars. One tap, one life, one more try.

### Genre
One-button endless side-scroller (tap-to-hop). It uses the mechanic of the genre Flappy Bird made famous, but none of its identity.

### Target audience
- **Primary:** friends and family of the creator (Bia and Biel are real people), playing on their phones in short bursts while waiting in a queue or a bus, and comparing scores in chat.
- **Secondary:** casual mobile players aged 10+ who like quick retry arcade games.
- No reading required to play. The UI works with icons and numbers only.

### Design pillars
1. **One tap, instant feel.** The tap changes the character's velocity on the very next tick. Nothing is ever between the player and the character: no menus mid-run, no loading, death to playing again in under 1.5 s.
2. **Always fair.** Every gap can be reached. Every death is readable: the player can see what they hit and why. Difficulty plateaus, so a run can last forever.
3. **It's *your* character.** The twist is who you play as. Characters are purely cosmetic, but each one has its own idle, hop and crash animations and its own personal best, so picking one feels personal.

---

## 2. Core loop

### Moment to moment (1–2 s cycle)
1. A pillar pair scrolls in from the right. Read the gap height.
2. Tap rhythmically to hold altitude. Each tap is a double-jump puff, and the character falls between taps.
3. Line up with the gap, pass through and get **+1** with a chime.
4. The next pair is already visible. Repeat.

### One run (0 s to forever)
```
Ready (character hovers) → first tap starts the run and hops
→ empty sky for 2.5 s (learn the rhythm)
→ easy pairs (score 0–4) → ramp (score 5–79) → plateau (score 80+, endless)
→ hit a pillar, saw or the ground → crash (0.6 s) → Game Over panel → tap → Ready
```
There is no timer and no end. A run ends on a collision, unless the player picked extra lives for solo runs (0 to 5 on the character pick, 0 by default): then a crash uses one, and the player comes back where it crashed (§9, Character pick).

### What brings the player back
- **Best score:** shown on Game Over with a "NOVO!" badge when beaten.
- **Best per character:** "my Biel best is 34, but my Bia best is 41."
- **Near misses:** a death within 1–2 points of the best feels like "almost".
- **Instant retry:** the cost of another try is about 1 s.
- **Milestone celebrations** at 10 / 25 / 50 / 100 (confetti burst) give short-term goals.
- Racing up to 9 friends on the same seeded course in a multiplayer room (see §11.8).

---

## 3. The one input

| Question | Answer |
|---|---|
| What does the input do? | **Hop:** sets `vy = FLAP_IMPULSE` (it replaces the current velocity, it does not add to it). Plays the double-jump animation and a dust puff, with a squash-stretch. |
| Which inputs count? | Touch `pointerdown` anywhere on the game canvas; mouse `pointerdown` (left button); keyboard `Space`, `ArrowUp`, `W` (`keydown` only, `event.repeat` ignored). |
| Does holding matter? | **No.** Only the press edge counts. Release and hold time are ignored. A held key does not auto-repeat. |
| Multi-touch | Each new `pointerdown` is a press. At most **1 hop per tick**: several presses in the same tick merge into one. |
| On Ready screen | The first press starts the run **and** hops on that same tick. |
| On Game Over | Presses are ignored for **400 ms** after the panel appears (this prevents panic-tap restarts). After that, a press anywhere except the Home button restarts. |
| While crashing (0.6 s) | Ignored. |

### Input buffering
- **Playing:** no buffer is needed. A hop is applied on the next sim tick (≤ 16.7 ms later), so the press is never lost or delayed.
- **Ready → Playing:** a press that arrives during the 350 ms "Appearing" animation is **buffered** and fires as soon as the character is controllable, so fast restarters lose no input.
- **Game Over:** no buffer. Presses during the 400 ms lockout are dropped, on purpose.

### Responsiveness targets

| Metric | Target | How |
|---|---|---|
| Press → `vy` changes | ≤ 1 tick (≤ 16.7 ms) | Input events are queued with a timestamp and consumed at the start of the next tick. |
| Press → first visible frame of the hop | ≤ 33 ms (excluding display latency) | Render every rAF with interpolation, and swap the hop animation frame on the same tick. |
| Press → hop SFX audible | ≤ 50 ms | Pre-decoded `AudioBuffer`, with the AudioContext unlocked on the first gesture. |
| Frame pacing | 60 fps steady, no GC spikes > 4 ms | Object pools (§11.4). No per-frame allocations in the sim. |

Implementation notes: listen on the canvas with `{ passive: false }` and call `preventDefault()` to stop scrolling, zoom and the 300 ms click delay. Set CSS `touch-action: none; user-select: none; -webkit-touch-callout: none`.

---

## 4. Physics and tuning

Logical resolution: **216 × 384 lp** playfield (9:16). See §11.6 for scaling.
Coordinates: origin top-left, +y is down. Ground top at **y = 352** (ground is 32 lp tall).

### Tuning table

| Constant | Start value | Units | Per tick (60 Hz) | Feel notes |
|---|---|---|---|---|
| `GRAVITY` | 1250 | lp/s² | 0.3472 lp/tick² | Higher feels heavier and snappier but needs more taps. Below 900 feels floaty and "moon-like". |
| `FLAP_IMPULSE` | −380 | lp/s | −6.33 lp/tick | Hop apex = v²/2g = **57.8 lp** (≈ 1.1 character heights), time to apex 0.30 s. A rhythm of ~1.7 taps/s holds altitude. |
| `TERMINAL_VY` | 480 | lp/s | 8.0 lp/tick | Caps the fall speed (reached 0.38 s after the apex). Lower makes recovery more forgiving. |
| `CEILING_Y` | −32 | lp | — | The player's top is clamped here and `vy` is set to 0. No death. Top pillars extend upward forever, so this is never a shortcut. |
| `SCROLL_SPEED` | 72 → 96 | lp/s | 1.2 → 1.6 lp/tick | It takes 3.0 s to cross the screen at the start. Faster means less reading time. This is the main difficulty lever. |
| `GAP_HEIGHT` | 142 → 120 | lp | — | 100 → 78 lp of clearance over the 42 lp hitbox. A floor of 114 failed the fairness bot on about 1 seed in 5 (the wide hitbox stays inside a pillar longer). |
| `PAIR_SPACING` | 144 → 128 | lp (leading edge to leading edge) | — | 2.0 s → 1.33 s between pairs. Less spacing gives less time to change altitude. |
| `PILLAR_WIDTH` | 32 | lp (2 tiles) | — | Wider pillars are harder (longer time inside the gap). Fixed. |
| `PILLAR_MIN_LEN` | 40 | lp | — | Minimum visible length of each pillar, so neither half disappears. |
| `GAP_DELTA_MAX` | 48 → 100 | lp | — | Maximum change in gap centre between consecutive pairs. The fairness lever. |
| `PLAYER_X` | 56 | lp | — | Fixed horizontal position (26 % of the width): you see 160 lp ahead. |
| `PLAYER_START_Y` | 168 | lp | — | Hover height on the Ready screen. |
| Sprite size | 64 × 64 | lp | — | Bia and Biel, one texel per art pixel; the body is about 53 lp tall (§10.3). Changed from 32 × 32 by the creator (2026-12-09): the characters read too small. |
| `HITBOX` | 22 × 42 | lp | — | Covers the torso and head from the eyes down to 2 lp above the feet; the hair spikes, spread arms and feet don't collide. The feet sit 23 lp below the hitbox centre. Forgives grazes and makes deaths feel fair. |
| Pillar hitbox inset | 2 | lp | — | Grass tufts and cap overhang are decorative and don't collide. |
| Saw hitbox | circle r = 15 | lp | — | ≈ 12 % shrink from the 34 lp visible blade. |
| `ROT_UP` / `ROT_DOWN` | −10° / +30° | degrees | — | Less tilt than a bird: a tall character tilted far leaves its hitbox. Sprite rotation maps linearly from `vy ∈ [−380, +480]`, smoothed with lerp 0.25/tick. Visual only, never affects the hitbox. |
| `HOVER_AMP` / `HOVER_PERIOD` | 4 / 0.8 | lp / s | — | Idle bob on the Ready screen. |
| `DEATH_FREEZE` | 80 | ms | ~5 ticks | Hit-stop on impact. |

### Feel targets for playtesting
- Holding a level altitude should take a calm 1.5–2 taps/s, not frantic mashing.
- A single tap from rest should never be able to carry the hitbox from the bottom of a 142 lp gap into the top pillar (57.8 lp apex < 142 − 42 = 100 lp of clearance).
- If testers say "too floaty", raise `GRAVITY` and `|FLAP_IMPULSE|` **together** while keeping the apex about 55–62 lp. Changing only one changes the apex height, which breaks gap tuning.

---

## 5. Obstacles and hazards

Everything solid kills. There are no safe solid objects and no collectibles.

### 5.1 Types

| Type | Art (from `assets.json`) | Behaviour | Introduced | Release |
|---|---|---|---|---|
| **Earth Pillar pair** | `terrain.terrain` tiles. Grass-on-dirt by default; brick, stone and gold skins at higher scores (§10.2). Top pillar has its grass cap flipped to hang down. | Static top and bottom columns, 32 lp wide, with a gap between. | Score 0 | MVP |
| **Sliding pair** | Same as above, plus chain tiles (`traps.platforms.chain`) on the top pillar as a visual "this moves" tell | The gap centre oscillates vertically with a triangle wave (amplitude A, period 2.4 s). Gap height stays constant. | Score 25 | v1.0 |
| **Saw-lip pair** | Pillar pair + `traps.saw.on` (38 × 38, spinning at 20 fps) half-embedded in the lip of **one** pillar | The saw spins in place and juts 12 lp into the gap. **The gap is widened by 12 lp to compensate**, so the safe clearance is the same as a normal pair: it looks scarier but is equally fair. | Score 15 | v1.0 |
| **Ground** | Terrain grass-dirt strip, 32 lp tall | Scrolls with the world. Touching it kills. | Always | MVP |

There are no ceiling hazards. The top of the playfield is a soft clamp (§4).

### 5.2 Spawning
- The world uses a **seeded RNG** (§11.8). Each pair's parameters are a pure function `pairAt(seed, i)` of the run seed and the pair index `i` (0, 1, 2, …), so the course can be reproduced from the seed alone.
- Pair `i`'s leading edge sits at world x = `FIRST_PAIR_X + Σ spacing(0..i−1)`, with `FIRST_PAIR_X = PLAYER_X + 180` (the first pair reaches the player 2.5 s after the first tap).
- Difficulty values for pair `i` come from the curve in §6, evaluated at `i` (not at live score). Since score = pairs passed, it is the same in practice, and it stays deterministic for multiplayer.
- A pair is activated from the pool when its x is ≤ `viewRight + 16` and returned to the pool when `x + PILLAR_WIDTH < −16`.
- The gap centre is chosen uniformly in `[lo, hi]`, then constrained (see the fairness rules):
  - `lo = PILLAR_MIN_LEN + gap/2`
  - `hi = 352 − PILLAR_MIN_LEN − gap/2`
  - With gap 112 this gives **[96, 256]**. With gap 84 it gives **[82, 270]**.
- Special type roll (per pair, seeded): Sliding or Saw-lip with the chances in §6. **Never two special pairs in a row.**

### 5.3 Fairness rules (every gap is always reachable)
1. `gap ≥ 84 lp` (4.2 × the hitbox height), always.
2. `|centre(i) − centre(i−1)| ≤ GAP_DELTA_MAX(i)`. Resample the centre up to 8 times, then clamp it.
3. **Sliding pairs:** `|Δcentre| + amplitude ≤ GAP_DELTA_MAX`. The worst case of the slide counts against the budget. The slide never changes the gap height.
4. **Saw-lip pairs:** the gap is widened by exactly the saw's intrusion (12 lp). The saw is on one lip only, and never on a sliding pair.
5. **Reachability check (worst case):** at max difficulty the time between pairs is 1.33 s, and the time from the trailing edge of one pair to the leading edge of the next is (128 − 32)/96 = 1.0 s. The player can climb ≈ 190 lp/s with optimal tapping and fall freely at up to 480 lp/s, so a 100 lp change is reachable with > 35 % slack.
6. **Automated proof (dev task):** a headless bot (search over hop/no-hop per tick, 30-tick lookahead) plays **10,000 random seeds to score 200** in CI. Any seed the bot cannot clear is a generator bug and fails the build.
7. The first 3 pairs follow the onboarding rules in §6.2.

### 5.4 Collision
- Player vs pillar: AABB vs AABB (hitbox 22 × 42 vs pillar rect inset by 2 lp).
- Player vs saw: circle (r = 15) vs AABB.
- Player vs ground: `hitbox.bottom ≥ 352`.
- Tested every tick after integration. On the first overlap → `CRASHING` state (§11.2).

---

## 6. Difficulty curve

### 6.1 Ramp (by pair index `i` ≈ score)

| Parameter | Formula | Start | Cap (reached at) |
|---|---|---|---|
| `SCROLL_SPEED` | `min(96, 72 + 2·⌊i/5⌋)` lp/s | 72 | 96 (i = 60) |
| `GAP_HEIGHT` | `max(120, 142 − 2·⌊i/5⌋)` lp | 142 | 120 (i = 55) |
| `PAIR_SPACING` | `max(128, 144 − 2·⌊i/10⌋)` lp | 144 | 128 (i = 80) |
| `GAP_DELTA_MAX` | i < 5: 48 · i < 20: 80 · else 100 lp | 48 | 100 (i = 20) |
| Saw-lip chance | i < 15: 0 % · 15–39: 15 % · 40+: 25 % | 0 % | 25 % |
| Sliding chance | i < 25: 0 % · 25–49: 15 % (A = 12 lp) · 50+: 25 % (A = 20 lp) | 0 % | 25 % |

**Plateau from score 80:** nothing changes after that. The game stays endless and fair at max difficulty ("0 s to forever").

Approximate pacing for a skilled player:

| Score | Elapsed time |
|---|---|
| 10 | ~22 s |
| 25 | ~50 s |
| 50 | ~1 min 30 s |
| 100 | ~2 min 40 s |

Scroll speed changes are eased over 0.5 s (no sudden jumps). Gap and spacing only affect pairs that haven't spawned yet, so nothing on screen changes shape.

### 6.2 First 10 seconds (onboarding)

| Time | What happens | Purpose |
|---|---|---|
| 0.0 s | Ready screen. The character plays its "Appearing" puff (`mainCharacters.appearing`, 350 ms), then hovers with an idle bob. A pulsing pixel **finger-tap icon** sits under the character. No text. | Show the one action without words. |
| First tap | The run starts and the character hops. The tap icon fades out in 150 ms. | The first input is already gameplay. |
| 0–2.5 s | Open sky, scrolling ground, no obstacles. | Learn the hop/fall rhythm safely. |
| ~2.5 s | **Pair 0:** gap 150 lp, centre within ±16 lp of 168. | Passable just by keeping the rhythm. |
| ~4.5–6.5 s | **Pairs 1–2:** gap 150 lp, `Δ ≤ 32`. | The first small adjustment. |
| ~8.5–10 s | **Pairs 3–4:** normal curve (gap 142, `Δ ≤ 48`). Score ≈ 4. | Normal play begins. |

- If a player dies **before scoring** in 3 runs in a row, the tap icon comes back on the next Ready screen, and the first two pairs use gap 158 for that run.
- No text tutorial and no pop-ups.

---

## 7. Scoring and progression

| Element | Rule |
|---|---|
| Score | +1 when a pair's trailing edge passes `PLAYER_X` (`pair.x + 32 < 56`). Integer. No combos, multipliers or bonuses. |
| Best score | Highest score across all characters. Persisted (§11.5). Shown on Title and Game Over. |
| Best per character | Highest score with each character. Shown under the character in the selector and on Game Over. |
| "NOVO!" badge | Shown on Game Over when the overall or character best is beaten. It says which: "NOVO RECORDE!" (overall) or "RECORDE DO PERSONAGEM!" (character). |
| Milestones | At 10, 25, 50, 100, then every 100: a confetti burst (`other.confetti`) and a brighter chime. Purely celebratory. |
| Characters | **All 6 are free from the start.** Purely cosmetic: the same hitbox, physics and course. |
| Unlockables / achievements / currency | **None.** |
| Assist-mode scores | Saved separately as "assist best". Shown with a small turtle icon. Never overwrite the normal best. |
| Extra-lives runs | A solo run with extra lives (1–5) sets **no record** (overall, character or assist best): Game Over shows "VIDAS EXTRAS: SEM RECORDE" under the bests (the creator's request for lives, 2026-12-12). |

**Why this keeps it simple:** the only number that matters is the score. There's nothing to grind, buy or unlock, so a player's first run is the real game. Per-character bests add replay value through identity ("beat my score with Bia") without adding systems.

---

## 8. Game feel and juice

### 8.1 Hop
- Squash and stretch: on press, scale to (0.8, 1.25) for 80 ms, then ease-out back to (1, 1) over 120 ms. The pivot is at the sprite centre and the hitbox does not change.
- The `doubleJump` animation plays once (6 frames at 20 fps = 300 ms), then switches to `jump` (vy < −60) or `fall` (vy > +60).
- Dust puff: 3 × `other.dustParticle` spawned 6 lp below the character. Each drifts down-left at 20–40 lp/s, fades out over 300 ms and shrinks 1 → 0.5.
- SFX `hop`: a short airy puff. Pitch randomized ±4 % so repeated taps don't feel robotic.

### 8.2 Scoring
- Score digits pop: scale 1.3 → 1.0 over 150 ms.
- SFX `point`: a 2-note chime. Its pitch rises a semitone every 5 consecutive points and resets every 25 (it caps after that).
- Milestone: confetti (12 particles, 600 ms), SFX `milestone`, and the score briefly turns gold for 400 ms.

### 8.3 Death
| t (ms) | Effect |
|---|---|
| 0 | Hit-stop: the whole sim freezes for 80 ms. The character flashes pure white for 2 frames. SFX `crash`. Android haptic `navigator.vibrate(40)` (no-op on iOS). |
| 0 | Screen shake: amplitude 6 lp, decaying exponentially over 250 ms, random direction each tick, offsets rounded to whole lp. |
| 0 | Full-screen white flash at 15 % opacity, fading over 100 ms. |
| 80 | The death animation plays: pack heroes use `hit` (7 frames); Bia and Biel use crash poses 3 → 4 → 5. The character pops up 24 lp, then falls with gravity off the bottom of the screen, rotating to +90°. Scrolling stops. |
| 80 | SFX `fall`: a descending whistle. Music ducks to 30 % volume. |
| 600 | The Game Over panel slides up from the bottom in 200 ms (ease-out-back). |
| 1000 | Restart lockout ends (400 ms after the panel appears). |

### 8.4 Quick restart flow
- Tap anywhere on Game Over (except Home) → Ready, with no fade: the world resets instantly and the character plays "Appearing" (350 ms).
- **Target: death → playing again ≤ 1.5 s** (0.6 s crash + 0.4 s lockout + 0.35 s appear + the player's tap). A buffered tap during Appearing fires immediately.
- Each restart uses a new seed (§11.8). The previous course is never replayed.

### 8.5 Ambient
- Parallax layers drift (§10.2). Clouds keep drifting slowly on Title and Game Over (the world never looks "dead").
- The character's idle animation plays on the Character pick and Ready.
- Saws spin, and sliding pairs' chains sway (visual only).

### 8.6 Easter egg: the kiss
Asked for by the creator (2026-12-11). A 10 s scene that plays **before the podium**: before the Game Over panel in solo, before the results screen in a room (after the own death fall, as the results would have shown).

**When it plays:** in solo, when the run ends with **50 points or more**. In a room (Normal, Vaquinha or team rooms), when **anyone** made 50 or more (team rooms: when **any team's total** is 50 or more), and then for **everyone in the room**, racers and spectators alike, whatever their own score (the creator's rule: the scene must appear for everyone playing). Every client decides from the race results the server sends them all, so they agree.

**The message**, at 2× (first line in gold, the lines dropping in one after another, `milestone` plays), says who made it:

| Who | Message |
|---|---|
| Solo | PARABÉNS! / VOCÊ FEZ / 50+ PONTOS! |
| One player of a room | PARABÉNS, / *NAME*! / VOCÊ FEZ / 50+ PONTOS! |
| Several players of a room, or both teams | PARABÉNS! / VOCÊS / FIZERAM / 50+ PONTOS! |
| One team | PARABÉNS, / VERMELHO! (or AZUL!) / VOCÊS / FIZERAM / 50+ PONTOS! |

The scene stands still where the run ended, with no pillars or players: the sky, the ground, the message and the two characters. Its three parts (the creator's timing):

1. **0–2 s:** the message, with **Japinha** (an NPC, below) standing on the right of the middle (facing left). Japinha never moves.
2. **2–7 s, the animation:** **Cayo** runs in on the ground from the left (his move frames as a run, with a small bounce) and stops beside Japinha (1.5 s into the animation). Only then does he speak: a white speech balloon opens over his head (1.65 s, `ui_tap`; black pixel text, its tail pointing at him, kept on screen) and at 1.75 s **Cayo's recorded voice** plays (`assets/sounds/cayo-to-japinha.mp3`, the creator's recording, 1.6 s) saying **"UAU, QUE / JAPINHA GATA EM!"**, which types into the balloon from the left in step with it: each word's letters spread over the time he says that word, read off the clip's loudness (UAU, 0.16–0.38 s; QUE 0.46–0.66 s; JAPINHA 0.72–0.96 s; GATA 0.96–1.12 s; EM! 1.22–1.44 s; `VOICE_WORDS` in `src/render/kiss.ts`; re-time them if the recording changes). A balloon line with another number of words types at an even rhythm instead (about 48 ms a letter, a breath after the comma). With sound effects off, the line still types, silently. The whole line stays up a moment, the balloon goes (3.85 s), he leans in and kisses her (4.05 s, `kiss` sound, a small hop, a confetti burst), and a pixel heart pops up between them (1 → 3 → 2 lp per heart pixel) while three little hearts float off. He straightens up at 4.85 s.
3. **7–10 s:** the last frame held (the heart keeps beating and the little hearts finish floating off), then the Game Over panel or the results show.

It can't be skipped. Spectators, who have no score, never see it. Reduced motion: no bounce, hop or little hearts, the heart doesn't pop or beat and the lines don't drop.

**Japinha is an NPC, not a character** (the creator's decision, 2026-12-11): she appears only in this scene, never in the carousel, the lobby or a race. Her art (`idle.png`, `moving.png`, `crashing.png`, laid out like Cayo's: a girl with long black hair, a grey top, a red skirt and red shoes) is in `assets/pixel-adventure/NPCs/japinha/`, indexed under `images.npcs.japinha` and listed in `roles.npcs` (same shape as a character entry). `npm run sprites` builds her full pose set like a character's (moves and crash sampled at 4.67 px, idle on its detected ~16 px grid, ~52 texels tall); the game preloads only her idle frame, the one the scene uses. `KISS_RUNNER`, `KISS_PARTNER`, `KISS_SCORE` and `KISS_VOICE` are in `src/render/kiss.ts`. **The music stops** (0.3 s fade) when the scene starts, so Cayo's voice carries, and starts again from the top when it ends (or is cut short, e.g. the room closed). To try it out: `?debug&kiss=N` plays it at N points (`?debug&kiss`: at 1; add `&auto` to let the bot fly).

---

## 9. Screens and UI flow

```mermaid
stateDiagram-v2
    [*] --> Boot
    Boot --> Title: assets loaded
    Title --> Settings: Settings button
    Settings --> Title: Close
    Title --> CharSelect: UM JOGADOR
    CharSelect --> Ready: JOGAR / tap character
    CharSelect --> Title: Back
    Title --> MpMenu: MULTIJOGADOR / TIME X TIME (team rooms)
    MpMenu --> Lobby: CRIAR SALA / ENTRAR (code)
    MpMenu --> MpRacing: ENTRAR mid-race (watch, play the next round)
    Lobby --> MpMenu: back / kicked / connection lost
    Lobby --> MpCountdown: host taps INICIAR (all ready, ≥ 2 players)
    MpCountdown --> MpRacing: shared start time (3 s; each racer then sets off at its own staggered start)
    MpRacing --> Podium: everyone dead (results from the server)
    Podium --> Lobby: VOLTAR À SALA
    Podium --> MpMenu: connection lost
    Ready --> Playing: first tap (hops)
    Playing --> Crashing: collision
    Crashing --> Playing: extra life left (3-2-1, back where it crashed)
    Playing --> Paused: app hidden / blur
    Paused --> Playing: tap → 3-2-1
    Crashing --> GameOver: after 600 ms
    GameOver --> Ready: tap anywhere (after 400 ms)
    GameOver --> Title: Home button
```

The mock-up (`assets/pixel-adventure/mock-up.jpeg`) is the visual reference for **Playing**, with these **removed**: hearts and lives, fruits and the fruit counter, the "SPACE / TAP TO JUMP" hint, the bottom-left menu icon, the "TAP TO JUMP • 1 BUTTON GAME" banner and the pause button. Only the score stays on screen.

### Screen elements

All text uses the pack's bitmap font (`menu.text.textWhite` / `textBlack`, 8 × 10 per glyph), drawn at integer scales. All buttons use `menu.buttons` (21 × 22 icons) drawn at 2× in logical pixels. Minimum touch target: **44 × 44 CSS px** (the hit area is padded beyond the icon if needed).

| Screen | Element | Details |
|---|---|---|
| **Boot** | Progress bar | A thin pixel bar in the centre over the sky colour. Usually gone in < 1 s. |
| **Title** | Logo "EH POMBA!" | Bitmap font at 3×, white with a 1 lp dark shadow, in the top third. Gentle 2 lp bob. At 9 glyphs it is 216 lp wide, the full play width. |
| | Doves | The logo's pair of grey doves (`other.dove`) at 4× between the logo and the best score (its top at y 95), flapping (the two birds' wings out of step, 200 ms a frame) and bobbing with the logo. Reduced motion: still. |
| | Best score | "RECORDE 41" (overall) at 2× under the dove (y 166). Hidden if 0; the menu stays put. |
| | Menu buttons | Three bitmap-text buttons at 2×, one per row and all as wide as the widest (MULTIJOGADOR): **UM JOGADOR** (→ Character pick), **MULTIJOGADOR** (→ Multiplayer menu) and **TIME X TIME** (→ Multiplayer menu for team rooms). They sit in the upper half, clear of the corner buttons. No character on this screen. |
| | Settings button | `Settings.png`, bottom-left. |
| | Sound toggle | `Volume.png`, bottom-right. Mutes all audio, with a crossed-out state. |
| **Settings** (modal) | Volume | First row: "VOLUME", then − / a 10-block gold bar / + (steps of 10 %, saved as `settings.volume` 0–10, default 10). It scales all game audio (`sound.setVolume`), not the voice chat. |
| | Toggles | Music on/off, SFX on/off, Haptics on/off (hidden on iOS), Reduced motion, Assist mode, Hazard outlines. Each row: an icon + its pt-BR label (§9.1) + a pixel checkbox. |
| | Close button | `Close.png`, top-right of the panel. |
| | Elsewhere | The same panel opens from a `Settings.png` button on the multiplayer menu (bottom-right), the lobby (right end of the bottom row, normal and team rooms), a solo run (1×, top-left on Ready, Playing and Paused) and a race (1×, next to the mic button). There it lies over the screen, which keeps its state: a solo run pauses first, and closing leaves it paused (tap ▶ to resume); a race goes on under it. A new screen closes it (e.g. the race starts). In a room it hides Assist mode, which only applies to solo runs. Keys pressed while it is open don't start or resume a run. |
| **Character pick** (solo, from UM JOGADOR) | Heading | "ESCOLHA SEU PERSONAGEM" at 2× (two lines) at the top. |
| | Character carousel | The selected character at 2× playing `idle`, standing on a small grass tile. ◀ `Previous` / `Next` ▶ buttons on each side. Swiping left/right also works. The name below it (e.g. "BIEL") and that character's best ("RECORDE 34"). Tapping the character = Play. Multiplayer players pick in the lobby instead. |
| | Extra lives | "VIDAS" (1×) with ◀ ▶ (pack `Previous`/`Next`, 1×) around a heart and the number at 2×, under JOGAR: 0 to 5 extra lives for solo runs (0 by default, saved as `settings.lives`; ◀ greyed at 0, ▶ at 5). During the run the extra lives left show at the right of the HUD (heart + number, gold at 0). A crash with a life left plays the crash, then 3, 2, 1 from the crash (`RESPAWN_TICKS`, the Vaquinha wait), and the player comes back at the same point of the course, at rest in the next gap (`respawn`, `safeY`), blinking and invulnerable for `INVULN_TICKS` (2 s; the ground holds it up). The counter jumps when a life is used. The input log records the respawn ticks (`InputLog.respawns`), so replays still match. |
| | Play button | A green **JOGAR** button under the name (→ Ready). |
| | Back | `Back.png`, bottom-left → Title. |
| **Ready** | Character | Hovering at (56, 168) with an idle bob. |
| | Tap icon | A pixel finger icon pulsing (scale 1 ↔ 1.15, 0.6 s) under the character. Shown on the first 3 runs, and again after 3 zero-score runs. No text. |
| | Score | "0" at the top, to show where the score will be. |
| **Playing** | Score | The **only** HUD element. Top-centre, bitmap digits at 3× (24 × 30 lp per digit), white with a dark outline, placed below the safe-area inset (notch). |
| **Paused** (automatic) | Dim + icon | 50 % dark overlay, a big ▶ (`Play.png`). Tap → 3-2-1 countdown (1 s each) → playing. Triggered by `visibilitychange` / `blur` (call, app switch) and by the run's settings button. There is no pause button. |
| **Game Over** (panel) | Score | The run's score, large (3×). |
| | Best | "RECORDE n", with a gold "NOVO!" tag if beaten (overall or character). |
| | Character best | The character in its dazed pose (Bia/Biel: crash pose 6, sitting with stars; pack heroes: the last `hit` frame) at 2×, next to its best. |
| | Restart button | `Restart.png` at 3×, centred. Tapping anywhere outside Home does the same. |
| | Home button | `Back.png` → Title (settings, or UM JOGADOR to change character). |
| **Multiplayer menu** | Name field | "SEU NOME", 1–10 characters, filtered as you type to the font's characters (uppercase; accents kept; others folded or dropped). Saved as `playerName`. |
| | Create / join | **CRIAR SALA** (asks the server for a 5-character code; the room starts in Normal and the host picks the mode inside it), or a code field + **ENTRAR**. A `?sala=CODE` link opens this screen with the code filled in. Errors show below in pt-BR. Opened from **TIME X TIME**, the title reads "TIME X TIME" and CRIAR SALA makes a team room; ENTRAR joins any room, whatever its kind. |
| | Back | `Back.png` → Title. |
| **Lobby** (waiting room) | Room code + invite | Top row: "SALA" at 1× over the code at 2× in gold (a label, for people typing it in), and at the right two buttons. A green **WhatsApp** button (`tbtn.whatsapp`, a white chat bubble) switches to WhatsApp with the invite typed in. On a phone it goes to the app's own `whatsapp://send?text=…` link: a `wa.me` link in a new tab only reached the app when WhatsApp was already open (the browser showed wa.me's page otherwise). The game stays loaded behind it, so the room stays open. If the page is still showing 1.5 s later (no WhatsApp), "WHATSAPP NÃO ENCONTRADO" shows. On a computer it opens `https://wa.me/?text=…` in a new tab (WhatsApp Desktop or WhatsApp Web). A sky-blue **CONVIDAR** button (`tbtn.share`, `#4FA8E8`) with a share icon opens the share sheet (Web Share API), else copies the invite to the clipboard and shows a tick and "COPIADO!" for 1.5 s. The invite is one text, "Bora jogar EH POMBA! comigo? Entra na sala CODE: link" with the `?sala=CODE` link inside it: the share sheet gets no separate `url`, because WhatsApp's iOS share extension can drop a share that has both. |
| | Player list | Up to 10 rows: crown for the host, name (yours in gold) with a small mic when that player's mic is live, character name, a check when ready. The host taps a row to arm **REMOVER**, then taps again to kick. A kicked player can't rejoin that room. |
| | Mode | Under the 10 player rows: "MODO" and, for the host, **NORMAL** / **VAQUINHA** buttons (the picked one green); the others see "MODO" and the picked mode in gold. |
| | Chat | The last 4 messages and a text field (≤ 80 characters, ≤ 2 messages a second), send, and the **mic button** (voice chat, §11.8): 21 × 22 at 1×, crossed out on white when muted (the default on every join), green when live. |
| | Character | Your character's name at 1× in gold right under the chat field (y 262), then the character at 1× (feet at y 326) with ◀ ▶ arrows. Characters may repeat. |
| | Status | "PRECISA DE 2 JOGADORES", "AGUARDANDO TODOS PRONTOS" or "AGUARDANDO O ANFITRIÃO". |
| | Buttons | Back, **PRONTO** (toggle, green with a check when on), **INICIAR** (host only; enabled when everyone, host included, is ready and there are ≥ 2 players). |
| **Countdown** | Digits | **Staggered start** (the creator's design, 2026-12-11): racers set off one after another, 0.75 s apart (`START_STAGGER_TICKS` = 45), in an order the server draws at random each race, so nobody hops on top of the player before them. Each racer sees "SUA VEZ EM" at 2× over the seconds left until **their own** start at 4× (one `ui_tap` each; the first racer sees 3, 2, 1, the tenth up to 10), then "JÁ!". The countdown runs on into the race: you hover at the start (white marker above your head; taps are ignored) and watch the ones before you set off. Racers still on the start line with you are not drawn (they would sit right on you); they appear once one of you sets off. A player joining to watch sees a plain 3 → 1. |
| **Race** | Names bar | Every racer's name at the top in 2 columns: **green** alive, **grey** dead, yours underlined, with that player's score at the right end of the column (same colour; a long name is cut to make room). Your score (or the watched player's) also sits large under it. The mic button sits at the left under the names (countdown, race and watching), with the settings button beside it; tapping them never flaps. |
| | Others | In their own colours behind your character, with their name above the head (white; team rooms: the team's colour), drawn ~200 ms in the past and interpolated, where they really are on the course: those who set off before you are ahead (to the right, ~54 lp per place), those after you behind; one who hasn't set off yet hovers at the start. Your white marker tells you apart from a player with the same character. No player-player collision. No pause: a hidden tab keeps the clock and dies. (Before 2026-12-11 everyone started at once on the same spot, and the others were black shadows.) |
| | Out of the race | A player out of the race (Normal: any death; Vaquinha: a death with the pool empty) doesn't fall off the screen: they fall upright, land on the ground and **stay there** sitting dazed (crash pose 6, stars circling), at the spot of the course where they crashed, and the course moves on past them (the creator's decision, 2026-12-11). Yours too: your body stays behind as the course (yours, or the watched player's) scrolls on. Bodies stay drawn while you watch. A Vaquinha death with a life left still falls off the screen and comes back. |
| | Watching | After your death fall (600 ms), the others go away (the bodies on the ground stay) and you watch **one** living player in full colour with their name above the head; the course then runs ~200 ms behind the clock so it lines up with them. Your score line shows theirs, and their name is gold in the names bar. ◀ ▶ at the bottom ("ASSISTINDO" + name) or a tap anywhere switches player. When the watched player dies, their fall plays and it moves to the next living one after 1 s. |
| | Late joiners | Players who join mid-race (or sat the round out) watch it from the start, with "VOCÊ JOGA NA PRÓXIMA" above the ◀ ▶ bar. The racers see them in **light blue** in the names bar and a "NOME ENTROU" line for 2.5 s. |
| **Results** | Reveal | "RESULTADO", then a horizontal bar chart of everyone's score (place 1 on top, bar length ∝ score, gold for 1st, blue for the rest, the score after the bar, your name in gold). After 0.5 s the rows appear from the **last place up, one a second**. Then the winner(s) (last to die; ties share a place): name at 2× in gold, "N PONTOS" and the character bouncing (`milestone`, plus `new_best` if it's you), with confetti for 3 s. The winner and the chart then stay on screen. |
| | Back to the room | The results stay until the player taps **VOLTAR À SALA**, a big green button at the bottom (2× text when it fits), from the first moment of the reveal. It goes to the room's **lobby** (the room is already back in its lobby phase, everyone not ready), where they change character, chat, pick the mode (host) and get ready for the next race. Nobody misses the results: there is no timer, a reconnect stays on them, and the next race can't start while a player is still on them (they aren't ready). A small mic follows the names of players whose mic is live; players who left are greyed out. |

**Vaquinha mode** (shared lives; "vaquinha" is pooling money among friends). Rules in §11.8.

| Screen | Element | Vaquinha |
|---|---|---|
| **Race** | Pool | At the right under the names bar: a red heart and the lives left at 2× (gold at 1 or 0), visible to everyone. It jumps (scale + flash, 600 ms) when a life is taken. At 1 a blinking "ÚLTIMA VIDA!", at 0 "VAQUINHA VAZIA!" under it. |
| | Messages | "NOME UTILIZOU UMA VIDA DA VAQUINHA!" ("VOCÊ" for yours) for 2.5 s under the pool; when the pool is empty, "NOME ESTÁ FORA!" / "VOCÊ ESTÁ FORA!". |
| | Your death | The crash plays, then 3, 2, 1 at 4× (the countdown digits) while your course waits where you died. The wait is at least 3 s, longer if needed so you come back **clear of every other racer** (at least 0.75 s of course from each, the staggered start's spacing): never on top of anyone. You come back at the same spot of the course, at the centre of the nearest gap (`safeY`), with `appear`, a puff, and 2 s of invulnerability (blinking every 100 ms; a steady fade with reduced motion; you can't hit anything and can't fall below the ground). Your score is kept. |
| | Others | After respawning you're behind the clock, so the others are drawn where they are on **your** course: ahead of you to the right (or off screen), a player behind you to the left. Waiting players are **orange** in the names bar. Players out are grey. Watching starts only once you're out. |
| **Results** | Chart | Each row also shows a heart and the lives that player used. Ranking by score (§11.8), so the last one alive doesn't necessarily win. |
| | Awards | Under the chart, with the winner: **CONTRIBUIDOR** (fewest lives used, up to 2 names and "+n") and **GASTÃO** (most). If everyone used the same number, one line "TODOS GASTARAM IGUAL (n)". |

**Team rooms** (TIME X TIME: red x blue, the team scores add up). Rules in §11.8. Both modes work in them; in Vaquinha each team has its own pool. Team colours: red `#E8303C`, blue `#4FA8E8`.

| Screen | Element | Team rooms |
|---|---|---|
| **Lobby** | Player list | Each row has the team's shield after the crown, and the name in the team's colour. Your own row has a gold frame and, instead of your character's name, a **TROCAR** plate in the other team's colour: tapping your row switches your team. The host's armed row offers **TROCAR** (moves that player to the other team) and **REMOVER**; tapping the rest of the row disarms it. Joiners go to the smaller team (red on a tie). Teams can be uneven (2x1, 5x2, 9x1). |
| | Status | "PRECISA DE 1 EM CADA TIME" while a team is empty (INICIAR stays off). |
| **Race** | Names bar | Names in the team's colour while alive (faded while waiting to respawn or for the next round), grey once dead or out, gold for the player you watch. |
| | Watching | The watched player's name above the head is in the team's colour. |
| | Pool (Vaquinha) | The heart counter shows your team's pool (a spectator: the watched player's team). Life and out messages are shown for both teams. |
| **Results** | Winner | The winning team's name at 2× in its colour with "VENCEU!", or "EMPATE!" in gold; under the character, both totals ("12 X 9", each in its team's colour). The best player(s) of the winning team celebrate (a tie: the first place); `new_best` plays for everyone on the winning team. |
| | Chart | The team's shield on each row and the bar in the team's colour. |

### 9.1 Language: pt-BR strings

The whole game is in Brazilian Portuguese. All strings live in one module (`src/strings.ts`, a single `pt` object) so that no text is hard-coded in UI code. The HTML uses `<html lang="pt-BR">`. The PWA manifest uses `name: "EH POMBA!"` and `short_name: "Eh Pomba"`. Bitmap text is drawn in uppercase.

| Key | Text (pt-BR) | Where |
|---|---|---|
| `title` | EH POMBA! | Title logo, tab title, PWA name |
| `best` | RECORDE | Title, carousel, Game Over |
| `newBest` | NOVO! | Game Over tag |
| `newOverallBest` | NOVO RECORDE! | Game Over, overall best beaten |
| `newCharBest` | RECORDE DO PERSONAGEM! | Game Over, character best beaten |
| `assistBest` | RECORDE ASSISTIDO | Game Over / Title in assist mode |
| `lives` | VIDAS | Character pick, extra lives row |
| `livesNoRecord` | VIDAS EXTRAS: SEM RECORDE | Game Over after a run with extra lives |
| `gameOver` | FIM DE JOGO | Game Over panel header |
| `score` | PONTOS | Game Over label above the run's score |
| `settings` | CONFIGURAÇÕES | Settings panel header |
| `volume`, `music` | VOLUME, MÚSICA | Settings |
| `sfx` | EFEITOS SONOROS | Settings |
| `haptics` | VIBRAÇÃO | Settings (Android) |
| `reducedMotion` | MENOS MOVIMENTO | Settings |
| `assist` | MODO ASSISTIDO | Settings |
| `hazardOutline` | CONTORNO NOS OBSTÁCULOS | Settings |
| `rotate` | GIRE O CELULAR | Landscape-on-phone screen (with icon) |
| `loading` | CARREGANDO... | Boot (only if loading takes > 1 s) |
| `credits` | ARTE: PIXEL ADVENTURE POR PIXEL FROG | Settings footer |
| `paused` | PAUSADO | Auto-pause overlay |
| Character names | BIA, BIEL, ADAIBAS, MARQUINHO | Carousel |
| `singlePlayer` / `multiplayer` / `teamsMode` | UM JOGADOR / MULTIJOGADOR / TIME X TIME | Title menu (`teamsMode` is also the team rooms' menu title) |
| `pickCharacter` / `play` | ESCOLHA SEU PERSONAGEM / JOGAR | Character pick heading and play button |
| `teams.*` | VERMELHO, AZUL, VENCEU!, EMPATE!, PRECISA DE 1 EM CADA TIME, TROCAR | Team rooms: lobby and results |
| `yourName`, `createRoom`, `roomCode`, `join` | SEU NOME, CRIAR SALA, CÓDIGO DA SALA, ENTRAR | Multiplayer menu |
| `connecting` | CONECTANDO... | Multiplayer menu |
| `room`, `invite`, `copied` | SALA, CONVIDAR, COPIADO! | Lobby |
| `mode`, `modes.*` | MODO, NORMAL, VAQUINHA | Lobby (mode row) |
| `vaquinha.*` | NOME UTILIZOU UMA VIDA DA VAQUINHA!, NOME ESTÁ FORA!, VOCÊ ESTÁ FORA!, ÚLTIMA VIDA!, VAQUINHA VAZIA!, CONTRIBUIDOR, GASTÃO, TODOS GASTARAM IGUAL | Vaquinha race and results |
| `ready`, `start`, `kick`, `chatHint` | PRONTO, INICIAR, REMOVER, ESCREVA AQUI | Lobby |
| `needPlayers`, `waitingReady`, `waitingHost` | PRECISA DE 2 JOGADORES, AGUARDANDO TODOS PRONTOS, AGUARDANDO O ANFITRIÃO | Lobby status |
| `go` | JÁ! | Countdown |
| `results`, `backToRoom` | RESULTADO, VOLTAR À SALA | Results |
| `noWhatsapp` | WHATSAPP NÃO ENCONTRADO | Lobby, when no app took the WhatsApp invite |
| `inviteText` | Bora jogar EH POMBA! comigo? Entra na sala CODE: link | Lobby invite (WhatsApp, share, clipboard) |
| `watching`, `nextRound`, `joined` | ASSISTINDO, VOCÊ JOGA NA PRÓXIMA, ENTROU | Race (watching, late joiners) |
| `errNeedName`, `errNeedCode` | DIGITE SEU NOME, DIGITE O CÓDIGO | Multiplayer menu |
| `errors.*` | SALA NÃO ENCONTRADA, SALA CHEIA (MÁX. 10), PARTIDA EM ANDAMENTO, VOCÊ FOI REMOVIDO DA SALA, NOME INVÁLIDO, CONEXÃO PERDIDA, NÃO FOI POSSÍVEL CRIAR A SALA | Multiplayer menu |

The game remains playable without reading: Ready and Playing use icons and digits only.

**Font coverage (done):**
- **Pack font** (`roles.font`: `menu.text.textWhite` / `textBlack`). An 8 × 10 cell grid containing `A–Z`, `0–9` and `. , : ? ! ( ) + -`, uppercase only. Its glyph layout is in each entry's `chars` array in `assets.json` (one string per grid row).
- **Accent strip** (`roles.fontAccents`: `menu.text.accentsWhite` / `accentsBlack`, `Text Accents (White|Black) (8x14).png`). Contains **Á À Â Ã É Ê Í Ó Ô Õ Ú Ç**. Generated by `tools/make_accent_font.py`, which copies the base letters pixel-for-pixel from the pack sheet and adds the marks. Cells are 8 × 14: the accent is in rows 0–1, the letter in rows 3–10 and the Ç tail in rows 11–13. Draw an accent glyph at **y − 2** (its `offsetY`) relative to where a base glyph would go. Leave ≥ 3 lp of extra line spacing above accented lines and 2 lp below.
- No ellipsis glyph. Use three periods ("...").
- **Glyph lookup:** character → (sheet, column, row, offsetY), built from the `chars` arrays. An unknown character logs a warning in dev and renders as a blank cell.

---

## 10. Art and audio direction

### 10.1 Style and palette
- Chibi pixel art with 1 lp dark outlines and flat shading with 1–2 highlight tones, matching Pixel Adventure.
- Rendering: nearest-neighbour only, integer scaling, no smoothing, no sub-pixel positions (render positions are rounded to whole lp).

| Role | Hex (approximate, sample from the assets when implementing) |
|---|---|
| Sky top | `#4FA8E8` |
| Sky horizon | `#CDEBFA` |
| Clouds | `#FFFFFF`, shade `#DDEFFB` |
| Grass | `#6CC33F`, shadow `#3E8F2A` |
| Dirt | `#C8743F`, dark `#8E4B2B` |
| Brick | `#D0583A` |
| Stone / metal (saw) | `#8A94A2`, highlight `#C9D2DC` |
| Outline | `#2A1D1A` |
| UI text | `#FFFFFF` on `#2A1D1A` shadow; gold `#F6C343` for NOVO! and milestones |

### 10.1.1 The doves (logo and scenery)
- The logo is a **pair of grey doves** flying right, the follower 9 texels behind and 4 below the leader, wings out of step: the same small dove that crosses the sky (the creator's choice, 2026-12-11; it replaced a chibi white dove with an olive branch, drawn from the creator's picture in `assets/pixel-adventure/logo/`, kept out of the published site). The dove is pigeon grey: a pale grey body, a darker wing bar, a green sheen on the neck, a dark eye and beak, and a soft slate outline so it sits back in the sky.
- `tools/make_dove.mjs` (`npm run dove`) holds the dove, hand-drawn on a 13 × 10 grid (2 frames: wings up, wings down), and writes: `Other/Dove Far (13x10).png` (one dove, the sky) as `other.doveFar`; `Other/Dove (22x14).png` (the pair in one picture, 2 frames) as `other.dove`; `icons/favicon.png` (the browser tab icon, 96 × 96, the pair at 4×); `og-image.png` (the link preview: the game's sky at 5×, "EH POMBA!" in the game's font at 8× and the pair at 18×, 1200 × 630).
- Link previews (WhatsApp and others) come from the `og:` tags in `index.html`. Scrapers need absolute URLs, so they name `https://ehpomba-jamamigames.netlify.app/`: change them if the site moves. WhatsApp caches a preview per URL. The installed app's icons (PWA, home screen) are still Bia and Biel.

### 10.2 Layers (back to front) and parallax

| z | Layer | Source | Scroll factor | Notes |
|---|---|---|---|---|
| 0 | Sky | `background.sky`: the creator's sky picture (sun, clouds, dithered gradient; `Background/sky.jpg`, 2000 × 2000 of 16 px art pixels), sampled by `npm run sprites` to 125 × 125 texels and drawn at 3 lp per texel (375 lp square) | 0.08 (0.04 with reduced motion) | From the top of the view; every other copy is mirrored so the edges meet. It only follows the world's forward movement (menus' ground scroll included), so a new run doesn't make it jump. Below the picture its bottom colour (`fillBelow`, `#71A3FF`) fills down to the ground. It replaces the pack's `background.blue` tile (2026-12-10). |
| 1 | Doves | `other.doveFar` (`roles.doveFar`): the small far dove, 13 × 10, drawn at 2 lp per texel (26 × 20 lp) | Fly right at 6 lp/s while the world goes by at 0.3 of its speed | Far away, as part of the scenery: chunkier texels than the players (1 lp), grey with a soft slate outline instead of the dark one, slow flaps (220 ms a frame). Now and then (first after 2–5 s, then every 6–14 s) a pair crosses a band of sky (y 28–140), the follower 18 lp behind and 8 lp lower, wings out of step, a 2 lp bob. During a run they drift slowly back across the screen; when the world stops they fly on ahead. Behind the pillars, render-only. Reduced motion: half speed, slower flaps, no bob. |
| 4 | Pillars, saws | `terrain.terrain`, `traps.saw.on`, `traps.platforms.chain` | 1.00 | Gameplay layer. |
| 5 | Particles | `other.dustParticle`, `other.confetti` | 1.00 / screen | |
| 6 | Character | Player skin | — (fixed x) | |
| 7 | Ground | `terrain.terrain` grass-dirt row, 32 lp | 1.00 | |
| 8 | HUD / UI | Bitmap font, `menu.buttons` | — | |

**Pillar skins** (visual variety, chosen per pair by seeded roll from the skins unlocked by the current score band):

| Score band | Skins in the pool |
|---|---|
| 0–24 | Grass-dirt |
| 25–49 | + Brick |
| 50–99 | + Stone |
| 100+ | + Gold |

Tile indices for each skin are in `assets.json` under `roles.pillarSkins` (grass-dirt, brick, stone/metal and gold blocks of `terrain.terrain`).

### 10.3 Characters (all cosmetic, all free)

The roster is **Bia, Biel, Adaibas, Marquinho, Cayo, Jão, Prince, Gaga, Zé Rafael, Ballani, Xandão and Joacir**, in that carousel order (Bia and Biel only decided by the creator on 2026-12-09; Adaibas and Marquinho added by the creator the same day; Cayo, Jão and Prince added on 2026-12-10, then Gaga and Zé Rafael, then Ballani, Xandão and Joacir). Their source art is in `Main Characters/custom characters/`. The Pixel Adventure heroes were removed from the carousel; their art stays in the pack.

| Character | Source | Animations available | Prep needed |
|---|---|---|---|
| **Biel** | `mainCharacters.biel`: `idle.png` (the normal pose), `moving.png` (8 poses), `crashing.png` (6 poses). All transparent PNGs, ~1024-scale. | Full set | **Complete.** Redrawn by the creator on 2026-12-11 (the earlier art is in `biel/option 2/`). A grey tank top and black shorts. The top carried a real football team's logo, so it was repainted in all three sheets as a plain navy star on the shirt grey (2026-12-11), in whole cells of the sampling grid. The crash sheet is fixed at the moves' 4.67 px. The grey some viewers show sits under alpha 0. Threshold alpha at 128 to drop the soft edge pixels. Each pose is about 53 art-pixels tall and is used at one texel per art pixel in a 64 × 64 frame. Moves → animation: idle = `normal.png` only (one still frame; it is cleaner than moves pose 1), doubleJump = poses 3 → 4, jump = pose 4, fall = pose 5. Crash → see the table below. |
| **Bia** | `mainCharacters.bia`: `idle.png` (the normal pose), `moving.png` (8 poses) and `crashing.png` (6 poses). All transparent, ~1024-scale. | Full set | **Complete.** Redrawn by the creator on 2026-12-11 (the earlier art is in `bia/option 2/`): a brown long-sleeved top, light blue jeans and white sneakers. The crash sheet is fixed at the moves' 4.67 px. The creator asked for a slimmer, fitter build with her face and clothes unchanged, so her `slim` entry in `assets.json` makes the sprite tool squeeze every row from the top of her shirt down to 80% of its width around the shirt's centre (70% in the standing pose, `idleFactor`; eased in over 4 rows, outline closed), in every pose; the head is left as drawn. Same pose mapping as Biel. |
| **Adaibas** | `mainCharacters.adaibas`: `idle.png` (the normal pose), `Gemini_Generated_Image_…png` (the 8 move poses, matching Biel's) and `moves.png` (despite its name, the 6 crash poses). All transparent PNGs, ~1024-scale. | Full set | **Complete.** A pilot with headset, glasses and briefcase. The move and crash sheets are AI art with no clean pixel grid, so `assets.json` fixes their sampling grid at Bia and Biel's 4.67 px. `idle.png` has a clean 8 px grid (twice their detail) and is sampled every 16 px, so all three are about 53 texels tall. Neighbouring pose boxes overlap a little (hands, briefcase), so the tool gives each blob to the box holding most of it. Same pose mapping as Biel. |
| **Marquinho** | `mainCharacters.marquinho`: three `Gemini_Generated_Image_5k8hho5k8hho5k8h` PNGs. The base file is the normal pose, `(1)` holds the 8 move poses (matching Biel's) and `(2)` the 6 crash poses. All transparent, ~1024-scale. | Full set | **Complete.** The normal pose has a clean 16 px grid like Bia's and Biel's. The move and crash sheets are AI art with no clean grid (the moves have one only across), so `assets.json` fixes both at 4.67 px, as for Adaibas. Same pose mapping as Biel. |
| **Cayo** | `mainCharacters.cayo`: `idle.png` (the normal pose), `moving.png` (the 8 move poses, matching Biel's) and `crashing.png` (the 6 crash poses). All transparent, ~1024-scale. | Full set | **Complete.** A lumberjack with beanie, logs and axe. Prepared like Adaibas: `idle.png` has a clean 8 px grid and is sampled every 16 px, and the AI-art move and crash sheets are fixed at 4.67 px. Same pose mapping as Biel. |
| **Jão** | `mainCharacters.jao`: `idle.png`, `moving.png` and `crashing.png`, laid out like Cayo's. All transparent, ~1024-scale. | Full set | **Complete.** A sushi chef on a surfboard. `idle.png` as Cayo's. His moves sheet draws him smaller than the others (to fit the board), so it is sampled every 3.4 px to come out ~54 texels tall like his idle pose. His crash sheet draws him ~1.6× bigger than the moves, so it is sampled at 4.67 px with `artScale: 1.6`, which draws its texels at ~0.86 lp to match the moves on screen. Same pose mapping as Biel. |
| **Prince** | `mainCharacters.prince`: `idle.png`, `moving.png` and `crashing.png`, laid out like Cayo's. All transparent, ~1024-scale. | Full set | **Complete.** A crowned hero in a red speed suit. His chest emblem was a well-known comic hero's logo, so it was repainted in all three sheets as a plain yellow bolt on the suit red (2026-12-10), drawn in whole cells of the sampling grid so the frames show it crisply. Prepared like Cayo; the crown makes him ~57 texels tall, 4 more than the others. Same pose mapping as Biel. |
| **Gaga** | `mainCharacters.gaga`: `idle.png`, `moving.png` and `crashing.png`, laid out like Cayo's. All transparent, ~1024-scale. | Full set | **Complete.** A man in a suit and red tie with glasses, a crutch and a tennis racket. `idle.png` has a clean 8 px grid and is sampled every 16 px with the cells' inner halves on whole art pixels; the moves and crash sheets are fixed at 4.67 px, like Cayo's. In each crash pose the crutch and racket fly off as separate blobs, so each pose box includes its own two (poses 1 and 2's boxes are set by hand: a nearest-pose rule gave them to the neighbour). Same pose mapping as Biel. |
| **Zé Rafael** | `mainCharacters.zerafael` (id `zerafael`: ids are lowercase): `idle.png`, `running.png` (the 8 move poses) and `crashing.png`. All transparent, ~1024-scale. | Full set | **Complete.** Zé, in a black-and-white striped shirt and glasses, is drawn **inside an elevator** in every pose. He is a normal player with the elevator as a picture around him (the creator's choice, 2026-12-10): Zé is sized like the others (~55 texels tall: moves and crash sampled every 2 px, the clean 4 px-grid idle every 8 px) and the elevator is drawn bigger around him (~97 texels tall), in bigger frames (`frameSize` 88 × 102). Each sheet's `feetInset` lowers the frames so Zé's feet, not the elevator's floor, stand on the feet line. The hitbox is the usual 22 × 42 around Zé, so the elevator passes through the pillars.  On the title, lobby and results the elevator is drawn behind the text. His shirt's shield crest looked like a real club's, so in `idle.png` it was repainted as a plain white star (2026-12-10); on the move and crash sheets it is a few source pixels that sampling doesn't keep. Same pose mapping as Biel. |
| **Ballani** | `mainCharacters.ballani`: `idle.png`, `moving.png` and `crashing.png`, laid out like Cayo's. All transparent, ~1024-scale. | Full set | **Complete.** A footballer in a yellow and blue number 2 kit, holding a gold trophy (it flies off in the crash poses, and each crash pose box includes its own). Prepared like Gaga: `idle.png` has a clean 8 px grid and is sampled every 16 px, the moves and crash sheets are fixed at 4.67 px. The source art's kit maker logo, federation crest and the trophy's lettering are 1–3 texels in the game frames. Same pose mapping as Biel. |
| **Xandão** | `mainCharacters.xandao`: `idle.png`, `moving.png` and `crashing.png`, laid out like Cayo's. All transparent, ~1024-scale. | Full set | **Complete.** Long curly hair, a tie-dye shirt under a brown vest, a cross earring and a shoulder bag. Prepared like Gaga. Same pose mapping as Biel. |
| **Joacir** | `mainCharacters.joacir`: `idle.png`, `moving.png` and `crashing.png`, laid out like Cayo's. All transparent, ~1024-scale. | Full set | **Complete.** A man in a navy polo holding a green "BEER" can (it flies off in the crash poses, and each crash pose box includes its own). Prepared like Gaga. Same pose mapping as Biel. |

**Crash poses (every character, `crashing`, 6 frames, same layout for all):**

| Pose | Shows | Used for |
|---|---|---|
| 1 | Scared, arms forward | Spare (possible "near miss" flinch, post-v1.0) |
| 2 | Bracing, eyes shut | Spare |
| 3 | Impact, with a yellow burst | The 80 ms hit-stop (§8.3) |
| 4 | Dizzy, falling back | Death fall, first half |
| 5 | Dizzy, slumping | Death fall, second half |
| 6 | Sitting dazed, stars circling | **Game Over panel**, next to the score |

Crash frames are larger than the move frames (the burst and stars stick out), anchored bottom-centre on the feet line. The hitbox doesn't matter by then.

**Fallback for missing frames:** if a skin is missing an animation, it animates procedurally. The hop is squash-stretch (§8.1), jump/fall is rotation only, and hit is a white flash + a 2 lp shake. Every character in the roster has full art, so this is only a safety net.

Plain nearest-neighbour downscaling of the large art loses the face, so the frames are **native resolution**. The source art is pixel art scaled up (about 4.7 source px per art pixel on the `moves` sheets, 16 on `normal.png`). `tools/make_custom_sprites.mjs` detects each sheet's grid (or uses the `grid` an `assets.json` entry sets, for art without a clean one) and samples one texel per art pixel, so nothing is lost. Move poses go in **64 × 64** frames at 1 texel = 1 lp, so they share the world's pixel size. Crash poses keep their own finer texels, scaled by the grid ratio (`lpPerTexelX/Y` in `assets.json`) to match the moves on screen; a crash sheet that draws the character at another size than the moves sheet (Jão's) sets `artScale` (crash size ÷ moves size) to undo it. The characters are drawn in a second, full-resolution pass (`Stage.hdScene`) with every texel a whole number of device pixels; that pass is clipped at the ground line, so the death fall still goes behind the ground.

### 10.4 Audio
**Done:** `src/audio/sound.js`. Everything (music and SFX) is synthesized live with the Web Audio API, so there are no audio files to license or download. It is all original. The one exception is the creator's own recorded voice clip for the easter egg (§8.6), `assets/sounds/cayo-to-japinha.mp3`, played with `loadClip(name, url)` / `playClip(name)`: fetched at startup, decoded once the audio is unlocked, and played through the SFX bus (so the volume and the sound effects switch apply). **Nothing resembles Flappy Bird's wing flap, "point" ding or "hit/die" sounds.** Preview every sound with `tools/audio-lab.html` (serve the repo over HTTP, e.g. `python -m http.server`).

API: `createSound()` → `unlock()` (call it inside the first tap), `play(name, opts)`, `startMusic()`, `stopMusic()`, `duck(level, seconds)`, `setMusicEnabled()`, `setSfxEnabled()`, `setVolume(0..1)` (the volume setting, on the master gain), `setVoiceActive(on)` (mic live: the music drops to 20 % so voices carry, and the iOS session below), `suspend()` / `resume()`. For `point`, pass `{ streak: floor((score % 25) / 5) }` to get the rising pitch in §8.2.

Mix (checked by rendering offline): music at about −24 dB RMS sits under the SFX (about −20 to −26 dB). The worst case (music + 4 hops/s + crash + fall) peaks at 0.84 with no clipping, behind a limiter on the master bus. The music scheduler only creates notes 120 ms ahead, and it renders about 21× faster than real time.

| Cue | When | Description | Length |
|---|---|---|---|
| `hop` | Every hop | Soft air puff with a tiny rising "boing" (pitch ±4 %) | 80–120 ms |
| `point` | +1 score | 2-note marimba chime, rising pitch per streak (§8.2) | 150 ms |
| `milestone` | 10 / 25 / 50 / 100… | 4-note arpeggio + sparkle | 500 ms |
| `crash` | Collision | Crunchy thud + bonk | 200 ms |
| `fall` | After the crash | Descending slide whistle | 500 ms |
| `appear` | Ready (Appearing anim) | Magic "poof" | 250 ms |
| `ui_tap` | Any button | Short click | 40 ms |
| `new_best` | Game Over with NOVO! | Short fanfare (3 notes) | 600 ms |
| `kiss` | Easter egg kiss (§8.6) | Lip smack, a rising "mwah", two soft chimes | 450 ms |
| **Music** "Céu Aberto" | Title + Playing | Original chiptune in G major at 100 BPM (close to the ~1.7 taps/s hop rhythm), AABA form, 32 bars. Pulse-wave lead with echo, triangle bass, off-beat chord stabs, synthesized drums. The B section lifts with four-on-the-floor kick and 16th hats. Loops seamlessly. Ducks to 30 % on crash and returns over 1 s on Ready. | 76.8 s loop |

Formats: one MP3 voice clip (§8.6); everything else is code. The audio code is about 10 KB of JavaScript. iOS (every iOS browser is WebKit): web audio defaults to the "ambient" audio session, which the ring/silent switch mutes, so `sound.js` sets `navigator.audioSession.type = 'playback'` while any sound is on (`'play-and-record'` while the voice-chat mic is live, `setVoiceActive`) (it then pauses other apps' audio) and `'ambient'` when all sound is off. After the app was in the background, iOS leaves the AudioContext `interrupted`, not `suspended`: `unlock()` runs on every gesture and resumes any context that isn't `running`, and replaces one whose resume was refused.

---

## 11. Technical design

### 11.1 Stack and project layout
- **Three.js** (r16x+), **TypeScript**, **Vite**. Static build hosted on **Netlify**. No backend for solo play. Multiplayer rooms run on a **Cloudflare Worker + Durable Object** (`server/`, §11.8).
- The Three.js agent skills in `.agents/skills/threejs-*` apply here.

```
src/
  main.ts              # boot, resize, rAF loop
  config.ts            # every tuning constant from §4/§6 (single source of truth)
  assets/              # loader reading assets/assets.json → textures + frame tables
  sim/                 # PURE, deterministic, no Three.js, no DOM, no Math.random
    rng.ts             # mulberry32 + hash(seed, i)
    course.ts          # pairAt(seed, i), difficulty(i)
    world.ts           # WorldState, step(state, inputs) → state
    collide.ts
  render/
    stage.ts           # renderer, ortho camera, low-res render target, upscale pass
    sprites.ts         # SpriteMesh (per-sprite UV frame), TileBatch (InstancedMesh)
    player-view.ts, course-view.ts, parallax.ts, particles.ts, hud.ts
  ui/                  # DOM overlay screens (title, settings, game over)
  strings.ts           # every player-facing string, pt-BR (§9.1)
  input.ts             # pointer + keyboard → timestamped press queue
  audio/sound.js       # DONE: synthesized SFX + music "Céu Aberto", ducking, iOS unlock
  save.ts              # localStorage with versioned schema
  fsm.ts               # game state machine
  net/                 # multiplayer: protocol (shared with server/), text filter, WebSocket client, clock sync
  mp/                  # race.ts (one race on this client), session.ts (one room connection)
server/                # Cloudflare Worker + Durable Object "Room"; roomCore.ts holds the pure room rules
```

### 11.2 Game state machine

| State | Sim running? | Input | Enter actions | Exit condition |
|---|---|---|---|---|
| `BOOT` | No | — | Load `assets/assets.json` and textures, set up audio | Loaded → `TITLE` |
| `TITLE` | No (parallax only) | UI buttons, swipe | Show the Title DOM overlay, music on | Play → `READY` |
| `READY` | No gravity; hover bob | Press → start | New seed, reset world, "Appearing" anim, show the tap icon (if onboarding) | Press (buffered if during Appearing) → `PLAYING` + hop |
| `PLAYING` | Yes, 60 Hz | Press → hop | Hide the icon | Collision → `CRASHING`; hidden/blur → `PAUSED` |
| `PAUSED` | No | Tap → countdown | Dim overlay, music paused | Countdown done → `PLAYING` |
| `CRASHING` | Only the player's death fall | Ignored | Hit-stop, shake, SFX, save stats | 600 ms → `GAME_OVER` |
| `GAME_OVER` | No (parallax only) | After 400 ms: press → restart | Update bests, save, show the panel | Press → `READY`; Home → `TITLE` |
| `MP_MENU` | No (parallax only) | UI | Show name/code fields | Joined → `LOBBY`; back → `TITLE` |
| `LOBBY` | No (parallax only) | UI | Show the room | Server `start` → `MP_COUNTDOWN`; leave/kicked/lost → `MP_MENU` |
| `MP_COUNTDOWN` | No; hover bob | Ignored | New world from the room seed (watching only, if not racing) | Shared start time → `MP_RACING` (a racer keeps hovering there until its own staggered start) |
| `MP_RACING` | Yes, driven by the shared clock | Press → hop (while alive); after: switch watched player | — | Results received (after your own death fall, +800 ms when watching) → `PODIUM` |
| `PODIUM` | No (parallax only) | UI | Results chart reveal, then the winner, until VOLTAR À SALA | VOLTAR À SALA → `LOBBY`; server `start` → `MP_COUNTDOWN`; leave/lost → `MP_MENU` |

### 11.3 Scene and entity structure (Three.js)

```
Scene
├─ OrthographicCamera (left 0, right viewW, top 0, bottom viewH; y-down via flipped bounds)
├─ ParallaxGroup
│   ├─ Sky (Mesh, gradient ShaderMaterial or tiled texture)
│   └─ CloudLayer ×3 (SpriteMesh pool, wrap-around)
├─ CourseGroup
│   ├─ PillarTiles (InstancedMesh, ≤ 400 instances, per-instance tile UV via InstancedBufferAttribute)
│   ├─ Saws (SpriteMesh pool ×4)
│   └─ Chains (InstancedMesh)
├─ ParticleGroup (SpriteMesh pool ×64)
├─ Player (SpriteMesh + AnimationController)
├─ Ground (InstancedMesh, scroll via UV offset)
└─ Hud (score digits: SpriteMesh pool ×6, bitmap font atlas)
```
- **SpriteMesh:** a `Mesh(PlaneGeometry(1,1), MeshBasicMaterial({ map, alphaTest: 0.5, transparent: false }))` with its own UV attribute updated for the current frame. The texture is shared per sheet. `alphaTest` avoids transparency sorting. Particles use `transparent: true` for fades.
- **Textures:** `magFilter = minFilter = NearestFilter`, `generateMipmaps = false`. Colour is pass-through (`ColorManagement` off, `NoColorSpace` textures), so the pack's colours render byte-exact through the low-res target.
- **Draw calls:** target < 20 per frame.
- **Render vs sim separation:** views read `WorldState` (previous and current tick) and interpolate positions by `alpha = accumulator / dt`, then round to whole lp.

### 11.4 Object pooling

| Pool | Size | Reuse trigger |
|---|---|---|
| Pillar pair records (sim) | 6 | x + width < −16 → recycle as the next `pairAt(seed, i)` |
| Pillar tile instances | 400 | Rebuilt per pair on activation (`setMatrixAt` + UV attribute) |
| Saws | 4 | With their pair |
| Particles | 64 | Expired → back to the free list. When full, the oldest is reused. |
| Score digits | 6 | Static |

No `new` in `step()` or the render loop after boot. Vectors are preallocated scratch objects.

### 11.5 Save data
- **Where:** `localStorage`, key `ePomba.save`. If storage throws (private mode), fall back to in-memory and the game still works.
- **When:** written on Game Over, on settings changes and on character changes. Never during `PLAYING`.

```json
{
  "version": 1,
  "bestScore": 41,
  "bestByCharacter": { "biel": 34, "bia": 12, "ninjaFrog": 41, "maskDude": 0, "pinkMan": 0, "virtualGuy": 0 },
  "assistBest": 0,
  "selectedCharacter": "biel",
  "playerName": "ANA",
  "settings": { "music": true, "sfx": true, "haptics": true, "reducedMotion": null, "assist": false, "hazardOutline": false, "muted": false, "volume": 10, "lives": 0 },
  "stats": { "runs": 128, "hops": 9312, "zeroRunsInARow": 0 }
}
```
`reducedMotion: null` = follow the OS `prefers-reduced-motion` setting. `lives`: extra lives for solo runs, 0–5 (`MAX_SOLO_LIVES`). Load → validate → migrate by `version` → fill defaults for missing keys.

### 11.6 Resolution, scaling and FPS
- **Logical playfield:** 216 × 384 lp. The view can extend to **viewW ∈ [216, 240]** and **viewH ∈ [384, 520]** to fill the phone's aspect ratio:
  - `scale = max(1, floor(min(deviceW / 216, deviceH / 384)))`, in **device** pixels (CSS px × DPR).
  - `viewW = min(240, floor(deviceW / scale))` and `viewH = min(520, floor(deviceH / scale))`. Any leftover is letterboxed with the sky colour.
  - Extra height: the top 40 % shows sky above the playfield (top pillars extend up), and the bottom 60 % shows extra ground/underground tiles. The playfield is vertically centred within that.
  - Extra width shows more look-ahead on the right, capped at 240, so no device gets a meaningful advantage.
  - Example, iPhone 15 (1179 × 2556): scale 5 → view 235 × 511.
  - Example, Android 1080 × 2400: scale 5 → view 216 × 480.
- **Pipeline:** render the scene into a `WebGLRenderTarget(viewW, viewH)` with NearestFilter, then draw it to the canvas with a fullscreen quad at `viewW·scale × viewH·scale` device pixels. Rotated sprites stay chunky and pixel-consistent.
- `renderer.setPixelRatio(1)`. The canvas backing size is set manually. `antialias: false`.
- **FPS:** sim fixed at 60 Hz (accumulator, max 5 steps per frame to avoid a spiral of death). Render on every `requestAnimationFrame`, interpolated (smooth on 90/120 Hz screens).
- **Performance budget:** 60 fps on iPhone 11 and Galaxy A52. JS heap < 40 MB. Initial download < 2 MB. Title interactive < 2 s on 4G.
- **Safe areas:** `viewport-fit=cover`. The HUD and buttons respect `env(safe-area-inset-*)`.
- **PWA:** `manifest.webmanifest` with `display: standalone`, `orientation: portrait`, icons. Service worker caches all assets for offline play. On iOS this is the only way to hide the browser chrome.
- **Landscape on a phone:** show a "rotate your phone" pixel icon. **Desktop:** the portrait view is centred, with sky letterboxing.

### 11.7 Input handling
- `pointerdown` on the canvas (covers touch, mouse and pen) → `input.press(performance.now())`. `{ passive: false }` + `preventDefault()`.
- `keydown` (`Space`, `ArrowUp`, `KeyW`) with `!e.repeat` → press. `preventDefault()` on Space to stop page scroll.
- DOM UI buttons call `stopPropagation()`, so a button press never hops.
- At the start of each tick, the sim consumes all presses with `timestamp ≤ tickTime` as **one** hop.
- On the first gesture: `audioContext.resume()` (needed on iOS).
- Also: disable the context menu and long-press callout. Gamepad support (button 0) is a nice-to-have.

### 11.8 Multiplayer
These rules have held since the MVP, and multiplayer rooms are built on them:
1. **Deterministic sim:** `sim/` is pure TypeScript and is advanced only by `step(state, pressesThisTick)`. No `Math.random`, `Date.now`, DOM or Three.js inside it. Sliding pairs use a **triangle wave** (not `Math.sin`, whose output can differ between JS engines).
2. **Seeded course:** `seed` is a uint32 per run. `pairAt(seed, i)` uses `hash32(seed, i)` → mulberry32, so any pair can be generated directly. A late joiner can compute pair 57 without replaying 0–56.
3. **Difficulty by pair index, not live score:** everyone gets the same course and the same speed at the same point (§5.2).
4. **Input log:** every run records `{ seed, configVersion, presses: tick[] }`. Replaying it must reproduce the same score (this is a unit test). It also enables ghost replays later.
5. **Net-ready state:** each player's networked state is `{ tick, y, vy, alive, score }` (plus `characterId` and name in the room list), which matches CLAUDE.md.
6. **Assist flag:** races always run with assist and easy start off.

**Rooms (implemented):**
- **Server:** a Cloudflare Worker (`server/src/index.ts`) with one Durable Object per room code (`idFromName(code)`). `POST /rooms` makes a 5-character code from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` and marks it created; `GET /rooms/:code` upgrades to a WebSocket. All rules live in the pure `RoomCore` class (`server/src/roomCore.ts`, unit-tested in `tests/room.test.ts`); room state is in memory and lasts as long as its sockets.
- **Rules:** at most 10 players; joining in any phase (mid-race joiners watch and play the next round); names 1–10 characters (filtered by `src/net/text.ts`, shared with the client); the first player is host and the oldest remaining one takes over; `start` only from the host with everyone ready and ≥ 2 players; kick bans that `clientId` from the room; chat ≤ 80 characters, ≤ 2 per second, last 30 kept and replayed to joiners. Messages are typed JSON (`src/net/protocol.ts`).
- **Race:** on `start` the server picks the seed, `startAt = now + 500 ms + 3 s` (countdown) and the **staggered start**: it shuffles the racers (Fisher-Yates on the room's random) and gives the k-th a start tick of `k × START_STAGGER_TICKS` (45 ticks, 0.75 s), sent as `RaceStart.starts` (also to a mid-race joiner). A racer's course simply runs its start tick behind the race clock: `MpRace.lag` starts there (`myStartTick`, `ownStartLocal`), it reports that `lag` in every state in every mode (sending from the race start, so the 5 s silence rule doesn't fire while it waits), and others are drawn at the x offset `scrollAt(clock − lag) − scrollAt(myTick)`. Death ticks are course ticks, so ranking is unchanged and a later start is no advantage; a silent racer's death is estimated on its own course (clock minus its start tick). Clients estimate the server clock offset from pings (the lowest round trip wins, `src/net/clock.ts`) and step their own world up to `floor((serverNow − startAt) / TICK_MS)`, at most 300 ticks a frame (`src/mp/race.ts`). They send state every 4 ticks (15 Hz, with the score); the server relays it in batches every 66 ms. After death a client spectates with `spectateStep` (course only), `REMOTE_DELAY_TICKS` behind the clock so the course lines up with the watched player. A player is dead on `died`, on disconnect, on reconnecting mid-race, or after 5 s of silence. When nobody is alive the server ranks by death tick (last = 1st, same tick = same place) and sends `results { ranking, mode }` (see "After a race").
- **Joining mid-race:** the `welcome` carries the race (`seed`, `startAt`, racers); the client waits for its first clock sample (≤ 2 s), then watches it from the current tick (catching up 300 ticks a frame). `PlayerInfo.racing` is false for players not in the current race.
- **After a race:** the server sends `results` and puts the room straight back in the `lobby` phase with everyone not ready (phases are only `lobby` and `racing`). Clients show the results until the player taps VOLTAR À SALA, then the lobby, where the host starts the next race as before. `character` and `mode` are accepted in the lobby, never during a race.
- **Modes:** a room starts in Normal (`POST /rooms?mode=` can set the starting mode; the client doesn't use it). The host sends `mode { mode }` in the lobby (never mid-race) and the room info carries it (`RoomInfo.mode`); the next `start` uses it.
- **Vaquinha mode:** The pool starts at the number of racers (`RaceStart.pool`, `RoomInfo.pool` while racing). A player's death sends `died { tick, score, n }`, `n` being their death count in this race (so a repeat isn't counted twice); `state` with `alive: false` alone never kills in Vaquinha. If the pool has a life, the server takes it, adds 1 to that player's `lives` and broadcasts `life { id, name, pool, used, respawn: true }`; otherwise `life { …, respawn: false }` and the player is out. The client freezes its world while waiting and respawns `RESPAWN_TICKS` (3 s) after the death with `respawn(world, INVULN_TICKS)` (`src/sim/world.ts`: same tick, `safeY`, `invulnUntil`). Its `lag` (already its staggered start) grows by the wait, which the server picks: `life` carries `lag`, at least the racer's lag + `RESPAWN_TICKS` and then raised until it is `START_STAGGER_TICKS` clear of the lag of every racer still in the race, flying or waiting to respawn (`RoomCore.respawnLag`; the server keeps each racer's lag from its alive states and the lags it gives out). The client comes back when the race clock reaches the death tick + that lag (at once, with the lag that gives, if the answer came late). It reports the lag in every state (also while waiting, so the 5 s silence rule doesn't fire). Others draw it at the same x offset as above (the course scroll is a pure function of the tick). Watching a player further back on the course (any mode: one who set off later, or respawned) rebuilds the spectate world and fast-forwards. The race ends when everyone is out; ranking (`rankVaquinha`): score, then fewer lives used, then later elimination; places by score only. `RankEntry.lives` carries the lives used.
- **Team rooms (TIME X TIME):** a room kind fixed at creation: `POST /rooms?teams=1` stores `teams: true` next to the mode, and `RoomInfo.teams` carries it. Every `PlayerInfo` then has a `team` (`'red' | 'blue'`): a joiner goes to the smaller team (red on a tie), and in the lobby `team { team }` switches yourself, `team { team, id }` (host only) moves player `id`. `start` also needs a player on each team (any split, 10 players at most). Racers keep their team for the race. The results add `teams: { red, blue }`, each team's points (the sum of its racers' scores, players who left included), and every `RankEntry` has its `team`; the higher total wins, equal totals are a tie (`teamWinner`). Vaquinha: one pool per team, the number of its racers (`RaceStart.pools`, `RoomInfo.pools` while racing); a death takes a life from the racer's own team pool, and `life` adds `team`, its `pool` being that team's. A team whose pool is empty loses its players one by one while the other team keeps respawning; the race still ends when everyone is out.
- **Voice chat:** WebRTC audio (`src/net/voice.ts`), a full mesh between the room's players, signalled through the room socket: `rtc` `{ to, data }` is relayed to that one player as `{ from, data }` (an offer/answer SDP or an ICE candidate, ≤ 16,000 characters, ≤ 300 per 10 s per player). `mic { on }` sets `PlayerInfo.mic` (cleared on rejoin). Two players connect once either has the mic on and stay connected until one leaves. The lower player number offers with one `sendrecv` audio transceiver, so there's no glare and no renegotiation: the mic goes in and out with `replaceTrack`. Muting **stops** the mic track, so the system mic indicator goes off. The first unmute calls `getUserMedia` (echo cancellation, noise suppression, auto gain) from the tap; the browser asks for permission, and on first use the phone also asks for the browser app's OS permission. Denied → "PERMITA O MICROFONE NAS CONFIGURAÇÕES"; no mic or no WebRTC → "MICROFONE INDISPONÍVEL". The mic turns off when the page is hidden. Voices play through hidden `<audio>` elements, follow the master mute (not the music/SFX toggles), and are resumed on every tap for iOS autoplay. While the mic is live, iOS uses the `play-and-record` audio session (§10.4); it is set in the tap *before* `getUserMedia`, because iOS refuses capture in the `playback` session. A request that fails for a reason other than permission is retried once with plain `{ audio: true }`; with `?debug` the error name shows after "MICROFONE INDISPONÍVEL". **STUN only** (`stun.l.google.com`), no TURN relay: two players both behind strict carrier NAT (common on 4G/5G) can't hear each other; Wi-Fi usually works. A TURN entry in `VOICE_ICE` would fix it.
- **Client URL:** `VITE_MP_URL` (`.env.development`: `http://localhost:8787` from `npm run server:dev`; `.env.production`: the deployed workers.dev URL). The service worker only caches same-origin GETs, so the room server is never cached.
---

## 12. Accessibility

| Feature | Spec | Default |
|---|---|---|
| Colourblind-safe hazards | Every lethal object is identified by **shape and solidity**, not colour: everything solid kills and nothing else exists. Saws are identified by silhouette and spin. No information is colour-only (NOVO! also uses a tag shape, and milestones also use confetti). | Always |
| Hazard outlines | Optional 1 lp white outline + 1 lp black outline around every pillar, saw and the ground (a shader on the tile batch). Helps low vision and low-contrast screens. | Off |
| Reduced motion | Turns off screen shake, the white flash and hit-stop. Parallax runs at 50 %, the logo bob and the tap-icon pulse stop, and confetti becomes a static sparkle. | Follows `prefers-reduced-motion` |
| No flashing | No effect flashes more than 3 times per second (WCAG 2.3.1), even with reduced motion off. | Always |
| Audio toggles | Separate Music and SFX toggles, plus the master mute on Title. Audio pauses when the app is hidden. The game is fully playable muted: every sound has a visual equivalent. | On |
| Haptics toggle | Android only. | On |
| **Assist mode** | Scroll speed × 0.8, gap +16 lp, `GAP_DELTA_MAX` −20 %, difficulty caps reached 2× later. Scores go to a separate "assist best" with a turtle icon. | Off |
| One-switch friendly | The whole game is one press. Any key in the list, any tap or any switch-access device mapped to Space works. | Always |
| Readable UI | Bitmap text at ≥ 2× (≥ 16 lp tall), high contrast with a shadow. No reading is needed to play. | Always |
| Touch targets | ≥ 44 × 44 CSS px. | Always |

---

## 13. Scope and milestones

### MVP: "it's fun with one character" (solo)
Goal: the core loop feels good on a real phone. One character, no polish beyond the basics.

- [x] Scaffold Vite + TypeScript + Three.js. Add `npm run dev/build/preview` and record the commands in CLAUDE.md.
- [x] `config.ts` with every constant from §4 and §6.
- [x] Asset loader: read `assets/assets.json` (entry paths are relative to `assets/`), load textures with NearestFilter, build frame tables (animation / grid / frames).
- [x] Stage: ortho camera, low-res render target, integer upscale, resize handling (§11.6).
- [x] `rng.ts`: mulberry32 + `hash32(seed, i)`, with a unit test for determinism.
- [x] `world.ts`: fixed-step loop (accumulator), player physics (gravity, hop, terminal velocity, ceiling clamp).
- [x] `input.ts`: pointer + keyboard press queue, one hop per tick, `preventDefault`.
- [x] Player view: Ninja Frog SpriteMesh with idle/jump/fall/doubleJump/hit and rotation from vy.
- [x] `course.ts`: `pairAt(seed, i)` with the gap, centre bounds, Δ rule and onboarding pairs 0–2.
- [x] Pillar rendering: grass-dirt skin via an InstancedMesh tile batch, top-pillar cap flipped.
- [x] Scrolling ground (terrain tiles) + collision with the ground.
- [x] `strings.ts` (pt-BR, §9.1), `<html lang="pt-BR">`, bitmap-text renderer with glyph lookup.
- [x] Accented glyph strip (Á À Â Ã É Ê Í Ó Ô Õ Ú Ç), indexed in `assets.json` as `roles.fontAccents`.
- [x] AABB collision player vs pillars with the hitbox shrink.
- [x] Scoring on the trailing edge + bitmap-font score HUD.
- [x] FSM: READY → PLAYING → CRASHING → GAME_OVER → READY.
- [x] Minimal Game Over: score, best, tap to restart (400 ms lockout).
- [x] `save.ts`: best score in localStorage.
- [x] Difficulty curve from §6.1 (no special pairs yet).
- [x] Sky background (the creator's sky picture, `background.sky`, moving slowly with the world).
- [x] Input-log replay test: same seed + presses → same score.
- [ ] Deploy to Netlify as `ehpomba-jamamigames` (`netlify.toml` is ready). Playtest on an iPhone and an Android phone.

### v1.0: "complete, polished, shareable"
- [x] **Characters:** Mask Dude, Pink Man, Virtual Guy wired up through `roles.playerSkins`. (Later removed: the roster is Bia and Biel only, §10.3.)
- [ ] Every pt-BR string from §9.1 on screen (done) and checked on a real phone (to do).
- [x] **Biel** (all source art received): extract the `moves` and `crashing` poses as game frames (64 × 64 native moves, native crash; first done as 32 × 32) and add the strips to `assets.json`. Done automatically by `npm run sprites` (`tools/make_custom_sprites.mjs`); hand touch-up is optional.
- [x] **Bia** (all source art received): cut the white background out of the JPEGs (flood fill from outside), then the same steps as Biel (same tool). Since redrawn as transparent PNGs (2026-12-11).
- [x] Procedural animation fallback for skins with missing frames.
- [x] Title screen with character carousel (Previous/Next, swipe), Play, best, settings, mute.
- [x] Per-character best + NOVO! badge logic.
- [x] Ready screen: Appearing animation, tap icon, buffered first press.
- [x] Saw-lip pairs (from score 15) with circle collision and gap compensation.
- [x] Sliding pairs (from score 25) with triangle wave and chain visuals.
- [x] Never two special pairs in a row; Δ + amplitude budget.
- [x] Headless fairness bot: 10,000 seeds to score 200 (`npm run test:fairness`; there is no CI yet).
- [x] Pillar skins by score band (`roles.pillarSkins` in `assets.json`).
- [x] Parallax sky: the creator's picture (sun and clouds included) moves at 0.08 × the world's speed (§10.2).
- [x] Juice: squash/stretch, dust puffs, score pop, hit-stop, shake, flash, death fall, confetti milestones.
- [x] Audio engine, SFX set and music loop (`src/audio/sound.js`, §10.4).
- [x] Wire the audio into the game: unlock on the first tap, the cues from §8, ducking, settings toggles, suspend when hidden.
- [x] Settings modal: music, SFX, haptics, reduced motion, assist, hazard outlines.
- [x] Reduced-motion and hazard-outline implementations.
- [x] Assist mode + separate assist best.
- [x] Auto-pause on hidden/blur with 3-2-1 resume.
- [x] Safe-area insets, rotate-phone screen, desktop letterbox.
- [x] PWA manifest + service worker (offline), app icons.
- [x] Save schema v1 with migration + in-memory fallback.
- [ ] Performance pass: < 20 draw calls (done: 5–10 measured), no per-frame allocation in the sim (done; the render path still creates small option objects), 60 fps on the target devices (to measure).
- [x] Credits line ("Arte: Pixel Adventure por Pixel Frog") on the Settings panel.

### Nice-to-haves (post-v1.0)
- [x] **Multiplayer rooms** (§11.8): Cloudflare Worker + Durable Object, room codes, lobby (names, characters, ready, kick, chat), shared seed + synced 3 s countdown, staggered random start (0.75 s apart, 2026-12-11), 15 Hz state, others in colour with their names, names bar, watching a living player after death, joining mid-race, results bar chart with the winner's celebration, play-again vote (everyone, or the voters after 10 s). (Deploy the Worker and playtest on real phones: to do.)
- [ ] Ghost of your own best run (from the input log).
- [ ] Daily seed: everyone plays the same course today. A local "today best".
- [ ] Share card: render the Game Over panel to a PNG and use the Web Share API ("Fiz 41 pontos com a Bia no EH POMBA!").
- [ ] Extra hazard: swinging spiked ball between pairs (`traps.spikedBall`), with a fairness budget.
- [ ] Night / sunset sky variants by score band.
- [ ] Per-character hop sound and trail particle colour (still cosmetic).
- [ ] Gamepad support.

---

## 14. Risks and open questions

### Risks

| Risk | Why it matters | Mitigation |
|---|---|---|
| **Looks like Flappy Bird** | Grass-capped vertical columns in pairs echo green pipes. | Pillars are built from varied pack tiles (dirt, brick, stone, gold) with irregular grass overhangs and no cylindrical rim. The characters are people doing double-jumps, not birds flapping wings. The palette, sounds, name, font and UI are all different. No striped ground, no medal screen, no "Get Ready" banner. |
| **Name implies a bird** | "EH POMBA!" ("it's a dove!") with no dove could confuse players, or push the art toward a bird look-alike. | Keep the name as an in-joke (decided: no dove anywhere in the game). Do **not** add a bird as the player. |
| **Accented text** | The pack's bitmap font has no accented letters, but pt-BR needs É, Ç, Ã, Ú and others. | **Resolved:** a matching accent strip was drawn (§9.1). The remaining risk is the thin tilde (Ã, Õ), which is limited to 2 rows. Check that it reads clearly at 2× on a phone. |
| **Custom character quality** | Bia and Biel are 1024 px art with backgrounds. Downscaled, they'll clash with the 32 px pack. | Resolved: native-resolution 64 × 64 frames (§10.3). |
| **Mobile-web input latency / gestures** | iOS Safari double-tap zoom, scrolling and the audio unlock can wreck the feel. | `touch-action: none`, `preventDefault`, `pointerdown` (not `click`), audio resumed on the first gesture. Test on a real device in MVP. |
| **Three.js is overkill for 2D** | More setup than Canvas 2D, and transparency sorting pitfalls. | Ortho camera, `alphaTest` sprites, a low-res render target. The pipeline is small and fixed once built. |
| **Too hard too early** | Genre players quit if they die before the first point. | Onboarding pairs, the 2.5 s empty start, the comeback rule after 3 zero-score runs, assist mode. |
| **Boring at the plateau** | Score 80+ has no new content. | That's intended (endless skill test). Skins rotate, and milestones keep firing every 100. |
| **Asset licence** | There's no licence file in the repo. | Check the Pixel Adventure licence on its download page and add credits. |
| **Determinism drift** | Float or engine differences would break future multiplayer and replays. | Pure sim, no `Math.sin`/`Math.random`, a replay unit test in CI. |

### Resolved questions (decided by the creator, 2026-12-09)
1. **No dove** anywhere in the game: not on the logo or in the background. The name stays as it is.
2. **Bia and Biel sprites are made as part of v1.0** (see the v1.0 checklist); now 64 × 64 native frames.
3. **The whole game is in Portuguese (pt-BR)** (§9.1).
4. **The pack heroes keep their pack names:** Mask Dude, Ninja Frog, Pink Man, Virtual Guy.
5. **The title is "EH POMBA!"** (it replaces the working title "Minha Pomba", and then "É POMBA!", changed by the creator on 2026-12-09).

### Open questions
- None right now.

### Playtest first (in this order)
1. **Hop feel on a real phone:** gravity, impulse and terminal velocity only, no obstacles. Is 1.5–2 taps/s comfortable?
2. **Gap 112 / speed 72:** do new players score ≥ 3 on their first or second run?
3. **Time to score 10:** target a median of 3–5 runs for a new player.
4. **Restart loop:** is death → playing ≤ 1.5 s, and does the 400 ms lockout feel right?
5. **Plateau difficulty (score 80 settings):** can a skilled player sustain it for over 2 minutes?
6. **Bia/Biel readability** at 64 × 64 against the sky and pillars.

---

## 15. Assumptions

Decisions made on the creator's behalf. Change any of them in this document before implementation.

1. **Orientation:** portrait (confirmed by the creator). The landscape mock-up is used only for look and feel.
2. **Multiplayer:** solo ships first. The architecture is multiplayer-ready from the MVP: seeded deterministic sim, input logs, difficulty by pair index (confirmed by the creator). Live rooms are now implemented (§11.8).
3. **Characters:** cosmetic only, with identical physics and hitbox (confirmed by the creator).
4. **Unlocks:** every character is free from the start (confirmed by the creator). No other unlockables, achievements or currency.
5. **Platform** = mobile web (PWA) on iOS Safari and Android Chrome, not native apps, per CLAUDE.md and Netlify hosting.
6. **Roster** = Bia, Biel, Adaibas, Marquinho, Cayo, Jão and Prince (changed by the creator, 2026-12-09 and 2026-12-10; it was Bia, Biel + the 4 Pixel Adventure heroes, then Bia and Biel only). Bia is the default.
7. **The action is a double-jump hop** (the pack's `doubleJump` animation + dust puff), not wing flapping. This keeps the identity away from birds.
8. **Logical resolution** is 216 × 384 lp, extendable to 240 × 520 for aspect ratio, with integer scaling via a low-res render target.
9. **All tuning numbers** in §4 and §6 are starting values, to be confirmed by playtesting.
10. **Obstacles** are earth/brick/stone/gold pillars from `terrain.terrain`, plus saw-lip and sliding variants from v1.0. Fruits, collectibles, boxes, enemies and lives from the mock-up and pack are **excluded**.
11. **The HUD is the score only.** No pause button: the game auto-pauses on app switch. The mock-up's hints, banner, hearts, fruit counter and menu icon are removed.
12. **One life by default;** touching any pillar, saw or the ground ends the run. Solo runs can have 0 to 5 extra lives (the creator's request, 2026-12-12; such runs set no record). Touching the top of the screen does not kill (a soft clamp).
13. **Session length "0 s to forever"** = endless with a difficulty plateau at score 80. No time limit.
14. **Clouds and the sky gradient** were provided by the creator as one sky picture (2026-12-10, §10.2).
15. **Audio** is original and synthesized in code, including the music "Céu Aberto" (the creator asked for it to be made).
16. **Save data** is `localStorage` only. No accounts, no cloud sync, no online leaderboard.
17. **Tech stack:** Three.js + TypeScript + Vite, built as a static site and deployed to Netlify.
18. **UI language:** pt-BR only (confirmed by the creator). Text uses the pack bitmap font plus a custom accented glyph strip. There is no language switch.
19. **Haptics** on Android only (the iOS web has no vibration API).
20. **Assist-mode scores** are tracked separately so they never devalue the normal best.
21. **Title** = "EH POMBA!" (changed by the creator on 2026-12-09 from "É POMBA!"). There is no dove in the game (confirmed by the creator).
22. **Pack heroes keep their pack names** (confirmed by the creator). Bia and Biel sprites are a v1.0 deliverable (confirmed by the creator); since 2026-12-09 they are 64 × 64 and the only characters.
23. **Netlify site:** `ehpomba-jamamigames` (confirmed by the creator).

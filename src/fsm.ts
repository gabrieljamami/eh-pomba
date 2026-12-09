/**
 * Game state machine (GDD §9, §11.2): TITLE ⇄ SETTINGS → READY → PLAYING ⇄ PAUSED → CRASHING →
 * GAME_OVER → READY / TITLE. Owns the fixed 60 Hz sim loop, the input log, audio cues, juice
 * and save writes. The sim itself (src/sim) stays pure; everything here is presentation.
 */
import type { Assets, CharacterDef, Frame } from './assets/loader';
import type { Sound } from './audio/sound';
import {
  APPEAR_MS, CONFIG_VERSION, CRASH_MS, DEATH_FREEZE_MS, GAMEOVER_LOCK_MS, GROUND_Y, HITBOX_H, HITBOX_W, HOVER_AMP,
  HOVER_PERIOD, isMilestone, PLAYER_START_Y, PLAYER_X, SHAKE_AMP, SHAKE_MS, TICK_MS, ZERO_RUNS_FOR_HELP,
} from './config';
import type { Input } from './input';
import { BitmapFont } from './render/font';
import type { Draw2D } from './render/sprites';
import type { Layout, Stage } from './render/stage';
import {
  BackgroundView, CourseView, fullscreenRect, Hud, L, loadCharacterArt, Particles, PlayerView,
  BODY_DY, FEET_DY, texelPx, type CharacterArt, type ViewCtx,
} from './render/views';
import type { SaveStore } from './save';
import type { InputLog } from './sim/replay';
import { createAutopilot } from './sim/bot';
import { randomSeed } from './sim/rng';
import { collides, createWorld, step, type WorldState } from './sim/world';
import { Ui, type SettingKey } from './ui/ui';

export type State = 'title' | 'settings' | 'ready' | 'playing' | 'paused' | 'crashing' | 'gameover';

const MAX_STEPS = 5;

export interface RunResult {
  score: number;
  newOverall: boolean;
  newChar: boolean;
}

export class Game {
  state: State = 'title';
  private stateMs = 0;
  private world: WorldState;
  private acc = 0;
  private tickTime = 0;
  private lastNow = 0;
  private log: InputLog | null = null;
  lastLog: InputLog | null = null;

  // views
  private bg: BackgroundView;
  private course: CourseView;
  private player = new PlayerView();
  private particles: Particles;
  private hud: Hud;
  private font: BitmapFont;
  private ui: Ui;
  private arts = new Map<string, CharacterArt>();
  private appear: ReturnType<Assets['frames']>;
  private titleGrass: ReturnType<Assets['tile']>[];

  // presentation state
  private cosmeticScroll = 0;
  private appearMs = Infinity;
  private bufferedPress = false;
  private showTap = false;
  private tapFadeMs = Infinity;
  private shakeMs = Infinity;
  private flashMs = Infinity;
  private fallPlayed = false;
  private countdownMs = -1;
  private charIndex = 0;
  private swipeX: number | null = null;
  private landscape = false;
  private hiddenAt = 0;
  readonly debug: boolean;
  private autopilot: ((s: WorldState) => boolean) | null = null;
  private fps = 60;
  private result: RunResult = { score: 0, newOverall: false, newChar: false };

  constructor(
    private stage: Stage,
    private draw: Draw2D,
    private drawHd: Draw2D,
    private assets: Assets,
    private input: Input,
    private sound: Sound,
    private save: SaveStore,
  ) {
    const params = new URLSearchParams(location.search);
    this.debug = params.has('debug');
    if (this.debug && params.has('auto')) this.autopilot = createAutopilot();
    this.font = new BitmapFont(assets);
    this.bg = new BackgroundView(assets);
    this.course = new CourseView(assets);
    this.particles = new Particles(assets);
    this.hud = new Hud(this.font);
    this.appear = assets.frames(assets.roles.playerSpawn);
    const g = assets.roles.pillarSkins.grass.bottomCap;
    this.titleGrass = [assets.tile(assets.roles.obstacleTileset, g[0][0], g[0][1]), assets.tile(assets.roles.obstacleTileset, 7, 0), assets.tile(assets.roles.obstacleTileset, g[1][0], g[1][1])];
    for (const def of assets.roles.characters) this.arts.set(def.id, loadCharacterArt(assets, def));

    const chars = assets.roles.characters;
    this.charIndex = Math.max(0, chars.findIndex((c) => c.id === save.data.selectedCharacter));
    this.player.setCharacter(this.art);
    this.world = createWorld({ seed: 1, assist: false, easyStart: false });

    this.ui = new Ui(document.body, assets, this.font, {
      play: () => this.toReady(),
      prev: () => this.selectCharacter(-1),
      next: () => this.selectCharacter(1),
      openSettings: () => this.openSettings(),
      closeSettings: () => this.closeSettings(),
      toggleMute: () => this.toggleMute(),
      toggleSetting: (k) => this.toggleSetting(k),
      restart: () => this.toReady(),
      home: () => this.toTitle(),
      resume: () => this.startCountdown(),
      uiTap: () => this.sound.play('ui_tap'),
    });
    stage.onResize((l) => this.onLayout(l));
    this.applyAudioSettings();
    this.installLifecycle();
    this.toTitle();
  }

  // -------------------------------------------------------------------------
  // Derived settings
  // -------------------------------------------------------------------------

  get character(): CharacterDef {
    return this.assets.roles.characters[this.charIndex];
  }

  private get art(): CharacterArt {
    return this.arts.get(this.character.id)!;
  }

  get reducedMotion(): boolean {
    const s = this.save.data.settings.reducedMotion;
    return s ?? matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  private get assist(): boolean {
    return this.save.data.settings.assist;
  }

  private viewCtx(): ViewCtx {
    const l = this.stage.layout;
    return {
      viewW: l.viewW, viewH: l.viewH, topExtra: l.topExtra,
      reducedMotion: this.reducedMotion, hazardOutline: this.save.data.settings.hazardOutline,
    };
  }

  private onLayout(l: Layout): void {
    this.ui.setLayout(l);
    this.landscape = matchMedia('(pointer: coarse)').matches && window.innerWidth > window.innerHeight;
    this.ui.showRotate(this.landscape);
    if (this.landscape && this.state === 'playing') this.toPaused();
    // Rebuild the visible screen for the new size.
    if (this.state === 'title') this.showTitleUi();
    else if (this.state === 'settings') this.showSettingsUi();
    else if (this.state === 'gameover') this.showGameOverUi();
    else if (this.state === 'paused') this.ui.showPaused(this.countdownMs >= 0 ? Math.ceil(this.countdownMs / 1000) : null);
  }

  private set(state: State): void {
    this.state = state;
    this.stateMs = 0;
    document.documentElement.dataset.state = state;
  }

  // -------------------------------------------------------------------------
  // Transitions
  // -------------------------------------------------------------------------

  toTitle(): void {
    this.set('title');
    this.ui.hideGameOver();
    this.ui.hidePaused();
    this.ui.hideSettings();
    this.ui.showTap(false);
    this.player.hidden = false;
    this.player.setCharacter(this.art);
    this.player.setMode('idle');
    this.particles.clear();
    this.world = createWorld({ seed: 1, assist: false, easyStart: false });
    this.sound.duck(1, 1);
    this.showTitleUi();
  }

  private showTitleUi(): void {
    const d = this.save.data;
    this.ui.showTitle({
      name: this.character.name,
      charBest: this.save.charBest(this.character.id),
      overallBest: this.assist ? d.assistBest : d.bestScore,
      assist: this.assist,
      muted: d.settings.muted,
    });
  }

  private selectCharacter(dir: number): void {
    const n = this.assets.roles.characters.length;
    this.charIndex = (this.charIndex + dir + n) % n;
    this.save.data.selectedCharacter = this.character.id;
    this.save.write();
    this.player.setCharacter(this.art);
    this.player.setMode('idle');
    this.showTitleUi();
  }

  private openSettings(): void {
    this.set('settings');
    this.showSettingsUi();
  }

  private showSettingsUi(): void {
    const s = this.save.data.settings;
    this.ui.showSettings({
      music: s.music, sfx: s.sfx, haptics: s.haptics, showHaptics: 'vibrate' in navigator,
      reducedMotion: this.reducedMotion, assist: s.assist, hazardOutline: s.hazardOutline,
    });
  }

  private closeSettings(): void {
    this.ui.hideSettings();
    this.set('title');
    this.showTitleUi();
  }

  private toggleSetting(k: SettingKey): void {
    const s = this.save.data.settings;
    if (k === 'reducedMotion') s.reducedMotion = !this.reducedMotion;
    else s[k] = !s[k];
    this.save.write();
    this.applyAudioSettings();
    this.showSettingsUi();
  }

  private toggleMute(): void {
    const s = this.save.data.settings;
    s.muted = !s.muted;
    this.save.write();
    this.applyAudioSettings();
    this.showTitleUi();
  }

  private applyAudioSettings(): void {
    const s = this.save.data.settings;
    document.documentElement.classList.toggle('reduced', this.reducedMotion);
    if (!this.sound.context) return; // audio settings are applied again on unlock
    this.sound.setMusicEnabled(s.music && !s.muted);
    this.sound.setSfxEnabled(s.sfx && !s.muted);
  }

  /** Called on the first user gesture (audio unlock, iOS needs a gesture). */
  unlockAudio(): void {
    this.sound.unlock();
    this.applyAudioSettings();
    if (!this.sound.musicPlaying) this.sound.startMusic();
  }

  toReady(): void {
    this.set('ready');
    this.ui.hideTitle();
    this.ui.hideGameOver();
    this.ui.hidePaused();
    this.ui.hideSettings();
    const st = this.save.data.stats;
    const easyStart = st.zeroRunsInARow >= ZERO_RUNS_FOR_HELP;
    this.world = createWorld({ seed: randomSeed(), assist: this.assist, easyStart });
    this.player.hidden = true;
    this.player.setCharacter(this.art);
    this.player.setMode('idle');
    this.particles.clear();
    this.appearMs = 0;
    this.bufferedPress = false;
    this.showTap = st.runs < 3 || easyStart;
    this.tapFadeMs = Infinity;
    this.fallPlayed = false;
    this.input.clear();
    this.sound.play('appear');
    this.sound.duck(1, 1);
  }

  private startRun(now: number): void {
    this.set('playing');
    this.log = { seed: this.world.cfg.seed, assist: this.world.cfg.assist, easyStart: this.world.cfg.easyStart, configVersion: CONFIG_VERSION, presses: [] };
    this.player.setMode('fly');
    this.tapFadeMs = 0;
    this.acc = 0;
    this.tickTime = now;
    this.input.clear();
    // The first press starts the run and hops on that same tick.
    this.tick(true);
  }

  private toPaused(): void {
    if (this.state !== 'playing') return;
    this.set('paused');
    this.countdownMs = -1;
    this.ui.showPaused(null);
  }

  private startCountdown(): void {
    if (this.state !== 'paused' || this.landscape) return;
    this.countdownMs = 3000;
    this.sound.resume();
    this.ui.showPaused(3);
  }

  private crash(): void {
    this.set('crashing');
    const w = this.world;
    this.player.die(w.y, this.reducedMotion);
    this.sound.play('crash');
    this.sound.duck(0.3);
    if (this.save.data.settings.haptics && 'vibrate' in navigator) navigator.vibrate(40);
    if (!this.reducedMotion) {
      this.shakeMs = 0;
      this.flashMs = 0;
    }
    this.lastLog = this.log;
    this.saveRun();
  }

  private saveRun(): void {
    const d = this.save.data;
    const score = this.world.score;
    const id = this.character.id;
    let newOverall = false;
    let newChar = false;
    if (this.world.cfg.assist) {
      if (score > d.assistBest) {
        d.assistBest = score;
        newOverall = score > 0;
      }
    } else {
      if (score > d.bestScore) {
        d.bestScore = score;
        newOverall = score > 0;
      }
      if (score > (d.bestByCharacter[id] ?? 0)) {
        d.bestByCharacter[id] = score;
        newChar = score > 0;
      }
    }
    d.stats.runs++;
    d.stats.hops += this.world.hops;
    d.stats.zeroRunsInARow = score === 0 ? d.stats.zeroRunsInARow + 1 : 0;
    this.save.write();
    this.result = { score, newOverall, newChar };
  }

  private toGameOver(): void {
    this.set('gameover');
    this.showGameOverUi();
    if (this.result.newOverall || this.result.newChar) this.sound.play('new_best');
  }

  private showGameOverUi(): void {
    const d = this.save.data;
    const assist = this.world.cfg.assist;
    this.ui.showGameOver({
      score: this.result.score,
      best: assist ? d.assistBest : d.bestScore,
      charBest: this.save.charBest(this.character.id),
      newOverall: this.result.newOverall,
      newChar: this.result.newChar,
      assist,
      dazed: this.dazedPose(),
    });
  }

  /** The Game Over pose at 1×, each texel a whole number of device pixels. */
  private dazedPose(): { frame: Frame; wLp: number; hLp: number } {
    const scale = this.stage.layout.scale;
    const z = this.art.dazed;
    return {
      frame: z.frame,
      wLp: (z.frame.w * texelPx(z.kx, scale, 1)) / scale,
      hLp: (z.frame.h * texelPx(z.ky, scale, 1)) / scale,
    };
  }

  // -------------------------------------------------------------------------
  // Lifecycle: auto-pause, swipe, first gesture
  // -------------------------------------------------------------------------

  private installLifecycle(): void {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.hiddenAt = performance.now();
        this.toPaused();
        this.sound.suspend();
      } else if (this.state !== 'paused') {
        this.sound.resume();
      }
    });
    window.addEventListener('blur', () => this.toPaused());
    const canvas = this.stage.canvas;
    canvas.addEventListener('pointerdown', (e) => {
      if (this.state === 'title') this.swipeX = e.clientX;
    });
    window.addEventListener('pointerup', (e) => {
      if (this.state !== 'title' || this.swipeX === null) return;
      const dx = e.clientX - this.swipeX;
      this.swipeX = null;
      if (Math.abs(dx) > 40) {
        this.sound.play('ui_tap');
        this.selectCharacter(dx < 0 ? 1 : -1);
      }
    });
    const unlock = () => this.unlockAudio();
    for (const ev of ['pointerdown', 'touchend', 'click', 'keydown']) {
      window.addEventListener(ev, unlock, { capture: true, passive: true });
    }
  }

  // -------------------------------------------------------------------------
  // Frame loop
  // -------------------------------------------------------------------------

  /** One fixed sim tick while playing. */
  private tick(hop: boolean): void {
    const w = this.world;
    const prevScore = w.score;
    step(w, hop);
    if (hop) {
      this.log?.presses.push(w.tick);
      this.player.hop();
      this.particles.puff(PLAYER_X, w.y + FEET_DY - 2);
      this.sound.play('hop');
    }
    if (w.score !== prevScore) {
      this.hud.pop();
      this.sound.play('point', { streak: Math.floor((w.score % 25) / 5) });
      if (isMilestone(w.score)) {
        this.sound.play('milestone');
        this.hud.gold();
        const l = this.stage.layout;
        this.particles.confettiBurst(l.viewW / 2, -l.topExtra + 40, this.reducedMotion);
      }
    }
    if (!w.alive) this.crash();
  }

  frame(now: number): void {
    const dt = Math.min(100, this.lastNow ? now - this.lastNow : 16.7);
    this.lastNow = now;
    this.fps += (1000 / Math.max(1, dt) - this.fps) * 0.05;
    this.stateMs += dt;
    const anyPress = this.state !== 'playing' ? this.input.consumeUpTo(now) : false;
    let alpha = 1;
    let frozen = false;

    switch (this.state) {
      case 'title':
      case 'settings':
        this.cosmeticScroll += (72 / 1000) * dt * (this.reducedMotion ? 0.5 : 1);
        if (!this.reducedMotion) this.ui.bobLogo(Math.round(Math.sin((now / 1000) * Math.PI) * 2));
        break;
      case 'ready':
        this.cosmeticScroll += (72 / 1000) * dt;
        this.appearMs += dt;
        if (this.appearMs >= APPEAR_MS) this.player.hidden = false;
        if (anyPress) {
          if (this.appearMs < APPEAR_MS) this.bufferedPress = true;
          else this.startRun(now);
        } else if (this.bufferedPress && this.appearMs >= APPEAR_MS) {
          this.startRun(now);
        }
        break;
      case 'playing': {
        this.acc += dt;
        let steps = 0;
        while (this.acc >= TICK_MS && this.state === 'playing') {
          this.tickTime += TICK_MS;
          const pressed = this.input.consumeUpTo(this.tickTime);
          this.tick(this.autopilot ? this.autopilot(this.world) : pressed);
          this.acc -= TICK_MS;
          if (++steps >= MAX_STEPS) {
            this.acc = 0;
            this.tickTime = now;
            break;
          }
        }
        alpha = this.state === 'playing' ? this.acc / TICK_MS : 1;
        break;
      }
      case 'paused':
        if (anyPress && this.countdownMs < 0) {
          this.sound.play('ui_tap');
          this.startCountdown();
        } else if (this.countdownMs >= 0) {
          const before = Math.ceil(this.countdownMs / 1000);
          this.countdownMs -= dt;
          const after = Math.ceil(this.countdownMs / 1000);
          if (this.countdownMs <= 0) {
            this.countdownMs = -1;
            this.ui.hidePaused();
            this.set('playing');
            this.acc = 0;
            this.tickTime = now;
            this.input.clear();
          } else if (after !== before) {
            this.ui.showPaused(after);
            this.sound.play('ui_tap');
          }
        }
        break;
      case 'crashing': {
        const freeze = this.reducedMotion ? 0 : DEATH_FREEZE_MS;
        frozen = this.stateMs < freeze;
        if (!frozen && !this.fallPlayed) {
          this.fallPlayed = true;
          this.sound.play('fall');
        }
        if (this.stateMs >= CRASH_MS) this.toGameOver();
        break;
      }
      case 'gameover':
        if (anyPress && this.stateMs >= GAMEOVER_LOCK_MS) this.toReady();
        break;
    }

    this.player.update(dt, frozen);
    if (!frozen) this.particles.update(dt);
    this.hud.update(dt);
    this.tapFadeMs += dt;
    this.shakeMs += dt;
    this.flashMs += dt;
    this.render(now, dt, alpha, frozen);
  }

  private render(now: number, dt: number, alpha: number, frozen: boolean): void {
    const d = this.draw;
    const v = this.viewCtx();
    const w = this.world;
    const inRun = this.state === 'playing' || this.state === 'paused' || this.state === 'crashing' || this.state === 'gameover' || this.state === 'ready';

    // Screen shake: 6 lp decaying over 250 ms, random direction, whole lp.
    if (this.shakeMs < SHAKE_MS) {
      const amp = SHAKE_AMP * Math.exp((-this.shakeMs / SHAKE_MS) * 4);
      const a = Math.random() * Math.PI * 2;
      this.stage.setShake(Math.round(Math.cos(a) * amp), Math.round(Math.sin(a) * amp));
    } else this.stage.setShake(0, 0);

    d.begin();
    this.drawHd.begin();
    const cp = { draw: this.drawHd, scale: this.stage.layout.scale };
    const scroll = (inRun ? w.prevScroll + (w.scroll - w.prevScroll) * alpha : 0) + this.cosmeticScroll;
    this.bg.draw(d, v, dt, scroll);
    if (inRun) this.course.draw(d, v, w, alpha, dt, frozen || this.state === 'gameover' || this.state === 'paused');

    if (this.state === 'title' || this.state === 'settings') {
      // Carousel: the selected character at 2× on a small grass platform.
      const cx = Math.round(v.viewW / 2);
      const cy = 140; // feet on the platform at 186; the name sits below it at 222
      this.player.draw(cp, cx, cy, 0, { zoom: 2, layer: L.player });
      const top = cy + FEET_DY * 2;
      for (let k = 0; k < 3; k++) d.spriteTL(L.ground, this.titleGrass[k], cx - 48 + k * 32, top, { scale: 2 });
    } else if (this.state === 'ready') {
      const bob = this.reducedMotion ? 0 : Math.round(Math.sin((now / 1000 / HOVER_PERIOD) * Math.PI * 2) * HOVER_AMP);
      if (this.appearMs < APPEAR_MS) {
        const k = Math.min(this.appear.length - 1, Math.floor(this.appearMs / 50));
        d.sprite(L.player, this.appear[k], PLAYER_X, PLAYER_START_Y + BODY_DY);
      }
      this.player.draw(cp, PLAYER_X, PLAYER_START_Y + bob, 0);
    } else {
      const y = this.state === 'playing' || this.state === 'paused' ? w.prevY + (w.y - w.prevY) * alpha : w.y;
      this.player.draw(cp, PLAYER_X, y, w.vy);
    }
    this.particles.draw(d);

    // HUD: the score is the only element while playing (shown as "0" on Ready).
    if (this.state === 'ready' || this.state === 'playing' || this.state === 'paused' || this.state === 'crashing') {
      this.hud.draw(d, v, w.score, this.ui.safeTopLp(), this.reducedMotion);
    }
    // Death flash: 15 % white, fading over 100 ms.
    if (this.flashMs < 100) fullscreenRect(d, v, 0xffffff, 0.15 * (1 - this.flashMs / 100));

    if (this.debug) this.drawDebug(d);
    d.end();
    this.drawHd.end();
    this.stage.render(GROUND_Y);

    // Tap icon (Ready, onboarding): pulses 1 ↔ 1.15 every 0.6 s, fades in 150 ms on the first tap.
    const tapVisible = this.showTap && (this.state === 'ready' || (this.state === 'playing' && this.tapFadeMs < 150));
    if (tapVisible) {
      const pulse = this.reducedMotion ? 1 : 1 + 0.075 * (1 - Math.cos((now / 600) * Math.PI * 2));
      const a = this.state === 'playing' ? 1 - this.tapFadeMs / 150 : 1;
      this.ui.showTap(true, PLAYER_X, PLAYER_START_Y + FEET_DY + 10, pulse, a);
    } else this.ui.showTap(false);

    if (this.debug) {
      this.ui.setDebug(`${this.state}  fps ${this.fps.toFixed(0)}  draws ${this.draw.drawCalls + this.drawHd.drawCalls + 1}\nseed ${w.cfg.seed}  tick ${w.tick}  score ${w.score}  y ${w.y.toFixed(1)}`);
    }
  }

  private drawDebug(d: Draw2D): void {
    const w = this.world;
    const box = (x: number, y: number, bw: number, bh: number, c: number) => {
      d.rect(L.overlay, x, y, bw, 1, c, 0.8);
      d.rect(L.overlay, x, y + bh - 1, bw, 1, c, 0.8);
      d.rect(L.overlay, x, y, 1, bh, c, 0.8);
      d.rect(L.overlay, x + bw - 1, y, 1, bh, c, 0.8);
    };
    if (this.state !== 'playing' && this.state !== 'crashing') return;
    const hit = collides(w, w.y) !== 'none';
    box(PLAYER_X - HITBOX_W / 2, w.y - HITBOX_H / 2, HITBOX_W, HITBOX_H, hit ? 0xff0000 : 0x00ff00);
  }

  /** Dev/testing hook. */
  debugInfo(): Record<string, unknown> {
    return { state: this.state, score: this.world.score, tick: this.world.tick, alive: this.world.alive, y: this.world.y, character: this.character.id, draws: this.draw.drawCalls + this.drawHd.drawCalls + 1, hiddenAt: this.hiddenAt };
  }
}

/**
 * Game state machine (GDD §9, §11.2): TITLE ⇄ SETTINGS → READY → PLAYING ⇄ PAUSED → CRASHING →
 * GAME_OVER → READY / TITLE. Multiplayer: TITLE → MP_MENU → LOBBY → MP_COUNTDOWN → MP_RACING →
 * PODIUM (results + play-again vote) → MP_COUNTDOWN → … Owns the fixed 60 Hz sim loop, the input log, audio cues, juice and save
 * writes. The sim itself (src/sim) stays pure; everything here is presentation.
 */
import type { Assets, CharacterDef, Frame } from './assets/loader';
import type { Sound } from './audio/sound';
import {
  APPEAR_MS, CONFIG_VERSION, CRASH_MS, DEATH_FREEZE_MS, GAMEOVER_LOCK_MS, GROUND_Y, HITBOX_H, HITBOX_W, HOVER_AMP,
  HOVER_PERIOD, INVULN_TICKS, isMilestone, PLAYER_START_Y, PLAYER_X, RESPAWN_TICKS, SHAKE_AMP, SHAKE_MS, TICK_MS, ZERO_RUNS_FOR_HELP,
} from './config';
import type { Input } from './input';
import { BitmapFont } from './render/font';
import type { Draw2D } from './render/sprites';
import type { Layout, Stage } from './render/stage';
import {
  BackgroundView, CourseView, fullscreenRect, Hud, L, loadCharacterArt, NamesBar, Particles, PlayerView, rgb, TEAM_COLOR,
  BODY_DY, DOVE_FLAP_MS, FEET_DY, texelPx, type CharacterArt, type ViewCtx,
} from './render/views';
import { KissView, KISS_PARTNER, KISS_RUNNER, KISS_SCORE, KISS_VOICE } from './render/kiss';
import { MAX_SOLO_LIVES, VOLUME_STEPS, type SaveStore } from './save';
import type { InputLog } from './sim/replay';
import { createAutopilot } from './sim/bot';
import { randomSeed } from './sim/rng';
import { collides, createWorld, respawn, step, type WorldState } from './sim/world';
import { TITLE_DOVE_SCALE, TITLE_DOVE_Y, Ui, type SettingKey } from './ui/ui';
import { MpRace, REMOTE_DELAY_TICKS } from './mp/race';
import { MpSession, type SessionEvent } from './mp/session';
import type { CloseReason } from './net/client';
import { COUNTDOWN_MS, teamWinner, type Mode, type PlayerInfo, type RankEntry, type Results, type Team, type TeamCounts } from './net/protocol';
import { cleanCode, cleanName, isCode } from './net/text';
import { pt } from './strings';
import { LOBBY_CHAR_FEET, MpUi, RESULTS_CHAR_FEET, type LobbyData, type ResultsData, type RevealState } from './ui/mp';

export type State =
  | 'title' | 'settings' | 'charSelect' | 'ready' | 'playing' | 'paused' | 'crashing' | 'gameover'
  | 'mpMenu' | 'lobby' | 'mpCountdown' | 'mpRacing' | 'podium' | 'kissScene';

/** Multiplayer: send the own state every this many ticks (~15 Hz). */
const STATE_EVERY_TICKS = 4;
/** How long "JÁ!" shows after the countdown. */
const GO_MS = 700;
/** Results: the first chart row shows after this, then one row a second from the last place up. */
const REVEAL_START_MS = 500;
const REVEAL_STEP_MS = 1000;
/** Results: how long the confetti falls over the winner (the results then stay until VOLTAR À SALA). */
const CELEBRATE_MS = 3000;
/** Results: confetti over the winner this often while celebrating. */
const CONFETTI_EVERY_MS = 600;
/** When watching, the results wait this long after the race ends so the last death is seen. */
const RESULTS_AFTER_WATCH_MS = 800;
/** Room players who join mid-race: "NAME ENTROU" shows this long. */
const JOIN_TOAST_MS = 2500;
/** Where the lobby's messages (mic denied, no mic, no WhatsApp) show, lp from the play top. */
const MIC_TOAST_Y = 150;
/** The kiss scene: the confetti bursts at this height (lp from the play top), over the heart. */
const KISS_CONFETTI_Y = GROUND_Y - 80;
/** WhatsApp invite: how long the page waits to be left for WhatsApp before saying it wasn't found. */
const WHATSAPP_WAIT_MS = 1500;

const MAX_STEPS = 5;

/** A phone or tablet (iPadOS says it is a Mac, but has touch): WhatsApp is an app there. */
function isPhone(): boolean {
  const ua = navigator.userAgent;
  return /Android|iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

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
  /** The logo's pair of doves (2 frames, wings out of phase): flapping on the title screen. */
  private dove: ReturnType<Assets['frames']>;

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
  /**
   * The settings panel open over another screen (a solo run, the room menu, the lobby, a race):
   * the state stays as it was. From the title it is the 'settings' state instead.
   */
  private settingsOver = false;
  private hiddenAt = 0;
  /** Voice chat: a mic change (permission prompt) is in progress. */
  private micBusy = false;
  readonly debug: boolean;
  private autopilot: ((s: WorldState) => boolean) | null = null;
  private fps = 60;
  private result: RunResult = { score: 0, newOverall: false, newChar: false };
  /** Solo run: the extra lives it started with (the setting at READY) and those left. */
  private runLives = 0;
  private livesLeft = 0;
  /** Solo run: a life was lost, so CRASHING ends in a respawn rather than GAME OVER. */
  private soloRespawn = false;

  // multiplayer
  private mpUi: MpUi;
  private names: NamesBar;
  private session: MpSession | null = null;
  private race: MpRace | null = null;
  /**
   * Other racers' views; `flying`: set off (staggered start), so flying rather than hovering;
   * `bodyTick`: dead, the course tick it lies at (it stays there while the course moves on).
   */
  private remoteViews = new Map<string, { view: PlayerView; hops: number; flying: boolean; bodyTick: number | null }>();
  private menuError: string | null = null;
  private menuBusy = false;
  private menuCode = '';
  /** The room menu creates team rooms (opened from TIME X TIME). */
  private menuTeams = false;
  private lastSentTick = -1;
  private countdownShown = 0;
  /** Staggered start: the own player has set off (its "JÁ!" was shown). */
  private ownGo = false;
  private goMs = Infinity;
  private deadMs = 0;
  private pendingResults: Results | null = null;
  /** Time since the results arrived during the race. */
  private resultsMs = 0;
  /** Results screen: the results shown, the winners' views and the reveal so far. */
  private results: Results = { ranking: [], mode: 'normal' };
  private winnerViews: PlayerView[] = [];
  private reveal: RevealState = { rows: 0, winner: false };
  private confettiMs = 0;
  /** Room player ids seen so far, to announce players joining mid-race. */
  private knownIds = new Set<string>();

  // easter egg (GDD §8.6)
  private kiss: KissView | null = null;
  /** Where the kiss scene goes when it ends (the game over panel, or the race results). */
  private kissNext: (() => void) | null = null;
  /** The kiss scene stopped the music, so leaving it starts the music again. */
  private kissStoppedMusic = false;
  /** The kiss scene's message, one line each (who made it, pt.kiss). */
  private kissMessage: readonly string[] = [];
  /** KISS_SCORE; `?debug&kiss=N` plays it at N points (`?debug&kiss`: at 1) to try it out. */
  private kissAt = KISS_SCORE;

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
    this.dove = assets.frames(assets.roles.dove);
    const g = assets.roles.pillarSkins.grass.bottomCap;
    this.titleGrass = [assets.tile(assets.roles.obstacleTileset, g[0][0], g[0][1]), assets.tile(assets.roles.obstacleTileset, 7, 0), assets.tile(assets.roles.obstacleTileset, g[1][0], g[1][1])];
    for (const def of assets.roles.characters) this.arts.set(def.id, loadCharacterArt(assets, def));
    const runner = this.arts.get(KISS_RUNNER);
    // The partner is an NPC (Japinha): not in the carousel, so not in `arts`.
    const npc = assets.roles.npcs?.find((n) => n.id === KISS_PARTNER);
    const partner = npc && loadCharacterArt(assets, npc);
    if (runner && partner) {
      this.kiss = new KissView(runner, partner, pt.kiss.balloon);
      sound.loadClip('cayo', KISS_VOICE);
    }
    if (this.debug && params.has('kiss')) this.kissAt = Math.max(1, Number(params.get('kiss')) || 1);

    const chars = assets.roles.characters;
    this.charIndex = Math.max(0, chars.findIndex((c) => c.id === save.data.selectedCharacter));
    this.player.setCharacter(this.art);
    this.world = createWorld({ seed: 1, assist: false, easyStart: false });

    this.ui = new Ui(document.body, assets, this.font, {
      singlePlayer: () => this.toCharSelect(),
      play: () => this.toReady(),
      prev: () => this.selectCharacter(-1),
      next: () => this.selectCharacter(1),
      lives: (dir) => this.stepLives(dir),
      openSettings: () => this.openSettings(),
      closeSettings: () => this.closeSettings(),
      toggleMute: () => this.toggleMute(),
      toggleSetting: (k) => this.toggleSetting(k),
      stepVolume: (delta) => {
        const s = this.save.data.settings;
        s.volume = Math.max(0, Math.min(VOLUME_STEPS, s.volume + delta));
        this.save.write();
        this.applyAudioSettings();
        this.showSettingsUi();
      },
      restart: () => this.toReady(),
      home: () => this.toTitle(),
      resume: () => this.startCountdown(),
      multiplayer: () => this.toMpMenu(null, false),
      teams: () => this.toMpMenu(null, true),
      uiTap: () => this.sound.play('ui_tap'),
    });
    this.names = new NamesBar(this.font);
    this.mpUi = new MpUi(this.ui, this.font, {
      back: () => this.toTitle(),
      create: (name) => this.createRoom(name),
      join: (name, code) => this.joinRoom(name, code),
      leave: () => this.leaveRoom(),
      prev: () => this.selectCharacter(-1),
      next: () => this.selectCharacter(1),
      toggleReady: () => this.session?.setReady(!(this.session.me?.ready ?? false)),
      start: () => this.session?.start(),
      kick: (id) => this.session?.kick(id),
      chat: (text) => this.session?.sendChat(text),
      share: () => this.shareRoom(),
      whatsapp: () => this.whatsappRoom(),
      toRoom: () => this.toLobby(),
      watchPrev: () => this.watch(-1),
      watchNext: () => this.watch(1),
      toggleMic: () => this.toggleMic(),
      setMode: (mode) => this.session?.setMode(mode),
      setTeam: (team, id) => this.session?.setTeam(team, id),
      settings: () => this.openSettings(),
    });
    stage.onResize((l) => this.onLayout(l));
    this.applyAudioSettings();
    this.installLifecycle();
    this.toTitle();
    // A shared room link (?sala=CODE) opens the room menu with the code filled in.
    const code = cleanCode(params.get('sala') ?? '');
    if (isCode(code)) {
      this.menuCode = code;
      this.toMpMenu(null, false);
    }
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
    else if (this.state === 'charSelect') this.showCharSelectUi();
    else if (this.state === 'settings') this.showSettingsUi();
    else if (this.state === 'gameover') this.showGameOverUi();
    else if (this.state === 'paused') this.ui.showPaused(this.countdownMs >= 0 ? Math.ceil(this.countdownMs / 1000) : null);
    else if (this.state === 'mpMenu') this.showMpMenuUi();
    else if (this.state === 'lobby' && this.session) this.mpUi.showLobby(this.lobbyData());
    else if (this.state === 'podium') this.showPodiumUi();
    if (this.settingsOver) this.showSettingsUi();
  }

  private set(state: State): void {
    // A new screen closes the settings panel opened over the last one (e.g. the race starts).
    if (this.settingsOver) {
      this.settingsOver = false;
      this.ui.hideSettings();
    }
    this.state = state;
    this.stateMs = 0;
    document.documentElement.dataset.state = state;
    // Leaving the kiss scene (at its end, or any other way: the room closed) drops it and
    // brings back the music it stopped.
    if (state !== 'kissScene') {
      this.kissNext = null;
      this.kiss?.stop();
      if (this.kissStoppedMusic) {
        this.kissStoppedMusic = false;
        this.sound.startMusic();
      }
    }
  }

  /**
   * Easter egg (GDD §8.6): the kiss scene plays before `next` (the game over panel or the race
   * results) when there is a `message`, that is, when someone made kissAt points.
   */
  private kissOr(message: readonly string[] | null, next: () => void): void {
    if (!this.kiss || !message) {
      next();
      return;
    }
    this.set('kissScene');
    this.kissNext = next;
    this.kissMessage = message;
    this.mpUi.hideAll();
    this.particles.clear();
    this.kiss.start();
    // The music stops for the scene (Cayo's voice), and starts again when it ends.
    if (this.sound.musicPlaying) {
      this.sound.stopMusic(0.3);
      this.kissStoppedMusic = true;
    }
    this.sound.play('milestone');
  }

  /** The kiss scene, every frame: the kiss's sound and confetti, then on to `kissNext`. */
  private frameKiss(dt: number): void {
    const kiss = this.kiss!;
    const ev = kiss.update(dt);
    if (ev.includes('balloon')) this.sound.play('ui_tap');
    if (ev.includes('voice')) this.sound.playClip('cayo');
    if (ev.includes('kiss')) {
      this.sound.play('kiss');
      this.particles.confettiBurst(this.stage.layout.viewW / 2, KISS_CONFETTI_Y, this.reducedMotion);
    }
    if (kiss.active) return;
    const next = this.kissNext;
    this.kissNext = null;
    next?.();
  }

  /**
   * A race's kiss message, the same for everyone in the room (racers and spectators): when any
   * player made kissAt points (team rooms: any team's total), naming who; null when nobody did.
   */
  private raceKissMessage(r: Results): readonly string[] | null {
    const n = KISS_SCORE;
    if (r.teams) {
      const teams = (['red', 'blue'] as const).filter((t) => r.teams![t] >= this.kissAt);
      if (!teams.length) return null;
      return teams.length === 1 ? pt.kiss.team(pt.teams[teams[0]], n) : pt.kiss.all(n);
    }
    const who = r.ranking.filter((e) => e.score >= this.kissAt);
    if (!who.length) return null;
    return who.length === 1 ? pt.kiss.player(who[0].name, n) : pt.kiss.all(n);
  }

  // -------------------------------------------------------------------------
  // Transitions
  // -------------------------------------------------------------------------

  toTitle(): void {
    this.set('title');
    this.mpUi.hideAll();
    this.ui.hideCharSelect();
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
      overallBest: this.assist ? d.assistBest : d.bestScore,
      assist: this.assist,
      muted: d.settings.muted,
    });
  }

  /** UM JOGADOR: the solo character pick. */
  private toCharSelect(): void {
    this.set('charSelect');
    this.ui.hideTitle();
    this.player.hidden = false;
    this.player.setCharacter(this.art);
    this.player.setMode('idle');
    this.showCharSelectUi();
  }

  private showCharSelectUi(): void {
    this.ui.showCharSelect({
      name: this.character.name,
      charBest: this.save.charBest(this.character.id),
      assist: this.assist,
      lives: this.save.data.settings.lives,
    });
  }

  /** Character pick: one extra life fewer or more for the solo runs (0..MAX_SOLO_LIVES). */
  private stepLives(dir: number): void {
    const s = this.save.data.settings;
    s.lives = Math.max(0, Math.min(MAX_SOLO_LIVES, s.lives + dir));
    this.save.write();
    if (this.state === 'charSelect') this.showCharSelectUi();
  }

  private selectCharacter(dir: number): void {
    const n = this.assets.roles.characters.length;
    this.charIndex = (this.charIndex + dir + n) % n;
    this.save.data.selectedCharacter = this.character.id;
    this.save.write();
    this.player.setCharacter(this.art);
    this.player.setMode('idle');
    if (this.state === 'lobby') {
      this.session?.setCharacter(this.character.id);
      if (this.session) this.mpUi.updateLobby(this.lobbyData());
    } else if (this.state === 'charSelect') this.showCharSelectUi();
  }

  /** From the title, the settings screen; elsewhere the panel over the screen (a solo run pauses first). */
  private openSettings(): void {
    if (this.state === 'title') this.set('settings');
    else {
      this.toPaused();
      // A resume countdown under the panel would start the run with the panel still open.
      if (this.state === 'paused' && this.countdownMs >= 0) {
        this.countdownMs = -1;
        this.ui.showPaused(null);
      }
      this.settingsOver = true;
    }
    this.showSettingsUi();
  }

  private showSettingsUi(): void {
    const s = this.save.data.settings;
    this.ui.showSettings({
      music: s.music, sfx: s.sfx, haptics: s.haptics, showHaptics: 'vibrate' in navigator, showAssist: !this.session,
      reducedMotion: this.reducedMotion, assist: s.assist, hazardOutline: s.hazardOutline, volume: s.volume,
    });
  }

  /** Back to the title, or (over another screen) back to that screen: a paused run waits for a tap. */
  private closeSettings(): void {
    this.ui.hideSettings();
    if (this.settingsOver) {
      this.settingsOver = false;
      return;
    }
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
    this.sound.setVolume(s.volume / VOLUME_STEPS);
    this.session?.setVoiceMuted(s.muted);
  }

  /** Called on the first user gesture (audio unlock, iOS needs a gesture). */
  unlockAudio(): void {
    this.sound.unlock();
    this.session?.voice?.resumePlayback();
    this.applyAudioSettings();
    if (!this.sound.musicPlaying) this.sound.startMusic();
  }

  toReady(): void {
    this.set('ready');
    this.ui.hideTitle();
    this.ui.hideCharSelect();
    this.ui.hideGameOver();
    this.ui.hidePaused();
    this.ui.hideSettings();
    const st = this.save.data.stats;
    const easyStart = st.zeroRunsInARow >= ZERO_RUNS_FOR_HELP;
    this.world = createWorld({ seed: randomSeed(), assist: this.assist, easyStart });
    this.runLives = this.livesLeft = this.save.data.settings.lives;
    this.soloRespawn = false;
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
    this.log = { seed: this.world.cfg.seed, assist: this.world.cfg.assist, easyStart: this.world.cfg.easyStart, configVersion: CONFIG_VERSION, presses: [], respawns: [] };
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
    this.crashFx();
    this.lastLog = this.log;
    this.saveRun();
  }

  /**
   * Solo extra lives: a crash with a life left. The crash plays as usual, then 3, 2, 1 and the
   * player comes back where it died, blinking (invulnerable), as in Vaquinha (GDD §9).
   */
  private loseLife(): void {
    this.livesLeft--;
    this.soloRespawn = true;
    this.set('crashing');
    this.crashFx();
    this.mpUi.bumpPool();
  }

  /** Solo extra lives: back on the course at the death tick, and the run goes on. */
  private soloRespawnNow(now: number): void {
    const w = this.world;
    this.soloRespawn = false;
    this.log?.respawns?.push(w.tick);
    respawn(w, INVULN_TICKS);
    this.respawnFx();
    this.fallPlayed = false;
    this.set('playing');
    this.acc = 0;
    this.tickTime = now;
    this.input.clear();
  }

  /** The death juice: animation, sound, haptics, shake and flash. */
  private crashFx(): void {
    const w = this.world;
    this.player.die(w.y, this.reducedMotion);
    this.sound.play('crash');
    this.sound.duck(0.3);
    if (this.save.data.settings.haptics && 'vibrate' in navigator) navigator.vibrate(40);
    if (!this.reducedMotion) {
      this.shakeMs = 0;
      this.flashMs = 0;
    }
  }

  private saveRun(): void {
    const d = this.save.data;
    const score = this.world.score;
    const id = this.character.id;
    let newOverall = false;
    let newChar = false;
    if (this.runLives > 0) {
      // Extra lives: no record (GDD §7).
    } else if (this.world.cfg.assist) {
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
      lives: this.runLives > 0,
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
  // Multiplayer (GDD §11.8): room menu, lobby, countdown, race, podium
  // -------------------------------------------------------------------------

  /** `teams`: CRIAR SALA makes a team room (TIME X TIME); joining by code goes to any room. */
  private toMpMenu(error: string | null = null, teams = this.menuTeams): void {
    this.menuTeams = teams;
    this.set('mpMenu');
    this.ui.hideTitle();
    this.ui.hideSettings();
    this.mpUi.hideAll();
    this.menuError = error;
    this.menuBusy = false;
    this.player.hidden = false;
    this.player.setMode('idle');
    this.world = createWorld({ seed: 1, assist: false, easyStart: false });
    this.showMpMenuUi();
  }

  private showMpMenuUi(): void {
    this.mpUi.showMenu({ name: this.save.data.playerName, code: this.menuCode, busy: this.menuBusy, error: this.menuError, teams: this.menuTeams });
  }

  private setMenuStatus(busy: boolean, error: string | null): void {
    this.menuBusy = busy;
    this.menuError = error;
    if (this.state === 'mpMenu') this.mpUi.setMenuStatus(busy, error);
  }

  /** Validates and saves the name; null (with a message) when empty. */
  private takeName(raw: string): string | null {
    const name = cleanName(raw);
    if (!name) {
      this.setMenuStatus(false, pt.errNeedName);
      return null;
    }
    this.save.data.playerName = name;
    this.save.write();
    return name;
  }

  private createRoom(rawName: string): void {
    const name = this.takeName(rawName);
    if (!name || this.menuBusy) return;
    this.setMenuStatus(true, null);
    MpSession.create(name, this.character.id, this.menuTeams).then(
      (s) => this.attach(s),
      () => this.setMenuStatus(false, pt.errors.CREATE),
    );
  }

  private joinRoom(rawName: string, rawCode: string): void {
    const name = this.takeName(rawName);
    if (!name || this.menuBusy) return;
    const code = cleanCode(rawCode);
    if (!isCode(code)) {
      this.setMenuStatus(false, pt.errNeedCode);
      return;
    }
    this.menuCode = code;
    this.setMenuStatus(true, null);
    this.attach(MpSession.join(code, name, this.character.id));
  }

  private attach(s: MpSession): void {
    this.session?.leave();
    this.session = s;
    s.onEvent = (e) => {
      if (this.session === s) this.onMpEvent(e);
    };
    s.setVoiceMuted(this.save.data.settings.muted);
    this.sound.setVoiceActive(false);
  }

  /** Voice chat: mutes or unmutes your mic (the first unmute asks for permission). */
  private toggleMic(): void {
    const s = this.session;
    if (!s || this.micBusy) return;
    this.micBusy = true;
    const on = !s.micOn;
    // iOS refuses capture in the "playback" audio session: switch to "play-and-record" first,
    // in the tap, before asking for the mic (afterMic sets it back if that fails).
    if (on) this.sound.setVoiceActive(true);
    s.setMic(on).then((r) => {
      this.micBusy = false;
      if (this.session !== s) return;
      if (r === 'denied' || r === 'unsupported') {
        const msg = r === 'denied' ? pt.micDenied : pt.micUnavailable;
        this.mpUi.toast(this.debug ? `${msg} (${s.micError})` : msg, MIC_TOAST_Y, this.debug ? 8000 : 3500);
      }
      this.afterMic();
    });
  }

  /** After the mic changed: the iOS audio session and the mic button on screen. */
  private afterMic(): void {
    const on = this.session?.micOn ?? false;
    this.sound.setVoiceActive(on);
    if (this.state === 'lobby') this.mpUi.updateLobby(this.lobbyData());
    else if (this.state === 'podium') this.mpUi.updateResults(this.resultsData());
  }

  private leaveRoom(): void {
    this.session?.leave();
    this.session = null;
    this.sound.setVoiceActive(false);
    this.race = null;
    this.toMpMenu();
  }

  private onMpEvent(e: SessionEvent): void {
    const s = this.session!;
    switch (e.type) {
      case 'welcome':
        this.menuCode = s.code;
        this.knownIds = new Set(s.room?.players.map((p) => p.id) ?? []);
        // Mid-race the session delivers the race as a 'start' once its clock is synced (the
        // menu shows CONECTANDO... until then). A reconnect on the results screen stays there.
        if (s.room?.phase !== 'racing' && this.state !== 'podium' && this.state !== 'kissScene') this.toLobby();
        break;
      case 'room':
        if (this.state === 'lobby') this.mpUi.updateLobby(this.lobbyData());
        else if (this.state === 'podium') this.mpUi.updateResults(this.resultsData());
        if (this.race && s.room) this.race.setRoom(s.room.players);
        this.announceJoins();
        break;
      case 'chat':
        if (this.state === 'lobby') this.mpUi.updateLobby(this.lobbyData());
        break;
      case 'start':
        this.toMpCountdown(e.seed, e.startAtLocal, e.racers, e.mode, e.pool, e.teams, e.pools, e.starts);
        break;
      case 'life':
        this.onLife(e.id, e.name, e.pool, e.used, e.respawn, e.team, e.lag);
        break;
      case 'states':
        this.race?.addStates(e.list);
        break;
      case 'results':
        this.pendingResults = e.results;
        this.resultsMs = 0;
        // Not in a race (e.g. still connecting): show them now.
        if (this.state !== 'mpRacing' && this.state !== 'mpCountdown') this.toPodium();
        break;
      case 'mic':
        this.afterMic();
        break;
      case 'closed':
        this.session = null;
        this.sound.setVoiceActive(false);
        this.race = null;
        this.toMpMenu(pt.errors[e.reason as CloseReason]);
        break;
    }
  }

  private lobbyData(): LobbyData {
    const s = this.session!;
    const chars = this.assets.roles.characters;
    return {
      code: s.code,
      myId: s.myId,
      players: s.room?.players ?? [],
      isHost: s.isHost,
      canStart: s.canStart,
      ready: s.me?.ready ?? false,
      chat: s.chat,
      characterName: (id) => chars.find((c) => c.id === id)?.name ?? id.toUpperCase(),
      myCharacter: this.character.id,
      micOn: s.micOn,
      mode: s.mode,
      teams: s.teams,
      teamsFilled: s.teamsFilled,
    };
  }

  private toLobby(): void {
    if (!this.session) return this.toMpMenu();
    this.set('lobby');
    this.race = null;
    this.mpUi.hideAll();
    this.player.hidden = false;
    this.player.setCharacter(this.art);
    this.player.setMode('idle');
    this.particles.clear();
    this.world = createWorld({ seed: 1, assist: false, easyStart: false });
    this.sound.duck(1, 1);
    this.mpUi.showLobby(this.lobbyData());
    // Keep the server's character in step with the carousel (it may have changed in the menu).
    if (this.session.me && this.session.me.characterId !== this.character.id) this.session.setCharacter(this.character.id);
  }

  /** The invite message with the room's ?sala= link, or null outside a room. */
  private inviteText(): string | null {
    const code = this.session?.code;
    if (!code) return null;
    return pt.inviteText(code, `${location.origin}${location.pathname}?sala=${code}`);
  }

  /**
   * The share sheet. The link goes inside the text, as one item: WhatsApp's iOS share
   * extension can drop a share that has both text and a separate url.
   */
  private shareRoom(): void {
    const text = this.inviteText();
    if (!text) return;
    if (navigator.share) {
      navigator.share({ text }).catch(() => {});
    } else {
      navigator.clipboard?.writeText(text).then(() => this.mpUi.showCopied(), () => {});
    }
  }

  /**
   * WhatsApp with the invite typed in. On a phone, the app's own `whatsapp://` link switches
   * straight to it (a wa.me link in a new tab only got there when WhatsApp was already open: the
   * browser showed wa.me's page instead). The page stays loaded behind it, so the room stays open.
   * If nothing took the link (no WhatsApp), a message says so. On a computer, wa.me in a new tab
   * (WhatsApp Desktop or WhatsApp Web).
   */
  private whatsappRoom(): void {
    const text = this.inviteText();
    if (!text) return;
    const msg = encodeURIComponent(text);
    if (!isPhone()) {
      window.open(`https://wa.me/?text=${msg}`, '_blank', 'noopener');
      return;
    }
    let left = false;
    const onHide = () => {
      if (document.hidden) left = true;
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onHide);
    location.href = `whatsapp://send?text=${msg}`;
    setTimeout(() => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
      if (!left && !document.hidden && this.state === 'lobby') this.mpUi.toast(pt.noWhatsapp, MIC_TOAST_Y, 3500);
    }, WHATSAPP_WAIT_MS);
  }

  private toMpCountdown(
    seed: number, startAtLocal: number, racers: PlayerInfo[], mode: Mode, pool: number, teams: boolean, pools: TeamCounts | null,
    starts: Record<string, number> = {},
  ): void {
    const s = this.session!;
    this.race = new MpRace(seed, startAtLocal, racers, s.myId, mode, pool, teams, pools, starts);
    this.world = this.race.world;
    this.remoteViews.clear();
    for (const r of racers) {
      if (r.id === s.myId) continue;
      const view = new PlayerView();
      view.setCharacter(this.arts.get(r.characterId) ?? this.art);
      view.setMode('idle');
      this.remoteViews.set(r.id, { view, hops: 0, flying: false, bodyTick: null });
    }
    if (s.room) this.race.setRoom(s.room.players);
    this.knownIds = new Set(s.room?.players.map((p) => p.id) ?? []);
    this.set('mpCountdown');
    this.mpUi.hideAll();
    this.player.hidden = this.race.spectator;
    this.player.setCharacter(this.art);
    this.player.setMode('idle');
    this.particles.clear();
    this.input.clear();
    this.lastSentTick = -1;
    this.countdownShown = 0;
    this.ownGo = this.race.spectator;
    this.hudScore = 0;
    this.goMs = Infinity;
    this.deadMs = 0;
    this.pendingResults = null;
    this.resultsMs = 0;
    this.sound.play('appear');
    this.sound.duck(1, 1);
  }

  /**
   * The race clock starts for everyone at once; racers set off one after another (staggered
   * start), so a racer counts down to its own start ("SUA VEZ EM n", see ownCountdown), which
   * runs on into mpRacing. A spectator counts 3 → 1 to the race start.
   */
  private frameCountdown(now: number): void {
    const race = this.race!;
    const remaining = race.startAtLocal - now;
    if (!race.spectator) this.ownCountdown(now);
    if (remaining > 0) {
      if (race.spectator) {
        const n = Math.min(COUNTDOWN_MS / 1000, Math.ceil(remaining / 1000));
        if (n !== this.countdownShown) {
          this.countdownShown = n;
          this.mpUi.showCountdown(String(n));
          this.sound.play('ui_tap');
        }
      }
      return;
    }
    this.set('mpRacing');
    if (!race.spectator) return;
    this.input.clear();
    // Joined mid-race: no "JÁ!".
    if (remaining < -GO_MS) return;
    this.goMs = 0;
    this.mpUi.showCountdown(pt.go);
    this.sound.play('hop');
  }

  /**
   * Staggered start, racers: "SUA VEZ EM n" until the own start, then "JÁ!" and the player flies.
   * Presses made while waiting are dropped, so the first hop is one made after the start.
   */
  private ownCountdown(now: number): void {
    const race = this.race!;
    if (this.ownGo) return;
    const remaining = race.ownStartLocal - now;
    this.input.consumeUpTo(Math.min(now, race.ownStartLocal));
    if (remaining > 0) {
      // Seconds left, from at most the countdown plus the own wait (the start margin isn't counted).
      const most = Math.ceil((COUNTDOWN_MS + race.myStartTick * TICK_MS) / 1000);
      const n = Math.min(most, Math.ceil(remaining / 1000));
      if (n !== this.countdownShown) {
        this.countdownShown = n;
        this.mpUi.showCountdown(String(n), pt.yourTurnIn);
        this.sound.play('ui_tap');
      }
      return;
    }
    this.ownGo = true;
    this.player.setMode('fly');
    // Came back long after the own start (e.g. a reload): no "JÁ!".
    if (remaining < -GO_MS) {
      this.mpUi.showCountdown(null);
      return;
    }
    this.goMs = 0;
    this.mpUi.showCountdown(pt.go);
    this.sound.play('hop');
  }

  private frameRace(now: number, dt: number): void {
    const race = this.race!;
    const s = this.session;
    const w = race.world;
    const wasAlive = w.alive;
    this.ownCountdown(now);
    race.advance(
      now,
      (t, world) => (this.autopilot ? this.autopilot(world) : this.input.consumeUpTo(t)),
      (hop) => this.raceTick(hop),
      () => this.respawnFx(),
    );
    // State every STATE_EVERY_TICKS of the race clock: while flying, and in Vaquinha while
    // waiting to respawn too (the lag grows; the server must keep hearing from you).
    const clockTick = Math.floor(race.clock(now));
    if ((w.alive || race.respawning) && clockTick - this.lastSentTick >= STATE_EVERY_TICKS) {
      this.lastSentTick = clockTick;
      s?.sendState(w.tick, w.y, w.vy, w.alive, w.alive ? w.score : race.myScore, race.currentLag(now));
    }
    if (wasAlive && !w.alive) {
      s?.sendState(w.tick, w.y, w.vy, false, race.myScore, race.currentLag(now));
      s?.sendDied(race.myDeathTick ?? w.tick, race.myScore, race.vaquinha ? race.deaths : undefined);
      this.crashFx();
      // Out of the race (Normal, or Vaquinha with the pool empty): lands and stays on the ground.
      if (!race.vaquinha || race.pool === 0) this.player.ground();
      this.deadMs = 0;
    }
    if (!w.alive) this.deadMs += dt;
    if (this.goMs < GO_MS) {
      this.goMs += dt;
      if (this.goMs >= GO_MS) this.mpUi.showCountdown(null);
    } else if (race.respawnAt !== null) {
      // Vaquinha: 3, 2, 1 until you're back.
      this.mpUi.showCountdown(String(Math.max(1, Math.ceil((race.respawnAt - now) / 1000))));
    }
    // Dead (after the fall) or not racing: watch a living player; a tap switches to the next.
    const watching = this.watching;
    if (!w.alive) {
      const pressed = this.input.consumeUpTo(now);
      if (watching) {
        race.ensureWatch(now);
        if (pressed) this.watch(1);
        this.mpUi.showSpectate(race.watched?.name ?? null, race.spectator);
      }
    }
    // Results: after your own death fall has played (or at once if the server ended it first),
    // and a moment after the end when watching so the last death is seen.
    if (this.pendingResults) {
      this.resultsMs += dt;
      if ((w.alive || this.deadMs >= CRASH_MS) && (!watching || this.resultsMs >= RESULTS_AFTER_WATCH_MS)) {
        this.kissOr(this.raceKissMessage(this.pendingResults), () => this.toPodium());
      }
    }
  }

  /** Racing and watching others: after your death fall (Vaquinha: once out), or all race long when not racing. */
  private get watching(): boolean {
    const race = this.race;
    return this.state === 'mpRacing' && !!race && !race.world.alive && !race.respawning && (race.spectator || this.deadMs >= CRASH_MS);
  }

  /** Vaquinha: back on the course where you died, blinking. */
  private respawnFx(): void {
    const w = this.world;
    this.mpUi.showCountdown(null);
    this.player.setMode('fly');
    this.particles.puff(PLAYER_X, w.y + FEET_DY - 2);
    this.sound.play('appear');
    this.sound.duck(1, 0.5);
    this.deadMs = 0;
  }

  /**
   * Vaquinha: the server's answer to a death (anyone's): the pool, a message, maybe a respawn.
   * Team rooms: `team` is the racer's team, and `pool` that team's pool.
   */
  private onLife(id: string, name: string, pool: number, used: number, granted: boolean, team?: Team, lag?: number): void {
    const race = this.race;
    if (!race || !race.vaquinha) return;
    const before = race.pool;
    const mine = race.onLife(id, pool, used, granted, performance.now(), team, lag);
    // Out: the fall stops on the ground and the body stays there.
    if (mine && !granted) this.player.ground();
    // Team rooms: the counter (and its warning tap) is the own team's pool only.
    const counted = !race.teams || (team ?? race.teamOf(id)) === race.viewTeam;
    // Under the names bar and the pool counter (with its warning line).
    const y = this.hudTop() + NamesBar.height(race.names().length) + 46;
    if (granted) {
      this.mpUi.toast(pt.vaquinha.used(mine ? pt.you : name), y, 2500);
      this.mpUi.bumpPool();
      if (counted && pool < before && pool <= 1) this.sound.play('ui_tap');
    } else {
      this.mpUi.toast(mine ? pt.vaquinha.youreOut : pt.vaquinha.out(name), y, 2500);
    }
  }

  /** The top of the race HUD (names bar), lp from the play top. */
  private hudTop(): number {
    const l = this.stage.layout;
    return -l.topExtra + Math.max(4, Math.ceil(this.ui.safeTopLp()) + 2);
  }

  private watch(dir: 1 | -1): void {
    if (this.watching && this.race?.watchNext(dir)) this.sound.play('ui_tap');
  }

  /** "NAME ENTROU" for players who join the room during a race. */
  private announceJoins(): void {
    const players = this.session?.room?.players ?? [];
    const fresh = players.filter((p) => !this.knownIds.has(p.id));
    for (const p of players) this.knownIds.add(p.id);
    if (!fresh.length || !this.race || (this.state !== 'mpRacing' && this.state !== 'mpCountdown')) return;
    const l = this.stage.layout;
    const top = -l.topExtra + Math.max(4, Math.ceil(this.ui.safeTopLp()) + 2);
    const y = top + NamesBar.height(this.race.names().length) + 36;
    this.mpUi.toast(fresh.map((p) => `${p.name} ${pt.joined}`).join(', '), y, JOIN_TOAST_MS);
  }

  /** Juice for one own tick in a race (the race itself runs in MpRace). */
  private raceTick(hop: boolean): void {
    const w = this.world;
    if (hop) {
      this.player.hop();
      this.particles.puff(PLAYER_X, w.y + FEET_DY - 2);
      this.sound.play('hop');
    }
    if (w.alive && w.score !== this.hudScore) {
      this.hudScore = w.score;
      this.hud.pop();
      this.sound.play('point', { streak: Math.floor((w.score % 25) / 5) });
      if (isMilestone(w.score)) {
        this.sound.play('milestone');
        this.hud.gold();
      }
    }
  }

  private hudScore = 0;

  /**
   * The results screen: chart rows from the last place up (one a second), then the winner
   * celebrating (confetti for CELEBRATE_MS). The results stay until the player taps VOLTAR À
   * SALA: nobody misses them, and the next race can't start without them (everyone must be ready).
   */
  private toPodium(): void {
    this.set('podium');
    this.mpUi.hideAll();
    this.results = this.pendingResults ?? { ranking: [], mode: 'normal' };
    this.pendingResults = null;
    this.race = null;
    this.remoteViews.clear();
    this.player.hidden = true;
    this.player.setCharacter(this.art);
    this.player.setMode('idle');
    this.particles.clear();
    this.world = createWorld({ seed: 1, assist: false, easyStart: false });
    this.winnerViews = this.winners().slice(0, 3).map((r) => {
      const v = new PlayerView();
      v.setCharacter(this.arts.get(r.characterId) ?? this.art);
      v.setMode('idle');
      return v;
    });
    this.reveal = this.revealAt(0);
    this.confettiMs = 0;
    this.showPodiumUi();
  }

  private get ranking(): RankEntry[] {
    return this.results.ranking;
  }

  /**
   * Who celebrates on the results screen: the first place(s); team rooms: the best player(s) of
   * the winning team (a tie: the first place(s)).
   */
  private winners(): RankEntry[] {
    const r = this.results;
    const t = r.teams ? teamWinner(r.teams) : null;
    if (!t) return r.ranking.filter((e) => e.place === 1);
    const team = r.ranking.filter((e) => e.team === t);
    const best = Math.max(...team.map((e) => e.score));
    return team.filter((e) => e.score === best);
  }

  /** The own player won: the first place, or (team rooms) on the winning team. */
  private iWon(): boolean {
    const me = this.session?.myId;
    const t = this.results.teams ? teamWinner(this.results.teams) : null;
    if (t) return this.ranking.some((e) => e.id === me && e.team === t);
    return this.ranking.some((e) => e.place === 1 && e.id === me);
  }

  /** When the winner shows and when the screen goes back to the room (ms on the results screen). */
  private revealTimes(): { winner: number; confettiEnd: number } {
    const losers = this.ranking.filter((r) => r.place > 1).length;
    const winner = REVEAL_START_MS + losers * REVEAL_STEP_MS;
    return { winner, confettiEnd: winner + CELEBRATE_MS };
  }

  private revealAt(t: number): RevealState {
    const n = this.ranking.length;
    const { winner } = this.revealTimes();
    const rows = t >= winner ? n : t < REVEAL_START_MS ? 0 : Math.floor((t - REVEAL_START_MS) / REVEAL_STEP_MS) + 1;
    return { rows, winner: t >= winner };
  }

  /** Results screen, every frame: the reveal steps, their sounds and the confetti. */
  private framePodium(dt: number): void {
    const t = this.stateMs;
    const r = this.revealAt(t);
    const was = this.reveal;
    if (r.rows !== was.rows || r.winner !== was.winner) {
      this.reveal = r;
      this.mpUi.setReveal(r);
      if (r.winner && !was.winner) {
        this.sound.play('milestone');
        if (this.iWon()) this.sound.play('new_best');
        for (const v of this.winnerViews) v.setMode('celebrate');
        this.confettiMs = CONFETTI_EVERY_MS;
      } else if (r.rows !== was.rows) this.sound.play('ui_tap');
    }
    if (r.winner && t < this.revealTimes().confettiEnd) {
      this.confettiMs += dt;
      if (this.confettiMs >= CONFETTI_EVERY_MS) {
        this.confettiMs = 0;
        this.particles.confettiBurst(Math.round(this.stage.layout.viewW / 2), RESULTS_CHAR_FEET - 50, this.reducedMotion);
      }
    }
    for (const v of this.winnerViews) v.update(dt, false);
  }

  private resultsData(): ResultsData {
    const s = this.session;
    return {
      myId: s?.myId ?? '', ranking: this.ranking, players: s?.room?.players ?? [],
      mode: this.results.mode,
      teams: this.results.teams,
    };
  }

  private showPodiumUi(): void {
    this.mpUi.showResults(this.resultsData(), this.reveal);
  }

  /**
   * Draws the other racers, interpolated a little in the past: in colour with their names,
   * behind you, where they are on the course (staggered start) while you fly; once you're out,
   * only the one you watch.
   */
  private drawRemotes(d: Draw2D, cp: { draw: Draw2D; scale: number }, now: number, countdown: boolean): void {
    const race = this.race;
    if (!race) return;
    const bob = this.reducedMotion ? 0 : Math.round(Math.sin((now / 1000 / HOVER_PERIOD) * Math.PI * 2) * HOVER_AMP);
    const t = race.clock(now) - REMOTE_DELAY_TICKS;
    const watching = !countdown && this.watching;
    // The own course tick as drawn (Vaquinha: others may be ahead or behind on the course).
    const w = race.world;
    const myTick = w.tick - 1 + race.alpha(now);
    for (const r of race.remotes.values()) {
      const rv = this.remoteViews.get(r.id);
      if (!rv) continue;
      // Staggered start: hovering where it starts until it sets off on the drawn clock.
      const waiting = countdown || t < r.startTick;
      const pos = waiting ? null : race.remoteAt(r, t);
      const y = pos ? pos.y : PLAYER_START_Y + bob;
      if (!waiting && !rv.flying) {
        rv.flying = true;
        rv.view.setMode('fly');
      }
      if (r.hops !== rv.hops) {
        rv.hops = r.hops;
        rv.view.hop();
      }
      // The death plays when the drawn (delayed) player reaches its last snapshot.
      const last = r.snaps[r.snaps.length - 1];
      const lastAt = last ? last.tick + (last.lag ?? 0) : 0;
      if (!r.alive && !r.deathShown && (!last || last.alive || t >= lastAt)) {
        r.deathShown = true;
        // The body stays where it was drawn on the course; out of the race, on the ground.
        rv.bodyTick = race.clock(now) - race.remoteLag(r);
        rv.view.die(y, true, !race.vaquinha || r.out);
      }
      // Vaquinha: its death turned out to be the last one.
      if (r.deathShown && r.out && !rv.view.isGrounded) rv.view.ground();
      // Vaquinha: back from a respawn.
      if (r.alive && r.deathShown) {
        r.deathShown = false;
        r.diedAt = null;
        rv.bodyTick = null;
        rv.view.setMode('fly');
      }
      if (watching && r.id === race.watchId) {
        rv.view.draw(cp, PLAYER_X, y, pos?.vy ?? 0);
        if (!r.deathShown) this.drawLabel(d, r.name, Math.round(rv.view.headTop(y)) - 12, r.team);
      } else if (!watching || rv.view.isGrounded) {
        // While you watch, the others go away but the ones out of the race stay on the ground.
        // Both still on the start line: it would sit right on you, so it shows once one of you sets off.
        if (waiting && !this.ownGo) continue;
        const dx = rv.bodyTick !== null ? race.scrollAt(rv.bodyTick) - race.scrollAt(myTick) : race.remoteOffset(r, now, myTick);
        const x = Math.round(PLAYER_X + dx);
        if (x < -40 || x > this.stage.layout.viewW + 40) continue;
        // In their own colours, under the own player, with their name over the head.
        rv.view.draw(cp, x, y, pos?.vy ?? 0, { layer: L.player - 0.5 });
        if (!r.deathShown) this.drawLabel(d, r.name, Math.round(rv.view.headTop(y)) - 12, r.team, x);
      }
    }
  }

  /** A name centred over column `cx` (the player's by default), white (team rooms: the team's colour) with a black outline. */
  private drawLabel(d: Draw2D, text: string, y: number, team?: Team, cx = PLAYER_X): void {
    const x = Math.round(cx - this.font.width(text) / 2);
    for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) this.font.drawGL(d, L.hud, text, x + ox, y + oy, 1, 'black');
    this.font.drawGL(d, L.hud + 0.5, text, x, y, 1, 'white', team ? rgb(TEAM_COLOR[team]) : undefined);
  }

  /** A small white arrow above your own head, so you can find yourself among the others. */
  private drawMarker(d: Draw2D, y: number): void {
    const top = Math.round(this.player.headTop(y)) - 9;
    d.rect(L.fx, PLAYER_X - 4, top - 1, 9, 6, 0x2a1d1a);
    for (let k = 0; k < 3; k++) d.rect(L.fx + 0.5, PLAYER_X - 3 + k, top + k, 7 - 2 * k, 1, 0xffffff);
  }

  // -------------------------------------------------------------------------
  // Lifecycle: auto-pause, swipe, first gesture
  // -------------------------------------------------------------------------

  private installLifecycle(): void {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.hiddenAt = performance.now();
        // Never keep the mic live in the background.
        if (this.session?.micOn) void this.session.setMic(false).then(() => this.afterMic());
        this.toPaused();
        this.sound.suspend();
      } else if (this.state !== 'paused') {
        this.sound.resume();
      }
    });
    window.addEventListener('blur', () => this.toPaused());
    const canvas = this.stage.canvas;
    canvas.addEventListener('pointerdown', (e) => {
      if (this.state === 'charSelect') this.swipeX = e.clientX;
    });
    window.addEventListener('pointerup', (e) => {
      if (this.state !== 'charSelect' || this.swipeX === null) return;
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
    if (!w.alive) {
      if (this.livesLeft > 0) this.loseLife();
      else this.crash();
    }
  }

  frame(now: number): void {
    const dt = Math.min(100, this.lastNow ? now - this.lastNow : 16.7);
    this.lastNow = now;
    this.fps += (1000 / Math.max(1, dt) - this.fps) * 0.05;
    this.stateMs += dt;
    // Presses under the settings panel (keys) are dropped: they must not start or resume a run.
    const anyPress = (this.state !== 'playing' && this.state !== 'mpRacing' ? this.input.consumeUpTo(now) : false) && !this.settingsOver;
    let alpha = 1;
    let frozen = false;

    switch (this.state) {
      case 'title':
      case 'settings':
      case 'charSelect':
      case 'mpMenu':
      case 'lobby':
      case 'podium':
        if (this.state === 'podium') this.framePodium(dt);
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
        if (this.soloRespawn) {
          // A life left: 3, 2, 1 from the crash, then back (as in Vaquinha).
          const left = RESPAWN_TICKS * TICK_MS - this.stateMs;
          if (left <= 0) {
            this.mpUi.showCountdown(null);
            this.soloRespawnNow(now);
          } else if (this.stateMs >= CRASH_MS / 2) this.mpUi.showCountdown(String(Math.ceil(left / 1000)));
        } else if (this.stateMs >= CRASH_MS) this.kissOr(this.result.score >= this.kissAt ? pt.kiss.you(KISS_SCORE) : null, () => this.toGameOver());
        break;
      }
      case 'gameover':
        if (anyPress && this.stateMs >= GAMEOVER_LOCK_MS) this.toReady();
        break;
      case 'mpCountdown':
        this.frameCountdown(now);
        break;
      case 'mpRacing':
        this.frameRace(now, dt);
        alpha = this.race ? this.race.alpha(now) : 1;
        break;
      case 'kissScene':
        this.frameKiss(dt);
        break;
    }

    this.player.update(dt, frozen);
    for (const r of this.remoteViews.values()) r.view.update(dt, false);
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
    const mpRun = this.state === 'mpCountdown' || this.state === 'mpRacing';
    const inRun = mpRun || this.state === 'playing' || this.state === 'paused' || this.state === 'crashing' || this.state === 'gameover' || this.state === 'ready';

    // Screen shake: 6 lp decaying over 250 ms, random direction, whole lp.
    if (this.shakeMs < SHAKE_MS) {
      const amp = SHAKE_AMP * Math.exp((-this.shakeMs / SHAKE_MS) * 4);
      const a = Math.random() * Math.PI * 2;
      this.stage.setShake(Math.round(Math.cos(a) * amp), Math.round(Math.sin(a) * amp));
    } else this.stage.setShake(0, 0);

    d.begin();
    this.drawHd.begin();
    const cp = { draw: this.drawHd, scale: this.stage.layout.scale };
    // The kiss scene stands still where the run ended (no pillars, no players).
    const scroll = (inRun || this.state === 'kissScene' ? w.prevScroll + (w.scroll - w.prevScroll) * alpha : 0) + this.cosmeticScroll;
    this.bg.draw(d, v, dt, scroll);
    if (inRun) this.course.draw(d, v, w, alpha, dt, frozen || this.state === 'gameover' || this.state === 'paused');

    if (this.state === 'title' || this.state === 'settings') {
      // The logo's pair of doves between the logo text and the best score, at TITLE_DOVE_SCALE,
      // flapping and bobbing with the logo (reduced motion: still). No character on these screens.
      const still = this.reducedMotion;
      const f = this.dove[still ? 0 : Math.floor(now / DOVE_FLAP_MS) % 2];
      const bob = still ? 0 : Math.round(Math.sin((now / 1000) * Math.PI) * 2);
      const x = Math.round(v.viewW / 2 - (f.w * TITLE_DOVE_SCALE) / 2);
      d.spriteTL(L.player, f, x, TITLE_DOVE_Y + bob, { scale: TITLE_DOVE_SCALE });
    } else if (this.state === 'mpMenu') {
      // No character on this screen.
    } else if (this.state === 'charSelect') {
      // Carousel: the selected character at 2× on a small grass platform.
      const cx = Math.round(v.viewW / 2);
      const cy = 140; // feet on the platform at 186; the name sits below it at 222
      this.player.draw(cp, cx, cy, 0, { zoom: 2, layer: L.player });
      const top = cy + FEET_DY * 2;
      for (let k = 0; k < 3; k++) d.spriteTL(L.ground, this.titleGrass[k], cx - 48 + k * 32, top, { scale: 2 });
    } else if (this.state === 'podium') {
      // The winner(s), side by side, while they celebrate.
      if (this.reveal.winner) {
        const k = this.winnerViews.length;
        this.winnerViews.forEach((pv, i) => {
          const x = Math.round(v.viewW / 2 + (i - (k - 1) / 2) * 56);
          pv.draw(cp, x, RESULTS_CHAR_FEET - FEET_DY, 0, { still: this.reducedMotion });
        });
      }
    } else if (this.state === 'lobby') {
      this.player.draw(cp, Math.round(v.viewW / 2), LOBBY_CHAR_FEET - FEET_DY, 0);
    } else if (this.state === 'mpCountdown') {
      const bob = this.reducedMotion ? 0 : Math.round(Math.sin((now / 1000 / HOVER_PERIOD) * Math.PI * 2) * HOVER_AMP);
      this.drawRemotes(d, cp, now, true);
      if (!this.race?.spectator) {
        this.player.draw(cp, PLAYER_X, PLAYER_START_Y + bob, 0);
        this.drawMarker(d, PLAYER_START_Y + bob);
      }
    } else if (this.state === 'mpRacing') {
      this.drawRemotes(d, cp, now, false);
      // Staggered start: hovering until the own start.
      const hover = !this.ownGo && !this.reducedMotion ? Math.round(Math.sin((now / 1000 / HOVER_PERIOD) * Math.PI * 2) * HOVER_AMP) : 0;
      const y = (w.alive ? w.prevY + (w.y - w.prevY) * alpha : w.y) + hover;
      // Vaquinha: blinks while invulnerable after a respawn.
      // (Reduced motion: steadily faded instead.)
      const invuln = w.alive && w.tick < w.invulnUntil;
      const fade = !invuln ? 1 : this.reducedMotion ? 0.5 : Math.floor(now / 100) % 2 === 0 ? 0.3 : 1;
      // Out of the race: your body lies where you crashed, and the course (yours, or the
      // watched player's) moves on past it.
      const race = this.race!;
      const bx = this.player.isGrounded && race.myDeathTick !== null
        ? Math.round(PLAYER_X + race.scrollAt(race.myDeathTick) - race.scrollAt(w.tick - 1 + race.alpha(now)))
        : PLAYER_X;
      this.player.draw(cp, bx, y, w.vy, fade < 1 ? { alpha: fade } : {});
      if (w.alive) this.drawMarker(d, y);
    } else if (this.state === 'kissScene') {
      // The easter egg's scene: only its two characters, no player.
      this.kiss?.draw(cp, v.viewW, this.reducedMotion);
      this.kiss?.drawText(d, this.font, v.viewW, this.kissMessage, this.reducedMotion);
    } else if (this.state === 'ready') {
      const bob = this.reducedMotion ? 0 : Math.round(Math.sin((now / 1000 / HOVER_PERIOD) * Math.PI * 2) * HOVER_AMP);
      if (this.appearMs < APPEAR_MS) {
        const k = Math.min(this.appear.length - 1, Math.floor(this.appearMs / 50));
        d.sprite(L.player, this.appear[k], PLAYER_X, PLAYER_START_Y + BODY_DY);
      }
      this.player.draw(cp, PLAYER_X, PLAYER_START_Y + bob, 0);
    } else {
      const y = this.state === 'playing' || this.state === 'paused' ? w.prevY + (w.y - w.prevY) * alpha : w.y;
      // Solo extra lives: blinks while invulnerable after a respawn (reduced motion: faded).
      const invuln = w.alive && w.tick < w.invulnUntil && (this.state === 'playing' || this.state === 'paused');
      const fade = !invuln ? 1 : this.reducedMotion ? 0.5 : Math.floor(now / 100) % 2 === 0 ? 0.3 : 1;
      this.player.draw(cp, PLAYER_X, y, w.vy, fade < 1 ? { alpha: fade } : {});
    }
    this.particles.draw(d);

    // HUD: the score is the only element while playing (shown as "0" on Ready).
    if (this.state === 'ready' || this.state === 'playing' || this.state === 'paused' || this.state === 'crashing') {
      this.hud.draw(d, v, w.score, this.ui.safeTopLp(), this.reducedMotion);
    }
    // The settings button at the top-left of a solo run (it pauses the run).
    const soloRun = this.state === 'ready' || this.state === 'playing' || this.state === 'paused';
    this.ui.showRunSettings(soloRun ? this.hudTop() : null);
    // Solo extra lives: the lives left at the right, through the run's crash.
    const soloLives = this.runLives > 0 && (soloRun || this.state === 'crashing');
    if (!mpRun) this.mpUi.showPool(soloLives ? this.livesLeft : null, this.hudTop(), true);
    // Multiplayer: every racer's name (green alive, grey dead), your score under them.
    // While watching, the score is the watched player's.
    if (mpRun && this.race) {
      const race = this.race;
      const names = race.names();
      this.names.draw(d, v, names, this.ui.safeTopLp());
      // The mic button at the left under the names (the score is centred there); in Vaquinha
      // the shared pool of lives at the right.
      const hudY = this.hudTop() + NamesBar.height(names.length) + 2;
      this.mpUi.showMicButton(this.session?.micOn ?? false, hudY);
      this.mpUi.showPool(race.vaquinha ? race.pool : null, hudY);
      const watched = this.watching ? race.watched : null;
      const score = watched ? race.remoteScoreAt(watched, race.clock(now) - REMOTE_DELAY_TICKS) : race.score;
      this.hud.draw(d, v, score, this.ui.safeTopLp(), this.reducedMotion, NamesBar.height(names.length) + 2);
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
      const room = this.session ? `\nroom ${this.session.code}  me ${this.session.myId}  players ${this.session.room?.players.length ?? 0}` : '';
      this.ui.setDebug(`${this.state}  fps ${this.fps.toFixed(0)}  draws ${this.draw.drawCalls + this.drawHd.drawCalls + 1}\nseed ${w.cfg.seed}  tick ${w.tick}  score ${w.score}  y ${w.y.toFixed(1)}${room}`);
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
    if (this.state !== 'playing' && this.state !== 'crashing' && this.state !== 'mpRacing') return;
    const hit = collides(w, w.y) !== 'none';
    box(PLAYER_X - HITBOX_W / 2, w.y - HITBOX_H / 2, HITBOX_W, HITBOX_H, hit ? 0xff0000 : 0x00ff00);
  }

  /** Dev/testing hook. */
  debugInfo(): Record<string, unknown> {
    return {
      state: this.state, score: this.world.score, tick: this.world.tick, alive: this.world.alive, y: this.world.y,
      character: this.character.id, draws: this.draw.drawCalls + this.drawHd.drawCalls + 1, hiddenAt: this.hiddenAt,
      room: this.session?.room ?? null, me: this.session?.myId ?? null, seed: this.race?.seed ?? null,
      ranking: this.pendingResults?.ranking ?? (this.state === 'podium' ? this.ranking : null),
      teams: this.pendingResults?.teams ?? (this.state === 'podium' ? this.results.teams ?? null : null),
      watching: this.watching ? this.race?.watchId ?? null : null, spectator: this.race?.spectator ?? false,
      reveal: this.state === 'podium' ? this.reveal : null,
    };
  }
}

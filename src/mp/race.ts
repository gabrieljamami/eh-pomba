/**
 * One multiplayer race on this client (GDD §11.8). Everyone runs the same seeded course, so the
 * course is simulated locally: the own player with step() and,
 * after death, the course alone with spectateStep(). The sim is driven by the shared clock,
 * not by frames: a hidden tab catches up without presses and dies like everyone would.
 * Other players arrive as { tick, y, vy, alive, score } snapshots and are drawn a little in the
 * past, interpolated between snapshots. After your death (or from the start, for a player who
 * joined mid-race or sat the round out) you watch one living player: the course then runs
 * REMOTE_DELAY_TICKS behind the clock so it lines up with that player.
 *
 * Staggered start: racers set off one after another, START_STAGGER_TICKS apart in a random order
 * the server draws (`starts`). A racer's course simply runs that many ticks behind the race
 * clock from the start: its `lag` starts at its start tick. Everyone reports their lag, so others
 * are drawn where they really are on the course (ahead of you if they set off earlier).
 *
 * Vaquinha (shared lives): after a death the own course waits (the world is frozen) until the
 * server grants a life and RESPAWN_TICKS have passed; the player then comes back where it died
 * and the course runs `lag` ticks behind the race clock from then on (the start lag included).
 * The course is the same function of its tick for everyone, and `scrollAt` gives its scroll at
 * any tick.
 *
 * Team rooms: every racer has a team; in Vaquinha each team has its own pool, and `pool` is
 * the pool of the own team (a spectator: of the watched player's team).
 */
import { INVULN_TICKS, RESPAWN_TICKS, TICK_MS } from '../config';
import type { Mode, PlayerInfo, RemoteState, Team, TeamCounts } from '../net/protocol';
import { createWorld, respawn, spectateStep, step, type WorldState } from '../sim/world';

/** Most ticks simulated in one frame (5 s), so a long-hidden tab catches up over a few frames. */
const MAX_CATCH_UP = 300;
/** Other players are drawn this many ticks behind the race clock (~200 ms; state comes every 4 ticks, relayed every 66 ms) to interpolate. */
export const REMOTE_DELAY_TICKS = 12;
/** How long a watched player's death is shown before switching to another one. */
export const WATCH_SWITCH_MS = 1000;

export type NameState = 'alive' | 'dead' | 'waiting' | 'respawn';

export interface NameEntry {
  name: string;
  state: NameState;
  me: boolean;
  watched: boolean;
  /** Racers: the score (others: as of their newest state). */
  score?: number;
  /** Team rooms. */
  team?: Team;
}

export interface Remote {
  id: string;
  name: string;
  characterId: string;
  alive: boolean;
  snaps: RemoteState[];
  /** Set by the renderer when it starts the death animation. */
  deathShown: boolean;
  hops: number;
  /** Local time (ms) the death was noticed, for switching away from a watched player. */
  diedAt: number | null;
  /** Vaquinha: eliminated (out of the race for good; `alive` alone may come back). */
  out: boolean;
  /** Team rooms. */
  team?: Team;
  /** Staggered start: the race-clock tick it sets off. */
  startTick: number;
}

export class MpRace {
  readonly world: WorldState;
  readonly remotes = new Map<string, Remote>();
  /** Racers in join order (for the names bar). */
  readonly order: { id: string; name: string; team?: Team }[];
  /** Score when the own player died (the course keeps counting after). */
  myScore = 0;
  myDeathTick: number | null = null;
  /** Not racing: joined mid-race or sat this round out. */
  readonly spectator: boolean;
  /** The remote player being watched after your death. */
  watchId: string | null = null;
  /** Room players not in this race (they play the next round), in join order. */
  waiting: { id: string; name: string; team?: Team }[] = [];
  /** Vaquinha: lives left in the shared pool (team rooms: in each team's pool), and lives each racer took. */
  private sharedPool: number;
  readonly pools: TeamCounts;
  readonly livesUsed = new Map<string, number>();
  /** Ticks the own course is behind the race clock: the staggered start, plus (Vaquinha) each respawn wait. */
  lag = 0;
  /** Staggered start: the race-clock tick the own player sets off. */
  readonly myStartTick: number;
  /** Vaquinha: own deaths so far (sent with each death so the server counts it once). */
  deaths = 0;
  /** Vaquinha: local time the own player comes back (a life was granted), else null. */
  respawnAt: number | null = null;
  /** Vaquinha: the lag the server gave the coming respawn (clear of every other racer), if any. */
  private respawnLag: number | null = null;
  /** Vaquinha: the own player is out (died with the pool empty). */
  out = false;
  /** A course with no player, stepped on demand: scrolls[t] is the course scroll at tick t. */
  private timeline: WorldState;
  private scrolls: number[] = [0];

  constructor(
    readonly seed: number,
    /** The race start in local performance.now() time. */
    readonly startAtLocal: number,
    racers: PlayerInfo[],
    readonly myId: string,
    readonly mode: Mode = 'normal',
    pool = 0,
    /** A team room. */
    readonly teams = false,
    pools: TeamCounts | null = null,
    /** Staggered start: each racer's start tick (missing: 0). */
    starts: Record<string, number> = {},
  ) {
    this.myStartTick = racers.some((r) => r.id === myId) ? starts[myId] ?? 0 : 0;
    this.lag = this.myStartTick;
    this.sharedPool = pool;
    this.pools = { red: 0, blue: 0, ...pools };
    this.timeline = createWorld({ seed, assist: false, easyStart: false });
    this.timeline.alive = false;
    this.world = createWorld({ seed, assist: false, easyStart: false });
    this.spectator = !racers.some((r) => r.id === myId);
    if (this.spectator) this.world.alive = false;
    this.order = racers.map((r) => ({ id: r.id, name: r.name, team: teams ? r.team : undefined }));
    for (const r of racers) {
      if (r.id === myId) continue;
      this.remotes.set(r.id, {
        id: r.id, name: r.name, characterId: r.characterId, alive: true, snaps: [], deathShown: false, hops: 0, diedAt: null, out: false,
        team: teams ? r.team : undefined, startTick: starts[r.id] ?? 0,
      });
    }
  }

  /** Staggered start: the own player has set off (always, for a spectator). */
  started(now: number): boolean {
    return this.clock(now) >= this.myStartTick;
  }

  /** Staggered start: the local time the own player sets off. */
  get ownStartLocal(): number {
    return this.startAtLocal + this.myStartTick * TICK_MS;
  }

  /** Team rooms: the team a racer is on. */
  teamOf(id: string): Team | undefined {
    return this.order.find((o) => o.id === id)?.team;
  }

  /** Team rooms: the own team; a spectator follows the watched player's team. */
  get viewTeam(): Team | undefined {
    if (!this.teams) return undefined;
    return this.spectator ? this.watched?.team : this.teamOf(this.myId);
  }

  /** Vaquinha: the lives left in the pool the player draws from (team rooms: the own team's; see viewTeam). */
  get pool(): number {
    if (!this.teams) return this.sharedPool;
    const t = this.viewTeam;
    return t ? this.pools[t] : 0;
  }

  get alive(): boolean {
    return this.world.alive;
  }

  /** The race clock in ticks (fractional; negative during the countdown). */
  clock(now: number): number {
    return (now - this.startAtLocal) / TICK_MS;
  }

  get vaquinha(): boolean {
    return this.mode === 'vaquinha';
  }

  /** Vaquinha: dead but not out (waiting for the server's answer or for the respawn). */
  get respawning(): boolean {
    return this.vaquinha && !this.world.alive && !this.out && !this.spectator;
  }

  /** The lag to report: while waiting to respawn it grows with the clock. */
  currentLag(now: number): number {
    return this.respawning ? Math.max(0, Math.floor(this.clock(now)) - this.world.tick) : this.lag;
  }

  /**
   * The clock the world follows: the race clock (minus the own lag) while alive; frozen while
   * waiting to respawn; REMOTE_DELAY_TICKS (plus the watched player's lag) behind it when watching.
   */
  worldClock(now: number): number {
    if (this.world.alive) return this.clock(now) - this.lag;
    if (this.respawning) return this.world.tick;
    const w = this.watched;
    return this.clock(now) - REMOTE_DELAY_TICKS - (w ? this.remoteLag(w) : 0);
  }

  /** A remote player's lag as of its newest snapshot. */
  remoteLag(r: Remote): number {
    return r.snaps[r.snaps.length - 1]?.lag ?? r.startTick;
  }

  /** The course scroll at a (fractional) tick, the same for every player. */
  scrollAt(tick: number): number {
    if (tick <= 0) return 0;
    const hi = Math.ceil(tick);
    for (let n = 0; this.scrolls.length <= hi && n < 20_000; n++) {
      spectateStep(this.timeline);
      this.scrolls.push(this.timeline.scroll);
    }
    const lo = Math.floor(tick);
    const a = this.scrolls[Math.min(lo, this.scrolls.length - 1)];
    const b = this.scrolls[Math.min(hi, this.scrolls.length - 1)];
    return a + (b - a) * (tick - lo);
  }

  /** Interpolation between the world's last two ticks for drawing. */
  alpha(now: number): number {
    return Math.min(1, Math.max(0, this.worldClock(now) - this.world.tick));
  }

  /**
   * Steps the world up to the race clock. `hop(tickTime)` decides each own-player tick (the
   * caller consumes input up to that local time); `onTick(hop)` runs after each alive step.
   */
  advance(now: number, hop: (tickTime: number, w: WorldState) => boolean, onTick: (hop: boolean) => void, onRespawn: () => void = () => {}): void {
    const w = this.world;
    // Vaquinha: back where it died, once the life is granted and the wait is over.
    if (this.respawnAt !== null && now >= this.respawnAt && !w.alive) {
      this.respawnAt = null;
      respawn(w, INVULN_TICKS);
      // The server's lag, so the course lines up exactly where it said (a late frame catches up).
      this.lag = this.respawnLag ?? Math.max(0, Math.floor(this.clock(now)) - w.tick);
      this.respawnLag = null;
      onRespawn();
    }
    // Watching a player further behind on the course (it set off later, or respawned) means
    // going back. The course is a pure function of the tick, so rebuild it and fast-forward.
    // (A small step back, like the watch delay right after a death, just waits instead.)
    const target = Math.floor(this.worldClock(now));
    if (!w.alive && !this.respawning && target < w.tick - REMOTE_DELAY_TICKS - 2) {
      Object.assign(w, createWorld(w.cfg), { alive: false });
      for (let n = 0; w.tick < target && n < 100_000; n++) spectateStep(w);
    }
    for (let n = 0; w.tick < Math.floor(this.worldClock(now)) && n < MAX_CATCH_UP; n++) {
      if (w.alive) {
        const h = hop(this.startAtLocal + (w.tick + this.lag + 1) * TICK_MS, w);
        step(w, h);
        if (!w.alive) {
          this.myScore = w.score;
          this.myDeathTick = w.tick;
          this.deaths++;
        }
        onTick(h);
      } else {
        spectateStep(w);
      }
    }
  }

  /**
   * Vaquinha: the server's answer to a death. `team` (team rooms): the racer's team, whose pool
   * `pool` is; `lag`: the lag the respawn comes back with. Returns whether it was about the own player.
   */
  onLife(id: string, pool: number, used: number, granted: boolean, now: number, team?: Team, lag?: number): boolean {
    const t = team ?? this.teamOf(id);
    if (this.teams && t) this.pools[t] = pool;
    else this.sharedPool = pool;
    this.livesUsed.set(id, used);
    if (id !== this.myId) {
      const r = this.remotes.get(id);
      if (r && !granted) {
        r.out = true;
        r.alive = false;
      }
      return false;
    }
    if (granted) {
      const death = this.myDeathTick ?? this.world.tick;
      if (lag !== undefined) {
        // Back when the race clock reaches the death tick plus the server's lag: RESPAWN_TICKS
        // or more after the death, on a spot of the course no one else is on at the time.
        this.respawnAt = this.startAtLocal + (death + lag) * TICK_MS;
        this.respawnLag = lag;
      } else {
        // RESPAWN_TICKS after the death on the race clock.
        this.respawnAt = this.startAtLocal + (death + this.lag + RESPAWN_TICKS) * TICK_MS;
        this.respawnLag = null;
      }
      // At once if the answer came late (with the lag that gives).
      if (this.respawnAt < now) {
        this.respawnAt = now;
        this.respawnLag = null;
      }
    } else {
      this.out = true;
      this.respawnAt = null;
    }
    return true;
  }

  /** The own score to show: live while alive, frozen at death. */
  get score(): number {
    return this.world.alive ? this.world.score : this.myScore;
  }

  /** A remote player's score as of the newest snapshot at or before a clock tick. */
  remoteScoreAt(r: Remote, tick: number): number {
    let score = 0;
    for (const s of r.snaps) {
      if (s.tick + (s.lag ?? 0) > tick) break;
      score = s.score;
    }
    return score;
  }

  /** Remote racers in join order. */
  private ordered(): Remote[] {
    const out: Remote[] = [];
    for (const o of this.order) {
      const r = this.remotes.get(o.id);
      if (r) out.push(r);
    }
    return out;
  }

  /** The watched player, if any. */
  get watched(): Remote | null {
    return (this.watchId && this.remotes.get(this.watchId)) || null;
  }

  /** Can be watched: flying (Vaquinha: still in the race, even while waiting to respawn). */
  private watchable(r: Remote): boolean {
    return this.vaquinha ? !r.out : r.alive;
  }

  /** Switches to the next (dir 1) or previous (dir −1) living player. Returns whether it changed. */
  watchNext(dir: 1 | -1): boolean {
    const list = this.ordered();
    const n = list.length;
    const i = list.findIndex((r) => r.id === this.watchId);
    const from = i >= 0 ? i : dir > 0 ? -1 : n;
    for (let k = 1; k <= n; k++) {
      const c = list[(((from + dir * k) % n) + n) % n];
      if (this.watchable(c) && c.id !== this.watchId) {
        this.watchId = c.id;
        return true;
      }
    }
    return false;
  }

  /**
   * Keeps someone watched: the first living player when nobody is, and the next one once the
   * watched player's death has been on screen for WATCH_SWITCH_MS (`now` is local ms).
   */
  ensureWatch(now: number): void {
    const w = this.watched;
    if (w && !this.watchable(w) && w.diedAt === null) w.diedAt = now;
    if (w && (this.watchable(w) || now - (w.diedAt ?? now) < WATCH_SWITCH_MS)) return;
    this.watchNext(1);
  }

  addStates(list: RemoteState[]): void {
    for (const s of list) {
      const r = this.remotes.get(s.id);
      if (!r) continue;
      const last = r.snaps[r.snaps.length - 1];
      if (last && s.tick <= last.tick) continue;
      // A sudden upward change of vy between snapshots is a hop (for the hop animation).
      if (last && s.vy < last.vy - 1) r.hops++;
      r.snaps.push(s);
      if (r.snaps.length > 40) r.snaps.shift();
      // Vaquinha: a death is undone by a respawn (until the player is out).
      if (this.vaquinha) r.alive = s.alive && !r.out;
      else if (!s.alive) r.alive = false;
    }
  }

  /**
   * Takes the room list: marks who is alive (covers deaths the snapshots missed) and who is
   * waiting for the next round.
   */
  setRoom(players: PlayerInfo[]): void {
    // Vaquinha: the server may rule you out without a 'life' (e.g. silent for too long).
    const me = players.find((p) => p.id === this.myId);
    if (this.vaquinha && !this.spectator && me && !me.alive && !this.out) {
      this.out = true;
      this.respawnAt = null;
      this.world.alive = false;
    }
    for (const r of this.remotes.values()) {
      const p = players.find((q) => q.id === r.id);
      if (!p || !p.alive) {
        r.alive = false;
        r.out = true;
      }
    }
    this.waiting = players.filter((p) => !this.order.some((o) => o.id === p.id))
      .map((p) => ({ id: p.id, name: p.name, team: this.teams ? p.team : undefined }));
  }

  /**
   * A remote player's y and vy at a (fractional) race-clock tick, interpolated between
   * snapshots (placed on the race clock: their course tick plus their lag).
   */
  remoteAt(r: Remote, tick: number): { y: number; vy: number } | null {
    const s = r.snaps;
    if (!s.length) return null;
    const at = (x: RemoteState) => x.tick + (x.lag ?? 0);
    if (tick <= at(s[0])) return { y: s[0].y, vy: s[0].vy };
    for (let k = s.length - 1; k >= 0; k--) {
      const a = s[k];
      if (at(a) > tick) continue;
      const b = s[k + 1];
      // Past the newest snapshot (or waiting to respawn, frozen): carry on along vy briefly.
      if (!b || !a.alive) {
        const dt = a.alive ? Math.min(tick - at(a), REMOTE_DELAY_TICKS) : 0;
        return { y: a.y + a.vy * dt, vy: a.vy };
      }
      const f = (tick - at(a)) / (at(b) - at(a));
      return { y: a.y + (b.y - a.y) * f, vy: a.vy + (b.vy - a.vy) * f };
    }
    return { y: s[0].y, vy: s[0].vy };
  }

  /**
   * How far right of you (lp) a remote player is on the course right now: ahead if it set off
   * earlier (or, Vaquinha, respawned less). `myTick` is the drawn own tick.
   */
  remoteOffset(r: Remote, now: number, myTick: number): number {
    const theirs = this.clock(now) - this.remoteLag(r);
    return this.scrollAt(theirs) - this.scrollAt(myTick);
  }

  /** Names bar entries: racers in join order (alive or not), then the players waiting. */
  names(): NameEntry[] {
    const racers: NameEntry[] = this.order.map((o) => {
      const me = o.id === this.myId;
      const r = this.remotes.get(o.id);
      const alive = me ? this.world.alive : (r?.alive ?? false);
      const out = me ? !this.vaquinha || this.out : !this.vaquinha || (r?.out ?? true);
      const state: NameState = alive ? 'alive' : out ? 'dead' : 'respawn';
      const score = me ? this.score : (r?.snaps[r.snaps.length - 1]?.score ?? 0);
      return { name: o.name, me, state, watched: o.id === this.watchId, score, team: o.team };
    });
    const waiting: NameEntry[] = this.waiting.map((p) => ({
      name: p.name, me: p.id === this.myId, state: 'waiting', watched: false, team: p.team,
    }));
    return [...racers, ...waiting];
  }
}

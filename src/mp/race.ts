/**
 * One multiplayer race on this client (GDD §11.8). Everyone runs the same seeded course from
 * the same start time, so the course is simulated locally: the own player with step() and,
 * after death, the course alone with spectateStep(). The sim is driven by the shared clock,
 * not by frames: a hidden tab catches up without presses and dies like everyone would.
 * Other players arrive as { tick, y, vy, alive, score } snapshots and are drawn a little in the
 * past, interpolated between snapshots. After your death (or from the start, for a player who
 * joined mid-race or sat the round out) you watch one living player: the course then runs
 * REMOTE_DELAY_TICKS behind the clock so it lines up with that player.
 */
import { TICK_MS } from '../config';
import type { PlayerInfo, RemoteState } from '../net/protocol';
import { createWorld, spectateStep, step, type WorldState } from '../sim/world';

/** Most ticks simulated in one frame (5 s), so a long-hidden tab catches up over a few frames. */
const MAX_CATCH_UP = 300;
/** Other players are drawn this many ticks behind the race clock (~200 ms; state comes every 4 ticks, relayed every 66 ms) to interpolate. */
export const REMOTE_DELAY_TICKS = 12;
/** How long a watched player's death is shown before switching to another one. */
export const WATCH_SWITCH_MS = 1000;

export type NameState = 'alive' | 'dead' | 'waiting';

export interface NameEntry {
  name: string;
  state: NameState;
  me: boolean;
  watched: boolean;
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
}

export class MpRace {
  readonly world: WorldState;
  readonly remotes = new Map<string, Remote>();
  /** Racers in join order (for the names bar). */
  readonly order: { id: string; name: string }[];
  /** Score when the own player died (the course keeps counting after). */
  myScore = 0;
  myDeathTick: number | null = null;
  /** Not racing: joined mid-race or sat this round out. */
  readonly spectator: boolean;
  /** The remote player being watched after your death. */
  watchId: string | null = null;
  /** Room players not in this race (they play the next round), in join order. */
  waiting: { id: string; name: string }[] = [];

  constructor(
    readonly seed: number,
    /** The race start in local performance.now() time. */
    readonly startAtLocal: number,
    racers: PlayerInfo[],
    readonly myId: string,
  ) {
    this.world = createWorld({ seed, assist: false, easyStart: false });
    this.spectator = !racers.some((r) => r.id === myId);
    if (this.spectator) this.world.alive = false;
    this.order = racers.map((r) => ({ id: r.id, name: r.name }));
    for (const r of racers) {
      if (r.id === myId) continue;
      this.remotes.set(r.id, {
        id: r.id, name: r.name, characterId: r.characterId, alive: true, snaps: [], deathShown: false, hops: 0, diedAt: null,
      });
    }
  }

  get alive(): boolean {
    return this.world.alive;
  }

  /** The race clock in ticks (fractional; negative during the countdown). */
  clock(now: number): number {
    return (now - this.startAtLocal) / TICK_MS;
  }

  /** The clock the world follows: the race clock while alive, REMOTE_DELAY_TICKS behind it after. */
  worldClock(now: number): number {
    return this.clock(now) - (this.world.alive ? 0 : REMOTE_DELAY_TICKS);
  }

  /** Interpolation between the world's last two ticks for drawing. */
  alpha(now: number): number {
    return Math.min(1, Math.max(0, this.worldClock(now) - this.world.tick));
  }

  /**
   * Steps the world up to the race clock. `hop(tickTime)` decides each own-player tick (the
   * caller consumes input up to that local time); `onTick(hop)` runs after each alive step.
   */
  advance(now: number, hop: (tickTime: number, w: WorldState) => boolean, onTick: (hop: boolean) => void): void {
    const w = this.world;
    for (let n = 0; w.tick < Math.floor(this.worldClock(now)) && n < MAX_CATCH_UP; n++) {
      if (w.alive) {
        const h = hop(this.startAtLocal + (w.tick + 1) * TICK_MS, w);
        step(w, h);
        if (!w.alive) {
          this.myScore = w.score;
          this.myDeathTick = w.tick;
        }
        onTick(h);
      } else {
        spectateStep(w);
      }
    }
  }

  /** The own score to show: live while alive, frozen at death. */
  get score(): number {
    return this.world.alive ? this.world.score : this.myScore;
  }

  /** A remote player's score as of the newest snapshot at or before a tick. */
  remoteScoreAt(r: Remote, tick: number): number {
    let score = 0;
    for (const s of r.snaps) {
      if (s.tick > tick) break;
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

  /** Switches to the next (dir 1) or previous (dir −1) living player. Returns whether it changed. */
  watchNext(dir: 1 | -1): boolean {
    const list = this.ordered();
    const n = list.length;
    const i = list.findIndex((r) => r.id === this.watchId);
    const from = i >= 0 ? i : dir > 0 ? -1 : n;
    for (let k = 1; k <= n; k++) {
      const c = list[(((from + dir * k) % n) + n) % n];
      if (c.alive && c.id !== this.watchId) {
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
    if (w && !w.alive && w.diedAt === null) w.diedAt = now;
    if (w && (w.alive || now - (w.diedAt ?? now) < WATCH_SWITCH_MS)) return;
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
      if (!s.alive) r.alive = false;
    }
  }

  /**
   * Takes the room list: marks who is alive (covers deaths the snapshots missed) and who is
   * waiting for the next round.
   */
  setRoom(players: PlayerInfo[]): void {
    for (const r of this.remotes.values()) {
      const p = players.find((q) => q.id === r.id);
      if (!p || !p.alive) r.alive = false;
    }
    this.waiting = players.filter((p) => !this.order.some((o) => o.id === p.id)).map((p) => ({ id: p.id, name: p.name }));
  }

  /** A remote player's y and vy at a (fractional) tick, interpolated between snapshots. */
  remoteAt(r: Remote, tick: number): { y: number; vy: number } | null {
    const s = r.snaps;
    if (!s.length) return null;
    if (tick <= s[0].tick) return { y: s[0].y, vy: s[0].vy };
    for (let k = s.length - 1; k >= 0; k--) {
      const a = s[k];
      if (a.tick > tick) continue;
      const b = s[k + 1];
      if (!b) {
        // Past the newest snapshot: carry on along vy for a few ticks at most.
        const dt = Math.min(tick - a.tick, REMOTE_DELAY_TICKS);
        return { y: a.y + a.vy * dt, vy: a.vy };
      }
      const f = (tick - a.tick) / (b.tick - a.tick);
      return { y: a.y + (b.y - a.y) * f, vy: a.vy + (b.vy - a.vy) * f };
    }
    return { y: s[0].y, vy: s[0].vy };
  }

  /** Names bar entries: racers in join order (alive or not), then the players waiting. */
  names(): NameEntry[] {
    const racers: NameEntry[] = this.order.map((o) => {
      const alive = o.id === this.myId ? this.world.alive : (this.remotes.get(o.id)?.alive ?? false);
      return { name: o.name, me: o.id === this.myId, state: alive ? 'alive' : 'dead', watched: o.id === this.watchId };
    });
    const waiting: NameEntry[] = this.waiting.map((p) => ({ name: p.name, me: p.id === this.myId, state: 'waiting', watched: false }));
    return [...racers, ...waiting];
  }
}

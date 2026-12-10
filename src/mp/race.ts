/**
 * One multiplayer race on this client (GDD §11.8). Everyone runs the same seeded course from
 * the same start time, so the course is simulated locally: the own player with step() and,
 * after death, the course alone with spectateStep(). The sim is driven by the shared clock,
 * not by frames: a hidden tab catches up without presses and dies like everyone would.
 * Other players arrive as { tick, y, vy, alive } snapshots and are drawn a little in the past,
 * interpolated between snapshots.
 */
import { TICK_MS } from '../config';
import type { PlayerInfo, RemoteState } from '../net/protocol';
import { createWorld, spectateStep, step, type WorldState } from '../sim/world';

/** Most ticks simulated in one frame (5 s), so a long-hidden tab catches up over a few frames. */
const MAX_CATCH_UP = 300;
/** Other players are drawn this many ticks behind the race clock (~200 ms; state comes every 4 ticks, relayed every 66 ms) to interpolate. */
export const REMOTE_DELAY_TICKS = 12;

export interface Remote {
  id: string;
  name: string;
  characterId: string;
  alive: boolean;
  snaps: RemoteState[];
  /** Set by the renderer when it starts the death animation. */
  deathShown: boolean;
  hops: number;
}

export class MpRace {
  readonly world: WorldState;
  readonly remotes = new Map<string, Remote>();
  /** Racers in join order (for the names bar). */
  readonly order: { id: string; name: string }[];
  /** Score when the own player died (the course keeps counting after). */
  myScore = 0;
  myDeathTick: number | null = null;

  constructor(
    readonly seed: number,
    /** The race start in local performance.now() time. */
    readonly startAtLocal: number,
    racers: PlayerInfo[],
    readonly myId: string,
  ) {
    this.world = createWorld({ seed, assist: false, easyStart: false });
    this.order = racers.map((r) => ({ id: r.id, name: r.name }));
    for (const r of racers) {
      if (r.id === myId) continue;
      this.remotes.set(r.id, { id: r.id, name: r.name, characterId: r.characterId, alive: true, snaps: [], deathShown: false, hops: 0 });
    }
  }

  get alive(): boolean {
    return this.world.alive;
  }

  /** The race clock in ticks (fractional; negative during the countdown). */
  clock(now: number): number {
    return (now - this.startAtLocal) / TICK_MS;
  }

  /** Interpolation between the world's last two ticks for drawing. */
  alpha(now: number): number {
    return Math.min(1, Math.max(0, this.clock(now) - this.world.tick));
  }

  /**
   * Steps the world up to the race clock. `hop(tickTime)` decides each own-player tick (the
   * caller consumes input up to that local time); `onTick(hop)` runs after each alive step.
   */
  advance(now: number, hop: (tickTime: number, w: WorldState) => boolean, onTick: (hop: boolean) => void): void {
    const target = Math.floor(this.clock(now));
    const w = this.world;
    for (let n = 0; w.tick < target && n < MAX_CATCH_UP; n++) {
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

  /** Marks who is alive from the room list (covers deaths the snapshots missed). */
  setAlive(players: PlayerInfo[]): void {
    for (const r of this.remotes.values()) {
      const p = players.find((q) => q.id === r.id);
      if (!p || !p.alive) r.alive = false;
    }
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

  /** Names bar entries in join order: alive or not, and which one is you. */
  names(): { name: string; alive: boolean; me: boolean }[] {
    return this.order.map((o) => ({
      name: o.name,
      me: o.id === this.myId,
      alive: o.id === this.myId ? this.world.alive : (this.remotes.get(o.id)?.alive ?? false),
    }));
  }
}

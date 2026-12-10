import { describe, expect, it } from 'vitest';
import { TICK_MS } from '../src/config';
import { MpRace, REMOTE_DELAY_TICKS, WATCH_SWITCH_MS } from '../src/mp/race';
import { ServerClock } from '../src/net/clock';
import { createWorld, spectateStep, step } from '../src/sim/world';
import { botRun } from '../src/sim/bot';

describe('spectating', () => {
  it('keeps the course identical to a player still flying on the same seed', () => {
    const seed = 123456;
    const flying = createWorld({ seed, assist: false, easyStart: false });
    const dead = createWorld({ seed, assist: false, easyStart: false });
    // The second player dies at once (never hops); the bot keeps the first one alive.
    const presses = new Set(botRun({ seed, assist: false, easyStart: false }, 40).presses);
    for (let t = 1; t <= 3000; t++) {
      step(flying, presses.has(t));
      if (dead.alive) step(dead, false);
      else spectateStep(dead);
      if (!flying.alive) break;
      expect(dead.tick).toBe(flying.tick);
      expect(dead.scroll).toBe(flying.scroll);
      expect(dead.nextIndex).toBe(flying.nextIndex);
    }
    expect(dead.alive).toBe(false);
    expect(flying.tick).toBeGreaterThan(600);
  });
});

describe('server clock', () => {
  it('keeps the offset of the shortest round trip', () => {
    const c = new ServerClock();
    c.sample(100, 5_000_120, 160); // rtt 60, offset 4_999_990
    c.sample(200, 5_000_300, 400); // rtt 200: ignored
    c.sample(500, 5_000_515, 520); // rtt 20, offset 5_000_005
    expect(c.offset).toBe(5_000_005);
    expect(c.toLocal(5_001_005)).toBe(1000);
    expect(c.toServer(1000)).toBe(5_001_005);
  });
});

describe('race', () => {
  const racers = [
    { id: 'p1', name: 'ANA', characterId: 'bia', ready: true, host: true, alive: true, racing: true, mic: false },
    { id: 'p2', name: 'BETO', characterId: 'biel', ready: true, host: false, alive: true, racing: true, mic: false },
  ];
  const three = [...racers, { id: 'p3', name: 'CAIO', characterId: 'bia', ready: true, host: false, alive: true, racing: true, mic: false }];

  it('follows the shared clock, not frames, and spectates after death', () => {
    const race = new MpRace(42, 1000, racers, 'p1');
    race.advance(1000 + 30 * TICK_MS + 1, () => false, () => {});
    expect(race.world.tick).toBe(30);
    expect(race.alive).toBe(true);
    // No hops: dead in under 100 ticks, but the course keeps going with the clock, running
    // REMOTE_DELAY_TICKS behind it once you're out (in step with the others drawn), and
    // catching up at most 300 ticks per frame.
    race.advance(1000 + 100 * TICK_MS, () => false, () => {});
    expect(race.alive).toBe(false);
    expect(race.myDeathTick).toBeLessThan(100 - REMOTE_DELAY_TICKS);
    expect(race.world.tick).toBe(100 - REMOTE_DELAY_TICKS);
    race.advance(1000 + 600 * TICK_MS, () => false, () => {});
    expect(race.world.tick).toBe(100 - REMOTE_DELAY_TICKS + 300);
    race.advance(1000 + 600 * TICK_MS, () => false, () => {});
    expect(race.world.tick).toBe(600 - REMOTE_DELAY_TICKS);
    expect(race.names()).toEqual([
      { name: 'ANA', me: true, state: 'dead', watched: false },
      { name: 'BETO', me: false, state: 'alive', watched: false },
    ]);
  });

  it('interpolates other players between snapshots and counts hops', () => {
    const race = new MpRace(42, 0, racers, 'p1');
    race.addStates([{ id: 'p2', tick: 10, y: 100, vy: 2, alive: true, score: 0 }]);
    race.addStates([{ id: 'p2', tick: 14, y: 120, vy: -4, alive: true, score: 1 }]);
    const r = race.remotes.get('p2')!;
    expect(race.remoteAt(r, 12)!.y).toBe(110);
    expect(race.remoteScoreAt(r, 12)).toBe(0);
    expect(race.remoteScoreAt(r, 14)).toBe(1);
    expect(r.hops).toBe(1);
    race.addStates([{ id: 'p2', tick: 18, y: 130, vy: 1, alive: false, score: 1 }]);
    expect(r.alive).toBe(false);
  });

  it('lets a player who is not racing watch from the start, on the shared clock', () => {
    const race = new MpRace(42, 1000, racers, 'p9');
    expect(race.spectator).toBe(true);
    expect(race.alive).toBe(false);
    expect(race.remotes.size).toBe(2);
    race.advance(1000 + 200 * TICK_MS, () => true, () => {
      throw new Error('a spectator never steps a player');
    });
    expect(race.world.tick).toBe(200 - REMOTE_DELAY_TICKS);
    expect(race.myDeathTick).toBeNull();
  });

  it('switches the watched player over the living ones, and away from one who died', () => {
    const race = new MpRace(42, 0, three, 'p1');
    race.ensureWatch(0);
    expect(race.watchId).toBe('p2');
    expect(race.watchNext(1)).toBe(true);
    expect(race.watchId).toBe('p3');
    expect(race.watchNext(1)).toBe(true);
    expect(race.watchId).toBe('p2'); // wraps, skipping yourself
    expect(race.watchNext(-1)).toBe(true);
    expect(race.watchId).toBe('p3');
    race.addStates([{ id: 'p3', tick: 50, y: 100, vy: 0, alive: false, score: 2 }]);
    race.ensureWatch(1000); // the death is shown for a moment first
    expect(race.watchId).toBe('p3');
    race.ensureWatch(1000 + WATCH_SWITCH_MS);
    expect(race.watchId).toBe('p2');
    expect(race.watchNext(1)).toBe(false); // nobody else alive
    expect(race.names().find((n) => n.name === 'BETO')!.watched).toBe(true);
  });

  it('lists the players waiting for the next round after the racers', () => {
    const race = new MpRace(42, 0, racers, 'p1');
    race.setRoom([...racers, { id: 'p4', name: 'DUDA', characterId: 'bia', ready: false, host: false, alive: false, racing: false, mic: false }]);
    expect(race.names().map((n) => `${n.name}:${n.state}`)).toEqual(['ANA:alive', 'BETO:alive', 'DUDA:waiting']);
  });
});

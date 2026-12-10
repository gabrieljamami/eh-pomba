import { describe, expect, it } from 'vitest';
import { TICK_MS } from '../src/config';
import { MpRace } from '../src/mp/race';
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
    { id: 'p1', name: 'ANA', characterId: 'bia', ready: true, host: true, alive: true },
    { id: 'p2', name: 'BETO', characterId: 'biel', ready: true, host: false, alive: true },
  ];

  it('follows the shared clock, not frames, and spectates after death', () => {
    const race = new MpRace(42, 1000, racers, 'p1');
    race.advance(1000 + 100 * TICK_MS, () => false, () => {});
    expect(race.world.tick).toBe(100);
    // No hops: dead well before 10 s, but the course keeps going to the clock (catching up at
    // most 300 ticks per frame).
    race.advance(1000 + 600 * TICK_MS, () => false, () => {});
    expect(race.world.tick).toBe(400);
    race.advance(1000 + 600 * TICK_MS, () => false, () => {});
    expect(race.alive).toBe(false);
    expect(race.world.tick).toBe(600);
    expect(race.myDeathTick).toBeLessThan(600);
    expect(race.names()).toEqual([{ name: 'ANA', me: true, alive: false }, { name: 'BETO', me: false, alive: true }]);
  });

  it('interpolates other players between snapshots and counts hops', () => {
    const race = new MpRace(42, 0, racers, 'p1');
    race.addStates([{ id: 'p2', tick: 10, y: 100, vy: 2, alive: true }]);
    race.addStates([{ id: 'p2', tick: 14, y: 120, vy: -4, alive: true }]);
    const r = race.remotes.get('p2')!;
    expect(race.remoteAt(r, 12)!.y).toBe(110);
    expect(r.hops).toBe(1);
    race.addStates([{ id: 'p2', tick: 18, y: 130, vy: 1, alive: false }]);
    expect(r.alive).toBe(false);
  });
});

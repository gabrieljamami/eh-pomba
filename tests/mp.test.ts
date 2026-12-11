import { describe, expect, it } from 'vitest';
import { INVULN_TICKS, RESPAWN_TICKS, TICK_MS } from '../src/config';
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
      { name: 'ANA', me: true, state: 'dead', watched: false, score: 0 },
      { name: 'BETO', me: false, state: 'alive', watched: false, score: 0 },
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

describe('vaquinha race', () => {
  const racers = [
    { id: 'p1', name: 'ANA', characterId: 'bia', ready: true, host: true, alive: true, racing: true, mic: false },
    { id: 'p2', name: 'BETO', characterId: 'biel', ready: true, host: false, alive: true, racing: true, mic: false },
  ];
  const at = (tick: number) => 1000 + tick * TICK_MS;

  it('waits where it died, respawns RESPAWN_TICKS later at the same course tick, then runs lagged', () => {
    const race = new MpRace(42, 1000, racers, 'p1', 'vaquinha', 2);
    race.advance(at(150), () => false, () => {});
    expect(race.alive).toBe(false);
    expect(race.respawning).toBe(true);
    expect(race.deaths).toBe(1);
    const d = race.myDeathTick!;
    expect(race.world.tick).toBe(d); // the course waits
    expect(race.onLife('p1', 1, 1, true, at(d + 10))).toBe(true);
    race.advance(at(d + 100), () => false, () => {});
    expect(race.world.tick).toBe(d);
    expect(race.respawnAt).toBeCloseTo(at(d + RESPAWN_TICKS));
    let back = false;
    race.advance(at(d + RESPAWN_TICKS) + 1, () => false, () => {}, () => (back = true));
    expect(back).toBe(true);
    expect(race.alive).toBe(true);
    expect(race.world.tick).toBe(d); // same point of the course
    expect(race.lag).toBe(RESPAWN_TICKS);
    expect(race.world.invulnUntil).toBe(d + INVULN_TICKS);
    race.advance(at(d + RESPAWN_TICKS + 30) + 1, () => false, () => {});
    expect(race.world.tick).toBe(d + 30);
    expect(race.currentLag(at(d + RESPAWN_TICKS + 30))).toBe(RESPAWN_TICKS);
  });

  it('comes back with the lag the server picked (clear of the others)', () => {
    const race = new MpRace(42, 1000, racers, 'p1', 'vaquinha', 2);
    race.advance(at(150), () => false, () => {});
    const d = race.myDeathTick!;
    race.onLife('p1', 1, 1, true, at(d + 10), undefined, RESPAWN_TICKS + 45);
    expect(race.respawnAt).toBeCloseTo(at(d + RESPAWN_TICKS + 45));
    race.advance(at(d + RESPAWN_TICKS + 30), () => false, () => {});
    expect(race.alive).toBe(false); // the usual wait is over, but not the server's
    race.advance(at(d + RESPAWN_TICKS + 45) + 1, () => false, () => {});
    expect(race.alive).toBe(true);
    expect(race.lag).toBe(RESPAWN_TICKS + 45);
    expect(race.world.tick).toBe(d);
  });

  it('respawns at once when the life is granted after the wait', () => {
    const race = new MpRace(42, 1000, racers, 'p1', 'vaquinha', 2);
    race.advance(at(150), () => false, () => {});
    const d = race.myDeathTick!;
    race.onLife('p1', 1, 1, true, at(d + RESPAWN_TICKS + 60));
    expect(race.respawnAt).toBe(at(d + RESPAWN_TICKS + 60));
  });

  it('is out when the pool is empty, and then watches', () => {
    const race = new MpRace(42, 1000, racers, 'p1', 'vaquinha', 0);
    race.advance(at(200), () => false, () => {});
    race.onLife('p1', 0, 0, false, at(200));
    expect(race.out).toBe(true);
    expect(race.respawning).toBe(false);
    expect(race.names()[0].state).toBe('dead');
  });

  it('places a lagged player behind you on the course, and the course is the same for everyone', () => {
    const race = new MpRace(42, 1000, racers, 'p1', 'vaquinha', 2);
    const solo = createWorld({ seed: 42, assist: false, easyStart: false });
    for (let t = 0; t < 500; t++) spectateStep(solo);
    expect(race.scrollAt(500)).toBe(solo.scroll);
    const beto = race.remotes.get('p2')!;
    race.addStates([{ id: 'p2', tick: 320, lag: 180, y: 150, vy: 0, alive: true, score: 3 }]);
    expect(race.remoteLag(beto)).toBe(180);
    // You at course tick 500 (clock 500): BETO is at course tick 320, well to your left.
    const dx = race.remoteOffset(beto, at(500), 500);
    expect(dx).toBeCloseTo(race.scrollAt(320) - race.scrollAt(500));
    expect(dx).toBeLessThan(-100);
    // In Normal with the same start: the same course tick, no offset.
    const normal = new MpRace(42, 1000, racers, 'p1');
    expect(normal.remoteOffset(normal.remotes.get('p2')!, at(500), 500)).toBe(0);
  });

  it('shows a respawning player in orange and brings them back', () => {
    const race = new MpRace(42, 1000, racers, 'p1', 'vaquinha', 2);
    race.addStates([{ id: 'p2', tick: 100, lag: 0, y: 150, vy: 0, alive: false, score: 1 }]);
    expect(race.names()[1].state).toBe('respawn');
    race.addStates([{ id: 'p2', tick: 101, lag: 180, y: 150, vy: 0, alive: true, score: 1 }]);
    expect(race.names()[1].state).toBe('alive');
    race.onLife('p2', 0, 2, false, at(400));
    expect(race.names()[1].state).toBe('dead');
  });
});

describe('staggered start', () => {
  const racers = [
    { id: 'p1', name: 'ANA', characterId: 'bia', ready: true, host: true, alive: true, racing: true, mic: false },
    { id: 'p2', name: 'BETO', characterId: 'biel', ready: true, host: false, alive: true, racing: true, mic: false },
  ];
  const at = (tick: number) => 1000 + tick * TICK_MS;

  it('holds the own course at its start until the own start tick, then runs lagged', () => {
    const race = new MpRace(42, 1000, racers, 'p1', 'normal', 0, false, null, { p1: 45, p2: 0 });
    expect(race.lag).toBe(45);
    expect(race.ownStartLocal).toBeCloseTo(at(45));
    race.advance(at(40), () => true, () => {});
    expect(race.world.tick).toBe(0);
    expect(race.started(at(40))).toBe(false);
    expect(race.started(at(45))).toBe(true);
    race.advance(at(45 + 30) + 1, () => false, () => {});
    expect(race.world.tick).toBe(30);
    expect(race.currentLag(at(75))).toBe(45);
    // The own hop times are on the race clock: tick 1 of the course is clock tick 46.
    const times: number[] = [];
    const r2 = new MpRace(42, 1000, racers, 'p1', 'normal', 0, false, null, { p1: 45 });
    r2.advance(at(47) + 1, (t) => (times.push(t), false), () => {});
    expect(times[0]).toBeCloseTo(at(46));
  });

  it('draws a player who set off earlier ahead of you in Normal, and one who set off later behind', () => {
    const race = new MpRace(42, 1000, racers, 'p1', 'normal', 0, false, null, { p1: 45, p2: 0 });
    const beto = race.remotes.get('p2')!;
    expect(race.remoteLag(beto)).toBe(0); // before any snapshot: its start
    const dx = race.remoteOffset(beto, at(300), 300 - 45);
    expect(dx).toBeCloseTo(race.scrollAt(300) - race.scrollAt(255));
    expect(dx).toBeGreaterThan(40);
    const other = new MpRace(42, 1000, racers, 'p2', 'normal', 0, false, null, { p1: 45, p2: 0 });
    const ana = other.remotes.get('p1')!;
    expect(other.remoteOffset(ana, at(300), 300)).toBeLessThan(-40);
  });

  it('goes back on the course to watch a player who set off later, in Normal', () => {
    const race = new MpRace(42, 1000, racers, 'p1', 'normal', 0, false, null, { p1: 0, p2: 90 });
    race.advance(at(200), () => false, () => {}); // never hops: dies early
    expect(race.alive).toBe(false);
    race.addStates([{ id: 'p2', tick: 150, lag: 90, y: 150, vy: 0, alive: true, score: 1 }]);
    race.ensureWatch(at(400));
    expect(race.watchId).toBe('p2');
    race.advance(at(400), () => false, () => {});
    expect(race.world.tick).toBe(400 - REMOTE_DELAY_TICKS - 90);
  });
});

describe('team race', () => {
  const p = (id: string, team: 'red' | 'blue') => ({
    id, name: id.toUpperCase(), characterId: 'bia', ready: true, host: id === 'p1', alive: true, racing: true, mic: false, team,
  });
  const racers = [p('p1', 'red'), p('p2', 'red'), p('p3', 'blue')];

  it('follows the own team\'s pool of lives', () => {
    const race = new MpRace(42, 1000, racers, 'p1', 'vaquinha', 3, true, { red: 2, blue: 1 });
    expect(race.viewTeam).toBe('red');
    expect(race.pool).toBe(2);
    race.onLife('p3', 0, 1, true, 2000, 'blue'); // the other team's life: not ours
    expect(race.pool).toBe(2);
    expect(race.pools).toEqual({ red: 2, blue: 0 });
    race.onLife('p2', 1, 1, true, 2000, 'red');
    expect(race.pool).toBe(1);
  });

  it('shows the watched player\'s team pool to a spectator, and every name\'s team', () => {
    const race = new MpRace(42, 1000, racers, 'p9', 'vaquinha', 3, true, { red: 2, blue: 1 });
    race.watchId = 'p3';
    expect(race.viewTeam).toBe('blue');
    expect(race.pool).toBe(1);
    race.setRoom([...racers, { ...p('p9', 'blue'), racing: false }]);
    expect(race.names().map((n) => n.team)).toEqual(['red', 'red', 'blue', 'blue']);
  });

  it('carries no team outside team rooms', () => {
    const race = new MpRace(42, 1000, racers, 'p1', 'vaquinha', 3);
    expect(race.viewTeam).toBeUndefined();
    expect(race.names().every((n) => n.team === undefined)).toBe(true);
    race.onLife('p3', 2, 1, true, 2000);
    expect(race.pool).toBe(2);
  });
});

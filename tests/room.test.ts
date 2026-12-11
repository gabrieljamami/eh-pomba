import { describe, expect, it } from 'vitest';
import { RoomCore, rank, rankVaquinha, teamTotals, type Conn } from '../server/src/roomCore';
import { RESPAWN_TICKS } from '../src/config';
import {
  COUNTDOWN_MS, MAX_PLAYERS, parseClientMsg, RTC_BURST, RTC_MAX, SILENCE_MS, START_MARGIN_MS, START_STAGGER_TICKS, teamWinner, type Mode, type ServerMsg,
  type Team,
} from '../src/net/protocol';
import { cleanChat, cleanCode, cleanName, filterTyping } from '../src/net/text';

class FakeConn implements Conn {
  sent: ServerMsg[] = [];
  closed: string | null = null;
  send(m: ServerMsg) {
    this.sent.push(m);
  }
  close(_c: number, reason: string) {
    this.closed = reason;
  }
  last<T extends ServerMsg['t']>(t: T): Extract<ServerMsg, { t: T }> | undefined {
    return [...this.sent].reverse().find((m) => m.t === t) as Extract<ServerMsg, { t: T }> | undefined;
  }
}

function setup(n: number, mode: Mode = 'normal', teams = false) {
  let now = 1_000_000;
  const room = new RoomCore('ABCDE', () => now, () => 0.5, mode, teams);
  const conns: FakeConn[] = [];
  const ids: string[] = [];
  for (let k = 0; k < n; k++) {
    const c = new FakeConn();
    conns.push(c);
    ids.push(room.join(c, { t: 'hello', clientId: `c${k}`, name: `jogador ${k}`, characterId: 'bia' })!);
  }
  return { room, conns, ids, advance: (ms: number) => (now += ms), now: () => now };
}

function readyAll(room: RoomCore, ids: string[]) {
  for (const id of ids) room.message(id, { t: 'ready', ready: true });
}

describe('text filter', () => {
  it('uppercases and keeps only font characters', () => {
    expect(filterTyping('joão_ñ ü@#é', 20)).toBe('JOÃO-N UÉ');
    expect(cleanName('  ana   maria  luiza ')).toBe('ANA MARIA');
    expect(cleanChat('olá!! 😀 tudo bem?')).toBe('OLÁ!! TUDO BEM?');
    expect(cleanCode('ab0c-d1e9z')).toBe('ABCDE');
  });
});

describe('room lobby', () => {
  it('rejects an 11th player', () => {
    const { room } = setup(MAX_PLAYERS);
    const c = new FakeConn();
    expect(room.join(c, { t: 'hello', clientId: 'x', name: 'x', characterId: 'bia' })).toBeNull();
    expect(c.last('error')?.code).toBe('FULL');
    expect(room.size).toBe(MAX_PLAYERS);
  });

  it('requires a name', () => {
    const { room } = setup(0);
    const c = new FakeConn();
    expect(room.join(c, { t: 'hello', clientId: 'x', name: ' 😀 ', characterId: 'bia' })).toBeNull();
    expect(c.last('error')?.code).toBe('BAD_NAME');
  });

  it('lets characters repeat and makes the first player host', () => {
    const { conns } = setup(3);
    const players = conns[2].last('room')!.room.players;
    expect(players.map((p) => p.characterId)).toEqual(['bia', 'bia', 'bia']);
    expect(players.map((p) => p.host)).toEqual([true, false, false]);
  });

  it('only starts for the host, with everyone ready and 2+ players', () => {
    const solo = setup(1);
    readyAll(solo.room, solo.ids);
    solo.room.message(solo.ids[0], { t: 'start' });
    expect(solo.room.phase).toBe('lobby');

    const { room, ids } = setup(3);
    room.message(ids[0], { t: 'ready', ready: true });
    room.message(ids[1], { t: 'ready', ready: true });
    room.message(ids[0], { t: 'start' });
    expect(room.phase).toBe('lobby'); // player 3 not ready
    room.message(ids[2], { t: 'ready', ready: true });
    room.message(ids[1], { t: 'start' });
    expect(room.phase).toBe('lobby'); // not the host
    room.message(ids[0], { t: 'start' });
    expect(room.phase).toBe('racing');
  });

  it('kicks (host only) and blocks the kicked client from rejoining', () => {
    const { room, conns, ids } = setup(3);
    room.message(ids[1], { t: 'kick', id: ids[2] });
    expect(room.size).toBe(3);
    room.message(ids[0], { t: 'kick', id: ids[2] });
    expect(room.size).toBe(2);
    expect(conns[2].last('error')?.code).toBe('KICKED');
    const again = new FakeConn();
    expect(room.join(again, { t: 'hello', clientId: 'c2', name: 'volta', characterId: 'biel' })).toBeNull();
    expect(again.last('error')?.code).toBe('KICKED');
  });

  it('passes host to the oldest remaining player', () => {
    const { room, conns, ids } = setup(3);
    room.leave(ids[0]);
    expect(conns[1].last('room')!.room.players.find((p) => p.host)?.id).toBe(ids[1]);
  });

  it('filters and rate-limits chat, and replays it to joiners', () => {
    const { room, conns, ids } = setup(2);
    room.message(ids[0], { t: 'chat', text: 'oi 1' });
    room.message(ids[0], { t: 'chat', text: 'oi 2' });
    room.message(ids[0], { t: 'chat', text: 'oi 3' }); // over the burst limit
    expect(conns[1].sent.filter((m) => m.t === 'chat').map((m) => (m as any).msg.text)).toEqual(['OI 1', 'OI 2']);
    const c = new FakeConn();
    room.join(c, { t: 'hello', clientId: 'new', name: 'novo', characterId: 'bia' });
    expect(c.last('welcome')!.chat.length).toBe(2);
  });
});

describe('room race', () => {
  function race(n: number) {
    const s = setup(n);
    readyAll(s.room, s.ids);
    s.room.message(s.ids[0], { t: 'start' });
    return s;
  }

  it('sends one seed and start time to everyone', () => {
    const { conns, now } = race(3);
    const starts = conns.map((c) => c.last('start')!);
    expect(new Set(starts.map((s) => s.seed)).size).toBe(1);
    expect(starts[0].startAt).toBe(now() + START_MARGIN_MS + COUNTDOWN_MS);
    expect(COUNTDOWN_MS).toBe(3000);
  });

  it('lets a player join mid-race to watch, shown as waiting to the others', () => {
    const { room, conns, ids } = race(2);
    const c = new FakeConn();
    const id = room.join(c, { t: 'hello', clientId: 'late', name: 'tarde', characterId: 'bia' })!;
    expect(id).not.toBeNull();
    const w = c.last('welcome')!;
    expect(w.race?.seed).toBe(conns[0].last('start')!.seed);
    expect(w.race?.racers.map((p) => p.id)).toEqual(ids);
    const me = conns[0].last('room')!.room.players.find((p) => p.id === id)!;
    expect(me.racing).toBe(false);
    expect(me.alive).toBe(false);
    // The race still ends when the racers are out.
    room.message(ids[0], { t: 'died', tick: 10, score: 0 });
    room.message(ids[1], { t: 'died', tick: 20, score: 0 });
    expect(room.phase).toBe('lobby');
    expect(c.last('results')!.ranking.map((r) => r.id)).toEqual([ids[1], ids[0]]);
  });

  it('counts a racer who reloads mid-race as dead', () => {
    const { room, ids } = race(2);
    room.join(new FakeConn(), { t: 'hello', clientId: 'c1', name: 'volta', characterId: 'bia' });
    expect(room.deathTicks()[ids[1]]).not.toBe(Infinity);
    expect(room.phase).toBe('racing');
  });

  it('runs until the last one dies, ranks by death tick, then shows the results', () => {
    const { room, conns, ids, advance } = race(4);
    advance(START_MARGIN_MS + COUNTDOWN_MS + 10_000);
    room.message(ids[1], { t: 'died', tick: 100, score: 3 });
    room.message(ids[2], { t: 'died', tick: 300, score: 9 });
    room.message(ids[3], { t: 'died', tick: 300, score: 9 });
    expect(room.phase).toBe('racing'); // player 0 still alive
    room.message(ids[0], { t: 'died', tick: 500, score: 14 });
    const res = conns[0].last('results')!.ranking;
    expect(res.map((r) => [r.id, r.place])).toEqual([[ids[0], 1], [ids[2], 2], [ids[3], 2], [ids[1], 4]]);
    expect(res[0].name).toBe('JOGADOR 0');
    expect(res[0].characterId).toBe('bia');
    expect(room.phase).toBe('lobby'); // back to the room
    expect(room.ranking).toEqual(res);
    expect(conns[0].last('room')!.room.players.every((p) => !p.ready)).toBe(true);
  });

  it('counts a silent or disconnected racer as dead', () => {
    const { room, conns, ids, advance } = race(3);
    advance(START_MARGIN_MS + COUNTDOWN_MS + 1000);
    room.message(ids[0], { t: 'state', tick: 60, y: 100, vy: 0, alive: true, score: 0 });
    room.message(ids[1], { t: 'state', tick: 60, y: 100, vy: 0, alive: true, score: 0 });
    room.leave(ids[2]);
    advance(SILENCE_MS - 1000);
    room.message(ids[0], { t: 'state', tick: 300, y: 100, vy: 0, alive: true, score: 2 });
    advance(1500);
    room.flush(); // player 1 silent for > SILENCE_MS
    expect(room.phase).toBe('racing');
    room.message(ids[0], { t: 'died', tick: 400, score: 3 });
    const res = conns[0].last('results')!.ranking;
    expect(res[0].id).toBe(ids[0]);
    expect(res.map((r) => r.id)).toContain(ids[2]); // left mid-race, still ranked
  });

  it('staggers the start: one slot per racer, START_STAGGER_TICKS apart, the same for everyone and late joiners', () => {
    const { room, conns, ids } = race(4);
    const starts = conns[0].last('start')!.starts!;
    expect(Object.keys(starts).sort()).toEqual([...ids].sort());
    expect(Object.values(starts).sort((a, b) => a - b)).toEqual([0, 1, 2, 3].map((k) => k * START_STAGGER_TICKS));
    expect(START_STAGGER_TICKS).toBe(45); // 0.75 s
    for (const c of conns) expect(c.last('start')!.starts).toEqual(starts);
    const late = new FakeConn();
    room.join(late, { t: 'hello', clientId: 'late', name: 'tarde', characterId: 'bia' });
    expect(late.last('welcome')!.race!.starts).toEqual(starts);
  });

  it('draws the start order at random', () => {
    const order = (random: () => number) => {
      const room = new RoomCore('ABCDE', () => 0, random);
      const ids = [0, 1, 2].map((k) => room.join(new FakeConn(), { t: 'hello', clientId: `c${k}`, name: `j ${k}`, characterId: 'bia' })!);
      readyAll(room, ids);
      room.message(ids[0], { t: 'start' });
      const conn = new FakeConn();
      room.join(conn, { t: 'hello', clientId: 'w', name: 'w', characterId: 'bia' });
      const starts = conn.last('welcome')!.race!.starts!;
      return ids.map((id) => starts[id] / START_STAGGER_TICKS);
    };
    expect(order(() => 0.999)).toEqual([0, 1, 2]); // every swap with itself: join order
    expect(order(() => 0)).toEqual([2, 0, 1]); // Fisher-Yates with j = 0 each time
  });

  it('relays the lag (the staggered start) in Normal too', () => {
    const { room, conns, ids, advance } = race(2);
    advance(START_MARGIN_MS + COUNTDOWN_MS + 100);
    room.message(ids[1], { t: 'state', tick: 0, y: 150, vy: 0, alive: true, score: 0, lag: 45 });
    room.flush();
    expect(conns[0].last('states')!.list[0]).toMatchObject({ id: ids[1], tick: 0, lag: 45 });
  });

  it('counts a silent racer\'s death on its own course, from its staggered start', () => {
    const { room, conns, ids, advance } = race(2);
    const starts = conns[0].last('start')!.starts!;
    const late = ids.find((id) => starts[id] === START_STAGGER_TICKS)!;
    const other = ids.find((id) => id !== late)!;
    advance(START_MARGIN_MS + COUNTDOWN_MS + SILENCE_MS + 100);
    room.message(other, { t: 'state', tick: 300, y: 100, vy: 0, alive: true, score: 2 });
    room.flush(); // `late` never sent anything
    // The clock is at tick 306; its course set off 45 ticks later: 261 (not 300, the silence cap).
    expect(room.deathTicks()[late]).toBe(306 - START_STAGGER_TICKS);
  });

  it('relays states in batches', () => {
    const { room, conns, ids, advance } = race(2);
    advance(START_MARGIN_MS + COUNTDOWN_MS + 100);
    room.message(ids[0], { t: 'state', tick: 6, y: 150, vy: -2, alive: true, score: 0 });
    room.message(ids[1], { t: 'state', tick: 6, y: 170, vy: 1, alive: true, score: 2 });
    room.flush();
    expect(conns[0].last('states')!.list.map((s) => [s.y, s.score])).toEqual([[150, 0], [170, 2]]);
  });
});

describe('after a race', () => {
  /** A finished race: n players back in the lobby. */
  function finished(n: number) {
    const s = setup(n);
    readyAll(s.room, s.ids);
    s.room.message(s.ids[0], { t: 'start' });
    s.advance(START_MARGIN_MS + COUNTDOWN_MS + 1000);
    s.ids.forEach((id, k) => s.room.message(id, { t: 'died', tick: 10 + k, score: k }));
    expect(s.room.phase).toBe('lobby');
    return s;
  }

  it('goes back to the lobby: everyone gets ready again and the host starts', () => {
    const { room, conns, ids } = finished(3);
    expect(conns[0].last('room')!.room.players.every((p) => !p.ready && p.racing)).toBe(true);
    room.message(ids[0], { t: 'start' });
    expect(room.phase).toBe('lobby'); // nobody ready yet
    readyAll(room, ids);
    room.message(ids[1], { t: 'start' }); // not the host
    expect(room.phase).toBe('lobby');
    room.message(ids[0], { t: 'start' });
    expect(room.phase).toBe('racing');
    expect(conns[0].last('start')!.racers.map((p) => p.id)).toEqual(ids);
  });

  it('lets players change character for the next race, but not during one', () => {
    const { room, conns, ids } = finished(2);
    room.message(ids[1], { t: 'character', characterId: 'biel' });
    expect(conns[0].last('room')!.room.players[1].characterId).toBe('biel');
    expect(room.ranking.find((r) => r.id === ids[1])!.characterId).toBe('bia'); // the last race keeps its own
    readyAll(room, ids);
    room.message(ids[0], { t: 'start' });
    expect(conns[0].last('start')!.racers.map((p) => p.characterId)).toEqual(['bia', 'biel']);
    room.message(ids[0], { t: 'character', characterId: 'cayo' });
    expect(conns[1].last('room')!.room.players[0].characterId).toBe('bia');
  });

  it('lets a player join the lobby then and race next', () => {
    const { room, ids } = finished(2);
    const c = new FakeConn();
    const id = room.join(c, { t: 'hello', clientId: 'new', name: 'novo', characterId: 'biel' })!;
    expect(c.last('welcome')!.race).toBeUndefined();
    readyAll(room, [...ids, id]);
    room.message(ids[0], { t: 'start' });
    expect(c.last('start')!.racers.map((p) => p.id)).toContain(id);
  });
});

describe('vaquinha', () => {
  /** A Vaquinha race under way with n players. */
  function race(n: number) {
    const s = setup(n, 'vaquinha');
    readyAll(s.room, s.ids);
    s.room.message(s.ids[0], { t: 'start' });
    s.advance(START_MARGIN_MS + COUNTDOWN_MS + 5000);
    const die = (k: number, n: number, score = 0) => s.room.message(s.ids[k], { t: 'died', tick: 100 * n, score, n });
    return { ...s, die };
  }

  it('lets only the host change the mode, and only between races', () => {
    const { room, conns, ids, advance } = setup(2);
    room.message(ids[1], { t: 'mode', mode: 'vaquinha' });
    expect(room.mode).toBe('normal');
    room.message(ids[0], { t: 'mode', mode: 'vaquinha' });
    expect(room.mode).toBe('vaquinha');
    expect(conns[1].last('room')!.room.mode).toBe('vaquinha');
    readyAll(room, ids);
    room.message(ids[0], { t: 'start' });
    expect(conns[1].last('start')).toMatchObject({ mode: 'vaquinha', pool: 2 });
    advance(START_MARGIN_MS + COUNTDOWN_MS + 1000);
    room.message(ids[0], { t: 'mode', mode: 'normal' }); // mid-race: refused
    expect(room.mode).toBe('vaquinha');
    room.message(ids[0], { t: 'died', tick: 10, score: 0, n: 1 });
    room.message(ids[1], { t: 'died', tick: 10, score: 0, n: 1 });
    room.message(ids[0], { t: 'died', tick: 20, score: 0, n: 2 });
    room.message(ids[1], { t: 'died', tick: 20, score: 0, n: 2 });
    expect(conns[0].last('results')).toBeTruthy();
    room.message(ids[0], { t: 'mode', mode: 'normal' }); // back in the lobby: for the next race
    expect(room.mode).toBe('normal');
    expect(parseClientMsg(JSON.stringify({ t: 'mode', mode: 'x' }))).toBeNull();
  });

  it('starts with one life per racer, in the room info and the start message', () => {
    const { room, conns } = race(3);
    expect(conns[1].last('start')).toMatchObject({ mode: 'vaquinha', pool: 3 });
    expect(conns[1].last('room')!.room).toMatchObject({ mode: 'vaquinha', pool: 3 });
    expect(room.pool).toBe(3);
  });

  it('takes a life per death (anyone, any number of times), then eliminates', () => {
    const { room, conns, ids, die } = race(2);
    die(1, 1);
    // Its lag: the staggered start (45: second of two) plus the respawn wait.
    expect(conns[0].last('life')).toEqual({ t: 'life', id: ids[1], name: 'JOGADOR 1', pool: 1, used: 1, respawn: true, lag: 45 + RESPAWN_TICKS });
    die(1, 1); // the same death again: ignored
    expect(room.pool).toBe(1);
    die(1, 2);
    expect(conns[0].last('life')).toMatchObject({ id: ids[1], pool: 0, used: 2, respawn: true });
    expect(conns[0].last('room')!.room.players[1].alive).toBe(true); // still racing
    die(1, 3, 4);
    expect(conns[0].last('life')).toMatchObject({ id: ids[1], respawn: false });
    expect(conns[0].last('room')!.room.players[1].alive).toBe(false);
    expect(room.phase).toBe('racing');
  });

  it('brings a respawn back clear of every other racer (START_STAGGER_TICKS apart)', () => {
    const { room, conns, ids, die } = race(3);
    // Racer 0 set off first (lag 0); the others fly with lags 200 and 270 (e.g. after respawns).
    expect(conns[0].last('start')!.starts![ids[0]]).toBe(0);
    room.message(ids[1], { t: 'state', tick: 50, y: 100, vy: 0, alive: true, score: 0, lag: 200 });
    room.message(ids[2], { t: 'state', tick: 50, y: 100, vy: 0, alive: true, score: 0, lag: 270 });
    // 0 + RESPAWN_TICKS = 180 is within 45 of 200; 245 is within 45 of 270; 315 is clear.
    die(0, 1);
    expect(conns[0].last('life')!.lag).toBe(315);
    // Racer 1 dies too: 200 + 180 = 380 is clear of 270 and of racer 0's coming 315.
    die(1, 1);
    expect(conns[0].last('life')!.lag).toBe(380);
    // A racer waiting to respawn keeps the lag it was given, whatever it reports meanwhile.
    room.message(ids[0], { t: 'state', tick: 100, y: 100, vy: 0, alive: false, score: 0, lag: 400 });
    room.message(ids[2], { t: 'died', tick: 300, score: 0, n: 1 });
    // 270 + 180 = 450: clear of 315 and 380.
    expect(conns[0].last('life')!.lag).toBe(450);
  });

  it('ignores alive: false in states (waiting to respawn) and relays the lag', () => {
    const { room, conns, ids } = race(2);
    room.message(ids[1], { t: 'state', tick: 300, y: 100, vy: 0, alive: false, score: 2, lag: 180 });
    expect(room.pool).toBe(2);
    expect(conns[0].last('room')!.room.players[1].alive).toBe(true);
    room.flush();
    expect(conns[0].last('states')!.list[0]).toMatchObject({ id: ids[1], lag: 180 });
  });

  it('ends when everyone is eliminated and ranks by points, with lives used', () => {
    const { room, conns, ids, die } = race(2);
    die(0, 1, 3); // p0 uses a life
    die(0, 2, 5); // and the other one
    die(0, 3, 9); // out with 9 points
    die(1, 1, 7); // out with 7, no lives used
    expect(room.phase).toBe('lobby');
    const ranking = conns[0].last('results')!.ranking;
    expect(ranking.map((r) => [r.id, r.score, r.lives, r.place])).toEqual([[ids[0], 9, 2, 1], [ids[1], 7, 0, 2]]);
  });

  it('breaks ties on points by fewer lives used', () => {
    const r = rankVaquinha([
      { id: 'a', name: 'A', characterId: 'bia', score: 5, lives: 2, outAt: 2 },
      { id: 'b', name: 'B', characterId: 'bia', score: 5, lives: 0, outAt: 1 },
    ]);
    expect(r.map((e) => [e.id, e.place])).toEqual([['b', 1], ['a', 1]]);
  });
});

describe('team rooms', () => {
  const teamsOf = (s: ReturnType<typeof setup>) => s.conns[0].last('room')!.room.players.map((p) => p.team);
  /** A team race under way: `split` gives each player's team (players join in order, then switch). */
  function race(split: Team[], mode: Mode = 'normal') {
    const s = setup(split.length, mode, true);
    split.forEach((t, k) => s.room.message(s.ids[k], { t: 'team', team: t }));
    readyAll(s.room, s.ids);
    s.room.message(s.ids[0], { t: 'start' });
    s.advance(START_MARGIN_MS + COUNTDOWN_MS + 5000);
    const die = (k: number, n: number, score = 0) => s.room.message(s.ids[k], { t: 'died', tick: 100 * n, score, n });
    return { ...s, die };
  }

  it('puts each joiner on the smaller team, and plain rooms have no teams', () => {
    const s = setup(5, 'normal', true);
    expect(teamsOf(s)).toEqual(['red', 'blue', 'red', 'blue', 'red']);
    expect(s.conns[0].last('room')!.room.teams).toBe(true);
    const plain = setup(2);
    expect(plain.conns[0].last('room')!.room).toMatchObject({ teams: false });
    expect(plain.conns[0].last('room')!.room.players[0].team).toBeUndefined();
    plain.room.message(plain.ids[0], { t: 'team', team: 'blue' }); // ignored outside team rooms
    expect(plain.conns[0].last('room')!.room.players[0].team).toBeUndefined();
  });

  it('lets players switch themselves and the host move anyone, only in the lobby', () => {
    const s = setup(3, 'normal', true); // red, blue, red
    s.room.message(s.ids[2], { t: 'team', team: 'blue' });
    expect(teamsOf(s)).toEqual(['red', 'blue', 'blue']);
    s.room.message(s.ids[1], { t: 'team', team: 'red', id: s.ids[2] }); // not the host: moves nobody else
    expect(teamsOf(s)).toEqual(['red', 'blue', 'blue']);
    s.room.message(s.ids[0], { t: 'team', team: 'red', id: s.ids[1] }); // the host moves p1
    expect(teamsOf(s)).toEqual(['red', 'red', 'blue']);
    readyAll(s.room, s.ids);
    s.room.message(s.ids[0], { t: 'start' });
    s.room.message(s.ids[2], { t: 'team', team: 'red' }); // mid-race: refused
    expect(teamsOf(s)).toEqual(['red', 'red', 'blue']);
    expect(parseClientMsg(JSON.stringify({ t: 'team', team: 'green' }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ t: 'team', team: 'red', id: 'p2' }))).toEqual({ t: 'team', team: 'red', id: 'p2' });
  });

  it('needs a player on each team to start, however uneven', () => {
    const s = setup(4, 'normal', true);
    for (const id of s.ids) s.room.message(id, { t: 'team', team: 'red' });
    readyAll(s.room, s.ids);
    expect(s.room.canStart(s.ids[0])).toBe(false);
    s.room.message(s.ids[3], { t: 'team', team: 'blue' }); // 3 x 1
    expect(s.room.canStart(s.ids[0])).toBe(true);
    s.room.message(s.ids[0], { t: 'start' });
    expect(s.conns[1].last('start')!.racers.map((p) => p.team)).toEqual(['red', 'red', 'red', 'blue']);
  });

  it('adds up each team\'s points: the higher total wins', () => {
    const { room, conns, ids, die } = race(['red', 'red', 'blue']);
    die(0, 1, 3);
    die(1, 2, 4);
    die(2, 3, 6); // blue lasts longest, but red has 7
    expect(room.phase).toBe('lobby');
    const res = conns[0].last('results')!;
    expect(res).toMatchObject({ mode: 'normal', teams: { red: 7, blue: 6 } });
    expect(res.ranking.map((r) => [r.id, r.team, r.place])).toEqual([[ids[2], 'blue', 1], [ids[1], 'red', 2], [ids[0], 'red', 3]]);
    expect(teamWinner(res.teams!)).toBe('red');
    expect(teamWinner({ red: 5, blue: 5 })).toBeNull();
    expect(teamTotals([{ team: 'blue', score: 2 }, { team: 'blue', score: 3 }, { score: 9 }])).toEqual({ red: 0, blue: 5 });
  });

  it('keeps a pool of lives per team in Vaquinha (3 x 2: 3 and 2)', () => {
    const { room, conns, ids, die } = race(['red', 'red', 'red', 'blue', 'blue'], 'vaquinha');
    expect(conns[0].last('start')).toMatchObject({ teams: true, pools: { red: 3, blue: 2 } });
    expect(conns[0].last('room')!.room.pools).toEqual({ red: 3, blue: 2 });
    die(3, 1);
    expect(conns[0].last('life')).toMatchObject({ t: 'life', id: ids[3], name: 'JOGADOR 3', pool: 1, used: 1, respawn: true, team: 'blue' });
    die(4, 1);
    expect(room.pools).toEqual({ red: 3, blue: 0 });
    die(4, 2, 5); // blue's pool is empty: out, while red still has 3 lives
    expect(conns[0].last('life')).toMatchObject({ id: ids[4], respawn: false, team: 'blue' });
    die(0, 1);
    expect(conns[0].last('life')).toMatchObject({ id: ids[0], pool: 2, respawn: true, team: 'red' });
    expect(room.pools).toEqual({ red: 2, blue: 0 });
  });

  it('gives a mid-race joiner a team for the next round, and still caps the room at 10', () => {
    const s = race(['red', 'blue']);
    const c = new FakeConn();
    const id = s.room.join(c, { t: 'hello', clientId: 'late', name: 'tarde', characterId: 'bia' })!;
    const me = c.last('welcome')!.room.players.find((p) => p.id === id)!;
    expect(me).toMatchObject({ team: 'red', racing: false });
    const full = setup(MAX_PLAYERS, 'normal', true);
    const extra = new FakeConn();
    expect(full.room.join(extra, { t: 'hello', clientId: 'x', name: 'x', characterId: 'bia' })).toBeNull();
    expect(extra.last('error')!.code).toBe('FULL');
  });
});

describe('voice', () => {
  const offer = { sdp: { type: 'offer' as const, sdp: 'v=0' } };

  it('shows who has the mic on, and clears it when that player rejoins', () => {
    const { room, conns, ids } = setup(2);
    room.message(ids[1], { t: 'mic', on: true });
    expect(conns[0].last('room')!.room.players[1].mic).toBe(true);
    room.join(new FakeConn(), { t: 'hello', clientId: 'c1', name: 'volta', characterId: 'bia' });
    expect(conns[0].last('room')!.room.players[1].mic).toBe(false);
  });

  it('relays a signal only to the named player', () => {
    const { room, conns, ids } = setup(3);
    room.message(ids[0], { t: 'rtc', to: ids[2], data: offer });
    expect(conns[2].last('rtc')).toEqual({ t: 'rtc', from: ids[0], data: offer });
    expect(conns[1].last('rtc')).toBeUndefined();
    expect(conns[0].last('rtc')).toBeUndefined();
    room.message(ids[0], { t: 'rtc', to: ids[0], data: offer });
    room.message(ids[0], { t: 'rtc', to: 'p99', data: offer });
    expect(conns[0].last('rtc')).toBeUndefined();
  });

  it('rate-limits signals', () => {
    const { room, conns, ids } = setup(2);
    for (let k = 0; k < RTC_BURST + 5; k++) room.message(ids[0], { t: 'rtc', to: ids[1], data: { ice: null } });
    expect(conns[1].sent.filter((m) => m.t === 'rtc').length).toBe(RTC_BURST);
  });

  it('rejects malformed or oversized signals', () => {
    const msg = (data: unknown) => parseClientMsg(JSON.stringify({ t: 'rtc', to: 'p1', data }));
    expect(msg(offer)).not.toBeNull();
    expect(msg({ ice: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 } })).not.toBeNull();
    expect(msg({ sdp: { type: 'rollback', sdp: '' } })).toBeNull();
    expect(msg({ other: 1 })).toBeNull();
    expect(msg({ sdp: { type: 'offer', sdp: 'x'.repeat(RTC_MAX) } })).toBeNull();
  });
});

describe('rank', () => {
  it('shares places on the same death tick', () => {
    const r = rank([
      { id: 'a', name: 'A', characterId: 'bia', deathTick: 10, score: 0 },
      { id: 'b', name: 'B', characterId: 'bia', deathTick: 50, score: 2 },
      { id: 'c', name: 'C', characterId: 'bia', deathTick: 50, score: 2 },
    ]);
    expect(r.map((e) => `${e.id}${e.place}`)).toEqual(['b1', 'c1', 'a3']);
  });
});

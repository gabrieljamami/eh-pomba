import { describe, expect, it } from 'vitest';
import { RoomCore, rank, type Conn } from '../server/src/roomCore';
import { COUNTDOWN_MS, MAX_PLAYERS, SILENCE_MS, START_MARGIN_MS, type ServerMsg } from '../src/net/protocol';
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

function setup(n: number) {
  let now = 1_000_000;
  const room = new RoomCore('ABCDE', () => now, () => 0.5);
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

  it('sends one seed and start time to everyone and refuses joiners', () => {
    const { room, conns, now } = race(3);
    const starts = conns.map((c) => c.last('start')!);
    expect(new Set(starts.map((s) => s.seed)).size).toBe(1);
    expect(starts[0].startAt).toBe(now() + START_MARGIN_MS + COUNTDOWN_MS);
    const c = new FakeConn();
    expect(room.join(c, { t: 'hello', clientId: 'late', name: 'tarde', characterId: 'bia' })).toBeNull();
    expect(c.last('error')?.code).toBe('IN_PROGRESS');
  });

  it('runs until the last one dies, ranks by death tick, then returns to the lobby', () => {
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
    expect(room.phase).toBe('lobby');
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

  it('relays states in batches', () => {
    const { room, conns, ids, advance } = race(2);
    advance(START_MARGIN_MS + COUNTDOWN_MS + 100);
    room.message(ids[0], { t: 'state', tick: 6, y: 150, vy: -2, alive: true, score: 0 });
    room.message(ids[1], { t: 'state', tick: 6, y: 170, vy: 1, alive: true, score: 0 });
    room.flush();
    expect(conns[0].last('states')!.list.map((s) => s.y)).toEqual([150, 170]);
  });
});

describe('rank', () => {
  it('shares places on the same death tick', () => {
    const r = rank([
      { id: 'a', name: 'A', deathTick: 10, score: 0 },
      { id: 'b', name: 'B', deathTick: 50, score: 2 },
      { id: 'c', name: 'C', deathTick: 50, score: 2 },
    ]);
    expect(r.map((e) => `${e.id}${e.place}`)).toEqual(['b1', 'c1', 'a3']);
  });
});

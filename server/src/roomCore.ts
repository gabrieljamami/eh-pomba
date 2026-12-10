/**
 * The rules of one multiplayer room, with no Cloudflare APIs (so vitest can test them).
 * The Durable Object in index.ts only connects sockets and timers to this class.
 *
 * Lobby: up to MAX_PLAYERS, the first player is host (the oldest remaining one after the host
 * leaves), names and chat filtered to the bitmap font, host-only kick (banned by clientId) and
 * start (everyone ready, at least MIN_PLAYERS_TO_START). Race: shared seed and start time, state
 * relayed in batches, a racer is dead when it says so, disconnects or goes silent for
 * SILENCE_MS. Players can join mid-race: they watch and play the next round. When nobody is
 * alive: ranking by death tick (last to die wins) and the results phase, where players vote to
 * play again. The next race starts when everyone voted, or AGAIN_WAIT_MS after the first vote
 * with the voters only (at least MIN_PLAYERS_TO_START); the others watch it. Voice chat: each
 * player's mic flag is in the room info, and WebRTC signals are relayed between two players.
 */
import { TICK_MS } from '../../src/config';
import {
  AGAIN_WAIT_MS, CHAT_BURST, CHAT_KEEP, CHAT_WINDOW_MS, CLOSE_ERROR, COUNTDOWN_MS, isCharacterId, MAX_PLAYERS,
  MIN_PLAYERS_TO_START, RTC_BURST, RTC_WINDOW_MS, SILENCE_MS, START_MARGIN_MS,
  type ChatMsg, type ClientMsg, type ErrorCode, type Phase, type PlayerInfo, type RankEntry,
  type RemoteState, type RoomInfo, type ServerMsg,
} from '../../src/net/protocol';
import { cleanChat, cleanName } from '../../src/net/text';

export interface Conn {
  send(msg: ServerMsg): void;
  close(code: number, reason: string): void;
}

interface Player {
  id: string;
  clientId: string;
  conn: Conn;
  name: string;
  characterId: string;
  ready: boolean;
  chatTimes: number[];
  /** Voice chat: the microphone is live. */
  mic: boolean;
  rtcTimes: number[];
}

interface Racer {
  id: string;
  name: string;
  characterId: string;
  alive: boolean;
  deathTick: number;
  score: number;
  lastHeard: number;
  lastTick: number;
  pending: RemoteState | null;
}

export class RoomCore {
  phase: Phase = 'lobby';
  /** In join order: the first one is the host. */
  readonly players: Player[] = [];
  private banned = new Set<string>();
  private chat: ChatMsg[] = [];
  private chatId = 0;
  private nextId = 1;
  private racers = new Map<string, Racer>();
  startAt = 0;
  seed = 0;
  /** The last race's ranking (results phase), for players who join then. */
  ranking: RankEntry[] = [];
  /** Results phase: when the play-again wait ends (null until someone votes). */
  againAt: number | null = null;

  constructor(
    readonly code: string,
    private now: () => number,
    private random: () => number,
  ) {}

  get size(): number {
    return this.players.length;
  }

  private get host(): Player | undefined {
    return this.players[0];
  }

  private find(id: string): Player | undefined {
    return this.players.find((p) => p.id === id);
  }

  info(): RoomInfo {
    const racing = this.phase === 'racing';
    return {
      code: this.code,
      phase: this.phase,
      players: this.players.map((p, i) => ({
        id: p.id, name: p.name, characterId: p.characterId, ready: p.ready, host: i === 0,
        alive: racing ? (this.racers.get(p.id)?.alive ?? false) : true,
        racing: racing ? this.racers.has(p.id) : true,
        mic: p.mic,
      })),
      againAt: this.phase === 'results' ? this.againAt : null,
    };
  }

  /** What a joiner needs besides the room: the race to watch, or the last results. */
  private welcome(conn: Conn, id: string): void {
    const room = this.info();
    const extra = this.phase === 'racing'
      ? { race: { seed: this.seed, startAt: this.startAt, racers: room.players.filter((p) => p.racing) } }
      : this.phase === 'results' ? { ranking: this.ranking } : {};
    conn.send({ t: 'welcome', you: id, room, chat: this.chat, ...extra });
  }

  private broadcast(msg: ServerMsg): void {
    for (const p of this.players) p.conn.send(msg);
  }

  private broadcastRoom(): void {
    this.broadcast({ t: 'room', room: this.info() });
  }

  private reject(conn: Conn, code: ErrorCode): null {
    conn.send({ t: 'error', code });
    conn.close(CLOSE_ERROR, code);
    return null;
  }

  /** A new socket said hello. Returns the player id, or null after sending an error. */
  join(conn: Conn, msg: ClientMsg): string | null {
    if (msg.t !== 'hello') return this.reject(conn, 'BAD_MESSAGE');
    if (this.banned.has(msg.clientId)) return this.reject(conn, 'KICKED');
    const name = cleanName(msg.name);
    if (!name || !isCharacterId(msg.characterId)) return this.reject(conn, 'BAD_NAME');
    // The same client reconnecting (e.g. a page reload) takes its old place. Mid-race its old
    // run is over: it can't resume it, so it counts as dead now.
    const old = this.players.find((p) => p.clientId === msg.clientId);
    if (old) {
      old.conn.close(1000, 'replaced');
      Object.assign(old, { conn, name, characterId: msg.characterId, ready: false, mic: false });
      if (this.phase === 'racing') this.kill(old.id, null);
      this.welcome(conn, old.id);
      this.broadcastRoom();
      this.afterChange();
      return old.id;
    }
    if (this.players.length >= MAX_PLAYERS) return this.reject(conn, 'FULL');
    const p: Player = {
      id: `p${this.nextId++}`, clientId: msg.clientId, conn, name, characterId: msg.characterId, ready: false, chatTimes: [],
      mic: false, rtcTimes: [],
    };
    this.players.push(p);
    this.welcome(conn, p.id);
    this.broadcastRoom();
    return p.id;
  }

  /** The socket of player `id` closed (or was replaced and its old socket closed). */
  leave(id: string, conn?: Conn): void {
    const i = this.players.findIndex((p) => p.id === id);
    if (i < 0) return;
    if (conn && this.players[i].conn !== conn) return; // an old, replaced socket
    this.players.splice(i, 1);
    if (this.phase === 'racing') this.kill(id, null);
    if (this.phase === 'results') this.updateAgainAt();
    this.broadcastRoom();
    this.afterChange();
  }

  /** Re-checks the end of a race or the start of the next one after a change. */
  private afterChange(): void {
    if (this.phase === 'racing') this.checkEnd();
    else if (this.phase === 'results') this.tryAgain();
  }

  message(id: string, msg: ClientMsg): void {
    const p = this.find(id);
    if (!p) return;
    const now = this.now();
    switch (msg.t) {
      case 'character':
        // In the lobby, and on the results screen for the next race (a race keeps its racers' characters).
        if (this.phase !== 'racing' && isCharacterId(msg.characterId) && p.characterId !== msg.characterId) {
          p.characterId = msg.characterId;
          this.broadcastRoom();
        }
        break;
      case 'ready':
        if (this.phase === 'lobby' && p.ready !== msg.ready) {
          p.ready = msg.ready;
          this.broadcastRoom();
        } else if (this.phase === 'results' && p.ready !== msg.ready) {
          // The play-again vote.
          p.ready = msg.ready;
          this.updateAgainAt();
          this.broadcastRoom();
          this.tryAgain();
        }
        break;
      case 'chat': {
        const text = cleanChat(msg.text);
        if (!text) break;
        p.chatTimes = p.chatTimes.filter((t) => now - t < CHAT_WINDOW_MS);
        if (p.chatTimes.length >= CHAT_BURST) break;
        p.chatTimes.push(now);
        const c: ChatMsg = { id: ++this.chatId, from: p.id, name: p.name, text };
        this.chat.push(c);
        if (this.chat.length > CHAT_KEEP) this.chat.shift();
        this.broadcast({ t: 'chat', msg: c });
        break;
      }
      case 'kick': {
        if (p !== this.host || this.phase !== 'lobby' || msg.id === p.id) break;
        const target = this.find(msg.id);
        if (!target) break;
        this.banned.add(target.clientId);
        this.players.splice(this.players.indexOf(target), 1);
        target.conn.send({ t: 'error', code: 'KICKED' });
        target.conn.close(CLOSE_ERROR, 'KICKED');
        this.broadcastRoom();
        break;
      }
      case 'start':
        if (this.canStart(id)) this.startRace();
        break;
      case 'state': {
        const r = this.racers.get(id);
        if (this.phase !== 'racing' || !r || !r.alive) break;
        r.lastHeard = now;
        r.lastTick = Math.max(r.lastTick, Math.floor(msg.tick));
        r.score = Math.max(r.score, Math.floor(msg.score));
        r.pending = { id, tick: Math.floor(msg.tick), y: msg.y, vy: msg.vy, alive: msg.alive, score: r.score };
        if (!msg.alive) this.died(id, msg.tick, msg.score);
        break;
      }
      case 'died':
        if (this.phase === 'racing') this.died(id, msg.tick, msg.score);
        break;
      case 'ping':
        p.conn.send({ t: 'pong', t0: msg.t0, now });
        break;
      case 'mic':
        if (p.mic !== msg.on) {
          p.mic = msg.on;
          this.broadcastRoom();
        }
        break;
      case 'rtc': {
        // Voice signalling, relayed to one other player in the room (rate-limited).
        const to = this.find(msg.to);
        if (!to || to === p) break;
        p.rtcTimes = p.rtcTimes.filter((t) => now - t < RTC_WINDOW_MS);
        if (p.rtcTimes.length >= RTC_BURST) break;
        p.rtcTimes.push(now);
        to.conn.send({ t: 'rtc', from: p.id, data: msg.data });
        break;
      }
      case 'hello':
        break;
    }
  }

  /** Host only; everyone (host included) ready; at least MIN_PLAYERS_TO_START. */
  canStart(id: string): boolean {
    return this.phase === 'lobby' && this.host?.id === id && this.players.length >= MIN_PLAYERS_TO_START
      && this.players.every((p) => p.ready);
  }

  /** Results phase: the wait starts with the first vote and is cleared when nobody has voted. */
  private updateAgainAt(): void {
    const votes = this.players.filter((p) => p.ready).length;
    if (votes === 0) this.againAt = null;
    else if (this.againAt === null) this.againAt = this.now() + AGAIN_WAIT_MS;
  }

  /** Results phase: starts the next race when everyone voted, or with the voters once the wait is over. */
  private tryAgain(): void {
    if (this.phase !== 'results') return;
    const voters = this.players.filter((p) => p.ready);
    if (voters.length < MIN_PLAYERS_TO_START) return;
    const everyone = voters.length === this.players.length;
    if (everyone || (this.againAt !== null && this.now() >= this.againAt)) this.startRace(voters);
  }

  private startRace(racers: Player[] = this.players): void {
    const now = this.now();
    this.phase = 'racing';
    this.seed = Math.floor(this.random() * 0x100000000) >>> 0;
    this.startAt = now + START_MARGIN_MS + COUNTDOWN_MS;
    this.againAt = null;
    this.racers.clear();
    for (const p of racers) {
      this.racers.set(p.id, {
        id: p.id, name: p.name, characterId: p.characterId, alive: true, deathTick: Infinity, score: 0,
        lastHeard: this.startAt, lastTick: 0, pending: null,
      });
    }
    for (const p of this.players) p.ready = false;
    const info = this.info();
    this.broadcast({ t: 'start', seed: this.seed, startAt: this.startAt, racers: info.players.filter((p) => p.racing) });
    this.broadcastRoom();
  }

  /** The tick the race clock is at now (0 before the start). */
  private clockTick(): number {
    return Math.max(0, Math.floor((this.now() - this.startAt) / TICK_MS));
  }

  private died(id: string, tick: number, score: number): void {
    const r = this.racers.get(id);
    if (!r || !r.alive) return;
    // A reported death can't be later than the race clock allows.
    this.kill(id, Math.min(Math.max(0, Math.floor(tick)), this.clockTick() + 60), Math.floor(score));
    this.broadcastRoom();
    this.checkEnd();
  }

  /** Marks a racer dead. A null tick means "now" (disconnect): its last reported tick or the clock. */
  private kill(id: string, tick: number | null, score?: number): void {
    const r = this.racers.get(id);
    if (!r || !r.alive) return;
    r.alive = false;
    r.deathTick = tick ?? Math.max(r.lastTick, Math.min(this.clockTick(), r.lastTick + Math.ceil(SILENCE_MS / TICK_MS)));
    if (score !== undefined) r.score = Math.max(r.score, score);
  }

  /** Called every STATE_INTERVAL_MS: relays pending states and enforces the silence timeout. */
  flush(): void {
    if (this.phase === 'results') this.tryAgain();
    if (this.phase !== 'racing') return;
    const list: RemoteState[] = [];
    for (const r of this.racers.values()) {
      if (r.pending) {
        list.push(r.pending);
        r.pending = null;
      }
    }
    if (list.length) this.broadcast({ t: 'states', list });
    const now = this.now();
    let changed = false;
    for (const r of this.racers.values()) {
      if (r.alive && now - r.lastHeard > SILENCE_MS) {
        this.kill(r.id, null);
        changed = true;
      }
    }
    if (changed) {
      this.broadcastRoom();
      this.checkEnd();
    }
  }

  private checkEnd(): void {
    if (this.phase !== 'racing') return;
    for (const r of this.racers.values()) if (r.alive) return;
    const ranking = rank([...this.racers.values()]);
    this.phase = 'results';
    this.ranking = ranking;
    this.againAt = null;
    this.racers.clear();
    for (const p of this.players) p.ready = false;
    this.broadcast({ t: 'results', ranking });
    this.broadcastRoom();
  }

  /** Test helper: the racers' death ticks. */
  deathTicks(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.racers.values()) out[r.id] = r.deathTick;
    return out;
  }
}

/** Last to die first; the same death tick shares a place (score breaks nothing: same course). */
export function rank(racers: { id: string; name: string; characterId: string; deathTick: number; score: number }[]): RankEntry[] {
  const sorted = [...racers].sort((a, b) => b.deathTick - a.deathTick || b.score - a.score);
  return sorted.map((r) => ({
    id: r.id,
    name: r.name,
    characterId: r.characterId,
    place: 1 + sorted.filter((o) => o.deathTick > r.deathTick).length,
    score: r.score,
  }));
}

export type { PlayerInfo };

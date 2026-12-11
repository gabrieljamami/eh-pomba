/**
 * The rules of one multiplayer room, with no Cloudflare APIs (so vitest can test them).
 * The Durable Object in index.ts only connects sockets and timers to this class.
 *
 * Lobby: up to MAX_PLAYERS, the first player is host (the oldest remaining one after the host
 * leaves), names and chat filtered to the bitmap font, host-only kick (banned by clientId) and
 * start (everyone ready, at least MIN_PLAYERS_TO_START). Race: shared seed and start time, state
 * relayed in batches, a racer is dead when it says so, disconnects or goes silent for
 * SILENCE_MS. Players can join mid-race: they watch and play the next round. When nobody is
 * alive: ranking by death tick (last to die wins), sent as the results, and the room goes back
 * to the lobby (everyone not ready) for the next race.
 * Vaquinha mode (the host picks the mode between races): the race starts with a shared pool of one life
 * per racer. A death takes a life (the client respawns where it died after RESPAWN_TICKS); with
 * the pool empty a death eliminates. The race ends when everyone is eliminated; most points wins.
 * Team rooms (TIME X TIME, fixed when the room is created): each player is red or blue (a joiner
 * goes to the smaller team; players switch themselves, the host moves anyone, between races),
 * a race needs a player on each team, each team's points add up and the higher total wins. In
 * Vaquinha each team has its own pool (one life per racer of the team).
 * Voice chat: each
 * player's mic flag is in the room info, and WebRTC signals are relayed between two players.
 */
import { RESPAWN_TICKS, TICK_MS } from '../../src/config';
import {
  CHAT_BURST, CHAT_KEEP, CHAT_WINDOW_MS, CLOSE_ERROR, COUNTDOWN_MS, isCharacterId, MAX_PLAYERS,
  MIN_PLAYERS_TO_START, RTC_BURST, RTC_WINDOW_MS, SILENCE_MS, START_MARGIN_MS, START_STAGGER_TICKS,
  TEAMS, type ChatMsg, type ClientMsg, type ErrorCode, type Mode, type Phase, type PlayerInfo,
  type RankEntry, type RemoteState, type RoomInfo, type ServerMsg, type Team, type TeamCounts,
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
  /** Team rooms: the player's team (unused elsewhere). */
  team: Team;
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
  /** Vaquinha: deaths reported so far (a repeated report is ignored) and lives taken from the pool. */
  deaths: number;
  lives: number;
  /** Vaquinha: server time of the elimination (ties on points: the later one ranks higher). */
  outAt: number;
  /** Team rooms only. */
  team?: Team;
  /** Staggered start: race-clock ticks after the start this racer sets off (its course runs that far behind). */
  startTick: number;
  /**
   * Ticks its course runs behind the race clock: the start tick, then (Vaquinha) the lag each
   * respawn was given. Two racers with the same lag would fly on the same spot.
   */
  lag: number;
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
  /** The last race's ranking. */
  ranking: RankEntry[] = [];
  /** Vaquinha: lives left in the shared pool during a race. */
  pool = 0;
  /** Team rooms in Vaquinha: lives left in each team's pool during a race. */
  pools: TeamCounts = { red: 0, blue: 0 };

  constructor(
    readonly code: string,
    private now: () => number,
    private random: () => number,
    public mode: Mode = 'normal',
    /** A team room (TIME X TIME). */
    readonly teams = false,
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
      mode: this.mode,
      teams: this.teams,
      phase: this.phase,
      pool: racing && this.mode === 'vaquinha' ? this.pool : null,
      pools: racing && this.mode === 'vaquinha' && this.teams ? { ...this.pools } : null,
      players: this.players.map((p, i) => ({
        id: p.id, name: p.name, characterId: p.characterId, ready: p.ready, host: i === 0,
        alive: racing ? (this.racers.get(p.id)?.alive ?? false) : true,
        racing: racing ? this.racers.has(p.id) : true,
        mic: p.mic,
        // A racer keeps the team it raced for (a switch waits for the lobby anyway).
        ...(this.teams ? { team: this.racers.get(p.id)?.team ?? p.team } : {}),
      })),
    };
  }

  /** What a joiner needs besides the room: the race to watch, if one is on. */
  private welcome(conn: Conn, id: string): void {
    const room = this.info();
    const extra = this.phase === 'racing'
      ? { race: { seed: this.seed, startAt: this.startAt, racers: room.players.filter((p) => p.racing), mode: this.mode, pool: this.pool, ...this.teamStart(), starts: this.starts() } }
      : {};
    conn.send({ t: 'welcome', you: id, room, chat: this.chat, ...extra });
  }

  /** The team fields of a race start. */
  private teamStart(): { teams?: boolean; pools?: TeamCounts | null } {
    return this.teams ? { teams: true, pools: this.mode === 'vaquinha' ? { ...this.pools } : null } : {};
  }

  /** Team rooms: how many players each team has. */
  teamSizes(): TeamCounts {
    const n: TeamCounts = { red: 0, blue: 0 };
    for (const p of this.players) n[p.team]++;
    return n;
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
      this.checkEnd();
      return old.id;
    }
    if (this.players.length >= MAX_PLAYERS) return this.reject(conn, 'FULL');
    const sizes = this.teamSizes();
    const p: Player = {
      id: `p${this.nextId++}`, clientId: msg.clientId, conn, name, characterId: msg.characterId, ready: false, chatTimes: [],
      mic: false, rtcTimes: [], team: sizes.blue < sizes.red ? 'blue' : 'red', // the smaller team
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
    this.broadcastRoom();
    this.checkEnd();
  }

  message(id: string, msg: ClientMsg): void {
    const p = this.find(id);
    if (!p) return;
    const now = this.now();
    switch (msg.t) {
      case 'character':
        // In the lobby (a race keeps its racers' characters).
        if (this.phase !== 'racing' && isCharacterId(msg.characterId) && p.characterId !== msg.characterId) {
          p.characterId = msg.characterId;
          this.broadcastRoom();
        }
        break;
      case 'ready':
        if (this.phase === 'lobby' && p.ready !== msg.ready) {
          p.ready = msg.ready;
          this.broadcastRoom();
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
      case 'mode':
        // The host picks the mode in the lobby, for the next race.
        if (p === this.host && this.phase !== 'racing' && msg.mode !== this.mode) {
          this.mode = msg.mode;
          this.broadcastRoom();
        }
        break;
      case 'team': {
        // Team rooms, between races: a player switches itself; the host can move anyone.
        if (!this.teams || this.phase !== 'lobby') break;
        const target = msg.id === undefined || msg.id === p.id ? p : p === this.host ? this.find(msg.id) : undefined;
        if (!target || target.team === msg.team) break;
        target.team = msg.team;
        this.broadcastRoom();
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
        // Every mode: the staggered start lags each course; Vaquinha respawns add to it.
        const lag = Math.max(0, Math.floor(msg.lag ?? 0));
        r.pending = { id, tick: Math.floor(msg.tick), lag, y: msg.y, vy: msg.vy, alive: msg.alive, score: r.score };
        // Flying: its real lag (a racer waiting to respawn keeps the one it was given).
        if (msg.alive) r.lag = lag;
        // Vaquinha: a player waiting to respawn reports alive: false; only 'died' counts a death.
        if (!msg.alive && this.mode === 'normal') this.died(id, msg.tick, msg.score);
        break;
      }
      case 'died':
        if (this.phase === 'racing') this.died(id, msg.tick, msg.score, msg.n);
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

  /** Host only; everyone (host included) ready; at least MIN_PLAYERS_TO_START; team rooms: a player on each team. */
  canStart(id: string): boolean {
    return this.phase === 'lobby' && this.host?.id === id && this.players.length >= MIN_PLAYERS_TO_START
      && this.players.every((p) => p.ready) && (!this.teams || TEAMS.every((t) => this.teamSizes()[t] > 0));
  }

  private startRace(racers: Player[] = this.players): void {
    const now = this.now();
    this.phase = 'racing';
    this.seed = Math.floor(this.random() * 0x100000000) >>> 0;
    this.startAt = now + START_MARGIN_MS + COUNTDOWN_MS;
    this.racers.clear();
    // Staggered start: a random order, START_STAGGER_TICKS apart (Fisher-Yates on the injected random).
    const order = [...racers];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const slot = new Map(order.map((p, k) => [p.id, k * START_STAGGER_TICKS]));
    for (const p of racers) {
      this.racers.set(p.id, {
        id: p.id, name: p.name, characterId: p.characterId, alive: true, deathTick: Infinity, score: 0,
        lastHeard: this.startAt, lastTick: 0, pending: null, deaths: 0, lives: 0, outAt: 0,
        ...(this.teams ? { team: p.team } : {}),
        startTick: slot.get(p.id) ?? 0,
        lag: slot.get(p.id) ?? 0,
      });
    }
    const vaquinha = this.mode === 'vaquinha';
    this.pool = vaquinha ? this.racers.size : 0;
    this.pools = { red: 0, blue: 0 };
    if (vaquinha) for (const r of this.racers.values()) if (r.team) this.pools[r.team]++;
    for (const p of this.players) p.ready = false;
    const info = this.info();
    this.broadcast({
      t: 'start', seed: this.seed, startAt: this.startAt, racers: info.players.filter((p) => p.racing), mode: this.mode, pool: this.pool,
      ...this.teamStart(), starts: this.starts(),
    });
    this.broadcastRoom();
  }

  /**
   * Vaquinha: the lag a respawning racer comes back with. At least RESPAWN_TICKS more than it
   * had (the wait), and then later still, if need be, so it is START_STAGGER_TICKS clear of every
   * racer still in the race (flying or waiting to respawn): it never comes back on top of anyone.
   */
  private respawnLag(r: Racer): number {
    const others: number[] = [];
    for (const o of this.racers.values()) if (o !== r && o.alive) others.push(o.lag);
    let lag = r.lag + RESPAWN_TICKS;
    for (let n = 0; n <= others.length; n++) {
      const near = others.filter((o) => Math.abs(o - lag) < START_STAGGER_TICKS);
      if (!near.length) break;
      lag = Math.max(...near) + START_STAGGER_TICKS;
    }
    return lag;
  }

  /** Staggered start: each racer's start tick. */
  private starts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.racers.values()) out[r.id] = r.startTick;
    return out;
  }

  /** The tick the race clock is at now (0 before the start). */
  private clockTick(): number {
    return Math.max(0, Math.floor((this.now() - this.startAt) / TICK_MS));
  }

  private died(id: string, tick: number, score: number, n?: number): void {
    const r = this.racers.get(id);
    if (!r || !r.alive) return;
    if (this.mode === 'vaquinha') {
      const count = Math.floor(n ?? r.deaths + 1);
      if (count <= r.deaths) return; // already counted
      r.deaths = count;
      r.score = Math.max(r.score, Math.floor(score));
      r.lastHeard = this.now();
      // Team rooms: the life comes from the racer's own team pool.
      const t = r.team;
      const team = t ? { team: t } : {};
      if ((t ? this.pools[t] : this.pool) > 0) {
        // A life from the pool: the player comes back (client side) where it died.
        if (t) this.pools[t]--;
        else this.pool--;
        r.lives++;
        const pool = t ? this.pools[t] : this.pool;
        r.lag = this.respawnLag(r);
        this.broadcast({ t: 'life', id, name: r.name, pool, used: r.lives, respawn: true, ...team, lag: r.lag });
        this.broadcastRoom();
        return;
      }
      this.broadcast({ t: 'life', id, name: r.name, pool: 0, used: r.lives, respawn: false, ...team });
    }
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
    r.outAt = this.now();
    // Death ticks are course ticks: the clock minus the racer's staggered start.
    const course = Math.max(0, this.clockTick() - r.startTick);
    r.deathTick = tick ?? Math.max(r.lastTick, Math.min(course, r.lastTick + Math.ceil(SILENCE_MS / TICK_MS)));
    if (score !== undefined) r.score = Math.max(r.score, score);
  }

  /** Called every STATE_INTERVAL_MS: relays pending states and enforces the silence timeout. */
  flush(): void {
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
    const racers = [...this.racers.values()];
    const ranking = this.mode === 'vaquinha' ? rankVaquinha(racers) : rank(racers);
    const totals = this.teams ? teamTotals(racers) : undefined;
    // Back to the lobby: everyone sees the results, then gets ready for the next race.
    this.phase = 'lobby';
    this.ranking = ranking;
    this.racers.clear();
    for (const p of this.players) p.ready = false;
    this.broadcast({ t: 'results', ranking, mode: this.mode, ...(totals ? { teams: totals } : {}) });
    this.broadcastRoom();
  }

  /** Test helper: the racers' death ticks. */
  deathTicks(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.racers.values()) out[r.id] = r.deathTick;
    return out;
  }
}

/** Team rooms: each team's points, every member's score added up. */
export function teamTotals(racers: { team?: Team; score: number }[]): TeamCounts {
  const t: TeamCounts = { red: 0, blue: 0 };
  for (const r of racers) if (r.team) t[r.team] += r.score;
  return t;
}

interface Ranked { id: string; name: string; characterId: string; score: number; team?: Team }

/** Last to die first; the same death tick shares a place (score breaks nothing: same course). */
export function rank(racers: (Ranked & { deathTick: number })[]): RankEntry[] {
  const sorted = [...racers].sort((a, b) => b.deathTick - a.deathTick || b.score - a.score);
  return sorted.map((r) => ({
    id: r.id,
    name: r.name,
    characterId: r.characterId,
    place: 1 + sorted.filter((o) => o.deathTick > r.deathTick).length,
    score: r.score,
    ...(r.team ? { team: r.team } : {}),
  }));
}

/** Vaquinha: most points first; then fewer lives used, then the later elimination; equal ones share a place. */
export function rankVaquinha(racers: (Ranked & { lives: number; outAt: number })[]): RankEntry[] {
  const sorted = [...racers].sort((a, b) => b.score - a.score || a.lives - b.lives || b.outAt - a.outAt);
  return sorted.map((r) => ({
    id: r.id,
    name: r.name,
    characterId: r.characterId,
    place: 1 + sorted.filter((o) => o.score > r.score).length,
    score: r.score,
    lives: r.lives,
    ...(r.team ? { team: r.team } : {}),
  }));
}

export type { PlayerInfo };

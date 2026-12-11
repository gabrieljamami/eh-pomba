/**
 * The client side of being in a room: the connection, the lobby (players, chat, teams), the race
 * start and the results. The game state machine (fsm.ts) reads it and
 * reacts to its events. Joining mid-race delivers the race as a 'start' once the server clock
 * is synced (the start time is in server time). It also owns the voice chat (net/voice.ts).
 */
import { clientId, createRoom, RoomClient, type CloseReason } from '../net/client';
import {
  MIN_PLAYERS_TO_START, TEAMS, type ChatMsg, type Mode, type PlayerInfo, type RaceStart, type RemoteState, type Results,
  type RoomInfo, type Team, type TeamCounts,
} from '../net/protocol';
import { VoiceMesh, type MicResult } from '../net/voice';

export type SessionEvent =
  | { type: 'welcome' }
  | { type: 'room' }
  | { type: 'chat' }
  | {
    type: 'start'; seed: number; startAtLocal: number; racers: PlayerInfo[]; spectator: boolean; mode: Mode; pool: number;
    /** Team rooms; `pools`: Vaquinha, each team's lives at the start. */
    teams: boolean; pools: TeamCounts | null;
    /** Staggered start: each racer's start tick (RaceStart.starts). */
    starts: Record<string, number>;
  }
  | { type: 'states'; list: RemoteState[] }
  | { type: 'results'; results: Results }
  | { type: 'closed'; reason: CloseReason }
  | { type: 'mic' }
  | { type: 'life'; id: string; name: string; pool: number; used: number; respawn: boolean; team?: Team; lag?: number };

export class MpSession {
  myId = '';
  room: RoomInfo | null = null;
  chat: ChatMsg[] = [];
  results: Results | null = null;
  onEvent: (e: SessionEvent) => void = () => {};
  /** Voice chat, from the welcome on. */
  voice: VoiceMesh | null = null;
  private voiceMuted = false;
  private client: RoomClient;
  /** A race joined mid-way, held until the clock is synced. */
  private heldRace: RaceStart | null = null;
  private holdTimer: ReturnType<typeof setInterval> | null = null;

  private constructor(readonly code: string, name: string, characterId: string) {
    this.client = new RoomClient(code, { t: 'hello', clientId: clientId(), name, characterId });
    this.client.onClose = (reason) => {
      this.voice?.close();
      this.onEvent({ type: 'closed', reason });
    };
    this.client.onMessage = (m) => {
      switch (m.t) {
        case 'welcome':
          this.myId = m.you;
          this.room = m.room;
          this.chat = [...m.chat];
          this.voice?.close();
          this.voice = new VoiceMesh(m.you, (to, data) => this.client.send({ t: 'rtc', to, data }));
          this.voice.setOutputMuted(this.voiceMuted);
          this.voice.onMicLost = () => {
            this.client.send({ t: 'mic', on: false });
            this.onEvent({ type: 'mic' });
          };
          this.voice.sync(m.room.players);
          this.onEvent({ type: 'welcome' });
          if (m.race) this.holdRace(m.race);
          break;
        case 'room':
          this.room = m.room;
          this.voice?.sync(m.room.players);
          this.onEvent({ type: 'room' });
          break;
        case 'chat':
          this.chat.push(m.msg);
          if (this.chat.length > 30) this.chat.shift();
          this.onEvent({ type: 'chat' });
          break;
        case 'start':
          this.dropHeld();
          this.emitStart(m);
          break;
        case 'states':
          this.onEvent({ type: 'states', list: m.list });
          break;
        case 'results':
          this.dropHeld();
          this.results = { ranking: m.ranking, mode: m.mode ?? 'normal', ...(m.teams ? { teams: m.teams } : {}) };
          this.onEvent({ type: 'results', results: this.results });
          break;
        case 'rtc':
          void this.voice?.signal(m.from, m.data);
          break;
        case 'life':
          this.onEvent({ type: 'life', id: m.id, name: m.name, pool: m.pool, used: m.used, respawn: m.respawn, team: m.team, lag: m.lag });
          break;
        case 'error':
        case 'pong':
          break;
      }
    };
  }

  private emitStart(r: RaceStart): void {
    this.results = null;
    this.onEvent({
      type: 'start', seed: r.seed, startAtLocal: this.client.clock.toLocal(r.startAt), racers: r.racers,
      spectator: !r.racers.some((p) => p.id === this.myId), mode: r.mode ?? 'normal', pool: r.pool ?? 0,
      teams: r.teams ?? false, pools: r.pools ?? null, starts: r.starts ?? {},
    });
  }

  /** Waits for the first pong (at most 2 s), then starts watching the race. */
  private holdRace(r: RaceStart): void {
    this.heldRace = r;
    const t0 = performance.now();
    const check = () => {
      if (!this.heldRace) return this.dropHeld();
      if (!this.client.clock.synced && performance.now() - t0 < 2000) return;
      const race = this.heldRace;
      this.dropHeld();
      this.emitStart(race);
    };
    this.holdTimer = setInterval(check, 50);
  }

  private dropHeld(): void {
    this.heldRace = null;
    if (this.holdTimer) clearInterval(this.holdTimer);
    this.holdTimer = null;
  }

  /** Joined mid-race and waiting for the clock before watching. */
  get holdingRace(): boolean {
    return this.heldRace !== null;
  }

  static join(code: string, name: string, characterId: string): MpSession {
    return new MpSession(code, name, characterId);
  }

  /** `teams`: a team room (TIME X TIME). */
  static async create(name: string, characterId: string, teams = false): Promise<MpSession> {
    return new MpSession(await createRoom(teams), name, characterId);
  }

  get mode(): Mode {
    return this.room?.mode ?? 'normal';
  }

  /** A team room. */
  get teams(): boolean {
    return this.room?.teams ?? false;
  }

  /** Team rooms: whether both teams have a player (the server's start rule). */
  get teamsFilled(): boolean {
    const players = this.room?.players ?? [];
    return !this.teams || TEAMS.every((t) => players.some((p) => p.team === t));
  }

  get me(): PlayerInfo | undefined {
    return this.room?.players.find((p) => p.id === this.myId);
  }

  get isHost(): boolean {
    return this.me?.host ?? false;
  }

  /** The server's start rule, for enabling the host's start button. */
  get canStart(): boolean {
    const r = this.room;
    return !!r && r.phase === 'lobby' && this.isHost && r.players.length >= MIN_PLAYERS_TO_START && r.players.every((p) => p.ready)
      && this.teamsFilled;
  }

  setReady(ready: boolean): void {
    this.client.send({ t: 'ready', ready });
  }

  /** Host only, between races: the mode of the next race. */
  setMode(mode: Mode): void {
    this.client.send({ t: 'mode', mode });
  }

  /** Team rooms, between races: join `team`, or (host only) move player `id` there. */
  setTeam(team: Team, id?: string): void {
    this.client.send(id && id !== this.myId ? { t: 'team', team, id } : { t: 'team', team });
  }

  setCharacter(characterId: string): void {
    this.client.send({ t: 'character', characterId });
  }

  sendChat(text: string): void {
    this.client.send({ t: 'chat', text });
  }

  kick(id: string): void {
    this.client.send({ t: 'kick', id });
  }

  start(): void {
    this.client.send({ t: 'start' });
  }

  /** `lag`: Vaquinha, how far the own course is behind the race clock (0 in Normal). */
  sendState(tick: number, y: number, vy: number, alive: boolean, score: number, lag = 0): void {
    this.client.send({ t: 'state', tick, y: Math.round(y * 100) / 100, vy: Math.round(vy * 1000) / 1000, alive, score, lag });
  }

  /** `n`: the own death count in this race (Vaquinha). */
  sendDied(tick: number, score: number, n?: number): void {
    this.client.send({ t: 'died', tick, score, n });
  }

  get micOn(): boolean {
    return this.voice?.micOn ?? false;
  }

  /** Why the last mic request failed (for ?debug). */
  get micError(): string {
    return this.voice ? this.voice.lastError : 'NO VOICE';
  }

  /** Turns the mic on (asks for permission the first time) or off; the room sees the change. */
  async setMic(on: boolean): Promise<MicResult> {
    const voice = this.voice;
    if (!voice) return 'unsupported';
    const r = await voice.setMic(on);
    if (voice !== this.voice) return 'off';
    if (r === 'on' || r === 'off') {
      this.client.send({ t: 'mic', on: r === 'on' });
      if (this.room) voice.sync(this.room.players);
    }
    return r;
  }

  /** The other players' voices follow the game's master mute. */
  setVoiceMuted(muted: boolean): void {
    this.voiceMuted = muted;
    this.voice?.setOutputMuted(muted);
  }

  leave(): void {
    this.dropHeld();
    this.voice?.close();
    this.client.leave();
  }
}

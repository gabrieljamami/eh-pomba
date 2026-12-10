/**
 * The client side of being in a room: the connection, the lobby (players, chat), the race
 * start and the results. The game state machine (fsm.ts) reads it and reacts to its events.
 */
import { clientId, createRoom, RoomClient, type CloseReason } from '../net/client';
import {
  MIN_PLAYERS_TO_START, type ChatMsg, type PlayerInfo, type RankEntry, type RemoteState, type RoomInfo,
} from '../net/protocol';

export type SessionEvent =
  | { type: 'welcome' }
  | { type: 'room' }
  | { type: 'chat' }
  | { type: 'start'; seed: number; startAtLocal: number; racers: PlayerInfo[] }
  | { type: 'states'; list: RemoteState[] }
  | { type: 'results'; ranking: RankEntry[] }
  | { type: 'closed'; reason: CloseReason };

export class MpSession {
  myId = '';
  room: RoomInfo | null = null;
  chat: ChatMsg[] = [];
  ranking: RankEntry[] | null = null;
  onEvent: (e: SessionEvent) => void = () => {};
  private client: RoomClient;

  private constructor(readonly code: string, name: string, characterId: string) {
    this.client = new RoomClient(code, { t: 'hello', clientId: clientId(), name, characterId });
    this.client.onClose = (reason) => this.onEvent({ type: 'closed', reason });
    this.client.onMessage = (m) => {
      switch (m.t) {
        case 'welcome':
          this.myId = m.you;
          this.room = m.room;
          this.chat = [...m.chat];
          this.onEvent({ type: 'welcome' });
          break;
        case 'room':
          this.room = m.room;
          this.onEvent({ type: 'room' });
          break;
        case 'chat':
          this.chat.push(m.msg);
          if (this.chat.length > 30) this.chat.shift();
          this.onEvent({ type: 'chat' });
          break;
        case 'start':
          this.ranking = null;
          this.onEvent({ type: 'start', seed: m.seed, startAtLocal: this.client.clock.toLocal(m.startAt), racers: m.racers });
          break;
        case 'states':
          this.onEvent({ type: 'states', list: m.list });
          break;
        case 'results':
          this.ranking = m.ranking;
          this.onEvent({ type: 'results', ranking: m.ranking });
          break;
        case 'error':
        case 'pong':
          break;
      }
    };
  }

  static join(code: string, name: string, characterId: string): MpSession {
    return new MpSession(code, name, characterId);
  }

  static async create(name: string, characterId: string): Promise<MpSession> {
    return new MpSession(await createRoom(), name, characterId);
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
    return !!r && r.phase === 'lobby' && this.isHost && r.players.length >= MIN_PLAYERS_TO_START && r.players.every((p) => p.ready);
  }

  setReady(ready: boolean): void {
    this.client.send({ t: 'ready', ready });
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

  sendState(tick: number, y: number, vy: number, alive: boolean, score: number): void {
    this.client.send({ t: 'state', tick, y: Math.round(y * 100) / 100, vy: Math.round(vy * 1000) / 1000, alive, score });
  }

  sendDied(tick: number, score: number): void {
    this.client.send({ t: 'died', tick, score });
  }

  leave(): void {
    this.client.leave();
  }
}

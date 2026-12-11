/**
 * Multiplayer wire protocol (GDD §11.8): JSON messages between the game and the room server
 * (server/). Each client simulates its own player on the shared seeded course; only lobby
 * actions, chat and player state { tick, y, vy, alive, score } go over the network.
 */

export const MAX_PLAYERS = 10;
export const MIN_PLAYERS_TO_START = 2;
/** The pre-race countdown (3 → 1). */
export const COUNTDOWN_MS = 3000;
/**
 * Staggered start: racers set off one after another, this many ticks apart (0.75 s), in an order
 * the server draws at random for each race, so nobody hops on top of anyone else.
 */
export const START_STAGGER_TICKS = 45;
/** Extra time so the start message reaches everyone before the countdown begins. */
export const START_MARGIN_MS = 500;
/** A racer that sends nothing for this long counts as dead. */
export const SILENCE_MS = 5000;
/** How often clients send their state and the server relays it. */
export const STATE_INTERVAL_MS = 66;
export const CHAT_KEEP = 30;
/** At most CHAT_BURST messages per CHAT_WINDOW_MS per player. */
export const CHAT_BURST = 2;
export const CHAT_WINDOW_MS = 1000;
/** Voice signalling (WebRTC offers, answers, ICE candidates): at most RTC_BURST per RTC_WINDOW_MS per player. */
export const RTC_BURST = 300;
export const RTC_WINDOW_MS = 10_000;
/** The largest signal relayed (JSON length). */
export const RTC_MAX = 16_000;

export type Phase = 'lobby' | 'racing';

/**
 * Room mode, picked by the host in the lobby (for the next race). 'normal': one life each, last to die wins.
 * 'vaquinha': a shared pool of lives (one per racer); a death takes one and the player comes
 * back where they died; with the pool empty a death eliminates; most points wins.
 */
export type Mode = 'normal' | 'vaquinha';
export const MODES: readonly Mode[] = ['normal', 'vaquinha'];
export function isMode(m: unknown): m is Mode {
  return m === 'normal' || m === 'vaquinha';
}

/**
 * Team rooms (TIME X TIME, a room kind fixed when the room is created): every player is on the
 * red or the blue team, the team scores add up and the higher total wins. In Vaquinha each team
 * has its own pool of lives (one per racer of that team).
 */
export type Team = 'red' | 'blue';
export const TEAMS: readonly Team[] = ['red', 'blue'];
export function isTeam(t: unknown): t is Team {
  return t === 'red' || t === 'blue';
}
export function otherTeam(t: Team): Team {
  return t === 'red' ? 'blue' : 'red';
}
/** Points (or lives) per team. */
export type TeamCounts = Record<Team, number>;
/** The team with more points, or null on a tie. */
export function teamWinner(t: TeamCounts): Team | null {
  return t.red === t.blue ? null : t.red > t.blue ? 'red' : 'blue';
}

export interface PlayerInfo {
  id: string;
  name: string;
  characterId: string;
  /** In the lobby: ready for the next race. */
  ready: boolean;
  host: boolean;
  /** During a race: still in it (Vaquinha: not eliminated; a player waiting to respawn counts). */
  alive: boolean;
  /** In the current race (false: joined mid-race or sat it out; plays the next round). */
  racing: boolean;
  /** Voice chat: the microphone is live. */
  mic: boolean;
  /** Team rooms only. */
  team?: Team;
}

/** One WebRTC signalling message for voice chat, relayed as-is between two players. */
export type RtcSignal =
  | { sdp: { type: 'offer' | 'answer'; sdp: string } }
  | { ice: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null } | null };

export interface RoomInfo {
  code: string;
  mode: Mode;
  /** A team room (TIME X TIME). */
  teams: boolean;
  phase: Phase;
  /** Vaquinha, during a race: lives left in the shared pool (else null). */
  pool: number | null;
  /** Team rooms in Vaquinha, during a race: lives left in each team's pool (else null). */
  pools: TeamCounts | null;
  players: PlayerInfo[];
}

export interface ChatMsg {
  id: number;
  from: string;
  name: string;
  text: string;
}

export interface RemoteState {
  id: string;
  /** The player's own course tick. */
  tick: number;
  /** Vaquinha: how many ticks the player's course is behind the race clock (respawn waits). 0 or absent in Normal. */
  lag?: number;
  y: number;
  vy: number;
  alive: boolean;
  score: number;
}

export interface RaceStart {
  seed: number;
  startAt: number;
  racers: PlayerInfo[];
  mode: Mode;
  /** Vaquinha: lives in the pool at the start (one per racer). */
  pool: number;
  /** A team room. */
  teams?: boolean;
  /** Team rooms in Vaquinha: lives in each team's pool (one per racer of the team). */
  pools?: TeamCounts | null;
  /**
   * Staggered start: each racer's start, in race-clock ticks after `startAt` (0 for the first,
   * then START_STAGGER_TICKS apart, in a random order). A racer starts that many ticks lagged.
   */
  starts?: Record<string, number>;
}

export interface RankEntry {
  id: string;
  name: string;
  /** 1 = winner; players who died on the same tick share a place. */
  place: number;
  score: number;
  characterId: string;
  /** Vaquinha: lives this player took from the pool. */
  lives?: number;
  /** Team rooms. */
  team?: Team;
}

export interface Results {
  ranking: RankEntry[];
  mode: Mode;
  /** Team rooms: each team's total points. */
  teams?: TeamCounts;
}

export type ErrorCode = 'NOT_FOUND' | 'FULL' | 'IN_PROGRESS' | 'KICKED' | 'BAD_NAME' | 'BAD_MESSAGE';

export type ClientMsg =
  | { t: 'hello'; clientId: string; name: string; characterId: string }
  | { t: 'character'; characterId: string }
  | { t: 'ready'; ready: boolean }
  | { t: 'chat'; text: string }
  | { t: 'kick'; id: string }
  /** Host only, between races. */
  | { t: 'mode'; mode: Mode }
  /** Team rooms, between races: join `team` (or, host only, move player `id` there). */
  | { t: 'team'; team: Team; id?: string }
  | { t: 'start' }
  | { t: 'state'; tick: number; y: number; vy: number; alive: boolean; score: number; lag?: number }
  /** `n`: this player's death count in the race (Vaquinha: a repeat of the same death is ignored). */
  | { t: 'died'; tick: number; score: number; n?: number }
  | { t: 'ping'; t0: number }
  | { t: 'mic'; on: boolean }
  | { t: 'rtc'; to: string; data: RtcSignal };

export type ServerMsg =
  | { t: 'welcome'; you: string; room: RoomInfo; chat: ChatMsg[]; race?: RaceStart }
  | { t: 'room'; room: RoomInfo }
  | { t: 'chat'; msg: ChatMsg }
  | ({ t: 'start' } & RaceStart)
  | { t: 'states'; list: RemoteState[] }
  | ({ t: 'results' } & Results)
  | { t: 'error'; code: ErrorCode }
  | { t: 'pong'; t0: number; now: number }
  | { t: 'rtc'; from: string; data: RtcSignal }
  /**
   * Vaquinha: a racer died. `respawn`: took a life from the pool (`used` so far); else eliminated.
   * Team rooms: `team` is the racer's team and `pool` that team's pool. `lag` (with a respawn):
   * the lag the racer comes back with, picked by the server so it is clear of every other racer.
   */
  | { t: 'life'; id: string; name: string; pool: number; used: number; respawn: boolean; team?: Team; lag?: number };

/** WebSocket close code the server uses after an error message (4000–4999 are app codes). */
export const CLOSE_ERROR = 4000;

/** Parses and shape-checks a client message; null when malformed. */
export function parseClientMsg(raw: unknown): ClientMsg | null {
  let m: any;
  try {
    m = typeof raw === 'string' ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object' || typeof m.t !== 'string') return null;
  const str = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  switch (m.t) {
    case 'hello':
      return str(m.clientId, 64) && str(m.name, 64) && str(m.characterId, 32) ? m : null;
    case 'character':
      return str(m.characterId, 32) ? m : null;
    case 'ready':
      return typeof m.ready === 'boolean' ? m : null;
    case 'chat':
      return str(m.text, 400) ? m : null;
    case 'kick':
      return str(m.id, 32) ? m : null;
    case 'mode':
      return isMode(m.mode) ? m : null;
    case 'team':
      return isTeam(m.team) && (m.id === undefined || str(m.id, 32)) ? m : null;
    case 'start':
      return m;
    case 'state':
      return num(m.tick) && num(m.y) && num(m.vy) && typeof m.alive === 'boolean' && num(m.score) && (m.lag === undefined || num(m.lag)) ? m : null;
    case 'died':
      return num(m.tick) && num(m.score) && (m.n === undefined || num(m.n)) ? m : null;
    case 'ping':
      return num(m.t0) ? m : null;
    case 'mic':
      return typeof m.on === 'boolean' ? m : null;
    case 'rtc':
      return str(m.to, 32) && isRtcSignal(m.data) ? m : null;
    default:
      return null;
  }
}

/** Shape and size check of a voice signal. */
export function isRtcSignal(d: any): d is RtcSignal {
  if (!d || typeof d !== 'object') return false;
  let len: number;
  try {
    len = JSON.stringify(d).length;
  } catch {
    return false;
  }
  if (len > RTC_MAX) return false;
  if ('sdp' in d) {
    const s = d.sdp;
    return !!s && (s.type === 'offer' || s.type === 'answer') && typeof s.sdp === 'string';
  }
  if ('ice' in d) return d.ice === null || (typeof d.ice === 'object' && typeof d.ice.candidate === 'string');
  return false;
}

/** Character ids are short lowercase slugs (the server doesn't know the roster). */
export function isCharacterId(s: string): boolean {
  return /^[a-z0-9-]{1,32}$/.test(s);
}

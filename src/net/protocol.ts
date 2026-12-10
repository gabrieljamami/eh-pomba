/**
 * Multiplayer wire protocol (GDD §11.8): JSON messages between the game and the room server
 * (server/). Each client simulates its own player on the shared seeded course; only lobby
 * actions, chat and player state { tick, y, vy, alive, score } go over the network.
 */

export const MAX_PLAYERS = 10;
export const MIN_PLAYERS_TO_START = 2;
/** The pre-race countdown (3 → 1). */
export const COUNTDOWN_MS = 3000;
/** On the results screen: after the first play-again vote, the race starts with the voters after this long. */
export const AGAIN_WAIT_MS = 10_000;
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

export type Phase = 'lobby' | 'racing' | 'results';

/**
 * Room mode, chosen when the room is created. 'normal': one life each, last to die wins.
 * 'vaquinha': a shared pool of lives (one per racer); a death takes one and the player comes
 * back where they died; with the pool empty a death eliminates; most points wins.
 */
export type Mode = 'normal' | 'vaquinha';
export const MODES: readonly Mode[] = ['normal', 'vaquinha'];
export function isMode(m: unknown): m is Mode {
  return m === 'normal' || m === 'vaquinha';
}

export interface PlayerInfo {
  id: string;
  name: string;
  characterId: string;
  /** In the lobby: ready. On the results screen: voted to play again. */
  ready: boolean;
  host: boolean;
  /** During a race: still in it (Vaquinha: not eliminated; a player waiting to respawn counts). */
  alive: boolean;
  /** In the current race (false: joined mid-race or sat it out; plays the next round). */
  racing: boolean;
  /** Voice chat: the microphone is live. */
  mic: boolean;
}

/** One WebRTC signalling message for voice chat, relayed as-is between two players. */
export type RtcSignal =
  | { sdp: { type: 'offer' | 'answer'; sdp: string } }
  | { ice: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null } | null };

export interface RoomInfo {
  code: string;
  mode: Mode;
  phase: Phase;
  /** Vaquinha, during a race: lives left in the shared pool (else null). */
  pool: number | null;
  players: PlayerInfo[];
  /** On the results screen: server time when the play-again wait ends (first vote + AGAIN_WAIT_MS). */
  againAt: number | null;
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
}

export type ErrorCode = 'NOT_FOUND' | 'FULL' | 'IN_PROGRESS' | 'KICKED' | 'BAD_NAME' | 'BAD_MESSAGE';

export type ClientMsg =
  | { t: 'hello'; clientId: string; name: string; characterId: string }
  | { t: 'character'; characterId: string }
  | { t: 'ready'; ready: boolean }
  | { t: 'chat'; text: string }
  | { t: 'kick'; id: string }
  | { t: 'start' }
  | { t: 'state'; tick: number; y: number; vy: number; alive: boolean; score: number; lag?: number }
  /** `n`: this player's death count in the race (Vaquinha: a repeat of the same death is ignored). */
  | { t: 'died'; tick: number; score: number; n?: number }
  | { t: 'ping'; t0: number }
  | { t: 'mic'; on: boolean }
  | { t: 'rtc'; to: string; data: RtcSignal };

export type ServerMsg =
  | { t: 'welcome'; you: string; room: RoomInfo; chat: ChatMsg[]; race?: RaceStart; ranking?: RankEntry[] }
  | { t: 'room'; room: RoomInfo }
  | { t: 'chat'; msg: ChatMsg }
  | ({ t: 'start' } & RaceStart)
  | { t: 'states'; list: RemoteState[] }
  | { t: 'results'; ranking: RankEntry[] }
  | { t: 'error'; code: ErrorCode }
  | { t: 'pong'; t0: number; now: number }
  | { t: 'rtc'; from: string; data: RtcSignal }
  /** Vaquinha: a racer died. `respawn`: took a life from the pool (`used` so far); else eliminated. */
  | { t: 'life'; id: string; name: string; pool: number; used: number; respawn: boolean };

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

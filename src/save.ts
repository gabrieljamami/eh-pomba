/**
 * Save data in localStorage with a versioned schema (GDD §11.5).
 * If storage is unavailable (private mode), everything still works in memory.
 */

import { cleanName } from './net/text';

export const SAVE_KEY = 'ePomba.save';
export const SAVE_VERSION = 1;

export interface Settings {
  music: boolean;
  sfx: boolean;
  haptics: boolean;
  /** null = follow the OS prefers-reduced-motion setting. */
  reducedMotion: boolean | null;
  assist: boolean;
  hazardOutline: boolean;
  muted: boolean;
  /** Game volume in steps of 10 %, 0..VOLUME_STEPS. */
  volume: number;
  /** Solo runs: extra lives, 0..MAX_SOLO_LIVES (0 = one crash ends the run). */
  lives: number;
}

export const VOLUME_STEPS = 10;
/** Solo runs: the most extra lives the character pick offers. */
export const MAX_SOLO_LIVES = 5;

export interface SaveData {
  version: number;
  bestScore: number;
  bestByCharacter: Record<string, number>;
  assistBest: number;
  selectedCharacter: string;
  /** The name shown to others in multiplayer rooms ('' until set). */
  playerName: string;
  settings: Settings;
  stats: { runs: number; hops: number; zeroRunsInARow: number };
}

export function defaultSave(): SaveData {
  return {
    version: SAVE_VERSION,
    bestScore: 0,
    bestByCharacter: {},
    assistBest: 0,
    selectedCharacter: 'bia',
    playerName: '',
    settings: { music: true, sfx: true, haptics: true, reducedMotion: null, assist: false, hazardOutline: false, muted: false, volume: VOLUME_STEPS, lives: 0 },
    stats: { runs: 0, hops: 0, zeroRunsInARow: 0 },
  };
}

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : d);
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);

/** Validates and fills defaults for anything missing or malformed; migrates older versions. */
export function migrate(raw: unknown): SaveData {
  const d = defaultSave();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Record<string, any>;
  // (version 1 is the first schema; future versions migrate step by step here)
  const s = r.settings ?? {};
  const st = r.stats ?? {};
  const byChar: Record<string, number> = {};
  if (r.bestByCharacter && typeof r.bestByCharacter === 'object') {
    for (const [k, v] of Object.entries(r.bestByCharacter)) byChar[k] = num(v, 0);
  }
  return {
    version: SAVE_VERSION,
    bestScore: num(r.bestScore, 0),
    bestByCharacter: byChar,
    assistBest: num(r.assistBest, 0),
    selectedCharacter: typeof r.selectedCharacter === 'string' ? r.selectedCharacter : d.selectedCharacter,
    playerName: typeof r.playerName === 'string' ? cleanName(r.playerName) : '',
    settings: {
      music: bool(s.music, true),
      sfx: bool(s.sfx, true),
      haptics: bool(s.haptics, true),
      reducedMotion: s.reducedMotion === null || typeof s.reducedMotion === 'boolean' ? s.reducedMotion : null,
      assist: bool(s.assist, false),
      hazardOutline: bool(s.hazardOutline, false),
      muted: bool(s.muted, false),
      volume: Math.min(VOLUME_STEPS, num(s.volume, VOLUME_STEPS)),
      lives: Math.min(MAX_SOLO_LIVES, num(s.lives, 0)),
    },
    stats: { runs: num(st.runs, 0), hops: num(st.hops, 0), zeroRunsInARow: num(st.zeroRunsInARow, 0) },
  };
}

export class SaveStore {
  data: SaveData;
  private memoryOnly = false;

  constructor(private storage: Storage | null = safeStorage()) {
    let raw: unknown = null;
    try {
      const text = this.storage?.getItem(SAVE_KEY);
      raw = text ? JSON.parse(text) : null;
    } catch {
      raw = null;
    }
    this.data = migrate(raw);
    if (!this.storage) this.memoryOnly = true;
  }

  /** Never called during PLAYING (GDD §11.5). */
  write(): void {
    if (this.memoryOnly) return;
    try {
      this.storage!.setItem(SAVE_KEY, JSON.stringify(this.data));
    } catch {
      this.memoryOnly = true;
    }
  }

  charBest(id: string): number {
    return this.data.bestByCharacter[id] ?? 0;
  }
}

function safeStorage(): Storage | null {
  try {
    const s = globalThis.localStorage;
    const k = '__ePomba_probe';
    s.setItem(k, '1');
    s.removeItem(k);
    return s;
  } catch {
    return null;
  }
}

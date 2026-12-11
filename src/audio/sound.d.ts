export const SFX_NAMES: readonly ['hop', 'point', 'milestone', 'crash', 'fall', 'appear', 'ui_tap', 'new_best', 'kiss'];
export type SfxName = (typeof SFX_NAMES)[number];

export interface Sound {
  readonly context: BaseAudioContext | null;
  readonly musicPlaying: boolean;
  unlock(): void;
  play(name: SfxName, opts?: { streak?: number }, when?: number): void;
  /** Fetches a recorded clip to play later by `name` (decoded once the audio is unlocked). */
  loadClip(name: string, url: string): void;
  /** Plays a loaded clip on the SFX bus; false if it isn't ready (or sound effects are off). */
  playClip(name: string, when?: number): boolean;
  startMusic(): void;
  stopMusic(fadeSeconds?: number): void;
  duck(level: number, seconds?: number): void;
  setMusicEnabled(on: boolean): void;
  setSfxEnabled(on: boolean): void;
  /** Voice chat: the microphone is live (iOS audio session "play-and-record", music at 20 %). */
  setVoiceActive(on: boolean): void;
  /** The volume setting, 0..1. */
  setVolume(v: number): void;
  suspend(): Promise<void> | undefined;
  resume(): Promise<void> | undefined;
}

export function createSound(options?: { context?: BaseAudioContext }): Sound;

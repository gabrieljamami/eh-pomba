/**
 * EH POMBA! — all game audio, synthesized at runtime with the Web Audio API, plus a few
 * recorded voice clips (`loadClip` / `playClip`, e.g. Cayo in the easter egg, GDD §8.6).
 *
 *   import { createSound } from './audio/sound.js';
 *   const sound = createSound();
 *   canvas.addEventListener('pointerdown', () => { sound.unlock(); sound.play('hop'); });
 *   sound.startMusic();
 *   sound.duck(0.3);      // on crash
 *   sound.duck(1, 1);     // back to full over 1 s on Ready
 *
 * Music: "Céu Aberto", an original chiptune loop in G major at 100 BPM (close to the
 * ~1.7 taps/s hop rhythm), 32 bars = 76.8 s, AABA form, loops seamlessly.
 * SFX names match docs/GDD.md §10.4.
 */

export const SFX_NAMES = ['hop', 'point', 'milestone', 'crash', 'fall', 'appear', 'ui_tap', 'new_best', 'kiss'];

const MUSIC_LEVEL = 0.32; // music sits under the SFX
const SFX_LEVEL = 1;
const MASTER_LEVEL = 0.9;
/** Music level while the voice-chat mic is live (80 % quieter). */
const VOICE_MUSIC_LEVEL = 0.2;

// ---------------------------------------------------------------------------
// Song data
// Lead: 8 tokens per bar, one per eighth note. "-" holds the previous note, "." is a rest.
// ---------------------------------------------------------------------------

const A_LEAD = [
  'B4 . D5 - B4 G4 A4 B4',
  'G4 - E4 - . E4 G4 B4',
  'C5 - E5 - D5 C5 B4 A4',
  'A4 - - . F#4 - A4 -',
  'B4 . D5 - G5 - F#5 D5',
  'E5 - B4 - G4 - B4 -',
  'C5 E5 G5 - E5 - C5 -',
  'D5 - A4 - F#4 - A4 -',
];

export const SONG = {
  title: 'Céu Aberto',
  bpm: 100,
  // chord name -> [bass root (MIDI), triad intervals]
  chords: {
    G: [43, [0, 4, 7]],
    Em: [40, [0, 3, 7]],
    C: [48, [0, 4, 7]],
    D: [50, [0, 4, 7]],
    Bm: [47, [0, 3, 7]],
  },
  sections: {
    A: { chords: 'G Em C D G Em C D', lead: A_LEAD },
    A2: {
      chords: 'G Em C D G Em C D',
      lead: [
        ...A_LEAD.slice(0, 4),
        'D5 . B4 - D5 . G5 -',
        'E5 - G5 - F#5 E5 D5 B4',
        'E5 - C5 - A4 - C5 -',
        'D5 - F#5 - A5 - - -',
      ],
    },
    B: {
      chords: 'C D Bm Em C D G D',
      flags: { fourFloor: true, hat16: true, crashFirst: true },
      lead: [
        'G5 - - - E5 - C5 -',
        'F#5 - - - D5 - A4 -',
        'F#5 - - - D5 - B4 -',
        'G5 - - - E5 - B4 -',
        'E5 - G5 - A5 - G5 -',
        'F#5 - A5 - B5 - A5 -',
        'G5 - - - D5 - B4 -',
        'A5 - F#5 - D5 - A4 -',
      ],
    },
    A3: { chords: 'G Em C D G Em C D', lead: A_LEAD, flags: { double: true, crashFirst: true } },
  },
  order: ['A', 'A2', 'B', 'A3'],
};

const STEPS_PER_BAR = 16; // sixteenth notes
const STEP = 60 / SONG.bpm / 4; // 0.15 s
const BASS_PATTERN = [0, null, 0, 12, 7, null, 12, null]; // per eighth note, semitones above root

const NOTE_INDEX = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function noteToMidi(name) {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(name);
  if (!m) throw new Error(`Bad note "${name}"`);
  return 12 * (Number(m[3]) + 1) + NOTE_INDEX[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
}

const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

/** Flattens SONG into one array of events per sixteenth-note step. */
function buildSteps(song) {
  const bars = song.order.flatMap((name) => {
    const s = song.sections[name];
    return s.chords.split(' ').map((chord, i) => ({ chord, lead: s.lead[i], flags: s.flags ?? {}, first: i === 0 }));
  });
  const steps = Array.from({ length: bars.length * STEPS_PER_BAR }, () => []);
  let held = null; // lead note being extended by "-"

  bars.forEach((bar, b) => {
    const base = b * STEPS_PER_BAR;
    const tokens = bar.lead.trim().split(/\s+/);
    if (tokens.length !== 8) throw new Error(`Bar ${b + 1}: expected 8 lead tokens, got ${tokens.length}`);
    tokens.forEach((tok, i) => {
      if (tok === '-') {
        if (held) held.len += 2;
        return;
      }
      held = null;
      if (tok === '.') return;
      held = { kind: 'lead', midi: noteToMidi(tok), len: 2, double: !!bar.flags.double };
      steps[base + i * 2].push(held);
    });

    const [root, triad] = song.chords[bar.chord];
    BASS_PATTERN.forEach((iv, i) => {
      if (iv !== null) steps[base + i * 2].push({ kind: 'bass', midi: root + iv });
    });
    const voicing = root + (root < 48 ? 24 : 12);
    for (const s of [2, 6, 10, 14]) steps[base + s].push({ kind: 'stab', notes: triad.map((t) => voicing + t) });

    for (let s = 0; s < STEPS_PER_BAR; s++) {
      const at = steps[base + s];
      if (bar.flags.fourFloor ? s % 4 === 0 : s % 8 === 0) at.push({ kind: 'kick' });
      if (s % 8 === 4) at.push({ kind: 'snare' });
      if (bar.flags.hat16 || s % 2 === 0) at.push({ kind: 'hat', accent: s % 4 === 2 });
    }
    if (bar.first && bar.flags.crashFirst) steps[base].push({ kind: 'cymbal' });
  });
  return steps;
}

const SONG_STEPS = buildSteps(SONG);
export const SONG_LENGTH_SECONDS = SONG_STEPS.length * STEP;

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

/**
 * @param {{ context?: BaseAudioContext }} [options] pass an OfflineAudioContext to render for tests.
 */
export function createSound({ context } = {}) {
  let ctx = context ?? null;
  /** Ours to replace (not a test's OfflineAudioContext). */
  const ownContext = !context;
  /** A resume was refused (iOS can leave a context stuck after an interruption): replace it on the next gesture. */
  let stale = false;
  /** Voice chat: the microphone is live. */
  let voiceActive = false;
  let master, musicBus, sfxBus, leadBus, noise, pulse25, pulse12;
  let musicEnabled = true;
  let sfxEnabled = true;
  let musicLevel = 1; // duck level, 0..1
  /** The player's volume setting, 0..1 (master). */
  let volume = 1;
  let timer = null;
  /** Recorded clips by name: the file's bytes until the context can decode them, then the buffer. */
  const clips = new Map();
  let nextStepTime = 0;
  let stepIndex = 0;

  function makeGain(value, dest) {
    const g = ctx.createGain();
    g.gain.value = value;
    if (dest) g.connect(dest);
    return g;
  }

  function pulseWave(duty) {
    const n = 48;
    const real = new Float32Array(n);
    const imag = new Float32Array(n);
    for (let k = 1; k < n; k++) real[k] = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * duty);
    return ctx.createPeriodicWave(real, imag);
  }

  function init() {
    if (master) return;
    if (!ctx) {
      const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
      ctx = new Ctor({ latencyHint: 'interactive' });
    }
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -8;
    limiter.knee.value = 4;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;
    limiter.connect(ctx.destination);
    master = makeGain(MASTER_LEVEL * volume, limiter);
    musicBus = makeGain(0, master);
    sfxBus = makeGain(sfxEnabled ? SFX_LEVEL : 0, master);

    // Lead gets a dotted-eighth echo for a bit of space.
    leadBus = makeGain(1, musicBus);
    const delay = ctx.createDelay(1);
    delay.delayTime.value = STEP * 3;
    const feedback = makeGain(0.28, delay);
    const wet = makeGain(0.2, musicBus);
    leadBus.connect(delay);
    delay.connect(feedback);
    delay.connect(wet);

    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    pulse25 = pulseWave(0.25);
    pulse12 = pulseWave(0.125);
    decodeClips();
  }

  // --- voice helpers -------------------------------------------------------

  function envelope(param, t, peak, attack, hold, release) {
    param.setValueAtTime(0.0001, t);
    param.exponentialRampToValueAtTime(peak, t + attack);
    if (hold > 0) param.exponentialRampToValueAtTime(peak * 0.6, t + attack + hold);
    param.exponentialRampToValueAtTime(0.0001, t + attack + hold + release);
    return t + attack + hold + release;
  }

  /** One oscillator with an envelope and an optional exponential pitch glide. */
  function tone(dest, t, o) {
    const osc = ctx.createOscillator();
    if (o.wave) osc.setPeriodicWave(o.wave);
    else osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(o.freq, t);
    if (o.freqEnd) osc.frequency.exponentialRampToValueAtTime(o.freqEnd, t + (o.glide ?? 0.1));
    if (o.vibrato) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = o.vibrato.rate;
      const depth = makeGain(o.vibrato.depth, osc.frequency);
      lfo.connect(depth);
      lfo.start(t);
      lfo.stop(t + (o.attack ?? 0.005) + (o.hold ?? 0) + o.release + 0.05);
    }
    const g = makeGain(0, dest);
    const end = envelope(g.gain, t, o.peak, o.attack ?? 0.005, o.hold ?? 0, o.release);
    osc.connect(g);
    osc.start(t);
    osc.stop(end + 0.02);
  }

  /** Filtered white-noise burst. */
  function hiss(dest, t, o) {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = o.filter ?? 'bandpass';
    f.frequency.setValueAtTime(o.freq, t);
    if (o.freqEnd) f.frequency.exponentialRampToValueAtTime(o.freqEnd, t + (o.attack ?? 0.002) + o.release);
    f.Q.value = o.q ?? 1;
    const g = makeGain(0, dest);
    const end = envelope(g.gain, t, o.peak, o.attack ?? 0.002, 0, o.release);
    src.connect(f).connect(g);
    src.start(t, Math.random() * 0.5);
    src.stop(end + 0.02);
  }

  // --- sound effects -------------------------------------------------------

  const marimba = (t, midi, peak = 0.32) => {
    tone(sfxBus, t, { freq: hz(midi), peak, release: 0.22 });
    tone(sfxBus, t, { freq: hz(midi) * 4, peak: peak * 0.18, release: 0.04 });
  };

  const SFX = {
    /** Double-jump puff: an air burst plus a short rising "boing". Pitch varies ±4 %. */
    hop(t) {
      const r = 1 + (Math.random() * 2 - 1) * 0.04;
      hiss(sfxBus, t, { freq: 1800 * r, freqEnd: 600 * r, q: 0.8, peak: 0.55, release: 0.07 });
      tone(sfxBus, t, { type: 'triangle', freq: 300 * r, freqEnd: 720 * r, glide: 0.08, peak: 0.7, release: 0.1 });
      tone(sfxBus, t, { type: 'sine', freq: 600 * r, freqEnd: 1440 * r, glide: 0.08, peak: 0.14, release: 0.08 });
    },
    /** Two-note marimba chime. opts.streak (0–4) raises it one semitone per step. */
    point(t, { streak = 0 } = {}) {
      const up = Math.max(0, Math.min(4, streak));
      marimba(t, 81 + up); // A5
      marimba(t + 0.07, 88 + up); // E6
    },
    /** Rising C-major arpeggio plus sparkles. */
    milestone(t) {
      [72, 76, 79, 84].forEach((m, i) => tone(sfxBus, t + i * 0.07, { wave: pulse25, freq: hz(m), peak: 0.22, release: 0.2 }));
      [2400, 3200, 2800, 3600, 3000, 4000].forEach((f, i) =>
        tone(sfxBus, t + 0.26 + i * 0.045, { freq: f, peak: 0.08, release: 0.12 }),
      );
    },
    /** Crunchy thud plus a "bonk". */
    crash(t) {
      tone(sfxBus, t, { freq: 180, freqEnd: 42, glide: 0.2, peak: 0.75, release: 0.26 });
      hiss(sfxBus, t, { filter: 'lowpass', freq: 1400, freqEnd: 200, peak: 0.5, release: 0.16 });
      tone(sfxBus, t, { wave: pulse25, freq: 262, freqEnd: 131, glide: 0.08, peak: 0.12, release: 0.1 });
    },
    /** Descending slide whistle. */
    fall(t) {
      tone(sfxBus, t, {
        freq: 1300, freqEnd: 260, glide: 0.55, peak: 0.34, attack: 0.02, release: 0.55,
        vibrato: { rate: 9, depth: 22 },
      });
    },
    /** Magic "poof" as the character appears. */
    appear(t) {
      hiss(sfxBus, t, { freq: 600, freqEnd: 5000, q: 1.2, peak: 0.36, release: 0.2 });
      [84, 88, 91, 96].forEach((m, i) => tone(sfxBus, t + i * 0.03, { freq: hz(m), peak: 0.14, release: 0.12 }));
    },
    /** Short UI click. */
    ui_tap(t) {
      tone(sfxBus, t, { wave: pulse12, freq: 1200, freqEnd: 900, glide: 0.03, peak: 0.35, release: 0.04 });
    },
    /** Easter egg (GDD §8.6): a lip "smack", a rising "mwah" and two soft chimes for the heart. */
    kiss(t) {
      hiss(sfxBus, t, { freq: 2600, freqEnd: 900, q: 2, peak: 0.4, release: 0.03 });
      tone(sfxBus, t + 0.02, { type: 'triangle', freq: 520, freqEnd: 880, glide: 0.12, peak: 0.32, attack: 0.01, release: 0.16 });
      marimba(t + 0.2, 88, 0.22); // E6
      marimba(t + 0.32, 93, 0.22); // A6
    },
    /** Three-note fanfare for a new best score. */
    new_best(t) {
      [[79, 0, 0.1], [84, 0.12, 0.1], [88, 0.24, 0.36]].forEach(([m, dt, len]) => {
        tone(sfxBus, t + dt, { wave: pulse25, freq: hz(m), peak: 0.13, hold: len, release: 0.12 });
        tone(sfxBus, t + dt, { type: 'triangle', freq: hz(m - 12), peak: 0.1, hold: len, release: 0.12 });
      });
    },
  };

  // --- music ---------------------------------------------------------------

  function scheduleStep(i, t) {
    for (const ev of SONG_STEPS[i]) {
      switch (ev.kind) {
        case 'lead': {
          const hold = Math.max(0, ev.len * STEP - 0.04);
          tone(leadBus, t, { wave: pulse25, freq: hz(ev.midi), peak: 0.15, attack: 0.008, hold, release: 0.07 });
          if (ev.double) tone(musicBus, t, { type: 'triangle', freq: hz(ev.midi - 12), peak: 0.08, attack: 0.008, hold, release: 0.07 });
          break;
        }
        case 'bass':
          tone(musicBus, t, { type: 'triangle', freq: hz(ev.midi), peak: 0.36, attack: 0.004, hold: STEP * 1.6, release: 0.05 });
          break;
        case 'stab':
          for (const m of ev.notes) tone(musicBus, t, { wave: pulse12, freq: hz(m), peak: 0.045, release: 0.08 });
          break;
        case 'kick':
          tone(musicBus, t, { freq: 150, freqEnd: 45, glide: 0.1, peak: 0.8, attack: 0.002, release: 0.18 });
          break;
        case 'snare':
          hiss(musicBus, t, { freq: 1800, q: 0.7, peak: 0.32, release: 0.1 });
          tone(musicBus, t, { type: 'triangle', freq: 220, freqEnd: 160, glide: 0.05, peak: 0.14, release: 0.06 });
          break;
        case 'hat':
          hiss(musicBus, t, { filter: 'highpass', freq: 7000, peak: ev.accent ? 0.13 : 0.08, release: 0.03 });
          break;
        case 'cymbal':
          hiss(musicBus, t, { filter: 'highpass', freq: 5000, peak: 0.14, release: 0.8 });
          break;
      }
    }
  }

  function pump() {
    while (nextStepTime < ctx.currentTime + 0.12) {
      scheduleStep(stepIndex, nextStepTime);
      nextStepTime += STEP;
      stepIndex = (stepIndex + 1) % SONG_STEPS.length;
    }
  }

  function startPump() {
    nextStepTime = ctx.currentTime + 0.06;
    applyMusicGain(0.05);
    pump();
    timer = setInterval(pump, 25);
  }

  /**
   * iOS (Safari and every other iOS browser) puts web audio in the "ambient" session by default,
   * so the ring/silent switch mutes the game. "playback" plays through it; it is used only
   * while some sound is on, and "ambient" (mixes with other apps' audio) when all is off.
   * While the voice-chat mic is live it is "play-and-record", so capture and game audio coexist.
   */
  function applySession() {
    const session = globalThis.navigator?.audioSession;
    if (!session || !ownContext) return;
    const type = voiceActive ? 'play-and-record' : musicEnabled || sfxEnabled ? 'playback' : 'ambient';
    try {
      if (session.type !== type) session.type = type;
    } catch {
      // Not allowed in this browser: keep its default.
    }
  }

  /** Decodes the clips that have loaded, once there is a context (AudioBuffers outlive it). */
  function decodeClips() {
    if (!ctx) return;
    for (const c of clips.values()) {
      if (!c.data || c.buffer || c.decoding) continue;
      c.decoding = true;
      // The callback form: older iOS Safari has no promise from decodeAudioData.
      new Promise((res, rej) => ctx.decodeAudioData(c.data.slice(0), res, rej))
        .then((b) => { c.buffer = b; })
        .catch(() => { c.data = null; })
        .finally(() => { c.decoding = false; });
    }
  }

  /** Starts over on a new AudioContext, keeping the music going. */
  function rebuild() {
    const playing = timer !== null;
    if (playing) clearInterval(timer);
    timer = null;
    ctx.close?.().catch(() => {});
    ctx = null;
    master = null;
    stale = false;
    init();
    applyMusicGain(0.01);
    if (playing) startPump();
  }

  function applyMusicGain(seconds) {
    // While the voice-chat mic is live the music plays at 20 %, so voices carry over it.
    const target = musicEnabled ? MUSIC_LEVEL * musicLevel * (voiceActive ? VOICE_MUSIC_LEVEL : 1) : 0;
    const p = musicBus.gain;
    const now = ctx.currentTime;
    p.cancelScheduledValues(now);
    p.setValueAtTime(p.value, now);
    p.linearRampToValueAtTime(target, now + Math.max(0.01, seconds));
  }

  return {
    get context() {
      return ctx;
    },

    /**
     * Call from inside every user gesture (required on iOS). Cheap once running. Also recovers
     * after the app was in the background: iOS then leaves the context "interrupted" (not
     * "suspended"), and only a resume from inside a gesture brings the sound back.
     */
    unlock() {
      init();
      applySession();
      if (ownContext && (stale || ctx.state === 'closed')) rebuild();
      if (ctx.state === 'running' || !ctx.resume) return;
      const c = ctx;
      c.resume().catch(() => {
        if (c === ctx && !globalThis.document?.hidden) stale = true;
      });
      // A silent one-sample buffer started inside the gesture completes the unlock on older iOS.
      const blip = c.createBufferSource();
      blip.buffer = c.createBuffer(1, 1, c.sampleRate);
      blip.connect(c.destination);
      blip.start(0);
    },

    /** Play a sound effect now (or at `when`, in context time). */
    play(name, opts = {}, when) {
      init();
      if (!sfxEnabled) return;
      const fn = SFX[name];
      if (!fn) throw new Error(`Unknown sound "${name}"`);
      fn(when ?? ctx.currentTime, opts);
    },

    /** Fetches a recorded clip to play later by `name` (decoded once the audio is unlocked). */
    loadClip(name, url) {
      if (clips.has(name)) return;
      const c = { data: null, buffer: null, decoding: false };
      clips.set(name, c);
      fetch(url)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`${r.status}`))))
        .then((data) => {
          c.data = data;
          decodeClips();
        })
        .catch(() => {});
    },

    /** Plays a loaded clip on the SFX bus now; false if it isn't ready (or sound effects are off). */
    playClip(name, when) {
      init();
      const c = clips.get(name);
      if (!sfxEnabled || !c?.buffer) return false;
      const src = ctx.createBufferSource();
      src.buffer = c.buffer;
      src.connect(sfxBus);
      src.start(when ?? ctx.currentTime);
      return true;
    },

    /** Start the music loop from the beginning (no-op if already playing). */
    startMusic() {
      init();
      if (timer !== null) return;
      stepIndex = 0;
      startPump();
    },

    stopMusic(fadeSeconds = 0.3) {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
      const p = musicBus.gain;
      p.cancelScheduledValues(ctx.currentTime);
      p.setValueAtTime(p.value, ctx.currentTime);
      p.linearRampToValueAtTime(0, ctx.currentTime + fadeSeconds);
    },

    get musicPlaying() {
      return timer !== null;
    },

    /** Music volume multiplier: duck(0.3) on crash, duck(1, 1) to come back over 1 s. */
    duck(level, seconds = 0.15) {
      init();
      musicLevel = level;
      applyMusicGain(seconds);
    },

    setMusicEnabled(on) {
      init();
      musicEnabled = on;
      applyMusicGain(0.1);
      applySession();
    },

    setSfxEnabled(on) {
      init();
      sfxEnabled = on;
      sfxBus.gain.setTargetAtTime(on ? SFX_LEVEL : 0, ctx.currentTime, 0.02);
      applySession();
    },

    /** Voice chat: the microphone is live (iOS audio session, see applySession). */
    setVoiceActive(on) {
      if (voiceActive === on) return applySession();
      voiceActive = on;
      applySession();
      if (master) applyMusicGain(0.3);
    },

    /** The volume setting, 0..1 (scales everything the game plays; voices are not included). */
    setVolume(v) {
      volume = Math.max(0, Math.min(1, v));
      if (!master) return;
      master.gain.setTargetAtTime(MASTER_LEVEL * volume, ctx.currentTime, 0.03);
    },

    /** Pause/resume everything (app hidden, auto-pause). */
    suspend() {
      return ctx?.suspend?.();
    },
    resume() {
      return ctx?.resume?.();
    },

    /** Test helper: schedule `count` music steps starting at `time` (for OfflineAudioContext). */
    scheduleSong(time = 0, count = SONG_STEPS.length) {
      init();
      musicBus.gain.value = MUSIC_LEVEL;
      for (let i = 0; i < count; i++) scheduleStep(i % SONG_STEPS.length, time + i * STEP);
    },
  };
}

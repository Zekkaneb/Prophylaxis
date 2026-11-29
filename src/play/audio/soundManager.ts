/**
 * The one place sounds are actually played.
 *
 * - One `HTMLAudioElement` per event, created lazily and reused, so a render or
 *   a state update can never allocate audio objects or leave sounds stacking.
 * - The element is rewound before each play: a repeated cue restarts instead of
 *   layering, and a per-event 90ms de-dupe absorbs double state updates.
 * - Volume and mute are applied to every element immediately, so the settings
 *   slider is audible while it moves.
 * - Playback failures (autoplay policy, missing file, decode error) are swallowed:
 *   audio is feedback, never a requirement for playing chess.
 */

import { assetUrl } from '../../assets/assetUrl';
import {
  SOUND_FILES,
  shouldPlaySound,
  type SoundEvent,
  type ToneCue,
} from './soundEvents.ts';
import {
  loadSoundSettings,
  saveSoundSettings,
  type SoundSettings,
} from './soundSettings.ts';

let settings: SoundSettings = loadSoundSettings();
const elements = new Map<SoundEvent, HTMLAudioElement>();
const failed = new Set<SoundEvent>();
const lastPlayedAt = new Map<SoundEvent, number>();
let primed = false;

export function getSoundSettings(): SoundSettings {
  return { ...settings };
}

/** Applies and persists settings; every cached element updates immediately. */
export function applySoundSettings(next: SoundSettings): SoundSettings {
  settings = saveSoundSettings(next);
  for (const element of elements.values()) {
    element.volume = settings.volume;
    element.muted = settings.muted;
  }
  return getSoundSettings();
}

export function setSoundMuted(muted: boolean): SoundSettings {
  return applySoundSettings({ ...settings, muted });
}

export function setSoundVolume(volume: number): SoundSettings {
  return applySoundSettings({ ...settings, volume });
}

/** Creates the audio elements up front, after a real user gesture. */
export function primeSounds(): void {
  if (primed || typeof Audio === 'undefined') return;
  primed = true;
  for (const event of Object.keys(SOUND_FILES) as SoundEvent[]) ensureElement(event);
}

function ensureElement(event: SoundEvent): HTMLAudioElement | null {
  if (typeof Audio === 'undefined' || failed.has(event)) return null;
  const cached = elements.get(event);
  if (cached) return cached;

  try {
    const element = new Audio(assetUrl(`sounds/${SOUND_FILES[event]}`));
    element.preload = 'auto';
    element.volume = settings.volume;
    element.muted = settings.muted;
    /* A missing or unreadable file disables only that cue. */
    element.addEventListener('error', () => failed.add(event), { once: true });
    elements.set(event, element);
    return element;
  } catch {
    failed.add(event);
    return null;
  }
}

/**
 * Plays one cue. Returns whether a playback attempt was made, which is what
 * the tests and the debug console use; the audio itself is fire-and-forget.
 */
export function playSoundEvent(event: SoundEvent, now = Date.now()): boolean {
  if (settings.muted || settings.volume <= 0) return false;

  const last = lastPlayedAt.get(event) ?? 0;
  if (!shouldPlaySound(last, now)) return false;
  lastPlayedAt.set(event, now);

  const element = ensureElement(event);
  if (!element) return false;

  try {
    element.muted = settings.muted;
    element.volume = settings.volume;
    element.currentTime = 0;
    const playback = element.play();
    if (playback && typeof playback.catch === 'function') {
      playback.catch(() => {
        /* Autoplay refused before the first gesture: the next cue retries. */
      });
    }
    return true;
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/*                              Synthesised cues                             */
/* -------------------------------------------------------------------------- */

/** One note of a tone figure: when it starts, how long it rings, how loud. */
interface ToneNote {
  freq: number;
  /** Offset from the start of the cue, in seconds. */
  at: number;
  length: number;
  type: OscillatorType;
  gain: number;
}

/**
 * The three answer cues.
 *
 * Correct is a rising two-note bell, wrong a falling low pair on a triangle
 * wave (duller, so it never sounds like a reward) and achievement an arpeggio
 * that resolves up an octave. All of them decay to silence on their own, so
 * nothing has to stop them.
 */
const TONE_FIGURES: Record<ToneCue, ToneNote[]> = {
  correct: [
    { freq: 659.25, at: 0, length: 0.1, type: 'sine', gain: 0.16 },
    { freq: 987.77, at: 0.075, length: 0.17, type: 'sine', gain: 0.14 },
  ],
  /* Still a falling pair, but an octave higher and half again as loud as the
     first draft: 220/165 Hz at 0.17 was inaudible on laptop speakers, which
     read as "a wrong answer makes no sound". */
  wrong: [
    { freq: 293.66, at: 0, length: 0.15, type: 'triangle', gain: 0.32 },
    { freq: 196, at: 0.11, length: 0.26, type: 'triangle', gain: 0.28 },
    { freq: 98, at: 0, length: 0.2, type: 'sine', gain: 0.2 },
  ],
  achievement: [
    { freq: 523.25, at: 0, length: 0.13, type: 'sine', gain: 0.15 },
    { freq: 659.25, at: 0.095, length: 0.13, type: 'sine', gain: 0.15 },
    { freq: 783.99, at: 0.19, length: 0.16, type: 'sine', gain: 0.15 },
    { freq: 1046.5, at: 0.3, length: 0.34, type: 'sine', gain: 0.14 },
  ],
  /* A knock, not a fanfare: two short wooden thumps on a triangle wave, then
     one bright ping that reads as "someone is at the door". */
  challenge: [
    { freq: 174.61, at: 0, length: 0.09, type: 'triangle', gain: 0.2 },
    { freq: 164.81, at: 0.15, length: 0.1, type: 'triangle', gain: 0.18 },
    { freq: 880, at: 0.32, length: 0.24, type: 'sine', gain: 0.13 },
  ],
};

/** One lazily created context: browsers cap how many an app may open. */
let toneContext: AudioContext | null = null;
const lastToneAt = new Map<ToneCue, number>();

function soundContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (toneContext) return toneContext;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    toneContext = new Ctor();
  } catch {
    /* No audio in this browser: cues silently do nothing. */
    return null;
  }
  return toneContext;
}

/**
 * Plays one answer cue. Shares volume, mute and the de-dupe window with the
 * bundled sounds, so a double state update cannot stutter the cue.
 */
export function playTone(cue: ToneCue, now = Date.now()): boolean {
  if (settings.muted || settings.volume <= 0) return false;

  const last = lastToneAt.get(cue) ?? 0;
  if (!shouldPlaySound(last, now)) return false;
  lastToneAt.set(cue, now);

  const context = soundContext();
  if (!context) return false;

  /* Notes are scheduled off `currentTime`, which does not advance while the
     context is suspended: scheduling into a frozen clock made the whole cue
     land in the past (or not at all) on the first gesture of a page. Resume
     first, then schedule against the running clock. */
  const schedule = () => {
    const start = context.currentTime + 0.01;
    for (const note of TONE_FIGURES[cue]) {
    try {
      const oscillator = context.createOscillator();
      const envelope = context.createGain();
      oscillator.type = note.type;
      oscillator.frequency.value = note.freq;

      const peak = Math.max(0.0002, note.gain * settings.volume);
      const from = start + note.at;
      envelope.gain.setValueAtTime(0.0001, from);
      envelope.gain.exponentialRampToValueAtTime(peak, from + 0.012);
      envelope.gain.exponentialRampToValueAtTime(0.0001, from + note.length);

      oscillator.connect(envelope);
      envelope.connect(context.destination);
      oscillator.start(from);
      oscillator.stop(from + note.length + 0.02);
    } catch {
      /* One bad note must not take the others with it. */
    }
    }
  };

  if (context.state === 'suspended') {
    void context
      .resume()
      .then(schedule)
      .catch(() => {
        /* The next cue retries once the page has been interacted with. */
      });
    return true;
  }

  schedule();
  return true;
}

/** Creates and resumes the shared context; called from the first gesture. */
function primeTones(): void {
  const context = soundContext();
  if (context && context.state === 'suspended') {
    void context.resume().catch(() => {
      /* Autoplay policy still holding the context: the next cue retries. */
    });
  }
}

/* Browsers only allow media after an interaction; warm the cache on the first. */
if (typeof window !== 'undefined') {
  const unlock = () => {
    primeSounds();
    primeTones();
  };
  window.addEventListener('pointerdown', unlock, { once: true, capture: true, passive: true });
  window.addEventListener('keydown', unlock, { once: true, capture: true });
}

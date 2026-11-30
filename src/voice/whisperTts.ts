import { VoiceLanguage } from '../types/ledger';

export type EarconKind = 'listening' | 'logged' | 'clarify' | 'error';

let sharedAudioCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

/**
 * Unlocks Web Audio + SpeechSynthesis directly inside a user tap/click gesture
 * so subsequent async whisper responses are never blocked by autoplay policies.
 */
export function primeWhisperTts(): void {
  getCtx();
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const synth = window.speechSynthesis;
  try {
    synth.getVoices();
    if (synth.paused) {
      synth.resume();
    }
    const primer = new SpeechSynthesisUtterance(' ');
    primer.volume = 0;
    primer.rate = 2;
    synth.speak(primer);
  } catch {
    // ignore browser restrictions
  }
}

export function playEarcon(kind: EarconKind, volumeScale = 0.65): void {
  const ctx = getCtx();
  if (!ctx) return;

  const gainBase = Math.max(0.05, Math.min(0.24, volumeScale * 0.25));
  const now = ctx.currentTime;

  const playTone = (freq: number, startOffset: number, duration: number) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now + startOffset);
    gain.gain.setValueAtTime(0.0001, now + startOffset);
    gain.gain.exponentialRampToValueAtTime(gainBase, now + startOffset + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + startOffset);
    osc.stop(now + startOffset + duration + 0.01);
  };

  if (kind === 'listening') {
    playTone(540, 0, 0.07);
    playTone(720, 0.075, 0.09);
  } else if (kind === 'logged') {
    playTone(660, 0, 0.06);
    playTone(880, 0.07, 0.11);
  } else if (kind === 'clarify') {
    playTone(440, 0, 0.08);
    playTone(440, 0.11, 0.08);
  } else {
    playTone(300, 0, 0.14);
  }
}

export function pickIndianVoice(
  voices: SpeechSynthesisVoice[],
  language: VoiceLanguage
): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;

  const localVoices = voices.filter((v) => v.localService);
  const pools = localVoices.length > 0 ? [localVoices, voices] : [voices];

  for (const pool of pools) {
    const exact = pool.find((v) =>
      v.lang.toLowerCase().startsWith(language.toLowerCase())
    );
    if (exact) return exact;

    if (language === 'en-IN') {
      const en = pool.find((v) => v.lang.toLowerCase().startsWith('en'));
      if (en) return en;
    }

    const indian = pool.find((v) => v.lang.toLowerCase().includes('-in'));
    if (indian) return indian;
  }

  return (
    voices.find((v) => v.lang.toLowerCase().startsWith('en')) ?? voices[0]
  );
}

/**
 * Speaks feedback quietly for earpiece privacy using browser SpeechSynthesis.
 */
export function speakWhisper(
  text: string,
  options: { volume: number; language: VoiceLanguage }
): Promise<void> {
  if (
    typeof window === 'undefined' ||
    !('speechSynthesis' in window) ||
    !text.trim()
  ) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    const synth = window.speechSynthesis;
    if (synth.paused) {
      try {
        synth.resume();
      } catch {
        // ignore
      }
    }

    const hadActiveSpeech = synth.speaking || synth.pending;
    if (hadActiveSpeech) {
      try {
        synth.cancel();
      } catch {
        // Ignore browser quirks
      }
    }

    const speakNow = () => {
      const utterance = new SpeechSynthesisUtterance(text);
      const hasDevanagari = /[\u0900-\u097F]/.test(text);
      // Use English voice for English confirmation messages even when STT is hi-IN
      const preferredLang: VoiceLanguage = hasDevanagari ? 'hi-IN' : 'en-IN';
      const voice = pickIndianVoice(synth.getVoices(), preferredLang);

      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      } else {
        utterance.lang = preferredLang;
      }

      utterance.volume = Math.max(0.1, Math.min(1, options.volume));
      utterance.rate = 1.03;
      utterance.pitch = 0.96;

      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };

      const timeoutMs = Math.min(2800, Math.max(1200, text.length * 65));
      const timeout = window.setTimeout(finish, timeoutMs);
      utterance.onend = () => {
        window.clearTimeout(timeout);
        finish();
      };
      utterance.onerror = () => {
        window.clearTimeout(timeout);
        finish();
      };

      try {
        synth.speak(utterance);
      } catch {
        window.clearTimeout(timeout);
        finish();
      }
    };

    if (hadActiveSpeech) {
      window.setTimeout(speakNow, 45);
    } else {
      speakNow();
    }
  });
}

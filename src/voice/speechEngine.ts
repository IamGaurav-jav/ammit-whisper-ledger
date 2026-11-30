import { VoiceLanguage } from '../types/ledger';

interface BrowserSpeechAlternative {
  transcript: string;
  confidence: number;
}

interface BrowserSpeechResult {
  isFinal: boolean;
  length: number;
  [index: number]: BrowserSpeechAlternative;
}

interface BrowserSpeechResultEvent extends Event {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: BrowserSpeechResult;
  };
}

interface BrowserSpeechErrorEvent extends Event {
  error: string;
}

interface BrowserSpeechRecognition extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  lang: string;
  onstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onresult: ((ev: BrowserSpeechResultEvent) => void) | null;
  onerror: ((ev: BrowserSpeechErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechCtor = new () => BrowserSpeechRecognition;

export interface SpeechEngineCallbacks {
  onInterim: (transcript: string) => void;
  onFinal: (transcript: string, confidence: number) => void;
  onError: (message: string, fatal: boolean) => void;
  onStateChange: (listening: boolean) => void;
  onEngineStatus?: (status: string) => void;
}

export function isSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    SpeechRecognition?: SpeechCtor;
    webkitSpeechRecognition?: SpeechCtor;
  };
  return Boolean(win.SpeechRecognition || win.webkitSpeechRecognition);
}

function getSpeechCtor(): SpeechCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechCtor;
    webkitSpeechRecognition?: SpeechCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export class AmbientSpeechEngine {
  private recognition: BrowserSpeechRecognition | null = null;
  private active = false;
  private pausedForTts = false;
  private language: VoiceLanguage = 'hi-IN';
  private callbacks: SpeechEngineCallbacks;
  private restartTimer: number | null = null;
  private interimCommitTimer: number | null = null;
  private watchdogTimer: number | null = null;
  private lastActivityAt = 0;
  private latestInterim = '';
  private latestInterimConfidence = 0.9;
  private consecutiveErrors = 0;
  private startFailures = 0;

  constructor(callbacks: SpeechEngineCallbacks) {
    this.callbacks = callbacks;
  }

  setLanguage(lang: VoiceLanguage): void {
    const changed = this.language !== lang;
    this.language = lang;
    if (changed && this.active && !this.pausedForTts) {
      this.restartSoon(180);
    }
  }

  start(lang: VoiceLanguage): boolean {
    const Ctor = getSpeechCtor();
    if (!Ctor) {
      this.callbacks.onError(
        'Browser SpeechRecognition unavailable (use Chrome, Safari, or Edge for live mic STT, or use the Voice Test Lab below).',
        true
      );
      return false;
    }

    this.language = lang;
    this.active = true;
    this.pausedForTts = false;
    this.consecutiveErrors = 0;
    this.startFailures = 0;
    this.latestInterim = '';
    this.latestInterimConfidence = 0.9;
    this.lastActivityAt = Date.now();
    this.clearInterimCommitTimer();
    this.startWatchdog();
    return this.launchInstance(Ctor);
  }

  commitPendingInterim(): boolean {
    const pending = this.latestInterim.trim();
    if (!pending) return false;
    const confidence = this.latestInterimConfidence;
    this.clearInterimCommitTimer();
    this.latestInterim = '';
    this.latestInterimConfidence = 0.9;
    this.callbacks.onInterim('');
    this.teardownCurrentInstance();
    this.callbacks.onFinal(pending, confidence);
    // If onFinal did not pause for TTS, restart recognition cleanly
    if (this.active && !this.pausedForTts && !this.recognition) {
      this.restartSoon(220);
    }
    return true;
  }

  pauseForTts(): void {
    this.pausedForTts = true;
    this.clearRestartTimer();
    this.clearInterimCommitTimer();
    this.latestInterim = '';
    this.teardownCurrentInstance();
  }

  resumeAfterTts(): void {
    if (!this.active) return;
    this.pausedForTts = false;
    this.lastActivityAt = Date.now();
    this.restartSoon(240);
  }

  stop(): void {
    const pending = this.latestInterim.trim();
    const confidence = this.latestInterimConfidence;
    this.active = false;
    this.pausedForTts = false;
    this.clearWatchdog();
    this.clearRestartTimer();
    this.clearInterimCommitTimer();
    this.latestInterim = '';
    this.teardownCurrentInstance();
    this.callbacks.onInterim('');
    this.callbacks.onEngineStatus?.('Idle');
    this.callbacks.onStateChange(false);
    if (pending) {
      this.callbacks.onFinal(pending, confidence);
    }
  }

  private startWatchdog(): void {
    this.clearWatchdog();
    this.watchdogTimer = window.setInterval(() => {
      if (!this.active || this.pausedForTts || this.latestInterim.trim()) {
        return;
      }
      if (Date.now() - this.lastActivityAt > 45000) {
        this.lastActivityAt = Date.now();
        this.teardownCurrentInstance();
        this.restartSoon(180);
      }
    }, 8000);
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer !== null) {
      window.clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private teardownCurrentInstance(): void {
    const old = this.recognition;
    this.recognition = null;
    if (old) {
      old.onstart = null;
      old.onaudiostart = null;
      old.onspeechstart = null;
      old.onresult = null;
      old.onerror = null;
      old.onend = null;
      try {
        old.abort();
      } catch {
        // ignore
      }
    }
  }

  private clearInterimCommitTimer(): void {
    if (this.interimCommitTimer !== null) {
      window.clearTimeout(this.interimCommitTimer);
      this.interimCommitTimer = null;
    }
  }

  private scheduleInterimCommit(): void {
    this.clearInterimCommitTimer();
    this.interimCommitTimer = window.setTimeout(() => {
      if (!this.active || this.pausedForTts) return;
      this.commitPendingInterim();
    }, 1250);
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== null) {
      window.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private restartSoon(delayMs: number): void {
    this.clearRestartTimer();
    this.restartTimer = window.setTimeout(() => {
      if (!this.active || this.pausedForTts) return;
      const Ctor = getSpeechCtor();
      if (Ctor) {
        this.launchInstance(Ctor);
      }
    }, delayMs);
  }

  private launchInstance(Ctor: SpeechCtor): boolean {
    this.teardownCurrentInstance();
    this.lastActivityAt = Date.now();
    this.callbacks.onEngineStatus?.('Starting mic…');

    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    rec.lang = this.language;
    this.recognition = rec;

    rec.onstart = () => {
      if (rec !== this.recognition) return;
      this.startFailures = 0;
      this.callbacks.onEngineStatus?.('Listening');
    };

    rec.onaudiostart = () => {
      if (rec !== this.recognition) return;
      this.callbacks.onEngineStatus?.('Mic Active');
    };

    rec.onspeechstart = () => {
      if (rec !== this.recognition) return;
      this.lastActivityAt = Date.now();
      this.callbacks.onEngineStatus?.('Speech Detected');
    };

    rec.onresult = (event) => {
      if (rec !== this.recognition) return;
      this.consecutiveErrors = 0;
      this.lastActivityAt = Date.now();

      let interim = '';
      let interimConfidence = 0.9;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const alt = result[0];
        if (!alt) continue;
        const transcript = alt.transcript.trim();
        if (!transcript) continue;

        if (result.isFinal) {
          this.clearInterimCommitTimer();
          this.latestInterim = '';
          this.latestInterimConfidence = 0.9;
          this.callbacks.onInterim('');
          this.callbacks.onFinal(transcript, alt.confidence ?? 0);
        } else {
          interim += `${transcript} `;
          if (alt.confidence && alt.confidence > 0) {
            interimConfidence = alt.confidence;
          }
        }
      }

      const trimmedInterim = interim.trim();
      if (trimmedInterim) {
        const textChanged = trimmedInterim !== this.latestInterim;
        this.latestInterim = trimmedInterim;
        this.latestInterimConfidence = interimConfidence;
        this.callbacks.onInterim(trimmedInterim);
        // Only reset the silence commit timer when new words arrive
        if (textChanged || this.interimCommitTimer === null) {
          this.scheduleInterimCommit();
        }
      }
    };

    rec.onerror = (event) => {
      if (rec !== this.recognition) return;
      if (event.error === 'aborted' || event.error === 'no-speech') {
        return;
      }
      if (
        event.error === 'not-allowed' ||
        event.error === 'service-not-allowed' ||
        event.error === 'audio-capture'
      ) {
        this.active = false;
        this.teardownCurrentInstance();
        this.callbacks.onStateChange(false);
        this.callbacks.onError(
          event.error === 'audio-capture'
            ? 'No working microphone detected by the browser.'
            : 'Microphone permission denied. Please allow mic access in browser settings.',
          true
        );
        return;
      }

      this.consecutiveErrors += 1;
      if (event.error === 'network' || this.consecutiveErrors >= 3) {
        this.active = false;
        this.teardownCurrentInstance();
        this.callbacks.onStateChange(false);
        this.callbacks.onError(
          event.error === 'network'
            ? 'Browser SpeechRecognition could not reach its speech service (common in Brave/Arc/offline mode). Use Chrome/Safari/Edge online for live mic STT, or use the Voice Test Lab below.'
            : `Voice recognition stopped after repeated errors (${event.error}).`,
          true
        );
        return;
      }
      this.callbacks.onError(`Voice engine warning: ${event.error}`, false);
    };

    rec.onend = () => {
      if (rec !== this.recognition) return;
      this.recognition = null;
      if (this.active && !this.pausedForTts) {
        this.restartSoon(220);
      } else if (!this.active) {
        this.callbacks.onStateChange(false);
      }
    };

    try {
      rec.start();
      this.callbacks.onStateChange(true);
      return true;
    } catch (err) {
      this.recognition = null;
      this.startFailures += 1;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (/not-allowed|permission|denied/i.test(errMsg) || this.startFailures >= 3) {
        this.active = false;
        this.clearWatchdog();
        this.callbacks.onEngineStatus?.('Error');
        this.callbacks.onStateChange(false);
        this.callbacks.onError(
          `Speech engine could not start (${errMsg}). Check browser mic permissions or try Chrome.`,
          true
        );
        return false;
      }
      this.callbacks.onEngineStatus?.('Restarting…');
      this.restartSoon(320);
      return true;
    }
  }
}

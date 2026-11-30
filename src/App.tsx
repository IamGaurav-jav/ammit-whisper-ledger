import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Download,
  Ear,
  Mic,
  MicOff,
  RotateCcw,
  Trash2,
  Volume2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { AudioTelemetry, NearFieldAudioPipeline } from './audio/nearFieldFilter';
import {
  clearAllEntries,
  exportEntriesToCsv,
  loadAllEntries,
  persistEntry,
  removeEntry,
} from './storage/ledgerDb';
import {
  LedgerEntry,
  PendingClarification,
  VoiceLanguage,
} from './types/ledger';
import {
  processVoiceUtterance,
  summarizeCustomers,
} from './voice/conversationFlow';
import {
  AmbientSpeechEngine,
  isSafariBrowser,
  isSpeechRecognitionSupported,
} from './voice/speechEngine';
import { playEarcon, primeWhisperTts, speakWhisper } from './voice/whisperTts';

const DEFAULT_TELEMETRY: AudioTelemetry = {
  rms: 0,
  estimatedDb: -60,
  bars: new Array(16).fill(0.08),
  active: false,
};

function isConfiguredKey(value?: string): boolean {
  const trimmed = value?.trim();
  if (!trimmed) return false;
  return !/^(?:your_|placeholder|changeme|example)/i.test(trimmed);
}

export default function App() {
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [language, setLanguage] = useState<VoiceLanguage>('hi-IN');
  const [isAmbientOn, setIsAmbientOn] = useState(false);
  const [isWhisperingReply, setIsWhisperingReply] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [lastTranscript, setLastTranscript] = useState('');
  const [lastConfidence, setLastConfidence] = useState<number | null>(null);
  const [whisperReply, setWhisperReply] = useState('');
  const [ignoredReason, setIgnoredReason] = useState<string | null>(null);
  const [pendingClarification, setPendingClarification] =
    useState<PendingClarification | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<AudioTelemetry>(DEFAULT_TELEMETRY);
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  // Settings & Demo Lab state
  const [labOpen, setLabOpen] = useState(false);
  const [whisperVolume, setWhisperVolume] = useState(0.65);
  const [confidenceThreshold, setConfidenceThreshold] = useState(0.85);
  const [simulateStreetNoise, setSimulateStreetNoise] = useState(false);

  const wisprKeySet = isConfiguredKey(import.meta.env.VITE_WISPR_API_KEY);
  const openAiKeySet = isConfiguredKey(import.meta.env.VITE_OPENAI_API_KEY);
  const speechSupported = useMemo(() => isSpeechRecognitionSupported(), []);
  const safariBrowser = useMemo(() => isSafariBrowser(), []);

  // Refs prevent stale closures inside continuous speech callbacks
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const pendingRef = useRef(pendingClarification);
  pendingRef.current = pendingClarification;
  const langRef = useRef(language);
  langRef.current = language;
  const volRef = useRef(whisperVolume);
  volRef.current = whisperVolume;
  const thresholdRef = useRef(confidenceThreshold);
  thresholdRef.current = confidenceThreshold;
  const noiseSimRef = useRef(simulateStreetNoise);
  noiseSimRef.current = simulateStreetNoise;

  const audioPipelineRef = useRef<NearFieldAudioPipeline | null>(null);
  const speechEngineRef = useRef<AmbientSpeechEngine | null>(null);
  const ttsSeqRef = useRef(0);

  // Load offline IndexedDB ledger on mount
  useEffect(() => {
    loadAllEntries().then((items) => setEntries(items));

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Poll Web Audio near-field telemetry while listening (or gentle pulse in Safari mode)
  useEffect(() => {
    if (!isAmbientOn) {
      setTelemetry(DEFAULT_TELEMETRY);
      return;
    }
    const id = window.setInterval(() => {
      if (audioPipelineRef.current && !safariBrowser) {
        setTelemetry(audioPipelineRef.current.getTelemetry());
      } else {
        const t = Date.now() / 180;
        const bars = Array.from({ length: 16 }, (_, i) =>
          Math.max(0.14, Math.min(0.85, 0.28 + 0.25 * Math.sin(t + i * 0.55)))
        );
        setTelemetry({
          rms: 0.12,
          estimatedDb: -32,
          bars,
          active: true,
        });
      }
    }, 90);
    return () => window.clearInterval(id);
  }, [isAmbientOn, safariBrowser]);

  const deliverWhisperFeedback = useCallback(
    async (text: string, earcon: 'logged' | 'clarify' | 'error') => {
      if (!text) return;
      const mySeq = ++ttsSeqRef.current;
      setWhisperReply(text);
      setIsWhisperingReply(true);
      speechEngineRef.current?.pauseForTts();
      playEarcon(earcon, volRef.current);
      await speakWhisper(text, {
        volume: volRef.current,
        language: langRef.current,
      });
      if (ttsSeqRef.current !== mySeq) return;
      setIsWhisperingReply(false);
      speechEngineRef.current?.resumeAfterTts();
    },
    []
  );

  const handleUtterance = useCallback(
    async (rawText: string, rawConfidence: number) => {
      const effectiveSttConfidence =
        noiseSimRef.current && !pendingRef.current
          ? 0.72
          : rawConfidence > 0
            ? rawConfidence
            : 0.92;

      setLastTranscript(rawText);
      setLastConfidence(effectiveSttConfidence);
      setErrorMsg(null);
      setIgnoredReason(null);

      // Reset street noise toggle after triggering one simulated clarify turn
      if (noiseSimRef.current && !pendingRef.current) {
        setSimulateStreetNoise(false);
      }

      const outcome = processVoiceUtterance({
        transcript: rawText,
        sttConfidence: effectiveSttConfidence,
        confidenceThreshold: thresholdRef.current,
        language: langRef.current,
        pendingClarification: pendingRef.current,
        entries: entriesRef.current,
      });

      if (outcome.type === 'logged') {
        setPendingClarification(null);
        setEntries((prev) => [outcome.entry, ...prev]);
        await persistEntry(outcome.entry);
        await deliverWhisperFeedback(outcome.whisperText, 'logged');
        return;
      }

      if (outcome.type === 'clarify') {
        setPendingClarification(outcome.pendingClarification);
        await deliverWhisperFeedback(outcome.whisperText, 'clarify');
        return;
      }

      if (outcome.type === 'undone') {
        setPendingClarification(null);
        setEntries((prev) =>
          prev.filter((item) => item.id !== outcome.removedEntry.id)
        );
        await removeEntry(outcome.removedEntry.id);
        await deliverWhisperFeedback(outcome.whisperText, 'logged');
        return;
      }

      if (outcome.type === 'balance' || outcome.type === 'cancelled') {
        setPendingClarification(null);
        await deliverWhisperFeedback(outcome.whisperText, 'logged');
        return;
      }

      setPendingClarification(outcome.pendingClarification);
      if (outcome.type === 'ignored' && outcome.reason) {
        setIgnoredReason(outcome.reason);
      }
      if (outcome.whisperText) {
        await deliverWhisperFeedback(outcome.whisperText, 'error');
      }
    },
    [deliverWhisperFeedback]
  );

  // Initialize SpeechEngine instance once (never tear down on TTS re-renders)
  useEffect(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.getVoices();
    }

    const engine = new AmbientSpeechEngine({
      onInterim: (text) => setInterimTranscript(text),
      onFinal: (text, confidence) => {
        setInterimTranscript('');
        void handleUtterance(text, confidence);
      },
      onError: (message, fatal) => {
        setErrorMsg(message);
        if (fatal) {
          setIsAmbientOn(false);
          setLabOpen(true);
          void audioPipelineRef.current?.stop();
        }
      },
      onStateChange: () => {
        // Explicit start/stop/fatal callbacks manage isAmbientOn
      },
    });
    speechEngineRef.current = engine;

    return () => {
      engine.stop();
      void audioPipelineRef.current?.stop();
    };
  }, [handleUtterance]);

  const toggleAmbientMic = async () => {
    if (isAmbientOn) {
      speechEngineRef.current?.stop();
      await audioPipelineRef.current?.stop();
      setIsAmbientOn(false);
      setInterimTranscript('');
      return;
    }

    // Unlock Web Audio + SpeechSynthesis inside the direct click gesture
    primeWhisperTts();
    setErrorMsg(null);
    // Avoid dual CoreAudio mic contention in Safari (webkitSpeechRecognition runs solo cleanly)
    if (!safariBrowser) {
      try {
        if (!audioPipelineRef.current) {
          audioPipelineRef.current = new NearFieldAudioPipeline();
        }
        await audioPipelineRef.current.start();
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Could not start microphone near-field filter.'
        );
        return;
      }
    }

    playEarcon('listening', whisperVolume);
    const started = speechEngineRef.current?.start(language) ?? false;
    if (started) {
      setIsAmbientOn(true);
    } else {
      await audioPipelineRef.current?.stop();
      setIsAmbientOn(false);
    }
  };

  const toggleLanguage = () => {
    const next: VoiceLanguage = language === 'hi-IN' ? 'en-IN' : 'hi-IN';
    setLanguage(next);
    speechEngineRef.current?.setLanguage(next);
  };

  const handleDeleteEntry = async (id: string) => {
    setEntries((prev) => prev.filter((e) => e.id !== id));
    await removeEntry(id);
  };

  const handleUndoLast = async () => {
    if (entries.length === 0) return;
    const [latest] = entries;
    setEntries((prev) => prev.slice(1));
    await removeEntry(latest.id);
    await deliverWhisperFeedback(
      `Undone ${latest.customer} ${latest.amount}.`,
      'logged'
    );
  };

  const handleClearLedger = async () => {
    setEntries([]);
    setPendingClarification(null);
    await clearAllEntries();
  };

  const handleExportCsv = () => {
    const csv = exportEntriesToCsv(entries);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `ammit-ledger-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const customerSummaries = useMemo(() => summarizeCustomers(entries), [entries]);

  const totals = useMemo(() => {
    let udhaar = 0;
    let jama = 0;
    let change = 0;
    for (const entry of entries) {
      if (entry.action === 'udhaar') udhaar += entry.amount;
      if (entry.action === 'jama') jama += entry.amount;
      change += entry.change;
    }
    return { udhaar, jama, change };
  }, [entries]);

  const latestEntry = entries[0] ?? null;

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <div className="brand-title">
            <Ear size={19} color="#22c55e" />
            <span>Ammit Whisper</span>
          </div>
          <div className="brand-sub">Hands-free local khata &amp; change</div>
        </div>
        <div className="top-actions">
          <button
            type="button"
            className="pill-btn"
            onClick={toggleLanguage}
            title="Switch speech recognition accent/script"
          >
            {language === 'hi-IN' ? 'हिन्दी + Hinglish' : 'English-IN'}
          </button>
          <span className={`pill-badge ${isOnline ? '' : 'offline'}`}>
            {isOnline ? <Wifi size={12} /> : <WifiOff size={12} />}
            {isOnline ? 'Local DB' : 'Offline'}
          </span>
        </div>
      </header>

      {/* Primary Voice-First Control */}
      <section
        className={`voice-hero ${
          pendingClarification
            ? 'clarifying'
            : isAmbientOn
              ? 'listening'
              : ''
        }`}
      >
        <div className="orb-wrap">
          <button
            type="button"
            className={`mic-orb ${
              pendingClarification
                ? 'clarifying'
                : isAmbientOn
                  ? 'active'
                  : ''
            }`}
            onClick={() => void toggleAmbientMic()}
            aria-label={isAmbientOn ? 'Stop ambient listening' : 'Start ambient listening'}
          >
            {isAmbientOn ? (
              <Mic size={34} color={pendingClarification ? '#f59e0b' : '#22c55e'} />
            ) : (
              <MicOff size={32} color="#94a3b8" />
            )}
            <span className="mic-orb-label">
              {pendingClarification
                ? 'Clarify'
                : isAmbientOn
                  ? 'Listening'
                  : 'Tap Mic'}
            </span>
          </button>
        </div>

        <div>
          <div className="voice-state-title">
            {pendingClarification
              ? pendingClarification.promptText
              : isWhisperingReply
                ? 'Whispering to earpiece…'
                : isAmbientOn
                  ? 'Ambient Mode Active — Murmur Anytime'
                  : 'Tap once for hands-free whisper logging'}
          </div>
          <div className="voice-state-hint">
            {pendingClarification
              ? 'Restate just the amount (e.g. "50"), ask another command, or tap Cancel.'
              : 'Say: "Ramesh ko 100 diya 50 liya" (partial), "30 ticket 100 note" (change), or "Ramesh 50 udhaar".'}
          </div>
        </div>

        {/* Near-field audio DSP spectrum */}
        <div className="spectrum-row">
          <div className="spectrum-bars" aria-hidden="true">
            {telemetry.bars.map((bar, idx) => (
              <div
                key={idx}
                className="spectrum-bar"
                style={{
                  height: `${Math.round(bar * 24)}px`,
                  opacity: telemetry.active ? 0.9 : 0.25,
                }}
              />
            ))}
          </div>
          <span className="spectrum-meta">
            {safariBrowser
              ? telemetry.active
                ? 'Safari Speech Mic Active'
                : 'Speech Mic Ready'
              : `DSP 150Hz–3.8kHz · ${telemetry.active ? `${telemetry.estimatedDb} dB` : 'Idle'}`}
          </span>
        </div>

        {(interimTranscript || lastTranscript) && (
          <div className="transcript-box">
            <div className="transcript-head">
              <span>
                {interimTranscript
                  ? 'HEARING LIVE… (auto-logs ~1.4s after pause)'
                  : 'LAST HEARD'}
              </span>
              {interimTranscript ? (
                <button
                  type="button"
                  className="pill-btn"
                  style={{ padding: '2px 8px', fontSize: '0.7rem' }}
                  onClick={() => speechEngineRef.current?.commitPendingInterim()}
                >
                  Log Now
                </button>
              ) : (
                lastConfidence !== null && (
                  <span
                    style={{
                      color:
                        lastConfidence >= confidenceThreshold
                          ? '#22c55e'
                          : '#f59e0b',
                    }}
                  >
                    {Math.round(lastConfidence * 100)}% conf
                  </span>
                )
              )}
            </div>
            <div className="transcript-text">
              {interimTranscript || lastTranscript}
            </div>
            {!interimTranscript && ignoredReason && (
              <div style={{ fontSize: '0.76rem', color: '#f59e0b', marginTop: 2 }}>
                {ignoredReason}
              </div>
            )}
          </div>
        )}

        {whisperReply && (
          <div
            className={`whisper-reply ${pendingClarification ? 'clarify' : ''}`}
          >
            <Volume2 size={18} style={{ flexShrink: 0 }} />
            <span style={{ flex: 1 }}>Whispered: “{whisperReply}”</span>
            {pendingClarification && (
              <button
                type="button"
                className="pill-btn"
                style={{ padding: '3px 9px', fontSize: '0.72rem' }}
                onClick={() => {
                  setPendingClarification(null);
                  setWhisperReply('Cancelled.');
                }}
              >
                Cancel
              </button>
            )}
          </div>
        )}

        {errorMsg && <div className="error-banner">{errorMsg}</div>}
      </section>

      {/* Latest Logged Card (Glanceable High Contrast) */}
      {latestEntry && (
        <section className="spotlight-card" aria-label="Latest transaction">
          <div className="spotlight-top">
            <div>
              <span className={`tag ${latestEntry.action}`}>
                {latestEntry.action === 'udhaar'
                  ? 'Udhaar Given'
                  : latestEntry.action === 'jama'
                    ? 'Jama Received'
                    : 'Cash / Ticket'}
              </span>
              <div className="spotlight-customer">{latestEntry.customer}</div>
            </div>
            <div className={`spotlight-amount ${latestEntry.action}`}>
              {latestEntry.action === 'udhaar'
                ? `+₹${latestEntry.amount}`
                : `₹${latestEntry.amount}`}
            </div>
          </div>

          <div className="brand-sub" style={{ fontSize: '0.84rem' }}>
            {latestEntry.action === 'udhaar' &&
            latestEntry.grossAmount &&
            latestEntry.cashTendered !== null &&
            latestEntry.cashTendered < latestEntry.grossAmount
              ? `Math: ₹${latestEntry.grossAmount} given − ₹${latestEntry.cashTendered} received = ₹${latestEntry.amount} udhaar due`
              : latestEntry.change > 0 && latestEntry.action === 'udhaar'
                ? `Math: ₹${latestEntry.amount} udhaar logged · ₹${latestEntry.cashTendered} note taken → ₹${latestEntry.change} change to return`
                : latestEntry.change > 0
                  ? `Math: ₹${latestEntry.cashTendered} note − ₹${latestEntry.amount} = ₹${latestEntry.change} change to return`
                  : latestEntry.action === 'udhaar'
                    ? `Math: Added ₹${latestEntry.amount} to ${latestEntry.customer}'s udhaar`
                    : latestEntry.action === 'jama'
                      ? `Math: Subtracted ₹${latestEntry.amount} paid by ${latestEntry.customer}`
                      : `Math: Cash sale ₹${latestEntry.amount} logged`}
          </div>

          {latestEntry.change > 0 && (
            <div className="change-banner">
              <span>
                Change to return (₹{latestEntry.cashTendered} note)
              </span>
              <span className="change-banner-val">₹{latestEntry.change}</span>
            </div>
          )}
        </section>
      )}

      {/* Totals Strip */}
      <section className="kpi-grid">
        <div className="kpi-box">
          <div className="kpi-label">Udhaar</div>
          <div className="kpi-value" style={{ color: '#f59e0b' }}>
            ₹{totals.udhaar}
          </div>
        </div>
        <div className="kpi-box">
          <div className="kpi-label">Jama</div>
          <div className="kpi-value" style={{ color: '#22c55e' }}>
            ₹{totals.jama}
          </div>
        </div>
        <div className="kpi-box">
          <div className="kpi-label">Change Given</div>
          <div className="kpi-value" style={{ color: '#38bdf8' }}>
            ₹{totals.change}
          </div>
        </div>
      </section>

      {/* Customer Khata Balances */}
      {customerSummaries.length > 0 && (
        <section className="section-card">
          <div className="section-header">
            <span className="section-title">Customer Khata</span>
            <span className="brand-sub">{customerSummaries.length} accounts</span>
          </div>
          <div className="customer-chips">
            {customerSummaries.map((c) => (
              <div key={c.customer} className="customer-chip">
                <span>{c.customer}:</span>
                <span
                  style={{
                    color:
                      c.netUdhaar > 0
                        ? '#f59e0b'
                        : c.netUdhaar < 0
                          ? '#22c55e'
                          : '#94a3b8',
                  }}
                >
                  {c.netUdhaar >= 0
                    ? `₹${c.netUdhaar} due`
                    : `₹${Math.abs(c.netUdhaar)} adv`}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Recent Ledger Entries */}
      <section className="section-card">
        <div className="section-header">
          <span className="section-title">
            Local Ledger ({entries.length})
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            {entries.length > 0 && (
              <>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => void handleUndoLast()}
                  title="Undo latest entry"
                >
                  <RotateCcw size={12} style={{ marginRight: 4 }} />
                  Undo
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={handleExportCsv}
                  title="Export CSV"
                >
                  <Download size={12} />
                </button>
              </>
            )}
          </div>
        </div>

        {entries.length === 0 ? (
          <div className="brand-sub">
            No transactions yet. Tap the microphone above and whisper a transaction.
          </div>
        ) : (
          <div className="tx-list">
            {entries.map((entry) => (
              <div key={entry.id} className="tx-item">
                <div className="tx-main">
                  <div className="tx-title">
                    <span>{entry.customer}</span>
                    <span className={`tag ${entry.action}`}>{entry.action}</span>
                    {entry.change > 0 && (
                      <span className="tag cash_sale">
                        change ₹{entry.change}
                      </span>
                    )}
                  </div>
                  <div className="tx-sub">
                    {new Date(entry.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}{' '}
                    · “{entry.rawTranscript}”
                  </div>
                </div>
                <div className="tx-right">
                  <span className="tx-amt">₹{entry.amount}</span>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void handleDeleteEntry(entry.id)}
                    aria-label={`Delete ${entry.customer} entry`}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Collapsible Voice Settings & Edge-Case Demo Lab */}
      <section className="section-card">
        <button
          type="button"
          className="drawer-toggle"
          onClick={() => setLabOpen((v) => !v)}
        >
          <span>Voice Settings &amp; Edge-Case Test Lab</span>
          {labOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>

        {labOpen && (
          <div className="lab-grid">
            <div className="control-row">
              <span>Earpiece Whisper Volume ({Math.round(whisperVolume * 100)}%)</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={whisperVolume}
                  onChange={(e) => setWhisperVolume(Number(e.target.value))}
                />
                <button
                  type="button"
                  className="pill-btn"
                  style={{ padding: '4px 9px', fontSize: '0.72rem' }}
                  onClick={() =>
                    void deliverWhisperFeedback('Logged: Ramesh owes 50.', 'logged')
                  }
                >
                  Test Voice
                </button>
              </div>
            </div>

            <div className="control-row">
              <span>
                Confidence Gate ({Math.round(confidenceThreshold * 100)}%)
              </span>
              <input
                type="range"
                min={0.7}
                max={0.95}
                step={0.05}
                value={confidenceThreshold}
                onChange={(e) => setConfidenceThreshold(Number(e.target.value))}
              />
            </div>

            <label className="control-row">
              <span>Simulate Street Noise (&lt;85% confidence on next phrase)</span>
              <input
                type="checkbox"
                checked={simulateStreetNoise}
                onChange={(e) => setSimulateStreetNoise(e.target.checked)}
              />
            </label>

            <div>
              <div className="brand-sub" style={{ marginBottom: 6 }}>
                Quick voice-pipeline check (for browsers without mic STT or quick demo):
              </div>
              <div className="sample-btns">
                <button
                  type="button"
                  className="sample-btn"
                  onClick={() =>
                    void handleUtterance(
                      'Ramesh ko 100 diya 50 liya',
                      0.95
                    )
                  }
                >
                  Partial: “Ramesh ko 100 diya 50 liya”
                </button>
                <button
                  type="button"
                  className="sample-btn"
                  onClick={() =>
                    void handleUtterance(
                      'Ramesh को पचास उधार दिया। सौ का note लिया।',
                      0.94
                    )
                  }
                >
                  “Ramesh को पचास उधार दिया। सौ का note लिया।”
                </button>
                <button
                  type="button"
                  className="sample-btn"
                  onClick={() =>
                    void handleUtterance(
                      'Ramesh ko 25 udhar diya 100 ka note',
                      0.72
                    )
                  }
                >
                  Low-conf 72% (triggers “Repeat amount”)
                </button>
                <button
                  type="button"
                  className="sample-btn"
                  onClick={() => void handleUtterance('पचास', 0.95)}
                >
                  Clarify: “पचास”
                </button>
                <button
                  type="button"
                  className="sample-btn"
                  onClick={() =>
                    void handleUtterance('30 ka ticket 100 ka note', 0.93)
                  }
                >
                  Bus ticket: “30 ka ticket 100 ka note”
                </button>
                <button
                  type="button"
                  className="sample-btn"
                  onClick={() =>
                    void handleUtterance('Suresh ने दो सौ जमा किया', 0.95)
                  }
                >
                  “Suresh ने दो सौ जमा किया”
                </button>
                <button
                  type="button"
                  className="sample-btn"
                  onClick={() => void handleUtterance('Ramesh का हिसाब', 0.95)}
                >
                  Query: “Ramesh का हिसाब”
                </button>
              </div>
            </div>

            <div className="control-row">
              <span>Browser SpeechRecognition</span>
              <span style={{ color: speechSupported ? '#22c55e' : '#f59e0b', fontWeight: 700 }}>
                {speechSupported ? 'Supported' : 'Unavailable (use Test Lab)'}
              </span>
            </div>
            <div className="control-row">
              <span>Optional Wispr / OpenAI Cloud Keys</span>
              <span style={{ color: wisprKeySet || openAiKeySet ? '#22c55e' : '#f59e0b', fontWeight: 700 }}>
                {wisprKeySet || openAiKeySet ? 'configured' : 'key not set (using free local mode)'}
              </span>
            </div>

            {entries.length > 0 && (
              <button
                type="button"
                className="pill-btn"
                style={{ alignSelf: 'flex-start', borderColor: '#ef4444', color: '#fecaca' }}
                onClick={() => void handleClearLedger()}
              >
                Clear Local Ledger
              </button>
            )}
          </div>
        )}
      </section>

      <footer
        className="brand-sub"
        style={{
          textAlign: 'center',
          paddingTop: 4,
          display: 'flex',
          justifyContent: 'center',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <span>Voice Engine: Browser Web Speech ($0)</span>
        <span>·</span>
        <span>
          Cloud STT API:{' '}
          <strong style={{ color: wisprKeySet || openAiKeySet ? '#22c55e' : '#f59e0b' }}>
            {wisprKeySet || openAiKeySet ? 'configured' : 'key not set'}
          </strong>
        </span>
      </footer>
    </main>
  );
}

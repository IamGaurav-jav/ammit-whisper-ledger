export interface AudioTelemetry {
  rms: number;
  estimatedDb: number;
  bars: number[];
  active: boolean;
}

/**
 * Real-time Web Audio DSP pipeline tuned for close-proximity whispers
 * in noisy Indian street/bus environments:
 * Mic -> Highpass (150Hz) -> Lowpass (3800Hz) -> DynamicsCompressor -> Analyser
 */
export class NearFieldAudioPipeline {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private highpass: BiquadFilterNode | null = null;
  private lowpass: BiquadFilterNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private timeBuffer: Float32Array<ArrayBuffer> | null = null;
  private freqBuffer: Uint8Array<ArrayBuffer> | null = null;

  async start(): Promise<void> {
    if (this.ctx) return;

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone access is not supported in this browser.');
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;

    this.ctx = new AudioCtx();
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume().catch(() => {});
    }
    this.source = this.ctx.createMediaStreamSource(this.stream);

    // Attenuate traffic & bus engine rumble (<150 Hz)
    this.highpass = this.ctx.createBiquadFilter();
    this.highpass.type = 'highpass';
    this.highpass.frequency.value = 150;
    this.highpass.Q.value = 0.85;

    // Attenuate shrill horns & metallic clatter (>3800 Hz)
    this.lowpass = this.ctx.createBiquadFilter();
    this.lowpass.type = 'lowpass';
    this.lowpass.frequency.value = 3800;
    this.lowpass.Q.value = 0.85;

    // Lift soft near-field whispers while taming sudden loud peaks
    this.compressor = this.ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -34;
    this.compressor.knee.value = 24;
    this.compressor.ratio.value = 6;
    this.compressor.attack.value = 0.005;
    this.compressor.release.value = 0.14;

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.72;

    this.source.connect(this.highpass);
    this.highpass.connect(this.lowpass);
    this.lowpass.connect(this.compressor);
    this.compressor.connect(this.analyser);

    this.timeBuffer = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));
    this.freqBuffer = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
  }

  getTelemetry(): AudioTelemetry {
    if (!this.analyser || !this.timeBuffer || !this.freqBuffer) {
      return {
        rms: 0,
        estimatedDb: -60,
        bars: new Array(16).fill(0.08),
        active: false,
      };
    }

    this.analyser.getFloatTimeDomainData(this.timeBuffer);
    let sumSq = 0;
    for (let i = 0; i < this.timeBuffer.length; i++) {
      const sample = this.timeBuffer[i];
      sumSq += sample * sample;
    }
    const rms = Math.sqrt(sumSq / this.timeBuffer.length);
    const db = Math.max(-60, Math.min(0, 20 * Math.log10(Math.max(rms, 1e-4))));

    this.analyser.getByteFrequencyData(this.freqBuffer);
    const barCount = 16;
    const step = Math.max(1, Math.floor(this.freqBuffer.length / barCount));
    const bars: number[] = [];
    for (let i = 0; i < barCount; i++) {
      let acc = 0;
      for (let j = 0; j < step; j++) {
        acc += this.freqBuffer[i * step + j] ?? 0;
      }
      const normalized = acc / (step * 255);
      bars.push(Math.max(0.08, Math.min(1, normalized * 1.45)));
    }

    return {
      rms,
      estimatedDb: Math.round(db),
      bars,
      active: true,
    };
  }

  async stop(): Promise<void> {
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    if (this.ctx) {
      await this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.source = null;
    this.highpass = null;
    this.lowpass = null;
    this.compressor = null;
    this.analyser = null;
    this.timeBuffer = null;
    this.freqBuffer = null;
  }
}

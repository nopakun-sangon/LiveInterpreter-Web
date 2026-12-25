/**
 * Real-time AudioWorkletProcessor running on the browser's dedicated audio rendering thread
 * (immune to background tab throttling while watching videos or attending meetings).
 *
 * Responsibilities:
 * 1. Mix stereo -> mono if needed
 * 2. Anti-aliased downsampling from native AudioContext sampleRate (48kHz / 44.1kHz) -> 16,000 Hz
 * 3. High-pass DC-offset filter + optional Noise-Gated Adaptive Gain Control (AGC) for Mic mode
 * 4. Emit 100ms chunks (1,600 float samples at 16kHz) + visual RMS level
 */
class InterpreterAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.enableAgc = false;
    this.isPaused = false;

    // Downsampler fractional accumulator
    this.resampleAccum = 0;
    this.resampleCount = 0;
    this.sourceCursor = 0;

    // High-pass & AGC state
    this.prevIn = 0;
    this.prevHp = 0;
    this.smoothedRms = 0.05;
    this.currentGain = 1.6;

    // 100ms output frame @ 16kHz = 1600 samples
    this.chunkSize = 1600;
    this.outBuffer = new Float32Array(this.chunkSize);
    this.outIndex = 0;

    this.port.onmessage = (event) => {
      const msg = event.data || {};
      if (typeof msg.enableAgc === 'boolean') {
        this.enableAgc = msg.enableAgc;
      }
      if (typeof msg.isPaused === 'boolean') {
        this.isPaused = msg.isPaused;
      }
      if (msg.reset) {
        this.prevIn = 0;
        this.prevHp = 0;
        this.smoothedRms = 0.05;
        this.currentGain = 1.6;
        this.outIndex = 0;
      }
    };
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0 || this.isPaused) {
      return true;
    }

    const ch0 = input[0];
    const ch1 = input.length > 1 ? input[1] : null;
    const len = ch0.length;
    if (len === 0) return true;

    const ratio = sampleRate / this.targetRate;

    for (let i = 0; i < len; i++) {
      const mono = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
      this.resampleAccum += mono;
      this.resampleCount += 1;
      this.sourceCursor += 1;

      if (this.sourceCursor >= ratio) {
        this.sourceCursor -= ratio;
        const downsampled = this.resampleAccum / this.resampleCount;
        this.resampleAccum = 0;
        this.resampleCount = 0;

        // DC-offset / sub-bass high-pass filter
        const hp = downsampled - this.prevIn + 0.995 * this.prevHp;
        this.prevIn = downsampled;
        this.prevHp = hp;

        this.outBuffer[this.outIndex++] = hp;

        if (this.outIndex >= this.chunkSize) {
          this.flushChunk();
        }
      }
    }

    return true;
  }

  flushChunk() {
    const frame = new Float32Array(this.chunkSize);
    let sumSq = 0;
    for (let i = 0; i < this.chunkSize; i++) {
      const v = this.outBuffer[i];
      frame[i] = v;
      sumSq += v * v;
    }
    this.outIndex = 0;

    const rms = Math.sqrt(sumSq / this.chunkSize);
    const NOISE_GATE = 0.0045;
    const TARGET_RMS = 0.11;
    const MAX_GAIN = 5.5;

    if (this.enableAgc) {
      if (rms > NOISE_GATE) {
        const alpha = rms > this.smoothedRms ? 0.25 : 0.05;
        this.smoothedRms = alpha * rms + (1 - alpha) * this.smoothedRms;
        const desired = Math.min(MAX_GAIN, Math.max(1.0, TARGET_RMS / Math.max(0.008, this.smoothedRms)));
        this.currentGain = 0.2 * desired + 0.8 * this.currentGain;
      } else {
        this.currentGain = 0.05 * 1.5 + 0.95 * this.currentGain;
      }

      const effectiveGain = rms < NOISE_GATE * 0.6 ? 1.0 : this.currentGain;
      for (let i = 0; i < this.chunkSize; i++) {
        const boosted = frame[i] * effectiveGain;
        const limited = boosted / (1 + 0.22 * Math.abs(boosted));
        frame[i] = Math.max(-0.98, Math.min(0.98, limited));
      }
    }

    const postRms = this.enableAgc ? rms * this.currentGain : rms;
    const level = Math.min(1.0, Math.max(0.0, postRms / 0.16));

    this.port.postMessage(
      { type: 'audio', samples: frame, level },
      [frame.buffer]
    );
  }
}

registerProcessor('interpreter-audio-processor', InterpreterAudioProcessor);


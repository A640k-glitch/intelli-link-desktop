// Phase 0 capture worklet: resample the mic stream to 16 kHz PCM16 and
// post ~40 ms chunks. This is intentionally small; production will live in
// src/voice/audio.js with tests.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.phase = 0;
    this.sum = 0;
    this.count = 0;
    this.chunk = new Int16Array(640);
    this.index = 0;
    this.rmsSum = 0;
    this.rmsCount = 0;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;

    for (let i = 0; i < channel.length; i++) {
      const sample = channel[i];
      this.sum += sample;
      this.count++;
      this.phase += this.targetRate;
      if (this.phase < sampleRate) continue;

      this.phase -= sampleRate;
      const value = this.sum / this.count;
      this.sum = 0;
      this.count = 0;

      const clamped = Math.max(-1, Math.min(1, value));
      this.chunk[this.index++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      this.rmsSum += value * value;
      this.rmsCount++;

      if (this.index < this.chunk.length) continue;

      const copy = new Int16Array(this.chunk);
      this.port.postMessage(
        {
          type: 'audio',
          buffer: copy.buffer,
          rms: Math.sqrt(this.rmsSum / Math.max(1, this.rmsCount)),
        },
        [copy.buffer],
      );
      this.index = 0;
      this.rmsSum = 0;
      this.rmsCount = 0;
    }
    return true;
  }
}

registerProcessor('capture', CaptureProcessor);

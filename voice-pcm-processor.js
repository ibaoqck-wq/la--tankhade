const targetPcmRate = 16000;
const captureSamples = targetPcmRate * 5;

class LatenkhadePcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.inputRate = Math.round(sampleRate);
    this.pcm = new Int16Array(captureSamples);
    this.offset = 0;
    this.weight = 0;
    this.sum = 0;
  }

  process(inputs) {
    if (!this.pcm) return false;
    const channel = inputs[0]?.[0];
    if (!channel) return true;

    // Integrate each input sample over its share of the output interval. This
    // averages the input on downsampling and preserves fractional rates.
    for (const value of channel) {
      let remaining = targetPcmRate;
      while (remaining > 0) {
        const overlap = Math.min(remaining, this.inputRate - this.weight);
        this.sum += (Number.isFinite(value) ? value : 0) * overlap;
        this.weight += overlap;
        remaining -= overlap;
        if (this.weight < this.inputRate) continue;

        const sample = Math.max(-1, Math.min(1, this.sum / this.inputRate));
        this.pcm[this.offset++] = Math.round(sample * (sample < 0 ? 32768 : 32767));
        this.weight = 0;
        this.sum = 0;
        if (this.offset === captureSamples) {
          this.port.postMessage(this.pcm, [this.pcm.buffer]);
          this.pcm = null;
          return false;
        }
      }
    }
    return true;
  }
}

registerProcessor('latenkhade-pcm', LatenkhadePcmProcessor);

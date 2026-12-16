class TellusBrowserMicrophone extends AudioWorkletProcessor {
  constructor(options) {
    super(options);
    this.inputGeneration = options.processorOptions.inputGeneration;
    this.timeOriginMs = options.processorOptions.timeOriginMs;
    this.pending = new Float32Array(Math.ceil(sampleRate / 10));
    this.minimumFrames = Math.ceil(sampleRate / 100);
    this.pendingFrames = 0;
    this.pendingTimestampMs = 0;
    this.outstanding = false;
    this.active = true;
    this.port.onmessage = (event) => {
      if (event.data.kind === 'stop') { this.active = false; this.pendingFrames = 0; return; }
      if (event.data.kind === 'ack' && event.data.inputGeneration === this.inputGeneration) {
        this.outstanding = false;
        this.sendPending();
      }
    };
  }

  process(inputs) {
    if (!this.active) return false;
    const channels = inputs[0];
    const length = channels?.[0]?.length ?? 0;
    if (!length) return true;
    if (this.pendingFrames + length > this.pending.length) {
      this.active = false;
      this.port.postMessage({ kind: 'error', code: 'browser_microphone_backpressure',
        message: 'Microphone PCM exceeded the 100 ms worklet queue', inputGeneration: this.inputGeneration });
      return false;
    }
    if (this.pendingFrames === 0) this.pendingTimestampMs = this.timeOriginMs + currentTime * 1000;
    for (let index = 0; index < length; index++) {
      let sample = 0;
      for (const channel of channels) sample += channel[index];
      const mono = sample / channels.length;
      this.pending[this.pendingFrames + index] = Number.isFinite(mono) ? Math.max(-1, Math.min(1, mono)) : mono;
    }
    this.pendingFrames += length;
    this.sendPending();
    return true;
  }

  sendPending() {
    if (!this.active || this.outstanding || this.pendingFrames < this.minimumFrames) return;
    const samples = this.pending.slice(0, this.pendingFrames);
    this.pendingFrames = 0;
    this.outstanding = true;
    this.port.postMessage({ kind: 'pcm', samples, sampleRate,
      timestampMs: this.pendingTimestampMs, inputGeneration: this.inputGeneration }, [samples.buffer]);
  }
}

registerProcessor('tellus-browser-microphone', TellusBrowserMicrophone);

class LiveVoiceCapture extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.rate = processorOptions.rate;
    this.size = processorOptions.size;
    this.frame = new Uint8Array(this.size);
    this.offset = 0;
    this.phase = 0;
    this.total = 0;
    this.count = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (let index = 0; index < channel.length; index++) {
      this.total += channel[index];
      this.count++;
      this.phase += this.rate;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      const average = this.total / this.count;
      this.frame[this.offset++] = Math.round(128 + 127 * Math.max(-1, Math.min(1, average)));
      this.total = 0;
      this.count = 0;
      if (this.offset === this.size) {
        this.port.postMessage({ samples: this.frame, time: currentTime + index / sampleRate }, [this.frame.buffer]);
        this.frame = new Uint8Array(this.size);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('live-voice-capture', LiveVoiceCapture);

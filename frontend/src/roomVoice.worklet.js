import { createVoiceDetector } from "./roomVoiceDetection.js";

class RoomVoiceProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage = ({ data: { epoch, silenceMs } }) => {
      this.epoch = epoch;
      this.detector = epoch ? createVoiceDetector(sampleRate, silenceMs) : null;
    };
  }

  process(inputs) {
    const block = inputs[0]?.[0];
    const result = block?.length && this.detector?.push(block);
    if (result) {
      const { samples, started, quietMs } = result;
      this.port.postMessage({ epoch: this.epoch, samples, started, quietMs }, samples ? [samples.buffer] : []);
      // Only one completed capture is allowed per listening window.
      if (samples) this.detector = null;
    }
    // The output stays silent. Connecting it keeps the worklet scheduled.
    return true;
  }
}

registerProcessor("room-voice", RoomVoiceProcessor);

export const AUTO_SAMPLE_RATE = 16_000;
export const AUTO_MAX_SECONDS = 15;

export const DEFAULT_SILENCE_MS = 600;

export function resolveSilenceMs(value) {
  const ms = Number(value);
  return Number.isInteger(ms) && ms >= 600 && ms <= 900 ? ms : DEFAULT_SILENCE_MS;
}

// AudioWorklet supplies consecutive mono PCM blocks. All timing uses audio
// samples so a delayed UI event cannot shorten pre-roll or extend a turn.
export function createVoiceDetector(rate, silenceMs = DEFAULT_SILENCE_MS) {
  const silenceSamples = Math.ceil(rate * resolveSilenceMs(silenceMs) / 1000);
  const preRoll = new Float32Array(Math.round(rate * 0.25));
  const capture = new Float32Array(rate * AUTO_MAX_SECONDS);
  let floor = 0.004;
  let head = 0;
  let available = 0;
  let length = 0;
  let onset = 0;
  let voiced = 0;
  let quiet = 0;

  function resetTurn() {
    head = available = length = onset = voiced = quiet = 0;
  }

  function push(block) {
    let energy = 0;
    for (const sample of block) energy += sample * sample;
    const rms = Math.sqrt(energy / block.length);
    const speaking = rms >= Math.max(length ? 0.008 : 0.012, floor * (length ? 1.8 : 3));
    if (!length) {
      for (const sample of block) {
        preRoll[head] = sample;
        head = (head + 1) % preRoll.length;
      }
      available = Math.min(preRoll.length, available + block.length);
      onset = speaking ? onset + block.length : 0;
      if (!speaking) floor += (rms - floor) * (1 - Math.exp(-block.length / (rate * 0.5)));
      if (onset < rate * 0.04) return;
      const start = (head - available + preRoll.length) % preRoll.length;
      for (let i = 0; i < available; i++) capture[i] = preRoll[(start + i) % preRoll.length];
      length = available;
      voiced = onset;
      return { started: true };
    }

    const count = Math.min(block.length, capture.length - length);
    capture.set(block.subarray(0, count), length);
    length += count;
    voiced += speaking ? count : 0;
    quiet = speaking ? 0 : quiet + count;
    if (length < capture.length && quiet < silenceSamples) return;
    const end = length - Math.max(0, quiet - Math.round(rate * 0.15));
    const samples = voiced >= rate * 0.16 ? capture.slice(0, end) : null;
    const quietMs = quiet * 1000 / rate;
    resetTurn();
    return samples ? { samples, quietMs } : { samples };
  }

  return { push };
}

export function encodeTurnWav(samples, rate = AUTO_SAMPLE_RATE) {
  const ratio = rate / AUTO_SAMPLE_RATE;
  const count = Math.floor(samples.length / ratio);
  const buffer = new ArrayBuffer(44 + count * 2);
  const view = new DataView(buffer);
  for (const [offset, tag] of [[0, "RIFF"], [8, "WAVE"], [12, "fmt "], [36, "data"]]) {
    for (let i = 0; i < tag.length; i++) view.setUint8(offset + i, tag.charCodeAt(i));
  }
  view.setUint32(4, buffer.byteLength - 8, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, AUTO_SAMPLE_RATE, true);
  view.setUint32(28, AUTO_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, buffer.byteLength - 44, true);
  for (let i = 0; i < count; i++) {
    // Average each output interval to attenuate frequencies above the new rate.
    const start = i * ratio;
    const end = Math.min(samples.length, start + ratio);
    let sum = 0;
    for (let j = Math.floor(start); j < end; j++) {
      sum += samples[j] * (Math.min(end, j + 1) - Math.max(start, j));
    }
    view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, sum / ratio)) * 32767), true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

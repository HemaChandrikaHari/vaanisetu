export const ROOM_CHANNEL = "vaanisetu-room-v1";
export const ROOM_LANGUAGES = Object.freeze({ "te-IN": "Telugu", "hi-IN": "Hindi", "ta-IN": "Tamil", "kn-IN": "Kannada", "ml-IN": "Malayalam", "mr-IN": "Marathi", "bn-IN": "Bengali", "gu-IN": "Gujarati", "pa-IN": "Punjabi", "od-IN": "Odia", "en-IN": "English (India)" });
export const MAX_TURN_MS = 20_000;
// Holds 15 seconds of mono 16 kHz PCM plus WAV header with bounded headroom.
export const MAX_RECORDING_BYTES = 512 * 1024;
export const MAX_AUDIO_BYTES = 1024 * 1024;
export const CHUNK_BYTES = 12 * 1024;
const MAX_CONTROL_BYTES = 512;
const MAX_BUFFERED_BYTES = MAX_AUDIO_BYTES + 4096;
const MAX_AUDIO_CHUNKS = Math.ceil(MAX_AUDIO_BYTES / CHUNK_BYTES);

export function parseRoomControl(data) {
  if (data.length > MAX_CONTROL_BYTES) throw new Error("Invalid room control message.");
  try {
    const control = JSON.parse(data);
    if (typeof control?.type === "string") return control;
  } catch {
    // Invalid JSON is a control error regardless of negotiation state.
  }
  throw new Error("Invalid room control message.");
}

export function negotiateRoom(local, remote) {
  if (remote?.type !== "hello" || remote.consent !== true || local.consent !== true) {
    throw new Error("Both participants must consent to the room mode.");
  }
  if (remote.mode !== local.mode) throw new Error("Both phones must choose the same room mode and rejoin.");
  if (local.mode === "original") return {};
  if (local.mode !== "translated" || !Object.prototype.hasOwnProperty.call(ROOM_LANGUAGES, local.language) ||
      !Object.prototype.hasOwnProperty.call(ROOM_LANGUAGES, remote.language)) {
    throw new Error("Choose a supported language on both phones.");
  }
  if (local.language === remote.language) throw new Error("Choose different languages on the two phones and rejoin.");
  return { source: local.language, target: remote.language };
}

export function sendAudio(channel, bytes, route) {
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength === 0 || bytes.byteLength > MAX_AUDIO_BYTES) {
    throw new Error("The translated audio exceeds the room limit. Try a shorter turn.");
  }
  const header = JSON.stringify({ type: "audio", ...route, size: bytes.byteLength });
  if (channel.readyState !== "open" || channel.bufferedAmount + header.length + bytes.byteLength > MAX_BUFFERED_BYTES) {
    throw new Error("The connection cannot send another turn yet.");
  }
  channel.send(header);
  for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_BYTES) {
    channel.send(new Uint8Array(bytes, offset, Math.min(CHUNK_BYTES, bytes.byteLength - offset)));
  }
}

export function createAudioReceiver(route, onAudio, onTimeout) {
  let frame;
  let timeout;
  function clear() {
    clearTimeout(timeout);
    frame = null;
  }
  return {
    clear,
    receiveHeader(header) {
      if (frame || header.type !== "audio" || header.source !== route.target || header.target !== route.source ||
          !Number.isInteger(header.size) || header.size < 1 || header.size > MAX_AUDIO_BYTES) {
        throw new Error("Invalid translated audio header.");
      }
      frame = { parts: [], size: header.size, received: 0 };
      timeout = setTimeout(() => {
        clear();
        onTimeout();
      }, 15_000);
    },
    receive(data) {
      const size = data instanceof Blob ? data.size
        : data instanceof ArrayBuffer || ArrayBuffer.isView(data) ? data.byteLength : 0;
      if (!frame || !size || size > CHUNK_BYTES || frame.received + size > frame.size ||
          frame.parts.length >= MAX_AUDIO_CHUNKS) {
        throw new Error("Invalid translated audio chunk.");
      }
      // Snapshot mutable buffers. Keeping Blob parts intact preserves WebRTC message order.
      frame.parts.push(data instanceof Blob ? data : new Blob([data]));
      frame.received += size;
      if (frame.received === frame.size) {
        const { parts } = frame;
        clear();
        onAudio(new Blob(parts, { type: "audio/wav" }));
      }
    },
  };
}

export async function translateRoomTurn({ base, authHeaders, blob, route, signal, ignoreEmpty = false, timing = () => {} }) {
  if (!blob.size || blob.size > MAX_RECORDING_BYTES) throw new Error("Record a shorter spoken turn.");
  async function post(path, headers, body, stage) {
    if (signal.aborted) throw new DOMException("Translation cancelled.", "AbortError");
    const response = await fetch(base + path, { method: "POST", headers, body, signal, redirect: "error" });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(typeof data.detail === "string" ? data.detail : stage + " failed.");
    }
    return response;
  }
  const form = new FormData();
  const extension = { "audio/wav": "wav", "audio/mp4": "m4a", "audio/ogg": "ogg" }[blob.type.split(";")[0]] ?? "webm";
  form.append("file", blob, "room-turn." + extension);
  const authStart = performance.now();
  const auth = await authHeaders(undefined, { forceRefresh: false });
  timing("auth", authStart);
  const speechStart = performance.now();
  const speech = await post("/api/speech/transcribe?language_code=" + encodeURIComponent(route.source),
    auth, form, "Speech recognition");
  const { transcript } = await speech.json();
  timing("recognition", speechStart);
  if (typeof transcript !== "string" || !transcript.trim()) {
    if (ignoreEmpty && typeof transcript === "string") return null;
    throw new Error("No speech detected. Try another turn.");
  }
  const headers = { ...auth, "Content-Type": "application/json" };
  const translationStart = performance.now();
  const translation = await post("/api/translation/translate", headers, JSON.stringify({
    text: transcript, source_language_code: route.source, target_language_code: route.target,
  }), "Translation");
  const { translated_text: translatedText } = await translation.json();
  timing("translation", translationStart);
  const synthesisStart = performance.now();
  const audio = await post("/api/speech/synthesize", headers, JSON.stringify({
    text: translatedText, language_code: route.target, speech_sample_rate: 16_000,
  }), "Voice synthesis");
  timing("synthesis_headers", synthesisStart);
  const downloadStart = performance.now();
  const reader = audio.body?.getReader();
  if (!reader) throw new Error("The backend returned no audio.");
  try {
    if (audio.headers.get("Content-Type")?.split(";")[0] !== "audio/wav") {
      throw new Error("The backend returned an unsupported audio format.");
    }
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_AUDIO_BYTES) throw new Error("The translated audio exceeds the room limit. Try a shorter turn.");
      chunks.push(value);
    }
    if (!size) throw new Error("The backend returned empty audio.");
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    timing("audio_download", downloadStart);
    return bytes.buffer;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

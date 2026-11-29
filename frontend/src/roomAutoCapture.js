import { resolveSilenceMs } from "./roomVoiceDetection.js";

const silenceMs = resolveSilenceMs(import.meta.env?.VITE_ROOM_VAD_SILENCE_MS);

export function createRoomAutoCapture(stream, onTurn, onFailure) {
  const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!Context || !globalThis.AudioWorkletNode) throw new Error("AudioWorklet unavailable");
  const context = new Context();
  let node;
  let source;
  let epoch = 0;
  let listening = false;
  let closed = false;
  const track = stream.getAudioTracks()[0];
  const timeout = setTimeout(onFailure, 8000);

  async function initialize() {
    if (!context.audioWorklet) throw new Error("Unsupported audio context");
    // Resume synchronously from the start button's user gesture.
    const resume = context.resume();
    const load = import("./roomVoice.worklet.js?worker&url")
      .then(({ default: url }) => closed ? undefined : context.audioWorklet.addModule(url));
    await Promise.all([resume, load]);
    if (closed) return;
    if (!track || track.readyState !== "live") throw new Error("Microphone unavailable");
    source = context.createMediaStreamSource(stream);
    node = new AudioWorkletNode(context, "room-voice", { channelCount: 1, channelCountMode: "explicit" });
    node.port.onmessage = ({ data }) => {
      if (!closed && listening && data.epoch === epoch) onTurn({ ...data, rate: context.sampleRate });
    };
    node.onprocessorerror = onFailure;
    node.connect(context.destination);
    track.addEventListener("ended", onFailure);
    context.onstatechange = () => {
      if (context.state !== "running") onFailure();
    };
  }

  const ready = initialize().finally(() => clearTimeout(timeout));

  function setListening(enabled) {
    if (!node || closed || enabled === listening) return;
    listening = enabled;
    if (!enabled) source.disconnect();
    node.port.postMessage({ epoch: enabled ? ++epoch : 0, silenceMs });
    if (enabled) source.connect(node);
  }

  function close() {
    if (closed) return;
    setListening(false);
    closed = true;
    clearTimeout(timeout);
    track?.removeEventListener("ended", onFailure);
    context.onstatechange = null;
    if (node) {
      node.onprocessorerror = node.port.onmessage = null;
      node.port.close();
      node.disconnect();
    }
    context.close().catch(() => {});
  }

  return { ready, setListening, close };
}

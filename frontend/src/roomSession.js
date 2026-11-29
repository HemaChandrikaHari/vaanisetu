import {
  createAudioReceiver, MAX_RECORDING_BYTES, MAX_TURN_MS, negotiateRoom, parseRoomControl, sendAudio, translateRoomTurn,
} from "./roomTranslation.js";
import { createRoomAutoCapture } from "./roomAutoCapture.js";
import { encodeTurnWav } from "./roomVoiceDetection.js";

const timingEnabled = import.meta.env?.VITE_ROOM_TIMING === "true";

function logTiming(stage, milliseconds) {
  if (timingEnabled) console.info("[room timing]", stage, Math.round(milliseconds));
}

function timing(stage, start) {
  logTiming(stage, performance.now() - start);
}

const MAX_QUEUED_TURNS = 3;
const PLAYBACK_TIMEOUT_MS = 40_000;
const PIPELINE_TIMEOUT_MS = 120_000;

export function createRoomSession({
  channel, local, stream, audio, base, authHeaders, onReady, onState, onError, onFatal,
  onAutoState = () => {}, createAutoCapture = createRoomAutoCapture,
}) {
  let route;
  let remoteRoute;
  let receiver;
  let closed = false;
  let helloSent = false;
  let recording;
  let request;
  let requestTimer;
  let automaticRequest = false;
  let autoCapture;
  let autoReady = false;
  let muted = false;
  let playbackUrl;
  let playbackReceivedAt;
  let incomingAudioStart;
  let playbackTimer;
  let cooldown;
  let blocked = false;
  const queue = [];
  const handshakeTimer = setTimeout(() => fail("Room negotiation timed out. Use the current app on both phones."), 20_000);

  function fail(message) {
    if (closed) return;
    close();
    onFatal(message);
  }

  function close() {
    if (closed) return;
    closed = true;
    pauseAutomatic();
    clearTimeout(handshakeTimer);
    clearTimeout(cooldown);
    receiver?.clear();
    channel.onopen = channel.onmessage = channel.onclose = channel.onerror = null;
    channel.close();
    clearTimeout(requestTimer);
    request?.abort();
    if (recording) {
      const { recorder, timer } = recording;
      clearTimeout(timer);
      recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
      if (recorder.state !== "inactive") recorder.stop();
      recording = null;
    }
    queue.length = 0;
    clearPlayback();
  }

  function clearPlayback() {
    clearTimeout(playbackTimer);
    if (!playbackUrl) return;
    audio.onended = audio.onerror = null;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(playbackUrl);
    playbackUrl = null;
    blocked = false;
  }

  function finishPlayback(message) {
    clearPlayback();
    if (closed) return;
    if (message) onError(message);
    onState("cooldown");
    cooldown = setTimeout(() => {
      cooldown = null;
      advancePlayback();
    }, 350);
  }

  function play() {
    if (closed || !playbackUrl) return;
    const url = playbackUrl;
    blocked = false;
    onState("playing");
    const startedAt = performance.now();
    audio.play().then(() => {
      if (playbackUrl !== url) return;
      timing("play_start", startedAt);
      timing("received_to_play", playbackReceivedAt);
    }, (error) => {
      if (closed || playbackUrl !== url) return;
      if (error.name !== "NotAllowedError") {
        finishPlayback("Could not play the translated turn.");
        return;
      }
      blocked = true;
      onState("blocked");
    });
  }

  function advancePlayback() {
    if (closed || recording || playbackUrl || cooldown) return;
    if (!queue.length) {
      syncListening();
      return;
    }
    autoCapture?.setListening(false);
    const { blob, receivedAt } = queue.shift();
    playbackReceivedAt = receivedAt;
    playbackUrl = URL.createObjectURL(blob);
    audio.onended = () => finishPlayback();
    audio.onerror = () => finishPlayback("Could not decode the translated audio.");
    audio.src = playbackUrl;
    playbackTimer = setTimeout(() => finishPlayback("Translated playback timed out."), PLAYBACK_TIMEOUT_MS);
    play();
  }

  function enqueue(blob) {
    timing("rtc_receive", incomingAudioStart);
    if (queue.length + Number(Boolean(playbackUrl)) >= MAX_QUEUED_TURNS) {
      onError("The playback queue is full. Ask the other participant to wait.");
      return;
    }
    queue.push({ blob, receivedAt: performance.now() });
    advancePlayback();
  }

  function finishHandshake() {
    if (closed || route || channel.readyState !== "open") return;
    if (!helloSent) {
      try {
        channel.send(JSON.stringify({ type: "hello", ...local }));
        helloSent = true;
      } catch {
        fail("Could not start room negotiation.");
        return;
      }
    }
    if (!remoteRoute) return;
    route = remoteRoute;
    clearTimeout(handshakeTimer);
    if (local.mode === "translated") {
      receiver = createAudioReceiver(route, enqueue, () => fail("A translated turn was interrupted. Rejoin to continue."));
      onState("ready");
    }
    onReady(route);
  }

  channel.binaryType = "arraybuffer";
  channel.onopen = finishHandshake;
  channel.onclose = channel.onerror = () => fail("Room data connection lost. Rejoin to continue.");
  channel.onmessage = ({ data }) => {
    if (closed) return;
    try {
      const control = typeof data === "string" ? parseRoomControl(data) : null;
      if (control?.type === "hello") {
        const negotiated = negotiateRoom(local, control);
        remoteRoute ??= negotiated;
        finishHandshake();
      } else if (!route) {
        throw new Error("Invalid room negotiation.");
      } else if (control?.type === "audio" && receiver) {
        receiver.receiveHeader(control);
        incomingAudioStart = performance.now();
      } else if (!control && receiver) {
        receiver.receive(data);
      } else {
        throw new Error("Unexpected room data.");
      }
    } catch (error) {
      fail(error.message);
    }
  };
  // Let the caller install the returned session before callbacks can run.
  Promise.resolve().then(() => {
    if (channel.readyState === "closed" || channel.readyState === "closing") {
      fail("Room data connection lost. Rejoin to continue.");
    } else {
      finishHandshake();
    }
  });

  function canCapture() {
    return !closed && channel.readyState === "open" && receiver && !muted &&
      !recording && !request && !playbackUrl && !cooldown && !queue.length;
  }

  function syncListening() {
    const listening = Boolean(autoReady && canCapture());
    autoCapture?.setListening(listening);
    if (!closed && receiver && !recording && !playbackUrl && !cooldown && !queue.length) {
      onState(request ? "translating" : listening ? "listening" : "ready");
    }
  }

  function pauseAutomatic() {
    autoCapture?.close();
    autoCapture = null;
    autoReady = false;
    if (automaticRequest) request?.abort();
    if (closed) return;
    onAutoState("off");
    syncListening();
  }

  async function startAutomatic() {
    if (!canCapture() || autoCapture || !local.consent) return;
    let capture;
    function failed() {
      if (closed || capture !== autoCapture) return;
      pauseAutomatic();
      onError("Hands-free microphone capture stopped. Start it again or use Record turn.");
    }
    try {
      capture = createAutoCapture(stream, ({ started, samples, rate, quietMs }) => {
        if (capture !== autoCapture || !autoReady || !canCapture()) return;
        if (started) onState("auto-recording");
        else if (samples) {
          capture.setListening(false);
          const encodeStart = performance.now();
          const wav = encodeTurnWav(samples, rate);
          if (quietMs !== undefined) logTiming("vad_trailing_quiet", quietMs);
          timing("wav_encode", encodeStart);
          void submitTurn(wav, true);
        } else onState("listening");
      }, failed);
      autoCapture = capture;
      onAutoState("starting");
      onError("");
      await capture.ready;
      if (closed || capture !== autoCapture) return;
      autoReady = true;
      onAutoState("on");
      syncListening();
    } catch {
      if (closed) return;
      if (capture) failed();
      else onError("Hands-free capture requires a browser with AudioWorklet support. Use Record turn.");
    }
  }

  function setMuted(value) {
    if (closed || !receiver) return;
    muted = value;
    if (value) {
      pauseAutomatic();
      if (recording) {
        const { recorder, timer } = recording;
        clearTimeout(timer);
        recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
        recording = null;
        if (recorder.state !== "inactive") recorder.stop();
      }
      request?.abort();
    }
    for (const track of stream.getAudioTracks()) track.enabled = !value;
    advancePlayback();
  }

  async function submitTurn(blob, automatic = false) {
    const turnStart = performance.now();
    const controller = new AbortController();
    request = controller;
    automaticRequest = automatic;
    let timedOut = false;
    requestTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, PIPELINE_TIMEOUT_MS);
    onError("");
    onState("translating");
    advancePlayback();
    try {
      const bytes = await translateRoomTurn({
        base, authHeaders, blob, route, signal: controller.signal, ignoreEmpty: automatic, timing,
      });
      if (!closed && !controller.signal.aborted && bytes) {
        try {
          const sendStart = performance.now();
          sendAudio(channel, bytes, route);
          timing("rtc_enqueue", sendStart);
          timing("submit_to_rtc_enqueue", turnStart);
        } catch (error) {
          if (channel.readyState !== "open") fail("Room data connection lost. Rejoin to continue.");
          else throw error;
        }
      }
    } catch (error) {
      if (!closed && (timedOut || !controller.signal.aborted)) {
        onError(timedOut ? "Translation timed out. Try another turn." : error.message);
      }
    } finally {
      clearTimeout(requestTimer);
      request = null;
      automaticRequest = false;
      if (!closed) advancePlayback();
    }
  }

  function stopRecording() {
    if (!recording || recording.recorder.state !== "recording") return;
    clearTimeout(recording.timer);
    recording.stoppedAt = performance.now();
    recording.recorder.stop();
    onState("finalizing");
  }

  function startRecording() {
    if (!canCapture() || autoCapture) return;
    try {
      const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]
        .find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 64_000, ...(mimeType && { mimeType }) });
      const chunks = [];
      let size = 0;
      let captureError;
      recorder.ondataavailable = ({ data }) => {
        size += data.size;
        if (size > MAX_RECORDING_BYTES) {
          captureError = "The recording is too large. Try a shorter turn.";
          stopRecording();
        } else if (data.size && !captureError) {
          chunks.push(data);
        }
      };
      recorder.onerror = () => {
        captureError = "Microphone recording failed. Try another turn.";
        stopRecording();
      };
      recorder.onstop = async () => {
        if (closed || recording?.recorder !== recorder) return;
        clearTimeout(recording.timer);
        const stoppedAt = recording.stoppedAt;
        recording = null;
        if (captureError) {
          onError(captureError);
          advancePlayback();
          return;
        }
        const blob = new Blob(chunks, { type: recorder.mimeType });
        if (stoppedAt !== undefined) timing("manual_finalize", stoppedAt);
        await submitTurn(blob);
      };
      recorder.start(250);
      recording = { recorder, timer: setTimeout(stopRecording, MAX_TURN_MS) };
      onError("");
      onState("recording");
    } catch {
      onError("This device could not start recording. Try a recent version of Chrome or Safari.");
    }
  }

  return {
    close, startRecording, stopRecording, startAutomatic, pauseAutomatic, setMuted,
    retryPlayback: () => { if (blocked) play(); },
  };
}

import assert from "node:assert/strict";
import test from "node:test";
import {
  CHUNK_BYTES, MAX_AUDIO_BYTES, MAX_RECORDING_BYTES, MAX_TURN_MS, createAudioReceiver, negotiateRoom, parseRoomControl, sendAudio, translateRoomTurn,
} from "../src/roomTranslation.js";
import { createRoomSession } from "../src/roomSession.js";

const telugu = { type: "hello", consent: true, mode: "translated", language: "te-IN" };
const hindi = { ...telugu, language: "hi-IN" };
const outgoing = { source: "te-IN", target: "hi-IN" };
const incoming = { source: "hi-IN", target: "te-IN" };

test("both phones negotiate opposite translation routes and must explicitly consent", () => {
  assert.deepEqual(negotiateRoom(telugu, hindi), outgoing);
  assert.deepEqual(negotiateRoom(hindi, telugu), incoming);
  assert.throws(() => negotiateRoom(telugu, { ...hindi, consent: false }), /consent/);
  assert.throws(() => negotiateRoom(telugu, telugu), /different languages/);
  assert.throws(() => negotiateRoom(telugu, { ...hindi, language: "unknown" }), /supported language/);
  const original = { ...hindi, mode: "original" };
  assert.throws(() => negotiateRoom(telugu, original), /same room mode/);
  assert.deepEqual(negotiateRoom(original, original), {});
});

test("translated audio is split into bounded messages and reassembled only for the negotiated route", async () => {
  const sent = [];
  const bytes = new Uint8Array(CHUNK_BYTES + 17).fill(42);
  sendAudio({ readyState: "open", bufferedAmount: 0, send: (data) => sent.push(data) }, bytes.buffer, outgoing);
  assert.deepEqual(sent.slice(1).map((chunk) => chunk.byteLength), [CHUNK_BYTES, 17]);
  const delivered = [];
  const receiver = createAudioReceiver(incoming, (blob) => delivered.push(blob), assert.fail);
  receiver.receiveHeader(parseRoomControl(sent[0]));
  receiver.receive(sent[1]);
  assert.equal(delivered.length, 0);
  receiver.receive(sent[2]);
  assert.deepEqual(new Uint8Array(await delivered[0].arrayBuffer()), bytes);
  const wrongPeer = createAudioReceiver(outgoing, assert.fail, assert.fail);
  assert.throws(() => wrongPeer.receiveHeader(parseRoomControl(sent[0])), /header/);
});

test("oversized frames, chunks, and congested channels fail before sending", () => {
  const channel = { readyState: "open", bufferedAmount: MAX_AUDIO_BYTES + 4096, send: assert.fail };
  assert.throws(() => sendAudio(channel, new ArrayBuffer(MAX_AUDIO_BYTES + 1), outgoing), /limit/);
  assert.throws(() => sendAudio(channel, new ArrayBuffer(1), outgoing), /cannot send/);
  const receiver = createAudioReceiver(incoming, assert.fail, assert.fail);
  assert.throws(() => receiver.receiveHeader({ type: "audio", ...outgoing, size: MAX_AUDIO_BYTES + 1 }), /header/);
  receiver.receiveHeader({ type: "audio", ...outgoing, size: MAX_AUDIO_BYTES });
  try {
    assert.throws(() => receiver.receive(new ArrayBuffer(CHUNK_BYTES + 1)), /chunk/);
  } finally {
    receiver.clear();
  }
  assert.throws(() => receiver.receive(new ArrayBuffer(1)), /chunk/);
});

test("negotiation sends one hello and a duplicate hello cannot interrupt audio framing", async () => {
  const sent = [];
  const routes = [];
  const played = [];
  const channel = { readyState: "open", send: (message) => sent.push(JSON.parse(message)), close() {} };
  const audio = {
    play() {
      played.push(fetch(this.src).then((response) => response.arrayBuffer()));
      return Promise.resolve();
    },
    pause() {},
    load() {},
    removeAttribute(name) { delete this[name]; },
  };
  const session = createRoomSession({
    channel, local: telugu, audio, onReady: (route) => routes.push(route),
    onState() {}, onError: assert.fail, onFatal: assert.fail,
  });
  const message = (data) => channel.onmessage({ data });
  try {
    message(JSON.stringify(hindi));
    channel.onopen();
    await Promise.resolve();
    assert.deepEqual(sent, [telugu]);
    assert.deepEqual(routes, [outgoing]);
    message(JSON.stringify({ type: "audio", ...incoming, size: 5 }));
    message(new Uint8Array([1]).buffer);
    message(JSON.stringify(hindi));
    message(new Blob([new Uint8Array([2, 3])]));
    message(new DataView(new Uint8Array([99, 4, 5, 99]).buffer, 1, 2));
    assert.equal(played.length, 1);
    assert.deepEqual([...new Uint8Array(await played[0])], [1, 2, 3, 4, 5]);
    assert.deepEqual(routes, [outgoing]);
  } finally {
    session.close();
  }
});

test("negotiated sessions reject malformed audio, invalid controls and incompatible hello messages", () => {
  for (const [data, expected] of [
    [JSON.stringify({ type: "audio", ...incoming, size: 0 }), /Invalid translated audio header/],
    [JSON.stringify({ type: "audio", ...outgoing, size: 2 }), /Invalid translated audio header/],
    ["{", /Invalid room control message/],
    [JSON.stringify({ type: "other" }), /Unexpected room data/],
    [JSON.stringify(telugu), /different languages/],
    [JSON.stringify({ ...hindi, consent: false }), /consent/],
  ]) {
    const errors = [];
    const channel = { readyState: "open", send() {}, close() {} };
    createRoomSession({
      channel, local: telugu, onReady() {}, onState() {}, onError: assert.fail,
      onFatal: (message) => errors.push(message),
    });
    channel.onmessage({ data: JSON.stringify(hindi) });
    channel.onmessage({ data });
    assert.equal(errors.length, 1);
    assert.match(errors[0], expected);
    assert.equal(channel.onmessage, null);
  }
});

test("intentional close silences saved callbacks while a live channel loss reports once", async () => {
  for (const intentional of [true, false]) {
    const errors = [];
    const channel = { readyState: "open", send: assert.fail, close() { savedClose(); } };
    const session = createRoomSession({
      channel, local: telugu, onReady: assert.fail, onState: assert.fail, onError: assert.fail,
      onFatal: (message) => errors.push(message),
    });
    const { onclose: savedClose, onerror: savedError, onmessage: savedMessage, onopen: savedOpen } = channel;
    if (intentional) session.close();
    savedClose();
    savedError();
    savedMessage({ data: JSON.stringify(hindi) });
    savedOpen();
    await Promise.resolve();
    assert.deepEqual(errors, intentional ? [] : ["Room data connection lost. Rejoin to continue."]);
  }
});

test("authenticated pipeline routes speech and synthesis correctly in both directions", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer test-token");
    calls.push({ url, body: options.body });
    if (url.includes("transcribe")) return Response.json({ transcript: "test speech" });
    if (url.includes("translate")) return Response.json({ translated_text: "translated speech" });
    return new Response(new Uint8Array([1]), { headers: { "Content-Type": "audio/wav" } });
  });
  for (const route of [outgoing, incoming]) {
    calls.length = 0;
    let authCalls = 0;
    const timings = [];
    const options = {
      base: "https://room.example",
      authHeaders: async (extra, options) => {
        authCalls++;
        assert.equal(options.forceRefresh, false);
        return { ...extra, Authorization: "Bearer test-token" };
      },
      timing: (stage, start) => {
        assert.equal(typeof start, "number");
        timings.push(stage);
      },
      blob: new Blob([new Uint8Array(480_044)], { type: "audio/wav" }),
      signal: new AbortController().signal,
      route,
    };
    assert.equal((await translateRoomTurn(options)).byteLength, 1);
    assert.equal(calls[0].url, "https://room.example/api/speech/transcribe?language_code=" + route.source);
    assert.deepEqual(JSON.parse(calls[1].body), {
      text: "test speech", source_language_code: route.source, target_language_code: route.target,
    });
    assert.deepEqual(JSON.parse(calls[2].body), { text: "translated speech", language_code: route.target, speech_sample_rate: 16_000 });
    await assert.rejects(translateRoomTurn({ ...options, blob: new Blob([new Uint8Array(MAX_RECORDING_BYTES + 1)]) }), /shorter/);
    assert.equal(calls.length, 3);
    assert.equal(authCalls, 1);
    assert.deepEqual(timings, ["auth", "recognition", "translation", "synthesis_headers", "audio_download"]);
  }
});

test("closing a session stops recording and discards a queued remote turn", (t) => {
  let recorder;
  class FakeRecorder {
    static isTypeSupported() { return true; }
    constructor() { recorder = this; }
    start() { this.state = "recording"; }
    stop() { this.state = "inactive"; }
  }
  t.mock.method(globalThis, "fetch", assert.fail);
  const oldRecorder = globalThis.MediaRecorder;
  globalThis.MediaRecorder = FakeRecorder;
  t.after(() => { globalThis.MediaRecorder = oldRecorder; });
  const channel = { readyState: "open", send() {}, close() { this.readyState = "closed"; } };
  const session = createRoomSession({
    channel, local: telugu, stream: {}, audio: { play: assert.fail }, onReady() {}, onState() {}, onError() {}, onFatal: assert.fail,
  });
  channel.onmessage({ data: JSON.stringify(hindi) });
  session.startRecording();
  channel.onmessage({ data: JSON.stringify({ type: "audio", ...incoming, size: 1 }) });
  channel.onmessage({ data: new ArrayBuffer(1) });
  session.close();
  session.close();
  assert.equal(recorder.state, "inactive");
  assert.equal(recorder.onstop, null);
  assert.equal(channel.onmessage, null);
  assert.equal(channel.readyState, "closed");
});

test("playback retries on a tap, drains in order, and pauses recording during playback", async () => {
  const played = [];
  const states = [];
  const audio = {
    async play() {
      played.push(this.src);
      if (played.length === 1) throw new DOMException("Tap required", "NotAllowedError");
    },
    pause() {},
    load() {},
    removeAttribute() { delete this.src; },
  };
  const channel = { readyState: "open", send() {}, close() {} };
  const session = createRoomSession({
    channel, local: telugu, stream: {}, audio,
    onReady() {}, onState: (state) => states.push(state), onError: assert.fail, onFatal: assert.fail,
  });
  try {
    channel.onmessage({ data: JSON.stringify(hindi) });
    for (let i = 0; i < 2; i++) {
      channel.onmessage({ data: JSON.stringify({ type: "audio", ...incoming, size: 1 }) });
      channel.onmessage({ data: new Uint8Array([i]).buffer });
    }
    await Promise.resolve();
    assert.equal(states.at(-1), "blocked");
    assert.equal(played.length, 1);
    session.startRecording();
    assert.equal(states.at(-1), "blocked");
    session.retryPlayback();
    assert.equal(played[0], played[1]);
    const firstUrl = played[0];
    audio.onended();
    assert.equal(states.at(-1), "cooldown");
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(played.length, 3);
    assert.notEqual(played[2], firstUrl);
    await assert.rejects(fetch(firstUrl));
  } finally {
    const lastUrl = audio.src;
    session.close();
    assert.equal(audio.src, undefined);
    if (lastUrl) await assert.rejects(fetch(lastUrl));
  }
});

test("leaving aborts an in-flight authenticated request and clears its handlers", async (t) => {
  let recorder;
  class FakeRecorder {
    static isTypeSupported() { return true; }
    constructor() { recorder = this; }
    start() { this.state = "recording"; }
    stop() { this.state = "inactive"; }
  }
  const oldRecorder = globalThis.MediaRecorder;
  globalThis.MediaRecorder = FakeRecorder;
  t.after(() => { globalThis.MediaRecorder = oldRecorder; });
  let beginFetch;
  const started = new Promise((resolve) => { beginFetch = resolve; });
  t.mock.method(globalThis, "fetch", async (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    beginFetch(signal);
  }));
  const sent = [];
  const channel = { readyState: "open", send(data) { sent.push(data); }, close() {} };
  const session = createRoomSession({
    channel, local: telugu, stream: {}, audio: {}, base: "https://room.example", authHeaders: async () => ({}),
    onReady() {}, onState() {}, onError: (message) => assert.equal(message, ""), onFatal: assert.fail,
  });
  try {
    channel.onmessage({ data: JSON.stringify(hindi) });
    session.startRecording();
    recorder.ondataavailable({ data: new Blob(["speech"]) });
    session.stopRecording();
    const done = recorder.onstop();
    const signal = await started;
    session.close();
    assert.equal(signal.aborted, true);
    await done;
    assert.equal(sent.length, 1);
    assert.equal(channel.onmessage, null);
  } finally {
    session.close();
  }
});

test("hands-free is opt-in, gates playback and cooldown, and ignores stale turns", async (t) => {
  const states = [];
  const captures = [];
  const track = { enabled: true };
  const errors = [];
  const sent = [];
  const audio = { async play() {}, pause() {}, load() {}, removeAttribute() {} };
  const channel = { readyState: "open", send: (data) => sent.push(data), close() {} };
  const fetch = t.mock.method(globalThis, "fetch", async (url, { body }) => {
    if (url.includes("transcribe")) {
      const file = body.get("file");
      assert.equal(file.name, "room-turn.wav");
      assert.equal(file.type, "audio/wav");
      return Response.json({ transcript: "speech" });
    }
    if (url.includes("translate")) return Response.json({ translated_text: "translation" });
    return new Response(new Uint8Array([1]), { headers: { "Content-Type": "audio/wav" } });
  });
  const session = createRoomSession({
    channel, local: telugu, stream: { getAudioTracks: () => [track] }, audio,
    base: "https://room.example", authHeaders: async () => ({}),
    onReady() {}, onState: (state) => states.push(state), onError: (message) => errors.push(message), onFatal: assert.fail,
    createAutoCapture(_stream, turn, fail) {
      const capture = {
        ready: Promise.resolve(), turn, fail,
        setListening(value) { this.listening = value; },
        close() { this.listening = false; },
      };
      captures.push(capture);
      return capture;
    },
  });
  t.after(() => session.close());
  await session.startAutomatic();
  channel.onmessage({ data: JSON.stringify(hindi) });
  assert.equal(captures.length, 0);
  assert.equal(fetch.mock.callCount(), 0);
  await session.startAutomatic();
  const [capture] = captures;
  assert.equal(capture.listening, true);
  capture.turn({ started: true });
  assert.equal(states.at(-1), "auto-recording");
  channel.onmessage({ data: JSON.stringify({ type: "audio", ...incoming, size: 1 }) });
  channel.onmessage({ data: new ArrayBuffer(1) });
  assert.equal(capture.listening, false);
  const samples = new Float32Array(16_000);
  capture.turn({ samples });
  assert.equal(fetch.mock.callCount(), 0);
  audio.onended();
  assert.equal(states.at(-1), "cooldown");
  assert.equal(capture.listening, false);
  capture.turn({ samples });
  assert.equal(fetch.mock.callCount(), 0);
  await new Promise((resolve) => setTimeout(resolve, 380));
  assert.equal(capture.listening, true);
  capture.turn({ samples });
  assert.equal(capture.listening, false);
  await new Promise(setImmediate);
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(sent.length, 3); // hello, audio header, audio payload
  assert.equal(capture.listening, true);
  session.setMuted(true);
  assert.equal(capture.listening, false);
  assert.equal(track.enabled, false);
  session.setMuted(false);
  assert.equal(track.enabled, true);
  assert.equal(states.at(-1), "ready");
  capture.turn({ samples });
  capture.fail();
  assert.equal(fetch.mock.callCount(), 3);
  assert.ok(errors.every((message) => message === ""));
});

test("pausing during hands-free startup discards a late worklet failure", async (t) => {
  let rejectReady;
  const channel = { readyState: "open", send() {}, close() {} };
  const session = createRoomSession({
    channel, local: telugu, onReady() {}, onState() {},
    onError: (message) => assert.equal(message, ""), onFatal: assert.fail,
    createAutoCapture: () => ({
      ready: new Promise((_resolve, reject) => { rejectReady = reject; }),
      close() {}, setListening: assert.fail,
    }),
  });
  t.after(() => session.close());
  channel.onmessage({ data: JSON.stringify(hindi) });
  const start = session.startAutomatic();
  session.pauseAutomatic();
  rejectReady(new Error("stale module load"));
  await start;
});

test("pausing an automatic turn aborts its request silently and restores manual mode", async (t) => {
  const channel = { readyState: "open", send() {}, close() {} };
  const errors = [];
  const states = [];
  let emit;
  const [started, finished] = [Promise.withResolvers(), Promise.withResolvers()];
  t.mock.method(globalThis, "fetch", async (_url, { signal }) => {
    started.resolve(signal);
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  const session = createRoomSession({
    channel, local: telugu, base: "https://room.example", authHeaders: async () => ({}),
    onReady() {}, onState(state) {
      states.push(state);
      if (state === "ready" && states.includes("translating")) finished.resolve();
    },
    onError: (message) => errors.push(message), onFatal: assert.fail,
    createAutoCapture(_stream, turn) {
      emit = turn;
      return { ready: Promise.resolve(), close() {}, setListening() {} };
    },
  });
  t.after(() => session.close());
  channel.onmessage({ data: JSON.stringify(hindi) });
  await session.startAutomatic();
  emit({ samples: new Float32Array(16_000) });
  const signal = await started.promise;
  session.pauseAutomatic();
  assert.equal(signal.aborted, true);
  await finished.promise;
  assert.equal(states.at(-1), "ready");
  assert.ok(errors.every((message) => message === ""));
});

 test('all 110 distinct language routes negotiate', async () => { const { ROOM_LANGUAGES } = await import('../src/roomTranslation.js'); const codes = Object.keys(ROOM_LANGUAGES); assert.equal(codes.length,11); for (const source of codes) for (const target of codes) if(source !== target) assert.deepEqual(negotiateRoom({...telugu,language:source},{...hindi,language:target}),{source,target}); });

test("manual turns allow up to 20 seconds and both turn modes stay under STT limits", () => {
  assert.equal(MAX_TURN_MS, 20_000);
  assert.ok(MAX_RECORDING_BYTES >= 480_044);
  assert.ok(MAX_RECORDING_BYTES <= 512 * 1024);
});

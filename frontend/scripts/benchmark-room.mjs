import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";

// Pure offline benchmark. No microphone, API key, provider, WebRTC network,
// or wall-clock speech recording. Git objects must already be available.
const [baselineRef, candidateRef] = process.argv.slice(2);
if (!baselineRef || !candidateRef || process.argv.length !== 4) {
  throw new Error("Usage: node frontend/scripts/benchmark-room.mjs <baseline-ref> <candidate-ref>");
}
const REPS = 3;
const WARMUPS = 1;
const med = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const round = (value) => Math.round(value * 1000) / 1000;
function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
}
async function load(ref, path) {
  const sha = git("rev-parse", "--verify", ref + "^{commit}").trim();
  const contents = git("show", sha + ":" + path);
  return {
    sha,
    module: await import("data:text/javascript;base64," + Buffer.from(contents).toString("base64")),
  };
}
async function loadRelease(ref) {
  const voice = await load(ref, "frontend/src/roomVoiceDetection.js");
  const translation = await load(voice.sha, "frontend/src/roomTranslation.js");
  return { sha: voice.sha, voice: voice.module, translation: translation.module };
}
function syntheticBlocks(rate, spokenSeconds) {
  const totalSamples = Math.round(rate * (spokenSeconds + 1));
  const speechSamples = Math.round(rate * spokenSeconds);
  const blockSize = 128; // AudioWorklet render quantum
  const blocks = [];
  for (let start = 0; start < totalSamples; start += blockSize) {
    const block = new Float32Array(blockSize);
    for (let i = 0; i < blockSize; i++) {
      const n = start + i;
      block[i] = n < speechSamples ? 0.06 * Math.sin(2 * Math.PI * 220 * n / rate) : 0;
    }
    blocks.push(block);
  }
  return blocks;
}
function measureVoice(release, rate, spokenSeconds) {
  const blocks = syntheticBlocks(rate, spokenSeconds);
  const measures = [];
  for (let rep = -WARMUPS; rep < REPS; rep++) {
    const det = release.voice.createVoiceDetector(rate);
    const start = performance.now();
    let event, samplesFed = 0;
    for (const block of blocks) {
      samplesFed += block.length;
      const result = det.push(block);
      if (result?.samples) {
        event = result;
        break;
      }
    }
    const detectorMs = performance.now() - start;
    assert.ok(event?.samples, "No synthetic turn completed");
    const encodeStart = performance.now();
    const wav = release.voice.encodeTurnWav(event.samples, rate);
    const encodeMs = performance.now() - encodeStart;
    assert.ok(wav.size <= release.translation.MAX_RECORDING_BYTES);
    assert.ok(event.samples.length <= rate * release.voice.AUTO_MAX_SECONDS);
    const row = {
      kind: event.quietMs >= 600 ? "silence" : "cap",
      captureSeconds: round(event.samples.length / rate),
      endpointSeconds: round(samplesFed / rate),
      trailingQuietMs: round(event.quietMs),
      uploadBytes: wav.size,
      detectorMs,
      encodeMs,
    };
    if (rep >= 0) measures.push(row);
  }
  const first = measures[0];
  for (const row of measures) {
    for (const key of ["kind", "captureSeconds", "endpointSeconds", "trailingQuietMs", "uploadBytes"]) {
      assert.equal(row[key], first[key]);
    }
  }
  return {
    ...first,
    detectorMs: round(med(measures.map(r => r.detectorMs))),
    encodeMs: round(med(measures.map(r => r.encodeMs))),
  };
}
function mockWav(seconds, rate) {
  const buffer = new ArrayBuffer(44 + seconds * rate * 2);
  const view = new DataView(buffer);
  for (const [offset, tag] of [[0, "RIFF"], [8, "WAVE"], [12, "fmt "], [36, "data"]]) {
    for (let i = 0; i < tag.length; i++) view.setUint8(offset + i, tag.charCodeAt(i));
  }
  view.setUint32(4, buffer.byteLength - 8, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, buffer.byteLength - 44, true);
  return buffer;
}
async function measureMockPipeline(release, outputSeconds) {
  const route = { source: "te-IN", target: "hi-IN" };
  const incoming = { source: route.target, target: route.source };
  const input = release.voice.encodeTurnWav(new Float32Array(16_000).fill(0.04), 16_000);
  const originalFetch = globalThis.fetch;
  const measures = [];
  try {
    for (let rep = -WARMUPS; rep < REPS; rep++) {
      let requestedRate, responseBytes, providerRequests = 0;
      const stages = {};
      let outcome = "accepted";
      globalThis.fetch = async (url, options) => {
        assert.ok(url.startsWith("https://offline.invalid/api/"));
        assert.equal(options.redirect, "error");
        assert.equal(options.headers.Authorization, "Bearer synthetic-token");
        providerRequests++;
        if (url.includes("/transcribe")) return Response.json({ transcript: "synthetic transcript" });
        if (url.includes("/translate")) return Response.json({ translated_text: "synthetic translation" });
        assert.ok(url.includes("/synthesize"));
        requestedRate = JSON.parse(options.body).speech_sample_rate ?? 22_050;
        // Use fixed synthetic durations; actual provider output may differ.
        const wav = mockWav(outputSeconds, requestedRate);
        responseBytes = wav.byteLength;
        return new Response(wav, { headers: { "Content-Type": "audio/wav" } });
      };
      const start = performance.now();
      let bytes, receivedBytes = 0, rtcEnqueueMs = null, rtcReceiveMs = null;
      try {
        bytes = await release.translation.translateRoomTurn({
          base: "https://offline.invalid",
          authHeaders: async () => ({ Authorization: "Bearer synthetic-token" }),
          blob: input, route, signal: new AbortController().signal,
          timing: (stage, started) => { stages[stage] = performance.now() - started; },
        });
      } catch (error) {
        if (!/translated audio exceeds the room limit/.test(error.message)) throw error;
        outcome = "peer-limit rejection";
      }
      const pipelineMs = performance.now() - start;
      assert.equal(providerRequests, 3);
      assert.equal(outcome, responseBytes > release.translation.MAX_AUDIO_BYTES ? "peer-limit rejection" : "accepted");
      if (bytes) {
        const sent = [];
        const enqueueStart = performance.now();
        release.translation.sendAudio({
          readyState: "open", bufferedAmount: 0, send: data => sent.push(data),
        }, bytes, route);
        rtcEnqueueMs = performance.now() - enqueueStart;
        const receiver = release.translation.createAudioReceiver(incoming, blob => { receivedBytes = blob.size; }, () => assert.fail("Synthetic receive timeout"));
        const receiveStart = performance.now();
        try {
          receiver.receiveHeader(release.translation.parseRoomControl(sent[0]));
          for (const chunk of sent.slice(1)) receiver.receive(chunk);
        } finally {
          receiver.clear();
        }
        rtcReceiveMs = performance.now() - receiveStart;
        assert.equal(receivedBytes, responseBytes);
      }
      if (rep >= 0) measures.push({ requestedRate, responseBytes, outcome, stages, pipelineMs, rtcEnqueueMs, rtcReceiveMs, receivedBytes });
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  const first = measures[0];
  for (const m of measures) {
    assert.equal(m.outcome, first.outcome);
    assert.equal(m.requestedRate, first.requestedRate);
    assert.equal(m.responseBytes, first.responseBytes);
    assert.equal(m.receivedBytes, first.receivedBytes);
  }
  return {
    requestedRate: first.requestedRate,
    responseBytes: first.responseBytes,
    outcome: first.outcome,
    receivedBytes: first.receivedBytes,
    localPipelineMedianMs: round(med(measures.map(r => r.pipelineMs))),
    stageMediansMs: Object.fromEntries(Object.keys(first.stages).map(key => [key, round(med(measures.map(r => r.stages[key])))])),
    localRtcEnqueueMedianMs: first.rtcEnqueueMs === null ? null : round(med(measures.map(r => r.rtcEnqueueMs))),
    localRtcReceiveMedianMs: first.rtcReceiveMs === null ? null : round(med(measures.map(r => r.rtcReceiveMs))),
  };
}
const baseline = await loadRelease(baselineRef);
const candidate = await loadRelease(candidateRef);
const scenarios = [];
for (const rate of [16_000, 44_100, 48_000]) {
  for (const spokenSeconds of [2, 7, 12, 18]) {
    console.error("voice", rate, spokenSeconds);
    scenarios.push({
      inputRate: rate, spokenSeconds,
      before: measureVoice(baseline, rate, spokenSeconds),
      after: measureVoice(candidate, rate, spokenSeconds),
    });
  }
}
const outputScenarios = [];
for (const outputSeconds of [4, 20, 24]) {
  console.error("pipeline", outputSeconds);
  outputScenarios.push({
    syntheticOutputSeconds: outputSeconds,
    before: await measureMockPipeline(baseline, outputSeconds),
    after: await measureMockPipeline(candidate, outputSeconds),
  });
}
console.log(JSON.stringify({
  warning: "Synthetic local-code timing only; no real speech recognition, translation quality, synthesis latency, microphone, network, or real playback measurement. A cap ends a turn; continuous conversation is not established.",
  node: process.version,
  warmups: WARMUPS, measuredRuns: REPS,
  baseline: { sha: baseline.sha, autoMaxSeconds: baseline.voice.AUTO_MAX_SECONDS, maxManualMs: baseline.translation.MAX_TURN_MS, uploadCap: baseline.translation.MAX_RECORDING_BYTES, peerCap: baseline.translation.MAX_AUDIO_BYTES },
  candidate: { sha: candidate.sha, autoMaxSeconds: candidate.voice.AUTO_MAX_SECONDS, maxManualMs: candidate.translation.MAX_TURN_MS, uploadCap: candidate.translation.MAX_RECORDING_BYTES, peerCap: candidate.translation.MAX_AUDIO_BYTES },
  scenarios, outputScenarios,
}, null, 2));

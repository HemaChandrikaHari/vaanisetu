import assert from "node:assert/strict";
import test from "node:test";

import { MAX_RECORDING_BYTES } from "../src/roomTranslation.js";
import { createVoiceDetector, encodeTurnWav, resolveSilenceMs } from "../src/roomVoiceDetection.js";

const rate = 48_000;
const block = (level) => new Float32Array(rate / 100).fill(level);

test("quiet background updates the threshold without sending an idle turn", () => {
  const detector = createVoiceDetector(rate, 900);
  for (let i = 0; i < 300; i++) assert.equal(detector.push(block(0.009)), undefined);
  for (let i = 0; i < 100; i++) assert.equal(detector.push(block(0.018)), undefined);
});

test("preserves the first syllable and waits for 900 ms of continuous silence", () => {
  const detector = createVoiceDetector(rate, 900);
  for (let i = 0; i < 30; i++) detector.push(block(0.003));
  for (let i = 0; i < 3; i++) assert.equal(detector.push(block(0.04)), undefined);
  assert.deepEqual(detector.push(block(0.04)), { started: true });
  for (let i = 0; i < 20; i++) detector.push(block(0.05));
  for (let i = 0; i < 50; i++) assert.equal(detector.push(block(0.003)), undefined);
  detector.push(block(0.05));
  for (let i = 0; i < 89; i++) assert.equal(detector.push(block(0.003)), undefined);
  const { samples } = detector.push(block(0.003));
  assert.ok(samples[0] < 0.004);
  assert.ok(Math.abs(samples[21 * rate / 100] - 0.04) < 0.0001);
  assert.equal(samples.length, (25 + 20 + 50 + 1 + 15) * rate / 100);
});

test("discards short impulses and bounds audio to fifteen seconds of 16 kHz mono PCM", async () => {
  let detector = createVoiceDetector(rate, 900);
  for (let i = 0; i < 6; i++) detector.push(block(0.1));
  for (let i = 0; i < 89; i++) detector.push(block(0.003));
  assert.deepEqual(detector.push(block(0.003)), { samples: null });
  detector = createVoiceDetector(rate, 900);
  for (let i = 0; i < 1499; i++) detector.push(block(0.1));
  const { samples } = detector.push(block(0.1));
  const wav = encodeTurnWav(samples, rate);
  assert.equal(wav.type, "audio/wav");
  assert.equal(wav.size, 480_044);
  assert.ok(wav.size < MAX_RECORDING_BYTES);
  const view = new DataView(await wav.arrayBuffer());
  assert.equal(view.getUint32(0), 0x52494646);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 16_000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), 480_000);
  assert.equal(view.getInt16(44, true), 3277);
});

test("configurable silence stays in range and speech resets the quiet timer", () => {
  for (const value of [undefined, "", "599", "901", "750.5", "invalid"]) {
    assert.equal(resolveSilenceMs(value), 600);
  }
  for (const threshold of [600, 750, 900]) {
    assert.equal(resolveSilenceMs(String(threshold)), threshold);
    const detector = createVoiceDetector(rate, threshold);
    for (let i = 0; i < 20; i++) detector.push(block(0.05));
    for (let i = 0; i < 50; i++) assert.equal(detector.push(block(0)), undefined);
    detector.push(block(0.05));
    for (let i = 1; i < threshold / 10; i++) assert.equal(detector.push(block(0)), undefined);
    const result = detector.push(block(0));
    assert.equal(result.quietMs, threshold);
    assert.ok(result.samples.length > 0);
  }
});

 test('default endpoint is 600 ms', () => { const detector = createVoiceDetector(rate); for (let i=0;i<30;i++) detector.push(block(0.05)); for(let i=0;i<59;i++) assert.equal(detector.push(block(0)), undefined); assert.equal(detector.push(block(0)).quietMs, 600); });

test("ordinary 12-second speech waits for the silence endpoint, then fits upload limit", async () => {
  const detector = createVoiceDetector(rate, 600);
  let starts = 0;
  for (let i = 0; i < 1200; i++) {
    const result = detector.push(block(0.05));
    if (result?.started) starts++;
    else assert.equal(result, undefined, "speech prematurely ended");
  }
  assert.equal(starts, 1);
  for (let i = 0; i < 59; i++) assert.equal(detector.push(block(0)), undefined);
  const { samples } = detector.push(block(0));
  const wav = encodeTurnWav(samples, rate);
  assert.equal(samples.length, rate * 12.15);
  assert.ok(wav.size <= MAX_RECORDING_BYTES);
});

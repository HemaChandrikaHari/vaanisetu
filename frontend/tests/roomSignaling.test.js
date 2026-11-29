import assert from "node:assert/strict";
import test from "node:test";
import { createRoomSignaling } from "../src/roomSignaling.js";

const offer = { type: "offer", sdp: "v=0\r\n" };
const answer = { type: "answer", sdp: "v=0\r\n" };
const ice = { candidate: "candidate:1", sdpMid: "0" };

function setup(role) {
  const events = [];
  let current = true;
  const peer = {
    signalingState: "stable",
    async createOffer() { events.push("create offer"); return offer; },
    async createAnswer() { events.push("create answer"); return answer; },
    async setLocalDescription(description) {
      events.push("set local " + description.type);
      this.localDescription = description;
      this.signalingState = description.type === "offer" ? "have-local-offer" : "stable";
      signaling.localCandidate(ice);
    },
    async setRemoteDescription(description) {
      events.push("set remote " + description.type);
      await Promise.resolve();
      this.remoteDescription = description;
      this.signalingState = description.type === "offer" ? "have-remote-offer" : "stable";
    },
    async addIceCandidate(candidate) {
      assert.ok(this.remoteDescription);
      events.push(candidate.candidate);
      if (candidate.candidate === "stale") throw new Error("Unusable ICE candidate");
    },
  };
  const signaling = createRoomSignaling({
    isCurrent: () => current,
    createPeer: (offerer) => { events.push(offerer ? "offerer" : "answerer"); return peer; },
    send: (type, payload) => events.push({ type, payload }),
    onNegotiating() {},
    onFailure: (error) => events.push(error),
  });
  signaling.setRole(role);
  return { signaling, peer, events, leave: () => { current = false; } };
}

test("duplicate join notifications and a queued answer produce one offer before local ICE", async () => {
  const { signaling, events } = setup("A");
  await Promise.all([
    signaling.receive({ type: "peer_joined" }),
    signaling.receive({ type: "peer_joined" }),
    signaling.receive({ type: "answer", payload: answer }),
    signaling.receive({ type: "peer_joined" }),
    signaling.receive({ type: "answer", payload: answer }),
  ]);
  assert.deepEqual(events, [
    "offerer", "create offer", "set local offer", { type: "offer", payload: offer },
    { type: "ice", payload: ice }, "set remote answer",
  ]);
});

test("a guest applies early ICE in order and ignores a duplicate offer", async () => {
  const { signaling, events } = setup("B");
  await Promise.all([
    signaling.receive({ type: "peer_joined" }),
    signaling.receive({ type: "ice", payload: { ...ice, candidate: "stale" } }),
    signaling.receive({ type: "ice", payload: ice }),
    signaling.receive({ type: "offer", payload: offer }),
    signaling.receive({ type: "offer", payload: offer }),
    signaling.receive({ type: "ice", payload: { ...ice, candidate: "candidate:2" } }),
  ]);
  assert.deepEqual(events, [
    "answerer", "set remote offer", "stale", "candidate:1", "create answer", "set local answer",
    { type: "answer", payload: answer }, { type: "ice", payload: ice }, "candidate:2",
  ]);
});

test("leaving during setRemoteDescription drops old ICE and suppresses the old answer", async () => {
  const { signaling, peer, events, leave } = setup("B");
  let finish;
  const waiting = new Promise((resolve) => { finish = resolve; });
  peer.setRemoteDescription = async () => { events.push("remote started"); await waiting; };
  await signaling.receive({ type: "ice", payload: ice });
  const oldOffer = signaling.receive({ type: "offer", payload: offer });
  const oldIce = signaling.receive({ type: "ice", payload: ice });
  await Promise.resolve();
  assert.deepEqual(events, ["answerer", "remote started"]);
  leave();
  const replacement = setup("B");
  await replacement.signaling.receive({ type: "offer", payload: offer });
  finish();
  await Promise.all([oldOffer, oldIce]);
  assert.deepEqual(events, ["answerer", "remote started"]);
  assert.ok(replacement.events.some((event) => event.type === "answer"));
  assert.ok(!replacement.events.includes(ice.candidate));
});

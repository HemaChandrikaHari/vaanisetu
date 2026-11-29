import assert from "node:assert/strict";
import test from "node:test";
import { createRoomSession } from "../src/roomSession.js";

const hello = JSON.stringify({ type: "hello", mode: "translated", language: "hi-IN", consent: true });

function setup(t, readyState) {
  const sent = [];
  const ready = [];
  const fatal = [];
  const channel = {
    readyState,
    send: (data) => sent.push(JSON.parse(data)),
    close() { this.readyState = "closed"; },
  };
  const session = createRoomSession({
    channel,
    local: { mode: "translated", language: "te-IN", consent: true },
    onReady: (route) => ready.push(route),
    onState() {},
    onFatal: (message) => fatal.push(message),
  });
  t.after(session.close);
  return { channel, session, sent, ready, fatal };
}

test("an early remote hello waits for the local hello before enabling turns", (t) => {
  const { channel, sent, ready, fatal } = setup(t, "connecting");
  channel.onmessage({ data: hello });
  assert.deepEqual(ready, []);
  channel.readyState = "open";
  channel.onopen();
  channel.onmessage({ data: hello });
  assert.deepEqual(sent, [{ type: "hello", mode: "translated", language: "te-IN", consent: true }]);
  assert.deepEqual(ready, [{ source: "te-IN", target: "hi-IN" }]);
  assert.deepEqual(fatal, []);
});

test("an incoming channel already open at attachment sends exactly one hello", async (t) => {
  const { channel, sent, ready } = setup(t, "open");
  channel.onmessage({ data: hello });
  await Promise.resolve();
  channel.onopen();
  assert.equal(ready.length, 1);
  assert.equal(sent.length, 1);
});

test("audio before hello fails the handshake and ignores subsequent channel closure", (t) => {
  const { channel, fatal } = setup(t, "open");
  const onclose = channel.onclose;
  channel.onmessage({ data: JSON.stringify({ type: "audio", source: "hi-IN", target: "te-IN", size: 4 }) });
  onclose();
  assert.deepEqual(fatal, ["Invalid room negotiation."]);
  assert.equal(channel.readyState, "closed");
});

test("a pre-hello packet can produce the two different errors on opposite peers", (t) => {
  const receiving = setup(t, "open");
  const sending = setup(t, "open");
  const close = receiving.channel.close.bind(receiving.channel);
  receiving.channel.close = () => {
    close();
    sending.channel.onclose();
  };
  receiving.channel.onmessage({ data: new ArrayBuffer(4) });
  assert.deepEqual(receiving.fatal, ["Invalid room negotiation."]);
  assert.deepEqual(sending.fatal, ["Room data connection lost. Rejoin to continue."]);
});

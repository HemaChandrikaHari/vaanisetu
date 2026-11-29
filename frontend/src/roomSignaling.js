const MAX_PENDING_ICE = 128;

// The relay announces peer_joined to the first participant. Each room
// connection negotiates once and is replaced in full when a participant leaves.
export function createRoomSignaling({ isCurrent, createPeer, send, onNegotiating, onFailure }) {
  let role;
  let peer;
  let queue = Promise.resolve();
  const pendingIce = [];
  const localIce = [];
  let localPublished = false;

  async function addIce(candidate) {
    try {
      await peer.addIceCandidate(candidate);
    } catch {
      // A single unusable candidate must not discard the rest of the list.
    }
  }

  async function applyRemote(description) {
    await peer.setRemoteDescription(description);
    for (const candidate of pendingIce.splice(0)) {
      if (!isCurrent()) return;
      await addIce(candidate);
    }
  }

  async function publishLocal(description) {
    if (!isCurrent()) return;
    await peer.setLocalDescription(description);
    if (!isCurrent()) return;
    const { type, sdp } = peer.localDescription;
    send(type, { type, sdp });
    localPublished = true;
    for (const candidate of localIce.splice(0)) send("ice", candidate);
  }

  async function handle({ type, payload }) {
    if (!isCurrent() || !role) return;
    if (type === "peer_joined" && role === "A" && !peer) {
      onNegotiating();
      peer = createPeer(true);
      await publishLocal(await peer.createOffer());
    } else if (type === "offer" && role === "B" && !peer) {
      if (payload?.type !== "offer" || typeof payload.sdp !== "string") throw new Error("Invalid room SDP offer.");
      onNegotiating();
      peer = createPeer(false);
      await applyRemote(payload);
      if (isCurrent()) await publishLocal(await peer.createAnswer());
    } else if (type === "answer" && role === "A" && peer?.signalingState === "have-local-offer") {
      if (payload?.type !== "answer" || typeof payload.sdp !== "string") throw new Error("Invalid room SDP answer.");
      await applyRemote(payload);
    } else if (type === "ice" && payload) {
      if (peer?.remoteDescription) await addIce(payload);
      else if (pendingIce.length < MAX_PENDING_ICE) pendingIce.push(payload);
    }
  }

  return {
    setRole(value) { role ??= value; },
    localCandidate(candidate) {
      if (!isCurrent()) return;
      if (localPublished) send("ice", candidate);
      else if (localIce.length < MAX_PENDING_ICE) localIce.push(candidate);
    },
    receive(message) {
      queue = queue.then(() => handle(message)).catch((error) => {
        if (isCurrent()) onFailure(error);
      });
      return queue;
    },
  };
}

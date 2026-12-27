import { useEffect, useRef, useState } from "react";

import { ROOM_CHANNEL, ROOM_LANGUAGES, MAX_TURN_MS } from "./roomTranslation.js";
import { AUTO_MAX_SECONDS } from "./roomVoiceDetection.js";
import { createRoomSession } from "./roomSession.js";
import { createRoomSignaling } from "./roomSignaling.js";

const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

function roomApiBase(apiBase) {
  const url = new URL(apiBase, window.location.href);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error("Set a trusted HTTPS backend URL before opening a voice room.");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Enter a backend URL without credentials, query parameters or a fragment.");
  }
  return url.href.replace(/\/+$/, "");
}

function websocketUrl(apiBase, roomCode) {
  const url = new URL(apiBase + `/api/conversation/ws/${encodeURIComponent(roomCode)}`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

export default function ConversationRoom({ apiBase, authHeaders, liveReady }) {
  const [roomCode, setRoomCode] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [status, setStatus] = useState("Not connected");
  const [role, setRole] = useState("");
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState("");
  const [micReady, setMicReady] = useState(false);
  const [consent, setConsent] = useState(false);
  const [mode, setMode] = useState("original");
  const [language, setLanguage] = useState("te-IN");
  const [route, setRoute] = useState(null);
  const [turnState, setTurnState] = useState("");
  const [autoState, setAutoState] = useState("off");
  const [autoConsent, setAutoConsent] = useState(false);
  const sessionRef = useRef(null);
  const translatedAudioRef = useRef(null);
  const socketRef = useRef(null);
  const channelTimerRef = useRef(null);
  const heartbeatRef = useRef(null);
  const peerRef = useRef(null);
  const localStreamRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const disconnectTimerRef = useRef(null);
  const requestRef = useRef(null);

  useEffect(() => () => releaseRoom(), []);

  function releaseRoom() {
    const request = requestRef.current;
    const session = sessionRef.current;
    const socket = socketRef.current;
    const peer = peerRef.current;
    const stream = localStreamRef.current;

    // Invalidate ownership before aborting or closing anything that can fire callbacks.
    requestRef.current = null;
    sessionRef.current = null;
    socketRef.current = null;
    peerRef.current = null;
    localStreamRef.current = null;
    window.clearTimeout(disconnectTimerRef.current);
    disconnectTimerRef.current = null;
    if (socket) socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    if (peer) peer.ontrack = peer.ondatachannel = peer.onicecandidate = peer.onconnectionstatechange = peer.oniceconnectionstatechange = null;

    window.clearInterval(heartbeatRef.current);
    heartbeatRef.current = null;
    window.clearTimeout(channelTimerRef.current);
    channelTimerRef.current = null;
    request?.abort();
    session?.close();
    socket?.close();
    peer?.close();
    stream?.getTracks().forEach((track) => track.stop());
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
  }

  function cleanup(sendHangup = true) {
    if (sendHangup && socketRef.current?.readyState === WebSocket.OPEN) {
      try { socketRef.current.send(JSON.stringify({ type: "hangup" })); } catch { /* connection closed */ }
    }
    releaseRoom();
    setBusy(false);
    setError("");
    setConnected(false);
    setRoute(null);
    setTurnState("");
    setAutoState("off");
    setAutoConsent(false);
    setRoomCode("");
    setConsent(false);
    setMicReady(false);
    setMuted(false);
    setRole("");
    setStatus("Not connected");
  }

  async function prepareMicrophone(signal) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone access requires a supported browser and a secure HTTPS connection.");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    if (signal.aborted) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    localStreamRef.current = stream;
    setMicReady(true);
  }

  function sendSignal(pc, type, payload) {
    if (peerRef.current === pc && socketRef.current?.readyState === WebSocket.OPEN) {
      socketRef.current.send(JSON.stringify({ type, payload }));
    }
  }

  function createPeerConnection(offerer, request, base, publishIce, iceServers) {
    if (peerRef.current) return peerRef.current;
    const pc = new RTCPeerConnection({ iceServers });
    peerRef.current = pc;
    const stream = localStreamRef.current;
    const translated = mode === "translated";
    const audio = remoteAudioRef.current;
    const isCurrent = () => requestRef.current === request && peerRef.current === pc;
    if (!translated) {
      for (const track of stream.getAudioTracks()) {
        track.enabled = false;
        pc.addTrack(track, stream);
      }
      audio.muted = true;
      pc.ontrack = (event) => {
        if (!isCurrent() || !event.streams?.[0]) return;
        audio.srcObject = event.streams[0];
        audio.play().catch(() => {
          if (isCurrent()) setStatus("Tap Play on the audio control to hear the other participant.");
        });
      };
    }
    function attachChannel(channel) {
      if (!isCurrent() || channel.label !== ROOM_CHANNEL || sessionRef.current) {
        channel.close();
        return;
      }
      window.clearTimeout(channelTimerRef.current);
      const session = createRoomSession({
        channel, stream, authHeaders, base,
        local: { mode, language, consent },
        audio: translatedAudioRef.current,
        onReady: (negotiatedRoute) => {
          if (!ownsSession()) return;
          setConnected(true);
          setRoute(negotiatedRoute);
          setStatus(translated ? "Translated room ready" : "Voice connection established");
          if (!translated) {
            for (const track of stream.getAudioTracks()) track.enabled = true;
            audio.muted = false;
            audio.play().catch(() => {
              if (ownsSession()) setStatus("Tap Play on the audio control to hear the other participant.");
            });
          }
        },
        onState: (state) => { if (ownsSession()) setTurnState(state); },
        onAutoState: (state) => { if (ownsSession()) setAutoState(state); },
        onError: (message) => { if (ownsSession()) setError(message); },
        onFatal: (message) => {
          if (!ownsSession()) return;
          cleanup(false);
          setStatus("Room closed");
          setError(message);
        },
      });
      sessionRef.current = session;
      function ownsSession() {
        return isCurrent() && sessionRef.current === session;
      }
    }
    pc.ondatachannel = (event) => attachChannel(event.channel);
    if (offerer) {
      attachChannel(pc.createDataChannel(ROOM_CHANNEL));
    } else {
      channelTimerRef.current = window.setTimeout(() => {
        if (!isCurrent()) return;
        cleanup(false);
        setError("Room negotiation timed out. Use the current app on both phones.");
      }, 20_000);
    }
    pc.onicecandidate = (event) => {
      if (!isCurrent() || !event.candidate) return;
      const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = event.candidate;
      publishIce({ candidate, sdpMid, sdpMLineIndex, usernameFragment });
    };
    pc.onconnectionstatechange = () => {
      if (!isCurrent()) return;
      const state = pc.connectionState || pc.iceConnectionState;
      window.clearTimeout(disconnectTimerRef.current);
      disconnectTimerRef.current = null;
      async function interrupted() {
        if (!isCurrent()) return;
        const iceState = pc.iceConnectionState;
        const gatheringState = pc.iceGatheringState;
        let summary = "";
        try {
          const stats = await pc.getStats();
          const localTypes = new Set();
          const remoteTypes = new Set();
          let successfulPairs = 0;
          stats.forEach((report) => {
            if (report.type === "local-candidate" && report.candidateType) localTypes.add(report.candidateType);
            if (report.type === "remote-candidate" && report.candidateType) remoteTypes.add(report.candidateType);
            if (report.type === "candidate-pair" && report.state === "succeeded") successfulPairs++;
          });
          summary = ` Local: ${[...localTypes].sort().join(", ") || "none reported"}. Remote: ${[...remoteTypes].sort().join(", ") || "none reported"}. Successful pairs: ${successfulPairs}.`;
        } catch {
          summary = " ICE statistics unavailable.";
        }
        if (!isCurrent() || (pc.connectionState || pc.iceConnectionState) !== state) return;
        cleanup(false);
        setStatus("Connection failed");
        setError(`Connection interrupted. ICE: ${iceState}. Gathering: ${gatheringState}.${summary}`);
      }
      if (state === "failed") interrupted();
      else if (state === "disconnected") {
        disconnectTimerRef.current = window.setTimeout(interrupted, 5000);
      } else if (state === "connecting" || state === "checking") {
        setStatus("Connecting the two phones?");
      }
    };
    if (!pc.connectionState) pc.oniceconnectionstatechange = pc.onconnectionstatechange;
    return pc;
  }

  async function connectToRoom(code, request = new AbortController()) {
    if (requestRef.current && requestRef.current !== request) return;
    if (!consent || !modeAvailable) {
      setError("Confirm consent and check that the selected mode is available.");
      return;
    }
    setBusy(true);
    setError("");
    requestRef.current = request;
    const { signal } = request;
    try {
      const normalized = code.trim().toUpperCase();
      if (!/^[A-HJ-NP-Z2-9]{8}$/.test(normalized)) throw new Error("Enter the 8-character room code.");
      const base = roomApiBase(apiBase);
      await prepareMicrophone(signal);
      if (signal.aborted) return;
      const ticketResponse = await fetch(base + "/api/conversation/rooms/" + encodeURIComponent(normalized) + "/ticket", {
        method: "POST",
        headers: await authHeaders(),
        redirect: "error",
        signal,
      });
      const ticketData = await ticketResponse.json().catch(() => ({}));
      if (signal.aborted) return;
      if (!ticketResponse.ok || !ticketData.ticket) throw new Error(ticketData.detail || "Could not authorise entry to this room.");
      setRoomCode(normalized);
      setStatus("Authenticating and joining room…");
      const socket = new WebSocket(websocketUrl(base, normalized));
      socketRef.current = socket;
      socket.onopen = () => {
        if (socketRef.current !== socket) return;
        socket.send(JSON.stringify({ type: "auth", ticket: ticketData.ticket }));
        window.clearInterval(heartbeatRef.current);
        heartbeatRef.current = window.setInterval(() => {
          if (socketRef.current === socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "heartbeat" }));
          }
        }, 25000);
      };
      const signaling = createRoomSignaling({
        isCurrent: () => socketRef.current === socket && requestRef.current === request,
        createPeer: (offerer) => createPeerConnection(offerer, request, base, signaling.localCandidate, ticketData.ice_servers ?? ICE_SERVERS),
        send: (type, payload) => sendSignal(peerRef.current, type, payload),
        onNegotiating: () => setStatus("Connecting the two phones?"),
        onFailure: (signalError) => {
          cleanup(false);
          setError(signalError.message || "Could not establish the voice connection.");
          setStatus("Connection failed");
        },
      });
      socket.onmessage = (event) => {
        if (socketRef.current !== socket) return;
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.type === "joined") {
          signaling.setRole(message.role);
          setRole(message.role);
          setStatus(message.peer_present ? "Both phones joined. Negotiating audio…" : "Room ready. Waiting for the other phone…");
        } else if (message.type === "peer_left" || message.type === "hangup") {
          cleanup(false);
          setStatus("The other participant left the room.");
        } else {
          void signaling.receive(message);
        }
      };
      socket.onerror = () => {
        if (socketRef.current === socket) setError("Could not reach the signalling server.");
      };
      socket.onclose = (event) => {
        if (socketRef.current === socket) {
          cleanup(false);
          setStatus("Disconnected from the room.");
          if (event.reason) setError(event.reason);
        }
      };
      setStatus("Connecting to room…");
    } catch (connectError) {
      if (signal.aborted) return;
      cleanup(false);
      setError(connectError.message || "Could not join the room.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function createRoom() {
    if (requestRef.current || !consent || !modeAvailable) return;
    const request = new AbortController();
    requestRef.current = request;
    const { signal } = request;
    setBusy(true);
    setError("");
    try {
      const base = roomApiBase(apiBase);
      const headers = await authHeaders();
      const response = await fetch(`${base}/api/conversation/rooms`, { method: "POST", headers, redirect: "error", signal });
      const data = await response.json().catch(() => ({}));
      if (signal.aborted) return;
      if (!response.ok) throw new Error(data.detail || "Could not create a room.");
      await connectToRoom(data.room_code, request);
    } catch (createError) {
      if (signal.aborted) return;
      cleanup(false);
      setError(createError.message || "Could not create a room.");
    }
  }

  function leaveRoom() {
    cleanup(true);
    setJoinCode("");
    setStatus("You left the conversation.");
  }

  function toggleMute() {
    const track = localStreamRef.current?.getAudioTracks()?.[0];
    if (!track || !route || mode !== "original") return;
    track.enabled = !track.enabled;
    setMuted(!track.enabled);
  }

  async function copyCode() {
    const request = requestRef.current;
    try {
      await navigator.clipboard.writeText(roomCode);
      if (requestRef.current === request) setStatus("Room code copied. Share it privately with the other person.");
    } catch {
      if (requestRef.current === request) setStatus("Share this room code privately with the other person.");
    }
  }

  const translated = mode === "translated";
  const modeAvailable = !translated || (liveReady && typeof MediaRecorder !== "undefined");
  const turnLabels = {
    ready: "Ready to record", recording: "Recording your turn",
    listening: "Hands-free is listening for speech", "auto-recording": "Recording your spoken turn",
    finalizing: "Preparing your recording", translating: "Translating your turn",
    playing: "Playing the other participant's translated turn", blocked: "Tap to play the translated turn",
    cooldown: "Getting the microphone ready",
  };

  return <section className="hero conversation-hero">
    <p className="eyebrow">PRIVATE TWO-PHONE VOICE ROOM</p>
    <h1>Talk together.<br /><span>Stay connected.</span></h1>
    <p className="intro">Create a room on one phone and join it from the other. Use original voice or take turns speaking in any of 11 supported languages.</p>
    <section className="recorder-card">
      <div className="recorder-heading"><div><span className="field-label">LIVE VOICE CONNECTION</span><h2>Two-phone conversation</h2></div><span className={connected ? "mode-label live" : "mode-label"}>{connected ? "CONNECTED" : "₹0 PROTOTYPE"}</span></div>
      {!roomCode && <div className="room-actions">
        <label className="select-label" htmlFor="room-mode">Room mode</label>
        <select id="room-mode" value={mode} disabled={busy} onChange={(event) => { setMode(event.target.value); setConsent(false); }}>
          <option value="original">Original voice</option>
          <option value="translated">Translated turns</option>
        </select>
        {translated && <>
          <label className="select-label" htmlFor="room-language">My speaking and listening language</label>
          <select id="room-language" value={language} disabled={busy} onChange={(event) => { setLanguage(event.target.value); setConsent(false); }}>
            {Object.entries(ROOM_LANGUAGES).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
          </select>
          <p className="call-footnote">Ask the other phone to choose the other language. {!modeAvailable && "Translated rooms require a live Sarvam backend and a browser with microphone recording."}</p>
        </>}
        <label className="room-consent"><input type="checkbox" checked={consent} disabled={busy} onChange={(event) => setConsent(event.target.checked)} /><span>{translated
          ? "I agree to send my recorded turns to VaaniSetu and Sarvam for recognition, translation and synthesis, and to share the synthesized audio with the other participant."
          : "I agree to share my live microphone audio directly with the other participant."}</span></label>
        <button className="record-button" type="button" disabled={busy || !modeAvailable || !consent} onClick={createRoom}>{busy ? "Creating room…" : "Create a room"}</button>
        <div className="room-divider"><span>OR JOIN</span></div>
        <label className="select-label" htmlFor="join-room-code">Enter the other person's room code</label>
        <input id="join-room-code" className="phone-input room-code-input" autoCapitalize="characters" maxLength={8} placeholder="8-character code" value={joinCode} onChange={(event) => setJoinCode(event.target.value.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, ""))} />
        <button className="swap-button" type="button" disabled={busy || !modeAvailable || !consent || joinCode.length !== 8} onClick={() => connectToRoom(joinCode)}>Join room</button>
      </div>}
      <div className="room-live" hidden={!roomCode}>
        <span className="field-label">ROOM CODE · SHARE PRIVATELY</span>
        <div className="room-code">{roomCode}<button className="swap-button" type="button" onClick={copyCode}>Copy</button></div>
        <div className="call-status-panel"><span className={connected ? "status-dot connected" : "status-dot"} /><div><strong>{status}</strong><p>{role ? `You joined as participant ${role}.` : "Preparing your microphone and secure connection."} {micReady ? "Microphone permission is active." : ""}</p></div></div>
        {translated
          ? <audio ref={translatedAudioRef} playsInline />
          : <audio ref={remoteAudioRef} className="remote-audio" autoPlay playsInline controls />}
        {translated && route && <div className="call-status-panel" aria-live="polite"><div>
          <strong>{ROOM_LANGUAGES[route.source]} to {ROOM_LANGUAGES[route.target]}</strong>
          <p>{muted && turnState === "ready" ? "Microphone muted" : turnLabels[turnState]}</p>
        </div></div>}
        {translated && route && <label className="room-consent">
          <input type="checkbox" checked={autoConsent} onChange={(event) => {
            setAutoConsent(event.target.checked);
            if (!event.target.checked) sessionRef.current?.pauseAutomatic();
          }} />
          <span>I agree to let this device detect my speech locally and automatically send detected turns for translation while hands-free is on.</span>
        </label>}
        <div className="voice-room-controls">
          {translated ? <>
            {route && <>
              <button className="swap-button" type="button"
                disabled={autoState === "off" && (!connected || !autoConsent || muted || turnState !== "ready")}
                onClick={() => autoState === "off" ? sessionRef.current?.startAutomatic() : sessionRef.current?.pauseAutomatic()}>
                {autoState === "off" ? "Start hands-free" : "Pause hands-free"}
              </button>
              <button className="swap-button" type="button" onClick={() => {
                sessionRef.current?.setMuted(!muted);
                setMuted(!muted);
              }}>{muted ? "Unmute microphone" : "Mute microphone"}</button>
            </>}
            <button className="swap-button" type="button" disabled={!connected || muted || autoState !== "off" || !["ready", "recording"].includes(turnState)}
              onClick={() => turnState === "recording" ? sessionRef.current?.stopRecording() : sessionRef.current?.startRecording()}>
              {turnState === "recording" ? "Send turn" : "Record turn"}
            </button>
            {turnState === "blocked" && <button className="swap-button" type="button" onClick={() => sessionRef.current?.retryPlayback()}>Play translated turn</button>}
          </> : <button className="swap-button" type="button" onClick={toggleMute} disabled={!micReady || !route}>{muted ? "Unmute microphone" : "Mute microphone"}</button>}
          <button className="record-button stop-button" type="button" onClick={leaveRoom}>Leave conversation</button>
        </div>
        <p className="call-footnote">{translated
          ? `Hands-free sends a turn after a brief pause or ${AUTO_MAX_SECONDS} seconds, whichever comes first. Wait for translation before continuing. For longer manual turns, pause hands-free, tap Record turn, speak for up to ${MAX_TURN_MS / 1000} seconds, then tap Send turn. Take turns and use headphones if the phones are near each other.`
          : "Original voice travels directly between the two devices over encrypted WebRTC."} Try the same Wi-Fi network if the phones cannot connect.</p>
      </div>
      {!roomCode && !error && status !== "Not connected" && <p role="status">{status}</p>}
      {error && <div className="notice" role="alert"><span className="notice-icon">!</span><p>{error}</p></div>}
    </section>
  </section>;
}

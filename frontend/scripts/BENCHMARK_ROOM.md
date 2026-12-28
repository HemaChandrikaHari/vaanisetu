# Offline translated-room benchmark (28 Dec 2026)

## Scope

Reproducible, deterministic synthetic inputs only: no Sarvam requests, real audio,
credentials, microphone, WebRTC network, or API spend. This benchmark compares
the previous room client with the 15-second automatic / 20-second manual candidate.
It does **not** measure recognition or translation accuracy, provider delay, real
round-trip latency, playback quality, or continuous simultaneous speech.

Run from repository root after the required commits are available locally:

```bash
node frontend/scripts/benchmark-room.mjs c7cc3def8f75ae41dadf029766174baaffdd4a42 296417cccaeda52ec72a2180c94fb19a1c9f0ec2
```

The recorded run used Node v24.24.0, one warmup and three measured runs in a shared
cloud sandbox. The actual local candidate object was
`27cd22b81e6d3de09851ffedf6c9f9bd31bc8b96`; its two benchmarked source blobs
were independently read back from the GitHub release candidate
`296417cccaeda52ec72a2180c94fb19a1c9f0ec2` and matched exactly.

| Source | Baseline blob | Candidate blob |
| --- | --- | --- |
| roomVoiceDetection.js | c89c12fbac28340e38c0ca3c30117b16db6a7b06 | c31a9b74696a313fcf5568510ef3a94b6355917b |
| roomTranslation.js | dcf04a66cc7ae50dea927dafb3aa5397ef634326 | 57dc603c47552522bcf7110b7622e5835562ce0e |

## Observed results

The 12 capture scenarios span 16 kHz, 44.1 kHz and 48 kHz input and 2, 7, 12 and
18 seconds of synthetic sound. Each 128-sample block mirrors an AudioWorklet
quantum; samples are processed as fast as possible rather than in real time.
All assertions passed, including upload/peer-byte caps and repeatable
capture outcomes:

| Metric | Prior client | Candidate |
| --- | ---: | ---: |
| Automatic cap | 8 s | 15 s |
| Manual cap (constant only) | 10 s | 20 s |
| Maximum automatic PCM WAV at 16 kHz | 256,044 B | 480,044 B |
| Upload budget | 262,144 B | 524,288 B |
| Peer budget | 1,048,576 B | 1,048,576 B |
| 12-second utterance across all 3 rates | Early stop at 8 s | Silence endpoint at 12.600–12.603 s |
| Quiet endpoint threshold | ~600 ms | ~600 ms |

The 18-second input still reaches the 15-second cap. Speech after a cap is
not demonstrated as preserved: the real room pauses listening during
translation, so this is longer **turn-based** voice, not continuous interpretation.
The frontend upload limit also still applies to manual recordings; 20 seconds
is a time limit, not a guarantee that every codec fits the byte budget.

The mock synthesis request uses the outgoing requested rate, or the
provider's documented default 22,050 Hz when the client omits it. For fixed
synthetic mono 16-bit PCM durations, the 16 kHz request lowers output bytes
by approximately 27.4% without raising the peer cap:

| Mock output duration | Prior bytes / outcome | Candidate bytes / outcome |
| --- | --- | --- |
| 4 s | 176,444 / accepted | 128,044 / accepted |
| 20 s | 882,044 / accepted | 640,044 / accepted |
| 24 s | 1,058,444 / rejected | 768,044 / accepted |

The per-stage timing callback reports local mock auth, recognition, translation,
synthesis headers and download; local data-channel enqueue and receive are
also timed and checked for matching byte counts (not a live network). For the 4-second mock, local pipeline
medians were 2.197 ms before and 0.661 ms after; for 20 seconds they were
3.337 and 6.716 ms. This variability in a shared cloud sandbox, including
detector/encoder timings, means **no speed improvement is claimed**. See
[raw sample results](benchmark-room-20261228.json). Timing should be repeated on
a stable target device with more repetitions before drawing comparative
performance conclusions. See the consented real-device runbook for actual
provider/RTC latency and speech accuracy.

Deployment remains on hold pending real two-device verification and a
verified free-tier rollback build. No production changes.

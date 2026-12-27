# VaaniSetu

**Speak your language. Let everyone understand you.**

VaaniSetu is a voice-first, bidirectional translation prototype for conversations across Indian languages. The long-term target is all 22 scheduled Indian languages, plus Indian English; the first complete voice path is Telugu → Hindi.

## Project status

### Implemented
- React + Vite frontend and Python + FastAPI backend.
- Capacitor Android project wrapping the mobile interface, plus an installable PWA manifest and static app-shell cache.
- Mobile Translate / Phone call navigation and a phone-call setup screen for configuring language direction and Android call-redirection permission.
- Android microphone permission declaration and configurable backend URL for installed builds.
- Android 10+ call-redirection service registration, permission request, and native bridge for saving preferred call-language direction; outgoing calls are still passed through unchanged pending Exotel gateway verification.
- Demo/live configuration scaffolding.
- Firebase phone-number authentication with an email/password identity linked to the same user account.
- Firebase ID-token verification on protected speech, translation, TTS and call-initiation API routes; unauthenticated API requests are rejected.
- Browser microphone recording (up to 25 seconds per turn).
- Server-side Sarvam Saaras v4 speech-to-text integration.
- Sarvam Translate v1 text translation integration.
- Sarvam Bulbul v4 Flash text-to-speech integration.
- Language selector populated from 22 scheduled Indian languages plus Indian English.
- Separate output-language selector restricted to the current 11-language Bulbul TTS coverage.
- Original transcript, translated text and generated audio playback.
- Uploaded audio is processed in memory by this app and is not written to disk.
- Live-mode microphone capture requires an explicit acknowledgement that audio and transcript data are sent to Sarvam AI for processing.
- Automated backend API tests for health, language coverage, consent validation, phone-number validation, and safe call blocking.

### Not implemented yet
- Two-participant conversation rooms.
- WebRTC / continuous streaming.
- Full cellular phone-call translation, including Exotel two-leg call routing and bidirectional translated audio injection.
- Advanced noise suppression, interruption handling and live partial transcripts.

## Current end-to-end flow

```text
Browser microphone
  -> React frontend
  -> FastAPI backend
  -> Sarvam Saaras v4 (speech -> source-language text)
  -> Sarvam Translate v1 (source text -> target text)
  -> Sarvam Bulbul v4 Flash (target text -> WAV audio)
  -> Browser plays translated voice
```

The standalone translation recorder caps recordings at 25 seconds. In translated conversation rooms, hands-free turns end after a speech pause or 15 seconds, while manual Record turn allows up to 20 seconds. The room requests 16 kHz synthesis to reduce transmitted audio bytes, while retaining the existing 1 MiB peer-frame limit and 512 KiB recording limit. Both phones should use the same updated app; pause when the room is translating. These are bounded turns, not full-duplex simultaneous or continuous translation. Sarvam REST speech recognition accepts up to 30 seconds per request ([provider documentation](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/rest-api)); real-time partial transcription and incremental playback require separate integration and measured device tests.

## Requirements

- Node.js 20+
- Python 3.10+
- Git

## Run locally

### Backend

```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.venv\\Scripts\\Activate.ps1
# macOS/Linux:
# source .venv/bin/activate
pip install -r requirements.txt
copy .env.example .env
uvicorn app.main:app --reload --port 8000
```

Health: http://localhost:8000/health  
API docs: http://localhost:8000/docs  
Language registry: http://localhost:8000/api/languages

### Run backend checks

```bash
cd backend
python -m unittest discover -s tests -v
```

### Frontend

In a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Vite prints the local frontend URL (usually http://localhost:5173).

## Demo mode and live AI mode

The app starts in demo mode without credentials. In demo mode, the microphone can record and preview a short clip locally, but audio is not sent to Sarvam. No transcript or translation is fabricated.

To enable real voice translation, create a Sarvam API key in the Sarvam dashboard, then edit `backend/.env`:

```env
APP_MODE=live
SARVAM_API_KEY=your_key_here
FRONTEND_ORIGINS=http://localhost:5173
```

Restart the backend after changing environment variables. The browser sends audio to the VaaniSetu backend; the backend calls Sarvam. The API key is never sent to the browser.

## API endpoints

- `GET /` — service status.
- `GET /health` — backend mode and provider configuration status.
- `GET /api/languages` — language lists and model capability information.
- `POST /api/speech/transcribe?language_code=te-IN` — transcribe a short audio upload using Saaras v4.
- `POST /api/translation/translate` — translate source text using Sarvam Translate v1.
- `POST /api/speech/synthesize` — generate WAV speech using Bulbul v4 Flash.
- `GET /api/calls/provider-status` — check Exotel configuration and calling readiness.
- `POST /api/calls/start` — validated, consent-gated Exotel call request (currently safety-blocked until the media bridge is ready).

## Language capability note

Saaras v4 speech recognition and Sarvam Translate v1 support all 22 scheduled Indian languages plus Indian English. Bulbul TTS currently supports 11 languages: Bengali, English (India), Gujarati, Hindi, Kannada, Malayalam, Marathi, Odia, Punjabi, Tamil and Telugu. The UI therefore allows all 22 scheduled Indian languages plus Indian English as source languages, but only offers currently supported TTS target languages.

## Privacy and safety

The application does not persist uploaded audio to disk. In live mode, the audio clip and text are transmitted to Sarvam AI for processing, subject to that provider's terms and privacy practices. Obtain clear consent before recording or processing another person's speech. Do not use this prototype for emergency or high-stakes medical communication.

## Backend deployment

See [DEPLOYMENT.md](DEPLOYMENT.md) for the Render Blueprint deployment steps and [FIREBASE_SETUP.md](FIREBASE_SETUP.md) for Firebase phone authentication, test numbers and private Admin SDK credentials. The deployed API enables the existing short-turn Sarvam translation pipeline to be reached from the Android app. Keep Exotel outbound calling disabled: the production two-person PSTN media bridge is not yet implemented or verified.

## Phone-call integration (in progress)

The first PSTN provider being evaluated is Exotel India. Its Voice V1
"Connect Two Numbers" API can call the VaaniSetu user's number first, then
call the recipient, and bridge the two legs. However, the simple Connect Voice
AI endpoint is designed for a bot talking to one caller; VaaniSetu needs two
human participants and separate audio directions. The intended production
design therefore uses Exotel's ExoML programmable legs: keep each participant
on a distinct call leg, stream each leg to its own authenticated WebSocket
session, and inject translated audio into the opposite leg. The exact two-leg
call/bridge sequence and AgentStream controls must be verified with Exotel's
technical team and against the account before enabling real calls.

The Android app registers `VaaniSetuCallRedirectionService` and exposes a
native permission/status bridge. The user can save their preferred source and
target languages in advance. A privacy-preserving diagnostic records whether
the OS invokes the service (timestamp and pass-through decision only; no phone
number or contact data). The user can refresh this diagnostic after placing a
normal call. This is not a universal OEM dialler menu item; the service always
passes outgoing calls through unchanged until the Exotel gateway adapter is
verified and implemented.

Backend scaffolding is present:
- `GET /api/calls/provider-status` reports readiness gates without exposing credentials.
- `POST /api/calls/start` validates Indian E.164 numbers, both-direction TTS
  coverage and explicit consent. It remains safety-blocked and places no call.
- `backend/app/exotel_client.py` implements the documented Legs API client
  operations for creating an independent PSTN leg, starting a bidirectional
  stream, and requesting hangup. It never logs or returns provider credentials
  or raw provider error bodies.
- `backend/app/telephony.py` stages a two-leg controller. Each participant is
  dialled separately; each answered leg receives its own authenticated WSS
  stream. The app translates each participant's speech and injects only the
  translated audio into the other participant's stream. The original PSTN legs
  are intentionally not joined into a conference bridge, which would leak
  untranslated speech.
- `POST /api/calls/exotel/events` is a feature-gated HTTPS ExoML callback
  adapter. It acknowledges events and schedules start-stream / cleanup actions
  in the background. It requires HTTP Basic credentials configured privately.
- There is a material documentation conflict that must be resolved with Exotel:
  the AgentStream Legs API guide says `leg_event_endpoint` is gRPC, while the
  general ExoML event-endpoint guide documents an HTTPS JSON callback. The
  callback adapter is therefore staged but disabled pending written account-
  specific confirmation. The same applies to the exact media content type.
- `backend/app/media_bridge.py` contains the media-relay prototype and
  provider-neutral PCM turn segmentation. The codec adapters support linear16
  PCM and G.711 mu-law at 8 kHz. Real AgentStream frame exchange, timing,
  barge-in, call lifecycle, and two-way PSTN behavior still need provider-backed
  integration tests. The WebSocket route refuses connections unless
  `EXOTEL_AGENTSTREAM_PROTOCOL_VERIFIED=true`.
- Exotel credentials, callback Basic credentials and media token are read only
  from backend environment variables. No secrets belong in the frontend or Git.
- Outbound calling remains deliberately blocked. No PSTN call can be placed
  by this build.

Keep the following values in `backend/.env` / Render secrets only:
`EXOTEL_API_KEY`, `EXOTEL_API_TOKEN`, `EXOTEL_ACCOUNT_SID`,
`EXOTEL_CALLER_ID`, `EXOTEL_STREAM_URL`, `EXOTEL_STREAM_CONTENT_TYPE`,
`EXOTEL_MEDIA_TOKEN`, `EXOTEL_LEG_EVENT_ENDPOINT_URL`,
`EXOTEL_EVENT_AUTH_USERNAME`, and `EXOTEL_EVENT_AUTH_PASSWORD`.
Keep `EXOTEL_AGENTSTREAM_PROTOCOL_VERIFIED=false`,
`EXOTEL_LEG_EVENT_ENDPOINT_VERIFIED=false`, and
`ENABLE_OUTBOUND_CALLS=false` until Exotel confirms the account-specific
control-plane and media protocol and a complete PSTN test passes. The Render
service also needs a durable call-session store, abuse/rate controls, explicit
recording/translation disclosure, and a tested cost ceiling before production.

## Hackathon demo

See [DEMO_RUNBOOK.md](DEMO_RUNBOOK.md) for startup steps, test utterances, and an accurate description of what the current prototype does and does not demonstrate. See [ANDROID_SETUP.md](ANDROID_SETUP.md) for Android build and installation instructions.

GitHub Actions runs backend API tests, a frontend production build, and an Android debug APK build on pushes and pull requests to `main`. The Android APK is uploaded as the `vaanisetu-android-debug` workflow artifact when the build succeeds.

## Planned milestones

1. Repository and application foundation.
2. Microphone capture and speech recognition.
3. Telugu ↔ Hindi translation and voice generation.
4. Two-participant browser conversation.
5. Streaming, noise, accent, mixed-language and latency testing.
6. Deployment and demo hardening.

## License

VaaniSetu's original code is licensed under the [MIT License](LICENSE). Third-party dependencies and services remain subject to their respective licenses and terms.

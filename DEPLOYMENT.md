## Deploy the API for Android testing

A Render Blueprint is included in `render.yaml`. To deploy:

1. Sign in to Render and choose **New → Blueprint**.
2. Connect `HemaChandrikaHari/vaanisetu` and select the `main` branch.
3. Review the `vaanisetu-api` service. Keep outbound calls disabled.
4. When prompted, enter the Sarvam API key as the secret value for `SARVAM_API_KEY`. Never commit it to GitHub or put it in the Android app.
5. Add `FIREBASE_SERVICE_ACCOUNT_JSON` as a private environment secret. Generate the service-account JSON in Firebase Console → Project settings → Service accounts. Never commit or share this key. Follow [FIREBASE_SETUP.md](FIREBASE_SETUP.md).
6. Deploy. Wait for the service health check to pass at `/health`.
7. Copy the service's HTTPS URL into VaaniSetu → Phone call → Backend URL on the Android app. The translation tab uses the same backend URL.

The free service is intended for hackathon testing and may sleep when idle, causing a cold start. Do not use a sleeping free instance for production calling. The Exotel PSTN bridge is still incomplete and outbound calls remain disabled; this deployment only makes the existing short-turn Sarvam translation API reachable from the phone.


### Refresh the hosted web app when frontend source changes

Render's service root is `backend`; the Python build installs dependencies and
FastAPI serves the checked-in `backend/web` directory. A frontend-only build
does not automatically update that directory. Before opening a release PR:

```bash
cd frontend
npm ci
npm run test
npm run build:render-web
npm run verify:render-web
```

Commit the generated `backend/web/index.html` and new hashed assets along with
the source changes. The sync script intentionally retains older hashed assets
so cached pages still load after a release. The verify step compares SHA-256
hashes of every fresh Vite output file and fails on stale or missing content.
No Render settings or paid services need changing.

### Release and rollback compatibility gate (translated rooms)

Keep the room client and API paired: the newer client requests 16 kHz WAV
and checks the existing 1 MiB peer-frame limit. Older APIs silently ignore
that option. Before publishing a new client, verify the matching backend
forwards the request and checks the returned WAV rate. A provider mismatch
returns a clear 502, with no extra synthesis retry or larger peer frame.
See [Sarvam sample-rate reference](https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/how-to/set-the-sample-rate).

Do not roll back to a pre-release checkout after distributing a new hashed
client. Its cached entry script can still fetch newer lazy assets, which
would disappear. Instead, before releasing, prepare and test a compatible
rollback commit that restores the previous application behavior while
retaining every hashed asset from both releases and retaining the new TTS
sample-rate capability. Verify both old and new asset manifests byte for
byte from that rollback target and run the backend tests there. A prepared source-only rollback candidate is
[`332147e9`](https://github.com/HemaChandrikaHari/vaanisetu/commit/332147e9e5b22e00b7db279134314e2c8fa410be),
which restores the prior index and keeps the 13 hashed assets present in
this candidate plus the sample-rate API. Its Git asset hashes match, but
it has not been built/deployed on Render. Keep the
current and rollback build artifacts identified by exact commits; do not
assume a historical free-tier artifact remains available indefinitely.

Release remains on hold until a fresh rollback rebuild has been verified on
Render free tier and a real, consented two-device translated-room test
confirms the new audio path. No paid capacity or test calls are authorized
by this document. If either gate cannot be verified, leave the current
production build unchanged.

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

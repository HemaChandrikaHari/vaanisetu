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

## Voice room TURN relay

Configure a publicly reachable coturn server with `use-auth-secret` and a
strong `static-auth-secret`. In the Render service, set
`ROOM_TURN_SHARED_SECRET` to that same secret and `ROOM_TURN_URLS` to the
comma-separated relay URLs. Include a TLS/TCP endpoint on port 443 if the
relay host supports it. Keep both settings out of the repository.

The room ticket endpoint returns signed, expiring ICE credentials to eligible
room participants. The frontend keeps STUN for direct connections and offers
the relay when one is configured. Test two verified accounts on separate
networks and verify the selected WebRTC candidate pair contains a relay
candidate before treating the relay as operational.

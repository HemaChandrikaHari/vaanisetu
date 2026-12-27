import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
import base64
import httpx

from fastapi.testclient import TestClient

from app.main import app
from app.firebase_auth import require_firebase_user


class VaaniSetuApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)
        app.dependency_overrides[require_firebase_user] = lambda: {"uid": "test-user"}

    @classmethod
    def tearDownClass(cls):
        app.dependency_overrides.pop(require_firebase_user, None)

    def test_health_does_not_expose_secrets(self):
        response = self.client.get("/health")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["status"], "ok")
        self.assertIn("sarvam_configured", body)
        self.assertNotIn("api_key", body)
        self.assertNotIn("api_token", body)

    def test_protected_api_rejects_missing_bearer_token(self):
        app.dependency_overrides.pop(require_firebase_user, None)
        try:
            response = self.client.post("/api/translation/translate", json={
                "text": "Hello", "source_language_code": "en-IN", "target_language_code": "hi-IN"
            })
            self.assertEqual(response.status_code, 401)
        finally:
            app.dependency_overrides[require_firebase_user] = lambda: {"uid": "test-user"}

    def test_language_registry_has_separate_tts_coverage(self):
        response = self.client.get("/api/languages")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(len(body["languages"]), 23)
        self.assertEqual(len(body["tts_languages"]), 11)
        self.assertIn({"code": "te-IN", "name": "Telugu"}, body["languages"])
        self.assertIn({"code": "hi-IN", "name": "Hindi"}, body["tts_languages"])

    def test_room_synthesis_requests_supported_sample_rate_without_changing_defaults(self):
        provider = AsyncMock(return_value=httpx.Response(200, json={
            "audios": [base64.b64encode(b"RIFFsynthetic").decode()]
        }))
        with patch("app.tts.settings", SimpleNamespace(app_mode="live", sarvam_api_key="test-only")), \
             patch("app.tts.post_sarvam", provider):
            common = {"text": "test speech", "language_code": "hi-IN"}
            response = self.client.post("/api/speech/synthesize", json={**common, "speech_sample_rate": 16000})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(provider.call_args.kwargs["json"]["speech_sample_rate"], 16000)
            self.assertEqual(response.headers["Content-Type"], "audio/wav")
            response = self.client.post("/api/speech/synthesize", json=common)
            self.assertEqual(response.status_code, 200)
            self.assertNotIn("speech_sample_rate", provider.call_args.kwargs["json"])
            response = self.client.post("/api/speech/synthesize", json={**common, "speech_sample_rate": 9999})
            self.assertEqual(response.status_code, 422)
            self.assertEqual(provider.call_count, 2)

    def test_call_requires_explicit_consent(self):
        response = self.client.post("/api/calls/start", json={
            "caller_number": "+919876543210",
            "recipient_number": "+919876543211",
            "source_language": "te-IN",
            "target_language": "hi-IN",
            "consent_confirmed": False,
        })
        self.assertEqual(response.status_code, 400)
        self.assertIn("agreed", response.json()["detail"])

    def test_call_rejects_invalid_indian_mobile_number(self):
        response = self.client.post("/api/calls/start", json={
            "caller_number": "9876543210",
            "recipient_number": "+919876543211",
            "source_language": "te-IN",
            "target_language": "hi-IN",
            "consent_confirmed": True,
        })
        self.assertEqual(response.status_code, 400)
        self.assertIn("+91", response.json()["detail"])

    def test_call_is_safely_blocked_until_media_bridge_is_ready(self):
        response = self.client.post("/api/calls/start", json={
            "caller_number": "+919876543210",
            "recipient_number": "+919876543211",
            "source_language": "te-IN",
            "target_language": "hi-IN",
            "consent_confirmed": True,
        })
        self.assertEqual(response.status_code, 503)
        self.assertIn("No call has been placed", response.json()["detail"])

    def test_provider_status_never_claims_call_readiness(self):
        response = self.client.get("/api/calls/provider-status")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertFalse(body["media_bridge_ready"])
        self.assertFalse(body["outbound_calls_enabled"])
        self.assertFalse(body["agentstream_protocol_verified"])


if __name__ == "__main__":
    unittest.main()

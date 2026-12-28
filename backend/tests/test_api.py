import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
import base64
import io
import wave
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
        def wav(rate):
            buffer = io.BytesIO()
            with wave.open(buffer, "wb") as writer:
                writer.setparams((1, 2, rate, 0, "NONE", "not compressed"))
                writer.writeframes(b"\x00\x00" * 8)
            return buffer.getvalue()

        expected = wav(16000)
        provider = AsyncMock(return_value=httpx.Response(200, json={
            "audios": [base64.b64encode(expected).decode()]
        }))
        with patch("app.tts.settings", SimpleNamespace(app_mode="live", sarvam_api_key="test-only")), \
             patch("app.tts.post_sarvam", provider):
            common = {"text": "test speech", "language_code": "hi-IN"}
            response = self.client.post("/api/speech/synthesize", json={**common, "speech_sample_rate": 16000})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(provider.call_args.kwargs["json"]["speech_sample_rate"], 16000)
            self.assertEqual(response.headers["Content-Type"], "audio/wav")
            self.assertEqual(response.content, expected)
            # The optional lower-rate contract must not silently accept the
            # legacy provider-default output or a malformed WAV header.
            for unexpected in (wav(22050), b"RIFFsynthetic", expected[:-1]):
                provider.return_value = httpx.Response(200, json={
                    "audios": [base64.b64encode(unexpected).decode()]
                })
                response = self.client.post("/api/speech/synthesize", json={**common, "speech_sample_rate": 16000})
                self.assertEqual(response.status_code, 502)
                self.assertIn("sample rate", response.json()["detail"])
            provider.return_value = httpx.Response(200, json={
                "audios": [base64.b64encode(wav(22050)).decode()]
            })
            response = self.client.post("/api/speech/synthesize", json=common)
            self.assertEqual(response.status_code, 200)
            self.assertNotIn("speech_sample_rate", provider.call_args.kwargs["json"])
            response = self.client.post("/api/speech/synthesize", json={**common, "speech_sample_rate": 9999})
            self.assertEqual(response.status_code, 422)
            self.assertEqual(provider.call_count, 5)

    def test_wav_sample_rate_handles_extra_chunks_and_malformed_boundaries(self):
        from app.tts import _wav_sample_rate
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as writer:
            writer.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
            writer.writeframes(b"\x00\x00" * 8)
        wav = buffer.getvalue()
        extra = b"JUNK" + (3).to_bytes(4, "little") + b"abc\x00"
        with_extra = wav[:4] + (len(wav) - 8 + len(extra)).to_bytes(4, "little") + wav[8:12] + extra + wav[12:]
        self.assertEqual(_wav_sample_rate(with_extra), 16000)
        self.assertIsNone(_wav_sample_rate(with_extra[:16] + (0xffffffff).to_bytes(4, "little") + with_extra[20:]))
        self.assertIsNone(_wav_sample_rate(b"RIFF" + (4).to_bytes(4, "little") + b"WAVE"))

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

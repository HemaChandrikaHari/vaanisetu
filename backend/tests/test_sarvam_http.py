import unittest
from types import SimpleNamespace
from unittest.mock import patch

import httpx

from app.sarvam_http import post_sarvam, sarvam_lifespan


class SarvamHttpTests(unittest.IsolatedAsyncioTestCase):
    async def test_lifespan_reuses_and_closes_provider_client(self):
        async def respond(request):
            self.assertEqual(request.extensions["timeout"]["connect"], 15.0)
            return httpx.Response(200)

        client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
        app = SimpleNamespace(state=SimpleNamespace())
        request = SimpleNamespace(app=app)
        with patch("app.sarvam_http.httpx.AsyncClient", return_value=client) as factory:
            async with sarvam_lifespan(app):
                with patch("app.sarvam_http.timing_enabled", True), self.assertLogs("uvicorn.error") as logs:
                    for stage in ("recognition", "translation", "synthesis"):
                        response = await post_sarvam(
                            request, stage, "https://example.test/",
                            headers={"api-subscription-key": "private"},
                            json={"text": "private"}, timeout=httpx.Timeout(45.0, connect=15.0),
                        )
                        self.assertEqual(response.status_code, 200)
                self.assertEqual(len(logs.output), 3)
                for line in logs.output:
                    self.assertRegex(line, r"stage=(recognition|translation|synthesis) elapsed_ms=\d+$")
                    self.assertNotIn("private", line)
        factory.assert_called_once_with()
        self.assertTrue(client.is_closed)

import hashlib
import re
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from app.main import app

WEB = Path(__file__).resolve().parents[1] / "web"


class WebBundleTests(unittest.TestCase):
    def test_hosted_index_and_hashed_assets_are_served_byte_exactly(self):
        # Render serves backend/web; verify the actual FastAPI entry point.
        # The legacy assets stay available for cached HTML from an older build.
        client = TestClient(app)
        expected_index = (WEB / "index.html").read_bytes()
        root = client.get("/")
        self.assertEqual(root.status_code, 200)
        self.assertIn("text/html", root.headers["content-type"])
        self.assertEqual(root.content, expected_index)
        references = re.findall(rb'(?:src|href)="(/assets/[^"]+)"', expected_index)
        self.assertTrue(any(ref.endswith(b".js") for ref in references))
        self.assertTrue(any(ref.endswith(b".css") for ref in references))
        for reference in references:
            self.assertTrue((WEB / reference.decode().lstrip("/")).is_file())
        for path in sorted((WEB / "assets").iterdir()):
            if not path.is_file():
                continue
            with self.subTest(asset=path.name):
                response = client.get("/assets/" + path.name)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(hashlib.sha256(response.content).digest(),
                                 hashlib.sha256(path.read_bytes()).digest())

import base64
import hmac
import time
import unittest
from unittest.mock import patch

from fastapi import Header
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.firebase_auth import require_firebase_user
from app.main import app


class ConversationTests(unittest.TestCase):
    def test_room_endpoints_require_a_bearer_token(self):
        with TestClient(app) as client:
            self.assertEqual(client.post("/api/conversation/rooms").status_code, 401)
            self.assertEqual(client.post("/api/conversation/rooms/ABCDEFGH/ticket").status_code, 401)

    def test_room_ticket_returns_expiring_turn_credentials(self):
        async def simulated_user():
            return {"uid": "host"}

        app.dependency_overrides[require_firebase_user] = simulated_user
        self.addCleanup(app.dependency_overrides.pop, require_firebase_user)
        with TestClient(app) as client:
            code = client.post("/api/conversation/rooms").json()["room_code"]
            config = {
                "ROOM_TURN_URLS": "turn:relay.example:3478, turns:relay.example:443?transport=tcp",
                "ROOM_TURN_SHARED_SECRET": "test-shared-secret",
            }
            with patch.dict("os.environ", config):
                response = client.post(f"/api/conversation/rooms/{code}/ticket")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers["Cache-Control"], "no-store")
            [server] = response.json()["ice_servers"]
            self.assertEqual(server["urls"], config["ROOM_TURN_URLS"].replace(" ", "").split(","))
            username = server["username"]
            self.assertGreater(int(username.split(":")[0]), time.time())
            self.assertEqual(
                base64.b64decode(server["credential"]),
                hmac.digest(b"test-shared-secret", username.encode(), "sha1"),
            )

    def test_two_participants_exchange_signals(self):
        async def simulated_user(x_test_user: str = Header()):
            return {"uid": x_test_user}

        app.dependency_overrides[require_firebase_user] = simulated_user
        self.addCleanup(app.dependency_overrides.pop, require_firebase_user)
        with TestClient(app) as client:
            response = client.post("/api/conversation/rooms", headers={"X-Test-User": "host"})
            self.assertEqual(response.status_code, 200)
            room = response.json()["room_code"]
            for user in ("host", "guest"):
                response = client.post(
                    f"/api/conversation/rooms/{room}/ticket",
                    headers={"X-Test-User": user},
                )
                self.assertEqual(response.status_code, 200)
                if user == "host":
                    host_ticket = response.json()["ticket"]
                else:
                    guest_ticket = response.json()["ticket"]

            path = f"/api/conversation/ws/{room}"
            duplicate_ticket = client.post(
                f"/api/conversation/rooms/{room}/ticket",
                headers={"X-Test-User": "host"},
            ).json()["ticket"]
            with client.websocket_connect(path) as host:
                host.send_json({"type": "auth", "ticket": host_ticket})
                self.assertEqual(host.receive_json()["role"], "A")
                with client.websocket_connect(path) as duplicate:
                    duplicate.send_json({"type": "auth", "ticket": duplicate_ticket})
                    with self.assertRaises(WebSocketDisconnect) as rejected:
                        duplicate.receive_json()
                    self.assertEqual(rejected.exception.code, 1008)
                with client.websocket_connect(path) as guest:
                    guest.send_json({"type": "auth", "ticket": guest_ticket})
                    self.assertEqual(guest.receive_json()["role"], "B")
                    self.assertEqual(host.receive_json(), {"type": "peer_joined"})
                    offer = {"type": "offer", "sdp": "v=0\r\n"}
                    answer = {"type": "answer", "sdp": "v=0\r\n"}
                    ice = {"candidate": "candidate:1", "sdpMid": "0", "sdpMLineIndex": 0}
                    host.send_json({"type": "heartbeat"})
                    for sender, recipient, kind, payload in (
                        (host, guest, "ice", ice),
                        (host, guest, "offer", offer),
                        (host, guest, "offer", offer),
                        (guest, host, "answer", answer),
                        (guest, host, "ice", ice),
                        (host, guest, "hangup", None),
                    ):
                        signal = {"type": kind, "payload": payload}
                        sender.send_json(signal)
                        self.assertEqual(recipient.receive_json(), signal)
                self.assertEqual(host.receive_json(), {"type": "peer_left"})

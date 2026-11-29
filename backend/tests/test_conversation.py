import unittest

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
                    for sender, recipient, kind in (
                        (host, guest, "offer"),
                        (guest, host, "answer"),
                        (guest, host, "ice"),
                        (host, guest, "hangup"),
                    ):
                        signal = {"type": kind, "payload": {"fixture": kind}}
                        sender.send_json(signal)
                        self.assertEqual(recipient.receive_json(), signal)
                self.assertEqual(host.receive_json(), {"type": "peer_left"})

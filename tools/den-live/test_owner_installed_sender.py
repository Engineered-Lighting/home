"""In-process owner UI command -> HA service -> physical readback, with a synthetic receiver."""
import io
import json
import tempfile
import unittest
import uuid
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import installed_control_source as source
from preview import Preview
from scene_preferences import key
from stream import BASE, PeopleStream


class Receiver:
    def __init__(self, entities, now):
        self.now = now
        self.calls = []
        self.actual = {e: dict(on=True, brightness=75, kelvin=3300) for e in entities}
        self.pins = {e: "fake-hardware-" + e for e in entities}
        self.observed = dict(self.pins)
        self.occupancy = "off"
        self.manual = True
        self.revision = 1
        self.held = {}
        self.pending = []
        self.age = 0
        self.partial = False

    def status(self, path):
        assert path == source.STATUS
        return dict(state="automatic", last_updated=datetime.fromtimestamp(self.now-self.age, timezone.utc).isoformat(),
                    attributes=dict(installed_control_v1=bool(self.pins), installed_manual_without_presence_v1=self.manual,
                        installed_control_identities=self.pins, occupancy=self.occupancy, holds=self.held,
                        paddle_pending_fixtures=self.pending, provisional_fixtures=[], pending_fixtures=[],
                        coordinator=dict(epoch="epoch", visit_id="visit", control_revision=self.revision, sample_mono=130.5),
                        calm_observations=dict(hue_identities=self.observed, lights=self.actual,
                                               limits={e: [2200, 6500] for e in self.actual})))

    def call(self, domain, service, data, *, response):
        assert domain == "den_lighting" and service == "adjust_installed" and response
        assert data["identities"] and all(self.pins[e] == i for e, i in data["identities"].items())
        self.calls.append(data)
        self.revision += 1
        reply = {}
        for number, (entity, identity) in enumerate(data["identities"].items()):
            if self.partial and number:
                reply[entity] = {"identity": identity, "status": "unconfirmed"}
                continue
            before = dict(self.actual[entity])
            if data["channel"] == "kelvin":
                self.actual[entity]["kelvin"] = 1_000_000 // round(1_000_000 / data["value"])
            elif data["channel"] == "power":
                self.actual[entity]["on"] = data["value"]
            else:
                self.actual[entity]["brightness"] = min(254, round(data["value"] * 255 / 100))
            reply[entity] = dict(identity=identity, status="confirmed", before=before, actual=dict(self.actual[entity]))
        return dict(request_id=data["request_id"], epoch=data["epoch"], visit_id=data["visit_id"],
                    control_revision=self.revision, status="partial" if self.partial else "confirmed",
                    reason="physical_readback", bulbs=reply)


class OwnerRouteTests(unittest.TestCase):
    def setUp(self):
        import time
        self.now = time.time()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.folder = Path(self.tmp.name)
        self.gateway_key = "a" * 64
        (self.folder / "den-sofa-gateway-key.txt").write_text(self.gateway_key, encoding="ascii")
        (self.folder / "installed-owner-token.txt").write_text("mock-owner-" * 4, encoding="ascii")
        self.geometry = json.loads((Path(__file__).resolve().parents[2]
            / "docs/contracts/den/fixtures/lighting-brain-geometry-synthetic.json").read_bytes())
        self.receiver = Receiver(sorted(source.LIGHTS), self.now)
        self.rows = {s: dict(entity=e, identity=self.receiver.pins[e], verified=True)
                     for s, e in zip(source.SOCKETS.values(), sorted(source.LIGHTS))}
        self.map = dict(schema="den-hue-sockets-1", confirmation="owner_observed", rows=self.rows,
                        geometry=key([self.geometry[k] for k in ("equipment_ref","binding","fixtures","zones")]))
        self.save_map()
        caps = []
        def client(url, token, **unused):
            caps.append(token)
            return SimpleNamespace(_request=self.receiver.status) if token=="mock-automation" else SimpleNamespace(call=self.receiver.call)
        self.fixed = {"ha_url":"https://fake.invalid", "token":"mock-automation"}
        with patch.object(source, "HaClient", side_effect=client):
            secret, self.control = source.configure(self.geometry, self.folder, self.fixed, self.folder)
        self.assertEqual(caps, ["mock-automation", "mock-owner-" * 4])
        self.assertEqual(secret, self.gateway_key)
        self.routes = Preview.routes(SimpleNamespace(installed_control=self.control,
            **{name:None for name in ("state","switch","stop","resume","configure","bulbs","manual_change","manual_resume","learned_clear")}))
        self.get = self.routes["GET", "/coordinator/installed-control"]
        self.post = self.routes["POST", "/coordinator/installed-control"]
        self.socket = next(iter(self.rows))
        self.entity = self.rows[self.socket]["entity"]

    def save_map(self):
        (self.folder / "hue-socket-bindings.json").write_text(json.dumps(self.map), encoding="utf-8")

    def packet(self, target=None, channel="kelvin", value=2700):
        state = self.get()[1]
        return dict(action="apply", target=target or self.socket, event_id=str(uuid.uuid4()), channel=channel, value=value,
                    **{k:state[k] for k in ("epoch","visit_id","control_revision","mapping_revision")})

    def test_empty_and_unknown_confirm_per_socket_and_retry_once(self):
        for occupancy, value in (("off", 2700), ("unknown", 3100)):
            self.receiver.occupancy = occupancy
            packet = self.packet(value=value)
            status, reply = self.post(packet)
            self.assertEqual((status,reply["status"]), (200,"confirmed"))
            self.assertEqual(reply["receipts"][0]["socket"],self.socket)
            self.assertIsNone(reply["lesson"])
            self.assertEqual(self.post(packet)[1], reply)
        self.assertEqual(len(self.receiver.calls), 2)
        self.assertNotIn(("POST", "/coordinator/virtual/installed-control"), self.routes)

    def test_occupied_save_corrected_activity_and_undo(self):
        self.receiver.occupancy = "on"
        packet = self.packet()
        status, reply = self.post(packet)
        self.assertEqual((status, reply["lesson"]["scopes"]),(200,["household"]))
        saved = self.post(dict(action="remember",event_id=packet["event_id"],scope="household",activity="reading"))
        self.assertEqual(saved[0], 200, saved)
        pref = self.get()[1]["preferences"][0]
        self.assertEqual((pref["activity"], pref["levels"][self.socket]["kelvin"]),("reading", 1_000_000 // round(1_000_000/2700)))
        self.assertEqual(self.post(dict(action="undo",preference_id=saved[1]["preference_id"]))[0], 200)
        self.assertEqual(self.get()[1]["preferences"], [])
        self.assertEqual(len(self.receiver.calls),1)

    def test_group_requires_all_verified_and_partial_stays_partial(self):
        self.receiver.partial = True
        status, reply = self.post(self.packet("area:all", "power", False))
        self.assertEqual((status,reply["status"],len(reply["receipts"])), (200,"partial",4))
        self.assertEqual(len(self.receiver.calls[0]["identities"]),4)
        self.assertIsNone(reply["lesson"])
        self.rows[self.socket]["verified"] = False
        self.save_map()
        self.assertEqual(self.post(self.packet("area:all","power",True))[0],409)
        self.assertEqual(len(self.receiver.calls),1)

    def test_missing_operator_pin_held_pending_and_stale_never_dispatch(self):
        packet = self.packet()
        self.receiver.pins.pop(self.entity)
        target = next(item for item in self.get()[1]["targets"] if item["id"] == self.socket)
        self.assertEqual((target["verified"], target["reason"]),(True,"receiver_operator_approval_required"))
        self.assertEqual(self.post(packet)[0],409)
        self.receiver.pins[self.entity] = self.receiver.observed[self.entity]
        self.receiver.actual[self.entity]["on"]=False
        self.receiver.held[self.entity]=True
        self.assertEqual(self.post(self.packet(channel="power",value=True))[1]["error"],"manual_off")
        self.receiver.held.clear()
        self.receiver.pending.append(self.entity)
        self.assertEqual(self.post(self.packet(channel="power",value=True))[0],409)
        self.receiver.pending.clear()
        self.receiver.age=300
        self.assertEqual(self.post(self.packet(channel="power",value=True))[0],409)
        self.assertFalse(self.receiver.calls)

    def test_stale_receiver_get_and_recovery_report_only_current_observations(self):
        before = self.get()[1]
        self.receiver.age = 6
        status, stale = self.get()
        self.assertEqual((status, stale["available"], stale["reason"]), (200, False, "fresh_receiver_required"))
        for field in ("mapping_revision", "visit_id", "epoch", "control_revision"):
            self.assertEqual(stale[field], before[field])
        sockets = [row for row in stale["targets"] if row["id"] in self.rows]
        self.assertEqual(len(sockets), 4)
        for row in sockets:
            self.assertEqual((row["available"], row["verified"], row["reason"], row["channels"]),
                             (False, False, "verified_readbacks_required", []))
            self.assertTrue(all(row[field] is None for field in ("on", "brightness_pct", "kelvin", "min_kelvin", "max_kelvin")))

        # Independent changes while the receiver was silent must come back through a GET.
        self.receiver.actual[self.entity].update(brightness=143, kelvin=4100)
        self.receiver.age = 0
        status, fresh = self.get()
        self.assertEqual((status, fresh["available"], fresh["reason"]), (200, True, None))
        recovered = next(row for row in fresh["targets"] if row["id"] == self.socket)
        self.assertEqual((recovered["on"], recovered["brightness_pct"], recovered["kelvin"]), (True, 56, 4100))
        self.receiver.pins.clear()
        self.assertEqual(self.get()[1]["reason"], "owner_control_unconfigured")
        self.assertEqual(self.receiver.calls, [])

    def test_old_receiver_and_unwitnessed_hardware_fail_closed(self):
        self.receiver.manual = False
        self.assertEqual(self.post(self.packet())[0],409)
        self.receiver.occupancy="on"
        self.receiver.observed[self.entity] = "replaced"
        self.assertEqual(self.post(self.packet())[0],409)
        self.map["geometry"]="different"
        self.save_map()
        self.assertEqual(self.post(self.packet())[0],409)
        self.assertFalse(self.receiver.calls)

    def test_automation_credential_alone_and_other_site_never_enable_manual_dispatch(self):
        (self.folder / "installed-owner-token.txt").write_text(self.fixed["token"], encoding="ascii")
        with patch.object(source, "HaClient", side_effect=AssertionError("must not create a writer")):
            self.assertIsNone(source.configure(self.geometry, self.folder, self.fixed, self.folder))
        with self.assertRaises(ValueError):
            source.OwnerInputs(dict(self.geometry, home="echo"), self.folder, lambda: None)
        other = SimpleNamespace(**{name: None for name in
            ("state", "switch", "stop", "resume", "configure", "bulbs", "manual_change", "manual_resume", "learned_clear")})
        self.assertNotIn(("POST", "/coordinator/installed-control"), Preview.routes(other))

    def test_stream_binds_key_before_dispatch_without_network(self):
        # Simulate the application server's request handler against in-memory streams.
        class FakeServer:
            def __init__(self, address, handler):
                self.server_address = address
                self.handler = handler
            def serve_forever(self):
                raise AssertionError("no server should run")
        # The real PeopleStream subclasses ThreadingHTTPServer inside its initializer.
        with patch("stream.ThreadingHTTPServer", FakeServer):
            public = PeopleStream(port=8111)
        public.installed_gateway_key = self.gateway_key
        public.routes.update(self.routes)
        path = BASE + "den/coordinator/installed-control"
        handler = public.server.handler
        def request(method, headers, body=b""):
            packet = (f"{method} {path} HTTP/1.0\r\nHost: 127.0.0.1:8111\r\n{headers}\r\n\r\n".encode() + body)
            class Socket:
                def __init__(self):
                    self.output = io.BytesIO()
                def makefile(self, *args):
                    return io.BytesIO(packet)
                def sendall(self, data):
                    self.output.write(data)
            socket = Socket()
            handler(socket, ("127.0.0.1", 5555), public.server)
            return socket.output.getvalue().split(b"\r\n", 1)[0]
        self.assertIn(b"403", request("GET", "x-home-sofa-key: wrong"))
        headers = f"x-home-sofa-key: {self.gateway_key}"
        self.assertIn(b"200", request("GET",headers))
        body=json.dumps(self.packet()).encode()
        self.assertIn(b"403",request("POST","x-home-sofa-key: wrong",body))
        self.assertIn(b"200",request("POST",headers+f"\r\nContent-Type: application/json\r\nContent-Length: {len(body)}",body))
        self.assertEqual(len(self.receiver.calls),1)


if __name__ == "__main__":
    unittest.main()

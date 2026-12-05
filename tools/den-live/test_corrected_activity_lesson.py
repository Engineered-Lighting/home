"""Owner Save and Undo through the installed-control endpoint, using a synthetic receiver."""
import copy
import json
import tempfile
import unittest
import uuid
from datetime import datetime, timezone
from pathlib import Path

from installed_control import InstalledControl
from installed_control_source import OwnerInputs, Store
from scene_preferences import key


class CorrectedActivityLessonTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = Store(folder.name)
        self.now = 1000
        self.writes = []
        self.bulb = dict(socket="socket-03", entity="light.fake", identity="fake-id",
                         installation=key("fake-id"), verified=True, near=["sofa"], pending=False,
                         state=dict(on=True, brightness=80, kelvin=3000),
                         capabilities=dict(brightness=True, min_kelvin=2200, max_kelvin=6500))
        self.snap = dict(receiver_visit="raw-visit", visit_id="occupied-visit", epoch="epoch", control_revision=1,
                         mapping_revision="map", fresh=True, occupancy="on", installed_control_v1=True,
                         installed_manual_without_presence_v1=True, pins={"light.fake": "fake-id"},
                         occupants=[dict(zone="sofa", position_basis="measured", activity="resting",
                                         episode=["run", "camera", "track", 2])], fixtures=[self.bulb])
        self.control = self.reopen()

    def reopen(self):
        return InstalledControl(lambda: copy.deepcopy(self.snap), self.store, self.write, wall=lambda: self.now)

    def write(self, request):
        self.writes.append(request.copy())
        channel, value = request["channel"], request["value"]
        entity, identity = next(iter(request["identities"].items()))
        bulb = next(row for row in self.snap["fixtures"] if row["entity"] == entity)
        before = bulb["state"].copy()
        after = before.copy()
        if channel == "kelvin":
            after[channel] = 1_000_000 // round(1_000_000 / value)
        elif channel == "brightness":
            after[channel] = min(254, round(value * 255 / 100))
        else:
            after["on"] = value
        bulb["state"] = after
        self.snap["control_revision"] += 1
        return dict(request_id=request["request_id"], epoch=request["epoch"], visit_id=request["visit_id"],
                    control_revision=self.snap["control_revision"], status="confirmed",
                    bulbs={entity: dict(status="confirmed", identity=identity, before=before, actual=after)})

    def adjust(self, channel, value, socket=None):
        state = self.control.get()[1]
        event = str(uuid.uuid4())
        status, reply = self.control.post(dict(
            action="apply", target=socket or self.bulb["socket"], channel=channel, value=value, event_id=event,
            **{name: state[name] for name in ("epoch", "visit_id", "control_revision", "mapping_revision")}))
        self.assertEqual((status, reply.get("status")), (200, "confirmed"), reply)
        return event, reply["lesson"]

    def save(self, event, activity=None, scope="household", **extra):
        request = dict(action="remember", event_id=event, scope=scope, **extra)
        if activity is not None:
            request["activity"] = activity
        return self.control.post(request)

    def undo(self, pref):
        return self.control.post(dict(action="undo", preference_id=pref))

    def test_correct_then_save_uses_receiver_level_and_undo_leaves_other_lesson_and_bulb(self):
        event, offer = self.adjust("kelvin", 2700)
        self.assertEqual(offer["activity"], "resting")
        self.snap["owner_sofa_report"] = dict(activity="reading", episode="owner-correction")
        self.assertEqual(self.save(event)[0], 409)  # The old guess cannot teach after correction.
        status, saved = self.save(event, "reading")
        self.assertEqual(status, 200, saved)
        first_id = saved["preference_id"]
        self.assertEqual(self.save(event, "reading"), (200, saved))
        self.assertEqual(self.save(event, "resting")[0], 409)
        warm = self.control.get()[1]["preferences"][0]
        self.assertEqual((warm["activity"], warm["axis"]), ("reading", "warmth"))
        self.assertEqual(set(warm["levels"][self.bulb["socket"]]), {"on", "kelvin"})
        self.assertEqual(warm["levels"][self.bulb["socket"]]["kelvin"], self.bulb["state"]["kelvin"])
        self.assertEqual(warm["installations"], {self.bulb["socket"]: key("fake-id")})

        event, _ = self.adjust("brightness", 72)
        status, other = self.save(event, "working")
        self.assertEqual(status, 200, other)
        self.control = self.reopen()
        last_state = self.bulb["state"].copy()
        self.assertEqual(self.undo(first_id), (200, {"status": "removed"}))
        self.assertEqual(self.undo(first_id)[0], 200)
        self.assertEqual(len(self.writes), 2)
        self.assertEqual(self.bulb["state"], last_state)
        remaining, = self.control.get()[1]["preferences"]
        self.assertEqual((remaining["id"], remaining["activity"], remaining["axis"]),
                         (other["preference_id"], "computer_work", "brightness"))
        self.assertEqual(set(remaining["levels"][self.bulb["socket"]]), {"on", "brightness"})
        self.assertEqual(remaining["levels"][self.bulb["socket"]]["brightness"], last_state["brightness"])

    def test_without_inferred_activity_owner_can_name_task_but_cannot_claim_a_person(self):
        self.snap["occupants"] = []
        event, offer = self.adjust("brightness", 60)
        self.assertIsNone(offer["activity"])
        self.assertEqual(offer["scopes"], ["household"])
        self.assertEqual(self.save(event)[0], 409)
        self.assertEqual(self.save(event, "resting", scope="owner")[0], 409)
        self.assertEqual(self.save(event, "resting")[0], 200)
        self.assertEqual(self.control.get()[1]["preferences"][0]["activity"], "resting")

    def test_corrected_activity_with_real_socket_map_and_receiver_status_adapter(self):
        entity, identity = "light.den_front_left", "synthetic-zha-id"
        registry = {entity: identity}
        levels = {entity: dict(on=True, brightness=80, kelvin=3000)}
        coordinator = dict(sample_mono=self.now, epoch="epoch", visit_id="visit", control_revision=1)
        attrs = dict(coordinator=coordinator, occupancy="on", installed_control_v1=True,
                     installed_control_identities=registry, holds=[], pending_fixtures=[], provisional_fixtures=[],
                     paddle_pending_fixtures=[], calm_observations=dict(hue_identities=registry,
                                                                        lights=levels, limits={entity: [2200, 6500]}))
        status_packet = dict(state="on", last_updated=datetime.fromtimestamp(self.now, timezone.utc).isoformat(),
                             attributes=attrs)
        geometry = json.loads((Path(__file__).resolve().parents[2] /
                               "docs/contracts/den/fixtures/lighting-brain-geometry-synthetic.json").read_bytes())
        source = OwnerInputs(geometry, self.store.path.parent, lambda: status_packet, clock=lambda: self.now)
        socket = next(socket for socket, areas in source.near.items() if areas == ["sofa"])
        source.file.write_text(json.dumps(dict(schema="den-hue-sockets-1", geometry=source.geometry,
                                               confirmation="owner_observed", rows={
                                                   socket: dict(entity=entity, identity=identity, verified=True)})),
                               encoding="utf-8")

        def receiver(request):
            self.writes.append(request.copy())
            self.assertEqual(request["identities"], registry)
            before = levels[entity].copy()
            levels[entity]["kelvin"] = 1_000_000 // round(1_000_000 / request["value"])
            coordinator["control_revision"] += 1
            return dict(request_id=request["request_id"], epoch="epoch", visit_id="visit",
                        control_revision=coordinator["control_revision"], status="confirmed",
                        bulbs={entity: dict(status="confirmed", identity=identity, before=before,
                                            actual=levels[entity].copy())})

        self.control = InstalledControl(source, self.store, receiver, wall=lambda: self.now)
        self.bulb["socket"] = socket
        self.assertEqual(source()["occupants"], [])
        event, offer = self.adjust("kelvin", 2700)
        self.assertIsNone(offer["activity"])
        self.assertEqual(self.save(event)[0], 409)
        status, saved = self.save(event, "reading")
        self.assertEqual(status, 200, saved)
        pref, = self.control.get()[1]["preferences"]
        self.assertEqual((pref["activity"], pref["levels"][socket]["kelvin"]), ("reading", levels[entity]["kelvin"]))
        self.assertEqual(self.undo(saved["preference_id"])[0], 200)
        self.assertEqual(levels[entity]["kelvin"], 2702)
        self.assertEqual(len(self.writes), 1)

    def test_rejects_unsupported_inputs_and_power_even_for_confirmed_receipt(self):
        event, _ = self.adjust("brightness", 60)
        for activity in ("aim", "spot", "ring", "unrecognized"):
            self.assertEqual(self.save(event, activity)[0], 400)
        self.assertEqual(self.save(event, "reading", kelvin=4500)[0], 400)
        self.assertEqual(self.save(str(uuid.uuid4()), "reading")[0], 409)
        power, offer = self.adjust("power", False)
        self.assertIsNone(offer)
        self.assertEqual(self.save(power, "reading")[0], 409)
        self.assertEqual(self.control.get()[1]["preferences"], [])

    def test_explicit_activity_cannot_override_stale_data_changed_bulb_or_person(self):
        event, _ = self.adjust("brightness", 60)
        old = copy.deepcopy(self.snap)
        for field, value in (("epoch", "new"), ("visit_id", None), ("receiver_visit", "other"),
                             ("control_revision", 99), ("fresh", False), ("mapping_revision", "changed"),
                             ("pins", {}), ("occupants", [dict(zone="sofa", episode=["new"],
                                                               position_basis="measured", activity="reading")])):
            with self.subTest(field=field):
                self.snap[field] = value
                self.assertEqual(self.save(event, "reading")[0], 409)
                self.snap[field] = old[field]
        self.bulb["state"]["brightness"] = 20
        self.assertEqual(self.save(event, "reading")[0], 409)
        self.bulb["state"] = old["fixtures"][0]["state"]
        self.now += 121
        self.assertEqual(self.save(event, "reading")[0], 409)
        self.assertEqual(self.control.get()[1]["preferences"], [])
        self.assertEqual(len(self.writes), 1)

    def test_preexisting_request_and_withdrawing_older_same_axis_receipt(self):
        first, _ = self.adjust("brightness", 60)
        status, old = self.save(first)
        self.assertEqual(status, 200)
        newer, _ = self.adjust("brightness", 70)
        status, kept = self.save(newer)
        self.assertEqual(status, 200)
        self.assertEqual(self.undo(old["preference_id"])[0], 200)
        self.assertEqual(self.save(first)[0], 409)
        self.assertEqual([x["id"] for x in self.control.get()[1]["preferences"]], [kept["preference_id"]])
        self.assertEqual(len(self.writes), 2)

    def test_same_activity_and_channel_remain_independent_for_two_sockets(self):
        second = dict(copy.deepcopy(self.bulb), socket="socket-04", entity="light.other",
                      identity="other-id", installation=key("other-id"))
        self.snap["fixtures"].append(second)
        self.snap["pins"][second["entity"]] = second["identity"]
        a, _ = self.adjust("brightness", 60)
        _, first = self.save(a, "reading")
        b, _ = self.adjust("brightness", 35, second["socket"])
        _, other = self.save(b, "reading")
        saved = self.control.get()[1]["preferences"]
        self.assertEqual({item["id"] for item in saved}, {first["preference_id"], other["preference_id"]})
        self.assertEqual(self.undo(first["preference_id"])[0], 200)
        [kept] = self.control.get()[1]["preferences"]
        self.assertEqual(kept["levels"], {second["socket"]: {"on": True, "brightness": 89}})
        self.assertEqual(len(self.writes), 2)

    def test_corrections_cannot_be_counted_as_a_trend_for_the_wrong_activity(self):
        for index, brightness in enumerate((50, 60, 70)):
            self.snap["receiver_visit"] = self.snap["visit_id"] = "visit-" + str(index)
            event, _ = self.adjust("brightness", brightness)
            self.assertEqual(self.save(event, "reading")[0], 200)
        self.assertEqual([lesson["activity"] for lesson in self.control.get()[1]["preferences"]], ["reading"])

    def test_legacy_lesson_with_both_readback_fields_replays_without_reteaching(self):
        event, _ = self.adjust("brightness", 60)
        status, saved = self.save(event)
        self.assertEqual(status, 200)
        with self.store.db() as db:
            row = db.execute("SELECT data FROM scene_lessons WHERE id=?", (saved["preference_id"],)).fetchone()
            legacy = json.loads(row[0])
            legacy["levels"][self.bulb["socket"]]["kelvin"] = 3000
            db.execute("UPDATE scene_lessons SET data=? WHERE id=?", (json.dumps(legacy), saved["preference_id"]))
        self.control = self.reopen()
        self.assertEqual(self.save(event), (200, saved))
        [current] = self.control.get()[1]["preferences"]
        self.assertNotIn("kelvin", current["levels"][self.bulb["socket"]])
        self.assertEqual(self.undo(saved["preference_id"])[0], 200)


if __name__ == "__main__":
    unittest.main()

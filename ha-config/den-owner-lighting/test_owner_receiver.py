"""Exercise the shipped manual service handler with in-memory HA auth, bulbs and holds."""
import asyncio
from dataclasses import dataclass
import importlib
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

HERE = Path(__file__).resolve().parent
LIGHT = "light.den_front_left"
SECOND_LIGHT = "light.den_rear_right"
BINDING = {LIGHT: "test-ieee-1"}
OWNER = "mock-household-writer"


@dataclass(frozen=True)
class Scene:
    on: bool
    brightness: int | None = None
    kelvin: int | None = None


def load_service_modules():
    # The service methods and their shared receiver fence are production code. Only their
    # external HA, schema-declaration and hardware dependencies are replaced for this suite.
    package = ModuleType("test_den_owner_receiver")
    package.__path__ = [str(HERE / "receiver")]
    package.advertised_kelvin_limits = lambda state: (2000, 6500)
    policy = ModuleType(package.__name__ + ".policy")
    policy.Scene, policy.LIGHTS = Scene, tuple(BINDING)
    declarations = Mock()
    declarations.Required.side_effect = lambda name: name
    host = {
        package.__name__: package, policy.__name__: policy,
        package.__name__ + ".readback": SimpleNamespace(zha_endpoint=Mock()),
        package.__name__ + ".color_paddle": ModuleType("color_paddle"),
        "voluptuous": declarations,
        "homeassistant.exceptions": SimpleNamespace(HomeAssistantError=RuntimeError),
        "homeassistant.auth.permissions.const": SimpleNamespace(POLICY_CONTROL="control"),
        "homeassistant.components.light": SimpleNamespace(brightness_supported=lambda modes: "color_temp" in modes),
    }
    with patch.dict(sys.modules, host):
        shared = importlib.import_module(package.__name__ + ".sofa_brightness")
        installed = importlib.import_module(package.__name__ + ".installed_control")
    return package, shared, installed


PACKAGE, SHARED, INSTALLED = load_service_modules()


class ReceiverTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.now = 100.
        self.policy = SimpleNamespace(primary_presence=True, enabled=True, occupancy="off", authority_epoch="epoch",
                                      visit_id="current-visit", control_revision=4, holds={}, manual=self.record_hold,
                                      dump=lambda: {})
        self.allowed = Mock(return_value=True)
        self.user = SimpleNamespace(is_active=True, system_generated=False,
                                    permissions=SimpleNamespace(check_entity=self.allowed))
        self.registry = dict(BINDING)
        self.light = SimpleNamespace(state="on", attributes={"supported_color_modes": ["color_temp"]})
        self.host = SimpleNamespace(
            states={LIGHT: self.light}, auth=SimpleNamespace(async_get_user=AsyncMock(return_value=self.user)),
            async_create_task=asyncio.create_task,
        )
        self.runtime = SimpleNamespace(
            hass=self.host, policy=self.policy, clock=lambda: self.now, plan_clock=lambda: self.now,
            _stopping=False, owner_clear=Mock(return_value=True), manual_control_busy=False, _paddle_owner={},
            _readback={}, _pending_corrections={}, _provisional={}, _paddle_lock=asyncio.Lock(), _external={},
            _persist_holds=AsyncMock(), wake=Mock(),
            _bindings_match=lambda expected: all(self.registry.get(e) == pin for e, pin in expected.items()),
        )
        self.handler = INSTALLED.InstalledControl(self.runtime, {"user_ids": [OWNER], "identities": dict(BINDING)})
        self.actual = Scene(True, 125, 3000)
        self.handler.sample = AsyncMock(side_effect=self.sample)
        self.handler.write = AsyncMock(side_effect=self.write)
        self.ctx = SimpleNamespace(user_id=OWNER, parent_id=None, id="owner-action")

    def record_hold(self, entity, scene, _now, **_options):
        self.policy.control_revision += 1
        self.policy.holds[entity] = SimpleNamespace(scene=scene)

    def sample(self, _entity):
        return SHARED.Sample(self.actual, ("color_temp", self.actual.kelvin or 3000), 125)

    def write(self, entity, pins, channel, value):
        self.assertEqual(self.registry[entity], pins[entity])
        if channel == "brightness":
            self.actual = Scene(True, min(254, round(value / 100 * 255)), self.actual.kelvin)
        elif channel == "kelvin":
            self.actual = Scene(True, self.actual.brightness, 1_000_000 // round(1_000_000 / value))
        else:
            self.actual = Scene(True, 125, 3000) if value else Scene(False)

    def packet(self, **overrides):
        return dict(request_id="gesture", epoch=self.policy.authority_epoch, visit_id=self.policy.visit_id,
                    control_revision=self.policy.control_revision, expires_at=self.now + 40,
                    identities=dict(BINDING), channel="brightness", value=50) | overrides

    async def invoke(self, packet=None):
        # The unmodified upstream service registers precisely this bound method for adjust_installed.
        return await self.handler.call(SimpleNamespace(data=packet or self.packet(), context=self.ctx))

    def cluster(self, move):
        cluster = SimpleNamespace(move_to_level=AsyncMock(side_effect=move), move_to_level_with_on_off=AsyncMock())
        device = SimpleNamespace(async_get_cluster=Mock(return_value=cluster))
        return cluster, device

    def second_light(self, initial):
        self.registry[SECOND_LIGHT] = self.handler.config["identities"][SECOND_LIGHT] = "test-ieee-2"
        self.host.states[SECOND_LIGHT] = SimpleNamespace(state="on" if initial.on else "off", attributes=self.light.attributes)

    async def test_empty_and_unknown_room_support_measured_manual_channels(self):
        for occupancy in ("off", "unknown"):
            for channel, value in (("brightness", 50), ("kelvin", 2700), ("power", False)):
                with self.subTest(occupancy=occupancy, channel=channel):
                    self.setUp()
                    self.policy.occupancy = occupancy
                    with patch.dict(sys.modules, {PACKAGE.__name__: PACKAGE}):
                        receipt = await self.invoke(self.packet(channel=channel, value=value))
                    self.assertEqual((receipt["status"], receipt["reason"]), ("confirmed", "physical_readback"))
                    self.assertEqual(self.handler.write.await_count, 1)
                    self.assertEqual(self.handler.sample.await_count, 2)
                    self.assertEqual(receipt["bulbs"][LIGHT]["actual"]["brightness"], self.actual.brightness)
                    self.assertEqual(self.policy.occupancy, occupancy)
                    self.allowed.assert_called_once_with(LIGHT, "control")

    async def test_owner_and_mapping_failures_do_not_dispatch(self):
        cases = (
            ("unknown user", lambda: setattr(self.ctx, "user_id", "scheduler")),
            ("inherited context", lambda: setattr(self.ctx, "parent_id", "automation")),
            ("inactive account", lambda: setattr(self.user, "is_active", False)),
            ("system account", lambda: setattr(self.user, "system_generated", True)),
            ("missing permission", lambda: setattr(self.allowed, "return_value", False)),
            ("unconfigured", lambda: self.handler.config.clear()),
            ("replaced bulb", lambda: self.registry.update({LIGHT: "new-hardware"})),
            ("controller off", lambda: setattr(self.policy, "enabled", False)),
            ("receiver stopping", lambda: setattr(self.runtime, "_stopping", True)),
            ("missing configured presence integration", lambda: setattr(self.policy, "primary_presence", False)),
            ("incumbent ownership", lambda: setattr(self.runtime.owner_clear, "return_value", False)),
            ("paddle", lambda: self.runtime._paddle_owner.update({LIGHT: "in-flight"})),
            ("readback", lambda: self.runtime._readback.update({LIGHT: "in-flight"})),
            ("wall off", lambda: self.record_hold(LIGHT, Scene(False), self.now)),
            ("stale epoch", lambda: setattr(self.policy, "authority_epoch", "new-epoch")),
            ("stale visit", lambda: setattr(self.policy, "visit_id", "new-visit")),
            ("stale revision", lambda: setattr(self.policy, "control_revision", 10)),
            ("expired", lambda: setattr(self, "now", self.now + 60)),
        )
        for label, change in cases:
            with self.subTest(label=label):
                self.setUp()
                packet = self.packet()
                change()
                if label == "wall off":
                    packet = self.packet()
                self.assertEqual((await self.invoke(packet))["status"], "rejected")
                self.handler.write.assert_not_awaited()

    async def test_hardware_change_between_read_and_write_is_fenced(self):
        async def swap(_entity):
            self.registry[LIGHT] = "replacement"
            return self.sample(LIGHT)

        self.handler.sample.side_effect = swap
        self.assertEqual((await self.invoke())["status"], "superseded")
        self.handler.write.assert_not_awaited()

    async def test_readback_failure_and_replay(self):
        self.handler.write.side_effect = None  # transport accepted the write, fake bulb did not change
        packet = self.packet()
        receipt = await self.invoke(packet)
        self.assertEqual((receipt["status"], receipt["bulbs"][LIGHT]["status"]), ("failed", "unverified"))
        self.assertEqual(await self.invoke(packet), receipt)
        self.assertEqual((await self.invoke(packet | {"value": 60}))["reason"], "request_id_reused")
        self.handler.write.assert_awaited_once()

    def test_capability_requires_current_receiver_pin(self):
        self.assertTrue(self.handler.advertised()["installed_manual_without_presence_v1"])
        self.assertTrue(self.handler.advertised()["installed_relative_dim_v1"])
        self.registry[LIGHT] = "new-hardware"
        self.assertFalse(self.handler.advertised()["installed_manual_without_presence_v1"])
        self.assertFalse(self.handler.advertised()["installed_relative_dim_v1"])

    def test_legacy_sofa_service_still_requires_occupied_room(self):
        sofa = SHARED.SofaBrightness(self.runtime, self.handler.config)
        for occupancy in ("off", "unknown"):
            self.policy.occupancy = occupancy
            self.assertEqual(sofa.fence(self.packet(brightness_pct=50), self.policy.control_revision),
                             "room_or_control_changed")

    async def test_relative_dim_uses_physical_level_and_sends_one_level_only_command(self):
        async def move(**command):
            self.actual = Scene(True, command["level"], self.actual.kelvin)

        cluster, device = self.cluster(move)
        packet = self.packet(channel="dim", value=10)
        with patch.object(INSTALLED, "zha_endpoint", return_value=(device, 11)) as endpoint:
            receipt = await self.invoke(packet)
            self.assertEqual(await self.invoke(packet), receipt)
            self.assertEqual((await self.invoke(packet | {"value": 20}))["reason"], "request_id_reused")
        endpoint.assert_called_once_with(self.host, LIGHT, BINDING)
        device.async_get_cluster.assert_called_once_with(11, 0x0008, cluster_type="in")
        cluster.move_to_level.assert_awaited_once_with(level=99, transition_time=0, options_mask=3, options_override=0,
                                                      expect_reply=False, disable_default_response=True,
                                                      ask_for_ack=True, retries=0)
        cluster.move_to_level_with_on_off.assert_not_awaited()
        self.handler.write.assert_not_awaited()
        self.assertEqual(receipt["status"], "confirmed")
        self.assertEqual(receipt["bulbs"][LIGHT]["before"], {"on": True, "brightness": 125, "kelvin": 3000})
        self.assertEqual(receipt["bulbs"][LIGHT]["actual"], {"on": True, "brightness": 99, "kelvin": 3000})

    async def test_relative_dim_passes_held_off_socket_without_changing_its_hold(self):
        off = Scene(False)
        self.second_light(off)
        self.record_hold(SECOND_LIGHT, off, self.now)
        existing_hold = self.policy.holds[SECOND_LIGHT]

        async def read(entity):
            return self.sample(LIGHT) if entity == LIGHT else SHARED.Sample(off, ("ct", 2800), 125)

        async def move(**command):
            self.actual = Scene(True, command["level"], self.actual.kelvin)

        self.handler.sample.side_effect = read
        cluster, device = self.cluster(move)
        with patch.object(INSTALLED, "zha_endpoint", return_value=(device, 11)) as endpoint:
            result = await self.invoke(self.packet(identities=self.registry, channel="dim", value=10))
        self.assertEqual(result["status"], "confirmed")
        self.assertEqual(result["bulbs"][SECOND_LIGHT]["before"], result["bulbs"][SECOND_LIGHT]["actual"])
        self.assertFalse(result["bulbs"][SECOND_LIGHT]["actual"]["on"])
        self.assertIs(self.policy.holds[SECOND_LIGHT], existing_hold)
        self.assertEqual(len(self.runtime._persist_holds.await_args_list), 2)
        endpoint.assert_called_once_with(self.host, LIGHT, self.registry)
        cluster.move_to_level.assert_awaited_once()

    async def test_relative_dim_respects_minimum_and_never_raises_a_lower_level(self):
        for level, expected in ((4, 3), (3, 3), (2, 2), (0, 0)):
            with self.subTest(level=level):
                self.setUp()
                self.actual = Scene(True, level, 3000)

                async def move(**command):
                    self.actual = Scene(True, command["level"], self.actual.kelvin)

                cluster, device = self.cluster(move)
                with patch.object(INSTALLED, "zha_endpoint", return_value=(device, 11)):
                    result = await self.invoke(self.packet(channel="dim", value=100))
                self.assertEqual(result["status"], "confirmed")
                self.assertEqual(result["bulbs"][LIGHT]["actual"]["brightness"], expected)
                self.assertEqual(cluster.move_to_level.await_count, int(expected != level))
                if expected == level:
                    self.runtime._persist_holds.assert_not_awaited()
                    self.assertEqual(self.policy.holds, {})

    async def test_relative_dim_folds_a_manual_off_change_into_the_existing_fence(self):
        for moment in ("before planning", "while acquiring write"):
            with self.subTest(moment=moment):
                self.setUp()
                if moment == "before planning":
                    self.record_hold(LIGHT, Scene(False), self.now)
                else:
                    async def hold(*_args):
                        # Even if the competing update has not published its revision yet.
                        self.policy.holds[LIGHT] = SimpleNamespace(scene=Scene(False))

                    self.runtime._persist_holds.side_effect = hold
                with patch.object(INSTALLED, "zha_endpoint") as endpoint:
                    result = await self.invoke(self.packet(channel="dim", value=10))
                self.assertEqual((result["status"], result["reason"]), ("superseded", "manual_off"))
                endpoint.assert_not_called()

    async def test_relative_dim_reports_partial_when_another_bulb_goes_off(self):
        scene = {LIGHT: self.actual, SECOND_LIGHT: Scene(True, 80, 3400)}
        self.second_light(scene[SECOND_LIGHT])

        async def read(entity):
            return SHARED.Sample(scene[entity], ("ct", 3000 if entity == LIGHT else 3400))

        async def first_move(**command):
            scene[LIGHT] = Scene(True, command["level"], 3000)

        async def second_move(**_command):
            scene[SECOND_LIGHT] = Scene(False)

        self.handler.sample.side_effect = read
        first, first_device = self.cluster(first_move)
        second, second_device = self.cluster(second_move)
        devices = {LIGHT: first_device, SECOND_LIGHT: second_device}
        with patch.object(INSTALLED, "zha_endpoint", side_effect=lambda _host, entity, _pins: (devices[entity], 11)):
            result = await self.invoke(self.packet(identities=self.registry, channel="dim", value=10))
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["bulbs"][LIGHT]["status"], "confirmed")
        self.assertEqual(result["bulbs"][SECOND_LIGHT]["status"], "unverified")
        self.assertEqual(first.move_to_level.await_args.kwargs["level"], 99)
        self.assertEqual(second.move_to_level.await_args.kwargs["level"], 54)
        second.move_to_level_with_on_off.assert_not_awaited()

    async def test_relative_dim_still_rejects_a_stale_revision_or_invalid_input(self):
        for changes in ({"control_revision": 3}, {"value": 0}, {"value": 101}, {"value": True},
                        {"value": 0.1}, {"channel": "other"}):
            with self.subTest(changes=changes), patch.object(INSTALLED, "zha_endpoint") as endpoint:
                request = self.packet(channel="dim", value=10) | changes
                self.assertEqual((await self.invoke(request))["status"], "rejected")
                self.handler.sample.assert_not_awaited()
                endpoint.assert_not_called()

    async def test_relative_dim_checks_permission_for_the_entire_group_before_sampling(self):
        self.second_light(Scene(False))
        self.allowed.side_effect = lambda entity, _operation: entity != SECOND_LIGHT
        with patch.object(INSTALLED, "zha_endpoint") as endpoint:
            result = await self.invoke(self.packet(identities=self.registry, channel="dim", value=10))
        self.assertEqual((result["status"], result["reason"]), ("rejected", "owner_permission_required"))
        self.handler.sample.assert_not_awaited()
        endpoint.assert_not_called()

    async def test_relative_dim_cannot_join_another_inflight_owner_adjustment(self):
        started, resume = asyncio.Event(), asyncio.Event()

        async def sample(entity):
            started.set()
            await resume.wait()
            return self.sample(entity)

        async def move(**command):
            self.actual = Scene(True, command["level"], self.actual.kelvin)

        self.handler.sample.side_effect = sample
        cluster, device = self.cluster(move)
        with patch.object(INSTALLED, "zha_endpoint", return_value=(device, 11)):
            first = asyncio.create_task(self.invoke(self.packet(channel="dim", value=10)))
            try:
                await asyncio.wait_for(started.wait(), timeout=2)
                second = await self.invoke(self.packet(request_id="other", channel="brightness", value=40))
                self.assertEqual((second["status"], second["reason"]), ("rejected", "gesture_in_progress"))
            finally:
                resume.set()
                result = await first
        self.assertEqual(result["status"], "confirmed")
        cluster.move_to_level.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()

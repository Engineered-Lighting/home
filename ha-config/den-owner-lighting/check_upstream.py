"""Check the assembled receiver's actual registration and coordinator using a fake HA host."""
import argparse
import asyncio
from io import BytesIO
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, patch
import zipfile

from build_receiver import component_archive
from test_owner_receiver import BINDING, LIGHT, OWNER, ReceiverTests


def check_decision(policy_class, occupancy):
    policy = policy_class(primary_presence=True)
    policy.set_enabled(True, 100)
    policy.set_coordinator(True, 100)
    policy.set_occupancy(occupancy, 100)
    policy.claim(policy.authority_epoch, "fake-planner", policy.claim_revision)
    decision = dict(visit_id=policy.visit_id, control_revision=policy.control_revision,
                    decision_id="decision", not_after=110)
    try:
        policy.apply_plan("plan", 1, 30, 0, "present", {LIGHT: {"on": True, "brightness": 125, "kelvin": 3000}},
                          101, epoch=policy.authority_epoch, publisher="fake-planner", decision=decision,
                          kelvin_limits={LIGHT: (2000, 6500)})
    except ValueError as exc:
        if occupancy == "on" or str(exc) != "stale decision context":
            raise
        assert policy.plan is None
    else:
        assert occupancy == "on" and policy.plan["decision_id"] == "decision"


async def check_package(source):
    # As in HA, import the assembled den_lighting package and use its own registration function.
    # The test supplies all HA dependencies and a service registry entirely in memory.
    dependencies = {name: MagicMock() for name in (
        "voluptuous", "homeassistant.components", "homeassistant.helpers",
        "homeassistant.helpers.discovery", "homeassistant.helpers.event", "homeassistant.helpers.storage",
    )}
    dependencies.update({
        "homeassistant.core": SimpleNamespace(Context=Mock(), ServiceCall=Mock(), callback=lambda method: method,
                                              SupportsResponse=SimpleNamespace(ONLY="only", OPTIONAL="optional")),
        "homeassistant.exceptions": SimpleNamespace(HomeAssistantError=RuntimeError),
        "homeassistant.auth.permissions.const": SimpleNamespace(POLICY_CONTROL="control"),
        "homeassistant.components.light": SimpleNamespace(brightness_supported=lambda modes: "color_temp" in modes),
    })
    with tempfile.TemporaryDirectory(dir=Path.cwd()) as scratch:
        unpacked = Path(scratch)
        with zipfile.ZipFile(BytesIO(component_archive(source))) as archive:
            archive.extractall(unpacked)  # member names come exclusively from the reviewed manifest
        with patch.dict(sys.modules, dependencies), patch.object(sys, "path", [
            str(unpacked / "custom_components"), *sys.path
        ]):
            import den_lighting as receiver
            from den_lighting import installed_control
            from den_lighting.sofa_brightness import Sample

            fixture = ReceiverTests()
            fixture.setUp()
            policy = receiver.Controller(primary_presence=True)
            policy.set_enabled(True, 100)
            policy.set_occupancy("off", 100)
            fixture.runtime.policy = fixture.policy = policy
            fixture.runtime.installed_control = receiver.InstalledControl(
                fixture.runtime, {"user_ids": [OWNER], "identities": BINDING})
            fixture.runtime.sofa_brightness = receiver.SofaBrightness(fixture.runtime)
            services = {}
            fixture.host.services = SimpleNamespace(
                async_register=lambda domain, name, fn, **_: services.update({(domain, name): fn}))
            receiver.register_coordinator_services(fixture.host, fixture.runtime)
            actual = receiver.Scene(True, 125, 3000)
            writes = []

            async def sample(_entity):
                return Sample(actual, ("ct", actual.kelvin), actual.brightness)

            async def write(entity, bindings, channel, value):
                nonlocal actual
                assert (entity, bindings, channel, value) == (LIGHT, BINDING, "brightness", 50)
                writes.append(entity)
                actual = receiver.Scene(True, 128, 3000)

            handler = fixture.runtime.installed_control
            handler.sample, handler.write = sample, write
            result = await services["den_lighting", "adjust_installed"](
                SimpleNamespace(data=fixture.packet(), context=fixture.ctx))
            assert result["status"] == "confirmed" and result["bulbs"][LIGHT]["actual"]["brightness"] == 128
            assert writes == [LIGHT] and policy.occupancy == "off"

            async def move_to_level(**command):
                nonlocal actual
                assert command["options_mask"] == 3 and command["options_override"] == 0
                writes.append(LIGHT)
                actual = receiver.Scene(True, command["level"], actual.kelvin)

            cluster = SimpleNamespace(move_to_level=move_to_level)
            device = SimpleNamespace(async_get_cluster=lambda *_args, **_kwargs: cluster)
            with patch.object(installed_control, "zha_endpoint", return_value=(device, 1)):
                result = await services["den_lighting", "adjust_installed"](SimpleNamespace(
                    data=fixture.packet(request_id="relative-dim", channel="dim", value=10), context=fixture.ctx))
            assert result["status"] == "confirmed"
            assert result["bulbs"][LIGHT]["actual"] == {"on": True, "brightness": 102, "kelvin": 3000}
            assert writes == [LIGHT, LIGHT] and policy.occupancy == "off"
            assert services["den_lighting", "set_sofa_brightness"] == fixture.runtime.sofa_brightness.call
            for occupancy in ("off", "unknown", "on"):
                check_decision(receiver.Controller, occupancy)
    print("Registered adjust_installed confirmed absolute brightness and relative dimming in an empty room with mock writes and readbacks.")
    print("The assembled coordinator rejected empty/unknown-room decisions and accepted the same occupied decision.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="reviewed upstream den_lighting component directory")
    asyncio.run(check_package(parser.parse_args().source))

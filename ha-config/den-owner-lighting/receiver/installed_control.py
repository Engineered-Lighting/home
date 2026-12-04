"""Owner-only adjustment of identified installed Hue bulbs through the local receiver."""

import asyncio
import voluptuous as vol

from homeassistant.exceptions import HomeAssistantError

from . import color_paddle
from .policy import LIGHTS, Scene
from .readback import zha_endpoint
from .sofa_brightness import ID, SofaBrightness, set_level


IDENTITIES = vol.All({vol.In(LIGHTS): vol.All(str, vol.Length(min=1, max=200))}, vol.Length(min=1, max=4))
CONFIG = vol.Schema(
    {
        vol.Required("user_ids"): vol.All([ID], vol.Length(min=1, max=16)),
        vol.Required("identities"): IDENTITIES,
    }
)
SCHEMA = vol.Schema(
    {
        vol.Required("request_id"): ID,
        vol.Required("epoch"): ID,
        vol.Required("visit_id"): ID,
        vol.Required("control_revision"): vol.All(int, vol.Range(min=0)),
        vol.Required("expires_at"): vol.Any(float, int),
        vol.Required("identities"): IDENTITIES,
        vol.Required("channel"): vol.In(("power", "brightness", "kelvin")),
        vol.Required("value"): vol.Any(bool, int),
    }
)


class InstalledControl(SofaBrightness):
    # Only this explicit, authenticated adjustment can run when the room is empty.
    requires_occupied_room = False

    def operation(self, data):
        return data["channel"], data["value"]

    def value_ok(self, data):
        channel, value = self.operation(data)
        if channel == "power":
            return type(value) is bool
        low, high = (1, 100) if channel == "brightness" else (1000, 20000)
        return type(value) is int and low <= value <= high

    def mapping_ok(self, identities):
        configured = self.config.get("identities") or {}
        return (
            bool(identities)
            and len(set(configured.values())) == len(configured)
            and all(configured.get(e) == identity for e, identity in identities.items())
        )

    def advertised(self):
        configured = self.config.get("identities") or {}
        valid = {
            e: identity
            for e, identity in configured.items()
            if self.config.get("user_ids")
            and self.mapping_ok({e: identity})
            and self.rt._bindings_match({e: identity})
            and self.fixture_problem(e) is None
        }
        return {"installed_control_v1": bool(valid), "installed_control_identities": valid,
                "installed_manual_without_presence_v1": bool(valid)}

    def channel_problem(self, entity, channel, value):
        problem = self.fixture_problem(entity)
        if problem or channel != "kelvin":
            return problem
        from . import advertised_kelvin_limits

        state = self.rt.hass.states.get(entity)
        limits = advertised_kelvin_limits(state)
        if state.state != "on":
            return "kelvin_requires_on"
        if not limits or not limits[0] <= value <= limits[1]:
            return "unsupported_white_temperature"
        return None

    def target(self, initial, channel, value):
        if channel == "brightness":
            return super().target(initial, channel, value)
        if channel == "power":
            if initial.scene.on == value:
                return initial.scene
            return Scene(True, initial.retained_level) if value else Scene(False)
        return Scene(True, initial.scene.brightness, 1_000_000 // round(1_000_000 / value))

    def matches(self, initial, actual, target, channel):
        if channel == "kelvin":
            return (
                actual.scene.on
                and actual.scene.kelvin == target.kelvin
                and actual.scene.brightness == initial.scene.brightness
            )
        if channel == "power":
            return (
                actual.scene.on == target.on
                and actual.colour == initial.colour
                and (
                    not actual.scene.on
                    or type(actual.scene.brightness) is int
                    and actual.scene.brightness > 0
                )
            )
        return super().matches(initial, actual, target, channel)

    async def write(self, entity, identities, channel, value):
        if channel == "brightness" or channel == "power" and not value:
            return await set_level(self.rt.hass, entity, identities, min(254, round(value * 255 / 100)))
        options = dict(expect_reply=False, disable_default_response=True, ask_for_ack=True, retries=0)
        try:
            device, endpoint = zha_endpoint(self.rt.hass, entity, identities)
            async with asyncio.timeout(3):
                if channel == "power":
                    await device.async_get_cluster(endpoint, 0x0006, cluster_type="in").on(**options)
                else:
                    cluster = device.async_get_cluster(endpoint, 0x0300, cluster_type="in")
                    limits = color_paddle._limits(cluster)
                    mired = round(1_000_000 / value)
                    if limits is None or not limits[0] <= mired <= limits[1]:
                        raise HomeAssistantError("Unsupported physical white-temperature range")
                    await cluster.move_to_color_temp(
                        color_temp_mireds=mired,
                        transition_time=0,
                        options_mask=1,
                        options_override=0,
                        **options,
                    )
        except Exception as exc:
            raise HomeAssistantError("Installed bulb did not acknowledge the manual adjustment") from exc

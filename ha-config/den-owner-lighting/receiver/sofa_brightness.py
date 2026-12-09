"""Explicit, authenticated Home adjustment of the two witnessed sofa bulbs."""
import asyncio
import math
from collections import OrderedDict
from dataclasses import asdict, dataclass

import voluptuous as vol
from homeassistant.auth.permissions.const import POLICY_CONTROL
from homeassistant.components.light import brightness_supported
from homeassistant.exceptions import HomeAssistantError

from .policy import LIGHTS, Scene
from .readback import zha_endpoint


ID = vol.All(str, vol.Length(min=1, max=128))
IDENTITIES = vol.All({vol.In(LIGHTS): vol.All(str, vol.Length(min=1, max=200))},
                     vol.Length(min=2, max=2))
CONFIG = vol.Schema({vol.Required("user_ids"): vol.All([ID], vol.Length(min=1, max=16)),
                     vol.Required("identities"): IDENTITIES})
SCHEMA = vol.Schema({
    vol.Required("request_id"): ID, vol.Required("epoch"): ID, vol.Required("visit_id"): ID,
    vol.Required("control_revision"): vol.All(int, vol.Range(min=0)),
    vol.Required("brightness_pct"): vol.All(int, vol.Range(min=0, max=100)),
    vol.Required("expires_at"): vol.Any(float, int),
    vol.Required("identities"): IDENTITIES,
})


@dataclass(frozen=True)
class Sample:
    scene: Scene
    colour: tuple
    retained_level: int | None = None


async def set_level(hass, entity, allowed, level):
    """One native level or OFF command. HA turn-on profiles can otherwise change retained colour."""
    try:
        device, endpoint = zha_endpoint(hass, entity, allowed)
        options = {"expect_reply": False, "disable_default_response": True, "ask_for_ack": True, "retries": 0}
        async with asyncio.timeout(2):
            if level:
                cluster = device.async_get_cluster(endpoint, 0x0008, cluster_type="in")
                await cluster.move_to_level_with_on_off(level=level, transition_time=0, **options)
            else:
                cluster = device.async_get_cluster(endpoint, 0x0006, cluster_type="in")
                await cluster.off(**options)
    except Exception as exc:
        raise HomeAssistantError("Sofa bulb did not acknowledge the level command") from exc


async def physical_sample(hass, entity, allowed):
    """Read on/off, level and active colour, including the retained colour of an off bulb."""
    async def attributes(cluster_id, keys):
        cluster = device.async_get_cluster(endpoint, cluster_id, cluster_type="in")
        values, _failed = await cluster.read_attributes(keys, allow_cache=False, only_cache=False)
        return tuple(int(values[key]) for key in keys)

    try:
        device, endpoint = zha_endpoint(hass, entity, allowed)
        async with asyncio.timeout(5):
            on, = await attributes(0x0006, [0x0000])
            level, = await attributes(0x0008, [0x0000])
            mode, = await attributes(0x0300, [0x0008])
            if mode == 0:
                # Enhanced hue has finer resolution than ordinary HS and shares ColorMode=0.
                cluster = device.async_get_cluster(endpoint, 0x0300, cluster_type="in")
                enhanced, _ = await cluster.read_attributes([0x4001], allow_cache=False, only_cache=False)
                keys = [0x4000, 0x0001] if enhanced.get(0x4001) == 3 else [0x0000, 0x0001]
            else:
                keys = {1: [0x0003, 0x0004], 2: [0x0007]}[mode]
            observed_mode, *raw = await attributes(0x0300, [0x0008, *keys])
            values = tuple(raw)
            if (on not in (0, 1) or not 0 <= level <= 254 or observed_mode != mode
                    or mode == 2 and not 1 <= values[0] <= 1000):
                raise ValueError("invalid bulb measurement")
            kelvin = int(1e6 / values[0]) if mode == 2 else None
            return Sample(Scene(True, level, kelvin) if on else Scene(False), (mode, tuple(keys), values), level)
    except Exception as exc:
        raise HomeAssistantError("Sofa bulb did not return its current colour and level") from exc


class SofaBrightness:
    requires_occupied_room = True

    def __init__(self, runtime, config=None):
        self.rt = runtime
        self.config = config or {}
        self.pending = set()
        self.requests = OrderedDict()
        self.busy = False

    def fixture_problem(self, entity):
        state = self.rt.hass.states.get(entity)
        if not state or state.state not in ("on", "off") or state.attributes.get("restored"):
            return "bulb_unavailable"
        modes = state.attributes.get("supported_color_modes")
        if (not isinstance(modes, (list, tuple, set, frozenset)) or not all(isinstance(m, str) for m in modes)
                or not brightness_supported(modes)):
            return "brightness_unsupported"
        return None

    def advertised(self):
        identities = self.config.get("identities", {})
        enabled = bool(self.config.get("user_ids") and len(set(identities.values())) == 2
                       and self.rt._bindings_match(identities)
                       and all(self.fixture_problem(entity) is None for entity in identities))
        return {"sofa_brightness_v1": enabled, "sofa_brightness_identities": dict(identities) if enabled else {}}

    def result(self, data, status, reason, bulbs=None):
        p = self.rt.policy
        return dict(request_id=data["request_id"], epoch=p.authority_epoch, visit_id=p.visit_id,
                    control_revision=p.control_revision, status=status, reason=reason, bulbs=bulbs or {})

    def operation(self, data):
        return "brightness", data["brightness_pct"]

    def mapping_ok(self, identities):
        return len(set(identities.values())) == 2 and identities == self.config.get("identities")

    def value_ok(self, data):
        return type(data["brightness_pct"]) is int

    def channel_problem(self, entity, channel, value):
        return self.fixture_problem(entity)

    def target(self, initial, channel, value):
        level = min(254, round(value * 255 / 100))
        return Scene(True, level, initial.scene.kelvin) if level else Scene(False)

    def matches(self, initial, actual, target, channel):
        return (actual.scene.on == target.on and (not target.on or target.brightness == actual.scene.brightness)
                and actual.colour == initial.colour)

    async def write(self, entity, identities, channel, value):
        await set_level(self.rt.hass, entity, identities, min(254, round(value * 255 / 100)))

    async def write_target(self, entity, identities, channel, value, target):
        await self.write(entity, identities, channel, value)

    def off_hold_blocks(self, channel, entity, active_entity):
        return True

    def record_unchanged(self, channel):
        return True

    def fence(self, data, revision, *, own_pending=None, active_entity=None):
        rt, p = self.rt, self.rt.policy
        if not math.isfinite(data["expires_at"]) or not 0 < data["expires_at"] - rt.clock() <= 45:
            return "gesture_expired"
        if (rt._stopping or not p.primary_presence or not p.enabled or not rt.owner_clear()
                or (self.requires_occupied_room and p.occupancy != "on")
                or p.authority_epoch != data["epoch"] or p.visit_id != data["visit_id"]
                or p.control_revision != revision):
            return "room_or_control_changed"
        if (not self.mapping_ok(data["identities"])
                or not rt._bindings_match(data["identities"])):
            return "sofa_mapping_changed"
        channel, value = self.operation(data)
        for entity in data["identities"]:
            problem = self.channel_problem(entity, channel, value)
            if problem:
                return problem
            hold = p.holds.get(entity)
            if (value and hold and not hold.scene.on and hold is not own_pending
                    and self.off_hold_blocks(channel, entity, active_entity)):
                return "manual_off"
            if entity in rt._paddle_owner or entity in rt._readback:
                return "bulb_in_motion"
        return None

    async def call(self, call):
        data, ctx = call.data, call.context
        user_id = ctx.user_id
        if (not user_id or ctx.parent_id or user_id not in self.config.get("user_ids", ())
                or not self.value_ok(data) or type(data["control_revision"]) is not int):
            return self.result(data, "rejected", "explicit_owner_required")
        user = await self.rt.hass.auth.async_get_user(user_id)
        if (not user or not user.is_active or user.system_generated
                or not all(user.permissions.check_entity(e, POLICY_CONTROL) for e in data["identities"])):
            return self.result(data, "rejected", "owner_permission_required")
        key = (user_id, data["request_id"])
        fingerprint = (data["epoch"], data["visit_id"], data["control_revision"], self.operation(data),
                       data["expires_at"], tuple(sorted(data["identities"].items())))
        previous = self.requests.get(key)
        if previous:
            if previous[0] != fingerprint:
                return self.result(data, "rejected", "request_id_reused")
            return await asyncio.shield(previous[1])
        problem = self.fence(data, data["control_revision"])
        if problem or self.busy or self.rt.manual_control_busy:
            return self.result(data, "rejected", problem or "gesture_in_progress")
        self.busy = self.rt.manual_control_busy = True
        task = self.rt.hass.async_create_task(self.execute(data, ctx))
        self.requests[key] = fingerprint, task
        if len(self.requests) > 128:
            self.requests.popitem(last=False)
        return await asyncio.shield(task)

    async def sample(self, entity):
        async with self.rt._read_limit:
            return await physical_sample(self.rt.hass, entity, self.config["identities"])

    async def execute(self, data, owner):
        rt = self.rt
        entities = sorted(data["identities"])
        rows = {e: dict(identity=data["identities"][e], status="unsent", before=None, actual=None) for e in entities}
        revision = data["control_revision"]
        channel, value = self.operation(data)
        self.pending.update(entities)
        try:
            before = await asyncio.gather(*(self.sample(e) for e in entities), return_exceptions=True)
            for entity, sample in zip(entities, before, strict=True):
                if isinstance(sample, Sample):
                    rows[entity]["before"] = asdict(sample.scene)
            if not all(isinstance(s, Sample) for s in before):
                return self.result(data, "failed", "initial_readback_failed", rows)
            for entity, initial in zip(entities, before, strict=True):
                active_entity = entity if initial.scene.on else None
                problem = self.fence(data, revision, active_entity=active_entity)
                if problem:
                    return self.result(data, "superseded", problem, rows)
                target = self.target(initial, channel, value)
                changed = target != initial.scene
                record = changed or self.record_unchanged(channel)
                row = rows[entity]
                own_pending = None
                if changed:
                    rt._provisional.pop(entity, None)
                    rt._pending_corrections.pop(entity, None)
                    rt.policy.manual(entity, initial.scene, rt.clock(), update_normal=False,
                                     plan_now=rt.plan_clock(), delivery_unknown=True)
                    # A normal OFF bulb can be brought up. Only this specific in-flight
                    # hold belongs to our write; a new wall OFF creates a different hold.
                    own_pending = rt.policy.holds[entity]
                    revision = rt.policy.control_revision
                    try:
                        await rt._persist_holds(rt.policy.dump(), [entity])
                    except Exception:
                        return self.result(data, "partial" if any(r["status"] == "confirmed" for r in rows.values())
                                           else "failed", "manual_hold_storage_unconfirmed", rows)
                    async with rt._paddle_lock:
                        problem = self.fence(data, revision, own_pending=own_pending, active_entity=active_entity)
                        if problem:
                            return self.result(data, "superseded", problem, rows)
                        row["status"] = "unverified"
                        try:
                            await self.write_target(entity, data["identities"], channel, value, target)
                        except (HomeAssistantError, TimeoutError):
                            # Lost acknowledgement may follow an applied write. Never blindly resend it.
                            pass
                try:
                    actual = await self.sample(entity)
                except HomeAssistantError:
                    actual = None
                problem = self.fence(data, revision, own_pending=own_pending, active_entity=active_entity)
                if problem:
                    row["status"] = "superseded"
                    return self.result(data, "superseded", problem, rows)
                if actual is not None:
                    row["actual"] = asdict(actual.scene)
                if actual is None or not self.matches(initial, actual, target, channel):
                    row["status"] = "unverified"
                    if actual is not None and record:
                        rt.policy.manual(entity, actual.scene, rt.clock(), update_normal=False, plan_now=rt.plan_clock())
                    status = "partial" if any(r["status"] == "confirmed" for r in rows.values()) else "failed"
                    return self.result(data, status, "bulb_readback_unconfirmed", rows)
                row["status"] = "confirmed"
                if not record:
                    continue
                # Record only a measured outcome. Learning a named preference is a separate owner gesture.
                rt._provisional.pop(entity, None)
                rt._pending_corrections.pop(entity, None)
                rt.policy.manual(entity, actual.scene, rt.clock(), plan_now=rt.plan_clock(), visit_only=True)
                rt._external[entity] = (owner.id, rt.clock() + 4, True)
                revision = rt.policy.control_revision
                try:
                    await rt._persist_holds(rt.policy.dump(), [entity])
                except Exception:
                    return self.result(data, "failed", "manual_hold_storage_unconfirmed", rows)
                problem = self.fence(data, revision, active_entity=active_entity)
                if problem:
                    return self.result(data, "superseded", problem, rows)
            return self.result(data, "confirmed", "physical_readback", rows)
        finally:
            self.pending.clear()
            self.busy = self.rt.manual_control_busy = False
            rt.wake()

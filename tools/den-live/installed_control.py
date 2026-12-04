"""The manual installed-light surface. Planner and simulation have no dispatch handle."""

import json
import uuid
import sqlite3
import threading
import time

from ha_link import HaError
from scene_preferences import ScenePreferences, context, key, packed


def event_id(value):
    if not isinstance(value, str):
        raise ValueError
    return str(uuid.UUID(value))


def common(rows, field):
    values = [r.get(field) for r in rows]
    return values[0] if values and all(v == values[0] for v in values) else None


def zone_for(fixtures):
    zones = set.intersection(*(set(f.get("near", ())) for f in fixtures)) if fixtures else set()
    return next(iter(zones)) if len(zones) == 1 else None


def matched(channel, value, row):
    if not isinstance(row, dict) or type(row.get("on")) is not bool:
        return False
    if channel == "power":
        return row["on"] == value
    if not row["on"]:
        return False
    if channel == "brightness":
        return row.get("brightness") == min(254, round(value * 255 / 100))
    return row.get("kelvin") == 1_000_000 // round(1_000_000 / value)


class InstalledControl:
    def __init__(self, source, trial, writer, *, wall=time.time):
        self.source, self.ledger, self.dispatch, self.wall = source, ScenePreferences(trial), writer, wall
        self.lock = threading.Lock()

    def current(self):
        snap = self.source()
        visit = snap.get("receiver_visit")
        signatures = snap.get("pins") or {}
        maps = {row["socket"]: row for row in snap.get("fixtures", [])}
        global_reason = None
        if not self.dispatch or not snap.get("installed_control_v1"):
            global_reason = "owner_control_unconfigured"
        elif not snap.get("fresh") or not visit or not snap.get("epoch") or type(snap.get("control_revision")) is not int:
            global_reason = "fresh_receiver_required"
        elif snap.get("occupancy") != "on" and not snap.get("installed_manual_without_presence_v1"):
            global_reason = "receiver_requires_occupied_visit"
        elif not snap.get("mapping_revision"):
            global_reason = "verified_mapping_required"
        targets, resolved = [], {}

        def add(target, label, sockets, area):
            fs = [maps[s] for s in sockets]
            states = [f.get("state") or {} for f in fs]
            verified = bool(
                fs
                and all(
                    f.get("installation")
                    and f.get("entity")
                    and f.get("verified")
                    and f["installation"] == key(f["identity"])
                    for f in fs
                )
            )
            pair = {f["entity"]: f["identity"] for f in fs} if verified else {}
            caps = [f.get("capabilities") or {} for f in fs]
            channels = []
            lo = hi = None
            if verified and all(states):
                channels = ["power"]
                if all(c.get("brightness") for c in caps):
                    channels.append("brightness")
                if all(type(c.get("min_kelvin")) is int and type(c.get("max_kelvin")) is int for c in caps):
                    lo, hi = max(c["min_kelvin"] for c in caps), min(c["max_kelvin"] for c in caps)
                    if lo <= hi and all(s.get("on") for s in states):
                        channels.append("kelvin")
            reason = global_reason
            if not verified or not all(states):
                reason = "verified_readbacks_required"
            elif (
                len(pair) != len(fs) or any(signatures.get(e) != i for e, i in pair.items())
            ):
                reason = "receiver_operator_approval_required"
            elif not reason and any(f.get("pending") for f in fs):
                reason = "bulb_in_motion"
            level = common(states, "brightness")
            row = dict(
                id=target,
                label=label,
                sockets=sockets,
                available=not reason,
                reason=reason,
                channels=channels,
                on=common(states, "on"),
                brightness_pct=round(level * 100 / 255) if type(level) is int else None,
                kelvin=common(states, "kelvin"),
                min_kelvin=lo,
                max_kelvin=hi,
                verified=verified,
            )
            targets.append(row)
            resolved[target] = (row, pair, area, fs)

        for s in sorted(maps):
            add(s, "Socket " + s.rsplit("-", 1)[-1], [s], zone_for([maps[s]]))
        for area in ("desk", "sofa"):
            sockets = sorted(s for s, f in maps.items() if area in f.get("near", ()))
            if sockets:
                add("area:" + area, area.title() + " lights", sockets, area)
        if maps:
            add("area:all", "All lights", sorted(maps), None)
            targets[-1]["channels"] = [channel for channel in targets[-1]["channels"] if channel == "power"]
        return (
            dict(
                schema="den-installed-control-1",
                available=not global_reason,
                reason=global_reason,
                targets=targets,
                visit_id=visit,
                mapping_revision=snap.get("mapping_revision"),
                epoch=snap.get("epoch"),
                control_revision=snap.get("control_revision"),
            ),
            resolved,
            snap,
        )

    def get(self, _body=None):
        state, _, _ = self.current()
        with self.ledger.db() as db:
            state["preferences"] = self.ledger.preferences(db, self.wall())
            prior = db.execute(
                "SELECT at,body,reply FROM installed_operations WHERE reply IS NOT NULL ORDER BY at DESC LIMIT 1"
            ).fetchone()
            state["last_receipt"] = None
            if prior:
                receipt = json.loads(prior["reply"])
                original = json.loads(prior["body"])
                if original["visit_id"] != state["visit_id"] or self.wall() - prior["at"] > 120:
                    receipt["lesson"] = None
                state["last_receipt"] = dict(receipt, at=prior["at"])
        return 200, state

    def post(self, body):
        if not isinstance(body, dict):
            return 400, {"error": "invalid_installed_gesture"}
        if not self.lock.acquire(blocking=False):
            return 409, {"error": "gesture_in_progress"}
        try:
            action = body.get("action")
            if action == "apply":
                return self.apply(body)
            if (
                action == "remember"
                and set(body) in ({"action", "event_id", "scope"}, {"action", "event_id", "scope", "activity"})
                and ("activity" not in body or body["activity"] in ("reading", "resting", "working"))
                and body["scope"] in ("household", "owner")
            ):
                return self.remember(event_id(body["event_id"]), body["scope"], body.get("activity"))
            if (
                action == "undo"
                and set(body) == {"action", "preference_id"}
                and isinstance(body["preference_id"], str)
            ):
                if self.ledger.undo(body["preference_id"], self.wall()):
                    return 200, {"status": "removed"}
                return 409, {"error": "preference_changed"}
        except (ValueError, TypeError):
            return 400, {"error": "invalid_installed_gesture"}
        except (sqlite3.Error, OSError):
            return 503, {"error": "gesture_store_unavailable"}
        finally:
            self.lock.release()
        return 400, {"error": "invalid_installed_gesture"}

    def apply(self, body):
        if set(body) != {
            "action",
            "event_id",
            "visit_id",
            "mapping_revision",
            "epoch",
            "control_revision",
            "target",
            "channel",
            "value",
        }:
            raise ValueError
        eid = event_id(body["event_id"])
        channel, value = body["channel"], body["value"]
        if (
            not isinstance(body["target"], str)
            or channel not in ("power", "brightness", "kelvin")
            or type(body["control_revision"]) is not int
            or (type(value) is not bool if channel == "power" else type(value) is not int)
            or channel == "brightness"
            and not 1 <= value <= 100
            or channel == "kelvin"
            and not 1000 <= value <= 20000
        ):
            raise ValueError
        state, targets, snapshot = self.current()
        selected = targets.get(body["target"])
        with self.ledger.db() as db:
            db.execute("BEGIN IMMEDIATE")
            prior = db.execute("SELECT * FROM installed_operations WHERE id=?", (eid,)).fetchone()
            if prior:
                if prior["body"] != packed(body):
                    return 409, {"error": "event_conflict"}
                if prior["reply"]:
                    return 200, json.loads(prior["reply"])
                # A request can survive a lost web response. Only its original fenced receiver operation may be queried again.
                payload = json.loads(prior["payload"])
                if self.wall() >= payload["expires_at"] or not self.dispatch:
                    return 409, {"error": "previous_outcome_unknown"}
                snapshot = json.loads(prior["snapshot"])
            else:
                if (
                    not selected
                    or not selected[0]["available"]
                    or channel not in selected[0]["channels"]
                    or any(
                        body[k] != state[k]
                        for k in ("visit_id", "mapping_revision", "epoch", "control_revision")
                    )
                ):
                    return 409, {"error": "gesture_context_changed"}
                row, pair, _, fs = selected
                if channel == "kelvin" and not row["min_kelvin"] <= value <= row["max_kelvin"]:
                    return 400, {"error": "unsupported_white_temperature"}
                if value and any(f.get("held") and not (f.get("state") or {}).get("on") for f in fs):
                    return 409, {"error": "manual_off"}
                payload = dict(
                    request_id=eid,
                    epoch=state["epoch"],
                    visit_id=state["visit_id"],
                    control_revision=state["control_revision"],
                    identities=pair,
                    channel=channel,
                    value=value,
                    expires_at=self.wall() + 40,
                )
                db.execute(
                    "INSERT INTO installed_operations VALUES(?,?,?,?,?,NULL,NULL)",
                    (eid, packed(body), packed(payload), self.wall(), packed(snapshot)),
                )
        try:
            reply = self.dispatch(payload)
        except (HaError, OSError):
            return 503, {"error": "receiver_outcome_unknown", "event_id": eid}
        pairs = payload["identities"]
        if (
            not isinstance(reply, dict)
            or reply.get("request_id") != eid
            or reply.get("epoch") != body["epoch"]
            or reply.get("visit_id") != body["visit_id"]
            or type(reply.get("control_revision")) is not int
            or not isinstance(reply.get("bulbs"), dict)
            or set(reply["bulbs"]) - pairs.keys()
        ):
            return 503, {"error": "receiver_outcome_unknown", "event_id": eid}
        fs = [f for f in snapshot["fixtures"] if f.get("entity") in pairs]
        receipts, starts, ends = [], {}, {}
        for f in fs:
            s, e = f["socket"], f["entity"]
            row = reply["bulbs"].get(e)
            row = row if isinstance(row, dict) else {}
            ok = (
                row.get("identity") == pairs[e]
                and row.get("status") == "confirmed"
                and matched(channel, value, row.get("actual"))
            )
            receipts.append(
                dict(
                    socket=s,
                    status="confirmed" if ok else "unconfirmed",
                    actual=row.get("actual") if ok else None,
                )
            )
            if ok and isinstance(row.get("before"), dict):
                starts[s], ends[s] = row["before"], row["actual"]
        n = sum(r["status"] == "confirmed" for r in receipts)
        confirmed = len(fs) == len(pairs) == n and reply.get("status") == "confirmed"
        status = (
            "confirmed"
            if confirmed
            else "partial"
            if n
            else "rejected"
            if reply.get("status") == "rejected"
            else "unconfirmed"
        )
        result = dict(event_id=eid, status=status, reason=reply.get("reason"), receipts=receipts, lesson=None)
        area = body["target"][5:] if body["target"].startswith("area:") else zone_for(fs)
        now = self.wall()
        # Receipt activity and installation still need to line up with the latest observed room.
        after = self.source()
        same_context = (
            snapshot.get("visit_id") == after.get("visit_id")
            and context(after, area) == context(snapshot, area)
            and snapshot.get("mapping_revision") == after.get("mapping_revision")
        )
        with self.ledger.db() as db:
            if (confirmed and len(ends) == n == 1 and channel in ("brightness", "kelvin")
                    and not body["target"].startswith("area:") and same_context and any(starts[s] != ends[s] for s in ends)):
                exp = self.ledger.observed(
                    db, eid, snapshot, area, channel, starts, ends, "owner_gesture", now, now
                )
                if exp and area and exp.get("direction"):
                    scopes = ["household"]
                    if exp.get("episode") and not (area == "sofa" and snapshot.get("owner_sofa_report")):
                        scopes.append("owner")  # Selecting "for me" attests to this person and episode.
                    result["lesson"] = dict(
                        area=area,
                        activity=exp["activity"],
                        scope="household",
                        scopes=scopes,
                        label="Remember for " + (exp.get("activity") or "an activity").replace("_", " "),
                    )
            db.execute(
                "UPDATE installed_operations SET reply=?, revision=? WHERE id=?",
                (packed(result), reply["control_revision"], eid),
            )
        return 200, result

    def remember(self, eid, scope, corrected_activity):
        with self.ledger.db() as db:
            fence = db.execute("SELECT revision,body FROM installed_operations WHERE id=?", (eid,)).fetchone()
        deadline = time.monotonic() + 2
        while True:
            state, _, snap = self.current()
            if (
                not fence
                or type(fence["revision"]) is not int
                or not state["available"]
                or state["epoch"] != json.loads(fence["body"])["epoch"]
                or state["control_revision"] >= fence["revision"]
                or time.monotonic() >= deadline
            ):
                break
            time.sleep(0.1)
        return self.ledger.remember_confirmed(eid, scope, corrected_activity, state, snap, self.wall())

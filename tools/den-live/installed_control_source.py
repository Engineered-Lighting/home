"""Read the witnessed socket map and the receiver's current independent device pins."""

import hashlib
import json
import math
import re
import sqlite3
import time
from contextlib import closing, contextmanager
from datetime import datetime
from pathlib import Path

from ha_link import HaClient, HaError
from installed_control import InstalledControl
from scene_preferences import key

FIXTURES = ("victoria-den-proposed-fixture-01", "victoria-den-proposed-fixture-02",
            "victoria-den-mount-03-virtual-fixture", "victoria-den-mount-04-virtual-fixture")
SOCKETS = {fixture: f"victoria-den-mount-{number:02}" for number, fixture in enumerate(FIXTURES, 1)}
LIGHTS = frozenset(("light.den_front_left", "light.front_right", "light.den_rear_left", "light.den_rear_right"))
STATUS = "/api/states/sensor.den_lighting_control"


def private_credential(folder, filename, pattern):
    if not folder:
        return None
    file = Path(folder) / filename
    try:
        if file.is_symlink() or not file.is_file() or file.stat().st_size > 4096:
            return None
        value = file.read_text(encoding="ascii").strip()
        return value if re.fullmatch(pattern, value) else None
    except (OSError, UnicodeError):
        return None


class Store:
    def __init__(self, folder):
        self.path = Path(folder) / "calm-feedback.sqlite3"

    @contextmanager
    def db(self):
        with closing(sqlite3.connect(self.path, timeout=2)) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            with db:
                yield db


def lamp_state(row):
    if not isinstance(row, dict) or type(row.get("on")) is not bool:
        return None
    if not row["on"]:
        return dict(on=False, brightness=None, kelvin=None)
    level, kelvin = row.get("brightness"), row.get("kelvin")
    if type(level) is not int or not 1 <= level <= 255:
        return None
    return dict(on=True, brightness=level,
                kelvin=kelvin if type(kelvin) is int and 1000 <= kelvin <= 20000 else None)


class OwnerInputs:
    def __init__(self, geometry, folder, status, *, clock=time.time):
        self.clock, self.status = clock, status
        self.file = Path(folder) / "hue-socket-bindings.json"
        self.geometry = key([geometry["equipment_ref"], geometry["binding"], geometry["fixtures"], geometry["zones"]])
        if (geometry.get("schema") != "lighting-brain-geometry-1" or geometry.get("home") != "victoria"
                or geometry.get("room") != "den" or geometry.get("physical_commands") is not False
                or len(geometry["fixtures"]) != len(FIXTURES)
                or {row["fixture_id"] for row in geometry["fixtures"]} != set(FIXTURES)):
            raise ValueError("unexpected registered socket geometry")
        self.near = {socket: [area for area in ("sofa", "desk")
                             if fixture in geometry["zones"][area].get("near_fixtures", ())]
                     for fixture, socket in SOCKETS.items()}

    def witnessed_rows(self):
        if self.file.is_symlink() or self.file.stat().st_size > 65536:
            raise ValueError("invalid witnessed map")
        doc = json.loads(self.file.read_text(encoding="utf-8"))
        rows = doc["rows"]
        if (doc.get("schema") != "den-hue-sockets-1" or doc.get("geometry") != self.geometry
                or doc.get("confirmation") != "owner_observed" or not isinstance(rows, dict)
                or not rows.keys() <= self.near.keys()):
            raise ValueError("invalid witnessed map")
        entities, identities = set(), set()
        for row in rows.values():
            if (not isinstance(row, dict) or set(row) != {"entity", "identity", "verified"}
                    or row["entity"] not in LIGHTS or not isinstance(row["identity"], str)
                    or not 0 < len(row["identity"]) <= 200 or type(row["verified"]) is not bool
                    or row["entity"] in entities or row["identity"] in identities):
                raise ValueError("invalid witnessed binding")
            entities.add(row["entity"])
            identities.add(row["identity"])
        return rows

    def __call__(self):
        now = self.clock()
        try:
            rows = self.witnessed_rows()
            mapping_revision = key([self.geometry, rows])
        except (OSError, UnicodeError, KeyError, TypeError, ValueError):
            rows, mapping_revision = {}, None
        try:
            packet = self.status()
            attrs = packet["attributes"]
            authority, observations = attrs["coordinator"], attrs["calm_observations"]
            reported = datetime.fromisoformat(packet["last_updated"].replace("Z", "+00:00"))
            pending = set(attrs["paddle_pending_fixtures"]) | set(attrs["provisional_fixtures"]) | set(attrs["pending_fixtures"])
            held = set(attrs["holds"])
            fresh = (not attrs.get("restored") and packet["state"] not in ("unknown", "unavailable")
                     and reported.tzinfo is not None and -1 <= self.clock() - reported.timestamp() < 5
                     and type(authority.get("sample_mono")) in (float, int) and math.isfinite(authority["sample_mono"])
                     and isinstance(authority.get("epoch"), str) and isinstance(authority.get("visit_id"), str)
                     and type(authority.get("control_revision")) is int and authority["control_revision"] >= 0)
            if (not isinstance(attrs.get("installed_control_identities"), dict)
                    or not all(isinstance(observations.get(field), dict) for field in ("hue_identities", "lights", "limits"))):
                raise ValueError("missing readbacks")
        except (HaError, OSError, KeyError, AttributeError, TypeError, ValueError):
            attrs, authority, observations, pending, held, fresh = {}, {}, {}, set(), set(), False
        fixtures = []
        for socket, zones in self.near.items():
            row = rows.get(socket, {})
            entity, identity = row.get("entity"), row.get("identity")
            verified = bool(fresh and row.get("verified") and observations["hue_identities"].get(entity) == identity)
            state = lamp_state(observations["lights"].get(entity)) if verified else None
            bounds = observations["limits"].get(entity) if verified else None
            valid_bounds = (isinstance(bounds, list) and len(bounds) == 2 and all(type(v) is int for v in bounds)
                            and 1000 <= bounds[0] <= bounds[1] <= 20000)
            fixtures.append(dict(socket=socket, near=zones, entity=entity, identity=identity, verified=verified,
                                 installation=key(identity) if verified else None, state=state, held=entity in held,
                                 pending=entity in pending, capabilities=dict(brightness=bool(valid_bounds),
                                 min_kelvin=bounds[0] if valid_bounds else None, max_kelvin=bounds[1] if valid_bounds else None)))
        epoch, visit = authority.get("epoch"), authority.get("visit_id")
        occupied_visit = None
        if fresh and attrs.get("occupancy") == "on" and epoch and visit:
            occupied_visit = hashlib.sha256(f"victoria/den/ha-visit/1/{epoch}/{visit}".encode()).hexdigest()
        return dict(captured_at=now, fresh=bool(fresh), epoch=epoch, receiver_visit=visit, visit_id=occupied_visit,
                    occupancy=attrs.get("occupancy"), control_revision=authority.get("control_revision"),
                    mapping_revision=mapping_revision, fixtures=fixtures, occupants=[],
                    pins=attrs.get("installed_control_identities") or {},
                    installed_control_v1=attrs.get("installed_control_v1") is True,
                    installed_manual_without_presence_v1=attrs.get("installed_manual_without_presence_v1") is True)


def configure(geometry, folder, fixed, credentials):
    gateway = private_credential(credentials, "den-sofa-gateway-key.txt", r"[a-f0-9]{64}")
    token = private_credential(credentials, "installed-owner-token.txt", r"[!-~]{24,4000}")
    if not fixed or not gateway or not token or token == fixed.get("token"):
        return None
    # The automation credential only reads the fixed status sensor. The scoped writer
    # accepts only the receiver's installed-light service, with physical identities from this map.
    reader = HaClient(fixed["ha_url"], fixed["token"], cafile=fixed.get("ha_ca_file"))
    owner = HaClient(fixed["ha_url"], token, cafile=fixed.get("ha_ca_file"), timeout_s=50)
    source = OwnerInputs(geometry, folder, lambda: reader._request(STATUS))
    control = InstalledControl(source, Store(folder), lambda body: owner.call("den_lighting", "adjust_installed", body, response=True))
    return gateway, control

"""Causal, reversible preferences from confirmed occupied-room manual adjustments."""

import hashlib
import json


OWNER_ACTIVITIES = {"reading": "reading", "resting": "resting", "working": "computer_work"}
LESSON_CHANNELS = ("brightness", "kelvin")


def packed(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def key(value):
    return hashlib.sha256(packed(value).encode()).hexdigest()


def context(snapshot, area):
    visit = snapshot.get("visit_id")
    if area not in ("sofa", "desk") or not visit:
        return None
    report = snapshot.get("owner_sofa_report") or {}
    if area == "sofa" and report.get("activity") and report.get("episode"):
        activity, binding = report["activity"], ["report", report["episode"]]
    else:
        people = [p for p in snapshot.get("occupants", ()) if p.get("zone") == area]
        if len(people) != 1:
            return None
        person = people[0]
        activity, binding = person.get("activity"), person.get("episode")
        if not binding or not activity or person.get("position_basis") != "measured":
            return None
    if activity in ("unknown", "unclear", "ambiguous"):
        return None
    return dict(area=area, activity=activity, episode=key([visit, area, activity, binding]))


def desired(channel, before, after):
    """Only coherent, nonzero changes in the requested channel can establish a direction."""
    axis = "warmth" if channel == "kelvin" else "brightness"
    diffs = []
    for socket, old in before.items():
        new = after[socket]
        if channel == "kelvin":
            if not all(r.get("on") and type(r.get("kelvin")) is int for r in (old, new)):
                return axis, None
            delta = old["kelvin"] - new["kelvin"]
        else:
            a, b = [r.get("brightness") if r.get("on") else 0 for r in (old, new)]
            if type(a) is not int or type(b) is not int:
                return axis, None
            delta = b - a
        if delta:
            diffs.append(delta)
    if not diffs or min(diffs) < 0 < max(diffs):
        return axis, None
    directions = ("warmer", "cooler") if axis == "warmth" else ("brighter", "dimmer")
    return axis, directions[0 if diffs[0] > 0 else 1]


def subject_episodes(snapshot, area):
    """A new activity report may change the task, but never reassign a known occupant."""
    return sorted(packed(person.get("episode")) for person in snapshot.get("occupants", ())
                  if person.get("zone") == area and person.get("position_basis") == "measured")


def lesson_levels(levels, axis):
    """Only the learned channel, plus its on/off readback required by the existing scene reader."""
    channel = "kelvin" if axis == "warmth" else "brightness"
    return {socket: {"on": state["on"], channel: state.get(channel)} for socket, state in levels.items()}


class ScenePreferences:
    def __init__(self, trial):
        self.db = trial.db
        with self.db() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS installed_operations(
                    id TEXT PRIMARY KEY, body TEXT NOT NULL, payload TEXT NOT NULL, at REAL NOT NULL,
                    snapshot TEXT NOT NULL, reply TEXT, revision INTEGER);
                CREATE TABLE IF NOT EXISTS scene_experiences(
                    id TEXT PRIMARY KEY, visit TEXT NOT NULL, area TEXT, activity TEXT, axis TEXT, at REAL NOT NULL,
                    available REAL NOT NULL, data TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS scene_experience_scope ON scene_experiences(area,activity,axis,available);
                CREATE TABLE IF NOT EXISTS scene_lessons(
                    id TEXT PRIMARY KEY, experience TEXT, at REAL NOT NULL, data TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS scene_withdrawals(id TEXT PRIMARY KEY, at REAL NOT NULL);
            """)

    def observed(self, db, eid, snapshot, area, channel, starts, ends, source, at, available):
        if (channel not in LESSON_CHANNELS or not starts or starts.keys() != ends.keys()
                or not snapshot.get("visit_id") or at > available):
            return None
        fixtures = {r["socket"]: r for r in snapshot["fixtures"]}
        if any(socket not in fixtures or fixtures[socket].get("fixture_type", "hue") != "hue"
               or not fixtures[socket].get("entity") for socket in ends):
            return None
        installs = {s: fixtures[s]["installation"] for s in ends}
        if not all(installs.values()):
            return None
        scope = context(snapshot, area) or dict(area=area, activity=None, episode=None)
        axis, direction = desired(channel, starts, ends)
        row = dict(
            id=eid,
            visit=snapshot["visit_id"],
            **scope,
            channel=channel,
            axis=axis,
            direction=direction,
            source=source,
            installations=installs,
            levels=ends,
            before=starts,
            sockets=sorted(ends),
        )
        db.execute(
            "INSERT OR IGNORE INTO scene_experiences VALUES(?,?,?,?,?,?,?,?)",
            (eid, row["visit"], area, row["activity"], axis, at, available, packed(row)),
        )
        return row

    @staticmethod
    def lesson(row, scope, kind):
        # Device levels document the experienced example. The direction belongs to the task and target.
        return dict(
            id=key([kind, scope, row["id"]]),
            scope=scope,
            kind=kind,
            area=row["area"],
            activity=row["activity"],
            axis=row["axis"],
            direction=row["direction"],
            installations=row["installations"],
            levels=lesson_levels(row["levels"], row["axis"]) if kind == "explicit" else row["levels"],
        )

    def remember(self, db, row, scope, at):
        lesson = self.lesson(row, scope, "explicit")
        previous = db.execute("SELECT data FROM scene_lessons WHERE experience=?", (row["id"],)).fetchone()
        if previous and json.loads(previous[0]) != lesson:
            raise ValueError("lesson_scope_changed")
        if db.execute("SELECT 1 FROM scene_withdrawals WHERE id=?", (lesson["id"],)).fetchone():
            raise ValueError("lesson_withdrawn")
        db.execute(
            "INSERT OR IGNORE INTO scene_lessons VALUES(?,?,?,?)",
            (lesson["id"], row["id"], at, packed(lesson)),
        )
        return lesson

    def remember_confirmed(self, eid, scope, corrected_activity, state, snapshot, now):
        """Persist one owner-selected task for a real receipt; never send a light command."""
        if (scope not in ("household", "owner") or
                corrected_activity is not None and
                (not isinstance(corrected_activity, str) or corrected_activity not in OWNER_ACTIVITIES)):
            return 400, {"error": "invalid_installed_gesture"}
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            op = db.execute("SELECT * FROM installed_operations WHERE id=?", (eid,)).fetchone()
            data = db.execute("SELECT data FROM scene_experiences WHERE id=?", (eid,)).fetchone()
            if not op or not op["reply"] or not data:
                return 409, {"error": "no_confirmed_experience"}
            reply, body = json.loads(op["reply"]), json.loads(op["body"])
            original, experience = json.loads(op["snapshot"]), json.loads(data[0])
            if (reply.get("status") != "confirmed" or body.get("channel") not in LESSON_CHANNELS
                    or body["channel"] != experience.get("channel") or experience.get("source") != "owner_gesture"
                    or not experience.get("direction")):
                return 409, {"error": "no_confirmed_experience"}
            offered = (reply.get("lesson") or {}).get("scopes", ())
            if scope not in offered:
                return 409, {"error": "beneficiary_not_attributable"}
            activity = OWNER_ACTIVITIES[corrected_activity] if corrected_activity else experience["activity"]
            if not activity:
                return 409, {"error": "activity_required"}
            selected = dict(experience, activity=activity)
            lesson = self.lesson(selected, scope, "explicit")
            previous = db.execute("SELECT id,data FROM scene_lessons WHERE experience=?", (eid,)).fetchone()
            if previous:
                removed = db.execute("SELECT 1 FROM scene_withdrawals WHERE id=?", (previous[0],)).fetchone()
                saved = json.loads(previous[1])
                # Older explicit lessons recorded all readback fields as evidence for one axis.
                saved["levels"] = lesson_levels(saved["levels"], saved["axis"])
                if saved == lesson and not removed:
                    return 200, {"status": "saved", "preference_id": previous[0]}
                return 409, {"error": "lesson_changed"}
            if (not 0 <= now - op["at"] <= 120 or not state.get("available")
                    or state.get("epoch") != body.get("epoch") or not state.get("visit_id")
                    or state["visit_id"] != body.get("visit_id") or state.get("control_revision") != op["revision"]
                    or not experience["visit"] or experience["visit"] != snapshot.get("visit_id")
                    or original.get("visit_id") != experience["visit"] or experience["area"] not in ("sofa", "desk")
                    or state.get("mapping_revision") != body.get("mapping_revision")
                    or snapshot.get("mapping_revision") != original.get("mapping_revision")):
                return 409, {"error": "gesture_context_changed"}
            target = next((item for item in state.get("targets", ()) if item["id"] == body["target"]), None)
            if not target or not target["available"] or body["channel"] not in target["channels"]:
                return 409, {"error": "lights_changed_since_gesture"}
            area = experience["area"]
            current_context = context(snapshot, area)
            if corrected_activity is None or scope == "owner":
                if not current_context or current_context["episode"] != experience["episode"]:
                    return 409, {"error": "gesture_context_changed"}
            elif subject_episodes(original, area) != subject_episodes(snapshot, area):
                return 409, {"error": "gesture_context_changed"}
            fixtures = {f["socket"]: f for f in snapshot["fixtures"]}
            for socket, level in experience["levels"].items():
                fixture = fixtures.get(socket) or {}
                actual = fixture.get("state")
                if (not level or not actual or fixture.get("installation") != experience["installations"][socket]
                        or fixture.get("pending") or any(actual.get(k) != v for k, v in level.items())):
                    return 409, {"error": "lights_changed_since_gesture"}
            self.remember(db, selected, scope, now)
            return 200, {"status": "saved", "preference_id": lesson["id"]}

    def preferences(self, db, at):
        removed = {r[0] for r in db.execute("SELECT id FROM scene_withdrawals WHERE at<=?", (at,))}
        lessons = {}
        explicit_scopes = set()
        for eid, body in db.execute(
            "SELECT id,data FROM scene_lessons WHERE at<=? ORDER BY at DESC,rowid DESC", (at,)
        ):
            if eid not in removed:
                item = json.loads(body)
                group = (item["scope"], item["area"], item["activity"], item["axis"])
                if item["kind"] == "explicit":
                    item["levels"] = lesson_levels(item["levels"], item["axis"])
                    explicit_scopes.add(group)
                    group = (*group, tuple(sorted(item["installations"])))
                lessons.setdefault(group, item)
        excluded_experiences = set()
        for eid, activity, body in db.execute(
                "SELECT e.id,e.activity,l.data FROM scene_experiences e JOIN scene_lessons l "
                "ON e.id=l.experience WHERE l.at<=?", (at,)):
            selected = json.loads(body)
            # A person's private lesson or explicitly corrected task cannot teach the household the original guess.
            if selected["scope"] == "owner" or activity != selected["activity"]:
                excluded_experiences.add(eid)
        visits = {}
        for (body,) in db.execute(
            "SELECT data FROM scene_experiences WHERE available<=? AND activity IS NOT NULL "
            "ORDER BY at DESC,rowid DESC",
            (at,),
        ):
            item = json.loads(body)
            group = ("household", item["area"], item["activity"], item["axis"])
            if (item.get("channel") not in LESSON_CHANNELS or item["id"] in excluded_experiences
                    or not item["direction"] or group in explicit_scopes):
                continue
            by_visit = visits.setdefault(group, {})
            if item["visit"] in by_visit:
                by_visit[item["visit"]][1].add(item["direction"])
            elif len(by_visit) < 3:
                by_visit[item["visit"]] = (item, {item["direction"]})
        for group, by_visit in visits.items():
            if len(by_visit) != 3 or len(set.union(*(entry[1] for entry in by_visit.values()))) != 1:
                continue
            rows = [entry[0] for entry in by_visit.values()]
            trend = self.lesson(rows[0], "household", "trend")
            trend["visits"] = 3
            # Dismissing a trend starts its accumulation anew.
            scope_key = key(["trend-scope", *group])
            last_undo = db.execute(
                "SELECT max(at) FROM scene_withdrawals WHERE id IN "
                "(SELECT id FROM scene_lessons WHERE experience=?) AND at<=?",
                (scope_key, at),
            ).fetchone()[0]
            if last_undo is not None and any(
                db.execute("SELECT available FROM scene_experiences WHERE id=?", (r["id"],)).fetchone()[0]
                <= last_undo
                for r in rows
            ):
                continue
            if trend["id"] not in removed:
                lessons[group] = trend
        return list(lessons.values())

    def undo(self, pref_id, at):
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM scene_withdrawals WHERE id=?", (pref_id,)).fetchone():
                return True
            saved = db.execute("SELECT data FROM scene_lessons WHERE id=? AND at<=?", (pref_id, at)).fetchone()
            item = json.loads(saved[0]) if saved else next(
                (x for x in self.preferences(db, at) if x["id"] == pref_id), None)
            if not item:
                return False
            if item["kind"] == "trend":
                scope_key = key(["trend-scope", item["scope"], item["area"], item["activity"], item["axis"]])
                db.execute(
                    "INSERT OR IGNORE INTO scene_lessons VALUES(?,?,?,?)",
                    (pref_id, scope_key, at, packed(item)),
                )
            db.execute("INSERT INTO scene_withdrawals VALUES(?,?)", (pref_id, at))
            return True

    def policy(self, snapshot):
        at, visit = snapshot["captured_at"], snapshot.get("visit_id")
        with self.db() as db:
            prefs = self.preferences(db, at)
            current = {}
            fixtures = {row["socket"]: row for row in snapshot["fixtures"]}
            # The most recent experienced adjustment supersedes earlier ones on each socket.
            for (body,) in db.execute(
                "SELECT data FROM scene_experiences WHERE visit=? AND available<=? "
                "ORDER BY at DESC,rowid DESC",
                (visit, at),
            ):
                item = json.loads(body)
                own = context(snapshot, item["area"])
                same = not own or item["episode"] is not None and item["episode"] == own["episode"]
                for s in item["sockets"]:
                    if s not in current:
                        current[s] = (
                            item
                            if same and fixtures.get(s, {}).get("installation") == item["installations"][s]
                            else None
                        )
            owner_areas = []
            for pref in prefs:
                if pref["scope"] != "owner":
                    continue
                source = db.execute(
                    "SELECT e.data FROM scene_experiences e JOIN scene_lessons l ON l.experience=e.id "
                    "WHERE l.id=? AND e.visit=?",
                    (pref["id"], visit),
                ).fetchone()
                current_area = context(snapshot, pref["area"])
                if source and current_area and json.loads(source[0])["episode"] == current_area["episode"]:
                    if pref["area"] not in owner_areas:
                        owner_areas.append(pref["area"])
            corrections = []
            for s, item in current.items():
                if item:
                    corrections.append(
                        dict(
                            area=item["area"],
                            activity=item["activity"],
                            episode=item["episode"],
                            channel=item["channel"],
                            sockets=[s],
                            levels={s: item["levels"][s]},
                            source=item["source"],
                            id=item["id"],
                        )
                    )
            return dict(preferences=prefs, corrections=corrections, owner_areas=owner_areas)

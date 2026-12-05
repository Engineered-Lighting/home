#!/usr/bin/env python3
"""Step 4 of the live den view: den-live as an always-on service on LA. systemd starts it (den-live.service); nobody
pastes it.

    /usr/bin/python3.12 -B /opt/den-live/current/tools/den-live/run_service.py --config /etc/den-live/config.json

It's run_local.py's loop without the page: the camera's newest /frame.npz about 5 a second, the detector in its own
process in the detector's venv with no network, den-observe and den-track unedited at their pins on step 2's
registration and your scan's floor padded 1 m, and the people stream on 127.0.0.1:<stream_port> only. The Home
gateway's den-live route passes that stream through to Home.

Its inputs, all from systemd:
- $CREDENTIALS_DIRECTORY (LoadCredential: root-only files on LA that install_la.py copies from this PC's private
  folder): room-model.jsonl (step 2's registration), camera-token.txt (the camera's bearer token) and
  register-receipt.json (the step 2 receipt that registered and qualified it, den-live-register-now-2, which says
  the scan revision its picks were made on and the camera's depth correction its take was made on: a frame with
  another factor or calibration hash is refused, and the status line says to paste register_now.py without --again,
  which records a new take, then install_la.py again). Optionally desk.json (desk.py, den-c12-desk-1): one fixture's
  commands then go to its board through the den home's Home Assistant. Without it, the coordinator is virtual only.
  install_la.py brings it only with --desk, each time: an install without it removes LA's old one.
- $STATE_DIRECTORY (StateDirectory=den-live): live/ holds the tracker's method copy and the detector's log, detector/
  its caches and TEMP. days/<UTC date>/ holds person-state.jsonl, contract 2's den-person-state-1 (each snapshot with
  someone in view, about one a second with nobody, numbers only, with a mono-and-wall anchor; person_state.py), beside
  the ask's asks.jsonl, both kept 14 days, each under its own day's cap (300 MB and 50 MB). No frames and no stills.
- --config, the settings file install.sh writes (/etc/den-live/config.json): camera_url, content_packs (the gateway's
  content-pack folder), site (the den's site, as the gateway names it), venv_python, models and stream_port.

The Qwen ask (ask.py, inference plan step 2) runs here when the settings file has an asks block and the credentials hold
ha-token.txt: only while Frigate's den occupancy reads on and den-live sees someone seated. Without them, or with a block
that's wrong, the ask is off and one journal line says why; the markers go on (README, "The Qwen ask").

It refuses to start with one sentence and exit 3 when an input is missing or doesn't match, and systemd doesn't
restart it (RestartPreventExitStatus=3): a missing credential, a receipt that didn't register the room model's camera
or didn't qualify it, a scan revision other than the one step 2 picked on, or a registration the camera no longer fits. Any other stop exits
2, and systemd starts it again after 10 s. Every 60 s it prints one line of words and counts to the journal, never a
coordinate.

install.sh also runs it once with --write-config, as root, to write that settings file and the unit's drop-in (the
camera's address for IPAddressAllow, and a read-only bind of the content packs), from install_la.py's settings.json
and the running gateway's own environment.
"""
import argparse
import ipaddress
import json
import os
import re
import signal
import stat as stat_bits
import sqlite3
import sys
from pathlib import Path, PurePosixPath
from urllib.parse import urlsplit

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import ask  # noqa: E402  the Qwen ask (inference plan, step 2)
import coordinator_live  # noqa: E402  the den lighting coordinator (coordinator plan, step 3)
import desk  # noqa: E402  the desk switch: one fixture's commands to its board (plan 05, step 05-4)
import hue_overlay  # noqa: E402  the bulbs, through den_lighting, behind the Bulbs switch (plan 04)
import enrichment_link  # noqa: E402  optional exact-frame loopback movement adviser
import ha_link  # noqa: E402  its Home Assistant link
import occupancy  # noqa: E402  Frigate's occupancy, the ask's first gate
import perceive  # noqa: E402
import preview  # noqa: E402
import run_local as rl  # noqa: E402  the loop (serve), the scan's floor, the receipt's revision
import sofa_check as sc  # noqa: E402  say, Stop, the pinned trees' markers
import source  # noqa: E402
from body_rgb import RgbBodyProfile  # noqa: E402

say, Stop, Refusal = sc.say, sc.Stop, rl.Refusal
RELEASE = HERE.parents[1]          # /opt/den-live/releases/<id>: tools/, trees/, models/
TREES_DIR = RELEASE / "trees"
CONFIG_SCHEMA, SETTINGS_SCHEMA = "den-live-service-config-1", "den-live-install-settings-1"
CREDENTIALS = {"room_model": "room-model.jsonl", "token": "camera-token.txt", "receipt": "register-receipt.json"}
MODEL_FILES = ("yolo26s.pt", "rtmpose-m-body7.onnx", "artifact.json")
STATUS_EVERY_S = 60.0
LOG_MAX_BYTES = 10 * 1024 * 1024   # the detector's log is rolled to .1 at a start past this: at most two are kept
GATEWAY = "home-web-gateway"       # tools/install-home-web-gateway-linux.sh's service, as deploy-home-web.sh names it
SITE = re.compile(r"^[a-z0-9-]{1,64}$")
EXIT_REFUSED = 3
MODEL_TOKEN = "model-worker-token.txt"


def enrichment_settings(config, folder):
    """Invalid optional settings disable only this lane; private credentials stay in systemd."""
    block = config.get("enrichment")
    if block is None or (isinstance(block, dict) and block.get("enabled") is False):
        return None, "disabled"
    keys = {"enabled", "port", "profile_file", "frame_root", "duration_s", "frame_access", "frame_group", "dependencies_file"}
    if not isinstance(block, dict) or set(block) - keys or block.get("enabled") is not True:
        return None, "invalid_optional_model_settings"
    if type(block.get("port")) is not int or not 1024 <= block["port"] <= 65535:
        return None, "invalid_optional_model_port"
    if block.get("duration_s", 4) not in (4, 8):
        return None, "invalid_optional_model_duration"
    for key in ("profile_file", "frame_root", "dependencies_file"):
        if not isinstance(block.get(key), str) or not Path(block[key]).is_absolute() or Path(block[key]).is_symlink():
            return None, "invalid_optional_model_path"
    if block.get("frame_access", "owner") not in ("owner", "private_group"):
        return None, "invalid_optional_model_access"
    if block.get("frame_access") == "private_group" and (type(block.get("frame_group")) is not int or block["frame_group"] <= 0):
        return None, "invalid_optional_model_group"
    if folder is None or not (Path(folder) / MODEL_TOKEN).is_file():
        return None, "optional_model_credential_unavailable"
    return dict(block, token_file=str(Path(folder) / MODEL_TOKEN)), None


def walking_settings(block):
    value = block.get("walking")
    if value is not None:
        try:
            import walking
            walking._config(value)
        except (ImportError, ValueError, TypeError, KeyError):
            say("Walking preview is off: its optional configuration is invalid. Reading goes on.")
            return None
    return value


# ---- the settings file -------------------------------------------------------------------------------------------

def camera_address(url):
    """The camera URL's IP address: it must name one, since the unit allows the service that one address only."""
    parts = urlsplit(url if isinstance(url, str) else "")
    try:
        if parts.scheme != "http" or not parts.port or parts.path not in ("", "/") or parts.query:
            raise ValueError
        return ipaddress.ip_address(parts.hostname)
    except (TypeError, ValueError):
        raise Refusal("the camera URL must look like http://<IP address>:<port>") from None


def read_config(path):
    try:
        config = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise Refusal("its settings file %s doesn't read: install it again with install_la.py" % path) from None
    if not isinstance(config, dict) or config.get("schema") != CONFIG_SCHEMA:
        raise Refusal("its settings file isn't %s: install it again with install_la.py" % CONFIG_SCHEMA)
    camera_address(config.get("camera_url"))
    for key in ("content_packs", "venv_python", "models"):
        if not isinstance(config.get(key), str) or not Path(config[key]).is_absolute():
            raise Refusal("its settings file has no absolute %s: install it again with install_la.py" % key)
    if not isinstance(config.get("site"), str) or not SITE.match(config["site"]):
        raise Refusal("its settings file names no den site: install it again with install_la.py")
    port = config.get("stream_port")
    if type(port) is not int or not 1024 <= port <= 65535:
        raise Refusal("its settings file's stream_port isn't a port number")
    return config


HA_TOKEN = "ha-token.txt"       # the den home's Home Assistant: the den-live user's long-lived token (a credential)
DESK_FILE = desk.FILE   # the desk switch's credential (desk.py): brought only by install_la.py --desk
LABELS_SEED = "room-labels.json"   # your PC's labels, brought by install_la.py (a credential): taken once, when LA has none
ENTITY = re.compile(r"^binary_sensor\.[a-z0-9_]{1,80}$")
ZONE = re.compile(r"^[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,2}$")


def asks_settings(config, folder):
    """(the asks block's fixed settings and the token, None) when the settings file sets the Qwen ask up, else (None, why).
    The block: ha_url (the den home's Home Assistant), ha_entity (Frigate's den occupancy sensor), vllm_url (LA's own
    vLLM, on loopback only), and optionally time_zone, backoff_status, ha_ca_file and the switches ask.Settings re-reads.
    A block that's wrong turns the asks off with one sentence; the markers never stop for it."""
    block = config.get("asks")
    if block is None:
        return None, "the settings file doesn't set the Qwen ask up"
    if not isinstance(block, dict):
        return None, "the settings file's asks block isn't one"
    try:
        url, vllm = urlsplit(str(block.get("ha_url") or "")), urlsplit(str(block.get("vllm_url") or ""))
        ha_port, vllm_port = url.port, vllm.port   # urlsplit raises here on a port that isn't one
    except ValueError:
        return None, "its ha_url or vllm_url has a port that isn't one"
    if (url.scheme not in ("http", "https") or not url.hostname or not ha_port or url.username or url.password
            or url.path not in ("", "/") or url.query or url.fragment):
        return None, "its ha_url must look like https://<address>:<port>"
    if not isinstance(block.get("ha_entity"), str) or not ENTITY.match(block["ha_entity"]):
        return None, "its ha_entity must be a binary_sensor's id"
    if (vllm.scheme != "http" or vllm.hostname not in ("127.0.0.1", "localhost") or not vllm_port or vllm.username
            or vllm.path not in ("", "/")):
        return None, "its vllm_url must be LA's own vLLM, http://127.0.0.1:<port>"
    if block.get("time_zone") is not None and not (isinstance(block["time_zone"], str) and ZONE.match(block["time_zone"])):
        return None, "its time_zone isn't a time zone's name"
    for key in ("backoff_status", "ha_ca_file"):
        if block.get(key) is not None and not (isinstance(block[key], str) and Path(block[key]).is_absolute()):
            return None, "its %s isn't an absolute path" % key
    if block.get("ha_ca_file") is not None and not Path(block["ha_ca_file"]).is_file():
        return None, "its ha_ca_file isn't there"
    try:
        token = (Path(folder) / HA_TOKEN).read_text(encoding="utf-8-sig").strip()
    except OSError:
        return None, "the service's Home Assistant token credential (%s) is missing" % HA_TOKEN
    except ValueError:
        return None, "the service's Home Assistant token credential doesn't read"
    if not token or not token.isascii() or any(c.isspace() for c in token):
        return None, "the service's Home Assistant token credential doesn't read"
    return dict(block, token=token), None


FRIGATE_ENTITY = "binary_sensor.den_oak_person_occupancy"   # Frigate's den occupancy in the den home's Home Assistant
VLLM_URL = "http://127.0.0.1:8000"


def ha_address(url):
    """The Home Assistant URL's IP address: it must name one, since the unit allows the service that one address. A
    scoped or IPv4-mapped IPv6 address is refused: systemd's IPAddressAllow wouldn't let it through."""
    try:
        parts = urlsplit(url if isinstance(url, str) else "")
        if (parts.scheme not in ("http", "https") or not parts.port or parts.username or parts.password
                or parts.path not in ("", "/") or parts.query or parts.fragment or "%" in (parts.hostname or "")):
            raise ValueError
        address = ipaddress.ip_address(parts.hostname)
        if getattr(address, "ipv4_mapped", None) or getattr(address, "scope_id", None):
            raise ValueError
        return address
    except (TypeError, ValueError):
        raise Refusal("the den home's Home Assistant address must look like http://<IP address>:<port>") from None


def asks_block(settings, current=None):
    """(the config's asks block, Home Assistant's address) from install_la.py's settings, or (None, None) without one.
    The switches (asks_on, labels_to_qwen and the pace) keep their values from the config being replaced (current),
    when they read there, so a reinstall never turns back on an ask you switched off."""
    given = settings.get("asks")
    if given is None:
        return None, None
    if not isinstance(given, dict):
        raise Refusal("settings.json's asks block isn't one")
    address = ha_address(given.get("ha_url"))
    entity = given.get("ha_entity", FRIGATE_ENTITY)
    if not isinstance(entity, str) or not ENTITY.match(entity):
        raise Refusal("settings.json's ha_entity isn't a binary_sensor's id")
    switches = dict(ask.SETTINGS_KEYS)
    kept = ask.Settings(block=(current or {}).get("asks")) if isinstance((current or {}).get("asks"), dict) else None
    if kept is not None and kept.why is None:
        switches.update({k: kept.values[k] for k in switches})
    block = {"ha_url": given["ha_url"], "ha_entity": entity, "vllm_url": VLLM_URL, **switches}
    return block, address


def asks_starter(fixed, config_path, *, site, state, camera_id):
    """serve()'s asks: Frigate's occupancy read, then the Qwen ask, on the loop's detector."""
    def start(detector):
        """(asker, stop), or None when it can't start: the ask's failure never stops the markers."""
        reader = None
        try:
            reader = occupancy.Occupancy(occupancy.fetcher(fixed["ha_url"], fixed["token"], fixed["ha_entity"],
                                                           cafile=fixed.get("ha_ca_file")))
            asker = ask.Asker(detector=detector, occupancy=reader, post=ask.poster(fixed["vllm_url"]), state=state,
                              site_id=site, camera_id=camera_id, settings=ask.Settings(config_path),
                              backoff=ask.Backoff(fixed.get("backoff_status")), zone=fixed.get("time_zone"))
            reader.start()
        except Exception as exc:  # a type name only: its text could hold the URL
            if reader is not None:
                reader.halt.set()
            say("The Qwen ask is off: it didn't start (%s). The markers go on." % type(exc).__name__)
            return None

        def stop():
            asker.close()
            reader.halt.set()
        say("The Qwen ask is on: only while Frigate sees someone in the den and den-live sees them seated.")
        return asker, stop
    return start


LIGHT = re.compile(r"^light\.[a-z0-9_]{1,80}$")
SENSOR = re.compile(r"^(sensor|switch)\.[a-z0-9_]{1,80}$")


def coordinator_settings(config, fixed, *, credentials=None):
    """(the coordinator block's settings, None) when the settings file sets the coordinator up, else (None, why). The
    block: lights (den_lighting's room lights, one per socket), and optionally utc_offset_h, status_entity,
    switch_entity, and fixtures_file (an absolute path to the fixtures' rows, for the spot). It uses the asks block's Home
    Assistant (ha_url and the ha-token.txt credential): one den-live user and token for both."""
    block = config.get("coordinator")
    if block is None:
        return None, "the settings file doesn't set the coordinator up"
    if not isinstance(block, dict):
        return None, "the settings file's coordinator block isn't one"
    if block.get("preview") is True:
        fixtures, binding, seat = (block.get(key) for key in ("fixtures", "binding", "seat_mark"))
        geometry = block.get("geometry")
        if credentials is not None:
            try:
                geometry = json.loads((credentials / "virtual-fixtures.json").read_text(encoding="utf-8"))
            except (OSError, ValueError):
                return None, "the private registered geometry credential does not read"
            if (not isinstance(geometry, dict) or geometry.get("schema") != "lighting-brain-geometry-1"
                    or geometry.get("physical_commands") is not False):
                return None, "the private registered geometry is not a virtual fixture export"
        if isinstance(geometry, dict) and geometry.get("schema") == "lighting-brain-geometry-1":
            try:
                fixtures = {row["fixture_id"]: row for row in geometry["fixtures"]}
                binding = {"transform_id": block["transform_id"], "scan_revision": geometry["binding"]["content_revision"],
                           "equipment_revision": geometry["equipment_ref"]["revision"],
                           "equipment_digest": geometry["equipment_ref"]["digest"]}
                seat = geometry["zones"]["sofa"]["seat_m"] if seat is None else seat
            except (KeyError, TypeError):
                return None, "the registered geometry export is incomplete"
        if not isinstance(fixtures, dict) or not fixtures or not isinstance(binding, dict):
            return None, "preview needs the registered fixture geometry and binding"
        return {"preview": True, "fixtures": fixtures, "binding": binding, "seat_mark": seat,
                **({"hue_socket_geometry": geometry} if block.get("hue_socket_mapping") is True and geometry else {}),
                "bulbs": block.get("bulbs") is True, "walking": walking_settings(block)}, None
    virtual = block.get("mode") == "virtual"
    if fixed is None and not virtual:
        return None, "it needs the asks block's Home Assistant link (ha_url, and the ha-token.txt credential)"
    lights = block.get("lights")
    if not (isinstance(lights, list) and lights and all(isinstance(e, str) and LIGHT.match(e) for e in lights)
            and len(set(lights)) == len(lights)):
        return None, "its lights must be den_lighting's room lights, light.<name>, each once"
    offset = block.get("utc_offset_h", 0)
    if type(offset) not in (int, float) or not -14 <= offset <= 14:
        return None, "its utc_offset_h must be hours from UTC"
    for key in ("status_entity", "switch_entity"):
        if block.get(key) is not None and not (isinstance(block[key], str) and SENSOR.match(block[key])):
            return None, "its %s isn't an entity id" % key
    fixtures = {}
    fixtures_file = block.get("fixtures_file")
    if virtual and credentials is not None and (credentials / "virtual-fixtures.json").is_file():
        fixtures_file = credentials / "virtual-fixtures.json"
    if fixtures_file is not None:
        try:
            fixtures = json.loads(Path(fixtures_file).read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError):
            return None, "its fixtures_file doesn't read"
        if not isinstance(fixtures, dict):
            return None, "its fixtures_file isn't an object of fixture rows"
    binding = None
    if virtual:
        binding = block.get("virtual_binding")
        if (not isinstance(binding, dict) or set(binding) != {"binding", "equipment_revision", "equipment_digest"}
                or not isinstance(binding["binding"], dict)
                or set(binding["binding"]) != {"content_revision", "registration_version", "manifest_digest",
                                               "frame_digest", "canonical_collision_digest"}
                or not isinstance(binding["binding"]["content_revision"], str)
                or type(binding["binding"]["registration_version"]) is not int
                or type(binding["equipment_revision"]) is not int
                or not all(isinstance(v, str) and re.fullmatch("[0-9a-f]{64}", v)
                           for v in (binding["equipment_digest"], *(binding["binding"][key] for key in
                                     ("manifest_digest", "frame_digest", "canonical_collision_digest"))))
                or not fixtures or len(fixtures) > 16
                or any(not isinstance(row, dict) or row.get("real") is not False for row in fixtures.values())):
            return None, "the virtual fixture list or registration binding is invalid"
    return {"lights": lights, "utc_offset_h": float(offset), "fixtures": fixtures, "virtual_binding": binding,
            "status_entity": block.get("status_entity") or coordinator_live.STATUS_ENTITY,
            "switch_entity": block.get("switch_entity") or coordinator_live.SWITCH_ENTITY}, None


def coordinator_starter(settings, fixed, *, state, tree, credentials=None):
    """serve()'s coordinator: (service, stop), or None when it can't start. Its failure never stops the markers.

    With the desk.json credential (desk.py, plan 05 §3.6), one fixture's commands also go to its board through the den
    home's Home Assistant, on the asks block's link. Without it, virtual only: no Home Assistant write client."""
    def start():
        if settings.get("preview") is not True:
            return None
        fixtures = settings["fixtures"]
        try:
            mapping = desk.load(credentials, fixtures)
        except desk.DeskError as exc:
            say("The lighting coordinator is off: %s. The markers go on." % exc)
            return None
        if mapping is not None:
            if fixed is None or not fixed.get("token"):
                say("The lighting coordinator is off: the desk needs the asks block's Home Assistant link (ha_url, and "
                    "the ha-token.txt credential). The markers go on.")
                return None
            fid = mapping["fixture_id"]
            fixtures = {**fixtures, fid: dict(fixtures[fid], profile=mapping["profile"])}
        attached = overlay = None
        # The bulbs (plan 04): only with the block's own `bulbs: true` (a stale hue_overlay flag opens nothing) and the
        # asks block's Home Assistant link. It reads den_lighting's status; it sends only while Bulbs is On.
        bulbs = settings.get("bulbs") is True and fixed is not None and bool(fixed.get("token"))
        if settings.get("bulbs") is True and not bulbs:
            say("The bulbs stay den_lighting's: bulbs needs the asks block's Home Assistant link. The spots go on.")
        try:
            core, learn = coordinator_live.load_core(tree)
            service = preview.Preview(core, state=state, fixtures=fixtures,
                                      binding=settings["binding"], seat_mark=settings["seat_mark"],
                                      walking=settings.get("walking"))
            if settings.get("hue_socket_geometry") and fixed:
                try:
                    import installed_control_source
                    manual = installed_control_source.configure(settings["hue_socket_geometry"], service.folder,
                                                                 fixed, credentials)
                    if manual:
                        service.installed_gateway_key, service.installed_control = manual
                except (ImportError, ValueError, KeyError, OSError, TypeError, sqlite3.Error):
                    say("Installed manual controls are unavailable. The coordinator continues.")
            if mapping is not None:
                attached = desk.attach(service, mapping, fixed)
            if bulbs:
                # Reads den_lighting's status always; sends only while the Bulbs switch is On (default Off).
                session = ha_link.HaSession(fixed["ha_url"], fixed["token"], cafile=fixed.get("ha_ca_file"))
                overlay = hue_overlay.HueOverlay(core, learn, hue_overlay.ReadOnly(session), service.lighting_context,
                                                 state, sending=service.bulbs_switch, desired=service.bulb_desired,
                                                 writer=session)
                service.hue = overlay
            service.start()
            if overlay is not None:
                overlay.start()
        except Exception as exc:   # a type name only: its text could hold the URL
            for part in (attached, overlay):
                if part is not None:
                    part.close()
            say("The lighting coordinator is off: it didn't start (%s). The markers go on." % type(exc).__name__)
            return None
        if overlay is not None:
            say("The bulbs: planned from den_lighting's status, and sent only while Bulbs is On (it starts Off).")
        if attached is None and overlay is None:
            return service, service.close
        if attached is None:
            def stop_bulbs():
                service.close()
                overlay.close()
            return service, stop_bulbs
        say("The desk: %s's commands go to its board through Home Assistant%s." % (
            mapping["fixture_id"], "" if mapping["light"] else ", dark (light false: the spot stays at level 0)"))

        def stop():
            service.close()
            attached.close()
            if overlay is not None:
                overlay.close()
        return service, stop
    return start


def gateway_packs(pid, proc=Path("/proc")):
    """The content-pack folder the running gateway serves, from its own environment and working folder, as server.mjs
    finds it: HOME_CONTENT_PACKS_DIR, else <HOME_WEB_APARTMENT_ASSETS_DIR's parent>/home-content, else
    <checkout>/app/data/home-content. None when the gateway isn't running or can't be read."""
    if not isinstance(pid, int) or pid <= 0:
        return None
    try:
        raw = (proc / str(pid) / "environ").read_bytes()
        cwd = Path(os.readlink(proc / str(pid) / "cwd"))
    except OSError:
        return None
    return packs_from(dict(item.split("=", 1) for item in raw.decode("utf-8", "replace").split("\0") if "=" in item), cwd)


def packs_from(env, cwd):
    """server.mjs's CONTENT_PACKS_DIR, from the gateway's environment and its working folder (the checkout)."""
    if env.get("HOME_CONTENT_PACKS_DIR"):
        return Path(os.path.normpath(cwd / env["HOME_CONTENT_PACKS_DIR"]))
    assets = cwd / env["HOME_WEB_APARTMENT_ASSETS_DIR"] if env.get("HOME_WEB_APARTMENT_ASSETS_DIR") else cwd / "app" / "data" / "apartment"
    return Path(os.path.normpath(assets.parent / "home-content"))


def service_cant_read(packs, site, stat=os.stat):
    """The first folder or file under packs that the service's dynamic user couldn't read through its read-only bind, or
    None. That user is neither owner nor group of the owner's files, so the "other" bits are what count: search (x) on
    each folder from packs down to the floor file, read (r) on each file run_local.scan_floor reads (ACTIVE, the active
    pack's content-pack.json, its floor asset). Folders above packs don't count: the bind brings packs itself into the
    service's view, so a home folder that's 0750 is no matter. Raises Refusal when the pack itself doesn't read."""
    site_dir = Path(packs) / site
    try:
        revision = (site_dir / "ACTIVE").read_text(encoding="utf-8").strip()
        manifest = json.loads((site_dir / revision / "content-pack.json").read_text(encoding="utf-8"))
        asset = Path(manifest["assets"]["floor.json"]["path"])
    except (OSError, ValueError, KeyError, TypeError):
        raise Refusal("the den's active pack has no floor.json in its manifest: deploy Home with the den's pack first") from None
    if not revision or asset.is_absolute() or ".." in asset.parts or ".." in Path(revision).parts:
        raise Refusal("the den's active pack names a floor file outside itself")
    pack = site_dir / revision
    folders = [Path(packs), site_dir, pack, *[pack / Path(*asset.parts[:n]) for n in range(1, len(asset.parts))]]
    files = [site_dir / "ACTIVE", pack / "content-pack.json", pack / asset]
    for path, bit in [*((f, stat_bits.S_IXOTH) for f in folders), *((f, stat_bits.S_IROTH) for f in files)]:
        try:
            mode = stat(path).st_mode
        except OSError:
            return path
        if not mode & bit:
            return path
    return None


def write_config(*, settings_path, gateway_pid, venv_python, models, out, dropin, stream_port=rl.STREAM_PORT, proc=Path("/proc"),
                 stat=os.stat):
    """install.sh's step: the service's settings file and its unit drop-in, from install_la.py's settings.json."""
    try:
        settings = json.loads(Path(settings_path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise Refusal("settings.json beside install.sh doesn't read") from None
    if not isinstance(settings, dict) or settings.get("schema") != SETTINGS_SCHEMA:
        raise Refusal("settings.json isn't %s" % SETTINGS_SCHEMA)
    address = camera_address(settings.get("camera_url"))
    site = settings.get("site")
    if not isinstance(site, str) or not SITE.match(site):
        raise Refusal("settings.json names no den site")
    packs = Path(settings["content_packs"]) if settings.get("content_packs") else gateway_packs(gateway_pid, proc)
    if packs is None:
        raise Refusal("the Home gateway (%s) isn't running, so its content-pack folder isn't known: start it, or deploy "
                      "Home first" % GATEWAY)
    if not packs.is_absolute() or re.search(r"\s", str(packs)):
        raise Refusal("the gateway's content-pack folder must be an absolute path without spaces, for the unit's bind")
    if not (packs / site / "ACTIVE").is_file():
        raise Refusal("the gateway's content-pack folder holds no active den pack: deploy Home with the den's pack first")
    blocked = service_cant_read(packs, site, stat)
    if blocked is not None:
        raise Refusal("the den-live service's own user couldn't read %s through its read-only bind: give other users read "
                      "access to it (chmod o+rX %s); the installer leaves your files as they are" % (blocked, blocked))
    try:
        current = json.loads(Path(out).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        current = None
    block, ha = asks_block(settings, current if isinstance(current, dict) else None)
    config = {"schema": CONFIG_SCHEMA, "camera_url": settings["camera_url"], "content_packs": str(packs), "site": site,
              "venv_python": str(venv_python), "models": str(models), "stream_port": int(stream_port),
              **({"asks": block} if block else {})}
    body_rgb = settings.get("body_rgb")   # an install without a profile turns the figure off
    if body_rgb is not None:
        config["body_rgb"] = body_rgb
    if "coordinator" in settings:
        config["coordinator"] = settings["coordinator"]
    elif isinstance(current, dict) and "coordinator" in current:
        config["coordinator"] = current["coordinator"]
    # Enrichment requires this install's explicit settings. An omitted block
    # disables it; a reinstall must not silently retain a GPU experiment.
    if "enrichment" in settings:
        config["enrichment"] = settings["enrichment"]
    enrichment = config.get("enrichment")
    if isinstance(enrichment, dict) and enrichment.get("enabled") is True:
        # Validate the systemd-facing paths before writing either config file.
        enrichment_dropin(enrichment)
    seed = settings.get("labels_seed") is True
    coordinator = config.get("coordinator") or {}
    preview_geometry = isinstance(coordinator, dict) and coordinator.get("preview") is True
    if preview_geometry:
        # The bulbs (plan 04): only from this install's own settings (`bulbs: true`), never kept from the last one, and
        # only with the Qwen ask's Home Assistant link. Even then it sends nothing until the owner turns Bulbs On.
        own = settings.get("coordinator")
        bulbs = isinstance(own, dict) and own.get("preview") is True and own.get("bulbs") is True and ha is not None
        config["coordinator"] = {"preview": True, "transform_id": coordinator.get("transform_id"), "hue_overlay": False,
                                 **({"hue_socket_mapping": True} if isinstance(own, dict) and own.get("hue_socket_mapping") is True else {}),
                                 **({"walking": own["walking"]} if isinstance(own, dict) and "walking" in own else {}),
                                 **({"bulbs": True} if bulbs else {})}
    # The desk (desk.py): only from this install's own settings, never kept from the last one, and only with this
    # install's preview and Home Assistant link, which its commands go through.
    desk_on = settings.get("desk") is True
    own = settings.get("coordinator")
    if desk_on and not (isinstance(own, dict) and own.get("preview") is True and ha is not None):
        raise Refusal("settings.json maps the desk, but the desk needs this install's preview and the Qwen ask's Home "
                      "Assistant link")
    for path, text in ((Path(out), json.dumps(config, indent=1) + "\n"),
                       (Path(dropin), dropin_text(address, packs, ha, seed, preview_geometry, desk_on, enrichment))):
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_name(path.name + ".part")
        part.write_text(text, encoding="utf-8", newline="\n")
        os.chmod(part, 0o644)
        os.replace(part, path)
    return config


def enrichment_dropin(block):
    if not isinstance(block, dict) or block.get("enabled") is not True:
        return []
    paths = []
    for key in ("frame_root", "dependencies_file", "profile_file"):
        value = block.get(key)
        # No unit specifiers, quoting, control characters or writable broad
        # roots. This is a separately provisioned input-only namespace.
        if (not isinstance(value, str) or not re.fullmatch(r"/(?:[A-Za-z0-9_.-]+/)+[A-Za-z0-9_.-]+", value)
                or ".." in value.split("/") or len(value.split("/")) < 4):
            raise Refusal("optional model paths must name dedicated local input/profile paths")
        paths.append(value)
    frames, source_file, profile_file = paths
    if (PurePosixPath(source_file).parent == PurePosixPath(frames) or PurePosixPath(frames) in PurePosixPath(profile_file).parents
            or PurePosixPath(source_file).parent in PurePosixPath(profile_file).parents
            or frames.startswith("/etc/") or source_file.startswith("/etc/")):
        raise Refusal("optional model inputs need separate scoped directories")
    if block.get("frame_access") != "private_group" or type(block.get("frame_group")) is not int or block["frame_group"] <= 0:
        raise Refusal("separate model service inputs require an explicitly provisioned private group")
    return ["LoadCredential=%s:/etc/den-live/private/%s" % (MODEL_TOKEN, MODEL_TOKEN),
            "SupplementaryGroups=%d" % block["frame_group"],
            "ReadWritePaths=%s %s" % (frames, str(PurePosixPath(source_file).parent)),
            "BindReadOnlyPaths=%s" % profile_file]


def dropin_text(address, packs, ha=None, labels_seed=False, preview_geometry=False, desk=False, enrichment=None):
    """The unit's local settings: the one camera address it may reach, and the content packs, read only. With the packs
    under /home or /root, ProtectHome=tmpfs hides the homes as ProtectHome=yes does, but lets that one bind through.
    With the Qwen ask set up (ha: Home Assistant's address), that address too, and the Home Assistant token credential,
    which only then must exist. With labels brought from your PC (labels_seed), their credential, which then must exist.
    With the desk mapped (desk), the desk.json credential, which then must exist."""
    lines = ["# Written by den-live's install.sh from this host's settings. Not in git.", "[Service]",
             "IPAddressAllow=%s" % address, "BindReadOnlyPaths=%s" % packs]
    if ha is not None:
        lines += ["IPAddressAllow=%s" % ha, "LoadCredential=%s:/etc/den-live/private/%s" % (HA_TOKEN, HA_TOKEN)]
    if labels_seed:
        lines.append("LoadCredential=%s:/etc/den-live/private/%s" % (LABELS_SEED, LABELS_SEED))
    if preview_geometry:
        lines.append("LoadCredential=virtual-fixtures.json:/etc/den-live/private/virtual-fixtures.json")
    if desk:
        lines.append("LoadCredential=%s:/etc/den-live/private/%s" % (DESK_FILE, DESK_FILE))
    lines.extend(enrichment_dropin(enrichment))
    if packs.parts[1:2] in (("home",), ("root",)):
        lines.append("ProtectHome=tmpfs")
    return "\n".join(lines) + "\n"


# ---- the service -------------------------------------------------------------------------------------------------

def release_trees(trees_dir=None):
    """The pinned trees in the unpacked release, found by their .complete markers, never by git."""
    out = {}
    for key in rl.TREES:
        tree = sc.archived(trees_dir or TREES_DIR, key)
        if tree is None:
            raise Refusal("the release has no whole %s tree at its pin: install it again with install_la.py" % key)
        out[key] = tree
    return out


def credentials(env):
    # systemd lists several state folders with ":" between them; there's one here. (os.pathsep: a Windows test's path
    # has a drive letter's colon in it.)
    folder, state = env.get("CREDENTIALS_DIRECTORY"), (env.get("STATE_DIRECTORY") or "").split(os.pathsep)[0]
    if not folder or not state:
        raise Refusal("run it as the den-live service: systemd gives it $CREDENTIALS_DIRECTORY and $STATE_DIRECTORY. On "
                      "this PC, paste run_local.py instead")
    if not Path(folder).is_absolute() or not Path(state).is_absolute():
        raise Refusal("$CREDENTIALS_DIRECTORY and $STATE_DIRECTORY must be absolute folders, as systemd gives them")
    paths = {key: Path(folder) / name for key, name in CREDENTIALS.items()}
    for key, path in paths.items():
        if not path.is_file():
            raise Refusal("the service's %s credential (%s) is missing: paste install_la.py again" % (key.replace("_", " "), path.name))
    return paths, Path(state)


def seed_labels(env, folder):
    """Your PC's labels, brought by install_la.py as the room-labels.json credential: copied into the service's own
    labels folder once, only while it holds none, so you label once on your PC and Home saves to LA from then on. A
    seed that doesn't read is left alone and said once; den-live starts with no labels. True when it copied."""
    credentials_dir = env.get("CREDENTIALS_DIRECTORY")
    seed, target = (Path(credentials_dir) / LABELS_SEED if credentials_dir else None), Path(folder) / rl.room_labels.FILE
    if seed is None or not seed.is_file() or target.exists():
        return False
    try:
        doc, reason = rl.room_labels.validate(json.loads(seed.read_text(encoding="utf-8")))
    except (OSError, ValueError):
        doc, reason = None, "unreadable"
    if doc is None:
        say("The labels that came from your PC don't read (%s); den-live starts with none." % reason)
        return False
    part = target.with_name(target.name + ".new")
    part.write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8")
    os.replace(part, target)
    say("Your PC's %d labels are den-live's now; label and save in Home from here on." % len(doc["labels"]))
    return True


def roll(log):
    try:
        if log.stat().st_size > LOG_MAX_BYTES:
            os.replace(log, log.with_name(log.name + ".1"))
    except OSError:
        pass


def run(*, config_path, env=None, until=None, status_every_s=STATUS_EVERY_S, trees=None, camera_id=rl.CAMERA_ID,
        require_correction=None, body_input=None):
    """camera_id and require_correction are the tests' (the den simulation's renders are camera den-virtual, with no
    depth_correction record); the service uses den-oak and the method file's rule."""
    env = os.environ if env is None else env
    paths, state = credentials(env)
    config = read_config(config_path)
    trees = trees or release_trees()
    if not Path(config["venv_python"]).is_file():
        raise Refusal("the detector's venv isn't at %s: install it again with install_la.py" % config["venv_python"])
    if not all((Path(config["models"]) / name).is_file() for name in MODEL_FILES):
        raise Refusal("the detector's models aren't all in %s: install it again with install_la.py" % config["models"])
    try:
        receipt = json.loads(paths["receipt"].read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise Refusal("the service's receipt credential doesn't read: paste install_la.py again") from None
    body_profile = None
    if body_input is None and config.get("body_rgb") is not None:
        try:
            body_profile = RgbBodyProfile.from_config(config["body_rgb"], receipt)
        except (TypeError, KeyError, ValueError, OverflowError):
            say("The RGB figure profile is unavailable or does not match this registration. Markers remain available.")
    take = rl.den_take(trees["observe"])
    try:
        token = take.read_token(paths["token"])
    except take.Refused:
        raise Refusal("the service's camera token credential doesn't read: paste install_la.py again") from None
    try:
        camera = source.camera_client(take, config["camera_url"], token, body_timing=body_profile is not None)
    except take.Refused as exc:
        raise Refusal(str(exc)) from None

    def registration(transform_id):   # the receipt credential: it must have registered the room model's camera, qualified
        try:
            return rl.qualified_registration(receipt, transform_id)
        except ValueError as exc:
            raise Refusal("%s: paste register_now.py, then install_la.py again" % exc) from None

    live = state / "live"
    live.mkdir(parents=True, exist_ok=True)
    roll(live / "detector.log")
    # The den's labels: kept in the service's own state, read and saved through the gateway's den-live route.
    (state / "labels").mkdir(parents=True, exist_ok=True)
    seed_labels(env, state / "labels")
    fixed, why = asks_settings(config, paths["room_model"].parent)
    if fixed is None:
        say("The Qwen ask is off: %s." % why)
    starter = None if fixed is None else asks_starter(fixed, config_path, site=config["site"], state=state, camera_id=camera_id)
    held = Path(env["CREDENTIALS_DIRECTORY"]) if env.get("CREDENTIALS_DIRECTORY") else None
    lighting, why = coordinator_settings(config, fixed, credentials=held)
    if lighting is None:
        say("The lighting coordinator is off: %s." % why)
    coordinator = (coordinator_starter(lighting, fixed, state=state, tree=trees["coordinator"], credentials=held)
                   if lighting and lighting.get("preview") else None)
    enrichment, why = enrichment_settings(config, held)
    if enrichment is None and why != "disabled":
        say("Movement intent is off: %s. The markers go on." % why)
    return rl.serve(trees=trees, take=take, camera=camera, room_model=paths["room_model"], camera_id=camera_id,
                    require_correction=require_correction,
                    floor=None, packs=config["content_packs"], site=config["site"], registration=registration, state=live,
                    detector_argv=[config["venv_python"], "-B", str(HERE / "detect_worker.py"), "--tools-root",
                                   str(trees["observe"]), "--state", str(state / "detector"), "--models", config["models"]],
                    stream_port=config["stream_port"], busy="is another den-live still running?", until=until,
                    status_every_s=status_every_s, labels=rl.room_labels.Store(state / "labels", say=say),
                    asks=starter, coordinator=coordinator, body_input=body_input, body_profile=body_profile,
                    enrichment=enrichment,
                    native_motion_clock=bool(lighting and isinstance(lighting.get("walking"), dict)
                                             and lighting["walking"].get("mode") in ("shadow", "virtual")),
                    person_log=state,   # den-person-state-1, in state/days/<UTC date>/ beside the ask's asks.jsonl
                    reinstall=True)   # another correction: register_now.py without --again, then install_la.py


def stopping(_signum, _frame):
    raise KeyboardInterrupt   # systemd's stop: unwind, so the detector, the stream and the source close in order


def main(argv=None, *, env=None, until=None, status_every_s=STATUS_EVERY_S, trees=None, **test):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--config", default="/etc/den-live/config.json")
    parser.add_argument("--write-config", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--settings", help=argparse.SUPPRESS)
    parser.add_argument("--gateway-pid", type=int, default=0, help=argparse.SUPPRESS)
    parser.add_argument("--venv-python", help=argparse.SUPPRESS)
    parser.add_argument("--models", help=argparse.SUPPRESS)
    parser.add_argument("--dropin", help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    try:
        if args.write_config:
            config = write_config(settings_path=args.settings, gateway_pid=args.gateway_pid, venv_python=args.venv_python,
                                  models=args.models, out=args.config, dropin=args.dropin)
            say("Settings written: the camera, the den's content packs, the venv, the models, stream port %d." % config["stream_port"])
            return 0
        signal.signal(signal.SIGTERM, stopping)
        run(config_path=args.config, env=env, until=until, status_every_s=status_every_s, trees=trees, **test)
        return 0
    except Refusal as exc:
        say("den-live: refused: %s." % str(exc).rstrip("."))
        return EXIT_REFUSED
    except (Stop, perceive.Stop) as exc:
        say("den-live: stopped: %s. systemd starts it again in 10 s." % str(exc).rstrip("."))
        return 2
    except KeyboardInterrupt:
        say("den-live: stopped.")
        return 0
    except Exception as exc:  # a type name only: its text could quote what it read
        say("den-live: stopped (%s). systemd starts it again in 10 s." % type(exc).__name__)
        return 2


if __name__ == "__main__":
    sys.exit(main())

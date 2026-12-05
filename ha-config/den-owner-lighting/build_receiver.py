"""Assemble an offline HA component from the reviewed receiver source and owner-control updates."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import zipfile

HERE = Path(__file__).resolve().parent
OVERLAYS = {"installed_control.py", "sofa_brightness.py"}


def component_archive(source):
    manifest = json.loads((HERE / "upstream.json").read_text(encoding="utf-8"))
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as target:
        for name, digest in sorted(manifest["runtime_sha256"].items()):
            data = (source / name).read_bytes().replace(b"\r\n", b"\n")
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError(f"{name} differs from receiver {manifest['revision']}")
            if name in OVERLAYS:
                data = (HERE / "receiver" / name).read_bytes().replace(b"\r\n", b"\n")
            entry = zipfile.ZipInfo(f"custom_components/den_lighting/{name}")
            target.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED)
    return archive.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="reviewed upstream den_lighting component directory")
    parser.add_argument("output", type=Path, help="new local zip file")
    args = parser.parse_args()
    content = component_archive(args.source)
    with args.output.open("xb") as target:
        target.write(content)


if __name__ == "__main__":
    main()

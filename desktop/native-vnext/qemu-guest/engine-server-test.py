"""A server's engine images, unpacked by the guest's own engine-prepare.py: `sudo python3 -I
engine-server-test.py ARCHIVE...`.

Each ARCHIVE is one engine image as `skopeo copy docker://<reference> docker-archive:<ARCHIVE>`
writes it, pulled by the digest the server release's container-images.json names. Each is made into
the one combined tar the host attaches (every layer begins with the layer marker), then unpacked
with `unpack` from the engine-prepare.py next to this file, which release-guest-test.rb copies out
of the guest image under test. An image passes when it unpacks with no refusal and its command's
program is in the unpacked root. Linux, as root (the unpacked files are root's).
"""

import importlib.util
import json
import os
import posixpath
import shutil
import sys
import tarfile
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("engine_prepare", os.path.join(HERE, "engine-prepare.py"))
assert spec is not None and spec.loader is not None
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)

LAYER_MARKER = ".wh..wh..layer"


def combine(archive, out):
    """The image's layers, lowest first, in one tar, each after the layer marker."""
    with tarfile.open(archive, "r:") as image:
        manifest = json.load(image.extractfile("manifest.json"))
        if len(manifest) != 1:
            raise SystemExit(f"{archive}: holds {len(manifest)} images, not one")
        config = json.load(image.extractfile(manifest[0]["Config"]))
        with tarfile.open(out, "w", format=tarfile.PAX_FORMAT) as combined:
            for name in manifest[0]["Layers"]:
                marker = tarfile.TarInfo(LAYER_MARKER)
                marker.mode = 0o644
                combined.addfile(marker)
                with tarfile.open(fileobj=image.extractfile(name), mode="r|*") as layer:
                    for member in layer:
                        combined.addfile(member, layer.extractfile(member) if member.isreg() else None)
    return config.get("config") or {}


def program_in(root, config):
    """The command's program, found in the unpacked root as the engine would find it."""
    words = (config.get("Entrypoint") or []) + (config.get("Cmd") or [])
    if not words:
        return None, "the image names no command"
    program = words[0]
    if program.startswith("/"):
        candidates = [program]
    else:
        path = next((e.split("=", 1)[1] for e in config.get("Env") or [] if e.startswith("PATH=")),
                    "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")
        candidates = [posixpath.join(folder, program) for folder in path.split(":")]
    for candidate in candidates:
        if os.path.lexists(os.path.join(root, candidate.lstrip("/"))):
            return candidate, None
    return None, f"{program} is not in the unpacked root"


def main(archives):
    if not archives:
        raise SystemExit("usage: engine-server-test.py ARCHIVE...")
    if os.geteuid() != 0:
        raise SystemExit("engine-server-test.py needs root")
    failed = 0
    for archive in archives:
        work = tempfile.mkdtemp(prefix="openbot-engine-server-")
        try:
            disk = os.path.join(work, "engine.tar")
            config = combine(archive, disk)
            root = os.path.join(work, "root")
            try:
                engine.unpack(disk, os.path.getsize(disk), root)
            except engine.Refused as error:
                failed += 1
                print(f"FAIL {os.path.basename(archive)}: refused: {error}")
                continue
            program, problem = program_in(root, config)
            if problem:
                failed += 1
                print(f"FAIL {os.path.basename(archive)}: {problem}")
            else:
                print(f"PASS {os.path.basename(archive)}: unpacked, its command {program} is there")
        finally:
            shutil.rmtree(work, ignore_errors=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

"""A model provider's own answers, recorded from it once and replayed by aimock, for Python tests.

No test calls a real model provider. A test that holds a provider's own behaviour (a cache read, a
refusal's words) replays answers recorded from that provider through aimock (`@copilotkit/aimock`,
CopilotKit's mock LLM server, the version the repository's package.json pins), on 127.0.0.1, strict:
a request the recording never saw is answered 503 `no_fixture_match` instead of anything else.

aimock runs on Bun, which every test job has. From the repository root it is the installed package;
where the root's packages are not installed (a harness's own test job), Bun fetches that version.

`bun scripts/record-model-fixtures.ts` records a fixture again, by hand, outside CI: it runs the same
test with `OPENBOT_AIMOCK_RECORDING` naming its recording aimock, which this then hands out instead.
"""

import contextlib
import json
import os
import shutil
import socket
import subprocess
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _version() -> str:
    package = json.loads((ROOT / "package.json").read_text())
    return package["devDependencies"]["@copilotkit/aimock"]


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@contextlib.contextmanager
def recorded(fixture: Path):
    """aimock replaying `fixture`, or the recorder when one is running: its address."""
    recording = (os.environ.get("OPENBOT_AIMOCK_RECORDING") or "").strip()
    if recording:
        yield recording
        return
    bun = shutil.which("bun")
    if not bun:
        raise RuntimeError("aimock runs on Bun, and no `bun` is on PATH: install it from https://bun.sh")
    port = _free_port()
    process = subprocess.Popen(
        [
            bun,
            "x",
            "--package",
            f"@copilotkit/aimock@{_version()}",
            "llmock",
            "--strict",
            "--fixtures",
            str(fixture),
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--log-level",
            "warn",
        ],
        cwd=ROOT,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    url = f"http://127.0.0.1:{port}"
    deadline = time.monotonic() + 120
    try:
        while True:
            try:
                with urllib.request.urlopen(f"{url}/health", timeout=1):
                    break
            except OSError:
                if process.poll() is not None:
                    raise RuntimeError(
                        f"aimock exited {process.returncode}: {process.stderr.read().decode()[-2000:]}"
                    ) from None
                if time.monotonic() > deadline:
                    raise
                time.sleep(0.2)
        yield url
    finally:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()

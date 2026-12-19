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
import queue
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _version() -> str:
    package = json.loads((ROOT / "package.json").read_text())
    return package["devDependencies"]["@copilotkit/aimock"]


_LISTENING = re.compile(r"listening on (http://127\.0\.0\.1:\d+)")


def _drain(stream, lines: "queue.Queue[str]") -> None:
    """Reads aimock's output to the end, so it never blocks on a full pipe."""
    for line in stream:
        lines.put(line)
    lines.put("")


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
    # Port 0: aimock binds a free port itself and names it in its first line, so no port is
    # probed and handed over (another process could take it in between).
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
            "0",
            "--log-level",
            "info",
        ],
        cwd=ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    lines: "queue.Queue[str]" = queue.Queue()
    threading.Thread(target=_drain, args=(process.stdout, lines), daemon=True).start()
    # The first start may download aimock.
    deadline = time.monotonic() + 120
    seen: list[str] = []
    try:
        url = None
        while url is None:
            try:
                line = lines.get(timeout=max(0.1, deadline - time.monotonic()))
            except queue.Empty:
                raise RuntimeError(f"aimock did not start in 120 seconds: {''.join(seen)[-2000:]}") from None
            if line == "":
                process.wait()
                raise RuntimeError(f"aimock exited {process.returncode}: {''.join(seen)[-2000:]}")
            seen.append(line)
            match = _LISTENING.search(line)
            if match:
                url = match.group(1)
        yield url
    finally:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()

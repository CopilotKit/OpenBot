"""aimock, CopilotKit's mock model server, for the Python tests: every model answer a test needs.

No test calls a real model provider, and none answers as one from a server of its own: a model's
answers come from aimock (`@copilotkit/aimock`), strict, so a request no fixture answers is refused
(503) rather than answered. aimock answers in each provider's own wire format, and refuses what the
real APIs refuse: a Claude thinking block it never signed, changed, or sent after a changed
conversation, and a stateless Responses request that sends a reasoning item back without the
encrypted content it was given (https://aimock.copilotkit.dev).

The TypeScript tests import the package the repository pins (package.json); these run its command
line at the same version, from `scripts/aimock-install` (its own lock, aimock alone, which CI
installs for the Python harness jobs), the repository root's install, or `OPENBOT_AIMOCK_CLI`.
"""

import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import urllib.request
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

ROOT = Path(__file__).resolve().parents[1]


def cli() -> Path:
    """aimock's command line, from the pinned install."""
    named = os.environ.get("OPENBOT_AIMOCK_CLI")
    if named:
        candidates = [Path(named)]
    else:
        tail = Path("node_modules") / "@copilotkit" / "aimock" / "dist" / "cli.js"
        candidates = [ROOT / "scripts" / "aimock-install" / tail, ROOT / tail]
    for path in candidates:
        if path.is_file():
            return path
    raise RuntimeError(
        f"aimock is not installed at {candidates[0]}: run `bun install --frozen-lockfile` in "
        "scripts/aimock-install (or at the repository root), or set OPENBOT_AIMOCK_CLI to an "
        "installed @copilotkit/aimock's dist/cli.js"
    )


class Aimock:
    """A running aimock: its address, and what it received."""

    def __init__(self, url: str):
        self.url = url

    def journal(self) -> list[dict[str, Any]]:
        """Every request aimock received, oldest first, each with `requestBody`: the body as the
        client sent it."""
        with urllib.request.urlopen(f"{self.url}/__aimock/journal", timeout=10) as response:
            return json.loads(response.read())


@contextmanager
def aimock(fixtures: list[dict[str, Any]]) -> Iterator[Aimock]:
    """aimock serving `fixtures` (aimock's fixture format), strict, on a free local port."""
    node = shutil.which("node") or shutil.which("bun")
    if node is None:
        raise RuntimeError("aimock runs on Node.js (or Bun), and neither is on PATH")
    with tempfile.TemporaryDirectory(prefix="aimock-") as folder:
        path = Path(folder) / "fixtures.json"
        path.write_text(json.dumps({"fixtures": fixtures}))
        process = subprocess.Popen(
            [
                node,
                str(cli()),
                *("--host", "127.0.0.1", "--port", "0", "--fixtures", str(path), "--strict"),
                # Every request kept whole in the journal: a test reads what its Bot sent, and a
                # coding agent's prompt and tools alone come to more than aimock's 64 KB default.
                *("--journal-body-cap", "0"),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        output: list[str] = []
        address: list[str] = []
        ready = threading.Event()

        def read() -> None:
            assert process.stdout is not None
            for line in process.stdout:
                output.append(line)
                found = re.search(r"listening on (http://\S+)", line)
                if found and not address:
                    address.append(found.group(1).rstrip("/"))
                    ready.set()
            ready.set()

        threading.Thread(target=read, daemon=True).start()
        try:
            if not ready.wait(30) or not address:
                raise RuntimeError("aimock did not start:\n" + "".join(output))
            yield Aimock(address[0])
        finally:
            process.terminate()
            try:
                process.wait(10)
            except subprocess.TimeoutExpired:
                process.kill()

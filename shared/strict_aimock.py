"""A strict aimock for the Python Bots' tests: the provider as it refuses, not as it forgives.

aimock (CopilotKit's mock model provider) answers every wire a Bot speaks. Strict, it also refuses
what the real provider refuses: since 1.57.3, a sampling setting a Claude model won't take, with
Anthropic's own 400 ("`temperature` is deprecated for this model."). A Bot that sends one fails its
test the way it would fail in front of a person.

aimock-pytest (0.7.35, which runs aimock 1.57.4) downloads and starts aimock's CLI but has no strict
switch, so the CLI is started through `strict-aimock-cli.mjs` beside this file, which adds
`--strict` and hands over to the real one. Strict aimock won't start without fixtures, so they are
given up front. Test-only: no Bot image copies this file.

    with strict_aimock([{"match": {"userMessage": "Say hello"}, "response": {"content": "hello"}}]) as provider:
        ...  # point the Bot at provider.url
        provider.get_journal()  # what reached the provider
"""

from __future__ import annotations

import json
import os
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from aimock_pytest import AIMockServer, NodeManager

_SHIM = Path(__file__).resolve().with_name("strict-aimock-cli.mjs")


def messages_calls(provider: AIMockServer) -> list[dict[str, Any]]:
    """Each Anthropic Messages call that reached the provider, as aimock's journal holds it."""
    return [
        entry
        for entry in provider.get_journal()
        if str(entry.get("path", "")).split("?")[0].endswith("/messages")
    ]


def refused_sampling_sent(provider: AIMockServer) -> list[str]:
    """Every Messages call that carried a sampling setting its model refuses, by the shared
    model-call table (`sampling_to_drop`), under the `anthropic-version` it was sent with. A call
    aimock refused carries no body; its status says so instead."""
    from model_call_policy import sampling_to_drop

    found = []
    for entry in messages_calls(provider):
        body = entry.get("body")
        if not isinstance(body, dict):
            continue
        headers = {str(name).lower(): value for name, value in (entry.get("headers") or {}).items()}
        dropped = sampling_to_drop(body.get("model"), body, headers.get("anthropic-version"))
        if dropped:
            found.append(f"{body.get('model')}: {', '.join(dropped)}")
    return found


@contextmanager
def strict_aimock(fixtures: list[dict[str, Any]]) -> Iterator[AIMockServer]:
    """A strict aimock on a free loopback port, answering `fixtures`, stopped when the block ends."""
    manager = NodeManager()
    real = manager.ensure_installed()
    saved = {name: os.environ.get(name) for name in ("AIMOCK_CLI_PATH", "AIMOCK_STRICT_CLI")}
    os.environ["AIMOCK_CLI_PATH"] = str(_SHIM)
    os.environ["AIMOCK_STRICT_CLI"] = str(real)
    with tempfile.TemporaryDirectory(prefix="strict-aimock-") as folder:
        path = Path(folder) / "fixtures.json"
        path.write_text(json.dumps({"fixtures": fixtures}), encoding="utf-8")
        server = AIMockServer(manager, fixtures_path=path)
        try:
            server.start()
            yield server
        finally:
            server.stop()
            for name, value in saved.items():
                if value is None:
                    os.environ.pop(name, None)
                else:
                    os.environ[name] = value

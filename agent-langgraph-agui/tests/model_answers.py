"""Model answers for this engine's tests, from aimock, and what the provider was sent.

No test here answers as a model provider itself: every answer, refusal and dropped stream comes
from aimock (`shared/aimock.py`, `@copilotkit/aimock`), strict, so a request no fixture answers is
refused rather than answered. aimock answers in each provider's own wire format.

A provider the client reaches at a base URL (`OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`,
`GOOGLE_GENERATIVE_AI_BASE_URL`) is pointed at aimock. A provider whose address the client pins
(OpenAI's and Anthropic's own APIs with no base URL, the ChatGPT plan's Codex backend at
chatgpt.com) is reached the same way: `reach_pinned_hosts` sends the request on to aimock at the
HTTP client's send, keeping its path, after writing down the URL the client chose. A test of which
address a Bot calls asserts on that URL; the answer still comes from aimock.
"""

from __future__ import annotations

import sys
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Iterator

import httpx2

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))

from aimock import Aimock, aimock  # noqa: E402

# The hosts a client pins rather than reading from a base URL: OpenAI's and Anthropic's own APIs,
# and the ChatGPT plan's Codex backend.
PINNED_HOSTS = frozenset({"api.openai.com", "api.anthropic.com", "chatgpt.com"})

# aimock's wire for each provider route, which a raw (verbatim) fixture names.
WIRES = ("openai-chat", "openai-responses", "anthropic", "gemini")

# The suffixes of the routes a model is asked on, natively or behind a prefix.
MODEL_ROUTES = (
    "/chat/completions",
    "/responses",
    "/messages",
    ":generateContent",
    ":streamGenerateContent",
)


def verbatim(status: int, body: Any, headers: dict[str, str] | None = None) -> list[dict]:
    """A provider's answer exactly as it sent it, status, JSON body and headers, on whichever wire
    the request came: aimock's raw fixtures, one per wire (a raw fixture answers only its own)."""
    raw = {"status": status, "json": body}
    if headers:
        raw["headers"] = headers
    return [{"response": {"raw": {"wire": wire, **raw}}} for wire in WIRES]


class Provider:
    """aimock serving one test's model answers, and what it was sent.

    `requests`: every model request, oldest first, each `{"path", "body", "headers", "status",
    "at"}`: the body as the client sent it (aimock's `requestBody`, or its parsed `body` on a route
    that keeps none), headers lower-cased, the status aimock answered, and when it arrived (seconds).
    `targeted`: the URL each request sent on from a pinned host was addressed to by the client.
    """

    def __init__(self, mock: Aimock):
        self._mock: Aimock | None = mock
        self.url = mock.url
        self.targeted: list[str] = []
        self._kept: list[dict] = []

    @property
    def requests(self) -> list[dict]:
        if self._mock is None:
            return self._kept
        rows = []
        for entry in self._mock.journal():
            path = str(entry.get("path") or "")
            if not path.split("?")[0].endswith(MODEL_ROUTES):
                continue
            rows.append(
                {
                    "path": path,
                    "body": entry.get("requestBody") or entry.get("body") or {},
                    "headers": {k.lower(): v for k, v in (entry.get("headers") or {}).items()},
                    "status": (entry.get("response") or {}).get("status"),
                    "at": entry["timestamp"] / 1000,
                }
            )
        return rows

    def _close(self) -> None:
        # What it was sent stays readable once aimock has stopped.
        self._kept = self.requests
        self._mock = None


@contextmanager
def answering(fixtures: list[dict], api_keys: list[str] | None = None) -> Iterator[Provider]:
    """aimock serving `fixtures` (aimock's fixture format), strict. With `api_keys`, it answers
    only a request carrying one of them, and refuses any other with 401 (`shared/aimock.py`)."""
    with aimock(fixtures, api_keys) as mock:
        provider = Provider(mock)
        try:
            yield provider
        finally:
            provider._close()


def in_turn(*answers: dict | list[dict], **match: Any) -> list[dict]:
    """Fixtures answering the Nth request that matches `match` with the Nth of `answers`.

    Each answer is a fixture without its `match` (`{"response": ..., "truncateAfterChunks": ...}`),
    or a list of them for the same turn (`verbatim`'s one per wire). A request past the last is
    refused (strict).
    """
    fixtures = []
    for index, answer in enumerate(answers):
        for fixture in answer if isinstance(answer, list) else [answer]:
            fixtures.append({**fixture, "match": {**match, "sequenceIndex": index}})
    return fixtures


def reach_pinned_hosts(monkeypatch, provider: Provider | Callable[[], Provider]) -> None:
    """Send every request the model clients address to a pinned host on to aimock, path and query
    kept, writing down the URL the client chose (`provider.targeted`). `provider` may be a
    function giving the aimock to use, for one started at the first request."""
    send = httpx2.AsyncClient.send

    async def on_to_aimock(client, request, **kwargs):
        if request.url.host in PINNED_HOSTS:
            served = provider if isinstance(provider, Provider) else provider()
            served.targeted.append(str(request.url))
            port = int(served.url.rsplit(":", 1)[1])
            request.url = request.url.copy_with(scheme="http", host="127.0.0.1", port=port)
        return await send(client, request, **kwargs)

    monkeypatch.setattr(httpx2.AsyncClient, "send", on_to_aimock)


def any_request(text: str) -> list[dict]:
    """Fixtures answering every model request, on any wire, in words: `text`."""
    return [{"match": {}, "response": {"content": text}}]


@contextmanager
def at_base_url(text: str = "ok") -> Iterator[tuple[str, list[dict]]]:
    """A provider the client reaches at a base URL, answering every request in words, from aimock.
    Yields `(base_url, bodies)`; `bodies`, each request's body as sent, is filled when the block
    ends."""
    bodies: list[dict] = []
    with answering(any_request(text)) as provider:
        yield provider.url, bodies
    bodies += [request["body"] for request in provider.requests]

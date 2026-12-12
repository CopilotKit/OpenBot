"""A run reaches the provider and model the setup screen chose, and its answer reaches the browser.

The real AG2, Anthropic and OpenAI clients run here; the model is aimock (`shared/aimock.py`),
strict, answering in each provider's own wire format. What the provider received is read from
aimock's journal.
"""

import importlib
import json
import sys
from pathlib import Path

import httpx2
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from aimock import aimock  # noqa: E402

TOKEN = "test-token"
RUN = {
    "threadId": "thread-1",
    "runId": "run-1",
    "state": {},
    "messages": [{"id": "m1", "role": "user", "content": "Say hello"}],
    "tools": [],
    "context": [],
    "forwardedProps": {},
}
ANSWER = "Hello from the model."
# The provider each API belongs to: Anthropic's Messages, OpenAI's Chat Completions. Any other
# route, the Responses API included, shows as itself.
WIRES = {"/v1/messages": "anthropic", "/v1/chat/completions": "openai"}


@pytest.fixture
def provider():
    # Answers only a request that carries the person's message.
    with aimock([{"match": {"userMessage": "Say hello"}, "response": {"content": ANSWER}}]) as mock:
        yield mock


def _received(mock):
    """Each request the provider received, as (provider, model), in order."""
    received = []
    for entry in mock.journal():
        route = str(entry.get("path") or "").split("?")[0]
        body = entry.get("requestBody") or entry.get("body") or {}
        received.append((WIRES.get(route, route), body.get("model")))
    return received


def _answered(response):
    """The run's words, as the browser assembles them from its events."""
    events = [json.loads(line[5:]) for line in response.text.splitlines() if line.startswith("data:")]
    assert events and events[-1]["type"] == "RUN_FINISHED", events
    assert not [e for e in events if e["type"] == "RUN_ERROR"], events
    return "".join(
        e.get("delta") or "" for e in events if e["type"] in ("TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_CHUNK")
    )


def _reroute(monkeypatch, mock, destinations):
    """Send what the real clients build to aimock, noting where each request was addressed."""
    original = httpx2.AsyncHTTPTransport.handle_async_request
    port = int(mock.url.rsplit(":", 1)[1])

    async def forward(transport, request):
        bearer = request.headers.get("authorization") or ""
        # Anthropic's SDK sends the key as `x-api-key` up to 1.x and as `Authorization: Bearer`
        # from 2.x; either is the key reaching the provider.
        key = request.headers.get("x-api-key") or bearer.removeprefix("Bearer ") or None
        destinations.append((str(request.url), key))
        request.url = request.url.copy_with(scheme="http", host="127.0.0.1", port=port)
        return await original(transport, request)

    # Keep the real AG2, Anthropic and OpenAI clients; only the address they reach changes.
    monkeypatch.setattr(httpx2.AsyncHTTPTransport, "handle_async_request", forward)


CHOICES = {
    "an Anthropic key": (
        lambda base: {
            "BOT_PROVIDER": "anthropic",
            "BOT_MODEL": "claude-sonnet-4-5",
            "ANTHROPIC_API_KEY": "test-key",
            "ANTHROPIC_BASE_URL": base,
            "OPENAI_API_KEY": "",
            "OPENAI_BASE_URL": "",
        },
        ("anthropic", "claude-sonnet-4-5"),
    ),
    "an OpenAI-compatible endpoint": (
        lambda base: {
            "BOT_PROVIDER": "",
            "BOT_MODEL": "local-model",
            "OPENAI_API_KEY": "no-key-needed",
            "OPENAI_BASE_URL": f"{base}/v1",
            "ANTHROPIC_API_KEY": "",
        },
        ("openai", "local-model"),
    ),
    # A model OpenAI serves on Chat Completions with any effort; which API each model takes is
    # tests/test_responses_api.py's question.
    "an OpenAI key": (
        lambda base: {
            "BOT_PROVIDER": "",
            "BOT_MODEL": "gpt-5.2",
            "OPENAI_API_KEY": "test-key",
            "OPENAI_BASE_URL": f"{base}/v1",
            "ANTHROPIC_API_KEY": "",
        },
        ("openai", "gpt-5.2"),
    ),
}


@pytest.mark.parametrize("choice", list(CHOICES))
def test_a_run_reaches_the_model_the_setup_screen_chose(monkeypatch, provider, choice):
    environment, expected = CHOICES[choice]
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    for key, value in environment(provider.url).items():
        monkeypatch.setenv(key, value)

    from src import main

    main = importlib.reload(main)
    response = TestClient(main.app).post(
        "/", json=RUN, headers={"x-openbot-agent-token": TOKEN}
    )

    assert response.status_code == 200
    assert _answered(response) == ANSWER
    assert _received(provider) == [expected]


def test_an_anthropic_key_uses_the_official_endpoint_when_compose_sets_a_blank_url(monkeypatch, provider):
    destinations = []
    _reroute(monkeypatch, provider, destinations)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    monkeypatch.setenv("BOT_PROVIDER", "anthropic")
    monkeypatch.setenv("BOT_MODEL", "claude-sonnet-4-5")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "")
    monkeypatch.setenv("OPENAI_API_KEY", "")
    monkeypatch.setenv("OPENAI_BASE_URL", "")
    monkeypatch.delenv("ANTHROPIC_AUTH_TOKEN", raising=False)

    from src import main

    main = importlib.reload(main)
    response = TestClient(main.app).post(
        "/", json=RUN, headers={"x-openbot-agent-token": TOKEN}
    )

    assert destinations == [("https://api.anthropic.com/v1/messages", "test-key")]
    assert _received(provider) == [("anthropic", "claude-sonnet-4-5")]
    assert response.status_code == 200
    assert _answered(response) == ANSWER


def test_an_openai_key_uses_the_official_endpoint_when_compose_sets_a_blank_url(monkeypatch, provider):
    # The same "" Compose writes for ANTHROPIC_BASE_URL above, on the other provider: the model screen
    # sets only the key for a plain OpenAI key, and the SDK treats "" as an address, not as absent.
    destinations = []
    _reroute(monkeypatch, provider, destinations)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    monkeypatch.setenv("BOT_PROVIDER", "openai")
    monkeypatch.setenv("BOT_MODEL", "gpt-5.2")
    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    monkeypatch.setenv("OPENAI_BASE_URL", "")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "")

    from src import main

    main = importlib.reload(main)
    response = TestClient(main.app).post(
        "/", json=RUN, headers={"x-openbot-agent-token": TOKEN}
    )

    assert destinations == [("https://api.openai.com/v1/chat/completions", "test-key")]
    assert _received(provider) == [("openai", "gpt-5.2")]
    assert response.status_code == 200
    assert _answered(response) == ANSWER

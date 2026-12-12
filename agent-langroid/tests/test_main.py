"""A run reaches the provider and model the setup screen chose, and its answer reaches the browser.

The real Langroid, litellm, Anthropic and OpenAI clients run here; the model is aimock
(`shared/aimock.py`), strict, answering in each provider's own wire format. What the provider
received is read from aimock's journal.
"""

import importlib
import json
import sys
from pathlib import Path

import httpx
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


def test_an_openai_key_uses_the_official_endpoint_when_compose_sets_a_blank_url(monkeypatch, provider):
    # The "an OpenAI key" choice above points OPENAI_BASE_URL at aimock, which is how the empty
    # value Compose actually writes for a plain OpenAI key went untested: the OpenAI SDK only
    # defaults an absent URL, so "" left every request without a host.
    port = int(provider.url.rsplit(":", 1)[1])
    destinations = []

    def reroute(transport_class, method_name):
        original = getattr(transport_class, method_name)

        if method_name.startswith("handle_async"):

            async def forward(transport, request):
                destinations.append((request.url.scheme, request.url.host, request.url.path))
                request.url = request.url.copy_with(scheme="http", host="127.0.0.1", port=port)
                return await original(transport, request)

        else:

            def forward(transport, request):
                destinations.append((request.url.scheme, request.url.host, request.url.path))
                request.url = request.url.copy_with(scheme="http", host="127.0.0.1", port=port)
                return original(transport, request)

        monkeypatch.setattr(transport_class, method_name, forward)

    # Keep the real Langroid and OpenAI clients and send what they build to aimock, noting where it
    # was addressed. Both HTTP stacks and both client kinds, because the OpenAI SDK sends through
    # httpx2 rather than httpx and Langroid may use either the sync or the async client.
    for stack in (httpx, httpx2):
        reroute(stack.HTTPTransport, "handle_request")
        reroute(stack.AsyncHTTPTransport, "handle_async_request")
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    monkeypatch.setenv("BOT_PROVIDER", "")
    monkeypatch.setenv("BOT_MODEL", "gpt-5.2")
    # A key no other test uses: Langroid caches the OpenAI client it builds by API key, so with the
    # "test-key" above this test would be handed that test's client, already pointed at aimock.
    monkeypatch.setenv("OPENAI_API_KEY", "blank-url-test-key")
    monkeypatch.setenv("OPENAI_BASE_URL", "")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "")

    from src import main

    main = importlib.reload(main)
    response = TestClient(main.app).post(
        "/", json=RUN, headers={"x-openbot-agent-token": TOKEN}
    )

    assert destinations == [("https", "api.openai.com", "/v1/chat/completions")]
    assert _received(provider) == [("openai", "gpt-5.2")]
    assert response.status_code == 200
    assert _answered(response) == ANSWER

import importlib
import sys
from pathlib import Path

import httpx2
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from aimock import aimock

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

# Every model answers "hello", in its provider's own wire (aimock, shared/aimock.py).
HELLO = [{"match": {}, "response": {"content": "hello"}}]


@pytest.fixture
def provider():
    with aimock(HELLO) as mock:
        yield mock


def _seen(mock):
    """Each request the providers received, oldest first, as `(API, model)`.

    A model that needs the Responses API (`openai_api` in shared/model_providers.py) reaches it
    through `OpenAIChatClient`; every other model, an OpenAI-compatible endpoint's included, reaches
    Chat Completions through `OpenAIChatCompletionClient`. A request on any other route is named by
    its path.
    """
    seen = []
    for entry in mock.journal():
        route = entry["path"].split("?")[0]
        body = entry.get("requestBody") or entry.get("body") or {}
        if route.endswith("/v1/messages"):
            api = "anthropic"
        elif route.endswith("/chat/completions"):
            api = "openai-chat"
        elif route.endswith("/responses"):
            api = "openai-responses"
        else:
            api = route
        seen.append((api, body.get("model")))
    return seen


def _forwarded_to(mock, seen, credential):
    """httpx2's transport, sending each request on to aimock once it has noted where it was bound:
    `(scheme, host, path, credential header)`. The framework and SDK clients stay real."""
    original = httpx2.AsyncHTTPTransport.handle_async_request
    target = httpx2.URL(mock.url)

    async def respond(transport, request):
        seen.append(
            (request.url.scheme, request.url.host, request.url.path, request.headers.get(credential))
        )
        request.url = request.url.copy_with(scheme=target.scheme, host=target.host, port=target.port)
        return await original(transport, request)

    return respond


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
        ("openai-chat", "local-model"),
    ),
    "an OpenAI key": (
        lambda base: {
            "BOT_PROVIDER": "",
            "BOT_MODEL": "gpt-5.5",
            "OPENAI_API_KEY": "test-key",
            "OPENAI_BASE_URL": f"{base}/v1",
            "ANTHROPIC_API_KEY": "",
        },
        ("openai-responses", "gpt-5.5"),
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
    assert '"RUN_FINISHED"' in response.text
    assert '"RUN_ERROR"' not in response.text
    assert "hello" in response.text
    assert _seen(provider) == [expected]


def test_an_anthropic_key_uses_the_official_endpoint_when_compose_sets_a_blank_url(monkeypatch):
    seen = []
    with aimock(HELLO) as mock:
        # Keep the real framework and Anthropic clients; replace only the network transport. The
        # Anthropic SDK sends through httpx2 (pydantic's fork) since 1.x, not httpx, so that is the
        # transport to intercept; patching httpx here lets the request reach the real API.
        monkeypatch.setattr(
            httpx2.AsyncHTTPTransport, "handle_async_request", _forwarded_to(mock, seen, "x-api-key")
        )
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
        provider_seen = _seen(mock)

    assert seen == [("https", "api.anthropic.com", "/v1/messages", "test-key")]
    assert provider_seen == [("anthropic", "claude-sonnet-4-5")]
    assert response.status_code == 200
    assert '"RUN_FINISHED"' in response.text
    assert '"RUN_ERROR"' not in response.text
    assert "hello" in response.text


def test_an_openai_key_uses_the_official_endpoint_when_compose_sets_a_blank_url(monkeypatch):
    # The same "" Compose writes for ANTHROPIC_BASE_URL above, on the other provider: the model screen
    # sets only the key for a plain OpenAI key, and the SDK treats "" as an address, not as absent.
    seen = []
    with aimock(HELLO) as mock:
        # Keep the real framework and OpenAI clients; replace only the network transport. The OpenAI
        # SDK sends through httpx2, not httpx, so patching httpx's transport here would let the
        # request out.
        monkeypatch.setattr(
            httpx2.AsyncHTTPTransport, "handle_async_request", _forwarded_to(mock, seen, "authorization")
        )
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        monkeypatch.setenv("BOT_PROVIDER", "openai")
        monkeypatch.setenv("BOT_MODEL", "gpt-5.5")
        monkeypatch.setenv("OPENAI_API_KEY", "test-key")
        monkeypatch.setenv("OPENAI_BASE_URL", "")
        monkeypatch.setenv("ANTHROPIC_API_KEY", "")
        monkeypatch.setenv("ANTHROPIC_BASE_URL", "")

        from src import main

        main = importlib.reload(main)
        response = TestClient(main.app).post(
            "/", json=RUN, headers={"x-openbot-agent-token": TOKEN}
        )
        provider_seen = _seen(mock)

    assert seen == [("https", "api.openai.com", "/v1/responses", "Bearer test-key")]
    assert provider_seen == [("openai-responses", "gpt-5.5")]
    assert response.status_code == 200
    assert '"RUN_FINISHED"' in response.text
    assert '"RUN_ERROR"' not in response.text
    assert "hello" in response.text

import importlib
import sys
from pathlib import Path

import httpx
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

    Which OpenAI API a model takes is the model's to decide (`openai_api` in
    shared/model_providers.py): the Responses API for the models that need it, Chat Completions,
    which every OpenAI-compatible endpoint serves, for every other. A request on any other route is
    named by its path.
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


def _endpoint(model):
    """What the desktop writes for an OpenAI-compatible endpoint serving `model`."""
    return (
        lambda base: {
            "BOT_PROVIDER": "",
            "BOT_MODEL": model,
            "OPENAI_API_KEY": "no-key-needed",
            "OPENAI_BASE_URL": f"{base}/v1",
            "ANTHROPIC_API_KEY": "",
        },
        ("openai-chat", model),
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
    # Written the way Pydantic AI names a model, which still reaches that provider.
    "a model already named with its provider": (
        lambda base: {
            "BOT_PROVIDER": "anthropic",
            "BOT_MODEL": "anthropic:claude-sonnet-4-5",
            "ANTHROPIC_API_KEY": "test-key",
            "ANTHROPIC_BASE_URL": base,
            "OPENAI_API_KEY": "",
            "OPENAI_BASE_URL": "",
        },
        ("anthropic", "claude-sonnet-4-5"),
    ),
    "an OpenAI-compatible endpoint": _endpoint("local-model"),
    # Ollama names every model with its tag after a colon, which is the separator Pydantic AI puts
    # between a provider and a model.
    "an Ollama model named with its tag": _endpoint("llama3.1:8b"),
    # And a tag on a model that shares its name with a provider Pydantic AI knows.
    "an Ollama model named like a provider": _endpoint("mistral:7b"),
    # A Gemini key saved in Settings: Google's OpenAI-compatible endpoint serves no Responses API.
    "a Gemini model on an OpenAI-compatible endpoint": _endpoint("gemini-3.8-flash"),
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
    # A model that takes Chat Completions stays on it, on OpenAI's own key too.
    "an OpenAI key for a Chat Completions model": (
        lambda base: {
            "BOT_PROVIDER": "",
            "BOT_MODEL": "gpt-4.1-mini",
            "OPENAI_API_KEY": "test-key",
            "OPENAI_BASE_URL": f"{base}/v1",
            "ANTHROPIC_API_KEY": "",
        },
        ("openai-chat", "gpt-4.1-mini"),
    ),
}


@pytest.mark.parametrize("choice", list(CHOICES))
def test_a_run_reaches_the_model_the_setup_screen_chose(monkeypatch, provider, choice):
    environment, expected = CHOICES[choice]
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    monkeypatch.setenv("PYDANTIC_AI_NO_BANNER", "1")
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


# What Compose passes for the two plain keys: the key, and the endpoint it did not need as "".
BLANK_URLS = {
    "an OpenAI key": (
        {"BOT_PROVIDER": "openai", "BOT_MODEL": "gpt-5.5", "OPENAI_API_KEY": "test-key", "ANTHROPIC_API_KEY": ""},
        ("https", "api.openai.com", "/v1/responses"),
        ("openai-responses", "gpt-5.5"),
    ),
    "an Anthropic key": (
        {"BOT_PROVIDER": "anthropic", "BOT_MODEL": "claude-sonnet-4-5", "ANTHROPIC_API_KEY": "test-key", "OPENAI_API_KEY": ""},
        ("https", "api.anthropic.com", "/v1/messages"),
        ("anthropic", "claude-sonnet-4-5"),
    ),
}


@pytest.mark.parametrize("choice", list(BLANK_URLS))
def test_a_key_reaches_the_official_endpoint_when_compose_leaves_the_url_blank(monkeypatch, choice):
    environment, destination, expected = BLANK_URLS[choice]
    seen = []

    def forwarded_to(mock, module):
        """`module`'s transport, sending each request on to aimock once it has noted where it was
        bound."""
        original = module.AsyncHTTPTransport.handle_async_request
        target = module.URL(mock.url)

        async def respond(transport, request):
            seen.append((request.url.scheme, request.url.host, request.url.path))
            request.url = request.url.copy_with(scheme=target.scheme, host=target.host, port=target.port)
            return await original(transport, request)

        return respond

    with aimock(HELLO) as mock:
        # Keep the real Pydantic AI and SDK clients; replace only the network transport, on both
        # HTTP stacks, because the OpenAI SDK sends through httpx2 rather than httpx.
        monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", forwarded_to(mock, httpx))
        monkeypatch.setattr(httpx2.AsyncHTTPTransport, "handle_async_request", forwarded_to(mock, httpx2))
        monkeypatch.delenv("OPENAI_API_BASE", raising=False)
        monkeypatch.delenv("ANTHROPIC_AUTH_TOKEN", raising=False)
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        monkeypatch.setenv("PYDANTIC_AI_NO_BANNER", "1")
        monkeypatch.setenv("OPENAI_BASE_URL", "")
        monkeypatch.setenv("ANTHROPIC_BASE_URL", "")
        for key, value in environment.items():
            monkeypatch.setenv(key, value)

        from src import main

        main = importlib.reload(main)
        response = TestClient(main.app).post(
            "/", json=RUN, headers={"x-openbot-agent-token": TOKEN}
        )
        provider_seen = _seen(mock)

    assert seen == [destination]
    assert provider_seen == [expected]
    assert response.status_code == 200
    assert '"RUN_FINISHED"' in response.text
    assert '"RUN_ERROR"' not in response.text
    assert "hello" in response.text

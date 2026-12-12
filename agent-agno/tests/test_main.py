import importlib
import sys
from pathlib import Path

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


@pytest.fixture
def provider():
    """The model providers, on aimock (shared/aimock.py): each answers "hello" in its own wire."""
    with aimock([{"match": {}, "response": {"content": "hello"}}]) as mock:
        yield mock


def _received(mock):
    """Each request the providers received, oldest first: `(wire, model)` and its body as the client
    sent it. A request on any other route is named by its path, so it shows up in `seen` too."""
    seen, bodies = [], []
    for entry in mock.journal():
        route = entry["path"].split("?")[0]
        if route.endswith("/v1/messages"):
            wire, body = "anthropic", entry["requestBody"]
        elif route.endswith("/chat/completions"):
            wire, body = "openai", entry["body"]
        else:
            wire, body = route, entry.get("requestBody") or entry.get("body") or {}
        seen.append((wire, body.get("model")))
        bodies.append(body)
    return seen, bodies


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
    # An endpoint that namespaces its catalogue. The whole name has to reach it; a slash is not a
    # provider already being named.
    "an OpenAI-compatible endpoint that namespaces its catalogue": (
        lambda base: {
            "BOT_PROVIDER": "",
            "BOT_MODEL": "openai/gpt-5.6-terra",
            "OPENAI_API_KEY": "no-key-needed",
            "OPENAI_BASE_URL": f"{base}/v1",
            "ANTHROPIC_API_KEY": "",
        },
        ("openai", "openai/gpt-5.6-terra"),
    ),
    "an OpenAI-compatible endpoint whose model name contains a slash": (
        lambda base: {
            "BOT_PROVIDER": "",
            "BOT_MODEL": "qwen/qwen3-8b",
            "OPENAI_API_KEY": "no-key-needed",
            "OPENAI_BASE_URL": f"{base}/v1",
            "ANTHROPIC_API_KEY": "",
        },
        ("openai", "qwen/qwen3-8b"),
    ),
    # The default: Compose passes `gpt-5.5` when the model screen names no model, and Agno sends a
    # temperature and a `top_p` on every request, which LiteLLM refuses for that reasoning model.
    "an OpenAI key": (
        lambda base: {
            "BOT_PROVIDER": "",
            "BOT_MODEL": "gpt-5.5",
            "OPENAI_API_KEY": "test-key",
            "OPENAI_BASE_URL": f"{base}/v1",
            "ANTHROPIC_API_KEY": "",
        },
        ("openai", "gpt-5.5"),
    ),
}


@pytest.mark.parametrize("choice", list(CHOICES))
def test_a_run_reaches_the_model_the_setup_screen_chose(monkeypatch, provider, choice):
    environment, expected = CHOICES[choice]
    response = _run(monkeypatch, environment(provider.url))
    seen, _ = _received(provider)

    assert response.status_code == 200
    assert '"RUN_FINISHED"' in response.text
    assert '"RUN_ERROR"' not in response.text
    assert "hello" in response.text
    assert seen == [expected]


# The Claude models the picker lists that take a temperature or a `top_p` but not both. Agno sends
# both on every request (0.7 and 1.0), so every run on one of them was refused before this Bot
# answered. Anthropic answers 400 "`temperature` and `top_p` cannot both be specified for this
# model.", and so does aimock (strict, from 1.52.5): the request is checked as the provider takes
# it, answered and not refused, and as it was sent.
CLAUDE_TAKING_ONE_SAMPLING_PARAM = [
    "claude-haiku-4-5",
    "claude-opus-4-5",
    "claude-opus-4-6",
    "claude-sonnet-4-5",
    "claude-sonnet-4-6",
]


@pytest.mark.parametrize("model", CLAUDE_TAKING_ONE_SAMPLING_PARAM)
def test_a_claude_model_is_sent_a_temperature_and_no_top_p(monkeypatch, provider, model):
    response = _run(
        monkeypatch,
        {
            "BOT_PROVIDER": "anthropic",
            "BOT_MODEL": model,
            "ANTHROPIC_API_KEY": "test-key",
            "ANTHROPIC_BASE_URL": provider.url,
            "OPENAI_API_KEY": "",
            "OPENAI_BASE_URL": "",
        },
    )
    seen, bodies = _received(provider)

    assert response.status_code == 200
    assert '"RUN_ERROR"' not in response.text
    assert '"RUN_FINISHED"' in response.text
    assert seen == [("anthropic", model)]
    # Answered: aimock refuses both together, 400, as Anthropic does.
    assert [entry["response"]["status"] for entry in provider.journal()] == [200]
    assert bodies[0]["temperature"] == 0.7
    assert "top_p" not in bodies[0]


def test_frontend_tools_strip_agno_internal_keys_for_strict_endpoints(monkeypatch, provider):
    # Strict OpenAI-compatible endpoints (Google's Gemini endpoint among them) refuse unknown fields
    # under `tools[i].function`, such as Agno's own `external_execution`: 400 `Invalid JSON payload
    # received. Unknown name "external_execution" at 'tools[0].function'`. What is checked is the
    # tool as it was sent.
    run_with_tool = {
        **RUN,
        "tools": [
            {
                "name": "lookup",
                "description": "Look up a record",
                "parameters": {"type": "object", "properties": {}},
            }
        ],
    }
    response = _run(
        monkeypatch,
        {
            "BOT_PROVIDER": "",
            "BOT_MODEL": "gemini-3.8-flash",
            "OPENAI_API_KEY": "test-key",
            "OPENAI_BASE_URL": f"{provider.url}/v1",
            "ANTHROPIC_API_KEY": "",
        },
        run_with_tool,
    )
    seen, bodies = _received(provider)

    assert response.status_code == 200
    assert '"RUN_ERROR"' not in response.text
    assert '"RUN_FINISHED"' in response.text
    assert seen == [("openai", "gemini-3.8-flash")]
    sent_tools = bodies[0]["tools"]
    assert len(sent_tools) == 1
    fn = sent_tools[0]["function"]
    assert fn["name"] == "lookup"
    # Only the fields Chat Completions defines for a function.
    assert set(fn) <= {"name", "description", "parameters", "strict"}, sorted(fn)


def _run(monkeypatch, environment, run=RUN):
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    for key, value in environment.items():
        monkeypatch.setenv(key, value)

    from src import main

    main = importlib.reload(main)
    return TestClient(main.app).post("/agui", json=run, headers={"x-openbot-agent-token": TOKEN})

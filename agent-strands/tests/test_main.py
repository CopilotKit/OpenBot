"""The model a person chose reaches the provider as they named it, and its answer reaches the browser.

The real Strands, litellm and OpenAI clients run here; the model is aimock (`shared/aimock.py`),
strict, answering in OpenAI's wire format. What the provider received is read from aimock's
journal.
"""

import importlib
import json
import sys
from pathlib import Path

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
# The provider each API belongs to: OpenAI's Chat Completions. Any other route shows as itself.
WIRES = {"/v1/chat/completions": "openai"}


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


@pytest.mark.parametrize(
    ("bot_provider", "model", "expected"),
    [
        ("openai", "gpt-4o-mini", "openai/gpt-4o-mini"),
        ("openai", "qwen/qwen3-8b", "openai/qwen/qwen3-8b"),
        ("openai", "openai/gpt-5.6-terra", "openai/openai/gpt-5.6-terra"),
        ("", "qwen/qwen3-8b", "openai/qwen/qwen3-8b"),
        ("anthropic", "claude-sonnet-4-5", "anthropic/claude-sonnet-4-5"),
        ("google", "gemini-3.8-flash", "gemini/gemini-3.8-flash"),
    ],
)
def test_model_id_keeps_the_chosen_provider_on_a_name_that_contains_a_slash(
    monkeypatch, bot_provider, model, expected
):
    monkeypatch.setenv("BOT_PROVIDER", bot_provider)
    monkeypatch.setenv("BOT_MODEL", model)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    monkeypatch.setenv("OPENAI_API_KEY", "no-key-needed")
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)

    from src import main

    main = importlib.reload(main)
    assert main._model_id() == expected


CHOICES = {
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
}


@pytest.mark.parametrize("choice", list(CHOICES))
def test_a_run_sends_a_namespaced_model_name_verbatim(monkeypatch, provider, choice):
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

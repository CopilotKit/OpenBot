"""Agno's sampling settings, on the wire, against a provider that refuses what Anthropic refuses.

Agno sends `temperature=0.7` and `top_p=1.0` on every request. Claude 4.7 and later refuse all
three sampling settings with a 400, and Claude 4.1 to 4.6 refuse `temperature` with `top_p`. This
Bot left it to LiteLLM's model list to drop them, and LiteLLM 1.105.7's list didn't know Claude
Mythos 5.2: its run failed with Anthropic's "`temperature` is deprecated for this model." (strict
replay, 12 Dec 2026). The provider here is aimock started strict (shared/strict_aimock.py), which
answers exactly that refusal, so each test asserts on what reached the provider and on the run.
"""

import importlib
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from strict_aimock import strict_aimock  # noqa: E402

TOKEN = "test-token"
PROMPT = "Say hello"
RUN = {
    "threadId": "thread-1",
    "runId": "run-1",
    "state": {},
    "messages": [{"id": "m1", "role": "user", "content": PROMPT}],
    "tools": [],
    "context": [],
    "forwardedProps": {},
}


@pytest.fixture
def provider():
    with strict_aimock([{"match": {"userMessage": PROMPT}, "response": {"content": "hello"}}]) as server:
        yield server


def _run(monkeypatch, provider, model):
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    for key, value in {
        "MANAGED_AGENT_TOKEN": TOKEN,
        "BOT_PROVIDER": "anthropic",
        "BOT_MODEL": model,
        "ANTHROPIC_API_KEY": "test-key",
        "ANTHROPIC_BASE_URL": provider.url,
        "OPENAI_API_KEY": "",
        "OPENAI_BASE_URL": "",
    }.items():
        monkeypatch.setenv(key, value)
    from src import main

    main = importlib.reload(main)
    response = TestClient(main.app).post(
        "/agui", json=RUN, headers={"x-openbot-agent-token": TOKEN}
    )
    return main, response


def _calls(provider):
    """Each Messages call that reached the provider: its status, body and headers."""
    return [
        entry
        for entry in provider.get_journal()
        if str(entry.get("path", "")).endswith("/messages")
    ]


@pytest.mark.parametrize(
    "model",
    [
        # Not in LiteLLM 1.105.7's list: it sent the temperature, and the run failed.
        "claude-mythos-5-2",
        # A model released after any list was written.
        "claude-opus-6",
        "claude-sonnet-5-5",
        "claude-opus-5-5",
        "claude-haiku-5-5",
    ],
)
def test_a_claude_model_that_takes_no_sampling_is_sent_none(monkeypatch, provider, model):
    _, response = _run(monkeypatch, provider, model)

    assert response.status_code == 200
    assert '"RUN_ERROR"' not in response.text
    assert '"RUN_FINISHED"' in response.text
    [call] = _calls(provider)
    assert call["response"]["status"] == 200
    for param in ("temperature", "top_p", "top_k"):
        assert param not in call["body"]


def test_claude_sonnet_4_6_keeps_its_temperature_and_is_sent_no_top_p(monkeypatch, provider):
    _, response = _run(monkeypatch, provider, "claude-sonnet-4-6")

    assert '"RUN_FINISHED"' in response.text
    [call] = _calls(provider)
    assert call["response"]["status"] == 200
    assert call["body"]["temperature"] == 0.7
    assert "top_p" not in call["body"]


def test_the_api_version_the_rule_reads_is_the_one_litellm_sends(monkeypatch, provider):
    main, _ = _run(monkeypatch, provider, "claude-sonnet-5-5")

    [call] = _calls(provider)
    headers = {name.lower(): value for name, value in call["headers"].items()}
    assert headers["anthropic-version"] == main.LITELLM_ANTHROPIC_VERSION

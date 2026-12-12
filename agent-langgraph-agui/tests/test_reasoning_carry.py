"""Each step's reasoning goes back to the model on every later step and turn, the AG-UI way.

Every step that ends at a call the caller owns is a run of its own: the caller runs the call and
sends the whole thread back, and the next step is built from that thread. ag-ui-langgraph keeps
nothing of a step's reasoning that a thread can hand back to the provider that wrote it, so every
later step planned again from nothing. Now the step's reasoning leaves on its assistant message as a
REASONING_ENCRYPTED_VALUE (`openbot.reasoning/1`, `shared/reasoning_carry.py`) and comes back from the
thread, only to the provider family (and, for OpenAI, the model) that wrote it.

Driven through the production endpoint, each step its own run and the thread applied as AG-UI's
client applies it, against fakes of Anthropic's Messages API and OpenAI's Responses API that refuse
what the real APIs refuse (`shared/reasoning_contract.py`). Warm, one process for both turns; cold,
the second turn on a fresh process, which has only the thread.
"""

import importlib
import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from harness_contract import run_events
from reasoning_contract import (
    WEATHER,
    check_reasoning_carry,
    fake_reasoning_provider,
    opaque,
    reasoning_environment,
    run_two_turns,
)

TOKEN = "contract-token"


@pytest.fixture(autouse=True)
def _no_pooled_provider_connections():
    """No pooled sync client from another test's fake provider (see test_conversation_contract)."""
    from langchain_openai.chat_models import _client_utils

    _client_utils._cached_sync_httpx_client.cache_clear()
    yield
    _client_utils._cached_sync_httpx_client.cache_clear()


@pytest.fixture
def app_for(monkeypatch):
    def fresh(environment):
        monkeypatch.delenv("OPENAI_API_BASE", raising=False)
        monkeypatch.delenv("CHATGPT_AUTH_FILE", raising=False)
        monkeypatch.delenv("COPILOTKIT_OPENAI_API", raising=False)
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        for key, value in environment.items():
            if value:
                monkeypatch.setenv(key, value)
            else:
                monkeypatch.delenv(key, raising=False)
        from src import main

        return importlib.reload(main).app

    return fresh


@pytest.mark.parametrize("warm", [True, False], ids=["warm", "cold"])
@pytest.mark.parametrize("family", ["anthropic", "responses"])
def test_every_steps_reasoning_goes_back_on_later_steps_and_the_next_turn(app_for, family, warm):
    check_reasoning_carry(app_for, family, token=TOKEN, warm=warm)


def _run_on(app_for, family, messages, model=None):
    """One run of `messages` on `family`'s provider, and the one request the provider got.

    The fake numbers its answers from 1 again, so the thread's earlier steps are renamed first:
    real providers never give two answers one id."""
    messages = [
        {**message, "id": f"earlier-{message['id']}"} if message.get("role") == "assistant" else message
        for message in messages
    ]
    with fake_reasoning_provider([{"text": "ok"}]) as (base, requests):
        environment = reasoning_environment(family, base)
        if model:
            environment["BOT_MODEL"] = model
        with TestClient(app_for(environment)) as client:
            response = client.post(
                "/",
                json={
                    "threadId": "reasoning-switch",
                    "runId": "switch",
                    "state": {},
                    "messages": messages,
                    "tools": [WEATHER],
                    "context": [],
                    "forwardedProps": {},
                },
                headers={"x-openbot-agent-token": TOKEN},
            )
    assert response.status_code == 200
    assert [e["type"] for e in run_events(response.text) if e["type"].startswith("RUN_")] == [
        "RUN_STARTED",
        "RUN_FINISHED",
    ], response.text
    [request] = requests
    assert request.get("refused") is None, request.get("refused")
    return request


@pytest.mark.parametrize(
    "earlier, now",
    [("anthropic", "responses"), ("responses", "anthropic")],
    ids=["claude-to-gpt", "gpt-to-claude"],
)
def test_a_value_from_another_provider_is_never_sent_on(app_for, earlier, now):
    """AG-UI: a consumer "MUST NOT feed an encryptedValue to anything but the producer that issued
    it". A thread whose steps carry Claude's signed thinking, switched to GPT, sends GPT none of it
    (and the reverse); every step's words and calls still go, in the new provider's own shape. The
    same guarantee the old fix gave, when reasoning rows were OpenAI-shaped for every provider and
    Anthropic's signatures reached OpenAI as `invalid_encrypted_content`."""
    thread = run_two_turns(app_for, earlier, token=TOKEN)["second"]
    carried = [
        m["encryptedValue"]
        for m in thread
        if m.get("role") == "assistant" and isinstance(m.get("encryptedValue"), str)
    ]
    assert len(carried) == 4, thread
    # No display row carries a raw value of its own: the step's message carries it, with its source.
    assert not [m for m in thread if m.get("role") == "reasoning" and m.get("encryptedValue")], thread
    request = _run_on(app_for, now, [*thread, {"id": "u3", "role": "user", "content": "Switch."}])
    sent = json.dumps(request["body"])
    assert "openbot.reasoning" not in sent
    for mark in ("sig-1", "sig-2", "sig-3", "sig-4", "enc-1", "enc-2", "enc-3", "enc-4"):
        assert opaque(mark) not in sent, f"{mark} reached {now}"
    if now == "anthropic":
        blocks = [
            block
            for message in request["body"]["messages"]
            if isinstance(message["content"], list)
            for block in message["content"]
        ]
        assert not [b for b in blocks if b.get("type") in ("thinking", "redacted_thinking")]
        assert len([b for b in blocks if b.get("type") == "tool_use"]) == 2
        assert len([b for b in blocks if b.get("type") == "tool_result"]) == 2
    else:
        items = request["body"]["input"]
        assert not [i for i in items if i.get("type") == "reasoning"]
        assert len([i for i in items if i.get("type") == "function_call"]) == 2
        assert len([i for i in items if i.get("type") == "function_call_output"]) == 2


def test_encrypted_reasoning_goes_back_only_to_the_model_that_wrote_it(app_for):
    """OpenAI's encrypted reasoning is read only by the model that wrote it: a GPT-6.1 Sol thread
    asked on another GPT model sends none of Sol's items back."""
    thread = run_two_turns(app_for, "responses", token=TOKEN)["first"]
    request = _run_on(
        app_for,
        "responses",
        [*thread, {"id": "u3", "role": "user", "content": "And tomorrow?"}],
        model="gpt-6.2-astra",
    )
    assert request["body"]["model"] == "gpt-6.2-astra"
    assert not [i for i in request["body"]["input"] if i.get("type") == "reasoning"]

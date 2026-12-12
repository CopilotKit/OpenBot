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
from reasoning_contract import (  # noqa: I001
    WEATHER,
    _fresh_clients,
    _turn,
    sent_back,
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


def _on(app_for, family, base, model=None):
    """A process on `family`'s provider, at the one fake every model of the thread is answered by."""
    environment = reasoning_environment(family, base)
    if model:
        environment["BOT_MODEL"] = model
    _fresh_clients()
    return TestClient(app_for(environment))


def test_claudes_thinking_goes_back_after_a_gpt_turn_in_between_and_never_to_gpt(app_for):
    """Claude, then GPT, then Claude again, in one thread. GPT is sent none of Claude's thinking
    (another provider's), and Claude, back, is sent all of its own again: a turn from another
    provider's model leaves Claude's earlier thinking valid, and the API reads it again on a switch
    back (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking, read 12 Dec
    2026). One fake answers every request, so a signature it issued is one Claude gave."""
    headers = {"x-openbot-agent-token": TOKEN}
    steps = [{"call": True}, {"call": True}, {"text": "Rain in Lima."}, {"call": True}, {"text": "Dry."}, {"text": "Both."}]
    with fake_reasoning_provider(steps) as (base, requests):
        with _on(app_for, "anthropic", base) as client:
            thread, _ = _turn(client, "/", headers, "switch-back", "claude", [{"id": "u1", "role": "user", "content": "Weather in Lima?"}])
        with _on(app_for, "responses", base) as client:
            thread, _ = _turn(client, "/", headers, "switch-back", "gpt", [*thread, {"id": "u2", "role": "user", "content": "And tomorrow?"}])
        with _on(app_for, "anthropic", base) as client:
            thread, _ = _turn(client, "/", headers, "switch-back", "claude-again", [*thread, {"id": "u3", "role": "user", "content": "Sum it up."}])
    assert [r for r in requests if r.get("refused")] == []
    paths = [r["path"].rsplit("/", 1)[-1] for r in requests]
    assert paths == ["messages", "messages", "messages", "responses", "responses", "messages"], paths
    for request in requests[3:5]:
        sent = json.dumps(request["body"])
        assert "openbot.reasoning" not in sent
        for mark in ("sig-1", "sig-2", "sig-3"):
            assert opaque(mark) not in sent, f"Claude's {mark} reached GPT"
    # Back on Claude: its own three steps' thinking, in order, and nothing of GPT's.
    assert sent_back(requests[5]) == ["sig-1", "sig-2", "sig-3"], sent_back(requests[5])
    assert opaque("enc-4") not in json.dumps(requests[5]["body"])


def test_claudes_thinking_keeps_going_back_when_the_thread_moves_to_another_claude_model(app_for):
    """Opus 5.5, then Sonnet 5.5, in one thread: Claude's thinking keeps going back and the run
    answers. Anthropic's way: keep sending the whole conversation; a block the new model can't read
    "never causes an error. The API drops it for that request and doesn't bill it", and don't keep
    a separate history for each model
    (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking, read 12 Dec 2026)."""
    headers = {"x-openbot-agent-token": TOKEN}
    steps = [{"call": True}, {"call": True}, {"text": "Rain in Lima."}, {"text": "Dry."}]
    with fake_reasoning_provider(steps) as (base, requests):
        with _on(app_for, "anthropic", base, "claude-opus-5-5") as client:
            thread, _ = _turn(client, "/", headers, "claude-switch", "opus", [{"id": "u1", "role": "user", "content": "Weather in Lima?"}])
        with _on(app_for, "anthropic", base, "claude-sonnet-5-5") as client:
            _turn(client, "/", headers, "claude-switch", "sonnet", [*thread, {"id": "u2", "role": "user", "content": "And tomorrow?"}])
    assert [r for r in requests if r.get("refused")] == []
    assert requests[3]["body"]["model"] == "claude-sonnet-5-5"
    assert sent_back(requests[3]) == ["sig-1", "sig-2", "sig-3"], sent_back(requests[3])


def test_openais_reasoning_goes_back_when_the_thread_moves_to_another_gpt_model(app_for):
    """GPT-6.1 Sol, then GPT-6.2 Astra: Sol's encrypted items go back, and OpenAI keeps what the new
    model can read and omits the rest, with no error ("Moving to a more capable model within the same
    family preserves compatible reasoning"; on a family switch "the API omits incompatible
    reasoning", https://developers.openai.com/api/docs/guides/reasoning, read 12 Dec 2026)."""
    thread = run_two_turns(app_for, "responses", token=TOKEN)["first"]
    request = _run_on(
        app_for,
        "responses",
        [*thread, {"id": "u3", "role": "user", "content": "And tomorrow?"}],
        model="gpt-6.2-astra",
    )
    assert request["body"]["model"] == "gpt-6.2-astra"
    # Each of Sol's steps' encrypted content, as the provider issued it, in order (compared raw, so
    # whichever fake issued them).
    issued = [
        part["encrypted_content"]
        for message in thread
        if message.get("role") == "assistant" and message.get("encryptedValue")
        for part in json.loads(message["encryptedValue"])["parts"]
    ]
    returned = [item.get("encrypted_content") for item in request["body"]["input"] if item.get("type") == "reasoning"]
    assert len(issued) == 3 and returned == issued, (returned, issued)


def test_another_makers_items_never_go_back_though_the_wire_is_the_same(app_for):
    """Grok's and GPT's reasoning are both Responses items, but xAI and OpenAI are two providers: a
    step Grok wrote is never sent to GPT (AG-UI: only to the producer that issued it)."""
    grok = json.dumps(
        {
            "format": "openbot.reasoning/1",
            "family": "responses",
            "model": "grok-4.7",
            "parts": [{"type": "reasoning", "id": "rs_grok", "summary": [], "encrypted_content": opaque("enc-grok")}],
        }
    )
    request = _run_on(
        app_for,
        "responses",
        [
            {"id": "u1", "role": "user", "content": "Weather in Lima?"},
            {"id": "g1", "role": "assistant", "content": "Light rain.", "encryptedValue": grok},
            {"id": "u2", "role": "user", "content": "And tomorrow?"},
        ],
    )
    sent = json.dumps(request["body"])
    assert opaque("enc-grok") not in sent and "rs_grok" not in sent
    assert "Light rain." in sent

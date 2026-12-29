"""A ChatGPT plan's prompt cache: one session per conversation, and a prompt that only grows.

The plan's backend, `chatgpt.com/backend-api/codex`, reads a call back from its prompt cache only
when the call shares a `session-id` header with the one that wrote it ("ChatGPT derives cache
affinity from the Responses session-id header", openai/codex `codex-rs/core/src/client.rs`, which
sends the header equal to its `prompt_cache_key`), and GPT-6.2 caches nothing sent in a top-level
`instructions` (langchain-ai/langchain#41949, anomalyco/opencode#64542). Before this, every call of
this engine on a plan went without a session and with its system prompt in `instructions`.

Driven as the server drives a conversation: a job whose steps the run answers itself, then the
person's next message in the same thread, then another conversation. Read where it matters: the
headers and body of every call that reached chatgpt.com, at its HTTP boundary.
"""

import json
import sys
from pathlib import Path

import httpx
import httpx2
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))

from run_model_key import prompt_cache_key
from test_model_choice import run, run_body
from test_reminder_from_host import (  # noqa: F401 (`environment` is this module's autouse fixture)
    environment,
    responses_answer,
)
from test_provider_boundaries import _write_synthetic_chatgpt_store

STANDING_ROLE = "You are Ledger Bot. Read each record you are asked to, then add them up."
STEPS = 3


def steps_this_turn(body):
    """The tool results the input carries since the person last spoke."""
    taken = 0
    for item in body["input"]:
        if item.get("role") == "user":
            taken = 0
        elif item.get("type") == "function_call_output":
            taken += 1
    return taken


@pytest.fixture
def chatgpt(monkeypatch, tmp_path):
    """A deployment signed in to a ChatGPT plan, and the plan's backend, recording every call."""
    auth_file = tmp_path / "chatgpt-auth.json"
    _write_synthetic_chatgpt_store(auth_file)
    monkeypatch.setenv("CHATGPT_AUTH_FILE", str(auth_file))
    calls = []
    model_send = httpx2.AsyncClient.send
    tool_send = httpx.AsyncClient.send

    async def codex(client, request, **kwargs):
        if request.url.host != "chatgpt.com":
            return await model_send(client, request, **kwargs)
        assert request.url.path == "/backend-api/codex/responses"
        body = json.loads(request.content)
        calls.append({"headers": dict(request.headers), "body": body})
        # STEPS silent tool steps a turn, then the answer.
        taken = steps_this_turn(body)
        response = responses_answer(body, taken + 1 if taken < STEPS else None, None)
        response.request = request
        return response

    async def tool(client, request, **kwargs):
        if request.url.host != "openbot.test":
            return await tool_send(client, request, **kwargs)
        return httpx.Response(200, json={"text": "18C and dry"}, request=request)

    monkeypatch.setattr(httpx2.AsyncClient, "send", codex)
    monkeypatch.setattr(httpx.AsyncClient, "send", tool)
    return calls


def conversation(content):
    body = run_body(model={"model": "gpt-6.2-sol"}, tools=["read_record"], content=content)
    body["messages"].insert(
        0, {"id": "standing-role:ledger-bot", "role": "system", "content": STANDING_ROLE}
    )
    # The deployment's own tool: the run answers each call itself, step after step.
    body["forwardedProps"]["openbotDeploymentTools"] = ["read_record"]
    return body


def snapshot_of(events):
    return [event for event in events if event["type"] == "MESSAGES_SNAPSHOT"][-1]["messages"]


def without_item_ids(items):
    return [{k: v for k, v in item.items() if k != "id"} for item in items]


def finished(events):
    assert events[-1]["type"] == "RUN_FINISHED", events[-1]
    return events


@pytest.mark.asyncio
async def test_every_call_of_a_conversation_on_a_plan_is_one_cached_session(chatgpt):
    first = conversation("Read records 1 to 3 and add them up.")
    thread = first["threadId"]
    answered = finished(await run(first))
    # The person's next message, in the same conversation: a run of its own.
    second = {
        **first,
        "runId": "run-2",
        "messages": [
            *snapshot_of(answered),
            {"id": "user-2", "role": "user", "content": "Now records 4 to 6."},
        ],
    }
    finished(await run(second))
    ours = list(chatgpt)
    assert len(ours) == 2 * (STEPS + 1), "each turn: its steps, then the answer"

    other = conversation("Read record 9.")
    finished(await run(other))
    theirs = chatgpt[len(ours) :]
    assert theirs

    key = prompt_cache_key(thread)
    assert thread not in key, "the thread's id itself is never sent"
    for call in ours:
        # One session for every step and turn of the conversation, equal to its cache key, as
        # Codex sends them.
        assert call["headers"].get("session-id") == key, call["headers"]
        assert call["body"].get("prompt_cache_key") == key
        # The system prompt is the first input message, never the top-level `instructions`
        # GPT-6.2 does not cache, and nothing else in the input is one.
        assert "instructions" not in call["body"]
        top, *rest = call["body"]["input"]
        assert top["role"] == "developer", top
        assert STANDING_ROLE in json.dumps(top["content"])
        assert not [item for item in rest if item.get("role") in ("system", "developer")]
    # Each call's input starts with the whole of the call before it: the cached prefix only grows.
    # Byte for byte within a turn. Into the next turn, the thread comes back from the server's
    # snapshot, which keeps no provider item ids, so a replayed call's `id` (an item's handle, not
    # words the model reads) is left out of the comparison there.
    for step, (before, after) in enumerate(zip(ours, ours[1:]), start=1):
        sent, now = before["body"]["input"], after["body"]["input"]
        if step == STEPS + 1:
            sent, now = without_item_ids(sent), without_item_ids(now)
        assert now[: len(sent)] == sent, f"call {step + 1} after call {step}"

    # Another conversation is another session.
    other_key = prompt_cache_key(other["threadId"])
    assert other_key != key
    for call in theirs:
        assert call["headers"].get("session-id") == other_key
        assert call["body"].get("prompt_cache_key") == other_key

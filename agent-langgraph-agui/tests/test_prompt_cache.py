"""Anthropic's prompt cache marks, as Claude receives them (prompt_cache.py).

Every Claude request carries three marks: the last tool, the system prompt and the request's own
top-level mark for the conversation. No other provider is sent one, and a proxy that refuses the
field is asked again without it, for good. Read where it matters: the body that reached Anthropic at
its HTTP boundary, through the production AG-UI endpoint.

The live test at the end measures it on Anthropic's own API: the second model call of a turn reads
the whole prefix back from the cache. It runs only with ANTHROPIC_API_KEY set.
"""

import json
import os
import sys
from pathlib import Path
from uuid import uuid4

import httpx2
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src import prompt_cache
from test_model_choice import run, run_body
from test_progress_updates import (  # noqa: F401 (`environment` is this module's autouse fixture)
    ANSWER_STEP,
    FIRST_STEP,
    TOOL_URL,
    claude,
    environment,
    sse,
)

EPHEMERAL = {"type": "ephemeral"}
# A by-hand check only: CI never reaches a real provider, whatever its environment holds.
LIVE_KEY = (
    ""
    if os.environ.get("CI")
    else (os.environ.get("OPENBOT_LIVE_ANTHROPIC_KEY") or "").strip()
)


@pytest.fixture(autouse=True)
def fresh_refusals():
    prompt_cache._refused.clear()
    yield
    prompt_cache._refused.clear()


def weighing(model="claude-sonnet-5-5", content="Weigh crates 1 to 3 and tell me the total."):
    body = run_body(model={"model": model}, tools=["weigh"], content=content)
    body["messages"].insert(
        0,
        {
            "id": "standing-role:test-bot",
            "role": "system",
            "content": "You are Test Bot. Weigh what you are asked to, then add it up.",
        },
    )
    body["forwardedProps"]["openbotDeploymentTools"] = ["weigh"]
    return body


def marks(body):
    found = []
    if body.get("cache_control"):
        found.append("top-level")
    for tool in body.get("tools") or []:
        if tool.get("cache_control"):
            found.append(f"tool:{tool['name']}")
    system = body.get("system")
    if isinstance(system, list):
        found += ["system" for block in system if block.get("cache_control")]
    for message in body.get("messages") or []:
        if isinstance(message.get("content"), list):
            found += ["message" for block in message["content"] if block.get("cache_control")]
    return found


@pytest.mark.asyncio
async def test_every_claude_step_marks_the_tools_the_instructions_and_the_conversation(monkeypatch):
    with claude(monkeypatch, [FIRST_STEP, ANSWER_STEP]) as requests:
        await run(weighing())

    assert len(requests) == 2, "a tool step and the answer, in one run"
    for request in requests:
        body = request["body"]
        assert marks(body) == ["top-level", "tool:weigh", "system"]
        assert body["cache_control"] == EPHEMERAL
        assert "You are Test Bot." in body["system"][0]["text"]


@pytest.mark.asyncio
async def test_a_proxy_that_refuses_cache_control_is_asked_again_without_it_and_never_again(
    monkeypatch,
):
    requests = []
    original = httpx2.AsyncClient.send

    async def proxy(client, request, **kwargs):
        if request.url.host != "anthropic.test":
            return await original(client, request, **kwargs)
        body = json.loads(request.content)
        requests.append(body)
        if "cache_control" in json.dumps(body):
            return httpx2.Response(
                400,
                json={
                    "type": "error",
                    "error": {
                        "type": "invalid_request_error",
                        "message": "cache_control: Extra inputs are not permitted",
                    },
                },
                request=request,
            )
        return httpx2.Response(
            200,
            content=sse(body["model"], ANSWER_STEP, "end_turn"),
            headers={"content-type": "text/event-stream"},
            request=request,
        )

    with claude(monkeypatch, []):
        monkeypatch.setattr(httpx2.AsyncClient, "send", proxy)
        first = await run(weighing())
        second = await run(weighing())

    for events in (first, second):
        assert events[-1]["type"] == "RUN_FINISHED", events[-1]
    assert [bool(marks(body)) for body in requests] == [True, False, False]


@pytest.mark.asyncio
async def test_openai_is_sent_no_cache_marks(monkeypatch):
    monkeypatch.setenv("BOT_PROVIDER", "openai")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-synthetic")
    monkeypatch.setenv("OPENAI_BASE_URL", "http://openai.test/v1")
    sent = []
    original = httpx2.AsyncClient.send

    async def openai(client, request, **kwargs):
        if request.url.host != "openai.test":
            return await original(client, request, **kwargs)
        sent.append(request)
        chunk = {
            "id": "c",
            "object": "chat.completion.chunk",
            "created": 0,
            "model": "gpt-5.2",
            "choices": [{"index": 0, "delta": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
        }
        return httpx2.Response(
            200,
            content=f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n".encode(),
            headers={"content-type": "text/event-stream"},
            request=request,
        )

    monkeypatch.setattr(httpx2.AsyncClient, "send", openai)
    events = await run(weighing("gpt-5.2"))
    assert events[-1]["type"] == "RUN_FINISHED", events[-1]
    assert sent, "OpenAI was asked"
    assert all(b"cache_control" not in request.content for request in sent)


@pytest.mark.asyncio
@pytest.mark.skipif(not LIVE_KEY, reason="OPENBOT_LIVE_ANTHROPIC_KEY is not set")
async def test_live_the_second_call_of_a_turn_reads_the_prefix_back(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", LIVE_KEY)
    monkeypatch.delenv("ANTHROPIC_BASE_URL", raising=False)
    usage = []
    original = httpx2.AsyncClient.send

    async def recorded(client, request, **kwargs):
        response = await original(client, request, **kwargs)
        if request.url.host != "api.anthropic.com":
            return response
        await response.aread()
        for line in response.text.splitlines():
            if line.startswith("data:"):
                event = json.loads(line[5:])
                if event.get("type") == "message_start":
                    usage.append(event["message"]["usage"])
        return response

    import httpx

    original_httpx = httpx.AsyncClient.send

    async def tool(client, request, **kwargs):
        if request.url.host != "openbot.test":
            return await original_httpx(client, request, **kwargs)
        return httpx.Response(200, json={"text": "Crates: 12 kg, 14 kg, 16 kg."}, request=request)

    monkeypatch.setattr(httpx2.AsyncClient, "send", recorded)
    monkeypatch.setattr(httpx.AsyncClient, "send", tool)
    monkeypatch.setenv("OPENBOT_TOOL_URL", TOOL_URL)
    body = weighing(content="Weigh crates 1 to 3 with the weigh tool, then tell me the total.")
    # A built-in Bot's instructions are about ten thousand tokens; these are as long.
    rules = "\n".join(
        f"Rule {n}: when asked about topic {n}, answer plainly, cite the tool you used, and never "
        "invent a figure the tools did not give you."
        for n in range(1, 301)
    )
    body["messages"][0]["content"] += f"\n{rules}\nRun {uuid4()}."
    events = await run(body)
    print("usage", json.dumps(usage))
    assert events[-1]["type"] == "RUN_FINISHED", events[-1]
    assert len(usage) >= 2, usage
    assert usage[0]["cache_creation_input_tokens"] > 5_000, usage
    assert usage[1]["cache_read_input_tokens"] > 5_000, usage

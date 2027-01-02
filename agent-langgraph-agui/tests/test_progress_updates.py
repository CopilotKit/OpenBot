"""A Claude model's progress updates, asked for and shown as progress lines in the turn's fold.

Claude Opus 5.5, Sonnet 5.5 and the Fable and Mythos 5.x models write a short progress update
before a tool call, as a `thinking` block of its own with its own signature. Under the default
`display` its text is empty, so a Bot on one of them said nothing on a long job. Asked for with
`thinking: {"type": "adaptive", "display": "updates"}` and the beta header
`thinking-display-updates-2026-08-18`, reasoning blocks stay empty and each progress update carries
its text: "any `thinking` block with non-empty text is a progress update, so render those and
nothing else" (platform.claude.com/docs/en/build-with-claude/thinking#progress-updates).

Each check goes through the production AG-UI endpoint, and reads what reached Anthropic at its HTTP
boundary (the `httpx2` client the Anthropic SDK sends with) and what the run streamed back.
"""

import json
import sys
from contextlib import contextmanager
from pathlib import Path

import httpx
import httpx2
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src import main
from test_model_choice import TOKEN, run, run_body

ANTHROPIC = "http://anthropic.test"
TOOL_URL = "http://openbot.test/api/agent-tools/call"
BETA = "thinking-display-updates-2026-08-18"
LINE = "I'll weigh the three crates, then add them up."
SIGNATURE = "c2lnbmVkLXByb2dyZXNzLXVwZGF0ZQ=="
EMPTY_SIGNATURE = "c2lnbmVkLWVtcHR5LXJlYXNvbmluZw=="


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    for name in ["BOT_MODEL", "CHATGPT_AUTH_FILE", "OPENAI_API_KEY", "OPENAI_BASE_URL"]:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    monkeypatch.setenv("BOT_PROVIDER", "anthropic")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-synthetic")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", ANTHROPIC)
    monkeypatch.setenv("AGENT_TOOL_TOKEN", "synthetic-tool-token")
    monkeypatch.setenv("OPENBOT_TOOL_URL", TOOL_URL)


def sse(model, blocks, stop_reason):
    """A streamed Messages API answer, block by block, as Anthropic sends one."""
    events = [
        {
            "type": "message_start",
            "message": {
                "id": "msg_progress",
                "type": "message",
                "role": "assistant",
                "model": model,
                "content": [],
                "stop_reason": None,
                "stop_sequence": None,
                "usage": {"input_tokens": 10, "output_tokens": 0},
            },
        }
    ]
    for index, block in enumerate(blocks):
        if block["type"] == "thinking":
            events += [
                {
                    "type": "content_block_start",
                    "index": index,
                    "content_block": {"type": "thinking", "thinking": "", "signature": ""},
                },
                # Every thinking block streams one `thinking_delta`, empty under "omitted" and for
                # a reasoning block under "updates" (#streaming-thinking).
                {
                    "type": "content_block_delta",
                    "index": index,
                    "delta": {"type": "thinking_delta", "thinking": block["thinking"]},
                },
                {
                    "type": "content_block_delta",
                    "index": index,
                    "delta": {"type": "signature_delta", "signature": block["signature"]},
                },
            ]
        elif block["type"] == "tool_use":
            events += [
                {
                    "type": "content_block_start",
                    "index": index,
                    "content_block": {
                        "type": "tool_use",
                        "id": block["id"],
                        "name": block["name"],
                        "input": {},
                    },
                },
                {
                    "type": "content_block_delta",
                    "index": index,
                    "delta": {"type": "input_json_delta", "partial_json": json.dumps(block["input"])},
                },
            ]
        else:
            events += [
                {
                    "type": "content_block_start",
                    "index": index,
                    "content_block": {"type": "text", "text": ""},
                },
                {
                    "type": "content_block_delta",
                    "index": index,
                    "delta": {"type": "text_delta", "text": block["text"]},
                },
            ]
        events.append({"type": "content_block_stop", "index": index})
    events += [
        {
            "type": "message_delta",
            "delta": {"stop_reason": stop_reason, "stop_sequence": None},
            "usage": {"output_tokens": 20},
        },
        {"type": "message_stop"},
    ]
    return "".join(
        f"event: {event['type']}\ndata: {json.dumps(event)}\n\n" for event in events
    ).encode()


# The first step: a progress update and an empty reasoning block ahead of the call they introduce,
# as Opus 5.5 streams them under "updates" (#progress-updates, the response after a tool result).
FIRST_STEP = [
    {"type": "thinking", "thinking": "", "signature": EMPTY_SIGNATURE},
    {"type": "thinking", "thinking": LINE, "signature": SIGNATURE},
    {"type": "tool_use", "id": "toolu_weigh", "name": "weigh", "input": {"crates": 3}},
]
ANSWER_STEP = [{"type": "text", "text": "The three crates weigh 42 kg."}]


@contextmanager
def claude(monkeypatch, steps):
    """Anthropic's Messages API answering each request with the next step, and the tool callback."""
    requests = []
    answers = iter(steps)
    anthropic_send = httpx2.AsyncClient.send
    tool_send = httpx.AsyncClient.send

    async def model(client, request, **kwargs):
        if request.url.host != "anthropic.test":
            return await anthropic_send(client, request, **kwargs)
        body = json.loads(request.content)
        requests.append({"headers": dict(request.headers), "body": body})
        blocks = next(answers)
        stop = "tool_use" if any(block["type"] == "tool_use" for block in blocks) else "end_turn"
        return httpx2.Response(
            200,
            content=sse(body["model"], blocks, stop),
            headers={"content-type": "text/event-stream"},
            request=request,
        )

    async def tool(client, request, **kwargs):
        if request.url.host != "openbot.test":
            return await tool_send(client, request, **kwargs)
        return httpx.Response(200, json={"text": "Crates: 12 kg, 14 kg, 16 kg."}, request=request)

    monkeypatch.setattr(httpx2.AsyncClient, "send", model)
    monkeypatch.setattr(httpx.AsyncClient, "send", tool)
    yield requests


def weighing(model, effort=None):
    body = run_body(
        model={"model": model, **({"reasoningEffort": effort} if effort else {})},
        tools=["weigh"],
        content="Weigh crates 1 to 3 and tell me the total.",
    )
    body["forwardedProps"]["openbotDeploymentTools"] = ["weigh"]
    return body


def said(events):
    return [
        "".join(
            event["delta"]
            for event in events
            if event["type"] == "TEXT_MESSAGE_CONTENT" and event["messageId"] == started["messageId"]
        )
        for started in events
        if started["type"] == "TEXT_MESSAGE_START"
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("model", "effort"),
    [
        ("claude-opus-5-5", "xhigh"),
        ("claude-opus-5-5", None),
        ("claude-sonnet-5-5", "high"),
        ("claude-opus-5-6", "high"),
        ("claude-sonnet-5-6", None),
        ("claude-fable-5-2", None),
        ("claude-mythos-5-1", None),
        # A gateway's spellings of the same models.
        ("anthropic/claude-opus-5.5", None),
        ("claude-sonnet-5.5", None),
    ],
)
async def test_a_model_that_writes_progress_updates_is_asked_for_them(monkeypatch, model, effort):
    with claude(monkeypatch, [ANSWER_STEP]) as requests:
        await run(weighing(model, effort))

    [request] = requests
    assert request["body"]["thinking"] == {"type": "adaptive", "display": "updates"}
    assert BETA in request["headers"].get("anthropic-beta", "").split(",")
    # The run's effort still goes as it did.
    assert request["body"].get("output_config") == ({"effort": effort} if effort else None)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "model",
    ["claude-opus-5", "claude-sonnet-5", "claude-opus-4-8", "claude-haiku-5-5", "claude-fable-5-3"],
)
async def test_any_other_claude_model_is_sent_what_it_was_before(monkeypatch, model):
    with claude(monkeypatch, [ANSWER_STEP]) as requests:
        await run(weighing(model))

    [request] = requests
    assert "thinking" not in request["body"]
    assert BETA not in request["headers"].get("anthropic-beta", "")


@pytest.mark.asyncio
async def test_a_progress_update_is_a_progress_line_and_its_signed_block_goes_back_unchanged(
    monkeypatch,
):
    with claude(monkeypatch, [FIRST_STEP, ANSWER_STEP]) as requests:
        events = await run(weighing("claude-opus-5-5"))

    kinds = [event["type"] for event in events]
    assert kinds[0] == "RUN_STARTED" and kinds[-1] == "RUN_FINISHED", kinds
    # The progress update is a status line on the reasoning channel, nothing for the empty
    # reasoning block; only the answer is the Bot's words (working_lines.py).
    assert said(events) == ["The three crates weigh 42 kg."]
    lines = "".join(
        event["delta"] for event in events if event["type"] == "REASONING_MESSAGE_CONTENT"
    )
    assert lines == LINE
    line_end = kinds.index("REASONING_END")
    call = kinds.index("TOOL_CALL_START")
    assert line_end < call, "the line is shown before the call it introduces"
    # The snapshot the conversation is kept as: the line as a reasoning row, then the step's
    # message, with no words of its own and its call.
    snapshot = [event for event in events if event["type"] == "MESSAGES_SNAPSHOT"][-1]
    line_id = events[kinds.index("REASONING_START")]["messageId"]
    ids = [message["id"] for message in snapshot["messages"]]
    [row] = [message for message in snapshot["messages"] if message["id"] == line_id]
    assert row["role"] == "reasoning" and row["content"] == LINE
    kept = snapshot["messages"][ids.index(line_id) + 1]
    assert kept["role"] == "assistant" and not kept.get("content"), kept
    assert [call["function"]["name"] for call in kept["toolCalls"]] == ["weigh"]
    # And the step's sealed value, on that message, both thinking blocks in it.
    [sealed] = [
        event
        for event in events
        if event["type"] == "REASONING_ENCRYPTED_VALUE" and event["entityId"] == kept["id"]
    ]
    assert kept["encryptedValue"] == sealed["encryptedValue"]
    assert EMPTY_SIGNATURE in sealed["encryptedValue"] and SIGNATURE in sealed["encryptedValue"]

    # The next step is sent both thinking blocks exactly as Claude gave them, signatures and all.
    assistant = [m for m in requests[1]["body"]["messages"] if m["role"] == "assistant"][-1]
    thinking = [block for block in assistant["content"] if block["type"] == "thinking"]
    assert thinking == [
        {"type": "thinking", "thinking": "", "signature": EMPTY_SIGNATURE},
        {"type": "thinking", "thinking": LINE, "signature": SIGNATURE},
    ]
    assert not [block for block in assistant["content"] if block["type"] == "text"]


@pytest.mark.asyncio
async def test_thinking_is_left_as_it_was_where_updates_were_not_asked_for(monkeypatch):
    # Claude Opus 5 at an effort is sent summarized thinking by langchain-anthropic, as before: its
    # text is the model's reasoning, never a line of the Bot's.
    with claude(monkeypatch, [FIRST_STEP, ANSWER_STEP]) as requests:
        events = await run(weighing("claude-opus-5", "high"))

    assert requests[0]["body"].get("thinking", {}).get("display") != "updates"
    assert said(events) == ["The three crates weigh 42 kg."]
    assert "REASONING_START" in [event["type"] for event in events]


def test_each_newer_claude_model_the_lock_offers_keeps_the_rules_the_one_before_it_has():
    # Opus 5.6 and Sonnet 5.6 (21 Dec 2026) kept 5.5's progress updates and its thinking binding,
    # and each rule named 5.5 alone: checked against every Claude model the shipped lock offers on
    # this harness.
    from claude_line_contract import claude_verified, newer_models_missed
    from reasoning_carry import preserves_thinking
    from src.progress_updates import writes_progress_updates

    verified = claude_verified("agent-langgraph-agui")
    assert "claude-opus-5-6" in verified
    rules = {
        "writes progress updates": writes_progress_updates,
        "binds its thinking": preserves_thinking,
    }
    assert newer_models_missed(verified, rules) == []

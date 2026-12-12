"""A Claude model's progress updates, asked for and shown as the Bot's own lines.

Claude Opus 5.5, Sonnet 5.5 and the Fable and Mythos 5.x models write a short progress update
before a tool call, as a `thinking` block of its own with its own signature. Under the default
`display` its text is empty, so a Bot on one of them said nothing on a long job. Asked for with
`thinking: {"type": "adaptive", "display": "updates"}` and the beta header
`thinking-display-updates-2026-08-18`, reasoning blocks stay empty and each progress update carries
its text: "any `thinking` block with non-empty text is a progress update, so render those and
nothing else" (platform.claude.com/docs/en/build-with-claude/thinking#progress-updates).

Each check goes through the production AG-UI endpoint. Claude is aimock (`model_answers.py`),
strict: it answers in the Messages API's own stream, signs every thinking block it serves, and
refuses a turn sent back with a block changed or moved, as Anthropic does. Read where it matters:
what reached it (aimock's journal) and what the run streamed back.
"""

import sys
from contextlib import contextmanager
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from model_answers import answering, in_turn
from test_model_choice import TOKEN, run, run_body

TOOL_URL = "http://openbot.test/api/agent-tools/call"
BETA = "thinking-display-updates-2026-08-18"
LINE = "I'll weigh the three crates, then add them up."
SIGNATURE = "c2lnbmVkLXByb2dyZXNzLXVwZGF0ZQ=="
EMPTY_SIGNATURE = "c2lnbmVkLWVtcHR5LXJlYXNvbmluZw=="


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    for name in ["ANTHROPIC_BASE_URL", "BOT_MODEL", "CHATGPT_AUTH_FILE", "OPENAI_API_KEY", "OPENAI_BASE_URL"]:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    monkeypatch.setenv("BOT_PROVIDER", "anthropic")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-synthetic")
    monkeypatch.setenv("AGENT_TOOL_TOKEN", "synthetic-tool-token")
    monkeypatch.setenv("OPENBOT_TOOL_URL", TOOL_URL)


# The first step: a progress update and an empty reasoning block ahead of the call they introduce,
# as Opus 5.5 streams them under "updates" (#progress-updates, the response after a tool result),
# each with the signature Claude gave it.
FIRST_STEP = {
    "thinkingBlocks": [
        {"thinking": "", "signature": EMPTY_SIGNATURE},
        {"thinking": LINE, "signature": SIGNATURE},
    ],
    "toolCalls": [{"id": "toolu_weigh", "name": "weigh", "arguments": '{"crates": 3}'}],
}
ANSWER_STEP = {"content": "The three crates weigh 42 kg."}


@contextmanager
def claude(monkeypatch, steps):
    """Anthropic's Messages API, served by aimock, answering request N with step N; and OpenBot's
    own tool callback (`/api/agent-tools/call`), which answers a deployment tool's call in the run.
    Yields what Claude was sent (`Provider.requests`)."""
    tool_send = httpx.AsyncClient.send

    async def tool(client, request, **kwargs):
        if request.url.host != "openbot.test":
            return await tool_send(client, request, **kwargs)
        return httpx.Response(200, json={"text": "Crates: 12 kg, 14 kg, 16 kg."}, request=request)

    with answering(in_turn(*({"response": step} for step in steps))) as served:
        monkeypatch.setenv("ANTHROPIC_BASE_URL", served.url)
        monkeypatch.setattr(httpx.AsyncClient, "send", tool)
        yield served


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
        ("claude-fable-5-2", None),
        ("claude-mythos-5-1", None),
        # A gateway's spellings of the same models.
        ("anthropic/claude-opus-5.5", None),
        ("claude-sonnet-5.5", None),
    ],
)
async def test_a_model_that_writes_progress_updates_is_asked_for_them(monkeypatch, model, effort):
    with claude(monkeypatch, [ANSWER_STEP]) as served:
        await run(weighing(model, effort))

    [request] = served.requests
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
    with claude(monkeypatch, [ANSWER_STEP]) as served:
        await run(weighing(model))

    [request] = served.requests
    assert "thinking" not in request["body"]
    assert BETA not in request["headers"].get("anthropic-beta", "")


@pytest.mark.asyncio
async def test_a_progress_update_is_the_bots_line_and_its_signed_block_goes_back_unchanged(
    monkeypatch,
):
    with claude(monkeypatch, [FIRST_STEP, ANSWER_STEP]) as served:
        events = await run(weighing("claude-opus-5-5"))

    kinds = [event["type"] for event in events]
    assert kinds[0] == "RUN_STARTED" and kinds[-1] == "RUN_FINISHED", kinds
    # One line for the progress update, nothing for the empty reasoning block, then the answer.
    assert said(events) == [LINE, "The three crates weigh 42 kg."]
    assert not [kind for kind in kinds if kind.startswith("REASONING")]
    first_line = next(
        index for index, event in enumerate(events) if event["type"] == "TEXT_MESSAGE_START"
    )
    call = next(
        index for index, event in enumerate(events) if event["type"] == "TOOL_CALL_START"
    )
    assert first_line < call, "the line is shown before the call it introduces"
    # The snapshot the conversation is kept as says the line too, under the id it streamed with.
    snapshot = [event for event in events if event["type"] == "MESSAGES_SNAPSHOT"][-1]
    line_id = events[first_line]["messageId"]
    [kept] = [message for message in snapshot["messages"] if message["id"] == line_id]
    assert kept["content"] == LINE
    assert [call["function"]["name"] for call in kept["toolCalls"]] == ["weigh"]

    # The next step is sent both thinking blocks exactly as Claude gave them, signatures and all.
    assistant = [m for m in served.requests[1]["body"]["messages"] if m["role"] == "assistant"][-1]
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
    with claude(monkeypatch, [FIRST_STEP, ANSWER_STEP]) as served:
        events = await run(weighing("claude-opus-5", "high"))

    assert served.requests[0]["body"].get("thinking", {}).get("display") != "updates"
    assert said(events) == ["The three crates weigh 42 kg."]
    assert "REASONING_START" in [event["type"] for event in events]

"""A progress update the model writes between tool calls reaches the person as a status line.

On Claude Opus 5.5, Sonnet 5.5 and the Fable and Mythos 5 models, a progress update comes back as
a `thinking` block of its own just before the call it introduces, with text under the
`thinking.display: "updates"` Claude Code asks for on those models
(https://platform.claude.com/docs/en/build-with-claude/thinking#progress-updates). It goes out as
AG-UI reasoning, which the apps draw in the turn's fold, never as the Bot's words: found in
dogfooding, 16 Dec 2026, an update said as the Bot's words was its summarizer declining, and it
stood as the Bot's answer. An update that is not a progress line (shared/progress_update.py) is
dropped. An empty thinking block shows nothing, and on other models a thinking block with text is
reasoning and stays reasoning.

Real AG-UI adapter and SDK message types; the Claude process is a controlled fake that sends a
progress update the way the API streams one under "updates": an empty reasoning block, then the
update's text as `thinking_delta` events and its signature, then the `tool_use` it introduces.
"""

import asyncio
import sys
from pathlib import Path

import claude_agent_sdk
import pytest
from ag_ui.core import EventType, RunAgentInput
from claude_agent_sdk import (
    AssistantMessage,
    ResultMessage,
    TextBlock,
    ThinkingBlock,
    ToolResultBlock,
    ToolUseBlock,
    UserMessage,
)
from claude_agent_sdk.types import StreamEvent

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.adapter import OpenBotClaudeAgentAdapter
from src.progress import writes_progress_updates

UPDATE = "Found 8 open deals. Checking each contact's email and calendar now."
ANSWER = "I posted the status of all 8 open deals to #sales and flagged two."


def streamed(*events):
    return [StreamEvent(uuid="stream", session_id="thread-deals", event=event) for event in events]


def thinking(index, model, text=""):
    """A thinking block as the API streams it under "updates": its text, if any, then its signature."""
    return [
        *streamed({"type": "content_block_start", "index": index, "content_block": {"type": "thinking", "thinking": ""}}),
        *streamed(
            *[
                {"type": "content_block_delta", "index": index, "delta": {"type": "thinking_delta", "thinking": part}}
                for part in ([text[:20], text[20:]] if text else [])
            ],
            {"type": "content_block_delta", "index": index, "delta": {"type": "signature_delta", "signature": "sig"}},
        ),
        AssistantMessage(content=[ThinkingBlock(thinking=text, signature="sig")], model=model),
        *streamed({"type": "content_block_stop", "index": index}),
    ]


def conversation(model):
    """A step that writes a progress update before its call, then the answer."""
    return [
        *streamed({"type": "message_start", "message": {"id": "msg_1", "model": model, "role": "assistant", "content": []}}),
        *thinking(0, model),
        *thinking(1, model, UPDATE),
        *streamed(
            {"type": "content_block_start", "index": 2, "content_block": {"type": "tool_use", "id": "toolu_deals", "name": "WebSearch"}},
            {"type": "content_block_delta", "index": 2, "delta": {"type": "input_json_delta", "partial_json": '{"query": "deals"}'}},
        ),
        AssistantMessage(content=[ToolUseBlock(id="toolu_deals", name="WebSearch", input={"query": "deals"})], model=model),
        *streamed(
            {"type": "content_block_stop", "index": 2},
            {"type": "message_delta", "delta": {"stop_reason": "tool_use", "stop_sequence": None}},
            {"type": "message_stop"},
        ),
        UserMessage(content=[ToolResultBlock(tool_use_id="toolu_deals", content="8 deals")]),
        *streamed({"type": "message_start", "message": {"id": "msg_2", "model": model, "role": "assistant", "content": []}}),
        *thinking(0, model),
        *streamed({"type": "content_block_start", "index": 1, "content_block": {"type": "text", "text": ""}}),
        *streamed({"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": ANSWER}}),
        AssistantMessage(content=[TextBlock(text=ANSWER)], model=model),
        *streamed(
            {"type": "content_block_stop", "index": 1},
            {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}},
            {"type": "message_stop"},
        ),
        ResultMessage(
            subtype="success",
            duration_ms=1,
            duration_api_ms=1,
            is_error=False,
            num_turns=2,
            session_id="thread-deals",
            result=ANSWER,
        ),
    ]


@pytest.fixture
def claude(monkeypatch):
    script = {}

    class Client:
        def __init__(self, options):
            self.options = options

        async def connect(self):
            pass

        async def disconnect(self):
            pass

        async def interrupt(self):
            pass

        async def query(self, prompt, session_id):
            pass

        async def receive_response(self):
            for sent in script["messages"]:
                yield sent

    monkeypatch.setattr(claude_agent_sdk, "ClaudeSDKClient", Client)
    return script


def run(model):
    request = RunAgentInput.model_validate(
        {
            "threadId": "thread-deals",
            "runId": "run-1",
            "state": {},
            "messages": [{"id": "user-1", "role": "user", "content": "Post a status of my open deals to #sales."}],
            "tools": [],
            "context": [],
            "forwardedProps": {"openbotModel": {"model": model}},
        }
    )

    async def scenario():
        adapter = OpenBotClaudeAgentAdapter(name="openbot")
        try:
            async with asyncio.timeout(2):
                return [event async for event in adapter.run(request)]
        finally:
            await adapter.shutdown()

    return asyncio.run(scenario())


def replies(events):
    """Each text message the run streamed, in order, as the person watched it arrive."""
    texts = {}
    for event in events:
        if event.type == EventType.TEXT_MESSAGE_START:
            texts[event.message_id] = ""
        if event.type == EventType.TEXT_MESSAGE_CONTENT:
            texts[event.message_id] += event.delta
    return texts


def reasoning(events):
    return "".join(event.delta for event in events if event.type == EventType.REASONING_MESSAGE_CONTENT)


@pytest.mark.parametrize("model", ["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2"])
def test_a_progress_update_is_a_status_line_before_the_call_it_introduces_never_the_bots_words(claude, model):
    # Found in dogfooding, 16 Dec 2026: said as the Bot's words, an update whose summary declined to
    # summarize stood in the conversation as its answer. It is AG-UI reasoning, drawn in the fold.
    claude["messages"] = conversation(model)
    events = run(model)

    assert list(replies(events).values()) == [ANSWER]
    assert reasoning(events) == UPDATE
    # Where it was written: before the call it introduces.
    kinds = [event.type for event in events]
    [call] = [event for event in events if event.type == EventType.TOOL_CALL_START]
    assert kinds.index(EventType.REASONING_MESSAGE_CONTENT) < events.index(call)
    # The history a reload draws has it nowhere among the Bot's words.
    [snapshot] = [event for event in events if event.type == EventType.MESSAGES_SNAPSHOT]
    said = [message.content for message in snapshot.messages if message.role == "assistant" and message.content]
    assert said == [ANSWER]
    assert events[-1].type == EventType.RUN_FINISHED


def test_an_update_that_is_not_a_progress_line_is_dropped(claude):
    # As Claude Sonnet 5.5's update was summarized in dogfooding, 16 Dec 2026.
    refused = (
        "The narration you've sent is a general explanation of why people track monthly spending, not "
        "narration of my work on a task, so there is no tool output or next step to report. I'll leave it at "
        "that rather than invent a rewrite."
    )
    messages = conversation("claude-sonnet-5-5")
    claude["messages"] = [
        replace_thinking(sent, UPDATE, refused) for sent in messages
    ]
    events = run("claude-sonnet-5-5")

    assert reasoning(events) == ""
    assert list(replies(events).values()) == [ANSWER]
    assert any(event.type == EventType.TOOL_CALL_START for event in events)
    assert events[-1].type == EventType.RUN_FINISHED


def replace_thinking(sent, old, new):
    """The same message with an update's text swapped, wherever it is carried."""
    if isinstance(sent, StreamEvent):
        delta = sent.event.get("delta") or {}
        if delta.get("type") == "thinking_delta" and delta.get("thinking"):
            # The update streams in two pieces: the whole new text goes in the first, none in the second.
            text = new if old.startswith(delta["thinking"]) else ""
            return StreamEvent(
                uuid=sent.uuid,
                session_id=sent.session_id,
                event={**sent.event, "delta": {**delta, "thinking": text}},
            )
        return sent
    if isinstance(sent, AssistantMessage):
        return AssistantMessage(
            content=[
                ThinkingBlock(thinking=new, signature=block.signature)
                if isinstance(block, ThinkingBlock) and block.thinking == old
                else block
                for block in sent.content
            ],
            model=sent.model,
        )
    return sent


def test_thinking_text_on_a_model_without_progress_updates_stays_reasoning(claude):
    # Opus 4.6 summarizes its reasoning by default: thinking with text there is reasoning.
    claude["messages"] = conversation("claude-opus-4-6")
    events = run("claude-opus-4-6")

    assert list(replies(events).values()) == [ANSWER]
    assert reasoning(events) == UPDATE


def test_the_models_that_write_progress_updates_by_the_names_they_arrive_under():
    for model in [
        "claude-opus-5-5",
        "claude-sonnet-5-5",
        "claude-opus-5-6",
        "claude-sonnet-5-6",
        "claude-opus-5-6[1m]",
        "anthropic/claude-sonnet-5.6",
        "claude-fable-5",
        "claude-fable-5-1",
        "claude-fable-5-2",
        "claude-mythos-5",
        "claude-mythos-5-1",
        "claude-mythos-5-2",
        "claude-opus-5-5[1m]",
        "anthropic/claude-opus-5-5",
        "anthropic:claude-sonnet-5-5",
        "claude-opus-5.5",
        "Claude-Fable-5.2",
    ]:
        assert writes_progress_updates(model), model
    for model in [
        "claude-opus-5",
        "claude-sonnet-5",
        "claude-opus-4-8",
        "claude-opus-4-6",
        "claude-sonnet-4-6",
        "claude-haiku-5-5",
        "claude-haiku-4-5-20251001",
        "claude-fable-5-3",
        "gpt-6.1",
        "gemini-3.1-pro-preview",
        "",
        None,
    ]:
        assert not writes_progress_updates(model), model


def test_each_newer_claude_model_the_lock_offers_writes_updates_when_the_one_before_it_does():
    # Opus 5.6 and Sonnet 5.6 (21 Dec 2026) kept 5.5's progress updates, and the rule named 5.5
    # alone: checked against every Claude model the shipped lock offers on this harness.
    from claude_line_contract import claude_verified, newer_models_missed

    verified = claude_verified("agent-claude-sdk")
    assert "claude-opus-5-6" in verified
    assert newer_models_missed(verified, {"writes progress updates": writes_progress_updates}) == []

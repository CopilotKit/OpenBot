"""An answer that reaches its output limit is recovered by the engine itself, the way Claude Code does
it (shared/output_limit.py, model_retries.py): sent once more with the model's largest answer where a
smaller one was asked for, then carried on with a hidden note up to three times, its words joined in
the one message the person is reading. A call the cap cut off part way is never run. The person is
told only once every try is used up.

Before: the run ended at the first capped answer as if it were whole. A reply stopped mid-sentence
and looked finished, and a cut-off call's arguments, which the integration closes itself when it reads
a stream, went on to be run with their last value cut short.

Through the production AG-UI endpoint, with the engine's real model client. Claude's answers are
Anthropic's streamed Messages API shape, with the stop Anthropic sends at the cap (`max_tokens`).
OpenAI's are its own, recorded from its API once at a deliberately small cap
(fixtures/aimock/output-limit-openai.json) and replayed by aimock. No test calls a model provider.
"""

import json
import sys
from contextlib import contextmanager
from pathlib import Path

import httpx2
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tests"))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))

from aimock_recorded import recorded
from output_limit import (
    CARRY_ON,
    CARRY_ON_UNSAID,
    OUTPUT_LIMIT_MESSAGE,
    capped_answer,
    max_output_for,
    starting_output_cap,
)
from test_model_choice import TOKEN, run, run_body

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "aimock"


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    for name in [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_BASE_URL",
        "BOT_MAX_OUTPUT_TOKENS",
        "BOT_MODEL",
        "BOT_PROVIDER",
        "CHATGPT_AUTH_FILE",
        "COPILOTKIT_OPENAI_API",
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
    ]:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)


def _messages_sse(model, blocks, stop_reason):
    """A streamed Messages API answer as Anthropic sends one; a call's `partial_json` as written."""
    events = [
        {
            "type": "message_start",
            "message": {
                "id": "msg_capped",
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
        if block["type"] == "tool_use":
            events += [
                {
                    "type": "content_block_start",
                    "index": index,
                    "content_block": {"type": "tool_use", "id": block["id"], "name": block["name"], "input": {}},
                },
                {
                    "type": "content_block_delta",
                    "index": index,
                    "delta": {"type": "input_json_delta", "partial_json": block["partial_json"]},
                },
            ]
        elif block["type"] == "thinking":
            # As Claude 5.5 sends thinking by default: its text empty, the whole of it in the signature.
            events += [
                {
                    "type": "content_block_start",
                    "index": index,
                    "content_block": {"type": "thinking", "thinking": "", "signature": ""},
                },
                {
                    "type": "content_block_delta",
                    "index": index,
                    "delta": {"type": "signature_delta", "signature": "thinking-only-signature"},
                },
            ]
        else:
            events += [
                {"type": "content_block_start", "index": index, "content_block": {"type": "text", "text": ""}},
                {"type": "content_block_delta", "index": index, "delta": {"type": "text_delta", "text": block["text"]}},
            ]
        events.append({"type": "content_block_stop", "index": index})
    events += [
        {"type": "message_delta", "delta": {"stop_reason": stop_reason, "stop_sequence": None}, "usage": {"output_tokens": 20}},
        {"type": "message_stop"},
    ]
    return "".join(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n" for event in events).encode()


@contextmanager
def claude(monkeypatch, steps):
    """Anthropic answering each request with the next (blocks, stop reason)."""
    monkeypatch.setenv("BOT_PROVIDER", "anthropic")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-synthetic")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "http://anthropic.test")
    requests = []
    answers = iter(steps)
    original = httpx2.AsyncClient.send

    async def answer(client, request, **kwargs):
        if request.url.host != "anthropic.test":
            return await original(client, request, **kwargs)
        body = json.loads(request.content)
        requests.append(body)
        blocks, stop = next(answers)
        return httpx2.Response(
            200,
            content=_messages_sse(body["model"], blocks, stop),
            headers={"content-type": "text/event-stream"},
            request=request,
        )

    monkeypatch.setattr(httpx2.AsyncClient, "send", answer)
    yield requests


def text(words):
    return {"type": "text", "text": words}


def said(events):
    return "".join(event["delta"] for event in events if event["type"] == "TEXT_MESSAGE_CONTENT")


def run_types(events):
    return [event["type"] for event in events if event["type"].startswith("RUN_")]


def one_message(events):
    """The words went to the person as one message, and the thread keeps them once, under its id."""
    started = [event for event in events if event["type"] == "TEXT_MESSAGE_START"]
    assert len(started) == 1, started
    [snapshot] = [event for event in events if event["type"] == "MESSAGES_SNAPSHOT"]
    reply = snapshot["messages"][-1]
    assert reply["role"] == "assistant"
    assert reply["id"] == started[0]["messageId"]
    content = reply["content"]
    return content if isinstance(content, str) else "".join(part.get("text", "") for part in content)


def last_messages(body):
    return [(message["role"], json.dumps(message["content"])) for message in body["messages"][-2:]]


@pytest.mark.asyncio
async def test_claude_unlisted_model_is_sent_once_more_larger_and_its_words_carried_on(monkeypatch):
    # A model the table doesn't list, on Claude's wire: 32,000, then the model's largest it may take.
    with claude(
        monkeypatch,
        [
            ([text("The first half of the report, ")], "max_tokens"),
            ([text("and the second half.")], "end_turn"),
        ],
    ) as requests:
        events = await run(run_body(model={"model": "glm-5.1"}, content="Write the report."))

    assert run_types(events) == ["RUN_STARTED", "RUN_FINISHED"], events
    assert [body["max_tokens"] for body in requests] == [32000, 128000]
    assert said(events) == "The first half of the report, and the second half."
    assert one_message(events) == said(events)
    # Its words so far, then the note: the words on screen can't be taken back.
    [(role, words), (asker, note)] = last_messages(requests[1])
    assert role == "assistant" and words.count("The first half of the report, ") == 1
    assert asker == "user" and CARRY_ON in note


@pytest.mark.asyncio
async def test_claude_that_spends_its_whole_cap_thinking_is_told_so_and_writes_its_answer(monkeypatch):
    # Found live on Claude Opus 5.5, 15 Dec 2026: told its words were on screen when none were, it
    # opened with "There's no earlier reply on my end".
    with claude(
        monkeypatch,
        [
            ([{"type": "thinking"}], "max_tokens"),
            ([text("1. One.\n2. Two.")], "end_turn"),
        ],
    ) as requests:
        events = await run(run_body(model={"model": "claude-opus-5-5"}, content="List the twelve facts."))

    assert run_types(events) == ["RUN_STARTED", "RUN_FINISHED"], events
    assert said(events) == "1. One.\n2. Two."
    assert requests[1]["messages"][-1]["role"] == "user"
    note = json.dumps(requests[1]["messages"][-1]["content"])
    assert CARRY_ON_UNSAID in note and CARRY_ON not in note


@pytest.mark.asyncio
async def test_a_call_the_cap_cut_off_is_never_run_and_the_step_carries_on(monkeypatch):
    cut = '{"title": "Ocean facts", "body": "1. The ocean covers 71% of the Earth.\\n2. The Pac'
    whole = '{"title": "Ocean facts", "body": "1. The ocean covers 71% of the Earth."}'
    with claude(
        monkeypatch,
        [
            ([{"type": "tool_use", "id": "toolu_cut", "name": "save_document", "partial_json": cut}], "max_tokens"),
            ([{"type": "tool_use", "id": "toolu_whole", "name": "save_document", "partial_json": whole}], "tool_use"),
        ],
    ) as requests:
        events = await run(
            run_body(model={"model": "claude-sonnet-5"}, tools=["save_document"], content="Save it.")
        )

    assert run_types(events) == ["RUN_STARTED", "RUN_FINISHED"], events
    # Already the model's largest: no larger resend, straight to the note, with nothing said first.
    assert [body["max_tokens"] for body in requests] == [128000, 128000]
    assert requests[1]["messages"][-1]["role"] == "user"
    # Nothing of the answer reached the person: the note that says so.
    assert CARRY_ON_UNSAID in json.dumps(requests[1]["messages"][-1]["content"])
    assert "toolu_cut" not in json.dumps(requests[1])
    # The cut call was closed on the stream and the thread holds only the whole one.
    ended = {event["toolCallId"] for event in events if event["type"] == "TOOL_CALL_END"}
    assert "toolu_cut" in ended
    [snapshot] = [event for event in events if event["type"] == "MESSAGES_SNAPSHOT"]
    calls = [call for message in snapshot["messages"] for call in message.get("toolCalls") or []]
    assert [call["id"] for call in calls] == ["toolu_whole"], calls
    assert json.loads(calls[0]["function"]["arguments"])["title"] == "Ocean facts"


@pytest.mark.asyncio
async def test_every_try_used_up_ends_the_run_in_its_own_words(monkeypatch):
    # An operator's cap is never sent larger: three notes, then the person is told.
    monkeypatch.setenv("BOT_MAX_OUTPUT_TOKENS", "300")
    with claude(
        monkeypatch,
        [([text("Part one. ")], "max_tokens")] + [([text("More. ")], "max_tokens")] * 3,
    ) as requests:
        events = await run(run_body(model={"model": "claude-sonnet-5"}, content="Write it all."))

    assert [body["max_tokens"] for body in requests] == [300, 300, 300, 300]
    assert run_types(events) == ["RUN_STARTED", "RUN_ERROR"], events
    [error] = [event for event in events if event["type"] == "RUN_ERROR"]
    assert error["message"] == OUTPUT_LIMIT_MESSAGE
    assert error.get("code") is None
    # The words so far stay on the person's screen.
    assert said(events) == "Part one. More. More. More. "


@pytest.mark.asyncio
async def test_openai_a_long_answer_cut_off_at_its_cap_carries_on_by_itself(monkeypatch):
    """OpenAI's own answers at a 300-token cap (finish_reason "length"). To record them again,
    outside CI (a cent):

        bun --env-file=.env scripts/record-model-fixtures.ts --provider openai \\
          --fixture agent-langgraph-agui/tests/fixtures/aimock/output-limit-openai.json -- \\
          python -m pytest agent-langgraph-agui/tests/test_output_limit.py -q -k openai

    aimock's recorder keeps no finish reason, so the first answer gets back the one OpenAI sent it,
    `"finishReason": "length"`, by hand. What it showed of gpt-4o-mini (14 Dec 2026): told to carry
    on, it picked up mid-sentence ("…about 97% of the Earth's water supply" then "of the Earth's water
    supply, with only 2.5% being freshwater"), repeating the last few words.
    """
    sent = []
    original = httpx2.AsyncClient.send

    async def kept(client, request, **kwargs):
        if request.url.host == "127.0.0.1":
            sent.append(json.loads(request.content))
        return await original(client, request, **kwargs)

    with recorded(FIXTURES / "output-limit-openai.json") as openai:
        monkeypatch.setenv("BOT_PROVIDER", "openai")
        monkeypatch.setenv("COPILOTKIT_OPENAI_API", "chat")
        monkeypatch.setenv("OPENAI_API_KEY", "sk-aimock-replay")
        monkeypatch.setenv("OPENAI_BASE_URL", f"{openai}/v1")
        monkeypatch.setenv("BOT_MAX_OUTPUT_TOKENS", "300")
        monkeypatch.setattr(httpx2.AsyncClient, "send", kept)
        events = await run(
            run_body(
                model={"model": "gpt-4o-mini"},
                content="Write a numbered list of 20 short facts about the ocean, one sentence each. "
                "No introduction.",
            )
        )

    assert run_types(events) == ["RUN_STARTED", "RUN_FINISHED"], events
    assert len(sent) >= 2, sent
    assert {body.get("max_tokens", body.get("max_completion_tokens")) for body in sent} == {300}
    assert one_message(events) == said(events)
    assert "20." in said(events)
    [(role, words), (asker, note)] = last_messages(sent[1])
    assert role == "assistant" and "1." in words
    assert asker == "user" and CARRY_ON in note


def test_the_shared_table_reads_real_model_ids_and_real_stops():
    """The table every engine reads, on the model ids and stop shapes the providers really send."""
    from types import SimpleNamespace

    assert max_output_for("claude-opus-5-5") == 128000
    assert max_output_for("anthropic/claude-sonnet-4-6") == 128000
    assert max_output_for("claude-haiku-4-5-20251001") == 64000
    assert max_output_for("claude-opus-4-1-20250805") == 32000
    assert max_output_for("us.anthropic.claude-sonnet-4-20250514-v1:0") == 64000
    assert max_output_for("gpt-5.5") is None
    assert starting_output_cap("glm-5.1") == 32000
    # langchain-anthropic, langchain-openai (Chat Completions, Responses), langchain-google-genai.
    for metadata in (
        {"stop_reason": "max_tokens"},
        {"stop_reason": "model_context_window_exceeded"},
        {"finish_reason": "length"},
        {"status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"}},
        {"finish_reason": "MAX_TOKENS"},
    ):
        assert capped_answer(SimpleNamespace(response_metadata=metadata)), metadata
    for metadata in ({"stop_reason": "end_turn"}, {"finish_reason": "stop"}, {"finish_reason": "STOP"}, {}):
        assert not capped_answer(SimpleNamespace(response_metadata=metadata)), metadata

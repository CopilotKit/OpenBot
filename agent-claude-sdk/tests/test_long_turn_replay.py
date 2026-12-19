"""A turn hundreds of steps long still replays inside the budget.

A person's turn has no step ceiling: the server answers each tool call and sends the whole thread
back, and a long task is one turn of hundreds of steps. The replay used to cut only earlier turns'
results and keep everything from the person's latest message on, so such a turn replayed whole and
was refused as too long. Now the turn's own older results are cut, then cleared, keeping its newest
results whole, and only then are its oldest steps left out.

Real replay functions on real AG-UI messages, with results the size of an app's listing.
"""

import asyncio
import json
import sys
from pathlib import Path

import pytest
from ag_ui.core import RunAgentInput

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.replay import (
    KEEP_WHOLE_RESULTS,
    REPLAY_BUDGET_TOKENS,
    conversation_content,
    estimated_tokens,
)


@pytest.fixture
def sdk_client(sdk):
    """The controlled SDK client of test_thread_history: it records each query's prompt."""
    return sdk


from test_thread_history import sdk  # noqa: E402,F401  The fixture, shared.

STEPS = 100
# Three reads at once, as a Bot batches them: 300 results in all.
BATCH = 3
FIRST_REQUEST = "FIRST_REQUEST: go through every open ticket and file a summary for each."
LATEST_REQUEST = "LATEST_REQUEST: carry on, and do the billing ones too."


def result(number, size):
    """One read's result: a page of records, marked at both ends so a cut shows."""
    rows = [
        {"id": f"ticket-{number}-{row}", "subject": f"Ticket {row}", "body": "x" * 300}
        for row in range(size // 360)
    ]
    return f"RESULT_{number:03d}_HEAD " + json.dumps(rows) + f" RESULT_{number:03d}_TAIL"


def long_turn(result_size):
    messages = [
        {"id": "standing-role:bot_1", "role": "system", "content": "You are a Bot."},
        {"id": "first", "role": "user", "content": FIRST_REQUEST},
        {"id": "first-answer", "role": "assistant", "content": "Started on the tickets."},
        {"id": "latest", "role": "user", "content": LATEST_REQUEST},
    ]
    number = 0
    for step in range(STEPS):
        calls = []
        for _ in range(BATCH):
            calls.append(
                {
                    "id": f"call-{number:03d}",
                    "type": "function",
                    "function": {"name": "tickets_read", "arguments": json.dumps({"n": number})},
                }
            )
            number += 1
        messages.append({"id": f"step-{step}", "role": "assistant", "content": "", "toolCalls": calls})
        for call in calls:
            messages.append(
                {
                    "id": f"tool-{call['id']}",
                    "role": "tool",
                    "toolCallId": call["id"],
                    "content": result(int(call["id"][5:]), result_size),
                }
            )
    return RunAgentInput.model_validate(
        {
            "threadId": "thread-long",
            "runId": "run-long",
            "state": {},
            "messages": messages,
            "tools": [],
            "context": [],
            "forwardedProps": {},
        }
    ).messages


def replayed(content):
    """The messages a replay carries, read back from its labelled entries."""
    found = []
    for block in content:
        if block["type"] != "text":
            continue
        try:
            entry = json.loads(block["text"])
        except ValueError:
            continue
        if isinstance(entry, dict) and "role" in entry:
            found.append(entry)
    return found


def assert_paired(entries):
    calls = {call["id"] for entry in entries for call in entry.get("toolCalls", [])}
    results = {entry["toolCallId"] for entry in entries if entry["role"] == "tool"}
    assert calls == results, "every replayed call has its result, and every result its call"


def test_a_long_current_turn_fits_the_budget_and_keeps_its_newest_results_whole():
    messages = long_turn(6_000)
    total = STEPS * BATCH
    # Over the budget many times, or the test would prove nothing.
    assert sum(len(message.content or "") for message in messages) > 10 * REPLAY_BUDGET_TOKENS

    content = conversation_content(messages)
    text = "\n".join(block["text"] for block in content if block["type"] == "text")

    assert estimated_tokens(content) <= REPLAY_BUDGET_TOKENS
    assert FIRST_REQUEST in text, "the person's first message is kept"
    assert LATEST_REQUEST in text, "and their latest"
    for number in range(total - KEEP_WHOLE_RESULTS, total):
        assert f"RESULT_{number:03d}_HEAD" in text
        assert f"RESULT_{number:03d}_TAIL" in text, f"result {number} is one of the newest, whole"
    assert "RESULT_000_TAIL" not in text, "the oldest results are not"
    # Older results are cleared before any step is left out, to the room's preview of them.
    assert "[Earlier result of tickets_read, " in text
    assert "recall_earlier_results" not in text, "no recall is offered, so none is named"
    assert_paired(replayed(content))


def test_a_cleared_result_is_the_rooms_preview_with_its_handle_when_the_run_offers_recall():
    """Cleared, a result keeps its tool, its start and its length, and the handle that reads it
    whole in one step: the words the server's room writes for every other Bot. It used to say only
    that it was cleared, and the Bot read cleared results back 101 times in the parity runs."""
    content = conversation_content(long_turn(6_000), recall=True)
    cleared = [
        entry
        for entry in replayed(content)
        if entry["role"] == "tool" and entry["content"].startswith("[Earlier result of ")
    ]
    assert cleared
    for entry in cleared:
        number = int(entry["toolCallId"][5:])
        assert entry["content"].startswith("[Earlier result of tickets_read, ")
        assert f'"RESULT_{number:03d}_HEAD ' in entry["content"], "its start is kept"
        assert entry["content"].endswith(
            f'recall_earlier_results with call_id "{entry["toolCallId"]}" to read it whole.]'
        )


def test_the_servers_room_is_sent_word_for_word_and_never_cleared_again():
    """The server makes room in what it sends every Bot and keeps it with the thread, so each
    request starts with the one before it and is read from the provider's cache. A result it
    already cleared stays in its words here, and a room forwarded whole is applied before the
    replay's own budget: its notes word for word, its steps left out, with the note that says so
    right after the person's latest message, which is still kept."""
    from context_room import LEFT_OUT_ID, read_forwarded_room

    messages = [message.model_dump(by_alias=True, exclude_none=True) for message in long_turn(300)]
    note = '[Earlier result of tickets_read, 300 characters, cleared to make room: "RESULT_020_HEAD"]'
    for message in messages:
        if message.get("toolCallId") == "call-020":
            message["content"] = note
    room = read_forwarded_room(
        {
            "openbotContextRoom": {
                "held": {
                    "v": 1,
                    "cleared": [{"callId": "call-030", "note": "NOTE_FOR_030"}],
                    # Steps by their first call: the first two steps, six calls.
                    "leftOut": ["call-000", "call-003"],
                }
            }
        }
    )
    thread = RunAgentInput.model_validate(
        {
            "threadId": "t",
            "runId": "r",
            "state": {},
            "messages": messages,
            "tools": [],
            "context": [],
            "forwardedProps": {},
        }
    ).messages

    content = conversation_content(thread, recall=True, room=room)
    entries = replayed(content)
    by_call = {entry["toolCallId"]: entry["content"] for entry in entries if entry["role"] == "tool"}
    assert by_call["call-020"] == note, "a result the server cleared keeps its words"
    assert by_call["call-030"] == "NOTE_FOR_030", "a note forwarded whole is sent word for word"
    for number in range(6):
        assert f"call-{number:03d}" not in by_call, f"call {number}'s step was left out"
    assert "call-006" in by_call
    ids = [entry.get("id") for entry in entries]
    assert ids.index("latest") + 1 == ids.index(LEFT_OUT_ID), "the note follows the latest ask"
    assert "2 earlier steps of this task" in entries[ids.index(LEFT_OUT_ID)]["content"]
    assert_paired(entries)


PLAN = (
    "PLAN_MARKER: I'll read every open ticket in batches of three, group them by product, and "
    "file one summary per product, the billing ones last."
)
EARLIER_DECISION = "EARLIER_DECISION_MARKER: the person said to leave the archived tickets alone."


def planned_long_turn(result_size):
    """A long turn whose plan the Bot wrote early on, between its first tool calls, and an earlier
    turn whose answer carries a decision the person made. Both are words, not tool results."""
    messages = [message.model_dump(by_alias=True, exclude_none=True) for message in long_turn(result_size)]
    at = next(index for index, message in enumerate(messages) if message["id"] == "first-answer")
    messages[at]["content"] = f"Started on the tickets. {EARLIER_DECISION}"
    # The plan, after the turn's first three steps: in the middle of the turn, far from both ends.
    after = next(index for index, message in enumerate(messages) if message["id"] == "step-3")
    messages.insert(after, {"id": "plan", "role": "assistant", "content": PLAN})
    return RunAgentInput.model_validate(
        {
            "threadId": "thread-long",
            "runId": "run-long",
            "state": {},
            "messages": messages,
            "tools": [],
            "context": [],
            "forwardedProps": {},
        }
    ).messages


def test_a_plan_written_early_in_a_long_turn_survives_a_replay_past_the_budget():
    """Claude Code summarizes a long session instead of dropping its middle, so what the Bot decided
    stays. The replay used to leave a long turn's oldest steps out whole, the Bot's own words with
    them: a plan written early in the turn was gone, and the Bot carried on without it.

    The steps left out are condensed instead: what the person and the Bot said stays, in order, with
    the tools called in between named; only their results are not shown.
    """
    messages = planned_long_turn(6_000)
    total = STEPS * BATCH

    content = conversation_content(messages, recall=True)
    text = "\n".join(block["text"] for block in content if block["type"] == "text")

    assert PLAN in text, "the plan written early in the turn is still there"
    assert EARLIER_DECISION in text, "and what an earlier turn settled"
    assert estimated_tokens(content) <= REPLAY_BUDGET_TOKENS
    assert FIRST_REQUEST in text and LATEST_REQUEST in text
    # The steps left out are said to be done, and named, so none is done again.
    assert "tickets_read" in text
    assert "do not do them again" in text
    # The newest results are still whole, and no call is replayed without its result.
    for number in range(total - KEEP_WHOLE_RESULTS, total):
        assert f"RESULT_{number:03d}_TAIL" in text
    assert "RESULT_000_HEAD" not in text, "a left-out step's result is not shown"
    assert_paired(replayed(content))
    # In order: the request, the earlier decision, the latest request, the plan, the newest steps.
    assert (
        text.index(FIRST_REQUEST)
        < text.index(EARLIER_DECISION)
        < text.index(LATEST_REQUEST)
        < text.index(PLAN)
        < text.index(f"RESULT_{total - 1:03d}_HEAD")
    )


def test_a_model_with_a_1m_window_replays_up_to_claude_codes_compaction_point(sdk_client):
    """On a 1M window the replay keeps the thread whole up to Claude Code's compaction point.

    Every Claude route keeps a long run as Claude Code does (`room_rules.claude_code`): nothing cut
    mid-run, compacted near the auto-compact window, 367,000 on a native-1M model
    (code.claude.com/docs/en/model-config, read 12 Dec 2026). So a thread of about 180,000 tokens as
    the replay estimates it goes whole on a 1M window, where the old rule cut it at 150,000; on a
    200K window the oldest results still go first.
    """
    from src.adapter import OpenBotClaudeAgentAdapter
    from src.replay import REPLAY_HEADROOM_TOKENS, WORST_TOKENS_PER_ESTIMATE, replay_budget

    # A run that names no model runs on Claude Code's default, Opus 5.5, a native-1M model.
    assert (
        replay_budget(None)
        == replay_budget(1_000_000)
        == int((367_000 - REPLAY_HEADROOM_TOKENS) / WORST_TOKENS_PER_ESTIMATE)
    )
    assert replay_budget(200_000) == REPLAY_BUDGET_TOKENS
    steps = 15
    messages = [message.model_dump(by_alias=True, exclude_none=True) for message in long_turn(6_000)]
    # The first 15 steps of the long turn: 45 results of 6,000 characters.
    cut_at = next(index for index, message in enumerate(messages) if message["id"] == f"step-{steps}")
    thread = messages[:cut_at]

    def request(window):
        return RunAgentInput.model_validate(
            {
                "threadId": "thread-a",
                "runId": f"run-{window}",
                "state": {},
                "messages": thread,
                "tools": [],
                "context": [],
                "forwardedProps": {} if window is None else {"openbotContextWindow": window},
            }
        )

    async def replayed_prompt(window):
        adapter = OpenBotClaudeAgentAdapter(name="test")
        try:
            async with asyncio.timeout(5):
                [event async for event in adapter.run(request(window))]
            return sdk_client[-1].prompts[-1]
        finally:
            await adapter.shutdown()

    small = asyncio.run(replayed_prompt(200_000))
    assert "RESULT_000_TAIL" not in small, "on a 200K window the oldest results are cut"

    large = asyncio.run(replayed_prompt(1_000_000))
    assert "RESULT_000_TAIL" in large, "on a 1M window the oldest results stay whole"
    # The newest results stay whole on both.
    for number in range(steps * BATCH - KEEP_WHOLE_RESULTS, steps * BATCH):
        assert f"RESULT_{number:03d}_TAIL" in large, f"result {number} whole on a 1M window"


def test_a_haiku_5_5_run_keeps_claude_codes_rule_past_its_price_cliff(sdk_client):
    """Past 100,000 prompt tokens Anthropic bills every token of a Claude Haiku 5.5 request at a
    higher rate (`price_cliffs` in shared/model-call-policy.json), and Claude Code still compacts it
    near 400K, as every current native-1M model (code.claude.com/docs/en/model-config, read 12 Dec
    2026). So a Haiku run keeps Claude Code's rule (`room_rules.claude_code`) like any Claude model:
    its replay is the one below the rule's compaction point, and its query is held to the rule's
    window, where Claude Code compacts at that point (`AUTO_COMPACT_WINDOW`). Read from the table, so
    a rule that moves moves what this expects."""
    from model_call_policy import price_cliff, route_policy
    from src.adapter import AUTO_COMPACT_WINDOW, OpenBotClaudeAgentAdapter
    from src.replay import (
        REPLAY_HEADROOM_TOKENS,
        WORST_TOKENS_PER_ESTIMATE,
        claude_code_rule,
        replay_budget,
    )

    haiku = "claude-haiku-5-5"
    cliff = price_cliff(route_policy("anthropic-api"), haiku)["above_input_tokens"]
    rule = claude_code_rule(haiku)
    assert (rule.kind, rule.compact_at, rule.window) == ("compact", 367_000, 400_000)
    assert rule.compact_at > cliff
    for window in (None, 1_000_000):
        assert replay_budget(window, haiku) == int(
            (claude_code_rule(haiku, window).compact_at - REPLAY_HEADROOM_TOKENS)
            / WORST_TOKENS_PER_ESTIMATE
        )
        # The same as a Claude model with no cliff.
        assert replay_budget(window, haiku) == replay_budget(window, "claude-sonnet-5-5")
    # Past the cliff: the replay alone may bring more than 100,000 tokens.
    assert replay_budget(None, haiku) * WORST_TOKENS_PER_ESTIMATE > cliff

    steps = 5
    messages = [message.model_dump(by_alias=True, exclude_none=True) for message in long_turn(6_000)]
    cut_at = next(index for index, message in enumerate(messages) if message["id"] == f"step-{steps}")

    async def replayed(model):
        adapter = OpenBotClaudeAgentAdapter(name="test")
        request = RunAgentInput.model_validate(
            {
                "threadId": f"thread-{model}",
                "runId": f"run-{model}",
                "state": {},
                "messages": messages[:cut_at],
                "tools": [],
                "context": [],
                "forwardedProps": {
                    "openbotModel": {"model": model},
                    "openbotContextWindow": 1_000_000,
                },
            }
        )
        try:
            async with asyncio.timeout(5):
                [event async for event in adapter.run(request)]
            return sdk_client[-1].prompts[-1], sdk_client[-1].options.env[AUTO_COMPACT_WINDOW]
        finally:
            await adapter.shutdown()

    for model in (haiku, "claude-sonnet-5-5"):
        prompt, compact_window = asyncio.run(replayed(model))
        # The whole thread replayed, its oldest result too, and the query held to the rule's window.
        assert "RESULT_000_TAIL" in prompt, model
        assert compact_window == str(claude_code_rule(model, 1_000_000).window), model
        assert compact_window == "400000", model


def test_a_long_turn_of_large_results_fits_on_the_too_long_retry():
    """The newest results at 40 KB are over the budget on their own, so the first replay keeps them
    whole and over it; the retry after the model refuses it as too long cuts them, and fits."""
    messages = long_turn(40_000)
    total = STEPS * BATCH

    first = conversation_content(messages)
    first_text = "\n".join(block["text"] for block in first if block["type"] == "text")
    for number in range(total - KEEP_WHOLE_RESULTS, total):
        assert f"RESULT_{number:03d}_TAIL" in first_text
    assert LATEST_REQUEST in first_text
    assert_paired(replayed(first))

    retry = conversation_content(messages, fit_results=True)
    text = "\n".join(block["text"] for block in retry if block["type"] == "text")
    assert estimated_tokens(retry) <= REPLAY_BUDGET_TOKENS
    assert FIRST_REQUEST in text
    assert LATEST_REQUEST in text
    assert f"RESULT_{total - 1:03d}_HEAD" in text, "the newest result keeps its start"
    # No recall offered: a cleared result says to call the tool again instead.
    assert "recall_earlier_results" not in text
    assert_paired(replayed(retry))

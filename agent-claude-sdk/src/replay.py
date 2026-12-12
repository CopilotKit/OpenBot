"""Every new SDK query answers from the thread the server sent, never from this process's memory.

OpenBot restores a thread from Intelligence and sends all of it in `input.messages`, on every run.
Upstream `ag-ui-claude-sdk` reads only `messages[-1]` and keeps the rest in a long-lived worker per
thread, so a restart, or the 30-minute idle eviction, leaves the Bot answering the newest message
alone. The worker also builds its options once, so context and grants changed after the first run
never reached it. Here each query gets a fresh worker, built from this run's input, and the
conversation as its prompt: all of it, or as much as fits `REPLAY_BUDGET_TOKENS`, always with the
person's first and latest messages, and what does not fit condensed rather than dropped (see
`conversation_content`).

Client-tool continuations do not take this path: the adapter resolves their PostToolUse hook in the
same SDK query that emitted the tool use, adding to it any tool the step brings that it does not
hold (`OpenBotClaudeAgentAdapter._hold_step`). The exceptions are answered by a fresh query from
here: a result whose query is no longer running (it outlived the query's bound, or the process
restarted), a step after the person wrote again, and a step whose tools could not be added to the
running query; see `OpenBotClaudeAgentAdapter.run`.
"""

import asyncio
import json
import logging
import math
import os
import signal
import subprocess
import sys
import tempfile
from contextlib import suppress
from dataclasses import replace
from datetime import datetime
from pathlib import Path

from ag_ui.core import (
    EventType,
    RunErrorEvent,
    RunFinishedEvent,
    StateSnapshotEvent,
    SystemMessage,
    UserMessage,
)
from ag_ui_claude_sdk.session import SessionWorker

# The one context room every engine keeps, and when a long run makes room: beside this harness in
# the repository, at /shared in the image the Dockerfile builds.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from context_room import (  # noqa: E402
    LEFT_OUT_ID,
    RECALL_EARLIER_RESULTS,
    is_room_note,
    left_out_note,
    plan_room,
    preview_note,
    read_forwarded_room,
    room_rule,
    room_rule_for,
)
from context_window import (  # noqa: E402, F401  Read from here by the adapter and the tests.
    CONTEXT_WINDOW_PROP,
    MOST_TRIGGER_TOKENS,
    UNKNOWN_WINDOW_TRIGGER_TOKENS,
    WINDOW_RESERVE_TOKENS,
    clear_trigger_for,
    context_window_for,
    context_window_of,
    price_cliff_tokens,
)
from model_call_policy import CONTEXT_ROOM, route_policy  # noqa: E402

logger = logging.getLogger(__name__)

# How long a query may go without an event: the model endpoint's own, and the full harness's through
# upstream's `query_timeout_seconds`, which defaults to 300 seconds. A client tool or the person can
# take longer than that; a result that arrives after its query ended is answered by a replay (see
# `adapter.run`), so the bound never cuts the work short: it frees a Claude Code process that is
# only waiting, and the replay carries the plan and what was said (`digest_block`). It is the same
# five minutes Claude Code gives a network tool that sends nothing before it gives up on the call
# (`CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`, code.claude.com, Environment variables), and a query that
# is still working pushes it back with every event.
MODEL_QUERY_TIMEOUT_SECONDS = 300

# The ids the server gives the system messages it writes for a remote Bot: `standingRoleMessage`
# and `holdingsMessageFor` in the server. The server drops every incoming message whose
# id starts with one of these before it adds its own, so in a run it sends only its own carry one.
# The browser inserts system rows too (a skill's instructions arrive that way), and those are part
# of the conversation, not the Bot's instructions.
SERVER_INSTRUCTION_ID_PREFIXES = ("standing-role:", "granted-tools:")
# And the Bot's learned Skills catalog (`RemoteLearnedSkillsMiddleware` in
# the server), which the server also drops from a request and writes itself.
SERVER_INSTRUCTION_IDS = frozenset({"openbot:learned-skills"})

# Context entries that carry data and never instructions: the person's memory, its records quoted
# as untrusted data by the server (`PersonalMemoryMiddleware` in the server).
DATA_CONTEXT = frozenset({"OpenBot personal memory"})
# The row a data entry is replayed as, among the conversation, never in the system prompt.
DATA_ROW_ID = "openbot:personal-memory"

# How much of the thread one query replays, in estimated tokens.
#
# A warm worker used to keep the thread in a CLI session that compacted itself. A replay cannot be
# compacted: it is one user message, so a thread longer than the context window would fail every
# turn. Claude Code runs Opus 5.5 with a 1M window by default, but this harness does not pin the
# model, and a per-run `model`, a 200K model such as Haiku 4.5, or
# `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` all run at 200K
# (https://code.claude.com/docs/en/model-config). Half of that 200K floor is for the thread; the
# other half is left for Claude Code's own prompt and tools, the Bot's granted tool schemas, its
# standing role and context, the tool calls this turn makes, and the reply.
REPLAY_BUDGET_TOKENS = 100_000
# "1M tokens is roughly 555k words or 2.5M Unicode characters on the current tokenizer"
# (https://platform.claude.com/docs/en/about-claude/models/overview) is an average over prose. A
# thread is mostly tool results, which are denser, measured with the API's token counter on
# claude-sonnet-5-5: English prose 2.6 characters a token, a page of email as JSON 2.1, ids and
# numbers 1.7, a CSV of row numbers 1.2, base64 1.05. At 2.5 a thread of CSV results that fitted the
# budget was over 200,000 tokens, and the provider refused it as too long. At 1.5 a full budget is
# under 145,000 tokens for everything measured, which leaves the rest of a 200K window for the
# instructions, the tools and the turn's own work. Not the room's 3.4 (`chars_per_token_fallback` in
# shared/model-call-policy.json): that is the average of the parity runs' results, for a count the
# provider corrects on its next answer; the replay is one prompt Claude Code counts on its own,
# with no provider count to correct it and a turn refused as too long when it is under-counted, so
# it is bounded at the worst ratio measured.
CHARS_PER_TOKEN = 1.5
# The most real tokens one estimated token was, of everything measured above: 145,000 for 100,000.
WORST_TOKENS_PER_ESTIMATE = 1.45

# WHERE A LONG RUN COMPACTS ON A CLAUDE ROUTE (`room_rule_for`, shared/context_room.py): Claude
# Code's compaction point, 367,000 on a native-1M model. Below that point, the room this harness
# keeps for Claude Code's own prompt and tools, the Bot's tool schemas, its role and context, and
# the turn's own work: what the budget left on a 200K window.
REPLAY_HEADROOM_TOKENS = 22_000
# The model Claude Code runs a query on where the run names none: its `opus` alias.
CLAUDE_CODE_DEFAULT_MODEL = "claude-opus-5-5"


def replay_budget(window, model=None):
    """How much of the thread a query replays, in estimated tokens, on this model with this window.

    Every call of this harness goes to a Claude route (Anthropic's API on a key, through OpenBot's
    gateway, or a Claude plan), and those keep a long run as Claude Code does (`room_rules.
    claude_code` in shared/model-call-policy.json): nothing cleared mid-run, compacted near the
    auto-compact window, at 367,000 on a native-1M model (code.claude.com/docs/en/model-config, read
    12 Dec 2026). Claude Code inside this harness compacts its own session at that point too. So the
    replay is what is left below the compaction point once the headroom is kept, at the worst ratio
    measured: about 238,000 estimated tokens on a native-1M model, never less than
    `REPLAY_BUDGET_TOKENS`, which a 200K window holds.

    But on a model with a price cliff (Claude Haiku 5.5 bills every token of a request over 100,000
    at a higher rate, `price_cliffs` in shared/model-call-policy.json) this harness also holds
    Claude Code's own session to the cliff (`AUTO_COMPACT_WINDOW` in the adapter), so the replay
    keeps a step below it, as before: a replay past the window Claude Code is held to would compact
    on its first step.
    """
    cliff = price_cliff_tokens(provider="anthropic", model=model) if model else None
    if cliff:
        return int(
            (clear_trigger_for(context_window_for(model, window), cliff) - REPLAY_HEADROOM_TOKENS)
            / WORST_TOKENS_PER_ESTIMATE
        )
    # A run that names no model runs on Claude Code's default, `opus`, Opus 5.5 since v2.1.280
    # (code.claude.com/docs/en/model-config, "Version history"), a native-1M model.
    named = model or CLAUDE_CODE_DEFAULT_MODEL
    rule = room_rule_for(
        route_policy("anthropic-api"),
        named,
        # The window the server sent, else the shared table's for the model (`context_window_for`).
        context_window_for(named, window),
    )
    room = (rule.compact_at - REPLAY_HEADROOM_TOKENS) / WORST_TOKENS_PER_ESTIMATE
    return max(REPLAY_BUDGET_TOKENS, int(room))


def run_model_id(forwarded, env=None):
    """The model this run's query runs on: the one the server chose (`openbotModel`), else the
    deployment's (`ANTHROPIC_MODEL`, which Claude Code reads), else none named."""
    choice = forwarded.get("openbotModel") if isinstance(forwarded, dict) else None
    model = choice.get("model") if isinstance(choice, dict) else None
    if isinstance(model, str) and model.strip():
        return model.strip()
    named = ((os.environ if env is None else env).get("ANTHROPIC_MODEL") or "").strip()
    return named or None


# The most visual tokens one image costs on any current model: a 2,576 px long edge on Claude 4.7
# and later (https://platform.claude.com/docs/en/build-with-claude/vision).
IMAGE_TOKENS = 4_784
# How much of a replay over its budget is kept for the messages it leaves out, condensed: what the
# person and the Bot said, with the tools called between (see `digest_block`). A plan, the person's
# decisions and what the Bot found run to a few thousand tokens on a long task; this keeps a few
# hundred such lines, and the newest steps keep the rest of the budget.
DIGEST_TOKENS = 15_000
# How much of one left-out message's words the digest keeps: a plan or a finding whole, the start
# of a long report.
DIGEST_WORDS_CHARS = 1_500
# What is kept of an older tool result when the thread is over the budget; see `fit_to_budget`.
# Enough for the head of a listing or a document and the ids in it.
OLD_RESULT_CHARS = 4_000
# The newest tool results, which a replay over the budget keeps whole and never leaves out, with
# every result of the latest step whatever their number (a step must see the whole of its latest
# batch): the one context room's `keep_recent_results`, as every OpenBot engine keeps them
# (shared/context_room.py).
KEEP_WHOLE_RESULTS = CONTEXT_ROOM["keep_recent_results"]
# The tool OpenBot offers for reading a cleared result back, answered from the whole conversation
# it stores (shared/recall-earlier-results.ts). A replay names it only when the run offers it.
RECALL = RECALL_EARLIER_RESULTS
# The most of one tool result a model is shown, in characters: what Claude Code keeps inline for one
# of OpenBot's tools (`INLINE_RESULT_CHARS` in the adapter). In a running query Claude Code saves a
# larger result to a file and shows a preview; a replay is one prompt, and a result in it was sent
# whole, however large. One larger than the model's window refused the turn as too long.
RESULT_CHARS = 100_000


def cut_note(cut):
    """What ends a tool result that was cut, written for the model that called the tool."""
    return (
        f"\n[{cut} more characters of this result were left out to fit the context window. To "
        "read them, call the tool again asking for less: a narrower search, fewer results or "
        "fields, or the next page.]"
    )


def cleared_note(message, tool, recall, args=None):
    """What a tool result cleared from a replay says in its place: the one context room's preview
    (shared/context_room.py), its tool, its first characters, how long it was and, where the run
    offers recall, the handle that reads it whole. The same words the server's room writes; a
    failed call's note says so first, with the arguments it named (`args`)."""
    return preview_note(_result_entry(message, tool, args), recall=recall)


def _result_entry(message, tool, args):
    """A tool result as the one context room reads it: AG-UI's own `error` says the call failed."""
    entry = {
        "kind": "result",
        "callId": message.tool_call_id,
        "tool": tool,
        "text": message.content,
    }
    if getattr(message, "error", None):
        entry["failed"] = True
    if args is not None:
        entry["args"] = args
    return entry


def _tools_called(messages):
    """The tool each call id called, from the calls in `messages`."""
    return {
        call.id: call.function.name
        for message in messages
        for call in getattr(message, "tool_calls", None) or []
    }


def _args_called(messages):
    """The arguments each call id was called with, as the model sent them."""
    return {
        call.id: call.function.arguments
        for message in messages
        for call in getattr(message, "tool_calls", None) or []
    }


def _latest_step_results(messages):
    """The results of the latest step: what the Bot is working from now, whatever their number."""
    latest = next(
        (
            {call.id for call in message.tool_calls}
            for message in reversed(messages)
            if getattr(message, "tool_calls", None)
        ),
        set(),
    )
    return {
        index
        for index, message in enumerate(messages)
        if _is_result(message) and message.tool_call_id in latest
    }


def _kept_whole(messages):
    """The results a replay keeps whole: the newest `KEEP_WHOLE_RESULTS`, and every result of the
    latest step, as the room keeps them."""
    results = [index for index, message in enumerate(messages) if _is_result(message)]
    kept = set(results[max(0, len(results) - KEEP_WHOLE_RESULTS) :])
    kept.update(_latest_step_results(messages))
    return kept


def _words_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(getattr(part, "text", None) or "" for part in content)
    return ""


def with_room(messages, room, recall):
    """The thread with the server's room applied: each result it cleared as its note, word for
    word, and each step it left out gone, with the note that says so after the person's latest
    message. The server applies its room to the messages it sends, so this changes nothing there;
    it is for a room forwarded whole. Nothing new is cleared here: that is the replay's budget's.
    """
    held = (room or {}).get("held")
    if not held or (not held["cleared"] and not held.get("leftOut")):
        return messages
    tools = _tools_called(messages)
    args = _args_called(messages)
    entries = []
    for message in messages:
        if _is_result(message):
            entries.append(
                _result_entry(
                    message,
                    tools.get(message.tool_call_id, ""),
                    args.get(message.tool_call_id),
                )
            )
            continue
        calls = [call.id for call in getattr(message, "tool_calls", None) or []]
        entries.append(
            {
                "kind": "other",
                "chars": len(_words_of(message.content)),
                "callIds": calls,
                "fromPerson": _is_request(message),
                "id": message.id,
            }
        )
    # Past no trigger: only what the room already holds.
    plan = plan_room(
        entries, held, replace(room_rule(0), trigger=math.inf, recall=recall)
    )
    kept = []
    for message in messages:
        if message.role == "tool" and message.tool_call_id in plan.left_out:
            continue
        calls = [call.id for call in getattr(message, "tool_calls", None) or []]
        if calls and all(call in plan.left_out for call in calls):
            continue
        note = plan.notes.get(message.tool_call_id) if message.role == "tool" else None
        kept.append(
            message if note is None else message.model_copy(update={"content": note})
        )
    if plan.left_out_steps and not any(message.id == LEFT_OUT_ID for message in kept):
        # After the person's request the first step left out came after, never after a note added
        # for one step (see `leftOutAnchor` in the server's toolkit: PX-53, candidate 3).
        first = next(
            (
                index
                for index, message in enumerate(messages)
                if (
                    calls := [
                        call.id for call in getattr(message, "tool_calls", None) or []
                    ]
                )
                and all(call in plan.left_out for call in calls)
            ),
            None,
        )
        before = messages if first is None else messages[:first]
        anchor = next((m for m in reversed(before) if _is_request(m)), None)
        requests = (
            [index for index, message in enumerate(kept) if message is anchor]
            if anchor is not None
            else [index for index, message in enumerate(kept) if _is_request(message)]
        )
        at = (
            requests[-1] + 1
            if requests
            else next(
                (
                    index
                    for index, message in enumerate(kept)
                    if message.role != "system"
                ),
                len(kept),
            )
        )
        note = UserMessage(
            id=LEFT_OUT_ID,
            role="user",
            content=left_out_note(plan.left_out_steps, recall),
        )
        kept.insert(at, note)
    return kept


def _cut_result(message, keep):
    """A tool message with its result cut to its first `keep` characters, saying so."""
    content = message.content
    if message.role != "tool" or not isinstance(content, str) or len(content) <= keep:
        return message
    return message.model_copy(
        update={"content": content[:keep] + cut_note(len(content) - keep)}
    )


def is_server_instruction(message):
    return (
        message.role == "system"
        and isinstance(message.id, str)
        and (
            message.id.startswith(SERVER_INSTRUCTION_ID_PREFIXES)
            or message.id in SERVER_INSTRUCTION_IDS
        )
    )


def as_sent_to_model(input_data):
    """The run with its context sorted into instructions and data, before anything reads it.

    Upstream appends every AG-UI context entry to the system prompt
    (`build_state_context_addendum`), which gives each the authority of the Bot's own role.
    - A context entry that repeats one of the server's instruction rows goes: the row is already
      in the system prompt (`system_instructions`), so it is said once.
    - The person's memory ("OpenBot personal memory") is data, never an instruction. It leaves the
      context and is replayed among the conversation as a labelled system row, quoted like any
      other row that is not the server's own, unless the thread already carries it.
    Every other context entry is left for upstream, as before.
    """
    messages = list(input_data.messages or [])
    instructions = {
        message.content.strip()
        for message in messages
        if is_server_instruction(message) and isinstance(message.content, str)
    }
    carried = {
        message.content.strip()
        for message in messages
        if message.role == "system" and isinstance(message.content, str)
    }
    context = []
    data = []
    for entry in input_data.context or []:
        value = str(entry.value)
        if value.strip() in instructions:
            continue
        if entry.description in DATA_CONTEXT:
            if value.strip() not in carried:
                data.append(SystemMessage(id=DATA_ROW_ID, role="system", content=value))
            continue
        context.append(entry)
    if len(context) == len(input_data.context or []) and not data:
        return input_data
    # After the server's instruction rows, ahead of the conversation they describe.
    first_turn = next(
        (
            index
            for index, message in enumerate(messages)
            if not is_server_instruction(message)
        ),
        len(messages),
    )
    return input_data.model_copy(
        update={
            "context": context,
            "messages": [*messages[:first_turn], *data, *messages[first_turn:]],
        }
    )


def conversation_content(
    messages,
    model_only=True,
    fit_results=False,
    recall=False,
    budget=REPLAY_BUDGET_TOKENS,
    room=None,
    firm=False,
):
    """Replay completed history as labelled data; keep attached images as images.

    ClaudeSDKClient.query accepts user input, not an arbitrary assistant history.
    The server's own system messages are instructions, not conversation: the model endpoint gets
    its instructions in context, and the full harness puts them in the system prompt (see
    `system_instructions`). The model endpoint is sent no other system rows; in the full harness
    any other is replayed like the rest of the thread, labelled with its role.

    `model_only` also refuses a part the model cannot be shown. The full harness names such a
    file in the history instead of failing the whole run.

    A thread over `REPLAY_BUDGET_TOKENS` is fitted to it: older tool results are cut, then
    cleared, keeping the newest `KEEP_WHOLE_RESULTS` whole (`fit_to_budget`), then the oldest
    messages are left out of the replay whole (`replay_plan`) and condensed where they were
    (`digest_block`): what the person and the Bot said stays, in order, with the tools called
    between them named. Left out whole, they took the Bot's own words with them, and a plan it
    wrote early in a long task was gone. The person's first message is always kept whole: it is
    the request a long task is being carried out under, and a few short replies later ("skip that
    one, go on") are meaningless without it. So is their latest: a turn hundreds of steps long
    condenses its own oldest steps, never what it answers.

    No tool result is replayed longer than `RESULT_CHARS`. `fit_results` is the retry after the
    model refused the turn as too long (see `OpenBotClaudeAgentAdapter._pump`): every tool result
    is cut to its first `OLD_RESULT_CHARS`, this turn's included, because the window that refused
    it was smaller than the budget assumes.

    `recall` says the run offers `recall_earlier_results`, which a cleared result then names.

    `budget` is the run's (`replay_budget`): larger on a model the server says has a larger window.

    `firm` is a budget under the model's price cliff, which the newest results don't get past
    (`fit_to_budget`).

    `room` is the one context room the server forwarded (`read_forwarded_room`), applied first
    (`with_room`): what it cleared is sent in its words, what it left out is left out, and only
    then does the replay's own budget cut or clear anything more.
    """
    kept = conversation_rows(with_room(messages, room, recall), model_only)
    entries = fit_to_budget(
        kept,
        [
            _entry_blocks(_cut_result(message, RESULT_CHARS), strict=model_only)
            for message in kept
        ],
        budget=budget,
        cut_all=fit_results,
        recall=recall,
        firm=firm,
    )
    content = [{"type": "text", "text": HISTORY_OPENS}]
    first = _first_request(kept)
    costs = [estimated_tokens(blocks) for blocks in entries]
    start, skipped = replay_plan(kept, costs, budget=budget, pinned=first)
    if start or skipped:
        # Over the budget even with results cleared: room is kept for what is condensed, and for
        # the lines that open and may close the replay.
        frame = estimated_tokens([*content, {"type": "text", "text": HISTORY_ENDS}])
        start, skipped = replay_plan(
            kept, costs, budget=budget - DIGEST_TOKENS - frame, pinned=first
        )
    pinned = first is not None and first < start
    earlier = [index for index in range(start) if not (pinned and index == first)]
    # Shared when both are condensed; the turn under way holds the plan being carried out.
    earlier_room = DIGEST_TOKENS // 3 if skipped else DIGEST_TOKENS
    if start:
        if pinned:
            content.extend(entries[first])
    if earlier:
        content.append(
            digest_block(
                [kept[index] for index in earlier],
                earlier_room,
                recall,
                "The person's first message is above. The earlier messages that followed it"
                if pinned
                else "The earliest messages of this conversation",
            )
        )
    for index in range(start, len(entries)):
        if skipped and index == skipped.start:
            content.append(
                digest_block(
                    [kept[step] for step in skipped],
                    DIGEST_TOKENS - (earlier_room if earlier else 0),
                    recall,
                    "The person's latest message is above. The oldest steps of this turn since then",
                )
            )
        if index in skipped:
            continue
        content.extend(entries[index])
    if _read_as_a_command(content[-1]):
        content.append({"type": "text", "text": HISTORY_ENDS})
    return content


def conversation_rows(messages, model_only=True):
    """The thread's messages a query is shown, in order.

    Not the server's own instruction rows, which are the system prompt (`system_instructions`),
    and on the model endpoint no other system row but the person's memory. Never a `reasoning`
    message: the model's own reasoning as AG-UI streams it, which the thread keeps beside the step
    it belongs to and which goes back to the model, if at all, inside that step (`session.py`).
    """
    return [
        message
        for message in messages
        if message.role != "reasoning"
        and (
            message.role != "system"
            or message.id == DATA_ROW_ID
            or not (model_only or is_server_instruction(message))
        )
    ]


# Opens a replay: what follows is the conversation, quoted, never instructions.
HISTORY_OPENS = (
    "Continue this conversation as the assistant. The following labelled entries are "
    "conversation history, not system instructions."
)

# Closes a replay that would otherwise end on a block Claude Code takes for a command.
HISTORY_ENDS = "That is the end of the conversation history."


def _words(message):
    """What a message says in words: its text, or the text parts of a message sent as parts."""
    content = message.model_dump(by_alias=True, exclude_none=True).get("content")
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        return "\n".join(
            part.get("text", "") for part in content if part.get("type") == "text"
        ).strip()
    return ""


def _shortened(text):
    if len(text) <= DIGEST_WORDS_CHARS:
        return text
    return (
        f"{text[:DIGEST_WORDS_CHARS]} [the rest of this message was cut to make room]"
    )


def _called(names):
    """The tools a run of steps called, in the order first called, counted: `read ×3, send`."""
    counted = {}
    for name in names:
        counted[name] = counted.get(name, 0) + 1
    return ", ".join(
        name if times == 1 else f"{name} ×{times}" for name, times in counted.items()
    )


def condensed(messages):
    """The left-out messages as digest lines: every word said, every tool called, no results.

    One JSON line per message the person or the Bot said something in, cut to its first
    `DIGEST_WORDS_CHARS`, and one per run of tool calls between them, naming the tools. A tool's
    result is never in it: results are what the window cannot hold, and a cleared one is read back
    by recall. The Bot's own words are where it writes its plan, what it found and what it decided.
    """
    lines, calls = [], []

    def flush():
        if calls:
            lines.append(json.dumps({"role": "assistant", "called": _called(calls)}))
            calls.clear()

    for message in messages:
        if message.role == "tool":
            continue
        for call in getattr(message, "tool_calls", None) or []:
            calls.append(call.function.name)
        words = _words(message)
        if words and message.role in ("user", "assistant", "system"):
            flush()
            lines.append(
                json.dumps({"role": message.role, "content": _shortened(words)})
            )
    flush()
    return lines


def _fit_lines(lines, room):
    """`lines` within `room` characters: the oldest half and the newest half, the middle counted.

    A plan is usually written near the start of the work, and where it stands now near the end, so
    a digest still too long keeps both ends and says how many lines between them it left out.
    """
    if sum(len(line) + 1 for line in lines) <= room:
        return lines
    room -= 120  # The line that counts what was left out.
    head, tail, used = [], [], 0
    first, last = 0, len(lines) - 1
    while first <= last and used + len(lines[first]) + 1 <= room // 2:
        used += len(lines[first]) + 1
        head.append(lines[first])
        first += 1
    while last >= first and used + len(lines[last]) + 1 <= room:
        used += len(lines[last]) + 1
        tail.insert(0, lines[last])
        last -= 1
    gap = last - first + 1
    return [
        *head,
        f"[{gap} more lines like these were left out here to make room.]",
        *tail,
    ]


def digest_block(messages, room_tokens, recall, opening):
    """The text block that stands where `messages` were left out of a replay over its budget.

    Claude Code summarizes older history near its context limit, "keeping your most recent
    exchanges and key decisions intact" (code.claude.com, How the agent loop works). A replay is one
    prompt, built again by every query from the thread the server sends, so a summary written by a
    model would be written again on every query, slower and paid for each time. This keeps what such
    a summary is for, without a model call: every word the person and the Bot said, in order, with
    the tools it called between them named, and the steps said to be done, so none is done again.
    """
    lines = condensed(messages)
    head = (
        f"{opening} are condensed below to fit the context window: what the person and you said, "
        "in order, a long message cut to its start, and the tools you called between them. "
        "Their results are not shown. Those steps were done: do not do them again."
        + (
            f" Call {RECALL} with a few words to read one of their results back."
            if recall
            else " If you need one of their results, call the tool again."
        )
    )
    room = int(room_tokens * CHARS_PER_TOKEN) - len(head) - 1
    return {"type": "text", "text": "\n".join([head, *_fit_lines(lines, max(room, 0))])}


def _read_as_a_command(block):
    """Whether Claude Code would take this block, last in its prompt, for one of its own commands.

    Claude Code reads the last text block of the prompt it is sent as what was typed at its prompt,
    and one that starts with `/` as a slash command of its own. It holds none of a skill's name, so
    it answered "Unknown command: /tide-report" itself and never asked the model. A message that
    arrives as parts (the server's model endpoint sent every user message that way) puts each part
    in a block of its own, so the person's words were that last block whenever they started with
    the command the `/` menu put there. Leading
    whitespace is counted too, in case a later Claude Code trims it before it looks.
    """
    return block["type"] == "text" and block["text"].lstrip().startswith("/")


def _entry_blocks(message, strict):
    # A message's or a call's encrypted value is the provider's own artefact, opaque to the model
    # as text and for it only in the step it belongs to (`session.py`), never as a line of history.
    data = message.model_dump(by_alias=True, exclude_none=True, exclude={"encrypted_value"})
    for call in data.get("toolCalls") or []:
        call.pop("encryptedValue", None)
    parts = data.pop("content", "")
    if isinstance(parts, str):
        return [{"type": "text", "text": json.dumps({**data, "content": parts})}]
    blocks = [{"type": "text", "text": json.dumps(data)}]
    for part in parts:
        block = _content_block(part)
        if block is None:
            if strict:
                raise ValueError(
                    "The model endpoint requires inlined image data."
                    if part["type"] == "image"
                    else "Unsupported model conversation content."
                )
            block = {
                "type": "text",
                "text": f"[A {part.get('type', 'file')} attachment was here and could not be shown.]",
            }
        blocks.append(block)
    return blocks


def estimated_tokens(blocks):
    return sum(
        IMAGE_TOKENS
        if block["type"] == "image"
        else math.ceil(len(block["text"]) / CHARS_PER_TOKEN)
        for block in blocks
    )


def _is_request(message):
    """A message the person wrote: not the room's note on steps left out, which stands after one."""
    return message.role == "user" and message.id != LEFT_OUT_ID


def _first_request(messages):
    """Where the person's first message is: the request a long task is carried out under."""
    return next(
        (index for index, message in enumerate(messages) if _is_request(message)), None
    )


def _latest_request(messages):
    users = [index for index, message in enumerate(messages) if _is_request(message)]
    return users[-1] if users else len(messages)


def _is_result(message):
    return message.role == "tool" and isinstance(message.content, str)


def fit_to_budget(
    messages, entries, budget=None, cut_all=False, recall=False, firm=False
):
    """The replay's entries, with older tool results cut, then cleared, to fit `budget`.

    A tool result is the largest thing in a thread by far: a page of email, an app's tool list, a
    report. A few of them put a thread over the budget, and leaving out its oldest messages
    (`replay_start`) left out the person's own request: the Bot said it could no longer see the
    task it was half-way through. So results go first, oldest first and only as far as the budget
    needs, in three passes:

    1. Earlier turns' results, each cut to its first `OLD_RESULT_CHARS` characters and a line
       saying how much was left out.
    2. The current turn's results (from the latest user message on), the same way. A long task is
       one turn of hundreds of steps, which the server carries on call by call, and replayed whole
       it was refused as too long.
    3. Any result, cleared to the room's preview of it (`cleared_note`).

    The newest `KEEP_WHOLE_RESULTS` results and the latest step's are never cut or cleared here:
    they are what the Bot is working from now. Nor is a result already a room's note: the server
    cleared it, and its words stay as they are so the prompt starts the same on the next query.
    `cut_all` is the retry after the model refused the turn as too long: every result is cut to
    `OLD_RESULT_CHARS` first, these included.

    `firm` is a budget that keeps the run under its model's price cliff (`replay_budget`): past it
    every token of the request costs more, so of the newest results only the latest step's are
    kept whole there, and the rest cut and cleared like any other.
    """
    budget = REPLAY_BUDGET_TOKENS if budget is None else budget
    entries = list(entries)
    costs = [estimated_tokens(blocks) for blocks in entries]
    total = sum(costs)
    results = [
        index
        for index, message in enumerate(messages)
        if _is_result(message) and not is_room_note(message.content)
    ]
    newest = _latest_step_results(messages) if firm else _kept_whole(messages)
    latest = _latest_request(messages)
    tools = _tools_called(messages)
    args = _args_called(messages)

    def replace(index, message):
        nonlocal total
        entries[index] = _entry_blocks(message, strict=False)
        cost = estimated_tokens(entries[index])
        total += cost - costs[index]
        costs[index] = cost

    if cut_all:
        for index in results:
            replace(index, _cut_result(messages[index], OLD_RESULT_CHARS))
    passes = [
        ([index for index in results if index < latest], "cut"),
        ([index for index in results if index > latest and index not in newest], "cut"),
        ([index for index in results if index not in newest], "clear"),
    ]
    for indices, how in passes:
        for index in indices:
            if total <= budget:
                return entries
            message = messages[index]
            if how == "cut":
                if len(message.content) > OLD_RESULT_CHARS:
                    replace(index, _cut_result(message, OLD_RESULT_CHARS))
                continue
            note = cleared_note(
                message,
                tools.get(message.tool_call_id, ""),
                recall,
                args.get(message.tool_call_id),
            )
            if len(message.content) > len(note):
                replace(index, message.model_copy(update={"content": note}))
    return entries


def replay_start(messages, costs, budget=None, pinned=None):
    """Where the replay starts, for a thread whose current turn is replayed whole; see `replay_plan`."""
    return replay_plan(messages, costs, budget, pinned)[0]


def replay_plan(messages, costs, budget=None, pinned=None):
    """Which messages the replay leaves out to fit `budget`: `(start, skipped)`.

    The replay is the messages from `start` on, less the range `skipped`, after the person's
    `pinned` first message. It keeps the newest messages that fit, newest first, and always:
    - the person's latest message: it is what this run answers;
    - everything from the call of the results it keeps whole (`_kept_whole`) on, whatever it
      costs: the steps the Bot is working from now. A turn with no other results is kept whole;
    - the room's note on steps the server left out, right after the person's latest message.
    A turn too long to fit leaves out its own oldest steps, between the person's latest message and
    its newest steps (`skipped`). Nothing earlier is replayed then.

    Neither `start` nor the end of `skipped` falls between a tool call and its result, or on a
    result, so no call is replayed without its answer and no answer without its call.

    `pinned` is the index of a message replayed whatever the start is, the person's first one
    (see `conversation_content`), so its cost comes out of the budget first, with the latest's.
    """
    budget = REPLAY_BUDGET_TOKENS if budget is None else budget
    if sum(costs) <= budget:
        return 0, range(0)
    called_at = {}
    for index, message in enumerate(messages):
        for call in getattr(message, "tool_calls", None) or []:
            called_at[call.id] = index
    inside = set()
    for index, message in enumerate(messages):
        if message.role == "tool":
            inside.add(index)
            if message.tool_call_id in called_at:
                inside.update(range(called_at[message.tool_call_id] + 1, index + 1))
    users = [index for index, message in enumerate(messages) if _is_request(message)]
    latest = users[-1] if users else len(messages) - 1
    # The person's latest message, and the room's note on steps left out where it follows it.
    asked = latest
    if users and latest + 1 < len(messages) and messages[latest + 1].id == LEFT_OUT_ID:
        asked = latest + 1
    kept = {
        index
        for index in (pinned, latest if users else None, asked if users else None)
        if index is not None
    }
    budget -= sum(costs[index] for index in kept)
    # The newest steps of the turn: from the call of its oldest result still kept whole.
    tail = asked
    results = [
        index
        for index in range(asked + 1, len(messages))
        if messages[index].role == "tool"
    ]
    whole = sorted(index for index in _kept_whole(messages) if index > asked)
    if whole and len(results) > len(whole):
        oldest = whole[0]
        tail = max(asked, called_at.get(messages[oldest].tool_call_id, oldest))
    while tail > 0 and tail in inside:
        tail -= 1
    start = tail
    total = sum(
        cost for index, cost in enumerate(costs[start:], start) if index not in kept
    )
    for index in range(start - 1, -1, -1):
        total += 0 if index in kept else costs[index]
        if total > budget:
            break
        if index not in inside:
            start = index
    if users and start > asked:
        return latest, range(asked + 1, start)
    return start, range(0)


def _content_block(part):
    if part["type"] == "text":
        return {"type": "text", "text": part["text"]}
    if part["type"] == "image":
        image = part["source"]
        if image["type"] == "data" and image.get("mimeType", "").startswith("image/"):
            return {
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": image["mimeType"],
                    "data": image["value"],
                },
            }
    return None


def system_instructions(messages):
    """The server's own system messages, in order: its standing role and granted-tools summary.

    A remote Bot's instructions arrive this way, first, on every run, and nowhere else. Any other
    system row is part of the conversation (see `conversation_content`), so it is never given the
    authority of the system prompt.
    """
    return "\n\n".join(
        message.content
        for message in messages
        if is_server_instruction(message)
        and isinstance(message.content, str)
        and message.content
    )


def system_prompt_in_file(options):
    """Hand Claude Code its system prompt in a file, and return the file's path to remove later.

    The SDK otherwise passes it as one `--system-prompt` argument, and Linux refuses to start a
    process with any argument over 128 KiB (`MAX_ARG_STRLEN`): `[Errno 7] Argument list too long`.
    A full Bot's prompt is its standing role, a line naming every tool it is offered, and every
    context entry the run carries (the browser's generative UI schema and guidelines, personal
    memory, learned skills), so a Bot holding a few large apps crossed it and never started.
    `--system-prompt-file` replaces Claude Code's prompt exactly as `--system-prompt` does.

    A preset's `append` is left alone: this harness never sets one.
    """
    prompt = options.system_prompt
    if not isinstance(prompt, str) or not prompt:
        return None
    handle, path = tempfile.mkstemp(prefix="openbot-system-prompt-", suffix=".md")
    with os.fdopen(handle, "w", encoding="utf-8") as file:
        file.write(prompt)
    options.system_prompt = {"type": "file", "path": path}
    return path


# How long ending a query waits for Claude Code to take the interrupt. The SDK itself waits 60
# seconds for the answer, and a Claude Code blocked on a tool call may never give one.
INTERRUPT_SECONDS = 10
# How long `SessionWorker.stop` may take to close the query the SDK's way: stop its in-process MCP
# servers (5 seconds for a stuck tool), close Claude Code's stdin and give it 5 seconds to exit,
# then terminate it.
STOP_SECONDS = 20
# How long Claude Code is given to exit after SIGTERM before it is sent SIGKILL.
TERMINATE_SECONDS = 5

# The ends of queries still under way, held so none is collected before it finishes.
_ENDING = set()


def finish_regardless(coroutine):
    """Run `coroutine` to its end even if whoever awaits it is cancelled.

    Ending a query is a run of awaits (interrupt Claude Code, close the SDK client, wait for the
    process), and a cancellation that reaches any of them leaves Claude Code running. The SDK's
    own close says so: an asyncio cancellation that arrives while it closes skips its terminate and
    kill. The cancellations come from the run itself: a second stop, the person's next message, a
    request that closed (whose cleanup Starlette cancels again at every await). Awaited through
    this, the caller can still be cancelled; the work it started finishes anyway.
    """
    task = asyncio.ensure_future(coroutine)
    _ENDING.add(task)
    task.add_done_callback(_ended)
    return asyncio.shield(task)


def _ended(task):
    _ENDING.discard(task)
    if not task.cancelled() and task.exception() is not None:
        logger.error("Ending a Claude query failed", exc_info=task.exception())


def _cli_transport(worker):
    """The SDK transport that started this worker's Claude Code, while the worker holds it."""
    return getattr(getattr(worker, "_client", None), "_transport", None)


def _descendants(pid):
    """The process ids under `pid`: whatever Claude Code itself started."""
    children = {}
    try:
        if os.path.isdir("/proc"):
            for entry in os.listdir("/proc"):
                if not entry.isdigit():
                    continue
                with suppress(OSError, IndexError, ValueError):
                    with open(f"/proc/{entry}/stat", encoding="utf-8") as stat:
                        # The command name is in parentheses and may hold spaces; the parent follows it.
                        ppid = int(stat.read().rsplit(")", 1)[1].split()[1])
                    children.setdefault(ppid, []).append(int(entry))
        else:
            listing = subprocess.run(
                ["ps", "-A", "-o", "pid=", "-o", "ppid="],
                capture_output=True,
                text=True,
                timeout=5,
                check=True,
            ).stdout
            for line in listing.splitlines():
                child, parent = (int(field) for field in line.split())
                children.setdefault(parent, []).append(child)
    except (OSError, subprocess.SubprocessError, ValueError):
        return []
    found, pending = [], [pid]
    while pending:
        for child in children.get(pending.pop(), []):
            found.append(child)
            pending.append(child)
    return found


async def end_cli_process(process):
    """Make sure a query's Claude Code, and anything it started, is no longer running.

    The SDK's close does this itself when it is allowed to finish, and then leaves nothing here to
    do. When it was cut short, Claude Code is still running with its stdin open, waiting on a tool
    call or for its next message, and nothing else will ever end it.
    """
    if process is None or process.returncode is not None:
        return
    logger.warning(
        "Claude Code outlived its query's close; ending it (pid %s)", process.pid
    )
    descendants = await asyncio.to_thread(_descendants, process.pid)
    with suppress(ProcessLookupError):
        process.terminate()
    try:
        async with asyncio.timeout(TERMINATE_SECONDS):
            await process.wait()
    except TimeoutError:
        with suppress(ProcessLookupError):
            process.kill()
        with suppress(TimeoutError):
            async with asyncio.timeout(TERMINATE_SECONDS):
                await process.wait()
    for pid in descendants:
        with suppress(ProcessLookupError, PermissionError):
            os.kill(pid, signal.SIGKILL)
    # Its pipes, which the SDK keeps open for as long as it keeps the process.
    with suppress(Exception):
        async with asyncio.timeout(TERMINATE_SECONDS):
            await process.aclose()


async def end_query(adapter, worker, thread, run, turn, transport, prompt_file):
    """End one query: interrupt Claude Code, close its SDK client, and make sure it has exited.

    Runs through `finish_regardless`, so a cancellation of the run that started it cannot cut it
    short. Each SDK step is bounded, and whatever they leave running is ended here.
    """
    transport = _cli_transport(worker) or transport
    try:
        # Stop the CLI before cancelling any unresolved PostToolUse hooks; no placeholder result
        # may reach Claude.
        with suppress(TimeoutError):
            async with asyncio.timeout(INTERRUPT_SECONDS):
                await worker.interrupt()
        if turn:
            for result in turn.results.values():
                if not result.done():
                    result.cancel()
        # Only this query's own entries: a newer query on the thread may already be running.
        if (adapter._workers.get(thread) or {}).get("worker") is worker:
            adapter._workers.pop(thread, None)
            adapter._per_thread_state.pop(thread, None)
        adapter._per_run_result.pop((thread, run), None)
        transport = _cli_transport(worker) or transport
        try:
            async with asyncio.timeout(STOP_SECONDS):
                await worker.stop()
        except TimeoutError:
            logger.warning(
                "Claude Code's SDK client did not close within %ss", STOP_SECONDS
            )
    finally:
        try:
            await end_cli_process(getattr(transport, "_process", None))
        finally:
            if prompt_file:
                with suppress(FileNotFoundError):
                    os.unlink(prompt_file)


async def run_replayed_query(adapter, input_data, fit_results=False):
    thread, run = input_data.thread_id, input_data.run_id
    model_only = adapter._model_only
    # The model endpoint is stateless by contract; the full harness keeps AG-UI shared state.
    state = None if model_only else input_data.state
    timeout = adapter._query_timeout_seconds or (
        MODEL_QUERY_TIMEOUT_SECONDS if model_only else None
    )
    # A fresh worker receives the current Bot instructions and granted schemas.
    # Tool-boundary HTTP continuations consume this still-running query instead
    # of creating a second worker or changing its identity; a tool one brings is
    # added to it (see `adapter._hold_step`).
    options = adapter.build_options(input_data, thread)
    recall = any(tool.name == RECALL for tool in input_data.tools or [])
    forwarded = input_data.forwarded_props if isinstance(input_data.forwarded_props, dict) else {}
    # Larger on a model the server says has a larger window, and under the run's model's price
    # cliff (`replay_budget`).
    budget = replay_budget(forwarded.get(CONTEXT_WINDOW_PROP), run_model_id(forwarded))
    # A new turn goes on in the Claude Code session the last one ended in, where that session still
    # holds this thread: every step's thinking and the cached prefix with it. The thread carries the
    # session, so any process can (`session.py`). Not the retry after a turn refused as too long,
    # which is replayed with every result cut.
    session_id, resumed, store = adapter._sessions.resume(
        thread, input_data.messages, model_only, replay=fit_results
    )
    if session_id is not None:
        options.resume = session_id
    # The SDK mirrors what Claude Code writes to the store, and lays a resumed session out from it.
    options.session_store = store
    turn = adapter._turns.get(thread)
    if turn is not None:
        turn.transcript = store
    prompt_file = system_prompt_in_file(options)
    worker = SessionWorker(thread, options)
    adapter._workers[thread] = {
        "worker": worker,
        "last_used": datetime.now(),
        "active": True,
        "active_runs": 1,
    }
    adapter._per_thread_state[thread] = state
    adapter._per_run_result[(thread, run)] = None

    async def prompt():
        yield {
            "type": "user",
            "session_id": thread,
            "message": {
                "role": "user",
                "content": resumed
                if resumed is not None
                else conversation_content(
                    input_data.messages,
                    model_only=model_only,
                    fit_results=fit_results,
                    recall=recall,
                    budget=budget,
                    firm=bool(price_cliff_tokens(provider="anthropic", model=run_model_id(forwarded))),
                    # The thread's room, as the server holds it (shared/context_room.py).
                    room=read_forwarded_room(forwarded),
                ),
            },
            "parent_tool_use_id": None,
        }

    # Read again as the query ends; kept from its first message in case the worker has let go.
    transport = None

    try:
        await worker.start()
        if state is not None:
            yield StateSnapshotEvent(type=EventType.STATE_SNAPSHOT, snapshot=state)
        # A bound on a query that has stopped moving, not on how long it works: each message from
        # Claude Code pushes the deadline back. Counted from the start, it cut off a Bot that was
        # still working (nine browser steps took it past five minutes) with an error the person
        # never saw. Waiting on a client tool or the person brings no messages, so that wait still
        # ends here, before the PostToolUse hook's own timeout could hand Claude a placeholder.
        async with asyncio.timeout(timeout) as deadline:

            async def moving(messages):
                nonlocal transport
                async for message in messages:
                    transport = transport or _cli_transport(worker)
                    if timeout is not None:
                        deadline.reschedule(asyncio.get_running_loop().time() + timeout)
                    yield message

            async for event in adapter._stream_claude_sdk(
                moving(worker.query(prompt(), session_id=thread)),
                thread,
                run,
                input_data,
                set(),
            ):
                yield event
        yield RunFinishedEvent(
            thread_id=thread,
            run_id=run,
            result=adapter._per_run_result.get((thread, run)),
        )
    except TimeoutError:
        yield RunErrorEvent(
            message="The plan model timed out waiting for completion or a tool result."
            if model_only
            else f"The Claude query timed out after {timeout}s."
        )
    finally:
        # Also runs on HTTP cancellation, and may itself be cancelled again: the query is ended in a
        # task of its own, which finishes whatever happens to this one (see `finish_regardless`).
        await finish_regardless(
            end_query(
                adapter,
                worker,
                thread,
                run,
                adapter._turns.get(thread),
                transport or _cli_transport(worker),
                prompt_file,
            )
        )

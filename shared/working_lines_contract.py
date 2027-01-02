"""A line the model writes about its work is a progress line in the turn's fold, never the Bot's answer.

The Python twin of agent-langgraph-agui/tests/test_working_lines.py, for every Python Bot that reads
OpenAI's Responses API (`is_working_phase`, shared/progress_update.py). The Responses API marks each
assistant message `phase: "commentary"` for an update while it works, such as the preamble before a
call (developers.openai.com/api/docs/guides/reasoning, "phase parameter"). Seen in real use: a GPT
Bot's reply opened with the line below, written while it worked, before its answer.

Driven through the Bot's real AG-UI endpoint against aimock, each step a run of its own and the thread
applied as AG-UI's client applies it (`thread_after`). Read where it matters:
- the events each run streams: the line on the reasoning channel, whole, before the call it
  introduces, and none of it in the Bot's words;
- the thread the caller keeps, which is what a reload shows: the line as a reasoning row before its
  step's message, after the turn and after the next turn from a fresh process (a restart, another
  replica), which has only the saved thread;
- what the model is sent: its line back as it wrote it, marked commentary, right before its call, on
  the next step and on the next turn.
"""

from __future__ import annotations

import json
from typing import Any

from aimock import aimock
from fastapi.testclient import TestClient
from harness_contract import run_events
from reasoning_contract import (
    WEATHER,
    WEATHER_NAMES,
    _fresh_clients,
    _Received,
    opaque,
    reasoning_environment,
    thread_after,
)

# The line a GPT Bot's reply opened with, as it was shown to the person.
COMMENTARY = (
    "The pricing thread changed course: the team skipped the proposed A/B test. I'll separate "
    "decisions like that from updates that don't identify who approved them."
)
ANSWER = "Light rain in Lima, 11 degrees."
TOMORROW = "Dry tomorrow."
MODEL = "gpt-6.3-astra"


def _step(number: int, **response: Any) -> list[dict[str, Any]]:
    """aimock's answer to step `number` (from 0), by whichever name the framework gives the tool,
    with reasoning of its own, as the model gives it."""
    return [
        {
            "match": {"toolName": name, "sequenceIndex": number},
            "response": {"reasoning": "", "reasoningSignature": opaque(f"sig-{number + 1}"), **response},
        }
        for name in WEATHER_NAMES
    ]


def _run(client, path: str, headers: dict[str, str], run_id: str, messages: list[dict[str, Any]]):
    response = client.post(
        path,
        json={
            "threadId": "working-lines",
            "runId": run_id,
            "state": {},
            "messages": messages,
            "tools": [WEATHER],
            "context": [],
            "forwardedProps": {},
        },
        headers=headers,
    )
    assert response.status_code == 200, response.text
    events = run_events(response.text)
    assert events[-1]["type"] == "RUN_FINISHED", events[-1]
    return events


def said(events: list[dict[str, Any]], kind: str) -> str:
    """What a run said on one channel: `TEXT` (the Bot's words) or `REASONING`."""
    return "".join(
        e.get("delta") or ""
        for e in events
        if e["type"] in (f"{kind}_MESSAGE_CONTENT", f"{kind}_MESSAGE_CHUNK")
    )


def words(before: list[dict[str, Any]], events: list[dict[str, Any]]) -> str:
    """The Bot's words a run added to the thread, as the person sees them: by its text events or by
    its snapshots (CrewAI's conversational flow speaks only in snapshots)."""
    known = {m.get("id") for m in before}
    return "".join(
        m.get("content") or ""
        for m in thread_after(before, events)
        if m.get("role") == "assistant" and m.get("id") not in known and isinstance(m.get("content"), str)
    )


def _at(events: list[dict[str, Any]], *kinds: str) -> int:
    at = next((index for index, event in enumerate(events) if event["type"] in kinds), None)
    assert at is not None, f"no {kinds} in {events}"
    return at


def _call_at(events: list[dict[str, Any]]) -> int:
    """Where the run first shows its call: its own events, or a snapshot holding it (CrewAI's
    conversational flow shows a step's calls only in its snapshot)."""
    at = next(
        (
            index
            for index, event in enumerate(events)
            if event["type"] in ("TOOL_CALL_START", "TOOL_CALL_CHUNK")
            or (
                event["type"] == "MESSAGES_SNAPSHOT"
                and any(m.get("toolCalls") for m in event.get("messages") or [] if isinstance(m, dict))
            )
        ),
        None,
    )
    assert at is not None, f"no call in {events}"
    return at


def _answered(thread: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The thread with each call it left answered, as the server answers a Bot's call."""
    done = {m.get("toolCallId") for m in thread if m.get("role") == "tool"}
    calls = [c["id"] for m in thread for c in m.get("toolCalls") or [] if c["id"] not in done]
    assert calls, thread
    return [
        *thread,
        *({"id": f"result-{c}", "role": "tool", "toolCallId": c, "content": '{"temp_c": 11}'} for c in calls),
    ]


def _line_before_its_step(thread: list[dict[str, Any]], where: str) -> None:
    """The line is one reasoning row, before the message holding its call, which has none of it."""
    rows = [m for m in thread if m.get("role") == "reasoning" and m.get("content") == COMMENTARY]
    assert len(rows) == 1, f"{where}: {thread}"
    step = next(m for m in thread if m.get("role") == "assistant" and m.get("toolCalls"))
    assert thread.index(rows[0]) < thread.index(step), f"{where}: {thread}"
    # The words each message shows (a step's value carries the line back to the model, unseen).
    shown = [m.get("content") for m in thread if m.get("role") != "reasoning"]
    assert COMMENTARY not in json.dumps(shown), f"{where}: {thread}"


def _sent_back(body: dict[str, Any]) -> list[str]:
    """The assistant side of a Responses request, in order: each message by its phase and words,
    each call."""
    return [
        f"{item.get('phase')}:{''.join(p.get('text', '') for p in item['content'])}"
        if item.get("type") == "message"
        else item["type"]
        for item in body.get("input") or []
        if isinstance(item, dict)
        and (item.get("type") == "function_call" or (item.get("role") == "assistant" and isinstance(item.get("content"), list)))
    ]


def check_working_lines(app_for, *, path: str = "/", token: str = "contract-token") -> None:
    """A commentary line before a call: a progress line live, in its place after a reload, and the
    model's own line on every later request. Then a step that ends on its line alone says it."""
    headers = {"x-openbot-agent-token": token}
    ask = [{"id": "u1", "role": "user", "content": "Weather in Lima?"}]
    fixtures = [
        *_step(0, content=COMMENTARY, toolCalls=[{"id": "call_lima", "name": "get_weather", "arguments": json.dumps({"city": "Lima"})}], phase="commentary"),
        *_step(1, content=ANSWER, phase="final_answer"),
        *_step(2, content=TOMORROW, phase="final_answer"),
    ]
    with aimock(fixtures) as mock:
        requests = _Received(mock)
        environment = reasoning_environment("responses", mock.url, MODEL)
        _fresh_clients()
        with TestClient(app_for(environment)) as client:
            first = _run(client, path, headers, "first", ask)
            thread = thread_after(ask, first)
            answered = _answered(thread)
            second = _run(client, path, headers, "second", answered)
            saved = thread_after(answered, second)
        # A reload, and the next turn from a fresh process: only the thread as it was saved.
        follow_up = [*saved, {"id": "u2", "role": "user", "content": "And tomorrow?"}]
        _fresh_clients()
        with TestClient(app_for(environment)) as client:
            third = _run(client, path, headers, "third", follow_up)
            reloaded = thread_after(follow_up, third)
        sent = list(requests)

    # Live: a status line on the reasoning channel, whole, before the call it introduces; none of it
    # is the Bot's words.
    assert said(first, "TEXT") == words(ask, first) == "", first
    assert said(first, "REASONING") == COMMENTARY, first
    assert _at(first, "REASONING_END") < _call_at(first), first
    _line_before_its_step(thread, "the step's thread")
    assert words(answered, second) == ANSWER, second
    assert COMMENTARY not in said(second, "REASONING")
    # After a reload: where it was shown live, in the thread as saved, and still there after the
    # next turn from a fresh process.
    _line_before_its_step(saved, "the thread as saved")
    _line_before_its_step(reloaded, "the thread after the next turn")
    assert words(follow_up, third) == TOMORROW, third

    # The model: its line back as it wrote it, right before its call, once, on the next step and on
    # the next turn.
    assert [r for r in sent if r.get("refused")] == [], sent
    line = f"commentary:{COMMENTARY}"
    assert _sent_back(sent[1]["body"])[:2] == [line, "function_call"], _sent_back(sent[1]["body"])
    assert _sent_back(sent[2]["body"])[:2] == [line, "function_call"], _sent_back(sent[2]["body"])
    assert sum(1 for item in _sent_back(sent[2]["body"]) if COMMENTARY in item) == 1, _sent_back(sent[2]["body"])

    # A step that ends the turn on its line alone says it as its words, so no turn ends silent.
    with aimock(_step(0, content=COMMENTARY, phase="commentary")) as mock:
        environment = reasoning_environment("responses", mock.url, MODEL)
        _fresh_clients()
        with TestClient(app_for(environment)) as client:
            only = _run(client, path, headers, "only", ask)
    assert words(ask, only) == COMMENTARY, only
    assert said(only, "REASONING") == "", only

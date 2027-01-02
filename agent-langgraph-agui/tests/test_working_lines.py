"""A line the model writes about its work is a progress line in the turn's fold, never the Bot's answer.

Two kinds, one rule (shared/progress-update.ts `isWorkingPhase`, shared/progress_update.py):
- GPT: OpenAI's Responses API marks a message `phase: "commentary"` for an update while it works,
  such as the preamble before a call (developers.openai.com/api/docs/guides/reasoning, "phase
  parameter"). Seen in real use on GPT-6.3 Astra: a Bot's reply opened with the line below, written
  while it worked, before its answer.
- Claude: a model asked for its progress updates writes each as a thinking block with text
  (platform.claude.com/docs/en/build-with-claude/thinking#progress-updates). This engine turned them
  into the Bot's words.

Both now go on AG-UI's reasoning channel, as the LangGraph (TypeScript) engine sends them. Driven
through the production endpoint against aimock, each step a run of its own and the thread applied as
AG-UI's client applies it. Read where it matters: the events the run streams, the thread the caller
keeps, and what the model is sent on the next step (its own line, as it wrote it).
"""

import importlib
import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from aimock import aimock  # noqa: E402
from harness_contract import run_events  # noqa: E402
from reasoning_contract import (  # noqa: E402
    WEATHER,
    _fresh_clients,
    _Received,
    opaque,
    reasoning_environment,
    thread_after,
)

TOKEN = "working-lines-token"
HEADERS = {"x-openbot-agent-token": TOKEN}

# The line a GPT Bot's reply opened with, as it was shown to the person.
COMMENTARY = (
    "The pricing thread changed course: the team skipped the proposed A/B test. I'll separate "
    "decisions like that from updates that don't identify who approved them."
)
# A Claude progress update as Opus 5.5 wrote one before a call (shared/fixtures/progress-updates-real.json).
UPDATE = "Checking the weather in Paris using the get_weather tool."
ANSWER = "Light rain in Lima, 11 degrees."
CALL = {"id": "call_lima", "name": "get_weather", "arguments": json.dumps({"city": "Lima"})}

MODELS = {"responses": "gpt-6.3-astra", "anthropic": "claude-opus-5-5"}


@pytest.fixture(autouse=True)
def _no_pooled_provider_connections():
    """No pooled client from another test's provider (see test_reasoning_carry)."""
    _fresh_clients()
    yield
    _fresh_clients()


@pytest.fixture
def app_for(monkeypatch):
    def fresh(environment):
        for name in ("OPENAI_API_BASE", "CHATGPT_AUTH_FILE", "COPILOTKIT_OPENAI_API"):
            monkeypatch.delenv(name, raising=False)
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        for key, value in environment.items():
            if value:
                monkeypatch.setenv(key, value)
            else:
                monkeypatch.delenv(key, raising=False)
        from src import main

        return importlib.reload(main).app

    return fresh


def step(number, **response):
    """aimock's answer to the run's step `number` (from 0), with reasoning of its own, as the
    model gives it: OpenAI's encrypted item, Claude's signed thinking block."""
    return {
        "match": {"toolName": "get_weather", "sequenceIndex": number},
        "response": {"reasoning": "", "reasoningSignature": opaque(f"sig-{number + 1}"), **response},
    }


def first_step(family):
    """The step that calls the tool, with its line about the work ahead of the call."""
    if family == "responses":
        return step(0, content=COMMENTARY, toolCalls=[CALL], phase="commentary")
    return step(0, reasoning=UPDATE, toolCalls=[CALL])


def answer_step(family):
    return step(1, content=ANSWER, **({"phase": "final_answer"} if family == "responses" else {}))


def run(client, run_id, messages):
    response = client.post(
        "/",
        json={
            "threadId": "working-lines",
            "runId": run_id,
            "state": {},
            "messages": messages,
            "tools": [WEATHER],
            "context": [],
            "forwardedProps": {},
        },
        headers=HEADERS,
    )
    assert response.status_code == 200, response.text
    events = run_events(response.text)
    assert events[-1]["type"] == "RUN_FINISHED", events[-1]
    return events


def said(events, kind):
    return "".join(e.get("delta") or "" for e in events if e["type"] == f"{kind}_MESSAGE_CONTENT")


def at(events, kind):
    return next(index for index, event in enumerate(events) if event["type"] == kind)


@pytest.mark.parametrize("family", ["responses", "anthropic"], ids=["gpt-commentary", "claude-update"])
def test_a_working_line_is_a_progress_line_before_its_call_and_goes_back_to_the_model_as_written(
    app_for, family
):
    line = COMMENTARY if family == "responses" else UPDATE
    ask = [{"id": "u1", "role": "user", "content": "Weather in Lima?"}]
    with aimock([first_step(family), answer_step(family)]) as mock:
        requests = _Received(mock)
        environment = reasoning_environment(family, mock.url, MODELS[family])
        with TestClient(app_for(environment)) as client:
            first = run(client, "first", ask)
            thread = thread_after(ask, first)
            [call] = [c for m in thread for c in m.get("toolCalls") or []]
            answered = [
                *thread,
                {"id": "result-lima", "role": "tool", "toolCallId": call["id"], "content": '{"temp_c": 11}'},
            ]
            second = run(client, "second", answered)
        sent = list(requests)

    # The line: a status line on the reasoning channel, whole, before the call it introduces; none
    # of it is the Bot's words.
    assert said(first, "TEXT") == ""
    assert said(first, "REASONING") == line
    assert at(first, "REASONING_END") < at(first, "TOOL_CALL_START")
    # The thread the caller keeps: the line as a reasoning row, then the step, with no words.
    [row] = [m for m in thread if m["role"] == "reasoning" and m.get("content") == line]
    step_message = next(m for m in thread if m["role"] == "assistant")
    assert thread.index(row) < thread.index(step_message)
    assert not step_message.get("content"), step_message

    # The answer: the Bot's words, and nothing of the line in them.
    assert said(second, "TEXT") == ANSWER
    after = thread_after(answered, second)
    assert [m for m in after if m["role"] == "reasoning" and m.get("content") == line], (
        "the earlier turn's line stays in its fold"
    )

    # The model is sent its line back as it wrote it, so it reads the history it wrote.
    assert [r for r in sent if r.get("refused")] == [], sent
    body = sent[1]["body"]
    if family == "responses":
        items = [
            f"{item.get('phase')}:{json.dumps(item['content'])}" if item["type"] == "message" else item["type"]
            for item in body["input"]
            if item.get("type") in ("reasoning", "function_call")
            or (item.get("type") == "message" and item.get("role") == "assistant")
        ]
        assert items == [
            "reasoning",
            f"commentary:{json.dumps([{'type': 'output_text', 'text': COMMENTARY, 'annotations': []}])}",
            "function_call",
        ], items
    else:
        [assistant] = [m for m in body["messages"] if m["role"] == "assistant"]
        thinking = [b for b in assistant["content"] if b["type"] == "thinking"]
        assert [(b["thinking"], b["signature"]) for b in thinking] == [(UPDATE, opaque("sig-1"))]
        assert not [b for b in assistant["content"] if b["type"] == "text"], assistant


def test_a_step_that_ends_the_turn_on_its_commentary_alone_says_it_as_its_words(app_for):
    ask = [{"id": "u1", "role": "user", "content": "Weather in Lima?"}]
    with aimock([step(0, content=COMMENTARY, phase="commentary")]) as mock:
        environment = reasoning_environment("responses", mock.url, MODELS["responses"])
        with TestClient(app_for(environment)) as client:
            events = run(client, "only", ask)
    assert said(events, "TEXT") == COMMENTARY
    assert said(events, "REASONING") == ""
    [kept] = [m for m in thread_after(ask, events) if m["role"] == "assistant"]
    assert kept["content"] == COMMENTARY

"""Progress reminders have one home: OpenBot's server, which adds a note in the person's turn after
five silent tool steps in a row, for every Bot it runs over AG-UI. This Bot used to add its own copy
too, so it was reminded twice; now it adds none.

Driven as the server drives a long job (`shared/progress_reminder_contract.py`), and read where it
matters: the requests the model provider receives and the AG-UI events the person's screen is drawn
from.
"""

import importlib
import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from harness_contract import anthropic_environment, openai_environment
from progress_reminder_contract import (
    check_each_request_extends_the_one_before,
    check_never_shown,
    check_no_reminder_from_the_bot,
    run_job,
    scripted_provider,
)

TOKEN = "job-token"


def _job(monkeypatch, environment, model, steps, lines=None, earlier=None):
    with scripted_provider(steps, lines) as (base, bodies):
        monkeypatch.delenv("OPENAI_API_BASE", raising=False)
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        for key, value in environment(base, model).items():
            monkeypatch.setenv(key, value)
        from src import main

        with TestClient(importlib.reload(main).app) as client:

            def post(body):
                response = client.post("/", json=body, headers={"x-openbot-agent-token": TOKEN})
                assert response.status_code == 200, response.text
                return response.text

            streamed = run_job(post, model=model, earlier=earlier)
    return bodies, streamed


@pytest.mark.parametrize(
    "environment,model",
    [(anthropic_environment, "claude-sonnet-5-5"), (openai_environment, "gpt-5.5")],
)
def test_a_silent_job_gets_no_progress_reminder_from_this_bot(monkeypatch, environment, model):
    bodies, streamed = _job(monkeypatch, environment, model, 8)
    assert len(bodies) == 9, "8 steps and the answer"
    check_no_reminder_from_the_bot(bodies, streamed)
    # Nothing the model was sent before changes: Claude 5.5 binds its thinking to all of it.
    check_each_request_extends_the_one_before(bodies)


SANITISED = "[System: Empty message content sanitised to satisfy protocol]"

# An earlier job in the thread, whose step was saved with LiteLLM's placeholder for its words.
EARLIER = [
    {"id": "u0", "role": "user", "content": "Read record R0."},
    {"id": "a0", "role": "assistant", "content": SANITISED, "toolCalls": [
        {"id": "call_0", "type": "function", "function": {"name": "read_record", "arguments": '{"id": "R0"}'}},
    ]},
    {"id": "result-call_0", "role": "tool", "toolCallId": "call_0", "content": "R0: paid."},
    {"id": "a0-answer", "role": "assistant", "content": "R0 is paid."},
]


def test_a_step_with_no_words_reaches_claude_as_its_tool_call_and_nothing_said(monkeypatch):
    """A step that only called a tool is sent to Claude as that call, with no words in front of it,
    in this job and in a thread from before.

    LiteLLM sends Claude an empty turn as "[System: Empty message content sanitised to satisfy
    protocol]", as though the model had said it (BerriAI/litellm#24498), and Claude copies it from
    its own history and says it to the person. Every LiteLLM Bot sends its steps through one rule,
    shared/empty_turns.py, which also takes the placeholder out of a thread that already holds it.
    """
    bodies, streamed = _job(
        monkeypatch, anthropic_environment, "claude-sonnet-5-5", 7, earlier=EARLIER
    )
    for index, body in enumerate(bodies):
        assert "sanitised to satisfy protocol" not in json.dumps(body), (
            f"request {index} puts words in the model's mouth"
        )
    # The earlier step and each of this job's silent steps went out as just its call.
    steps = [
        content for m in bodies[-1]["messages"] if m["role"] == "assistant"
        for content in [m["content"]]
        if isinstance(content, list) and any(block["type"] == "tool_use" for block in content)
    ]
    assert len(steps) == 8
    assert all([block["type"] for block in content] == ["tool_use"] for content in steps), steps
    check_never_shown(streamed)

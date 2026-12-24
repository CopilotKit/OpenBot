"""Progress reminders have one home: OpenBot's server, which adds a note in the person's turn after
five silent tool steps in a row, for every Bot it runs over AG-UI. This Bot used to add its own copy
too, so it was reminded twice; now it adds none.

Driven as the server drives a long job (`shared/progress_reminder_contract.py`), and read where it
matters: the requests the model provider receives and the AG-UI events the person's screen is drawn
from.
"""

import importlib
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from harness_contract import anthropic_environment, openai_environment
from progress_reminder_contract import (
    check_each_request_extends_the_one_before,
    check_no_reminder_from_the_bot,
    run_job,
    scripted_provider,
)

TOKEN = "job-token"


def _job(monkeypatch, environment, model, steps, lines=None):
    with scripted_provider(steps, lines) as (base, bodies):
        monkeypatch.delenv("OPENAI_API_BASE", raising=False)
        monkeypatch.delenv("ANTHROPIC_AUTH_TOKEN", raising=False)
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        monkeypatch.setenv("PYDANTIC_AI_NO_BANNER", "1")
        for key, value in environment(base, model).items():
            monkeypatch.setenv(key, value)
        from src import main

        with TestClient(importlib.reload(main).app) as client:

            def post(body):
                response = client.post("/", json=body, headers={"x-openbot-agent-token": TOKEN})
                assert response.status_code == 200, response.text
                return response.text

            streamed = run_job(post, model=model)
    return bodies, streamed


@pytest.mark.parametrize(
    ("environment", "model"),
    [
        (anthropic_environment, "claude-haiku-5-5"),
        (anthropic_environment, "claude-sonnet-5-5"),
        (anthropic_environment, "claude-opus-5-5"),
        (openai_environment, "gpt-5.5"),
    ],
)
def test_a_silent_job_gets_no_progress_reminder_from_this_bot(monkeypatch, environment, model):
    bodies, streamed = _job(monkeypatch, environment, model, 8)
    assert len(bodies) == 9, "8 steps and the answer"
    check_no_reminder_from_the_bot(bodies, streamed)
    # Claude 5.5 refuses a request whose system prompt or earlier messages changed after it thought:
    # every request only adds to the one before it.
    check_each_request_extends_the_one_before(bodies)

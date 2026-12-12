"""A word now and then on a long job. Live, Claude Sonnet 5.5 on this Bot wrote one line on a
30-step job. After five silent tool steps in a row, the next model call is sent a short reminder to
say a line, right after the latest results (`src/reminders.py`, the rule in
`shared/progress_reminder.py`). One per silent stretch, none on a short job, a line from the model
starts the count again, and the person never sees it.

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
from progress_reminder import REMINDER
from progress_reminder_contract import (
    check_each_request_extends_the_one_before,
    check_never_shown,
    check_reminder_follows,
    prefix_through_reminders,
    reminders_in,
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


def test_a_30_step_job_that_stays_silent_is_reminded_once_after_the_fifth_step_and_it_stays_put(monkeypatch):
    bodies, streamed = _job(monkeypatch, anthropic_environment, "claude-sonnet-5-5", 30)
    assert len(bodies) == 31, "30 steps and the answer"
    # Requests 0 to 4 make steps 1 to 5: nothing yet.
    for body in bodies[:5]:
        assert reminders_in(body) == []
    # Request 5 makes step 6, the first after five silent steps: the reminder follows step 5's result.
    assert reminders_in(bodies[5]) == [5]
    check_reminder_follows(bodies[5], 5)
    # Every later request keeps it in the same place, with everything before it unchanged, and gets
    # no second one: one per silent stretch.
    first = prefix_through_reminders(bodies[5])
    for body in bodies[6:]:
        assert reminders_in(body) == [5]
        assert prefix_through_reminders(body) == first, "an unchanged prefix, so the cache holds"
    check_never_shown(streamed)


@pytest.mark.parametrize(
    ("environment", "model"),
    [
        (anthropic_environment, "claude-haiku-5-5"),
        (anthropic_environment, "claude-sonnet-5-5"),
        (anthropic_environment, "claude-opus-5-5"),
        (openai_environment, "gpt-5.5"),
    ],
)
def test_the_reminder_only_adds_to_what_the_model_was_sent(monkeypatch, environment, model):
    # Claude 5.5 refuses a request whose system prompt or earlier messages changed after it thought
    # (check_each_request_extends_the_one_before). Pydantic AI sends Claude Haiku and Sonnet 5.5 a
    # mid-conversation system prompt as a `<system verified>` block, and by default explains the tag
    # in the system prompt from the first request that has one: the reminder's. Found live through
    # the server's room on Claude Haiku 5.5, 12 Dec 2026: refused at the first reminder.
    bodies, _ = _job(monkeypatch, environment, model, 12)
    assert reminders_in(bodies[5]) == [5]
    check_each_request_extends_the_one_before(bodies)


def test_a_short_job_is_never_reminded(monkeypatch):
    bodies, streamed = _job(monkeypatch, anthropic_environment, "claude-sonnet-5-5", 4)
    assert len(bodies) == 5
    for body in bodies:
        assert reminders_in(body) == []
    check_never_shown(streamed)


def test_a_line_from_the_model_starts_the_count_again(monkeypatch):
    # Steps 1-4 silent, 5 says a line, 6-11 silent, 12 says a line, 13-20 silent.
    bodies, streamed = _job(monkeypatch, anthropic_environment, "claude-sonnet-5-5", 20, {5, 12})
    first = next(index for index, body in enumerate(bodies) if reminders_in(body))
    assert first == 10, "the call after step 10, five silent steps after the line, not after step 5"
    check_reminder_follows(bodies[10], 10)
    for body in bodies[11:17]:
        assert reminders_in(body) == [10]
    # After step 12's line, five more silent steps (13-17) earn a second one, after step 17.
    assert reminders_in(bodies[17]) == [10, 17]
    check_reminder_follows(bodies[17], 17)
    check_never_shown(streamed)


@pytest.mark.parametrize(
    "environment,model",
    [(anthropic_environment, "claude-sonnet-5-5"), (openai_environment, "gpt-5.5")],
)
def test_every_model_is_reminded_as_a_system_message_the_framework_sends_it_its_own_way(
    monkeypatch, environment, model
):
    """Pydantic AI sends a mid-conversation system message the way each model takes one: a system
    entry for GPT, and for Claude Sonnet 5.5 the framework's `<system>` block in the turn, which it
    announces to the model as the app's."""
    bodies, streamed = _job(monkeypatch, environment, model, 7)
    for body in bodies[:5]:
        assert reminders_in(body) == [], model
    for body in bodies[5:]:
        assert reminders_in(body) == [5], model
    check_reminder_follows(bodies[5], 5)
    sent = bodies[5].get("messages") or bodies[5].get("input")
    holder = next(item for item in sent if REMINDER in str(item))
    if model.startswith("gpt"):
        assert holder.get("role") in ("system", "developer"), holder
    else:
        assert holder.get("role") == "user", holder
        assert "<system" in str(holder), holder
    check_never_shown(streamed)

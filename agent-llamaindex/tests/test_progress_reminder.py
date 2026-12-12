"""A WORD NOW AND THEN ON A LONG JOB. After five silent tool steps in a row, the next model call is
sent a short reminder to say a line, right after the latest results (`src/sent.py`, the rule in
`shared/progress_reminder.py`). One per silent stretch, none on a short job, a line from the
model starts the count again, and the person never sees it.

Driven as the server drives a long job (`long_job.py`), and read where it matters: the requests the
model provider receives and the AG-UI events the person's screen is drawn from.
"""

import json

import pytest

from long_job import run_job
from harness_contract import anthropic_environment, openai_environment
from progress_reminder import REMINDER, REMINDER_IN_TURN
from progress_reminder_contract import (
    HEARD,
    LINE,
    check_each_request_extends_the_one_before,
    check_never_shown,
    check_reminder_follows,
    prefix_through_reminders,
    reminders_in,
)


def test_a_30_step_job_that_stays_silent_is_reminded_once_after_the_fifth_step_and_it_stays_put(monkeypatch):
    bodies, streamed, thread = run_job(monkeypatch, anthropic_environment, "claude-sonnet-5-5", 30)
    assert len(bodies) == 31, "30 steps and the answer"
    # Requests 0 to 4 make steps 1 to 5: nothing yet.
    for body in bodies[:5]:
        assert reminders_in(body) == []
    # Request 5 makes step 6, the first after five silent steps: the reminder follows step 5's
    # result, in the person's turn and said to be the app's, not in the system prompt.
    assert reminders_in(bodies[5]) == [5]
    check_reminder_follows(bodies[5], 5)
    assert REMINDER_IN_TURN in json.dumps(bodies[5]["messages"])
    assert REMINDER not in json.dumps(bodies[5].get("system"))
    # Every later request keeps it in the same place, with everything before it unchanged, and gets
    # no second one: one per silent stretch.
    first = prefix_through_reminders(bodies[5])
    for body in bodies[6:]:
        assert reminders_in(body) == [5]
        assert prefix_through_reminders(body) == first, "an unchanged prefix, so the cache holds"
    # And nothing the model was sent before changes: Claude 5.5 binds its thinking to all of it.
    check_each_request_extends_the_one_before(bodies)
    check_never_shown(streamed)
    assert HEARD not in json.dumps(thread)


def test_a_short_job_is_never_reminded(monkeypatch):
    bodies, streamed, _ = run_job(monkeypatch, anthropic_environment, "claude-sonnet-5-5", 4)
    for body in bodies:
        assert reminders_in(body) == []
    check_never_shown(streamed)


def test_a_line_from_the_model_starts_the_count_again(monkeypatch):
    # Steps 1-4 silent, 5 says a line, 6-11 silent, 12 says a line, 13-20 silent.
    bodies, streamed, thread = run_job(monkeypatch, anthropic_environment, "claude-sonnet-5-5", 20, {5, 12})
    first = next(index for index, body in enumerate(bodies) if reminders_in(body))
    assert first == 10, "the call after step 10, five silent steps after the line, not after step 5"
    check_reminder_follows(bodies[10], 10)
    for body in bodies[11:17]:
        assert reminders_in(body) == [10]
    # After step 12's line, five more silent steps (13-17) earn a second one, after step 17.
    assert reminders_in(bodies[17]) == [10, 17]
    check_reminder_follows(bodies[17], 17)
    check_never_shown(streamed)
    # The model's two lines reach the person.
    assert [m["content"] for m in thread if m["role"] == "assistant" and m.get("content") == LINE] == [LINE, LINE]


@pytest.mark.parametrize(
    "model,form",
    [("gpt-5.5", "system"), ("qwen/qwen3-8b", "turn")],
)
def test_every_model_is_reminded_in_the_form_it_takes(monkeypatch, model, form):
    bodies, streamed, _ = run_job(monkeypatch, openai_environment, model, 7)
    for body in bodies[:5]:
        assert reminders_in(body) == [], model
    for body in bodies[5:]:
        assert reminders_in(body) == [5], model
    check_reminder_follows(bodies[5], 5)
    holder = next(message for message in bodies[5]["messages"] if REMINDER in str(message.get("content")))
    expected = (
        {"role": "system", "content": REMINDER}
        if form == "system"
        else {"role": "user", "content": REMINDER_IN_TURN}
    )
    assert {key: holder[key] for key in ("role", "content")} == expected
    previous = bodies[5]["messages"][bodies[5]["messages"].index(holder) - 1]
    assert previous["role"] == "tool" and previous["tool_call_id"] == "call_5"
    check_never_shown(streamed)

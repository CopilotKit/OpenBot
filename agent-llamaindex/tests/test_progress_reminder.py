"""Progress reminders have one home: OpenBot's server, which adds a note in the person's turn after
five silent tool steps in a row, for every Bot it runs over AG-UI. This Bot used to add its own copy
too, so it was reminded twice; now it adds none.

Driven as the server drives a long job (`long_job.py`), and read where it matters: the requests the
model provider receives and the AG-UI events the person's screen is drawn from.
"""

import json

import pytest

from long_job import run_job
from harness_contract import anthropic_environment, openai_environment
from progress_reminder_contract import (
    HEARD,
    check_each_request_extends_the_one_before,
    check_no_reminder_from_the_bot,
)


@pytest.mark.parametrize(
    "environment,model",
    [
        (anthropic_environment, "claude-sonnet-5-5"),
        (openai_environment, "gpt-5.5"),
        (openai_environment, "qwen/qwen3-8b"),
    ],
)
def test_a_silent_job_gets_no_progress_reminder_from_this_bot(monkeypatch, environment, model):
    bodies, streamed, thread = run_job(monkeypatch, environment, model, 8)
    check_no_reminder_from_the_bot(bodies, streamed)
    assert HEARD not in json.dumps(thread)
    # Nothing the model was sent before changes: Claude 5.5 binds its thinking to all of it.
    check_each_request_extends_the_one_before(bodies)

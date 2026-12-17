"""The Python engines read the progress-update rule as the server and the LangGraph engine do.

The rule is one file (shared/progress-update-rule.json) read by shared/progress-update.ts and
shared/progress_update.py. Its patterns must mean the same in both languages' regular expressions,
so the Python side is held to the same real lines the TypeScript side is
(shared/fixtures/progress-updates-real.json): the progress updates and summaries seen in OpenBot,
each to be shown or dropped.
"""

import json
import sys
from pathlib import Path

import pytest

SHARED = Path(__file__).resolve().parents[2] / "shared"
sys.path.insert(0, str(SHARED))
from progress_update import is_progress_line  # noqa: E402

LINES = json.loads((SHARED / "fixtures" / "progress-updates-real.json").read_text("utf-8"))["lines"]


@pytest.mark.parametrize("line", LINES, ids=[line["text"][:48] for line in LINES])
def test_a_real_line_is_shown_or_dropped_as_in_every_engine(line):
    assert is_progress_line(line["text"]) == (line["expect"] == "keep"), line["seen"]


def test_nothing_to_show_is_not_a_line():
    assert not is_progress_line("")
    assert not is_progress_line("   \n")
    assert not is_progress_line(None)

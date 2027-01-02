"""A line GPT marks as about its work is a progress line in the turn's fold, never the Bot's words.

Agent Framework's Responses client says every message of an answer as the Bot's words. See
shared/working_lines_contract.py for the check and shared/reasoning_wire.py for the rule.
"""

import importlib
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from working_lines_contract import check_working_lines

TOKEN = "working-lines-token"


@pytest.fixture
def app_for(monkeypatch):
    def app_for(environment):
        monkeypatch.delenv("OPENAI_API_BASE", raising=False)
        monkeypatch.delenv("ANTHROPIC_AUTH_TOKEN", raising=False)
        monkeypatch.delenv("COPILOTKIT_OPENAI_API", raising=False)
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        for key, value in environment.items():
            monkeypatch.setenv(key, value)
        from src import main

        return importlib.reload(main).app

    return app_for


def test_a_line_gpt_marks_as_about_its_work_is_a_progress_line_kept_in_its_place(app_for):
    """In the fold live and after a reload, never the Bot's words, and back to the model as it
    wrote it."""
    check_working_lines(app_for, token=TOKEN)

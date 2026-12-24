"""A Bot on Gemini 3 finishes a tool call the server ran between two runs.

Gemini refuses the run after a tool's result unless the call comes back with the thought signature
it gave it ("Function call is missing a thought_signature"). See `check_gemini_handback`.
"""

import importlib
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from harness_contract import check_gemini_handback
from gemini_signatures import GEMINI_SKIP_SIGNATURE

TOKEN = "contract-token"


@pytest.fixture
def app_for(monkeypatch):
    def app_for(environment):
        monkeypatch.delenv("OPENAI_API_BASE", raising=False)
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        monkeypatch.setenv("OTEL_SDK_DISABLED", "true")
        for key, value in environment.items():
            monkeypatch.setenv(key, value)
        from src import main

        return importlib.reload(main).app

    return app_for


def test_the_process_that_made_the_call_sends_back_its_signature(app_for):
    state = check_gemini_handback(app_for, token=TOKEN, warm=True)
    # ADK's session keeps the signature Gemini gave the call.
    assert state["returned"] == list(state["issued"].values()), state


def test_a_fresh_process_sends_the_call_back_with_googles_placeholder(app_for):
    state = check_gemini_handback(app_for, token=TOKEN, warm=False)
    # `ag_ui_adk` sends no signature out with a client tool's call, so the thread brings none back.
    assert state["returned"] == [GEMINI_SKIP_SIGNATURE], state

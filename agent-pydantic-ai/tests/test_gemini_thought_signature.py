"""A Bot on Gemini answers, and finishes a tool call the server ran between two runs.

Against Google's OpenAI-compatible endpoint as `fake_gemini` serves it: Chat Completions only (a
Responses call is refused with 404 and an empty body, as Google refuses it), streamed in Google's
own shape, and a run after a tool's result refused unless the call comes back with a thought
signature ("Function call is missing a thought_signature"). See `check_gemini_handback`.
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
        monkeypatch.delenv("ANTHROPIC_AUTH_TOKEN", raising=False)
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        monkeypatch.setenv("PYDANTIC_AI_NO_BANNER", "1")
        for key, value in environment.items():
            monkeypatch.setenv(key, value)
        from src import main

        return importlib.reload(main).app

    return app_for


@pytest.mark.parametrize("warm", [True, False], ids=["same-process", "fresh-process"])
def test_a_tool_call_on_gemini_goes_back_signed(app_for, warm):
    state = check_gemini_handback(app_for, token=TOKEN, warm=warm)
    # Pydantic AI's AG-UI adapter does not carry the signature between runs: Google's placeholder
    # goes in its place.
    assert state["returned"] == [GEMINI_SKIP_SIGNATURE], state
    # Every call went to Chat Completions, the only OpenAI API Google serves.
    assert len(state["bodies"]) == 2, state["bodies"]

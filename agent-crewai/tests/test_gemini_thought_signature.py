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
        monkeypatch.delenv("ANTHROPIC_AUTH_TOKEN", raising=False)
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        for key, value in environment.items():
            monkeypatch.setenv(key, value)
        # `main` wraps `crewai_prepare_inputs` in the library's module when it is imported:
        # restore the library first, then import `main` anew, as a fresh process does.
        import ag_ui_crewai.endpoint

        importlib.reload(ag_ui_crewai.endpoint)
        sys.modules.pop("src.main", None)
        return importlib.import_module("src.main").app

    return app_for


@pytest.mark.parametrize("warm", [True, False], ids=["same-process", "fresh-process"])
def test_a_tool_call_on_gemini_goes_back_signed(app_for, warm):
    state = check_gemini_handback(app_for, token=TOKEN, warm=warm)
    # The signature Gemini gave: out on the call as its `encryptedValue`, back from the thread.
    assert state["returned"] == list(state["issued"].values()), state


def test_a_call_the_thread_has_no_signature_for_goes_with_googles_placeholder(app_for):
    state = check_gemini_handback(app_for, token=TOKEN, thread_keeps_signature=False)
    assert state["returned"] == [GEMINI_SKIP_SIGNATURE], state

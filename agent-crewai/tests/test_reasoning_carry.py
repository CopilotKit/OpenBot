"""Every step's reasoning goes back to the model, on later steps of the turn and on the next turn.

Each step is a run of its own, as OpenBot carries a turn: the run ends at the step's call, the server
runs it and sends the whole thread back. CrewAI's clients send back only the latest step's
reasoning, and Claude's never on a step that called a tool, so before `reasoning_wire.py` every later
step went without it. See `shared/reasoning_contract.py` for the fakes (each refuses what its real
API refuses) and the check.
"""

import importlib
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from reasoning_contract import check_foreign_reasoning_stays_out, check_reasoning_carry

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
@pytest.mark.parametrize("family", ["anthropic", "responses"])
def test_each_steps_reasoning_goes_back(app_for, family, warm):
    check_reasoning_carry(app_for, family, token=TOKEN, warm=warm)


def test_another_providers_reasoning_is_never_sent_on(app_for):
    """Claude's thinking in the thread, a GPT model now: the run answers without it."""
    check_foreign_reasoning_stays_out(app_for, token=TOKEN)

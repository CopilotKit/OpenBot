"""Every step's reasoning goes back to the model, on later steps of the turn and on the next turn.

Each step is a run of its own, as OpenBot carries a turn: the run ends at the step's call, the server
runs it and sends the whole thread back. See `shared/reasoning_contract.py` for the fakes (each
refuses what its real API refuses) and what is checked.
"""

import importlib
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from reasoning_contract import check_model_switch, check_reasoning_carry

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
@pytest.mark.parametrize("family", ["anthropic", "responses"])
def test_each_steps_reasoning_goes_back(app_for, family, warm):
    check_reasoning_carry(app_for, family, token=TOKEN, warm=warm)


def test_a_model_switch_sends_reasoning_only_within_its_provider(app_for):
    """Claude to GPT and back, GPT to GPT, Claude to Claude: each run answers, and reasoning goes
    back only to the provider that made the model that wrote it."""
    check_model_switch(app_for, token=TOKEN)

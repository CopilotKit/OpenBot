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


@pytest.fixture(autouse=True)
def _no_cached_clients():
    """Langroid keeps one model client per key for the life of the process, which a fresh one has
    not; the address the fake answers on is not part of that key."""
    from langroid.language_models import client_cache

    client_cache._client_cache.clear()
    yield
    client_cache._client_cache.clear()


@pytest.fixture
def app_for(monkeypatch):
    def app_for(environment):
        monkeypatch.delenv("OPENAI_API_BASE", raising=False)
        monkeypatch.delenv("ANTHROPIC_AUTH_TOKEN", raising=False)
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        for key, value in environment.items():
            monkeypatch.setenv(key, value)
        from src import main

        return importlib.reload(main).app

    return app_for


@pytest.mark.parametrize("warm", [True, False], ids=["same-process", "fresh-process"])
def test_a_tool_call_on_gemini_goes_back_signed(app_for, warm):
    state = check_gemini_handback(app_for, token=TOKEN, warm=warm)
    # The integration does not carry the signature between runs: Google's placeholder goes in
    # its place.
    assert state["returned"] == [GEMINI_SKIP_SIGNATURE], state

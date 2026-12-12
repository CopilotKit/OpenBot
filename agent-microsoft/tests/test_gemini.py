"""A Bot on a Gemini key answers, through Google's OpenAI-compatible endpoint.

A Gemini key saved in Settings, OpenBot Desktop's, and OpenBot's model gateway all reach Gemini at
Google's OpenAI-compatible address, which serves Chat Completions and answers the Responses API's
`/responses` with 404. This harness used to send every OpenAI-compatible model to `/responses`
(Agent Framework's `OpenAIChatClient` is the Responses API), so every Gemini model failed with
"An internal error has occurred while streaming events."

aimock replays Google's own answers, frame for frame, as captured from
`generativelanguage.googleapis.com/v1beta/openai/chat/completions` on 2026-12-10
(shared/fixtures/gemini-openai-compat): usage on the content chunk, a last chunk holding only the
thought signature with finish_reason "stop", and a tool call whole in one chunk. They are served on
Chat Completions alone, so a Responses API request finds no answer, as at Google.
"""

import importlib
import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from aimock import aimock
from gemini_signatures import GEMINI_SKIP_SIGNATURE
from harness_contract import (
    GEMINI_MODEL,
    LOOK_UP_ORDER,
    check_gemini_handback,
    gemini_environment,
    run_events,
    tool_call_run,
)

TOKEN = "contract-token"
CAPTURED = Path(__file__).resolve().parents[2] / "shared" / "fixtures" / "gemini-openai-compat"


@pytest.fixture
def app_for(monkeypatch):
    def app_for(environment):
        monkeypatch.delenv("OPENAI_API_BASE", raising=False)
        monkeypatch.delenv("COPILOTKIT_OPENAI_API", raising=False)
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        for key, value in environment.items():
            monkeypatch.setenv(key, value)
        from src import main

        return importlib.reload(main).app

    return app_for


def _captured(stream: str) -> list[dict]:
    """The frames of a stream Google sent, in order (its closing `[DONE]` is the wire's own)."""
    lines = (CAPTURED / stream).read_text().splitlines()
    return [json.loads(line[len("data: ") :]) for line in lines if line.startswith("data: {")]


def _run(app_for, stream: str, run: dict) -> tuple[list[dict], list[str]]:
    """`run` on a Gemini model whose every Chat Completions answer is the captured `stream`. Answers
    the run's events and the route of each request the model provider received."""
    # Passed through as Google sent it, on Chat Completions only: nothing answers another route.
    google = [{"match": {}, "response": {"raw": {"wire": "openai-chat", "events": _captured(stream)}}}]
    with aimock(google) as mock:
        with TestClient(app_for(gemini_environment(mock.url))) as client:
            response = client.post("/", json=run, headers={"x-openbot-agent-token": TOKEN})
        seen = [entry["path"].split("?")[0] for entry in mock.journal()]
    assert response.status_code == 200, response.text
    return run_events(response.text), seen


def test_a_gemini_model_answers(app_for):
    # The daily model check's own question, with its one probe tool.
    asked = {"id": "u1", "role": "user", "content": "Reply with the single word OK."}
    events, seen = _run(app_for, f"{GEMINI_MODEL}.text.stream.sse", tool_call_run("t", [asked]))

    assert seen == ["/api/model-provider/v1/chat/completions"]
    types = [e["type"] for e in events]
    assert "RUN_ERROR" not in types and "RUN_FINISHED" in types, events
    text ="".join(e.get("delta", "") for e in events if e["type"] == "TEXT_MESSAGE_CONTENT")
    assert text == "OK"


def test_a_gemini_tool_call_reaches_the_thread(app_for):
    asked = {"id": "u1", "role": "user", "content": "What is the status of order 42?"}
    events, seen = _run(app_for, f"{GEMINI_MODEL}.tool-call.stream.sse", tool_call_run("t", [asked]))

    assert seen == ["/api/model-provider/v1/chat/completions"]
    types = [e["type"] for e in events]
    assert "RUN_ERROR" not in types and "RUN_FINISHED" in types, events
    [started] = [e for e in events if e["type"] == "TOOL_CALL_START"]
    assert started["toolCallName"] == LOOK_UP_ORDER["name"]
    arguments = "".join(e["delta"] for e in events if e["type"] == "TOOL_CALL_ARGS")
    assert arguments == '{"order":"42"}'


@pytest.mark.parametrize("warm", [True, False], ids=["same-process", "fresh-process"])
def test_a_tool_call_on_gemini_goes_back_signed(app_for, warm):
    state = check_gemini_handback(app_for, token=TOKEN, warm=warm)
    # The integration does not carry the signature between runs: Google's placeholder goes in
    # its place.
    assert state["returned"] == [GEMINI_SKIP_SIGNATURE], state

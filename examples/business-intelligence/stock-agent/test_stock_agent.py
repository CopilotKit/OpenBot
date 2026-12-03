"""
What reaches the model when OpenBot runs the stock agent, through the real AG-UI endpoint.

The model is a recording fake (Pydantic AI's FunctionModel), so this runs without keys or network;
everything else is the real app: Starlette, the AG-UI adapter, the recorder.
"""

import json

import pytest
from pydantic_ai.messages import ModelRequest, SystemPromptPart, UserPromptPart
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel
from pydantic_ai.ui.ag_ui import AGUIAdapter
from starlette.applications import Starlette
from starlette.routing import Route
from starlette.testclient import TestClient

import app
import synthetic

OPERATIONS = [
    {"version": "1.0", "createSurface": {"surfaceId": "s1", "catalogId": "openbot/ui@1"}},
    {
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "s1",
            "components": [{"id": "root", "component": "Text", "text": "Bookings"}],
        },
    },
]


class Seen:
    """What the fake model was given on its (single) request."""

    def __init__(self) -> None:
        self.system_prompts: list[str] = []
        self.user_prompts: list[str] = []
        self.instructions: str | None = None
        self.tools: list[str] = []

    def model(self) -> FunctionModel:
        async def stream(messages, info: AgentInfo):
            for message in messages:
                if isinstance(message, ModelRequest):
                    for part in message.parts:
                        if isinstance(part, SystemPromptPart):
                            self.system_prompts.append(part.content)
                        elif isinstance(part, UserPromptPart):
                            self.user_prompts.append(str(part.content))
            self.instructions = info.instructions
            self.tools = [tool.name for tool in info.function_tools]
            args = json.dumps({"target": "chat", "operations": OPERATIONS})
            yield {0: DeltaToolCall(name="render_ui", json_args=args, tool_call_id="call-1")}

        return FunctionModel(stream_function=stream)


def sse_events(text: str) -> list[dict]:
    return [json.loads(line[5:].strip()) for line in text.splitlines() if line.startswith("data:")]


def post(asgi_app, run_input: dict) -> list[dict]:
    with TestClient(asgi_app) as client:
        response = client.post(
            "/ag-ui", json=run_input, headers={"accept": "text/event-stream"}
        )
    assert response.status_code == 200, response.text
    return sse_events(response.text)


@pytest.fixture
def runs_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "RUNS_DIR", tmp_path / "runs")
    monkeypatch.delenv("REQUIRE_KEY", raising=False)
    return tmp_path / "runs"


def test_the_model_gets_the_role_the_guide_and_the_tools_and_can_draw(runs_dir):
    seen = Seen()
    run_input = synthetic.first_run()

    with app.agent.override(model=seen.model()):
        events = post(app.app, run_input)

    # The Bot's role, sent as a system message, reaches the model.
    assert seen.system_prompts == [synthetic.ROLE]
    assert seen.user_prompts == [synthetic.QUESTION]
    # The agent's own instruction stays, and the generative UI guide from `context` follows it.
    assert seen.instructions.startswith("You are a helpful assistant.")
    assert f"## {synthetic.GUIDE_DESCRIPTION}" in seen.instructions
    assert "Chart: { chartType" in seen.instructions
    # The run's tools are the model's tools.
    assert sorted(seen.tools) == ["execute_query", "render_ui"]

    # The render_ui call streams back to the client as an AG-UI tool call, with its operations intact.
    starts = [e for e in events if e["type"] == "TOOL_CALL_START"]
    assert [e["toolCallName"] for e in starts] == ["render_ui"]
    args = "".join(e["delta"] for e in events if e["type"] == "TOOL_CALL_ARGS")
    assert json.loads(args)["operations"] == OPERATIONS
    assert events[-1]["type"] == "RUN_FINISHED"

    # The run input was recorded, body only, before the agent ran.
    recorded = list(runs_dir.glob(f"*-{run_input['runId']}.json"))
    assert len(recorded) == 1
    assert json.loads(recorded[0].read_text()) == run_input


def test_the_adapter_as_shipped_drops_the_role_and_the_guide(runs_dir):
    """Pins the finding the two generic lines in app.py exist for: dispatch_request with its defaults."""
    seen = Seen()

    async def stock_endpoint(request):
        return await AGUIAdapter.dispatch_request(request, agent=app.agent)

    bare = Starlette(routes=[Route("/ag-ui", stock_endpoint, methods=["POST"])])
    with app.agent.override(model=seen.model()), pytest.warns(UserWarning):
        post(bare, synthetic.first_run())

    assert seen.system_prompts == []  # stripped: manage_system_prompt defaults to 'server'
    assert seen.instructions == "You are a helpful assistant."  # `context` is never read
    assert sorted(seen.tools) == ["execute_query", "render_ui"]  # tools do arrive


def test_a_wrong_key_is_refused(runs_dir, monkeypatch):
    monkeypatch.setenv("REQUIRE_KEY", "Bearer right")
    with TestClient(app.app) as client:
        response = client.post("/ag-ui", json=synthetic.first_run(), headers={"authorization": "Bearer wrong"})
    assert response.status_code == 401
    assert not runs_dir.exists()

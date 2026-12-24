"""A long job run through this Bot's real AG-UI endpoint, the way OpenBot's server runs it.

Each step is a run of its own: the run hands back the model's tool call, the server answers it, and
the whole thread goes back on the next run. The model is `scripted_provider` from
`shared/progress_reminder_contract.py`, real LiteLLM in between, so what is checked is what a
provider would receive.

The contract's own driver rebuilds the thread from TOOL_CALL_START events. LlamaIndex's router
streams TOOL_CALL_CHUNK events, which a client expands, and a MESSAGES_SNAPSHOT of the whole thread
after every step, so the thread is read from the snapshot here, as OpenBot's client reads it.
"""

import importlib
import sys
from pathlib import Path

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from harness_contract import run_events  # noqa: E402
from progress_reminder_contract import QUESTION, TOOL, result_of, scripted_provider  # noqa: E402

TOKEN = "job-token"


def _drive(client: TestClient, runs: int = 64) -> tuple[list[str], list[dict]]:
    """Runs the job to its answer. Returns each run's SSE body and the thread the person sees."""
    messages: list[dict] = [
        {"id": "standing-role:job-bot", "role": "system", "content": "You are Ledger Bot."},
        {"id": "u1", "role": "user", "content": QUESTION},
    ]
    streamed: list[str] = []
    for run in range(runs):
        response = client.post(
            "/run",
            headers={"x-openbot-agent-token": TOKEN},
            json={
                "threadId": "job-thread",
                "runId": f"job-run-{run}",
                "state": {},
                "messages": messages,
                "tools": [TOOL],
                "context": [],
                "forwardedProps": {},
            },
        )
        assert response.status_code == 200, response.text
        streamed.append(response.text)
        events = run_events(response.text)
        types = [event["type"] for event in events]
        assert "RUN_FINISHED" in types and "RUN_ERROR" not in types, response.text
        snapshots = [event["messages"] for event in events if event["type"] == "MESSAGES_SNAPSHOT"]
        assert snapshots, response.text
        thread = snapshots[-1]
        answered = {message.get("toolCallId") for message in thread if message["role"] == "tool"}
        pending = [
            call
            for message in thread
            if message["role"] == "assistant"
            for call in message.get("toolCalls") or []
            if call["id"] not in answered
        ]
        if not pending:
            return streamed, thread
        messages = [
            *thread,
            *(
                {
                    "id": f"result-{call['id']}",
                    "role": "tool",
                    "toolCallId": call["id"],
                    "content": result_of(int(call["id"].split("_")[-1])),
                }
                for call in pending
            ),
        ]
    raise AssertionError(f"the job did not end in {runs} runs")


def run_job(monkeypatch, environment, model: str, steps: int, lines: set[int] | None = None):
    """A `steps`-step job on `model`. Returns every request the provider got, each run's stream,
    and the thread the person sees at the end."""
    with scripted_provider(steps, lines) as (base, bodies):
        monkeypatch.delenv("OPENAI_API_BASE", raising=False)
        monkeypatch.delenv("ANTHROPIC_AUTH_TOKEN", raising=False)
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        for key, value in environment(base, model).items():
            monkeypatch.setenv(key, value)
        from src import main

        # The model is built when the app is, from the environment just set.
        client = TestClient(importlib.reload(main).app)
        streamed, thread = _drive(client)
    assert len(bodies) == steps + 1, "every step and the answer"
    return bodies, streamed, thread

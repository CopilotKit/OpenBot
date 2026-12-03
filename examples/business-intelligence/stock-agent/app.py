"""
A stock Pydantic AI agent, served over AG-UI.

Its only instruction is "You are a helpful assistant." It knows nothing about the app that calls it:
no tools of its own, no prompt about data, charts or UI. Everything else it does comes from the AG-UI
run input, the same way it would for any AG-UI client:

- ``tools``: Pydantic AI's AG-UI adapter exposes them to the model as external tools. A call streams
  back to the client and the run ends; the client runs the tool and starts the next run with the result.
- system messages in ``messages``: the client's instructions for the run.
- ``context``: named pieces of ambient information for the run.

Two lines below are generic AG-UI handling, not knowledge of any particular client (see README):
``manage_system_prompt="client"`` keeps the client's system messages, which the adapter strips by
default, and ``context_instructions`` hands the run's ``context`` entries to the model, which the
adapter does not read at all.

Each run's input is also written to ``runs/`` before the agent sees it, as a record of exactly what
the client offered.
"""

import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

from pydantic_ai import Agent
from pydantic_ai.ui.ag_ui import AGUIAdapter
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

RUNS_DIR = Path(os.environ.get("RUNS_DIR", Path(__file__).parent / "runs"))


def default_model() -> str:
    if model := os.environ.get("BOT_MODEL"):
        return model
    if os.environ.get("ANTHROPIC_API_KEY"):
        return "anthropic:claude-opus-5-5"
    return "openai:gpt-5.5"


MODEL = default_model()

# defer_model_check: a missing API key fails the first run, not the import (so the tests run keyless).
agent = Agent(MODEL, instructions="You are a helpful assistant.", defer_model_check=True)


def record_run(body: bytes) -> Path | None:
    """Write the run input (the request body only, never its headers) to runs/<timestamp>-<runId>.json."""
    try:
        payload = json.loads(body)
    except ValueError:
        return None
    run_id = str(payload.get("runId") or payload.get("run_id") or "no-run-id")
    safe_run_id = re.sub(r"[^A-Za-z0-9_.-]", "_", run_id)[:80]
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
    RUNS_DIR.mkdir(parents=True, exist_ok=True)
    path = RUNS_DIR / f"{stamp}-{safe_run_id}.json"
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n")
    return path


def context_instructions(body: bytes) -> str | None:
    """The run's AG-UI ``context`` entries as instructions, each labelled by its description.

    Generic AG-UI: ``RunAgentInput.context`` is a list of ``{description, value}`` the client gives the
    agent for this run. Pydantic AI's adapter never reads it, so without this the model never sees it.
    """
    run_input = AGUIAdapter.build_run_input(body)
    entries = [entry for entry in run_input.context or [] if entry.value]
    if not entries:
        return None
    sections = [f"## {entry.description}\n\n{entry.value}" for entry in entries]
    return "Context provided by the client for this run:\n\n" + "\n\n".join(sections)


async def ag_ui(request: Request) -> Response:
    """One POST carrying a ``RunAgentInput``; a stream of AG-UI events back.

    Guarded by ``REQUIRE_KEY`` when it is set: the run is refused unless the ``authorization`` header
    matches. Worth setting whenever the endpoint is reachable from the internet (a tunnel, say).
    """
    required_key = os.environ.get("REQUIRE_KEY")
    if required_key and request.headers.get("authorization") != required_key:
        return JSONResponse({"error": "Unauthorized"}, status_code=401)

    # Starlette caches the body, so the adapter reads the same bytes again below.
    body = await request.body()
    recorded = record_run(body)
    if recorded:
        print(f"recorded run input: {recorded}")

    try:
        instructions = context_instructions(body)
    except ValueError:
        instructions = None  # Invalid input: let the adapter answer it with its own 422.

    return await AGUIAdapter.dispatch_request(
        request,
        agent=agent,
        instructions=instructions,
        manage_system_prompt="client",
    )


async def health(_: Request) -> Response:
    return JSONResponse({"status": "ok", "framework": "pydantic-ai", "model": MODEL})


app = Starlette(
    routes=[
        Route("/health", health),
        Route("/ag-ui", ag_ui, methods=["POST"]),
    ],
)


if __name__ == "__main__":
    import argparse

    import uvicorn

    parser = argparse.ArgumentParser(description="A stock Pydantic AI agent served over AG-UI.")
    # --port wins over $PORT, so an env file that sets PORT for something else can still be loaded.
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "4610")))
    port = parser.parse_args().port
    print(f"stock agent listening on http://127.0.0.1:{port}/ag-ui (model {MODEL})")
    uvicorn.run(app, host="127.0.0.1", port=port)

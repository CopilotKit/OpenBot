"""
A stock Pydantic AI agent, served over AG-UI, that knows nothing about OpenBot.

Its only instruction is "You are a helpful assistant." It has no tools and no prompt of its own about
data, charts or OpenBot. Everything else comes from each AG-UI run, as from any AG-UI client: the tools
in ``tools`` (Pydantic AI exposes them to the model as external tools; a call ends the run and the
client sends the result in the next one) and the client's system messages.

The one setting is the one docs/agent-frameworks.md gives for Pydantic AI: ``manage_system_prompt=
"client"``, so the client's system messages reach the model (the adapter drops them by default).
Pydantic AI does not put the run's ``context`` in front of the model, by design
(https://pydantic.dev/docs/ai/integrations/ui/ag-ui/), and this agent leaves that as it ships.
"""

import argparse
import os

from pydantic_ai import Agent
from pydantic_ai.ui.ag_ui import AGUIAdapter
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

# "anthropic:<model>" or "openai:<model>". Pydantic AI reads the key (and a base URL, for a fake model)
# from ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL or OPENAI_API_KEY / OPENAI_BASE_URL.
MODEL = os.environ.get("BOT_MODEL", "openai:gpt-5.5")

agent = Agent(MODEL, instructions="You are a helpful assistant.", defer_model_check=True)


async def ag_ui(request: Request) -> Response:
    return await AGUIAdapter.dispatch_request(
        request,
        agent=agent,
        # The client sends its instructions as system messages. Let them through to the model
        # (Pydantic AI strips them by default).
        manage_system_prompt="client",
    )


async def health(_: Request) -> Response:
    return JSONResponse({"status": "ok", "model": MODEL})


app = Starlette(
    routes=[
        Route("/health", health),
        Route("/ag-ui", ag_ui, methods=["POST"]),
    ],
)


if __name__ == "__main__":
    import uvicorn

    parser = argparse.ArgumentParser(description="A stock Pydantic AI agent served over AG-UI.")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "4610")))
    uvicorn.run(app, host="127.0.0.1", port=parser.parse_args().port, log_level="warning")

"""Pydantic AI as a Bot.

AG-UI is built into Pydantic AI itself, as the `ag-ui` extra on `pydantic-ai-slim`, so the agent
carries its own ASGI app and there is nothing to bridge.
"""

import hmac
import os
import sys
from pathlib import Path

# The spec file every language in the box reads: one level above this Bot in the repository, and
# one level above /app/src in the image the Dockerfile builds.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
import gemini_signatures
from model_providers import bot_settings, openai_api
from run_model_key import RunModelKey

# A tool call the server ran goes back to Gemini 3 with a thought signature, or Gemini refuses the
# run that brings its result. Pydantic AI's AG-UI adapter drops a call's `provider_details`, where
# the real one rides, between runs. See gemini_signatures.py.
gemini_signatures.install()

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic_ai import Agent
from pydantic_ai.ui.ag_ui import AGUIAdapter

from src.reminders import ProgressReminder

TOKEN_HEADER = "x-openbot-agent-token"


def _model_id() -> str:
    """`provider:model`, which is the form Pydantic AI names a model in.

    A colon in `BOT_MODEL` names the provider only when it follows the provider's own name. Any
    other colon is part of the model's name: Ollama tags every model with one, as in `llama3.1:8b`,
    and Pydantic AI read the part before it as a provider, refused an unknown one and started no Bot.

    For OpenAI and every OpenAI-compatible endpoint, THE MODEL DECIDES WHICH API, by the rule every
    Bot in the box and the server share (`openai_api` in model_providers.py). Pydantic AI reads
    `openai:` as the Responses API, which many compatible endpoints do not serve: Google's answers
    404 with an empty body, so a Gemini key saved in Settings failed every run. A model that takes
    Chat Completions is named `openai-chat:`, one that needs Responses `openai-responses:`.
    """
    settings = bot_settings("agent-pydantic-ai")
    provider = settings.provider
    model = settings.model
    if model.startswith(f"{provider}:"):
        model = model[len(provider) + 1 :]
    if provider == "openai":
        api = openai_api(model)
        return f"openai-{api}:{model}"
    return f"{provider}:{model}"


def _drop_blank_base_urls() -> None:
    """Compose exports missing overrides as ""; the SDKs only default an absent URL.

    The model screen writes the endpoint it did not need as empty: `OPENAI_BASE_URL` for a plain
    OpenAI key, `ANTHROPIC_BASE_URL` for an Anthropic key. Pydantic AI builds each provider's client
    from the environment, so the empty value reached the SDK as the address and every run failed to
    connect. Taking it out lets the SDK use its own endpoint; a real one is left as it is. The same
    rule as `_normalize_openai_base_url` in `agent-langgraph-agui`.
    """
    for name in ("OPENAI_BASE_URL", "ANTHROPIC_BASE_URL"):
        value = os.environ.get(name)
        if value is None:
            continue
        if value.strip():
            os.environ[name] = value.strip()
        else:
            os.environ.pop(name, None)


_drop_blank_base_urls()
# A word now and then on a long job: see reminders.py.
#
# `framing_announcement="always"`: what a `<system>` block means is said at the head of the system
# prompt on every request from the first, so the system prompt never changes. A model with no system
# role mid-conversation (Claude Haiku and Sonnet 5.5, as Pydantic AI measures them) gets the reminder
# as a `<system verified>` block, and by default ("when_needed") the explanation joined the system
# prompt at the first reminder. Claude 5.5 binds each thinking block to everything before it, so it
# refused that request and every later one, "The block is bound to a different conversation" (found
# live through OpenBot's server on Claude Haiku 5.5, 12 Dec 2026). Pydantic AI's own advice for an
# AG-UI app (ModelSettings.framing_announcement, pydantic-ai-slim 2.78.0): "use 'always'".
agent = Agent(
    _model_id(),
    capabilities=[ProgressReminder()],
    model_settings={"framing_announcement": "always"},
)
app = FastAPI()
# Each run's model calls carry its own gateway token, in its organization. See run_model_key.py.
app.add_middleware(RunModelKey)


@app.middleware("http")
async def refuse_without_the_server_token(request: Request, call_next):
    if request.url.path != "/health":
        expected = (os.environ.get("MANAGED_AGENT_TOKEN") or "").strip()
        offered = (request.headers.get(TOKEN_HEADER) or "").strip()
        if not expected or not hmac.compare_digest(offered.encode("utf-8"), expected.encode("utf-8")):
            return JSONResponse({"error": "unauthorised"}, status_code=401)
    return await call_next(request)


@app.get("/health")
async def health():
    return {"ok": True, "harness": "pydantic-ai"}


@app.post("/")
async def run(request: Request):
    """One route, because a Bot is one endpoint.

    Pydantic AI hands back the whole streaming response, so this route holds no protocol logic of
    its own: it passes the request and the agent and returns what comes back.
    """
    # This authenticated client is OpenBot's server, which owns the standing
    # role and verified learned catalog. Preserve its per-invocation prompt.
    return await AGUIAdapter.dispatch_request(
        request, agent=agent, manage_system_prompt="client"
    )

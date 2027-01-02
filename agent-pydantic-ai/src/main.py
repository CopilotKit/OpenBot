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
import reasoning_carry
import reasoning_wire
from model_providers import bot_settings, openai_api
from run_model_key import RunModelKey

# A tool call the server ran goes back to Gemini 3 with a thought signature, or Gemini refuses the
# run that brings its result. Pydantic AI's AG-UI adapter drops a call's `provider_details`, where
# the real one rides, between runs. See gemini_signatures.py.
gemini_signatures.install()

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from dataclasses import replace

from pydantic_ai import Agent
from pydantic_ai.capabilities import ProcessHistory
from pydantic_ai.messages import ModelMessage, ModelResponse, ThinkingPart
from pydantic_ai.ui.ag_ui import AGUIAdapter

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


def _model_settings() -> dict:
    """What every model call is asked with, so each step's reasoning goes back to the model.

    PYDANTIC AI CARRIES THE REASONING ITSELF. Its AG-UI adapter sends each step's `ThinkingPart` as
    a reasoning message with the part's signature, id and provider details as its `encryptedValue`
    (`pydantic_ai/ui/ag_ui/_thinking_0_11.py`); the caller stores and returns the reasoning message
    and its `encryptedValue`, as AG-UI requires, and the adapter reads it back into the part, which
    the model is sent as its provider takes it: Claude's signed thinking first in the step's
    message, a Responses reasoning item with its `encrypted_content` (asked for by Pydantic AI on
    every model that gives it) before the step's calls. Only to the provider that wrote it.

    STATELESS ON THE RESPONSES API, where the provider table's route says so (`store: false`,
    shared/model-call-policy.json): nothing is kept at OpenAI, and each reasoning item goes back
    with its encrypted content, as Codex runs
    (https://openai.com/index/unrolling-the-codex-agent-loop/).
    """
    settings = bot_settings("agent-pydantic-ai")
    route = reasoning_carry.bot_route(settings.provider, settings.model)
    if settings.provider == "openai" and reasoning_carry.responses_stateless(route):
        return {"openai_store": False}
    return {}


def _binds_thinking() -> bool:
    """Whether this Bot's Claude calls ask for a thinking block whose prefix changed to be dropped,
    never refused (shared/reasoning_carry.py)."""
    settings = bot_settings("agent-pydantic-ai")
    if settings.provider != "anthropic":
        return False
    route = reasoning_carry.bot_route(settings.provider, settings.model)
    return reasoning_carry.binds_thinking(route, settings.model)


# Pydantic AI's provider names, by the provider that made the model (`reasoning_carry.maker_of`).
_PART_MAKERS = {
    "anthropic": "anthropic",
    "openai": "openai",
    "google": "google",
    "google-gla": "google",
    "google-vertex": "google",
    "gemini": "google",
    "xai": "xai",
    "grok": "xai",
}


def _own_providers_thinking(messages: list[ModelMessage]) -> list[ModelMessage]:
    """Every earlier step's thinking, less any another provider's model wrote.

    Pydantic AI sends a ThinkingPart back on the provider's own channel to the same provider, and
    as words in thinking tags to any other (https://pydantic.dev/docs/ai/advanced-features/thinking/).
    When a thread's Bot changes model, reasoning goes back only within the provider that made the
    model that wrote it (`reasoning_carry.carried`): never across providers, not even as words,
    and within one the provider drops what the new model cannot read. A part whose provider is not
    known is not sent either.
    """
    settings = bot_settings("agent-pydantic-ai")
    maker = reasoning_carry.maker_of(settings.model) or _PART_MAKERS.get(settings.provider)
    kept_messages: list[ModelMessage] = []
    for message in messages:
        if isinstance(message, ModelResponse):
            parts = [
                part
                for part in message.parts
                if not isinstance(part, ThinkingPart)
                or (maker is not None and _PART_MAKERS.get(part.provider_name or "") == maker)
            ]
            if len(parts) != len(message.parts):
                message = replace(message, parts=parts)
        kept_messages.append(message)
    return kept_messages


_drop_blank_base_urls()
# Claude models with preserved thinking check each block sent back against what came before it.
reasoning_carry.install_thinking_binding(_binds_thinking)
# Another provider's thinking stays out (`_own_providers_thinking`). Progress reminders on a long job
# come from OpenBot's server, in the person's turn, like any AG-UI Bot's.
#
# `framing_announcement="always"`: what a `<system>` block means is said at the head of the system
# prompt on every request from the first, so the system prompt never changes. A model with no system
# role mid-conversation (Claude Haiku and Sonnet 5.5, as Pydantic AI measures them) gets a system
# message from mid-thread as a `<system verified>` block, and by default ("when_needed") the
# explanation joined the system prompt at the first one. Claude 5.5 binds each thinking block to
# everything before it, so it refused that request and every later one, "The block is bound to a
# different conversation" (found live through OpenBot's server on Claude Haiku 5.5, 12 Dec 2026).
# Pydantic AI's own advice for an AG-UI app (ModelSettings.framing_announcement, pydantic-ai-slim
# 2.78.0): "use 'always'".
agent = Agent(
    _model_id(),
    capabilities=[ProcessHistory(_own_providers_thinking)],
    model_settings={**_model_settings(), "framing_announcement": "always"},
)
app = FastAPI()
# Each run's model calls carry its own gateway token, in its organization. See run_model_key.py.
app.add_middleware(RunModelKey)
# A line GPT marks as about its work is a progress line, never the Bot's words: Pydantic AI keeps the
# mark but its AG-UI adapter says every text part as words. Its reasoning it carries itself (above).
# See reasoning_wire.py.
reasoning_wire.setup("agent-pydantic-ai", carry_reasoning=False)
app.add_middleware(reasoning_wire.ReasoningCarry)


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

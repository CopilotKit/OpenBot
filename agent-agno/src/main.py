"""Agno as a Bot.

The AG-UI support is an extra in Agno's own package rather than a separate bridge, so `agno[agui]`
is the whole dependency and `AGUIApp` is the whole integration. Nothing of the protocol is written
here, which is the rule.
"""

import dataclasses
import hmac
import os
import sys
from dataclasses import dataclass
from pathlib import Path

# The spec file every language in the box reads: one level above this Bot in the repository, and
# one level above /app/src in the image the Dockerfile builds.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from model_call_policy import SAMPLING_PARAMS, sampling_to_drop
from model_providers import bot_settings, litellm_model_id, openai_api
from run_model_key import RunModelKey
import reasoning_wire

# Each step's reasoning back to the model on every later step and turn: Claude's signed thinking
# and the Responses API's encrypted items. Agno's LiteLLM model keeps only the reasoning's words.
# See reasoning_wire.py.
reasoning_wire.setup("agent-agno")

from agno.agent import Agent
from agno.models.litellm import LiteLLM
from agno.os import AgentOS
from agno.os.interfaces.agui import AGUI
from fastapi import Request
from fastapi.responses import JSONResponse

from .conversation import PausedRunsDb, add_run_context
from .conversation import install as answer_from_the_whole_thread
from .said_once import install as say_each_line_once
from .sent import as_sent

TOKEN_HEADER = "x-openbot-agent-token"
# Agno-internal metadata serialized into every `Function.to_dict()` (`agno.tools.function.SERIALIZED_FIELDS`).
# Agno's `OpenAIChat` strips these only for a fixed allowlist of providers, and `LiteLLM` never
# strips them at all. Strict OpenAI-compatible endpoints (including Google's Gemini endpoint)
# reject any unknown key under `tools[i].function` with HTTP 400.
_AGNO_INTERNAL_TOOL_KEYS = ("requires_confirmation", "external_execution", "approval_type")


@dataclass
class _CleanToolsLiteLLM(LiteLLM):
    """LiteLLM model that strips Agno-internal metadata from outgoing tool schemas, sends each step
    with only the words the model said, and reminds the model to say a line after five silent tool
    steps in a row (`sent.py`). Both are only in the messages each call sends; Agno's own run
    messages never hold them."""

    def _format_messages(self, messages, compress_tool_results=False):
        return as_sent(super()._format_messages(messages, compress_tool_results), self.id)

    def _format_tools(self, tools):
        formatted = super()._format_tools(tools)
        for tool in formatted:
            fn = tool.get("function") if isinstance(tool, dict) else None
            if isinstance(fn, dict):
                for key in _AGNO_INTERNAL_TOOL_KEYS:
                    fn.pop(key, None)
        return formatted


def _model_id() -> str:
    """`provider/model`, which is how litellm addresses one and how OpenBot stores the choice.

    The model half is whatever the endpoint publishes, slashes included. litellm takes the first
    path component as the provider and sends the rest as the model name, so a name that already
    contains a slash still needs the chosen provider in front: `qwen/qwen3-8b` on an
    OpenAI-compatible endpoint is `openai/qwen/qwen3-8b`, and `openai/gpt-5.6-terra` is
    `openai/openai/gpt-5.6-terra`. Treating a slash as "already a provider" dropped the prefix,
    and litellm then either routed to a provider nobody configured (`LLM Provider NOT provided`)
    or sent only the second half to the endpoint.

    THE MODEL DECIDES WHICH OPENAI API, by the rule every Bot in the box shares (`openai_api` in
    model_providers.py): a model that needs the Responses API is named `openai/responses/<model>`,
    LiteLLM's own way to send a chat call there
    (https://docs.litellm.ai/docs/providers/openai/responses_api, "Chat Completions Bridge"). Otherwise
    LiteLLM sends `gpt-6.1-sol` to Chat Completions, which hands no reasoning back at all.
    """
    settings = bot_settings("agent-agno")
    provider = settings.provider
    model = settings.model
    if provider == "openai" and openai_api(model) == "responses":
        return litellm_model_id(provider, f"responses/{model}")
    return litellm_model_id(provider, model)


# The `anthropic-version` LiteLLM sends a Messages call under (litellm/llms/anthropic/common_utils.py),
# which decides, with the model, what sampling a Claude model takes. A test reads it off the wire.
LITELLM_ANTHROPIC_VERSION = "2023-06-01"


def _sampling(model_id: str) -> dict:
    """The sampling settings Agno would send that this model refuses, set to None so Agno leaves
    them out.

    Agno sends `temperature=0.7` and `top_p=1.0` on every request. Claude 4.7 and later refuse all
    three sampling settings with a 400, and Claude 4.1 to 4.6 refuse `temperature` with `top_p`. The
    rule is the shared model-call table's (`sampling_to_drop`), by version, so a Claude model
    released after this Bot's LiteLLM was locked is covered too: LiteLLM 1.105.7's own list didn't
    know Claude Mythos 5.2, and sent it the temperature Anthropic refuses. Where both are refused
    together, `top_p` goes and the temperature this Bot has always run at stays. Every other model
    is sent what it was sent before.
    """
    defaults = {field.name: field.default for field in dataclasses.fields(LiteLLM)}
    sent = {param: defaults.get(param) for param in SAMPLING_PARAMS}
    return {
        param: None
        for param in sampling_to_drop(model_id, sent, LITELLM_ANTHROPIC_VERSION)
    }


# Before the app is built: Agno's AG-UI router would otherwise send the model only the newest line.
answer_from_the_whole_thread(_model_id())
# And a line said alongside a tool call streams once, not again with the paused call.
say_each_line_once()

agent = Agent(
    # In memory, because a Bot's history lives in OpenBot's database and not in the harness. Two
    # places remembering the same conversation is how they come to disagree. The server sends all
    # of it on every run, and `conversation.py` is what hands it to the model. The store holds only
    # a run that is waiting for a client tool's result, which is what the router resumes from.
    db=PausedRunsDb(),
    pre_hooks=[add_run_context],
    # `drop_params`, because Agno sends a temperature and a `top_p` on every request and LiteLLM
    # refuses both for a reasoning model, the default `gpt-5.5` among them: every run on an OpenAI
    # key failed before it reached OpenAI. A parameter a model does not take is dropped instead,
    # for this one client, as the LlamaIndex Bot does.
    model=_CleanToolsLiteLLM(
        id=_model_id(), request_params={"drop_params": True}, **_sampling(_model_id())
    ),
    # No role, goal or backstory invented on somebody's behalf. A Bot answers the question it is
    # asked, and anybody who wants a persona sets one in OpenBot where the rest of them live.
    instructions="Answer the question you are asked, briefly and correctly.",
)

app = AgentOS(agents=[agent], interfaces=[AGUI(agent=agent)]).get_app()
# Each run's model calls carry its own gateway token, in its organization. See run_model_key.py.
app.add_middleware(RunModelKey)
# And each step's reasoning, read from the thread and written to it. See reasoning_wire.py.
app.add_middleware(reasoning_wire.ReasoningCarry)


@app.middleware("http")
async def refuse_without_the_server_token(request: Request, call_next):
    """Everything but `/health` carries the server's token.

    `/health` is exempt because Compose polls it before any token exists, and a healthcheck that
    authenticates is a container that never reports healthy.
    """
    if request.url.path != "/health":
        expected = (os.environ.get("MANAGED_AGENT_TOKEN") or "").strip()
        offered = (request.headers.get(TOKEN_HEADER) or "").strip()
        # Unset means unconfigured, not open.
        if not expected or not hmac.compare_digest(offered.encode("utf-8"), expected.encode("utf-8")):
            return JSONResponse({"error": "unauthorised"}, status_code=401)
    return await call_next(request)


@app.get("/health")
async def health():
    return {"ok": True, "harness": "agno"}

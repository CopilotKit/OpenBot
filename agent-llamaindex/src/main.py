"""LlamaIndex as a Bot.

The AG-UI support is LlamaIndex's own package, `llama-index-protocols-ag-ui`, and it hands back a
FastAPI router. Mount it, and change only what its model is sent on each call (`sent.py`).
"""

import hmac
import os
import sys
from pathlib import Path

# The spec file every language in the box reads: one level above this Bot in the repository, and
# one level above /app/src in the image the Dockerfile builds.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from model_providers import bot_settings, litellm_model_id
from run_model_key import RunModelKey

import litellm
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from llama_index.llms.litellm import LiteLLM
from llama_index.protocols.ag_ui.router import get_ag_ui_workflow_router

from .sent import as_sent

TOKEN_HEADER = "x-openbot-agent-token"


class _BotLiteLLM(LiteLLM):
    """LiteLLM, sending the thread with earlier steps as real tool calls and results, and a
    reminder to say a line on a long job (`sent.py`). The AG-UI workflow's own messages are left
    as they were: only what each call sends changes."""

    def _prepare_chat_with_tools(self, tools, user_msg=None, chat_history=None, **kwargs):
        prepared = super()._prepare_chat_with_tools(
            tools, user_msg=user_msg, chat_history=list(chat_history or []), **kwargs
        )
        prepared["messages"] = as_sent(prepared["messages"], self.model)
        return prepared


def _model_id() -> str:
    """`provider/model`, which is how litellm addresses one.

    The model half is whatever the endpoint publishes, slashes included. litellm takes the first
    path component as the provider and sends the rest as the model name, so a name that already
    contains a slash still needs the chosen provider in front: `qwen/qwen3-8b` on an
    OpenAI-compatible endpoint is `openai/qwen/qwen3-8b`, and `openai/gpt-5.6-terra` is
    `openai/openai/gpt-5.6-terra`. Treating a slash as "already a provider" dropped the prefix,
    and litellm then either routed to a provider nobody configured (`LLM Provider NOT provided`)
    or sent only the second half to the endpoint.
    """
    settings = bot_settings("agent-llamaindex")
    provider = settings.provider
    model = settings.model
    return litellm_model_id(provider, model)


def _llm() -> _BotLiteLLM:
    model = _model_id()
    if not litellm.supports_function_calling(model):
        litellm.register_model(
            {
                model: {
                    "litellm_provider": model.split("/", 1)[0],
                    "mode": "chat",
                    "supports_function_calling": True,
                }
            }
        )
    return _BotLiteLLM(model=model, additional_kwargs={"drop_params": True})


app = FastAPI()
# Each run's model calls carry its own gateway token, in its organization. See run_model_key.py.
app.add_middleware(RunModelKey)


@app.middleware("http")
async def refuse_without_the_server_token(request: Request, call_next):
    """Everything but `/health`, which Compose polls before any token exists."""
    if request.url.path != "/health":
        expected = (os.environ.get("MANAGED_AGENT_TOKEN") or "").strip()
        offered = (request.headers.get(TOKEN_HEADER) or "").strip()
        if not expected or not hmac.compare_digest(offered.encode("utf-8"), expected.encode("utf-8")):
            return JSONResponse({"error": "unauthorised"}, status_code=401)
    return await call_next(request)


@app.get("/health")
async def health():
    return {"ok": True, "harness": "llamaindex"}


app.include_router(get_ag_ui_workflow_router(llm=_llm()))

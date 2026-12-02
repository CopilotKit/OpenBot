"""CrewAI as a Bot.

The third harness in the box, and the first built the way every one after it will be: the AG-UI
integration that CrewAI's own ecosystem publishes, mounted on FastAPI, with nothing of the protocol
written here: we do not write adapters. This one imports `ag_ui_crewai` and stops.

The contract with the rest of OpenBot is the same one the other Bots meet, and it is small:
serve AG-UI on a port, answer `/health`, and refuse anybody who does not carry the server's token.
"""

import hmac
import os
import sys
from collections.abc import Mapping
from copy import deepcopy
from pathlib import Path
from typing import Any

# The spec file every language in the box reads: one level above this Bot in the repository, and
# one level above /app/src in the image the Dockerfile builds.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from empty_turns import without_empty_turns
from progress_reminder import with_litellm_reminders
from model_providers import bot_settings, litellm_model_id
from run_model_key import RunModelKey
import gemini_signatures

# A call the thread brings back with no thought signature goes to Gemini 3 with Google's
# placeholder. One it brings back with its signature goes with that (`_sealed`).
gemini_signatures.install()

import ag_ui_crewai.endpoint as crewai_endpoint
from ag_ui.core import Message, Tool
from ag_ui_crewai import add_crewai_flow_fastapi_endpoint
from crewai.flow.flow import Flow, listen, start
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from litellm import acompletion

# The one header OpenBot's server sends when it calls a managed Bot. Same name the TypeScript Bots
# check, because a Bot is a Bot whatever it is written in.
TOKEN_HEADER = "x-openbot-agent-token"


def _expected_token() -> str:
    return (os.environ.get("MANAGED_AGENT_TOKEN") or "").strip()


def _model() -> str:
    """The provider and model OpenBot chose, in the form litellm wants.

    `BOT_PROVIDER` and `BOT_MODEL` are set by the shell from the model screen. litellm addresses a
    model as `provider/model`, and it reads that provider's key from the environment itself, which
    is why nothing here touches a key.

    The model half is whatever the endpoint publishes, slashes included. litellm takes the first
    path component as the provider and sends the rest as the model name, so a name that already
    contains a slash still needs the chosen provider in front: `qwen/qwen3-8b` on an
    OpenAI-compatible endpoint is `openai/qwen/qwen3-8b`, and `openai/gpt-5.6-terra` is
    `openai/openai/gpt-5.6-terra`. Treating a slash as "already a provider" dropped the prefix,
    and litellm then either routed to a provider nobody configured (`LLM Provider NOT provided`)
    or sent only the second half to the endpoint.
    """
    settings = bot_settings("agent-crewai")
    provider = settings.provider
    model = settings.model
    return litellm_model_id(provider, model)


_PROVIDER_MESSAGE_FIELDS = {
    "developer": {"role", "content", "name"},
    "system": {"role", "content", "name"},
    "user": {"role", "content", "name"},
    "assistant": {
        "role",
        "audio",
        "content",
        "function_call",
        "name",
        "refusal",
        "tool_calls",
    },
    "tool": {"role", "content", "tool_call_id"},
}


def _message_dict(message: Any) -> dict[str, Any]:
    if isinstance(message, Mapping):
        return dict(message)
    return message.model_dump()


def _strip_none(message: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in message.items() if value is not None}


def _google_signature(tool_call: Mapping) -> str | None:
    """Gemini's thought signature on a call from its OpenAI-compatible endpoint, if it gave one."""
    extra = tool_call.get("extra_content")
    google = extra.get("google") if isinstance(extra, Mapping) else None
    signature = google.get("thought_signature") if isinstance(google, Mapping) else None
    return signature if isinstance(signature, str) and signature else None


def _sealed(message: dict[str, Any]) -> dict[str, Any]:
    """The model's message, each call Gemini signed carrying its signature as its `encryptedValue`.

    Gemini 3 refuses the run that brings a tool's result unless the call comes back with the
    thought signature it gave it. The call leaves in the run's snapshot and comes back in the
    thread, which keeps a call's `encryptedValue` and nothing else a provider put on it.
    """
    for tool_call in message.get("tool_calls") or []:
        if isinstance(tool_call, dict) and _google_signature(tool_call):
            tool_call["encrypted_value"] = _google_signature(tool_call)
    return message


def _provider_tool_calls(tool_calls: Any) -> Any:
    if not isinstance(tool_calls, list):
        return deepcopy(tool_calls)
    # A call's `encryptedValue` goes back only to Gemini, the one provider that can read it.
    gemini = gemini_signatures.checks_signatures(_model())
    projected = []
    for tool_call in tool_calls:
        if not isinstance(tool_call, Mapping):
            tool_call = tool_call.model_dump()
        call = _strip_none(
            {
                key: deepcopy(tool_call[key])
                for key in ("id", "type", "function")
                if key in tool_call
            }
        )
        sealed = tool_call.get("encrypted_value") or tool_call.get("encryptedValue")
        if gemini and isinstance(sealed, str) and sealed:
            call["extra_content"] = {"google": {"thought_signature": sealed}}
        projected.append(call)
    return projected


def _provider_messages(messages: list[Any]) -> list[dict[str, Any]]:
    """Project AG-UI state messages to provider chat fields without mutating state."""
    provider_messages = []
    for message in messages:
        message_dict = _message_dict(message)
        allowed_fields = _PROVIDER_MESSAGE_FIELDS.get(message_dict.get("role"))
        if allowed_fields is None:
            continue
        projected = {
            key: deepcopy(value)
            for key, value in message_dict.items()
            if key in allowed_fields
        }
        if "tool_calls" in projected:
            projected["tool_calls"] = _provider_tool_calls(projected["tool_calls"])
        provider_messages.append(_strip_none(projected))
    return provider_messages


_prepare_crewai_inputs = crewai_endpoint.crewai_prepare_inputs


def _openbot_prepare_crewai_inputs(
    *,
    state: dict,
    messages: list[Message],
    tools: list[Tool],
    context: list[Any] | None = None,
    forwarded_props: Any = None,
):
    inputs = _prepare_crewai_inputs(
        state=state,
        messages=messages,
        tools=tools,
        context=context,
        forwarded_props=forwarded_props,
    )
    if messages and getattr(messages[0], "role", None) == "system":
        prepared_messages = inputs.get("messages")
        if isinstance(prepared_messages, list):
            leading_system = messages[0].model_dump()
            if prepared_messages[:1] != [leading_system]:
                inputs["messages"] = [leading_system, *prepared_messages]
    return inputs


crewai_endpoint.crewai_prepare_inputs = _openbot_prepare_crewai_inputs


class OpenBotFlow(Flow):
    """A crew of one, which is the right size for a Bot answering a person.

    CrewAI's own examples build multi-agent crews, and a person who wants that edits this. What
    ships has to answer the first question somebody asks it without a role, a goal and a backstory
    being invented on their behalf.
    """

    @start()
    async def answer(self):
        messages = self.state.get("messages", [])
        model = _model()
        response = await acompletion(
            model=model,
            # Each step with only the words the model said, never LiteLLM's "[System: Empty
            # message content sanitised to satisfy protocol]" (shared/empty_turns.py), and after
            # five silent tool steps in a row a reminder to say a line, in what the model is sent
            # only (shared/progress_reminder.py).
            messages=with_litellm_reminders(
                without_empty_turns(_provider_messages(messages)), model
            ),
            tools=self.state.get("tools") or None,
            stream=False,
        )
        self.state.setdefault("messages", []).append(
            _sealed(response.choices[0].message.model_dump())
        )


app = FastAPI()
# Each run's model calls carry its own gateway token, in its organization. See run_model_key.py.
app.add_middleware(RunModelKey)


@app.middleware("http")
async def refuse_without_the_server_token(request: Request, call_next):
    """Everything but `/health` carries the server's token.

    `/health` is exempt because Compose polls it before anything has a token to send, and a
    healthcheck that authenticates is a container that never reports healthy.
    """
    if request.url.path != "/health":
        expected = _expected_token()
        offered = (request.headers.get(TOKEN_HEADER) or "").strip()
        # An unset token means unconfigured, not open. A Bot that answers anybody because nobody
        # set a secret is the failure this check exists for.
        if not expected or not hmac.compare_digest(offered.encode("utf-8"), expected.encode("utf-8")):
            return JSONResponse({"error": "unauthorised"}, status_code=401)
    return await call_next(request)


@app.get("/health")
async def health():
    return {"ok": True, "harness": "crewai"}


add_crewai_flow_fastapi_endpoint(app, OpenBotFlow(), "/")

"""CrewAI as a Bot: a conversational CrewAI Agent, served over AG-UI.

The Bot is a real `crewai.Agent`, run the way CrewAI runs one in a chat session: a conversational
Flow (`conversational=True`, a `converse` route, `stream_turn`) whose one handler gives the
conversation to the Agent and appends its reply. That is the same bridge CrewAI builds for
`Agent(conversational=True).as_flow()` (see `crewai.agent.conversation`), and `ag_ui_crewai`
serves it with `add_crewai_flow_fastapi_endpoint(..., conversational=True)`, which maps AG-UI's
`threadId` to CrewAI's session and runs the turn through `stream_turn`. Nothing of the protocol is
written here.

Three things OpenBot needs that CrewAI's own bridge does not do, and that this file adds:

- THE BOT'S ROLE. The server sends its instructions as system messages, and the conversational
  path drops system messages before the Flow sees them. They are kept aside here and given to the
  Agent as system messages where they were in the thread: the role right after CrewAI's own system
  prompt, a note from the middle of the thread after the turn it followed.
- THE WHOLE THREAD, EVERY RUN. A CrewAI session keeps its history in memory; OpenBot's server
  sends the whole thread on every run, and a fresh process must answer from it. ag-ui-crewai seeds
  the session from the run's messages, and the Agent is built anew for each turn, so nothing
  depends on an earlier run having happened in this process.
- THE CALLER'S TOOLS ARE HANDED BACK. A CrewAI Agent runs its tools itself. OpenBot's tools are
  run by the server: the Bot asks for one, the run ends, and the next run carries the result. Each
  AG-UI tool becomes a CrewAI tool that records the call and ends the turn, and the turn's reply
  is then the assistant message that asks for it.

The contract with the rest of OpenBot is the one every Bot meets: serve AG-UI on a port, answer
`/health`, and refuse anybody who does not carry the server's token.
"""

from __future__ import annotations

import base64
import hmac
import json
import mimetypes
import os
import sys
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from copy import deepcopy
from pathlib import Path
from typing import Any, ClassVar
from uuid import uuid4

# The spec file every language in the box reads: one level above this Bot in the repository, and
# one level above /app/src in the image the Dockerfile builds.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from app_note import app_note_text, is_app_note, is_person_message, notes_after_results
from empty_turns import without_empty_turns
from model_providers import bot_settings, litellm_model_id, openai_api
from run_model_key import RunModelKey
import gemini_signatures
import reasoning_wire

# A call the thread brings back with no thought signature goes to Gemini 3 with Google's
# placeholder. One it brings back with its signature goes with that (`_signed_calls`).
gemini_signatures.install()
# Each step's reasoning back to the model on every later step and turn: Claude's signed thinking
# and the Responses API's encrypted items. CrewAI's clients send back only the latest step's, and
# Claude's never on a step that called a tool. See reasoning_wire.py.
reasoning_wire.setup("agent-crewai")

import httpx  # noqa: E402


# --- Gemini's signatures, read off its answers -----------------------------------------------
#
# Google's OpenAI-compatible endpoint gives each call Gemini makes a thought signature
# (`tool_calls[i].extra_content.google.thought_signature`), and CrewAI's OpenAI client keeps only a
# call's id, type and function, so the signature never reached the turn's messages. It is read here
# off the answer as it passes, at the HTTP request as `gemini_signatures` signs the request, and
# kept by call id for the turn that hands the call back (`_thought_signatures`). Only a Gemini
# model that checks signatures is read, and the answer goes on exactly as it came.
_signatures_by_call: dict[str, str] = {}
_signatures_lock = threading.Lock()
# Calls a process keeps a signature for, oldest dropped first: one turn needs only its own.
SIGNATURES_KEPT = 1024


def _call_signature(call: Any) -> str | None:
    extra = call.get("extra_content") if isinstance(call, dict) else None
    google = extra.get("google") if isinstance(extra, dict) else None
    signature = google.get("thought_signature") if isinstance(google, dict) else None
    return signature if isinstance(signature, str) and signature else None


def _note_signatures(answer: Any) -> None:
    """Each signed call in one Chat Completions answer or streamed chunk, by its id."""
    if not isinstance(answer, dict):
        return
    for choice in answer.get("choices") or []:
        message = (choice.get("delta") or choice.get("message")) if isinstance(choice, dict) else None
        for call in (message.get("tool_calls") or []) if isinstance(message, dict) else []:
            signature = _call_signature(call)
            if signature and isinstance(call.get("id"), str):
                with _signatures_lock:
                    _signatures_by_call[call["id"]] = signature
                    while len(_signatures_by_call) > SIGNATURES_KEPT:
                        _signatures_by_call.pop(next(iter(_signatures_by_call)))


def _taken_signature(call_id: Any) -> str | None:
    with _signatures_lock:
        return _signatures_by_call.pop(call_id, None) if isinstance(call_id, str) else None


def _asks_gemini(request: httpx.Request) -> bool:
    if request.method.upper() != "POST" or not request.url.path.endswith("/chat/completions"):
        return False
    # The model OpenBot chose first, so a Bot on any other model never has a request body read.
    if not gemini_signatures.checks_signatures(_model()):
        return False
    try:
        body = json.loads(request.content)
    except Exception:  # A streamed or unreadable body, which no model call sends.
        return False
    return isinstance(body, dict) and gemini_signatures.checks_signatures(body.get("model"))


class _SseLines:
    """Server-sent events fed in as bytes, each `data:` line's JSON noted as it completes."""

    def __init__(self) -> None:
        self._pending = b""

    def feed(self, chunk: bytes) -> None:
        *lines, self._pending = (self._pending + chunk).split(b"\n")
        for line in lines:
            line = line.strip()
            if line.startswith(b"data:") and line[5:].strip() not in (b"", b"[DONE]"):
                try:
                    _note_signatures(json.loads(line[5:]))
                except ValueError:
                    pass


def _observed(request: httpx.Request, response: httpx.Response, stream: bool) -> httpx.Response:
    if not _asks_gemini(request):
        return response
    if not stream:
        try:
            _note_signatures(response.json())
        except Exception:  # Not a JSON answer: an error, which carries no calls.
            pass
        return response
    lines = _SseLines()
    iter_bytes, aiter_bytes = response.iter_bytes, response.aiter_bytes

    def observed_iter_bytes(*args: Any, **kwargs: Any) -> Iterator[bytes]:
        for chunk in iter_bytes(*args, **kwargs):
            lines.feed(chunk)
            yield chunk

    async def observed_aiter_bytes(*args: Any, **kwargs: Any):
        async for chunk in aiter_bytes(*args, **kwargs):
            lines.feed(chunk)
            yield chunk

    response.iter_bytes = observed_iter_bytes  # type: ignore[method-assign]
    response.aiter_bytes = observed_aiter_bytes  # type: ignore[method-assign]
    return response


_sync_send, _async_send = httpx.Client.send, httpx.AsyncClient.send


def _send(self, request, *args, **kwargs):
    return _observed(request, _sync_send(self, request, *args, **kwargs), kwargs.get("stream", False))


async def _asend(self, request, *args, **kwargs):
    response = await _async_send(self, request, *args, **kwargs)
    return _observed(request, response, kwargs.get("stream", False))


httpx.Client.send = _send  # type: ignore[method-assign]
httpx.AsyncClient.send = _asend  # type: ignore[method-assign]

import ag_ui_crewai.endpoint as crewai_endpoint
from ag_ui.core import Message, Tool
from ag_ui_crewai import add_crewai_flow_fastapi_endpoint
from crewai import LLM, Agent
from crewai.agent.conversation import AgentConversationState
from crewai.events.event_bus import crewai_event_bus
from crewai.events.event_listener import event_listener
from crewai.events.types.llm_events import LLMStreamChunkEvent
from crewai.flow import ConversationConfig, Flow, listen
from crewai.flow.conversational import ConversationMessage
from crewai.llms.providers.openai.completion import OpenAICompletion
from crewai.tools import BaseTool
from crewai.utilities import agent_utils
from crewai.utilities.pydantic_schema_utils import strip_unsupported_formats
from crewai.utilities.string_utils import sanitize_tool_name
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PrivateAttr,
    SerializerFunctionWrapHandler,
    create_model,
    field_serializer,
    field_validator,
)

# CrewAI draws a console panel for every Flow and Agent it starts and finishes, which here is every
# run: the Bot's log was those panels and little else. Their console is quiet. Errors are logged,
# not drawn, and the trace link (with tracing on) is written on its own, so both still reach it.
event_listener.formatter.console.quiet = True

# THE TURN'S TASK IS THE PERSON'S. CrewAI promotes the newest user message of a conversation to
# the turn's task ("Current Task: ..."), and keeps the rest as history (`_request_index` in
# crewai.agent.core). OpenBot adds user messages the person never wrote (a reminder to say a line,
# a nudge to carry on: shared/app_note.py), and one after the person's request became the task,
# with the person's own request demoted to history. The task is the person's newest message; the
# notes after it stay where they are, after it. A conversation with no message of the person's
# keeps CrewAI's own choice.
import crewai.agent.core as _crewai_agent_core  # noqa: E402

_crewai_request_index = _crewai_agent_core._request_index


def _persons_request_index(carried: list[Any]) -> int:
    for index in range(len(carried) - 1, -1, -1):
        if is_person_message(carried[index]):
            return index
    return _crewai_request_index(carried)


_crewai_agent_core._request_index = _persons_request_index

# The one header OpenBot's server sends when it calls a managed Bot. Same name the TypeScript Bots
# check, because a Bot is a Bot whatever it is written in.
TOKEN_HEADER = "x-openbot-agent-token"

# Where the run's system messages and tools wait for the turn, in the Flow's state. Not names a
# CrewAI or AG-UI key uses, so neither ever reads or overwrites them.
INSTRUCTIONS_KEY = "openbot_instructions"
CALLER_TOOLS_KEY = "openbot_caller_tools"

# What the Bot is to CrewAI. CrewAI opens its system prompt with "You are {role}. {backstory}" and
# the goal; these say only that the server's instructions, sent right after, are who it is.
ROLE = "the assistant your instructions describe"
BACKSTORY = "Your instructions follow, and they take precedence."
GOAL = "Help the person you are talking to, following your instructions."


def _expected_token() -> str:
    return (os.environ.get("MANAGED_AGENT_TOKEN") or "").strip()


def _model() -> str:
    """The provider and model OpenBot chose, in the form CrewAI's `LLM` wants.

    `BOT_PROVIDER` and `BOT_MODEL` are set by the shell from the model screen. CrewAI addresses a
    model as `provider/model`, and reads that provider's key and base URL from the environment
    itself, which is why nothing here touches a key.

    The model half is whatever the endpoint publishes, slashes included. The first path component
    is taken as the provider and the rest is sent as the model name, so a name that already
    contains a slash still needs the chosen provider in front: `qwen/qwen3-8b` on an
    OpenAI-compatible endpoint is `openai/qwen/qwen3-8b`, and `openai/gpt-5.6-terra` is
    `openai/openai/gpt-5.6-terra`. Treating a slash as "already a provider" dropped the prefix,
    and the call then either went to a provider nobody configured or sent only the second half to
    the endpoint.

    OpenBot calls Google AI Studio `google` and LiteLLM calls it `gemini` (`litellm_model_id`).
    CrewAI's own Gemini client takes either, and LiteLLM, which CrewAI calls for a Gemini model its
    client does not know, takes only `gemini`.
    """
    settings = bot_settings("agent-crewai")
    return litellm_model_id(settings.provider, settings.model)


# OpenBot's providers that CrewAI has a client of its own for, by CrewAI's name for each.
_CREWAI_CLIENTS = {"openai": "openai", "anthropic": "anthropic", "google": "gemini"}


def _llm() -> LLM:
    """The model, on CrewAI's own client for the provider OpenBot chose, whatever it is called.

    Given `provider/model`, CrewAI uses its own client only for a model it has heard of, and sends
    any other to LiteLLM, which does not know it either and says it cannot call functions. CrewAI
    then never offers the model a tool: a Gemini model on OpenBot's model gateway, or any model on
    an OpenAI-compatible server (`qwen/qwen3-8b`), answered every request for a tool in words. Named
    as a provider here, the client is CrewAI's own, and the model is sent exactly as the endpoint
    publishes it. A provider CrewAI has no client for still goes through LiteLLM.

    THE MODEL DECIDES WHICH OPENAI API, by the rule every Bot in the box shares (`openai_api` in
    model_providers.py): a model that needs the Responses API is asked there from its first call,
    not after Chat Completions refuses it, and so hands each step's reasoning back
    (`reasoning_wire.py`); Chat Completions hands none back at all.
    """
    settings = bot_settings("agent-crewai")
    client = _CREWAI_CLIENTS.get(settings.provider)
    if client is None:
        return LLM(model=_model())
    if client == "openai" and openai_api(settings.model) == "responses":
        return LLM(model=settings.model, provider=client, api="responses")
    return LLM(model=settings.model, provider=client)


def _drop_blank_base_urls() -> None:
    """Compose exports missing overrides as ""; the SDKs only default an absent URL.

    The model screen writes the endpoint it did not need as empty: `OPENAI_BASE_URL` for a plain
    OpenAI key, `ANTHROPIC_BASE_URL` for an Anthropic key. CrewAI calls OpenAI and Anthropic through
    their own SDKs, which read the variable themselves, so the empty value reached the SDK as the
    address and every run failed with `APIConnectionError`. LiteLLM, which this Bot called before,
    treated it as unset. Taking it out lets the SDK use its own endpoint; a real one is left as it
    is. The same rule as `_drop_blank_base_urls` in `agent-pydantic-ai`.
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


# --- The run's system messages, kept for the Agent --------------------------------------------


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(
            part.get("text", "")
            for part in content
            if isinstance(part, dict) and part.get("type") == "text"
        )
    return ""


_prepare_crewai_inputs = crewai_endpoint.crewai_prepare_inputs


def _openbot_prepare_crewai_inputs(
    *,
    state: dict,
    messages: list[Message],
    tools: list[Tool],
    context: list[Any] | None = None,
    forwarded_props: Any = None,
):
    """ag-ui-crewai's inputs, plus every system message of the run and its tools, set aside.

    The conversational path seeds the session with the run's messages less every system message,
    and the server's are the Bot's role and the guidance for the tools it holds. They are kept
    under a key of their own here, in order, each with the id of the turn it came after (`None`
    for those ahead of the first), and the turn puts each back where it was (`_with_instructions`).

    """
    inputs = _prepare_crewai_inputs(
        state=state,
        messages=messages,
        tools=tools,
        context=context,
        forwarded_props=forwarded_props,
    )
    instructions: list[dict[str, Any]] = []
    after: str | None = None
    for message in messages:
        if getattr(message, "role", None) not in ("system", "developer"):
            after = getattr(message, "id", None)
        elif text := _text(getattr(message, "content", None)).strip():
            instructions.append({"after": after, "content": text})
    inputs[INSTRUCTIONS_KEY] = instructions
    inputs[CALLER_TOOLS_KEY] = [tool.model_dump() for tool in tools]
    return inputs


crewai_endpoint.crewai_prepare_inputs = _openbot_prepare_crewai_inputs


# --- The caller's tools, handed back ----------------------------------------------------------


class HandBack:
    """Which of the caller's tools the Agent called in one turn, for the server to run.

    One per turn, never shared. The lock is for the Agent calling more than one tool at once,
    which CrewAI runs on a pool.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.names: list[str] = []

    def record(self, name: str) -> None:
        with self._lock:
            self.names.append(name)

    def calls(self, messages: list[Any], tools: list[CallerTool]) -> list[dict[str, Any]]:
        """The calls to hand back, as the model made them: its own ids and arguments.

        The model's call id, not one made up here, because the next run carries the tool's result
        under that id and CrewAI sends it to the model with the call it answers. The model calls a
        tool by the name it was shown (`CallerTool.name`); the call goes back under the name the
        server knows (`caller_name`).
        """
        if not self.names:
            return []
        step = _calling_step(messages)
        by_name = {tool.name: tool for tool in tools}
        signatures = _thought_signatures(step)
        handed_back = []
        for index, call in enumerate(step.get("tool_calls") or []):
            function = call.get("function") or {}
            name = function.get("name")
            # CrewAI finds the tool a model calls `showNote` by its sanitized name, and runs it.
            tool = by_name.get(name) or (by_name.get(sanitize_tool_name(name)) if isinstance(name, str) else None)
            if tool is None:
                continue
            handed = {
                "id": call.get("id") or f"call_{uuid4().hex}",
                "type": "function",
                "function": {
                    "name": tool.caller_name,
                    "arguments": tool.arguments_for_caller(function.get("arguments")),
                },
            }
            if signatures[index]:
                # Out with the call and back in the thread, which keeps a call's `encryptedValue`.
                handed["encrypted_value"] = signatures[index]
            handed_back.append(handed)
        return handed_back


class StepWords:
    """What the model said in each of its calls in one turn, from the words it streamed.

    CrewAI keeps a step that called tools with `content: None`, whatever the model said with the
    calls, so a line on a long job ("Ten records read so far") never reached the person. The words
    still stream past as the model's chunks,
    which CrewAI sends in order, as they arrive (`call_id` tells its calls apart).
    """

    def __init__(self, agent: Agent) -> None:
        self._agent_id = str(agent.id)
        self._lock = threading.Lock()
        self._by_call: dict[str, list[str]] = {}

    def heard(self, source: Any, event: LLMStreamChunkEvent) -> None:
        if str(getattr(event, "agent_id", None)) != self._agent_id:
            return
        if event.tool_call is not None or not event.chunk:
            return
        with self._lock:
            self._by_call.setdefault(event.call_id, []).append(event.chunk)

    def last_said(self) -> str | None:
        """The words of the model's latest call that said any, or None."""
        with self._lock:
            calls = list(self._by_call.values())
        return "".join(calls[-1]).strip() or None if calls else None


@contextmanager
def _listening(agent: Agent) -> Iterator[StepWords]:
    words = StepWords(agent)
    crewai_event_bus.on(LLMStreamChunkEvent)(words.heard)
    try:
        yield words
    finally:
        crewai_event_bus.off(LLMStreamChunkEvent, words.heard)


def _calling_step(messages: list[Any]) -> dict[str, Any]:
    """The model's last step that called tools, as CrewAI kept it, or an empty one."""
    return next(
        (
            message
            for message in reversed(messages)
            if isinstance(message, dict)
            and message.get("role") == "assistant"
            and message.get("tool_calls")
        ),
        None,
    ) or {}


def _thought_signatures(step: dict[str, Any]) -> list[str | None]:
    """The thought signature Gemini gave each call of a step, as text, or None per call.

    Gemini 3 refuses the run that brings a tool's result unless the call comes back with the
    signature it gave it. Google's OpenAI-compatible endpoint puts it on the call
    (`extra_content.google.thought_signature`, text already), which CrewAI drops and this file
    reads off the answer (`_note_signatures`); CrewAI's own Gemini client keeps Gemini's parts
    beside the calls (`raw_tool_call_parts`), whose signature is bytes.
    """
    calls = step.get("tool_calls") or []
    signatures: list[str | None] = [
        _call_signature(call) or _taken_signature(call.get("id") if isinstance(call, dict) else None)
        for call in calls
    ]
    parts = [
        part
        for part in step.get("raw_tool_call_parts") or []
        if getattr(part, "function_call", None) is not None
    ]
    for index, part in enumerate(parts[: len(calls)]):
        signature = getattr(part, "thought_signature", None)
        if not signatures[index] and signature and signature != GEMINI_UNSIGNED_CALL:
            signatures[index] = base64.b64encode(signature).decode("ascii")
    return signatures


def _allows_null(schema: Any) -> bool:
    """Whether a JSON Schema accepts `null`. One it cannot read is taken to."""
    if not isinstance(schema, dict):
        return True
    if "enum" in schema:
        return None in schema["enum"]
    if "const" in schema:
        return schema["const"] is None
    if schema.get("nullable") is True:
        return True
    kind = schema.get("type")
    if kind is not None:
        return kind == "null" or (isinstance(kind, list) and "null" in kind)
    alternatives = [*(schema.get("anyOf") or []), *(schema.get("oneOf") or [])]
    if alternatives:
        return any(_allows_null(alternative) for alternative in alternatives)
    return True


def _without_unasked_nulls(value: Any, schema: Any) -> Any:
    """`value` without the `null`s the tool's own schema did not ask for, at any depth.

    A model that learned strict mode's habit, or a provider that still applies it, sends
    `"limit": null` for a limit it means to leave out. The tool
    is the caller's, and its schema said the property is optional, not that it may be `null`, so a
    caller that checks arguments against it refuses the call. Only a property the schema does not
    require is dropped; a required one the model left `null` is passed on as it said it.
    """
    if not isinstance(schema, dict):
        return value
    if isinstance(value, dict):
        properties = schema.get("properties") or {}
        required = set(schema.get("required") or [])
        kept = {}
        for key, item in value.items():
            item_schema = properties.get(key)
            if item is None and key not in required and item_schema is not None and not _allows_null(item_schema):
                continue
            kept[key] = _without_unasked_nulls(item, item_schema)
        return kept
    if isinstance(value, list) and isinstance(schema.get("items"), dict):
        return [_without_unasked_nulls(item, schema["items"]) for item in value]
    return value


def _offered_schema(schema: Any) -> Any:
    """`schema` with every tuple-style `items` (a list) as one schema, at any depth.

    JSON Schema's 2020 form of a tuple is `prefixItems`; the older list form is refused by the
    providers that read the newer one. The array keeps its length, and each item is any of the
    schemas given for a place, which the caller still checks the call against.
    """
    if isinstance(schema, list):
        return [_offered_schema(item) for item in schema]
    if not isinstance(schema, dict):
        return schema
    offered = {key: _offered_schema(value) for key, value in schema.items()}
    items = offered.get("items")
    if isinstance(items, list):
        places = [item for item in items if isinstance(item, dict)]
        distinct = [place for index, place in enumerate(places) if place not in places[:index]]
        offered["items"] = distinct[0] if len(distinct) == 1 else {"anyOf": distinct} if distinct else {}
        offered.setdefault("minItems", len(items))
        if offered.get("additionalItems") is False:
            offered.setdefault("maxItems", len(items))
        offered.pop("additionalItems", None)
    return offered


# What the stand-in "runs" a caller's tool to. Never the person's reply: a turn whose tools were
# handed back replies with the calls (`OpenBotAgentFlow.converse_turn`).
HANDED_BACK = "Handed to the caller to run."


class CallerTool(BaseTool):
    """An AG-UI tool, as a CrewAI tool that is not run here.

    Calling it records the call and ends the turn (`result_as_answer`), so the Agent never sees a
    result it would have to invent. The server runs the tool, and the next run carries the result
    in the thread like any other tool message.
    """

    result_as_answer: bool = True
    _hand_back: HandBack = PrivateAttr()
    # The name the server knows it by. `name` is the one the model is shown and calls it by.
    caller_name: str
    # The tool's own JSON Schema, as the caller gave it.
    caller_parameters: dict[str, Any] = Field(default_factory=dict)

    def __init__(self, *, hand_back: HandBack, **data: Any) -> None:
        super().__init__(**data)
        self._hand_back = hand_back

    def _run(self, **arguments: Any) -> str:
        self._hand_back.record(self.caller_name)
        return HANDED_BACK

    def offered_parameters(self) -> dict[str, Any]:
        """The schema the model is offered: the caller's own, in what every provider reads.

        Not CrewAI's strict form of it. Strict mode closes every object, so an open-ended one (an
        artifact's `content`, a patch's `value`, a map of headers) could only ever be sent `{}`.
        Like the Bot before it, this one offers the schema as the caller wrote it, with two changes
        a provider would otherwise refuse: a `format` other than a date or time (`email`, `uri`)
        is left out, and an array's `items` given as a list, one schema per place, is one schema
        any of them matches.
        """
        return _offered_schema(strip_unsupported_formats(deepcopy(self.caller_parameters)))

    def arguments_for_caller(self, arguments: Any) -> str:
        """The model's arguments as the caller's schema asks for them, as JSON text.

        The model's own text when there is nothing to take out of it.
        """
        said = arguments if isinstance(arguments, str) else None
        if said is not None:
            try:
                arguments = json.loads(said) if said.strip() else {}
            except ValueError:
                return said
        kept = _without_unasked_nulls(arguments or {}, self.caller_parameters)
        if said is not None and kept == arguments:
            return said
        return json.dumps(kept)


# What CrewAI checks a caller's tool's arguments against before the stand-in runs: nothing. The
# caller checks them, against its own schema, when it runs the tool. Building a model from that
# schema instead (`create_model_from_schema`) failed the whole run on a `format: email` field, which
# needs a package the image does not install, and on tuple-style `items`.
_ANY_ARGUMENTS = ConfigDict(extra="allow")


def _offered_as_written(
    tools: list[dict[str, Any]], tool_name_mapping: dict[str, Any]
) -> list[dict[str, Any]]:
    """CrewAI's tool schemas, with each caller's tool offered as written and not in strict mode."""
    for offered in tools:
        function = offered.get("function") or {}
        tool = tool_name_mapping.get(function.get("name"))
        if isinstance(tool, CallerTool):
            function["parameters"] = tool.offered_parameters()
            function["strict"] = False
    return tools


# CrewAI turns an Agent's tools into the schemas it sends (`convert_tools_to_openai_schema`), each
# in strict mode, and every provider client reads them from there. Anthropic's and LiteLLM's keep a
# tool's `strict: False`, and Gemini's sends the schema as it is given. OpenAI's own client sets
# strict mode again on Chat Completions and leaves it to the API's default, which is strict, on the
# Responses API; for a tool offered with `strict: False` both send it as it was offered.
_convert_tools = agent_utils.convert_tools_to_openai_schema


def _convert_tools_offering_callers_as_written(tools: Any) -> Any:
    schemas, functions, tool_name_mapping = _convert_tools(tools)
    return _offered_as_written(schemas, tool_name_mapping), functions, tool_name_mapping


agent_utils.convert_tools_to_openai_schema = _convert_tools_offering_callers_as_written

_openai_chat_tools = OpenAICompletion._convert_tools_for_interference
_openai_responses_tools = OpenAICompletion._convert_tools_for_responses


def _not_strict(given: dict[str, Any]) -> dict[str, Any] | None:
    """The function of a tool CrewAI was given with `strict: False`, or None."""
    function = given.get("function") if isinstance(given, dict) else None
    return function if isinstance(function, dict) and function.get("strict") is False else None


def _chat_tools(self: OpenAICompletion, tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    sent = _openai_chat_tools(self, tools)
    for given, tool in zip(tools, sent):
        if (function := _not_strict(given)) is not None:
            tool["function"]["strict"] = False
            tool["function"]["parameters"] = deepcopy(function.get("parameters") or {})
    return sent


def _responses_tools(self: OpenAICompletion, tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    sent = _openai_responses_tools(self, tools)
    for given, tool in zip(tools, sent):
        if _not_strict(given) is not None:
            tool["strict"] = False
    return sent


OpenAICompletion._convert_tools_for_interference = _chat_tools  # type: ignore[method-assign]
OpenAICompletion._convert_tools_for_responses = _responses_tools  # type: ignore[method-assign]


# A model OpenAI serves only on the Responses API (`gpt-5.3-codex`) is refused on Chat Completions
# with a 404, and CrewAI then sends it to the Responses API, but only when the refusal reads "only
# supported in v1/responses". OpenAI now words it "not supported in the v1/chat/completions
# endpoint. Use the v1/responses endpoint instead.", so every run on such a model failed. A 404
# that names the Responses API counts too; one that says the model does not exist still does not.
_responses_only_error = OpenAICompletion._is_responses_only_error


def _names_the_responses_api(error: BaseException) -> bool:
    if _responses_only_error(error):
        return True
    from openai import NotFoundError

    body = getattr(error, "body", None)
    inner = body.get("error") if isinstance(body, dict) else None
    if not isinstance(error, NotFoundError) or (isinstance(inner, dict) and inner.get("code") == "model_not_found"):
        return False
    return "use the v1/responses endpoint" in str(getattr(error, "message", "") or error).lower()


OpenAICompletion._is_responses_only_error = staticmethod(_names_the_responses_api)  # type: ignore[method-assign]


# CrewAI reports every tool it runs, and ag-ui-crewai turns that report into a tool call with its
# result. For a caller's tool that is a call already "answered" (by the stand-in above), under an id
# the model never made, next to the real one the turn hands back: the server would store a phantom
# call and a result for it, and the provider would be sent an orphaned tool result on the next run.
# So a report of a caller's tool, by the Agent of a turn in progress, is not passed on. Any other
# tool an Agent here is given (one a person adds to this file) is reported as before.
_caller_tools_by_agent: dict[str, frozenset[str]] = {}
_caller_tools_lock = threading.Lock()
_is_backend_tool_event = crewai_endpoint.is_backend_tool_event


def _is_caller_tool_event(event: Any) -> bool:
    with _caller_tools_lock:
        names = _caller_tools_by_agent.get(str(getattr(event, "agent_id", None)))
    return bool(names) and getattr(event, "tool_name", None) in names


def _reported_backend_tool_event(event: Any) -> bool:
    return _is_backend_tool_event(event) and not _is_caller_tool_event(event)


crewai_endpoint.is_backend_tool_event = _reported_backend_tool_event


@contextmanager
def _handing_back(agent: Agent, tools: list[CallerTool]) -> Iterator[None]:
    """While the Agent's turn runs, its reports of these tools stay here."""
    key = str(agent.id)
    with _caller_tools_lock:
        # CrewAI reports a tool by the name the model called it by, which is `tool.name`.
        _caller_tools_by_agent[key] = frozenset(tool.name for tool in tools)
    try:
        yield
    finally:
        with _caller_tools_lock:
            _caller_tools_by_agent.pop(key, None)


def _caller_tools(tools: list[dict[str, Any]], hand_back: HandBack) -> list[CallerTool]:
    """The run's tools, each under the name CrewAI shows the model.

    CrewAI offers a tool to the model as `sanitize_tool_name(tool.name)` (`showBarChart` as
    `show_bar_chart`, `mcp__acme-wiki__search` as `mcp_acme_wiki_search`), and the model calls it by
    that. Named so here already, the name the model calls, the name CrewAI reports and the name the
    turn hands back by are one name; the server's own stays in `caller_name`. Two tools whose names
    come out the same get a number, as CrewAI would number them, within the 64 characters a
    provider takes.
    """
    built: list[CallerTool] = []
    shown: set[str] = set()
    for tool in tools:
        name = tool.get("name")
        if not isinstance(name, str) or not name:
            continue
        model_name = base = sanitize_tool_name(name)
        number = 1
        while model_name in shown:
            number += 1
            model_name = sanitize_tool_name(f"{base}_{number}")
        shown.add(model_name)
        parameters = tool.get("parameters") or {"type": "object", "properties": {}}
        built.append(
            CallerTool(
                hand_back=hand_back,
                name=model_name,
                caller_name=name,
                caller_parameters=parameters,
                description=tool.get("description") or name,
                args_schema=create_model(f"{model_name}_arguments", __config__=_ANY_ARGUMENTS),
            )
        )
    return built


# --- The conversation -------------------------------------------------------------------------


# What a provider accepts on each message, and on each tool call. AG-UI messages carry more (ids,
# metadata, encrypted values), CrewAI's session adds its own, and a strict provider refuses a
# request with a field it does not know rather than ignoring it.
_MESSAGE_FIELDS = {
    "user": {"role", "content", "name", "files"},
    "assistant": {"role", "content", "name", "tool_calls"},
    "tool": {"role", "content", "name", "tool_call_id"},
}
_TOOL_CALL_FIELDS = ("id", "type", "function")
# Where a call's thought signature waits between `_message_dict` and `_signed_calls`. Never sent.
SIGNATURE_KEY = "openbot_thought_signature"


def _sealed_value(call: dict[str, Any]) -> str | None:
    """The `encryptedValue` a call came back with, under either spelling a dump gives it."""
    sealed = call.get("encrypted_value") or call.get("encryptedValue")
    return sealed if isinstance(sealed, str) and sealed else None


def _message_dict(message: Any) -> dict[str, Any] | None:
    """A session message as CrewAI's `kickoff` takes it, or None for one that is not a turn.

    The session holds `ConversationMessage` models, except the turn's own user message, which
    CrewAI appends as a plain dict. System messages are not turns: the run's are handed to the
    Agent separately, ahead of the conversation.
    """
    if isinstance(message, BaseModel):
        message = message.model_dump(exclude_unset=True)
    allowed = _MESSAGE_FIELDS.get(message.get("role"))
    if allowed is None:
        return None
    kept = {
        key: deepcopy(value)
        for key, value in message.items()
        if key in allowed and value is not None
    }
    if isinstance(kept.get("tool_calls"), list):
        kept["tool_calls"] = [
            {
                **{key: call[key] for key in _TOOL_CALL_FIELDS if key in call},
                # Gemini's signature, back from the thread; `_signed_calls` sends it or drops it.
                **({SIGNATURE_KEY: sealed} if (sealed := _sealed_value(call)) else {}),
            }
            for call in kept["tool_calls"]
            if isinstance(call, dict)
        ]
    # A note OpenBot added in the person's role keeps its mark in its words, the one place a
    # message CrewAI takes carries it: its id and metadata go no further (shared/app_note.py).
    if is_app_note(message) and isinstance(kept.get("content"), str):
        kept["content"] = app_note_text(kept["content"])
    # `content` stays even when empty: CrewAI requires it, and a message that only calls tools
    # has none.
    kept.setdefault("content", None)
    return kept


class OpenBotConversationMessage(ConversationMessage):
    """CrewAI's session message, with the AG-UI id it arrived under.

    ag-ui-crewai builds every MESSAGES_SNAPSHOT from the session and keeps a message's `id` when it
    has one; CrewAI's own message has none, so every earlier message of the thread would come back
    under a new id. A snapshot is authoritative (entries it repeats replace the client's copies),
    and a whole thread under new ids is a thread shown twice.
    """

    id: str | None = None


class OpenBotConversationState(AgentConversationState):
    messages: list[OpenBotConversationMessage] = Field(default_factory=list)
    # Each system or developer message of the run: {"after": the id of the turn before it, or None,
    # "content": its text}.
    openbot_instructions: list[dict[str, Any]] = Field(default_factory=list)
    openbot_caller_tools: list[dict[str, Any]] = Field(default_factory=list)

    @field_validator("messages", mode="before")
    @classmethod
    def developer_messages_are_instructions(cls, value: Any) -> Any:
        """A `developer` message is the Bot's instructions, which the turn already holds.

        ag-ui-crewai seeds the session with every message but `system`, and CrewAI's session message
        has no `developer` role, so one refused the whole run. `_openbot_prepare_crewai_inputs`
        keeps it with the system messages, in order, and the Agent is given it from there.
        """
        if isinstance(value, list):
            return [
                message
                for message in value
                if not (isinstance(message, dict) and message.get("role") == "developer")
            ]
        return value

    @field_validator("messages", mode="before")
    @classmethod
    def content_may_be_empty(cls, value: Any) -> Any:
        """An assistant message that only calls tools has no content, and AG-UI leaves it out.

        CrewAI's session message requires the field, so the thread's tool calls would refuse the
        whole run on the turn after the server ran a tool.
        """
        if isinstance(value, list):
            return [
                {**message, "content": None}
                if isinstance(message, dict) and "content" not in message
                else message
                for message in value
            ]
        return value

    @field_serializer("messages", mode="wrap")
    def messages_as_session_messages(
        self, value: Any, handler: SerializerFunctionWrapHandler
    ) -> Any:
        """Messages appended to the list after validation are serialized as session messages too.

        The session's list is appended to in place, which pydantic never sees: the current user
        message arrives as a plain dict, and CrewAI's own appends are its base `ConversationMessage`.
        CrewAI serializes the state on every step, so each of those logged a pydantic "serialized value
        may not be as expected" warning on every run. Coerced here, they serialize as the messages
        they are, and the list itself is left as it is.
        """
        if isinstance(value, list):
            value = [_session_message(message) for message in value]
        return handler(value)


def _session_message(message: Any) -> Any:
    """One entry of the session's list, as the message the state declares."""
    if isinstance(message, OpenBotConversationMessage):
        return message
    if isinstance(message, BaseModel):
        message = message.model_dump()
    if isinstance(message, dict):
        return OpenBotConversationMessage.model_validate({"content": None, **message})
    return message


def _with_request_media(conversation: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The newest user message's pictures and files, kept as a message of their own.

    CrewAI makes the newest user message the turn's request and keeps only its text; every other
    message goes to the model whole. ag-ui-crewai already splits a run that ends on the person's
    message this way. A run that ends on a tool's result (the server ran a tool and the Bot
    continues) does not get that split, so it is made here: the media just before the request, as
    the person sent it.
    """
    for index in range(len(conversation) - 1, -1, -1):
        message = conversation[index]
        # The request is the person's newest message, never a note after it (shared/app_note.py).
        if not is_person_message(message):
            continue
        content = message.get("content")
        if not isinstance(content, list):
            return conversation
        text = [part for part in content if isinstance(part, dict) and part.get("type") == "text"]
        media = [part for part in content if not (isinstance(part, dict) and part.get("type") == "text")]
        if not media:
            return conversation
        return [
            *conversation[:index],
            {**message, "content": media},
            {**message, "content": "\n".join(part.get("text", "") for part in text)},
            *conversation[index + 1 :],
        ]
    return conversation


def _with_tool_names(conversation: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Each tool result names the tool it answers, read off the call it answers.

    AG-UI's tool message carries only the call's id. Gemini's function response needs the
    function's name, and CrewAI's Gemini client reads it from the message, so without it every run
    after the server ran a tool was refused ("function_response.name: Name cannot be empty").
    Gemini's only: an OpenAI-compatible server that accepts no field beyond the spec's refuses a
    tool message that carries a name, and the others go by the id.
    """
    names: dict[str, str] = {}
    named: list[dict[str, Any]] = []
    for message in conversation:
        for call in message.get("tool_calls") or []:
            function = call.get("function") or {}
            if call.get("id") and function.get("name"):
                names[call["id"]] = function["name"]
        if message.get("role") == "tool" and not message.get("name"):
            name = names.get(message.get("tool_call_id") or "")
            if name:
                message = {**message, "name": name}
        named.append(message)
    return named


def _gemini_part(part: Any) -> Any:
    """An `image_url` part as the inline data CrewAI's Gemini client reads.

    That client turns only `text`, `inlineData` and `fileData` parts into Gemini parts and drops
    the rest without a word, so a picture the person sent never reached the model ("No image
    provided"). A data URL carries its own type; an address is handed over as a file by URI with
    the type its name implies, which Gemini needs.
    """
    if not (isinstance(part, dict) and part.get("type") == "image_url"):
        return part
    url = str((part.get("image_url") or {}).get("url") or "")
    if url.startswith("data:") and ";base64," in url:
        header, data = url[len("data:") :].split(";base64,", 1)
        return {"inlineData": {"mimeType": header or "application/octet-stream", "data": data}}
    if url.startswith(("https://", "http://")):
        mime_type, _ = mimetypes.guess_type(url.split("?", 1)[0])
        return {"fileData": {"fileUri": url, "mimeType": mime_type or "image/jpeg"}}
    return part


# Gemini 3 refuses a function call in the history that does not carry the thought signature it was
# made with ("Function call is missing a thought_signature"). OpenBot runs each tool between two
# runs, so the signature goes out on the handed-back call as its `encryptedValue` and comes back
# with it in the thread (`HandBack.calls`). A call that comes back without one (a thread from
# before, or a call another provider's model made) goes with the value Google documents for a
# history whose signatures are not available.
GEMINI_UNSIGNED_CALL = gemini_signatures.GEMINI_SKIP_SIGNATURE.encode()


def _gemini_signature(call: dict[str, Any]) -> bytes:
    """The signature a call came back with, as Gemini's client takes it, or the placeholder."""
    sealed = call.get(SIGNATURE_KEY)
    if isinstance(sealed, str) and sealed:
        try:
            return base64.b64decode(sealed, validate=True)
        except ValueError:
            pass
    return GEMINI_UNSIGNED_CALL


def _gemini_tool_call_parts(message: dict[str, Any]) -> list[Any]:
    """The assistant's tool calls as Gemini parts, each carrying its signature.

    CrewAI's Gemini client sends `raw_tool_call_parts` as they are, in place of the parts it would
    build from `tool_calls` without a signature.
    """
    from google.genai import types

    parts = []
    for call in message.get("tool_calls") or []:
        function = call.get("function") or {}
        arguments = function.get("arguments") or {}
        if isinstance(arguments, str):
            try:
                arguments = json.loads(arguments) if arguments else {}
            except ValueError:
                arguments = {}
        parts.append(
            types.Part(
                function_call=types.FunctionCall(
                    name=str(function.get("name") or ""),
                    args=arguments if isinstance(arguments, dict) else {},
                ),
                thought_signature=_gemini_signature(call),
            )
        )
    return parts


def _for_provider(conversation: list[dict[str, Any]], provider: str) -> list[dict[str, Any]]:
    """The conversation in the shape this provider's CrewAI client reads."""
    if provider != "google":
        return conversation
    shaped = []
    for message in _with_tool_names(conversation):
        if isinstance(message.get("content"), list):
            message = {**message, "content": [_gemini_part(part) for part in message["content"]]}
        if message.get("role") == "assistant" and message.get("tool_calls"):
            message = {**message, "raw_tool_call_parts": _gemini_tool_call_parts(message)}
        shaped.append(message)
    return shaped


def _signed_calls(conversation: list[dict[str, Any]], model: str) -> list[dict[str, Any]]:
    """Each call's thought signature where the model reads one, and on no other request.

    A Gemini model on an OpenAI-compatible endpoint (a Gemini key saved in Settings, OpenBot's
    model gateway) reads it as `extra_content.google.thought_signature`; CrewAI's own Gemini client
    has it in `raw_tool_call_parts` already (`_for_provider`). Any other provider is sent the call
    as it was, since a strict one refuses a field it does not know.
    """
    gemini = gemini_signatures.checks_signatures(model)
    signed = []
    for message in conversation:
        calls = message.get("tool_calls")
        if isinstance(calls, list) and any(isinstance(call, dict) and SIGNATURE_KEY in call for call in calls):
            sent_calls = []
            for call in calls:
                call = dict(call)
                sealed = call.pop(SIGNATURE_KEY, None)
                if gemini and sealed and not message.get("raw_tool_call_parts"):
                    call["extra_content"] = {"google": {"thought_signature": sealed}}
                sent_calls.append(call)
            message = {**message, "tool_calls": sent_calls}
        signed.append(message)
    return signed


def _with_instructions(
    messages: list[Any], instructions: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """The session's turns as CrewAI's `kickoff` takes them, each instruction back in its place.

    The run's system and developer messages wait beside the session (`INSTRUCTIONS_KEY`), each
    with the id of the turn it came after. One that led the thread leads it again; one from its
    middle, a note the server added between two turns, follows the turn it followed, not the role.
    One whose turn the session does not have (the turn CrewAI added without an id) follows the
    last of the instructions that lead, as before.
    """
    system = lambda instruction: {"role": "system", "content": instruction["content"]}  # noqa: E731
    by_turn: dict[str, list[dict[str, Any]]] = {}
    for instruction in instructions:
        if instruction.get("after"):
            by_turn.setdefault(instruction["after"], []).append(instruction)
    placed: list[dict[str, Any]] = []
    for message in messages:
        turn = _message_dict(message)
        if turn is not None:
            placed.append(turn)
        turn_id = message.get("id") if isinstance(message, dict) else getattr(message, "id", None)
        placed.extend(system(instruction) for instruction in by_turn.pop(turn_id, []) if turn_id)
    unplaced = {id(instruction) for waiting in by_turn.values() for instruction in waiting}
    leading = [
        system(instruction)
        for instruction in instructions
        if not instruction.get("after") or id(instruction) in unplaced
    ]
    return [*leading, *notes_after_results(placed)]


def _requests_as_sent(conversation: list[dict[str, Any]], agent: Agent) -> list[dict[str, Any]]:
    """The conversation with each earlier request as CrewAI sent it when it was the turn's request.

    CrewAI sends a turn's request, the newest user message, in its task framing (`\\nCurrent Task:
    ...`), and every earlier message as it is. So the person's first message went to the model
    framed on every step of its turn, and plain on every turn after, and everything after it was
    sent after a different message: a carried thinking block is bound to what came before it, so
    Anthropic dropped every one on the next turn (aimock's prefix check showed it), and the prompt
    cache missed from that message on (both, https://platform.claude.com/docs/en/build-with-claude/
    preserved-thinking/prefix-checks). Each earlier request goes in the framing it was sent in,
    built from the same template CrewAI frames this turn's request with.
    """
    # The person's requests only: a note OpenBot added in their role (shared/app_note.py) was never
    # a turn's request, so it is never framed as one.
    users = [at for at, message in enumerate(conversation) if is_person_message(message)]
    if len(users) < 2:
        return conversation
    prompt, _, _ = agent._build_execution_prompt(agent.tools or [])
    # The request's own template, as CrewAI's executor reads it (`prompt["user"]`).
    try:
        framing = prompt["user"]
    except (KeyError, TypeError):
        framing = None
    if not isinstance(framing, str) or "{input}" not in framing:
        # No system prompt, or a template of the person's own: CrewAI then sends the request in
        # the one prompt, and the history as it is.
        return conversation
    sent = list(conversation)
    for at in users[:-1]:
        message = sent[at]
        if isinstance(message.get("content"), str):
            sent[at] = {**message, "content": framing.replace("{input}", message["content"])}
    return sent


def _agent(tools: list[CallerTool]) -> Agent:
    """The Bot, as a CrewAI Agent, for one turn.

    Its role, goal and backstory defer to the server's instructions, which follow CrewAI's own
    system prompt as system messages of their own: they already say who the Bot is, and a role
    invented here would only compete with them.
    """
    return Agent(
        role=ROLE,
        goal=GOAL,
        backstory=BACKSTORY,
        llm=_llm(),
        tools=tools,
        allow_delegation=False,
        verbose=False,
    )


class OpenBotAgentFlow(Flow[OpenBotConversationState]):
    """The Agent's conversational session, the shape CrewAI gives `Agent(conversational=True)`.

    Every turn takes the `converse` route; there is nothing to route between. The Agent is built
    for the turn from the run's own instructions and tools, so two Bots, or two runs of one, never
    share one.
    """

    _standalone_agent: ClassVar[bool] = True
    conversational: ClassVar[bool] = True
    conversational_config: ClassVar[ConversationConfig] = ConversationConfig(
        defer_trace_finalization=False
    )
    _skip_auto_memory = True

    def route_turn(self, context: dict[str, Any]) -> str:
        return "converse"

    @listen("converse")
    async def converse_turn(self):
        conversation = _with_instructions(self.state.messages, self.state.openbot_instructions)
        if not any(message.get("role") != "system" for message in conversation):
            raise ValueError("A turn needs at least one message")
        model = _model()
        # Each step with only the words the model said (shared/empty_turns.py).
        conversation = without_empty_turns(_with_request_media(conversation))
        conversation = _signed_calls(
            _for_provider(conversation, bot_settings("agent-crewai").provider), model
        )
        hand_back = HandBack()
        tools = _caller_tools(self.state.openbot_caller_tools, hand_back)
        agent = _agent(tools)
        conversation = _requests_as_sent(conversation, agent)
        with (
            self._conversation_streaming_enabled(agent.llm),
            _handing_back(agent, tools),
            _listening(agent) as words,
        ):
            # CrewAI keeps every message but the newest user message as history, with its role and
            # in its place, after its own system prompt: the server's instructions lead it.
            result = await agent.kickoff_async(messages=conversation)
        calls = hand_back.calls(result.messages, tools)
        if calls:
            # The turn's reply asks the caller to run its tools, and the run ends there. With the
            # words the model said in that step, if it said any: a line on a long job is how the
            # person hears from it.
            said = _text(_calling_step(result.messages).get("content")).strip() or words.last_said()
            self._reply(said, tool_calls=calls)
            return None
        if hand_back.names:
            # A caller's tool ran, so the turn's answer is the stand-in's, and no call it made could
            # be matched to a tool to hand back. The run fails rather than tell the person that.
            raise RuntimeError(
                f"The model called {', '.join(hand_back.names)}, and the call could not be handed back"
            )
        self._reply(result.raw)
        return result

    def _reply(self, content: str | None, **fields: Any) -> None:
        """The turn's reply, appended the way `append_assistant_message` does, with an id.

        One id for the run, so every snapshot the run sends after it agrees on which message it is.
        """
        object.__setattr__(self, "_assistant_reply_appended", True)
        self.state.messages.append(
            OpenBotConversationMessage(
                id=str(uuid4()), role="assistant", content=content, **fields
            )
        )
        self._emit_conversation_message_added(
            role="assistant", content=content, message_index=len(self.state.messages) - 1
        )


app = FastAPI()
# Each run's model calls carry its own gateway token, in its organization. See run_model_key.py.
app.add_middleware(RunModelKey)
# CrewAI's state takes no reasoning row: the thread it is given has none (reasoning_wire.py).
app.add_middleware(reasoning_wire.ThreadForTheModel)
# And each step's reasoning, read from the thread and written to it. See reasoning_wire.py.
app.add_middleware(reasoning_wire.ReasoningCarry)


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


add_crewai_flow_fastapi_endpoint(app, OpenBotAgentFlow(), "/", conversational=True)

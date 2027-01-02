"""The model's reasoning, carried with the step it belongs to from one run to the next.

WHY. A step that ends at a call the caller owns ends the run; the caller runs the call and sends the
whole thread back, and the next step is built from that thread. ag-ui-langgraph rebuilds a step from
the thread's words and calls alone, so every step after the first was sent without the reasoning
that planned it, and worked its plan out again (2.6x the time on GPT-6.1 Sol and 2.2x on Claude
Opus 5.5, measured live on 11 Dec 2026 with the TypeScript engine). Inside one run the graph's own
state keeps the model's message whole, so a deployment tool's loop always had it; across runs it
was lost.

HOW, THE AG-UI WAY, in the one format every OpenBot engine writes and reads
(`shared/reasoning_carry.py`, the twin of agent-langgraph-ts's `reasoning.ts`): after a step, a
REASONING_ENCRYPTED_VALUE on the step's assistant message (`subtype: "message"`), which AG-UI says a
consumer stores with the message and returns unmodified (https://docs.ag-ui.com/spec/draft/events/reasoning);
the snapshot the run ends with restates it, and every value the thread came with, or the caller would
lose them. On read, a value goes back in the provider's native form only to the family the run's
route carries (`shared/model-call-policy.json`, `reasoning.carry`), and only to a model of the same
maker as the model that wrote it (Anthropic, OpenAI, xAI, Google: the maker, not the wire, so
Grok's and GPT's items never meet though both are Responses items). Another provider's or another
engine's value is never sent on (AG-UI: a consumer "MUST NOT feed an encryptedValue to anything but
the producer that issued it").

A MODEL CHANGE INSIDE ONE PROVIDER SENDS IT BACK, as the providers ask: the provider drops what the
new model can't read, with no error. Anthropic: keep sending the whole conversation; a block the new
model or account can't use "never causes an error. The API drops it for that request and doesn't
bill it", and is read again on a switch back; don't keep a separate history per model
(https://platform.claude.com/docs/en/build-with-claude/preserved-thinking, read 12 Dec 2026).
OpenAI: "Persisted reasoning can be reused only within the same model family"; on a switch "the API
omits incompatible reasoning", and a more capable model in the same family keeps it
(https://developers.openai.com/api/docs/guides/reasoning, read 12 Dec 2026).

- Anthropic: the step's content as Claude answered it, thinking blocks and signatures unchanged
  (https://platform.claude.com/docs/en/build-with-claude/thinking-tool-workflows), with each call's
  input the thread's own; and on a model with preserved thinking, the documented control that drops
  a block whose prefix changed rather than refusing the request (`install_thinking_binding`).
- OpenAI Responses (an API key, or a ChatGPT plan): stateless (`store: false`) with each reasoning
  item's encrypted content asked for and handed back before the step's words and calls, as Codex
  does (https://openai.com/index/unrolling-the-codex-agent-loop/).
- Gemini: its thought signature travels on each call, as before (thought_signatures.py).
- Chat Completions hands no reasoning back, so a model on it carries none.

`reasoning` rows (ag-ui-langgraph's own display rows) stay out of what the model is sent
(whole_thread.py): they say nothing of which provider sealed them.
"""

from __future__ import annotations

import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

# No framework import at the top, as in main.py: this module is imported to read a deployment's
# provider configuration in places that install no provider package at all.
# The format and the provider table every engine shares, one level above this Bot (and above
# /app/src in the image).
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from reasoning_carry import (  # noqa: E402
    anthropic_content,
    artefact,
    binds_thinking,
    bot_route,
    commentary_text,
    family_for,
    install_thinking_binding,
    read_artefact,
    responses_include,
    responses_stateless,
    route_at,
    same_model,
)
from progress_update import WORKING_PHASE  # noqa: E402
from model_call_policy import family_of, route_policy  # noqa: E402


def same_maker(wrote: str | None, asked: str | None) -> bool:
    """Whether two models are made by one provider (Claude, GPT, Grok, Gemini), by the provider
    table's families; a model no family names counts only as itself."""
    first, second = family_of(wrote), family_of(asked)
    if first and second:
        return first == second
    return same_model(wrote, asked)


def carried(value: Any, family: str | None, model: str) -> list[dict[str, Any]] | None:
    """The parts of a step's value to send back to the run's model, or None to send the step as it
    is: only a value in this engine's format, of the run's family, written by a model of the run's
    model's maker. The provider drops what this model can't read."""
    parsed = read_artefact(value)
    if parsed is None or family is None or parsed["family"] != family:
        return None
    if not same_maker(parsed.get("model"), model):
        return None
    parts = [part for part in parsed["parts"] if isinstance(part, dict)]
    if family == "responses":
        # Its reasoning items, and the lines it marked as commentary, in order.
        parts = [part for part in parts if part.get("type") == "reasoning" or commentary_text(part)]
    return parts or None


def working_words(value: Any) -> str:
    """The lines a step's value carries that the model marked as commentary, as words.

    They are the model's words, so a model of another maker is sent them too: as words ahead of the
    step's own, as every model was before the lines were marked (agent-langgraph-ts `withReasoning`).
    """
    parsed = read_artefact(value)
    if parsed is None:
        return ""
    return "".join(commentary_text(part) for part in parsed["parts"])


@dataclass
class ReasoningCarry:
    """A run's reasoning: what the thread brought, by message id, and the run's model's family."""

    # Every assistant message's `encryptedValue` the thread came with, by message id: read back where
    # it is the run's family's, and restated in the snapshot whatever it is.
    thread: dict = field(default_factory=dict)
    # The values this run's steps issued, by the public id of their message.
    issued: dict = field(default_factory=dict)
    # The run's model as last built: its family (`anthropic`, `responses` or None), its id, and
    # whether its Claude calls carry the thinking-binding control.
    family: str | None = None
    model: str = ""
    binds: bool = False


def from_thread(messages) -> dict[str, str]:
    """The `encryptedValue` each assistant message in an AG-UI thread carries, by message id."""
    return {
        message.id: message.encrypted_value
        for message in messages
        if getattr(message, "role", None) == "assistant"
        and isinstance(getattr(message, "encrypted_value", None), str)
        and message.encrypted_value
    }


def _model_id(model) -> str:
    name = getattr(model, "model_name", None) or getattr(model, "model", None)
    return name if isinstance(name, str) else ""


def openai_route(model: str) -> dict[str, Any]:
    """The route an OpenAI-compatible client is called on: OpenAI's own row with no base URL and
    behind OpenBot's model gateway, else the row for the address."""
    return bot_route("openai", model)


def responses_kwargs(route: dict[str, Any]) -> dict[str, Any]:
    """What a Responses client is given to carry reasoning stateless, where the route carries it as
    an encrypted item: nothing kept at the provider, each item's encrypted content given back."""
    include = responses_include(route)
    return {
        **({"store": False} if responses_stateless(route) else {}),
        **({"include": include} if include else {}),
    }


def route_of(model) -> tuple[dict[str, Any] | None, str]:
    """The provider-table route a chat model calls, and the API it speaks there."""
    try:
        from langchain_openai.chat_models.codex import _ChatOpenAICodex
    except ImportError:  # pragma: no cover - the plan's client ships with langchain-openai
        _ChatOpenAICodex = None
    if _ChatOpenAICodex is not None and isinstance(model, _ChatOpenAICodex):
        return route_policy("chatgpt-plan"), "responses"
    try:
        from langchain_anthropic import ChatAnthropic
    except ImportError:
        ChatAnthropic = None
    if ChatAnthropic is not None and isinstance(model, ChatAnthropic):
        address = getattr(model, "anthropic_api_url", None)
        return route_at("anthropic", _model_id(model), address), "anthropic"
    from langchain_openai import ChatOpenAI

    if isinstance(model, ChatOpenAI):
        address = getattr(model, "openai_api_base", None)
        api = "responses" if getattr(model, "use_responses_api", None) is True else "chat"
        return route_at("openai", _model_id(model), address), api
    return None, ""


def for_model(carry: ReasoningCarry, model) -> None:
    """Note the run's model as built for this step: its family, its id, whether it binds thinking."""
    route, api = route_of(model)
    carry.family = family_for(route, api) if route else None
    carry.model = _model_id(model)
    carry.binds = bool(route) and carry.family == "anthropic" and binds_thinking(route, carry.model)


def value_of(message, carry: ReasoningCarry, spoken: bool = False) -> str | None:
    """The reasoning value of one finished step, as the model answered it, or None.

    `spoken`: the step ended the turn on its commentary alone, said as its words (working_lines.py),
    so its words carry that line and the value doesn't carry it a second time."""
    from langchain_core.messages import AIMessage

    if not isinstance(message, AIMessage) or not isinstance(message.content, list):
        return None
    content = message.content
    if spoken:
        content = [
            block
            for block in content
            if not (isinstance(block, dict) and block.get("type") == "text")
        ]
    return artefact(carry.family, carry.model, content)


def said_of(message) -> str:
    """A step's words: its content as a string, or its `text` parts."""
    content = getattr(message, "content", None)
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    return "".join(
        part.get("text", "")
        for part in content
        if isinstance(part, dict) and part.get("type") == "text"
    )


def with_reasoning(messages, carry: ReasoningCarry):
    """The messages, each step the thread brought a value of the run's family for sent back with its
    reasoning, in the provider's own form, its commentary lines marked as the model marked them.
    Every other message as it is, less reasoning, with any commentary lines as words ahead of its
    own."""
    if not carry.thread:
        return messages
    from langchain_core.messages import AIMessage

    result = []
    for message in messages:
        value = carry.thread.get(message.id) if isinstance(message, AIMessage) else None
        parts = carried(value, carry.family, carry.model) if value else None
        if parts is None:
            # Another maker's step: its reasoning stays, and its working lines go as words.
            working = working_words(value) if value else ""
            if working:
                message = message.model_copy(update={"content": working + said_of(message)})
            result.append(message)
            continue
        calls = message.tool_calls or []
        if carry.family == "anthropic":
            content = anthropic_content(
                parts,
                [{"id": call["id"], "name": call["name"], "input": call["args"]} for call in calls],
            )
        else:
            said = said_of(message)
            content = [
                *(_as_block(part) for part in parts),
                *([{"type": "text", "text": said}] if said else []),
            ]
        result.append(message.model_copy(update={"content": content}))
    return result


def _as_block(part: dict[str, Any]) -> dict[str, Any]:
    """A carried Responses part as langchain-openai sends it: a reasoning item as it is, and a
    commentary message as a text block with its mark, which it sends as a message item with its
    `phase`."""
    text = commentary_text(part)
    if not text:
        return part
    return {"type": "text", "text": text, "annotations": [], "phase": WORKING_PHASE}


def in_snapshot(snapshot, carry: ReasoningCarry):
    """The snapshot, each assistant message restating its value: one this run issued for it, else
    the one the thread brought. A snapshot that leaves a value out withdraws it (AG-UI).

    And no `reasoning` row with a sealed value of its own. ag-ui-langgraph gives each display row the
    provider's raw value (OpenAI's encrypted content, Claude's signature), with nothing to say whose
    it is: the shape that once sent Claude's signature to OpenAI. The step's reasoning travels on its
    message instead, so the row keeps its words and the value is withdrawn."""
    values = {**carry.thread, **carry.issued}
    messages = []
    for message in snapshot.messages:
        role = getattr(message, "role", None)
        value = values.get(message.id) if role == "assistant" else None
        if value and getattr(message, "encrypted_value", None) != value:
            message = message.model_copy(update={"encrypted_value": value})
        elif role == "reasoning" and getattr(message, "encrypted_value", None):
            message = message.model_copy(update={"encrypted_value": None})
        messages.append(message)
    return snapshot.model_copy(update={"messages": messages})


def own_value(event, carry: ReasoningCarry) -> bool:
    """Whether a REASONING_ENCRYPTED_VALUE goes on: a step's value this engine issued for its
    message, or a call's (Gemini's thought signature). Not ag-ui-langgraph's raw value on a display
    row, which names no provider (see `in_snapshot`)."""
    if getattr(event, "subtype", None) != "message":
        return True
    return carry.issued.get(getattr(event, "entity_id", None)) == getattr(
        event, "encrypted_value", None
    )


def install(current) -> None:
    """Every Claude call a run makes on a route that binds thinking asks for the control that drops
    a thinking block whose prefix changed, never refusing the request (shared/reasoning_carry.py).
    `current()` is the run in progress."""
    install_thinking_binding(lambda: current().reasoning.binds)

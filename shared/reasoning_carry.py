"""The model's reasoning, carried with the step it belongs to from one run to the next, for the
Python Bots.

The twin of `agent-langgraph-ts/src/reasoning.ts` and `thinking-binding.ts`: one format, so a thread
can move between engines. Why it exists is written there once. In short: every step of a turn is a
run of its own (the run ends at the step's calls, the server runs them and sends the whole thread
back), and a step sent back without the reasoning that planned it works its plan out again. Measured
live on 11 Dec 2026: 2.6x the time on GPT-6.1 Sol and 2.2x on Claude Opus 5.5.

THE WIRE, THE AG-UI WAY (https://docs.ag-ui.com/spec/draft/events/reasoning): after a step, a
`REASONING_ENCRYPTED_VALUE` with `subtype: "message"`, `entityId` the step's assistant message id,
and `encryptedValue` this module's JSON:
    {"format": "openbot.reasoning/1", "family": "anthropic" | "responses", "model": "<id>",
     "parts": [...]}
  - anthropic: the step's content blocks in order: thinking `{type, thinking, signature}`,
    redacted_thinking `{type, data}`, text `{type, text}`, tool_use `{type, id, name, input: ""}`
    (a call's input is the thread's own, from its `toolCalls`).
  - responses: the step's reasoning items `{type: "reasoning", id, summary, encrypted_content}`, and
    each message the model marked as about its work, as the Responses API's own item `{type:
    "message", role: "assistant", content: [{type: "output_text", text, annotations: []}], phase:
    "commentary"}`, in the order the step gave them. The line is said to the person as a progress
    line, not as the step's words, so it goes back to the model here, as it wrote it: "If you replay
    assistant history manually, preserve each original `phase` value"
    (developers.openai.com/api/docs/guides/reasoning). As agent-langgraph-ts's `withWorkingLines`.
A consumer stores it on the message and returns it unmodified; a message a snapshot restates carries
it again. On read it goes back in the provider's native form only when its family is the run's (and,
for responses, the model is the same): AG-UI says an encryptedValue "MUST NOT" go to anything other
than the producer that issued it. Gemini keeps its thought signature on each call
(`subtype: "tool-call"`, `gemini_signatures.py`), as before.

WHICH FAMILY A RUN'S MODEL IS ON comes from the provider table (`model_call_policy.route_for`, row
field `reasoning.carry`): `encrypted_item` on the Responses API, `signed_block` on Anthropic's
Messages API. Behind OpenBot's model gateway the row is the provider's own (the gateway hands the
call on to that provider's API); with a key, the row for the address it dials. A Claude client
speaks Anthropic's Messages API wherever it is pointed, so it takes Anthropic's row (`routeAt` in
`agent-langgraph-ts/src/models.ts`).

THE THINKING-BINDING CONTROL. On the Claude models with preserved thinking (Fable 5.1 and 5.2,
Mythos 5.1 and 5.2, Opus 5.5 and 5.6, Sonnet 5.5 and 5.6, Haiku 5.5) each thinking block sent
back is checked against everything before it (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks).
None of these engines is append-only yet (a framework may rebuild `system` or `tools` per run), so on
a route that says `history_before_must_be_unchanged` each request asks for
`thinking.block_binding.prefix_mismatch_behavior: "drop_block"` with the beta
`thinking-binding-controls-2026-08-01`: a block whose prefix changed is dropped, never refused.
`with_thinking_binding` applies it at the HTTP request, where every framework's Anthropic client
ends up, as `run_model_key.py` puts a run's key in.
"""

from __future__ import annotations

import json
import re
from typing import Any, Iterable
from urllib.parse import urlsplit

from model_call_policy import family_of, route_for, route_policy
from progress_update import WORKING_PHASE, is_working_phase

REASONING_FORMAT = "openbot.reasoning/1"
FAMILIES = ("anthropic", "responses")

THINKING_BINDING_BETA = "thinking-binding-controls-2026-08-01"
BLOCK_BINDING = {"prefix_mismatch_behavior": "drop_block"}

# OpenBot's model gateway, wherever the server is: a base URL with this path is the gateway.
GATEWAY_PATH = "/api/model-provider/"

_PRESERVES_THINKING = re.compile(
    r"(?:^|[^a-z0-9])claude-(?:fable-5-[12]|mythos-5-[12]|opus-5-[56]|sonnet-5-[56]|haiku-5-5)"
    r"(?!-\d{1,2}(?:\D|$))(?![a-z0-9.])"
)


def preserves_thinking(model: str | None) -> bool:
    """Whether this Claude model checks each thinking block sent back against what came before it.

    Matched by id after a `provider:` or `anthropic/` prefix, in a gateway's dotted spelling, with a
    date or version after it, never a later minor version (`preservesThinking` in thinking-binding.ts).
    """
    model_id = re.sub(r"(\d)\.(\d)", r"\1-\2", (model or "").strip().lower())
    return bool(_PRESERVES_THINKING.search(model_id))


def via_gateway(base_url: str | None) -> bool:
    return GATEWAY_PATH in (base_url or "")


def route_at(provider: str, model: str, base_url: str | None) -> dict[str, Any]:
    """The provider-table row a model is called on (`routeAt` in agent-langgraph-ts/src/models.ts).

    Behind OpenBot's gateway, the provider's own row; with a key, the row for the address it dials,
    or the provider's own where it names none. A Claude client takes Anthropic's row wherever it is
    pointed.
    """
    address = None if via_gateway(base_url) else ((base_url or "").strip() or None)
    route = route_for(provider=provider, model=model, base_url=address)
    if provider == "anthropic" and route["wire"] not in (
        "anthropic.messages",
        "bedrock.invoke_anthropic",
    ):
        return route_policy("anthropic-api")
    return route


def bot_route(provider: str, model: str, env: Any = None) -> dict[str, Any]:
    """The route a Bot's model is on, from the address its provider's SDK reads from the environment:
    `ANTHROPIC_BASE_URL` for Claude's client, `OPENAI_BASE_URL` for OpenAI's (and every
    OpenAI-compatible endpoint), none for any other provider's own client."""
    import os

    environ = os.environ if env is None else env
    if provider == "anthropic":
        base_url = environ.get("ANTHROPIC_BASE_URL")
    elif provider in ("openai", "", None):
        base_url = environ.get("OPENAI_BASE_URL")
    else:
        base_url = None
    return route_at(provider or "openai", model, base_url)


def family_for(route: dict[str, Any], api: str) -> str | None:
    """Whose reasoning a run's model writes, where it is carried on the step's message.

    `api` is the API the framework's client actually calls: `anthropic` (Messages), `responses` or
    `chat` (Chat Completions, which hands no reasoning back). Gemini's travels on its calls.
    """
    carry = (route.get("reasoning") or {}).get("carry")
    if carry == "signed_block" and api == "anthropic":
        return "anthropic"
    if carry == "encrypted_item" and api == "responses":
        return "responses"
    return None


def responses_include(route: dict[str, Any]) -> list[str]:
    """What a stateless Responses call asks to be given back (`include`), as the route says."""
    reasoning = route.get("reasoning") or {}
    if reasoning.get("carry") != "encrypted_item":
        return []
    include = reasoning.get("include")
    if isinstance(include, list):
        return [str(item) for item in include]
    return ["reasoning.encrypted_content"] if reasoning.get("field") == "encrypted_content" else []


def responses_stateless(route: dict[str, Any]) -> bool:
    """Whether the route keeps nothing at the provider (`store: false`)."""
    reasoning = route.get("reasoning") or {}
    return reasoning.get("carry") == "encrypted_item" and reasoning.get("store") is False


def binds_thinking(route: dict[str, Any], model: str | None) -> bool:
    """Whether a run's Claude calls carry the thinking-binding control."""
    reasoning = route.get("reasoning") or {}
    return bool(reasoning.get("history_before_must_be_unchanged")) and preserves_thinking(model)


# --- The artefact -------------------------------------------------------------------------------


def _get(block: Any, key: str) -> Any:
    if isinstance(block, dict):
        return block.get(key)
    return getattr(block, key, None)


def anthropic_part(block: Any) -> dict[str, Any] | None:
    """A block of Claude's content as it is sent back: its own fields, nothing a library added."""
    kind = _get(block, "type")
    if kind == "thinking":
        thinking = _get(block, "thinking")
        signature = _get(block, "signature")
        return {
            "type": "thinking",
            "thinking": thinking if isinstance(thinking, str) else "",
            "signature": signature if isinstance(signature, str) else "",
        }
    if kind == "redacted_thinking":
        return {"type": "redacted_thinking", "data": _get(block, "data")}
    if kind == "text":
        text = _get(block, "text")
        return {"type": "text", "text": text} if isinstance(text, str) and text else None
    if kind == "tool_use":
        call_id = _get(block, "id")
        if not isinstance(call_id, str):
            return None
        return {"type": "tool_use", "id": call_id, "name": _get(block, "name"), "input": ""}
    return None


def reasoning_item(item: Any) -> dict[str, Any] | None:
    """A Responses reasoning item as it is sent back, stateless: with its encrypted content."""
    if _get(item, "type") != "reasoning":
        return None
    encrypted = _get(item, "encrypted_content")
    if not isinstance(encrypted, str) or not encrypted:
        return None
    summary = _get(item, "summary")
    item_id = _get(item, "id")
    return {
        "type": "reasoning",
        **({"id": item_id} if isinstance(item_id, str) else {}),
        "summary": [
            {key: value for key, value in (s if isinstance(s, dict) else dict(s)).items() if key != "index"}
            for s in (summary or [])
            if isinstance(s, dict) or hasattr(s, "items")
        ]
        if isinstance(summary, list)
        else [],
        "encrypted_content": encrypted,
    }


def commentary_item(text: str) -> dict[str, Any]:
    """A line the model marked as about its work, as the Responses API's own message item."""
    return {
        "type": "message",
        "role": "assistant",
        "content": [{"type": "output_text", "text": text, "annotations": []}],
        "phase": WORKING_PHASE,
    }


def commentary_text(part: Any) -> str:
    """The words of a kept commentary item, or "" for any other part."""
    if _get(part, "type") != "message" or not is_working_phase(_get(part, "phase")):
        return ""
    content = _get(part, "content")
    return "".join(
        text
        for piece in (content if isinstance(content, list) else [])
        if isinstance(text := _get(piece, "text"), str)
    )


def responses_parts(parts: Iterable[Any]) -> list[dict[str, Any]]:
    """A Responses step's reasoning items and commentary messages, in its order.

    A text block the model marked as commentary (langchain-openai keeps the mark as the block's
    `phase`, and a mark holds for the text after it until the next) becomes its message item.
    """
    kept: list[dict[str, Any]] = []
    phase = None
    for part in parts:
        if isinstance(part, dict) and "phase" in part:
            phase = part.get("phase")
        if _get(part, "type") == "message":
            text = commentary_text(part)
            if text:
                kept.append(commentary_item(text))
            continue
        text = _get(part, "text")
        if _get(part, "type") == "text" and is_working_phase(phase):
            if isinstance(text, str) and text:
                kept.append(commentary_item(text))
            continue
        item = reasoning_item(part)
        if item is not None:
            kept.append(item)
    return kept


def artefact(family: str | None, model: str, parts: Iterable[Any]) -> str | None:
    """The reasoning value of one step, or None where the step carries none.

    anthropic: the step's content in order, when it thought. responses: its reasoning items, each
    with its encrypted content, and its commentary messages, in order.
    """
    if family == "anthropic":
        kept = [p for p in (anthropic_part(b) for b in parts) if p is not None]
        if not any(p["type"] in ("thinking", "redacted_thinking") for p in kept):
            return None
    elif family == "responses":
        kept = responses_parts(parts)
        if not kept:
            return None
    else:
        return None
    return json.dumps(
        {"format": REASONING_FORMAT, "family": family, "model": model, "parts": kept},
        ensure_ascii=False,
        separators=(",", ":"),
    )


def read_artefact(value: Any) -> dict[str, Any] | None:
    """A reasoning value this format wrote, read; None for anything else (another producer's)."""
    if not isinstance(value, str) or not value.startswith("{"):
        return None
    try:
        parsed = json.loads(value)
    except ValueError:
        return None
    if (
        not isinstance(parsed, dict)
        or parsed.get("format") != REASONING_FORMAT
        or parsed.get("family") not in FAMILIES
        or not isinstance(parsed.get("parts"), list)
    ):
        return None
    return parsed


def same_model(a: str | None, b: str | None) -> bool:
    """Two names for one model: a gateway's `provider:` or `org/` prefix and dotted spelling aside."""

    def bare(name: str | None) -> str:
        last = re.split(r"[:/]", (name or "").strip().lower())[-1]
        return re.sub(r"(\d)\.(\d)", r"\1-\2", last)

    return bare(a) == bare(b)


# Who made a model, by its family in the provider table (`model_call_policy.family_of`). A provider
# is the model's maker, not the wire: xAI and OpenAI both answer on the Responses API, and never
# read each other's reasoning; Claude on Bedrock and on Anthropic's API are one maker.
_MAKERS = {"claude": "anthropic", "gpt": "openai", "grok": "xai", "gemini": "google"}


def maker_of(model: str | None) -> str | None:
    """The provider that made a model (`anthropic`, `openai`, `xai`, `google`), if the table knows."""
    return _MAKERS.get(family_of(model) or "")


def same_maker(a: str | None, b: str | None) -> bool:
    """Whether two models come from one provider. A model the table cannot place matches only
    itself."""
    maker_a, maker_b = maker_of(a), maker_of(b)
    if maker_a and maker_b:
        return maker_a == maker_b
    return same_model(a, b)


def carried(value: Any, family: str | None, model: str) -> list[dict[str, Any]] | None:
    """The parts of a step's value to send back to the run's model, or None to send the step as is.

    WHEN A THREAD'S BOT CHANGES MODEL, reasoning goes back only within the provider that made the
    model that wrote it:
    - Across providers (Claude to GPT, GPT to Claude, OpenAI to xAI): never. AG-UI: a value "MUST
      NOT" go to anything other than the producer that issued it.
    - Within a provider (GPT model A to GPT model B, Claude Opus to Claude Sonnet): sent back, and
      the provider drops what the new model cannot read, with no error, as each documents:
      Anthropic (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking, "Switch
      models and back": don't strip it, a switch back reads it again), OpenAI
      (https://developers.openai.com/api/docs/guides/reasoning: incompatible reasoning is omitted)
      and Google (https://docs.cloud.google.com/vertex-ai/generative-ai/docs/thought-signatures).
    So a value is read back only for the run's wire family and the same maker.
    """
    parsed = read_artefact(value)
    if parsed is None or family is None or parsed["family"] != family:
        return None
    if not same_maker(parsed.get("model"), model):
        return None
    if family == "responses":
        # Its reasoning items, and each line the model marked as about its work, as it wrote it.
        items = [
            p
            for p in parsed["parts"]
            if isinstance(p, dict) and (p.get("type") == "reasoning" or commentary_text(p))
        ]
        return items or None
    return [p for p in parsed["parts"] if isinstance(p, dict)] or None


def anthropic_content(
    parts: list[dict[str, Any]], calls: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Claude's content as it answered, with every call's input the thread's own.

    `calls` are the step's calls as the thread holds them now ({id, name, input}). A call the thread
    no longer holds is left out; one the artefact did not record is added after, as the thread has it.
    """
    by_id = {call["id"]: call for call in calls}
    content: list[dict[str, Any]] = []
    placed: set[str] = set()
    for part in parts:
        if part.get("type") == "tool_use":
            call = by_id.get(part.get("id"))
            if call is None:
                continue
            placed.add(call["id"])
            content.append({"type": "tool_use", "id": call["id"], "name": call["name"], "input": call["input"]})
        else:
            content.append(dict(part))
    for call in calls:
        if call["id"] not in placed:
            content.append({"type": "tool_use", "id": call["id"], "name": call["name"], "input": call["input"]})
    return content


# --- The event ----------------------------------------------------------------------------------


def encrypted_value_event(message_id: str, value: str) -> dict[str, Any]:
    """The AG-UI event that hands a step's reasoning to the caller, as a dict of its wire fields."""
    return {
        "type": "REASONING_ENCRYPTED_VALUE",
        "subtype": "message",
        "entityId": message_id,
        "encryptedValue": value,
    }


# --- The thinking-binding control, at the HTTP request -----------------------------------------

_binding_refused: set[str] = set()


def _anthropic_messages(url: str) -> bool:
    return urlsplit(url).path.rstrip("/").endswith("/v1/messages")


def bound_body(url: str, content: bytes | None, headers: Any) -> tuple[bytes, str] | None:
    """A Messages request with the binding control on its thinking, and the beta header value to
    send, or None to send it as built.

    Only on a model with preserved thinking, whose thinking is on (adaptive or enabled: Anthropic
    refuses the control where thinking is off), at an address that has not refused it. A request
    that says nothing of thinking is asked adaptively, which is what every model with preserved
    thinking (all Claude 5 and later) does when none is sent, so the request is the same
    (`thinksByDefault` in agent-langgraph-ts/src/models.ts says it outright for the same reason).
    """
    if not content or not _anthropic_messages(url):
        return None
    address = f"{urlsplit(url).scheme}://{urlsplit(url).netloc}"
    if address in _binding_refused:
        return None
    try:
        body = json.loads(content)
    except ValueError:
        return None
    if not isinstance(body, dict) or not preserves_thinking(body.get("model")):
        return None
    thinking = body.get("thinking", {"type": "adaptive"})
    if not isinstance(thinking, dict) or thinking.get("type") not in ("adaptive", "enabled"):
        return None
    if thinking.get("block_binding") is not None:
        return None
    body["thinking"] = {**thinking, "block_binding": dict(BLOCK_BINDING)}
    betas = [b.strip() for b in (headers.get("anthropic-beta") or "").split(",") if b.strip()]
    if THINKING_BINDING_BETA not in betas:
        betas.append(THINKING_BINDING_BETA)
    return json.dumps(body).encode("utf-8"), ",".join(betas)


def refuses_binding(status: int, body: bytes) -> bool:
    """A proxy in front of Claude that does not take the beta or the field: a 4xx naming either."""
    if not 400 <= status < 500:
        return False
    text = body.decode("utf-8", "replace") if isinstance(body, (bytes, bytearray)) else str(body)
    return bool(re.search(r"thinking-binding-controls|block_binding|prefix_mismatch_behavior", text, re.I))


_installed = False


def install_thinking_binding(should_bind) -> None:
    """Every Claude call this process sends, on a route that binds thinking, asks for the control.

    `should_bind()` says whether this process's route binds (`binds_thinking`). A proxy that refuses
    the control is remembered for the life of the process, and the call is sent again without it.
    Idempotent.

    Call it at import, where the Bot is built, never lazily at a first request: a test that
    monkeypatches `AsyncClient.send` after it would have the wrapper replaced and then restored
    over, and the process would lose the control for good. A module that stands in for `httpx`
    without both `Client` and `AsyncClient` (a test's stub) is left as it is.
    """
    global _installed
    if _installed:
        return
    import importlib

    for name in ("httpx", "httpx2"):
        try:
            module = importlib.import_module(name)
        except ImportError:
            continue
        _patch(module, should_bind)
    _installed = True


def _bound(module, request, should_bind):
    if not should_bind():
        return None
    try:
        content = request.content
    except Exception:  # A streamed body, which no model call sends.
        return None
    made = bound_body(str(request.url), content, request.headers)
    if made is None:
        return None
    body, betas = made
    headers = [
        (key, value)
        for key, value in request.headers.multi_items()
        if key.lower() not in ("content-length", "transfer-encoding", "anthropic-beta")
    ]
    headers.append(("anthropic-beta", betas))
    return module.Request(
        request.method, request.url, headers=headers, content=body, extensions=request.extensions
    )


def _patch(module, should_bind) -> None:
    client, async_client = getattr(module, "Client", None), getattr(module, "AsyncClient", None)
    if client is None or async_client is None:
        return
    sync_send, async_send = client.send, async_client.send

    def send(self, request, *args, **kwargs):
        bound = _bound(module, request, should_bind)
        if bound is None:
            return sync_send(self, request, *args, **kwargs)
        response = sync_send(self, bound, *args, **kwargs)
        if 400 <= response.status_code < 500:
            response.read()
            if refuses_binding(response.status_code, response.content):
                _binding_refused.add(f"{request.url.scheme}://{request.url.netloc.decode()}")
                return sync_send(self, request, *args, **kwargs)
        return response

    async def asend(self, request, *args, **kwargs):
        bound = _bound(module, request, should_bind)
        if bound is None:
            return await async_send(self, request, *args, **kwargs)
        response = await async_send(self, bound, *args, **kwargs)
        if 400 <= response.status_code < 500:
            await response.aread()
            if refuses_binding(response.status_code, response.content):
                _binding_refused.add(f"{request.url.scheme}://{request.url.netloc.decode()}")
                return await async_send(self, request, *args, **kwargs)
        return response

    client.send = send
    async_client.send = asend

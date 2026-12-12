"""A Bot hands each step's reasoning back to the model, on every later step and the next turn.

The Python twin of `agent-langgraph-ts/test/reasoning-carry.test.ts`, for every Python harness:
each step is a run of its own, as OpenBot carries a turn. A run's events are applied to the thread
the way AG-UI's client applies them (`thread_after`), the calls it left are answered, and the next
run is sent that thread; then a second turn. What is checked is what the model provider receives, on
aimock (`fake_reasoning_provider`, `aimock.py`), which answers in each wire's own format and refuses
what the real APIs refuse: a thinking block Anthropic never signed, changed, or sent after a changed
conversation, and a stateless Responses request that sends a reasoning item back without the
encrypted content it was given.

Before: each later step was sent the earlier ones' words and calls alone, so it planned again from
nothing (2.6x slower on GPT-6.1 Sol and 2.2x on Claude Opus 5.5, measured live on 11 Dec 2026).
See `reasoning_carry.py` for the format.
"""

import base64
import json
from contextlib import contextmanager
from copy import deepcopy
from typing import Any, Iterator

from aimock import Aimock, aimock
from harness_contract import run_events
from reasoning_carry import THINKING_BINDING_BETA

WEATHER = {
    "name": "get_weather",
    "description": "Get the weather for a city.",
    "parameters": {
        "type": "object",
        "properties": {"city": {"type": "string", "description": "The city."}},
        "required": ["city"],
    },
}

# A three-step tool turn (two calls, then words), then a second turn's answer.
STEPS: list[dict[str, Any]] = [
    {"call": True},
    {"call": True},
    {"text": "Rain in Lima."},
    {"text": "Dry tomorrow."},
]

CLAUDE_MODEL = "claude-opus-5-5"
GPT_MODEL = "gpt-6.1-sol"


def reasoning_environment(family: str, base: str, model: str | None = None) -> dict[str, str]:
    """A Bot on `family`'s provider through OpenBot's model gateway at `base`, as Cloud runs it."""
    gateway = f"{base}/api/model-provider"
    if family == "anthropic":
        return {
            "BOT_PROVIDER": "anthropic",
            "BOT_MODEL": model or CLAUDE_MODEL,
            "ANTHROPIC_API_KEY": "contract-key",
            "ANTHROPIC_BASE_URL": f"{gateway}/anthropic",
            "OPENAI_API_KEY": "",
            "OPENAI_BASE_URL": "",
            "GOOGLE_API_KEY": "",
        }
    return {
        "BOT_PROVIDER": "openai",
        "BOT_MODEL": model or GPT_MODEL,
        "OPENAI_API_KEY": "contract-key",
        "OPENAI_BASE_URL": f"{gateway}/v1",
        "ANTHROPIC_API_KEY": "",
        "ANTHROPIC_BASE_URL": "",
        "GOOGLE_API_KEY": "",
    }


def opaque(label: str) -> str:
    """An opaque value as a provider gives one: base64, as Claude's signatures and OpenAI's
    encrypted content are.

    `sig-N` is the signature step N's fixture carries, exactly as aimock serves it. OpenAI's
    encrypted content is aimock's own (it names the reasoning item it was issued for), so `enc-N`
    stands for any of it: the base64 every value aimock issues starts with (the mark is 27 bytes,
    so its base64 is a prefix of each value's). `opaque("enc-1") not in sent` then holds only if no
    encrypted reasoning reached the request at all.
    """
    if label.startswith("enc-"):
        return base64.b64encode(ENCRYPTED_MARK.encode()).decode("ascii")
    return base64.b64encode(label.encode()).decode("ascii")


def label(value: Any) -> Any:
    """The label an opaque value was given: `sig-N` for the thinking signature step N's fixture
    carries (`opaque`), `enc-N` for the Nth encrypted reasoning aimock issued in this run (in the
    order requests send them back, `number_reasoning`), or the value as it is."""
    if not isinstance(value, str):
        return value
    if value in _NUMBERED:
        return _NUMBERED[value]
    try:
        return base64.b64decode(value, validate=True).decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        return value


# aimock issues OpenAI's encrypted reasoning itself; each value is numbered by when a request first
# sends it back, which is the order of the steps that were given it.
_NUMBERED: dict[str, str] = {}
ENCRYPTED_MARK = "aimock-encrypted-reasoning:"


def number_reasoning(requests: list[dict[str, Any]]) -> None:
    """Number each encrypted reasoning value and each call id the requests send back, in the order
    they are first sent: `enc-N`, `call_N`. A value aimock issued names the reasoning item it was
    issued for, which must be the item it comes back on."""
    _NUMBERED.clear()
    counts = {"enc": 0, "call": 0}

    def number(value: str, kind: str, form: str) -> None:
        if value not in _NUMBERED:
            counts[kind] += 1
            _NUMBERED[value] = form.format(counts[kind])

    for request in requests:
        for item in request["body"].get("input") or []:
            if not isinstance(item, dict):
                continue
            if item.get("type") == "reasoning" and isinstance(item.get("encrypted_content"), str):
                value = item["encrypted_content"]
                decoded = base64.b64decode(value).decode("utf-8", "replace")
                # Issued by aimock, for the item it comes back on when the client sends the item's
                # id (stateless, the encrypted content alone is enough: LiteLLM sends no id).
                assert decoded.startswith(ENCRYPTED_MARK), decoded
                assert item.get("id") in (None, decoded[len(ENCRYPTED_MARK) :]), (decoded, item.get("id"))
                number(value, "enc", "enc-{}")
            if item.get("type") == "function_call":
                # By the `call_id` aimock gave it, or by its item id, which LiteLLM's bridge sends
                # it back under.
                call = item.get("call_id") or item.get("id")
                if isinstance(call, str):
                    number(call, "call", "call_{}")


def offered_weather(body: dict[str, Any]) -> str | None:
    """The name the request offers the weather tool under, on any wire, or None.

    A framework may namespace a client tool (Claude Code: `mcp__ag_ui__get_weather`).
    """
    for tool in body.get("tools") or []:
        if not isinstance(tool, dict):
            continue
        function = tool.get("function")
        name = (function.get("name") if isinstance(function, dict) else None) or tool.get("name")
        if isinstance(name, str) and (name == "get_weather" or name.endswith("__get_weather")):
            return name
    return None


# The names a framework offers the weather tool under: as given, and as Claude Code offers a client
# tool (an MCP tool of the `ag_ui` server).
WEATHER_NAMES = ("get_weather", "mcp__ag_ui__get_weather")


def reasoning_fixtures(steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """aimock fixtures answering request N that offers the weather tool with step N, on any wire.

    Every step has reasoning of its own: on Anthropic's Messages API a thinking block signed
    `sig-N`, its text empty as Opus 5.5 gives it by default; on OpenAI's Responses API a reasoning
    item, with encrypted content when the request asks for it (`include`), as OpenAI sends it. A
    request that offers no weather tool is a framework's side request (Claude Code titles a session
    that way): answered in words, and neither a step nor in `requests`. A step `{"overloaded": True}`
    is refused 529 with Anthropic's `overloaded_error`, as Anthropic refuses a request when over
    capacity; a step `{"error": {...}, "status": N}` is refused with that error, in the wire's shape.
    """
    fixtures: list[dict[str, Any]] = []
    for name in WEATHER_NAMES:
        for index, step in enumerate(steps):
            number = index + 1
            # A step's reasoning text, where it gives one (`thinking`), so a test can tell whether
            # it was sent on as words: empty otherwise, as Opus 5.5 gives it by default.
            response: dict[str, Any] = {
                "reasoning": step.get("thinking", ""),
                "reasoningSignature": opaque(f"sig-{number}"),
            }
            if step.get("overloaded"):
                # Refused as Anthropic refuses a request when it is over capacity.
                response = {"error": {"type": "overloaded_error", "message": "Overloaded"}, "status": 529}
            elif step.get("error"):
                # Refused with the provider's own error: `{"error": {"type", "message"}, "status"}`.
                response = {"error": step["error"], "status": step.get("status", 400)}
            elif step.get("call"):
                response["toolCalls"] = [
                    {"id": f"toolu_{number}", "name": name, "arguments": json.dumps({"city": "Lima"})}
                ]
            else:
                response["content"] = step["text"]
            fixtures.append({"match": {"toolName": name, "sequenceIndex": index}, "response": response})
    fixtures.append({"match": {}, "response": {"content": "Weather in Lima"}})
    return fixtures


class _Received(list):
    """What the model provider received, read from aimock's journal when looked at: each request
    that offered the weather tool, with its path, body and headers as the client sent them, and,
    if aimock refused it as the real API would, `refused`."""

    def __init__(self, mock: Aimock):
        super().__init__()
        self._mock: Aimock | None = mock

    def _read(self) -> None:
        if self._mock is None:
            return
        rows = []
        for entry in self._mock.journal():
            path = str(entry.get("path") or "").split("?")[0]
            if not path.endswith(("/messages", "/responses", "/chat/completions")):
                continue
            body = entry.get("requestBody") or entry.get("body") or {}
            if offered_weather(body) is None:
                continue
            row = {
                "path": path,
                "body": body,
                "headers": {key.lower(): value for key, value in (entry.get("headers") or {}).items()},
            }
            status = (entry.get("response") or {}).get("status")
            if status != 200:
                row["refused"] = {"status": status}
            # Thinking aimock dropped as a changed conversation's (`drop_block`): sent, but not used.
            if entry.get("inputTransformations"):
                row["dropped"] = entry["inputTransformations"]
            rows.append(row)
        super().clear()
        super().extend(rows)

    def __iter__(self):
        self._read()
        return super().__iter__()

    def __len__(self) -> int:
        self._read()
        return super().__len__()

    def __getitem__(self, key):
        self._read()
        return super().__getitem__(key)

    def __eq__(self, other) -> bool:
        self._read()
        return list(super().__iter__()) == other


@contextmanager
def fake_reasoning_provider(steps: list[dict[str, Any]] = STEPS) -> Iterator[tuple[str, list[dict]]]:
    """Anthropic's Messages API and OpenAI's Responses API (and Chat Completions, which carries no
    reasoning), served by aimock (`aimock.py`) from `reasoning_fixtures(steps)`, strict: it refuses
    a thinking block it never signed, changed, or sent after a changed conversation, and a stateless
    Responses request that sends a reasoning item back without its encrypted content, as the real
    APIs do. Yields `(base_url, requests)`: each request's path, body, headers and, if refused, the
    refusal (`_Received`).
    """
    with aimock(reasoning_fixtures(steps)) as mock:
        received = _Received(mock)
        try:
            yield mock.url, received
        finally:
            # What it received stays readable once aimock has stopped.
            received._read()
            received._mock = None


# --- The thread, as AG-UI's client keeps it ------------------------------------------------------


def thread_after(messages: list[dict[str, Any]], events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The thread after a run, as `@ag-ui/client` applies the run's events to the input's messages.

    A MESSAGES_SNAPSHOT replaces the thread whole. A REASONING_ENCRYPTED_VALUE lands on the message
    (`subtype: "message"`) or the call (`"tool-call"`) it names, as `encryptedValue`.
    """
    thread = deepcopy(messages)

    def message(message_id: Any) -> dict[str, Any] | None:
        return next((m for m in reversed(thread) if m.get("id") == message_id), None)

    def call(call_id: Any) -> dict[str, Any] | None:
        for m in reversed(thread):
            for c in m.get("toolCalls") or []:
                if c.get("id") == call_id:
                    return c
        return None

    for event in events:
        kind = event.get("type")
        if kind == "MESSAGES_SNAPSHOT":
            thread = deepcopy(event.get("messages") or [])
        elif kind in ("TEXT_MESSAGE_START", "TEXT_MESSAGE_CHUNK"):
            found = message(event.get("messageId"))
            if found is None:
                found = {"id": event.get("messageId"), "role": event.get("role") or "assistant", "content": ""}
                thread.append(found)
            if kind == "TEXT_MESSAGE_CHUNK" and event.get("delta"):
                found["content"] = (found.get("content") or "") + event["delta"]
        elif kind == "TEXT_MESSAGE_CONTENT":
            found = message(event.get("messageId"))
            if found is not None:
                found["content"] = (found.get("content") or "") + (event.get("delta") or "")
        elif kind in ("TOOL_CALL_START", "TOOL_CALL_CHUNK"):
            existing = call(event.get("toolCallId"))
            if existing is None and (kind == "TOOL_CALL_START" or event.get("toolCallName")):
                parent = event.get("parentMessageId")
                owner = message(parent) if parent else None
                if owner is None or owner.get("role") != "assistant":
                    owner = {"id": parent or event.get("toolCallId"), "role": "assistant", "toolCalls": []}
                    thread.append(owner)
                existing = {
                    "id": event.get("toolCallId"),
                    "type": "function",
                    "function": {"name": event.get("toolCallName"), "arguments": ""},
                }
                owner.setdefault("toolCalls", []).append(existing)
            if kind == "TOOL_CALL_CHUNK" and existing is not None and event.get("delta"):
                existing["function"]["arguments"] += event["delta"]
        elif kind == "TOOL_CALL_ARGS":
            existing = call(event.get("toolCallId"))
            if existing is not None:
                existing["function"]["arguments"] += event.get("delta") or ""
        elif kind == "TOOL_CALL_RESULT":
            thread.append(
                {
                    "id": event.get("messageId"),
                    "role": "tool",
                    "toolCallId": event.get("toolCallId"),
                    "content": event.get("content"),
                }
            )
        elif kind == "REASONING_MESSAGE_START":
            thread.append({"id": event.get("messageId"), "role": "reasoning", "content": ""})
        elif kind == "REASONING_MESSAGE_CONTENT":
            found = message(event.get("messageId"))
            if found is not None:
                found["content"] = (found.get("content") or "") + (event.get("delta") or "")
        elif kind == "REASONING_ENCRYPTED_VALUE":
            target = call(event.get("entityId")) if event.get("subtype") == "tool-call" else message(event.get("entityId"))
            if target is not None:
                target["encryptedValue"] = event.get("encryptedValue")
    return thread


def pending_calls(thread: list[dict[str, Any]]) -> list[str]:
    """The ids of the calls in the thread that no tool message answers yet."""
    answered = {m.get("toolCallId") for m in thread if m.get("role") == "tool"}
    return [
        c["id"]
        for m in thread
        if m.get("role") == "assistant"
        for c in m.get("toolCalls") or []
        if c.get("id") not in answered
    ]


def _run(thread_id: str, run_id: str, messages: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "threadId": thread_id,
        "runId": run_id,
        "state": {},
        "messages": messages,
        "tools": [WEATHER],
        "context": [],
        "forwardedProps": {},
    }


def _turn(client, path: str, headers: dict, thread_id: str, run_id: str, messages: list[dict]) -> tuple[list[dict], list[list[dict]]]:
    """One turn, carried as the server carries it: run, apply, answer the calls left, run again."""
    runs: list[list[dict]] = []
    current = messages
    for step in range(8):
        response = client.post(path, json=_run(thread_id, f"{run_id}-{step}", current), headers=headers)
        assert response.status_code == 200, response.text
        events = run_events(response.text)
        runs.append(events)
        errors = [e for e in events if e.get("type") == "RUN_ERROR"]
        assert not errors, errors
        thread = thread_after(current, events)
        pending = pending_calls(thread)
        if not pending:
            return thread, runs
        current = [
            *thread,
            *(
                {"id": f"result-{call_id}", "role": "tool", "toolCallId": call_id, "content": '{"temp_c": 11, "conditions": "light rain"}'}
                for call_id in pending
            ),
        ]
    raise AssertionError("the turn never ended")


# Clients a library keeps for the life of the process, per address. A test starts each process's
# app on an event loop of its own, and a connection a cached async client opened on an earlier
# loop fails on the next one, after the fake has already counted the request. A real process has
# one loop, so this is the test's own to undo, before each app starts.
_CACHED_CLIENTS = (
    ("langchain_anthropic._client_utils", "_get_default_httpx_client"),
    ("langchain_anthropic._client_utils", "_get_default_async_httpx_client"),
    ("langchain_openai.chat_models._client_utils", "_cached_sync_httpx_client"),
    ("langchain_openai.chat_models._client_utils", "_cached_async_httpx_client"),
)


def _fresh_clients() -> None:
    import importlib

    for module_name, name in _CACHED_CLIENTS:
        try:
            module = importlib.import_module(module_name)
        except ImportError:
            continue
        cached = getattr(module, name, None)
        if callable(getattr(cached, "cache_clear", None)):
            cached.cache_clear()


def run_two_turns(
    app_for,
    family: str,
    *,
    path: str = "/",
    token: str = "contract-token",
    warm: bool = True,
) -> dict[str, Any]:
    """A three-step tool turn, then a second turn, on `family`'s provider.

    `warm` keeps one process for both turns; otherwise the second turn reaches a fresh one (another
    replica, a restart), which has only the thread. Answers `requests` (what the provider received),
    `first` and `second` (the thread after each turn) and `runs` (each run's events).
    """
    from fastapi.testclient import TestClient

    headers = {"x-openbot-agent-token": token}
    thread_id = f"reasoning-{family}-{'warm' if warm else 'cold'}"
    asked = {"id": "u1", "role": "user", "content": "What is the weather in Lima?"}
    with fake_reasoning_provider() as (base, requests):
        environment = reasoning_environment(family, base)
        _fresh_clients()
        with TestClient(app_for(environment)) as client:
            first, runs = _turn(client, path, headers, thread_id, "run-1", [asked])
            follow_up = [*first, {"id": "u2", "role": "user", "content": "And tomorrow?"}]
            if warm:
                second, more = _turn(client, path, headers, thread_id, "run-2", follow_up)
        if not warm:
            _fresh_clients()
            with TestClient(app_for(environment)) as client:
                second, more = _turn(client, path, headers, thread_id, "run-2", follow_up)
    return {"requests": requests, "first": first, "second": second, "runs": runs + more}


OTHER_GPT_MODEL = "gpt-6-astra"
OTHER_CLAUDE_MODEL = "claude-sonnet-5-5"
# Claude's step reasoning, as words a test can find if it is sent on as text.
CLAUDE_THOUGHT = "CLAUDE_THOUGHT_MARK_7f3a"


def _switching(app_for, path: str, token: str, phases: list[tuple[str, str]], steps: list[dict[str, Any]]):
    """One thread run through `phases` in turn, each `(family, model)` a Bot on that model for one
    turn, against one provider (so a value issued in one phase is still the provider's own in a
    later one). Answers each phase's requests and the thread after it; no request was refused."""
    from fastapi.testclient import TestClient

    headers = {"x-openbot-agent-token": token}
    thread: list[dict[str, Any]] = []
    out: list[dict[str, Any]] = []
    with fake_reasoning_provider(steps) as (base, requests):
        for index, (family, model) in enumerate(phases):
            before = len(requests)
            asked = {"id": f"u{index + 1}", "role": "user", "content": f"Turn {index + 1}: the weather in Lima?"}
            _fresh_clients()
            with TestClient(app_for(reasoning_environment(family, base, model))) as client:
                thread, _ = _turn(client, path, headers, "model-switch", f"switch-{index}", [*thread, asked])
            out.append({"family": family, "model": model, "requests": list(requests)[before:]})
    for phase in out:
        assert phase["requests"], phase
        for request in phase["requests"]:
            assert not request.get("refused"), request
    return out


def _signatures(request: dict[str, Any]) -> list[Any]:
    return [
        block.get("signature")
        for message in request["body"].get("messages") or []
        if message.get("role") == "assistant" and isinstance(message.get("content"), list)
        for block in message["content"]
        if isinstance(block, dict) and block.get("type") == "thinking"
    ]


def _reasoning_items(request: dict[str, Any]) -> list[Any]:
    return [
        item
        for item in request["body"].get("input") or []
        if isinstance(item, dict) and item.get("type") == "reasoning"
    ]


def check_model_switch(app_for, *, path: str = "/", token: str = "contract-token") -> None:
    """When a thread's Bot changes model, reasoning goes back only within the provider that made
    the model that wrote it (`reasoning_carry.carried`). Every run answers, with no error.

    - Across providers (Claude to GPT, GPT to Claude): never, not as a value and not as words.
      A provider is the model's maker, not the wire (AG-UI: a value "MUST NOT" go to anything
      other than the producer that issued it).
    - Within a provider (GPT model A to GPT model B, Claude Opus to Claude Sonnet): sent back, and
      the provider drops what the new model cannot read, as all three document
      (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking,
      https://developers.openai.com/api/docs/guides/reasoning,
      https://docs.cloud.google.com/vertex-ai/generative-ai/docs/thought-signatures). A GPT turn in
      between leaves Claude's earlier thinking valid: after Claude, GPT, Claude, it goes back.
    """
    # Claude, then GPT, then Claude again.
    claude, gpt, back = _switching(
        app_for,
        path,
        token,
        [("anthropic", CLAUDE_MODEL), ("responses", GPT_MODEL), ("anthropic", CLAUDE_MODEL)],
        [
            {"call": True, "thinking": f"{CLAUDE_THOUGHT}-1"},
            {"text": "Rain.", "thinking": f"{CLAUDE_THOUGHT}-2"},
            {"text": "Rain, says GPT."},
            {"text": "Still rain."},
        ],
    )
    claude_signatures = [opaque("sig-1"), opaque("sig-2")]
    # On GPT: nothing of Claude's, as a value or as words.
    for request in gpt["requests"]:
        body = json.dumps(request["body"])
        for signature in claude_signatures:
            assert signature not in body, body
        assert CLAUDE_THOUGHT not in body, body
        assert "openbot.reasoning" not in body, body
        assert _reasoning_items(request) == [], request["body"].get("input")
    # Back on Claude: Claude's earlier thinking goes back, and nothing of GPT's.
    last = back["requests"][-1]
    assert _signatures(last)[: len(claude_signatures)] == claude_signatures, last["body"].get("messages")
    assert "encrypted_content" not in json.dumps(last["body"]), last["body"]

    # GPT model A, then GPT model B: A's reasoning goes back for OpenAI to keep or drop.
    first, second = _switching(
        app_for,
        path,
        token,
        [("responses", GPT_MODEL), ("responses", OTHER_GPT_MODEL)],
        [{"call": True}, {"text": "Rain."}, {"text": "Rain, says the other model."}],
    )
    carried = [item.get("encrypted_content") for r in first["requests"] for item in _reasoning_items(r)]
    assert carried, "model A carried nothing to test"
    sent = [item.get("encrypted_content") for item in _reasoning_items(second["requests"][-1])]
    # Both of model A's steps: the one A already had back, and the answer that ended its turn.
    assert len(sent) == 2 and sent[: len(carried)] == carried, (carried, sent)

    # Claude Opus, then Claude Sonnet: Opus's thinking goes back for Anthropic to keep or drop.
    first, second = _switching(
        app_for,
        path,
        token,
        [("anthropic", CLAUDE_MODEL), ("anthropic", OTHER_CLAUDE_MODEL)],
        [{"call": True}, {"text": "Rain."}, {"text": "Rain, says Sonnet."}],
    )
    assert _signatures(second["requests"][-1]) == claude_signatures, second["requests"][-1]["body"].get("messages")


def sent_back(request: dict[str, Any]) -> list[str]:
    """The reasoning one request hands back, in order, by label: thinking signatures (`sig-N`), or
    encrypted contents (`enc-N`)."""
    body = request["body"]
    if request["path"].endswith("/messages"):
        return [
            label(block.get("signature"))
            for message in body.get("messages") or []
            if message.get("role") == "assistant" and isinstance(message.get("content"), list)
            for block in message["content"]
            if isinstance(block, dict) and block.get("type") == "thinking"
        ]
    if request["path"].endswith("/responses"):
        return [
            label(item.get("encrypted_content"))
            for item in body.get("input") or []
            if isinstance(item, dict) and item.get("type") == "reasoning"
        ]
    return []


TEXT_PARTS = ("text", "input_text", "output_text")


def unmarked(value: Any) -> Any:
    """`value` as the provider reads it: without cache marks (`cache_control`), which say where to
    cache and are not content the prefix check or the prompt cache compares, and with a message's
    string content as the one text part it is shorthand for (both APIs document the string as that
    shorthand)."""
    if isinstance(value, list):
        return [unmarked(item) for item in value]
    if isinstance(value, dict):
        if value.get("type") in TEXT_PARTS and set(value) <= {"type", "text", "cache_control"}:
            return {"text": value.get("text")}
        read = {key: unmarked(item) for key, item in value.items() if key != "cache_control"}
        if "role" in read and isinstance(read.get("content"), str):
            read["content"] = [{"text": read["content"]}]
        return read
    return value


def check_reasoning_carry(app_for, family: str, **options: Any) -> dict[str, Any]:
    """Every step's reasoning goes back, unchanged and in order, on later steps and the next turn,
    and the thread holds it the AG-UI way, on each step's message.

    Anthropic: each request after the first sends the signed thinking of every step before it,
    first in its message, and, on a model with preserved thinking, asks for a block whose prefix
    changed to be dropped, never refused. Responses: stateless (`store: false`, the encrypted
    content asked for), each step's reasoning item right before the call it planned.
    """
    result = run_two_turns(app_for, family, **options)
    requests = list(result["requests"])
    number_reasoning(requests)
    assert [r for r in requests if r.get("refused")] == [], [r["refused"] for r in requests if r.get("refused")]
    assert len(requests) == 4, [r["path"] for r in requests]
    wire = "/messages" if family == "anthropic" else "/responses"
    assert all(r["path"].endswith(wire) for r in requests), [r["path"] for r in requests]
    mark = "sig" if family == "anthropic" else "enc"
    assert [sent_back(r) for r in requests] == [
        [],
        [f"{mark}-1"],
        [f"{mark}-1", f"{mark}-2"],
        [f"{mark}-1", f"{mark}-2", f"{mark}-3"],
    ], [sent_back(r) for r in requests]
    # Every later request repeats the one before it as it was sent, and adds to its end: the
    # thinking carried is bound to what came before it (Anthropic's prefix check), and the prompt
    # cache keys on the same prefix on every provider. Cache marks say where to cache, not content.
    history = "messages" if family == "anthropic" else "input"
    for earlier, later in zip(requests, requests[1:]):
        before = unmarked(earlier["body"].get(history) or [])
        assert unmarked(later["body"].get(history) or [])[: len(before)] == before, (
            f"{later['path']} changed the {history} it repeats",
            before,
            later["body"].get(history),
        )
    if family == "anthropic":
        # Sent back on the conversation it was made in: none of it dropped as a changed one's.
        assert [r.get("dropped") for r in requests if r.get("dropped")] == [], [r.get("dropped") for r in requests]
        step = [m for m in requests[1]["body"]["messages"] if m.get("role") == "assistant"][-1]
        assert [b.get("type") for b in step["content"]] == ["thinking", "tool_use"], step
        for request in requests:
            assert THINKING_BINDING_BETA in request["headers"].get("anthropic-beta", ""), request["headers"]
            assert (request["body"].get("thinking") or {}).get("block_binding") == {
                "prefix_mismatch_behavior": "drop_block"
            }, request["body"].get("thinking")
    else:
        for request in requests:
            assert request["body"].get("store") is False, request["body"].get("store")
            assert "reasoning.encrypted_content" in (request["body"].get("include") or []), request["body"].get("include")
        # A call by the `call_id` aimock gave it, or by its item id, which LiteLLM's bridge sends it
        # back under (`number_reasoning`).
        order = [
            label(item.get("encrypted_content"))
            if item.get("type") == "reasoning"
            else label(item.get("call_id") or item.get("id"))
            for item in requests[2]["body"]["input"]
            if isinstance(item, dict) and item.get("type") in ("reasoning", "function_call")
        ]
        assert order == ["enc-1", "call_1", "enc-2", "call_2"], order
    # The thread holds each step's reasoning the AG-UI way, as an encrypted value: on the step's own
    # message (`reasoning_carry.py`), or on the reasoning message a framework sends before it, as
    # Pydantic AI's own AG-UI adapter does.
    carried = [
        m
        for m in result["first"]
        if m.get("role") in ("assistant", "reasoning") and isinstance(m.get("encryptedValue"), str)
    ]
    assert len(carried) == 3, result["first"]
    return result

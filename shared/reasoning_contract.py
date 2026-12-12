"""A Bot hands each step's reasoning back to the model, on every later step and the next turn.

The Python twin of `agent-langgraph-ts/test/reasoning-carry.test.ts`, for every Python harness:
each step is a run of its own, as OpenBot carries a turn. A run's events are applied to the thread
the way AG-UI's client applies them (`thread_after`), the calls it left are answered, and the next
run is sent that thread; then a second turn. What is checked is what the model provider receives, on
a fake (`fake_reasoning_provider`) that answers like each wire and refuses what the real APIs refuse:
a thinking block with a signature Anthropic never issued, and a stateless Responses request that
sends a reasoning item back without its encrypted content.

Before: each later step was sent the earlier ones' words and calls alone, so it planned again from
nothing (2.6x slower on GPT-6.1 Sol and 2.2x on Claude Opus 5.5, measured live on 11 Dec 2026).
See `reasoning_carry.py` for the format.
"""

import base64
import json
from contextlib import contextmanager
from copy import deepcopy
from typing import Any, Iterator

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse

from harness_contract import _serving, run_events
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
    encrypted content are."""
    return base64.b64encode(label.encode()).decode("ascii")


def label(value: Any) -> Any:
    """The label an opaque value was made from (`opaque`), or the value as it is."""
    if not isinstance(value, str):
        return value
    try:
        return base64.b64decode(value, validate=True).decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        return value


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


@contextmanager
def fake_reasoning_provider(steps: list[dict[str, Any]] = STEPS) -> Iterator[tuple[str, list[dict]]]:
    """Anthropic's Messages API and OpenAI's Responses API (and Chat Completions, which carries no
    reasoning), each answering request N with step N, every step with reasoning of its own.

    Anthropic: a thinking block signed `sig-N` (its text empty, as Opus 5.5 gives it by default),
    then the step's call or words. Responses: a reasoning item `rs_N`, with `encrypted_content`
    `enc-N` only when the request asked for it (`include`), as OpenAI sends it. Both opaque values
    are base64 on the wire, as the real ones are (`label` reads one back). The call is named as the
    request offers the tool (Claude Code offers a client tool as `mcp__ag_ui__get_weather`). A
    Messages request that offers no weather tool is a framework's side request (Claude Code titles
    a session that way): answered in words, and neither a step nor in `requests`. Yields
    `(base_url, requests)`: each request's path, body, headers and, if refused, the refusal.
    """
    requests: list[dict[str, Any]] = []
    side: list[dict[str, Any]] = []
    signed: set[str] = set()
    app = FastAPI()

    def sse(lines: list[str]):
        async def stream():
            for line in lines:
                yield line

        return StreamingResponse(stream(), media_type="text/event-stream")

    async def record(request: Request, body: dict | None = None) -> tuple[dict, int]:
        body = await request.json() if body is None else body
        recorded = {
            "path": request.url.path,
            "body": body,
            "headers": {key.lower(): value for key, value in request.headers.items()},
        }
        requests.append(recorded)
        return recorded, len(requests) - 1

    def step_at(index: int) -> dict[str, Any] | None:
        return steps[index] if index < len(steps) else None

    @app.post("/v1/messages")
    async def messages(request: Request):
        body = await request.json()
        weather = offered_weather(body)
        if weather is None:
            side.append(body)
            reply = {
                "id": f"msg_side_{len(side)}",
                "type": "message",
                "role": "assistant",
                "model": body.get("model", CLAUDE_MODEL),
                "stop_sequence": None,
                "content": [{"type": "text", "text": "Weather in Lima"}],
                "stop_reason": "end_turn",
                "usage": {"input_tokens": 1, "output_tokens": 1},
            }
            if not body.get("stream"):
                return JSONResponse(reply)
            start = {**reply, "content": [], "stop_reason": None}
            side_events = [
                ("message_start", {"type": "message_start", "message": start}),
                ("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
                ("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "Weather in Lima"}}),
                ("content_block_stop", {"type": "content_block_stop", "index": 0}),
                ("message_delta", {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 1}}),
                ("message_stop", {"type": "message_stop"}),
            ]
            return sse([f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in side_events])
        recorded, index = await record(request, body)
        for at, message in enumerate(recorded["body"].get("messages") or []):
            if message.get("role") != "assistant" or not isinstance(message.get("content"), list):
                continue
            for place, block in enumerate(message["content"]):
                if isinstance(block, dict) and block.get("type") == "thinking" and block.get("signature") not in signed:
                    refusal = {
                        "type": "error",
                        "error": {
                            "type": "invalid_request_error",
                            "message": f"messages.{at}.content.{place}: Invalid `signature` in `thinking` block",
                        },
                    }
                    recorded["refused"] = refusal
                    return JSONResponse(refusal, status_code=400)
        step = step_at(index)
        if step is None:
            return JSONResponse({"type": "error", "error": {"type": "api_error", "message": "no more steps"}}, status_code=500)
        number = index + 1
        signature = opaque(f"sig-{number}")
        signed.add(signature)
        # A step's reasoning text where it gives one (`thinking`), so a test can tell whether it was
        # sent on as words: empty otherwise, as Opus 5.5 gives it by default.
        content: list[dict[str, Any]] = [
            {"type": "thinking", "thinking": step.get("thinking", ""), "signature": signature}
        ]
        if step.get("call"):
            content.append({"type": "tool_use", "id": f"toolu_{number}", "name": weather, "input": {"city": "Lima"}})
        else:
            content.append({"type": "text", "text": step["text"]})
        stop = "tool_use" if step.get("call") else "end_turn"
        model = recorded["body"].get("model", CLAUDE_MODEL)
        head = {"id": f"msg_{number}", "type": "message", "role": "assistant", "model": model, "stop_sequence": None}
        usage = {"input_tokens": 10, "output_tokens": 5}
        if not recorded["body"].get("stream"):
            return JSONResponse({**head, "content": content, "stop_reason": stop, "usage": usage})
        events: list[tuple[str, dict]] = [
            ("message_start", {"type": "message_start", "message": {**head, "content": [], "stop_reason": None, "usage": {**usage, "output_tokens": 0}}}),
        ]
        for at, block in enumerate(content):
            if block["type"] == "thinking":
                events += [
                    ("content_block_start", {"type": "content_block_start", "index": at, "content_block": {"type": "thinking", "thinking": "", "signature": ""}}),
                    *(
                        [("content_block_delta", {"type": "content_block_delta", "index": at, "delta": {"type": "thinking_delta", "thinking": block["thinking"]}})]
                        if block["thinking"]
                        else []
                    ),
                    ("content_block_delta", {"type": "content_block_delta", "index": at, "delta": {"type": "signature_delta", "signature": block["signature"]}}),
                ]
            elif block["type"] == "tool_use":
                events += [
                    ("content_block_start", {"type": "content_block_start", "index": at, "content_block": {**block, "input": {}}}),
                    ("content_block_delta", {"type": "content_block_delta", "index": at, "delta": {"type": "input_json_delta", "partial_json": json.dumps(block["input"])}}),
                ]
            else:
                events += [
                    ("content_block_start", {"type": "content_block_start", "index": at, "content_block": {"type": "text", "text": ""}}),
                    ("content_block_delta", {"type": "content_block_delta", "index": at, "delta": {"type": "text_delta", "text": block["text"]}}),
                ]
            events.append(("content_block_stop", {"type": "content_block_stop", "index": at}))
        events += [
            ("message_delta", {"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 5}}),
            ("message_stop", {"type": "message_stop"}),
        ]
        return sse([f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in events])

    @app.post("/v1/responses")
    async def responses(request: Request):
        recorded, index = await record(request)
        body = recorded["body"]
        if body.get("store") is False:
            bare = next(
                (
                    item
                    for item in body.get("input") or []
                    if isinstance(item, dict) and item.get("type") == "reasoning" and not item.get("encrypted_content")
                ),
                None,
            )
            if bare is not None:
                refusal = {
                    "error": {
                        "message": f"Item with id '{bare.get('id')}' not found. Items are not persisted when `store` is set to false. Try again with `store` set to true, or remove this item from your input.",
                        "type": "invalid_request_error",
                        "param": "input",
                        "code": None,
                    }
                }
                recorded["refused"] = refusal
                return JSONResponse(refusal, status_code=404)
        step = step_at(index)
        if step is None:
            return JSONResponse({"error": {"message": "no more steps", "type": "server_error"}}, status_code=500)
        number = index + 1
        encrypted = "reasoning.encrypted_content" in (body.get("include") or [])
        reasoning = {
            "id": f"rs_{number}",
            "type": "reasoning",
            "summary": [],
            **({"encrypted_content": opaque(f"enc-{number}")} if encrypted else {}),
        }
        if step.get("call"):
            last = {
                "id": f"fc_{number}",
                "type": "function_call",
                "status": "completed",
                "call_id": f"call_{number}",
                "name": offered_weather(body) or "get_weather",
                "arguments": json.dumps({"city": "Lima"}),
            }
        else:
            last = {
                "id": f"msg_{number}",
                "type": "message",
                "role": "assistant",
                "status": "completed",
                "content": [{"type": "output_text", "text": step["text"], "annotations": []}],
            }
        output = [reasoning, last]
        response = {
            "id": f"resp_{number}",
            "object": "response",
            "created_at": 0,
            "model": body.get("model", GPT_MODEL),
            "status": "completed",
            "output": output,
            "parallel_tool_calls": False,
            "tool_choice": "auto",
            "tools": [],
            "store": body.get("store", True),
            "usage": {"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
        }
        if not body.get("stream"):
            return JSONResponse(response)
        events: list[dict[str, Any]] = [
            {"type": "response.created", "response": {**response, "status": "in_progress", "output": []}},
            {"type": "response.output_item.added", "output_index": 0, "item": {"id": reasoning["id"], "type": "reasoning", "summary": []}},
            {"type": "response.output_item.done", "output_index": 0, "item": reasoning},
        ]
        if last["type"] == "function_call":
            events += [
                {"type": "response.output_item.added", "output_index": 1, "item": {**last, "arguments": "", "status": "in_progress"}},
                {"type": "response.function_call_arguments.delta", "output_index": 1, "item_id": last["id"], "delta": last["arguments"]},
                {"type": "response.function_call_arguments.done", "output_index": 1, "item_id": last["id"], "arguments": last["arguments"]},
                {"type": "response.output_item.done", "output_index": 1, "item": last},
            ]
        else:
            text = last["content"][0]["text"]
            events += [
                {"type": "response.output_item.added", "output_index": 1, "item": {**last, "content": [], "status": "in_progress"}},
                {"type": "response.content_part.added", "output_index": 1, "item_id": last["id"], "content_index": 0, "part": {"type": "output_text", "text": "", "annotations": []}},
                {"type": "response.output_text.delta", "output_index": 1, "item_id": last["id"], "content_index": 0, "delta": text},
                {"type": "response.output_text.done", "output_index": 1, "item_id": last["id"], "content_index": 0, "text": text},
                {"type": "response.content_part.done", "output_index": 1, "item_id": last["id"], "content_index": 0, "part": last["content"][0]},
                {"type": "response.output_item.done", "output_index": 1, "item": last},
            ]
        events.append({"type": "response.completed", "response": response})
        return sse(
            [
                f"event: {event['type']}\ndata: {json.dumps({**event, 'sequence_number': at})}\n\n"
                for at, event in enumerate(events)
            ]
        )

    @app.post("/v1/chat/completions")
    async def chat(request: Request):
        """Chat Completions, which hands no reasoning back: the step's call or words alone."""
        recorded, index = await record(request)
        step = step_at(index)
        if step is None:
            return JSONResponse({"error": {"message": "no more steps"}}, status_code=500)
        number = index + 1
        if step.get("call"):
            message = {
                "role": "assistant",
                "content": None,
                "tool_calls": [
                    {"id": f"call_{number}", "type": "function", "function": {"name": offered_weather(recorded["body"]) or "get_weather", "arguments": json.dumps({"city": "Lima"})}}
                ],
            }
            finish = "tool_calls"
        else:
            message = {"role": "assistant", "content": step["text"]}
            finish = "stop"
        head = {"id": f"chat_{number}", "created": 0, "model": recorded["body"].get("model", "model")}
        usage = {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
        if not recorded["body"].get("stream"):
            return JSONResponse({**head, "object": "chat.completion", "choices": [{"index": 0, "finish_reason": finish, "message": message}], "usage": usage})
        delta = {key: value for key, value in message.items() if value is not None}
        if "tool_calls" in delta:
            delta["tool_calls"] = [{**call, "index": 0} for call in delta["tool_calls"]]
        chunks = [
            {**head, "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": delta, "finish_reason": None}]},
            {**head, "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {}, "finish_reason": finish}], "usage": usage},
        ]
        return sse([f"data: {json.dumps(chunk)}\n\n" for chunk in chunks] + ["data: [DONE]\n\n"])

    with _serving(app) as base:
        yield base, requests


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


def check_reasoning_carry(app_for, family: str, **options: Any) -> dict[str, Any]:
    """Every step's reasoning goes back, unchanged and in order, on later steps and the next turn,
    and the thread holds it the AG-UI way, on each step's message.

    Anthropic: each request after the first sends the signed thinking of every step before it,
    first in its message, and, on a model with preserved thinking, asks for a block whose prefix
    changed to be dropped, never refused. Responses: stateless (`store: false`, the encrypted
    content asked for), each step's reasoning item right before the call it planned.
    """
    result = run_two_turns(app_for, family, **options)
    requests = result["requests"]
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
    if family == "anthropic":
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
        # A call by the `call_id` the fake gave it, or by its item id (`fc_N`), which LiteLLM's
        # bridge sends it back under.
        order = [
            label(item.get("encrypted_content"))
            if item.get("type") == "reasoning"
            else str(item.get("call_id")).replace("fc_", "call_", 1)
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

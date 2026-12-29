"""Progress reminders have one home: OpenBot's server, which adds a note in the person's turn after
five silent tool steps in a row, for every Bot it runs over AG-UI. This Bot used to add its own copy
too, so it was reminded twice; now it adds none.

Driven as the server drives a long job: each step is a run of its own, whose call is handed back,
answered, and sent back with the whole thread. Real LiteLLM; only the provider's HTTP answers are
scripted. Read where it matters: the requests the provider receives, and the AG-UI stream.
"""

import json
import socket
import sys
import threading
import time
from pathlib import Path

import pytest
import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

TOKEN = "test-token"
LINE = "Ten records read so far; two are overdue. Carrying on."
ANSWER = "The total overdue is 5,305."
# The words every progress reminder carries, the host's and this Bot's old one alike.
HEARD = "hasn't heard from you"
TOOL = {
    "name": "read_record",
    "description": "Read one record of the ledger by its id.",
    "parameters": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]},
}


def _sse(chunks):
    async def stream():
        for chunk in chunks:
            yield chunk

    return StreamingResponse(stream(), media_type="text/event-stream")


def _anthropic(body, turn):
    blocks = []
    if turn.get("text"):
        blocks.append({"type": "text", "text": turn["text"]})
    if turn.get("call"):
        call_id, args = turn["call"]
        blocks.append({"type": "tool_use", "id": call_id, "name": TOOL["name"], "input": args})
    stop = "tool_use" if turn.get("call") else "end_turn"
    message = {"id": "msg", "type": "message", "role": "assistant", "model": body["model"]}
    usage = {"input_tokens": 1, "output_tokens": 1}
    if not body.get("stream"):
        return JSONResponse(
            {**message, "content": blocks, "stop_reason": stop, "stop_sequence": None, "usage": usage}
        )
    events = [("message_start", {"type": "message_start", "message": {**message, "content": [], "stop_reason": None, "stop_sequence": None, "usage": usage}})]
    for index, block in enumerate(blocks):
        if block["type"] == "text":
            start, delta = {"type": "text", "text": ""}, {"type": "text_delta", "text": block["text"]}
        else:
            start = {**block, "input": {}}
            delta = {"type": "input_json_delta", "partial_json": json.dumps(block["input"])}
        events += [
            ("content_block_start", {"type": "content_block_start", "index": index, "content_block": start}),
            ("content_block_delta", {"type": "content_block_delta", "index": index, "delta": delta}),
            ("content_block_stop", {"type": "content_block_stop", "index": index}),
        ]
    events += [
        ("message_delta", {"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 1}}),
        ("message_stop", {"type": "message_stop"}),
    ]
    return _sse([f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in events])


def _openai(body, turn):
    calls = []
    if turn.get("call"):
        call_id, args = turn["call"]
        calls = [{"id": call_id, "type": "function", "function": {"name": TOOL["name"], "arguments": json.dumps(args)}}]
    reason = "tool_calls" if calls else "stop"
    base = {"id": "c", "created": 0, "model": body["model"]}
    if not body.get("stream"):
        message = {"role": "assistant", "content": turn.get("text")}
        if calls:
            message["tool_calls"] = calls
        return JSONResponse(
            {**base, "object": "chat.completion", "choices": [{"index": 0, "message": message, "finish_reason": reason}],
             "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}
        )
    deltas = [{"role": "assistant", "content": turn.get("text") or ""}]
    if calls:
        deltas.append({"tool_calls": [{"index": 0, **calls[0]}]})
    chunks = [{**base, "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": d, "finish_reason": None}]} for d in deltas]
    chunks.append({**base, "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {}, "finish_reason": reason}]})
    return _sse([f"data: {json.dumps(chunk)}\n\n" for chunk in chunks] + ["data: [DONE]\n\n"])


@pytest.fixture
def provider():
    """A provider that answers request N with `script(N)`: a line and a call, or the answer."""
    state = {"script": None, "requests": []}
    app = FastAPI()

    @app.post("/v1/messages")
    async def messages(request: Request):
        body = await request.json()
        state["requests"].append(body)
        return _anthropic(body, state["script"](len(state["requests"]) - 1))

    @app.post("/v1/chat/completions")
    async def completions(request: Request):
        body = await request.json()
        state["requests"].append(body)
        return _openai(body, state["script"](len(state["requests"]) - 1))

    # Bound here and handed to the server, so the port is never free for another process.
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started and time.monotonic() < deadline:
        time.sleep(0.01)
    yield f"http://127.0.0.1:{port}", state
    server.should_exit = True
    thread.join(timeout=10)
    listener.close()


def _events(text):
    return [json.loads(line[5:]) for line in text.splitlines() if line.startswith("data:")]


def _thread_after(events, before):
    """The thread after a run: its snapshot when it sends one, else rebuilt from the stream."""
    snapshots = [event["messages"] for event in events if event["type"] == "MESSAGES_SNAPSHOT"]
    if snapshots and snapshots[-1]:
        return snapshots[-1]
    added, by_id = [], {}

    def assistant(message_id):
        if message_id not in by_id:
            by_id[message_id] = {"id": message_id, "role": "assistant", "content": ""}
            added.append(by_id[message_id])
        return by_id[message_id]

    calls = {}
    for event in events:
        kind = event["type"]
        if kind == "TEXT_MESSAGE_START":
            assistant(event["messageId"])
        elif kind == "TEXT_MESSAGE_CONTENT":
            assistant(event["messageId"])["content"] += event.get("delta") or ""
        elif kind == "TOOL_CALL_START":
            message = assistant(event.get("parentMessageId") or event["toolCallId"])
            call = {"id": event["toolCallId"], "type": "function", "function": {"name": event["toolCallName"], "arguments": ""}}
            message.setdefault("toolCalls", []).append(call)
            calls[event["toolCallId"]] = call
        elif kind == "TOOL_CALL_ARGS":
            calls[event["toolCallId"]]["function"]["arguments"] += event.get("delta") or ""
    return [*before, *added]


def run_job(monkeypatch, provider, model, steps, lines=(), earlier=()):
    """One job, run to its answer the way the server runs it, after the `earlier` messages of the
    thread. Returns each run's raw stream."""
    base, state = provider
    state["script"] = lambda index: (
        {"text": LINE if index + 1 in lines else None, "call": (f"call_{index + 1}", {"id": f"R{index + 1}"})}
        if index < steps
        else {"text": ANSWER}
    )
    provider_name, _, model_name = model.partition("/")
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    monkeypatch.setenv("BOT_PROVIDER", provider_name)
    monkeypatch.setenv("BOT_MODEL", model_name)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", base)
    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    monkeypatch.setenv("OPENAI_BASE_URL", f"{base}/v1")
    monkeypatch.delenv("OPENAI_API_BASE", raising=False)
    from src import main

    client = TestClient(main.app)
    messages = [
        {"id": "standing-role:bot", "role": "system", "content": "You are Ledger Bot."},
        *earlier,
        {"id": "u1", "role": "user", "content": "Go through the ledger from R1 to the end."},
    ]
    streams = []
    for run in range(steps + 2):
        response = client.post(
            "/",
            headers={"x-openbot-agent-token": TOKEN},
            json={"threadId": f"job-{model}-{steps}-{lines}", "runId": f"run-{run}", "state": {},
                  "messages": messages, "tools": [TOOL], "context": [], "forwardedProps": {}},
        )
        assert response.status_code == 200
        events = _events(response.text)
        assert not [event for event in events if event["type"] == "RUN_ERROR"], events
        streams.append(response.text)
        # The server drops its own instructions from the thread that comes back and writes them
        # anew on every run; the conversational CrewAI Bot's snapshots leave them out already.
        own = [m for m in messages if m["id"].startswith("standing-role:")]
        thread = [*own, *(m for m in _thread_after(events, messages) if m not in own)]
        answered = {m.get("toolCallId") for m in thread if m["role"] == "tool"}
        pending = [
            call for m in thread[len(messages):] if m["role"] == "assistant"
            for call in m.get("toolCalls") or [] if call["id"] not in answered
        ]
        if not pending:
            break
        messages = [
            *thread,
            *({"id": f"result-{c['id']}", "role": "tool", "toolCallId": c["id"],
               "content": json.dumps({"id": json.loads(c["function"]["arguments"])["id"], "status": "paid"})}
              for c in pending),
        ]
    assert len(state["requests"]) == steps + 1, "every step and the answer"
    # The thread the person sees after the job, as the server keeps it.
    state["thread"] = thread
    return state["requests"], streams


def _words(content):
    if isinstance(content, str):
        return content
    # A text part's words, or an Anthropic tool result's.
    return "".join(
        part.get("text") or _words(part.get("content")) if part.get("type") == "tool_result" else part.get("text") or ""
        for part in content or []
        if isinstance(part, dict)
    )


def reminders_in(request):
    """The index of each message that carries a progress reminder."""
    return [index for index, message in enumerate(request["messages"]) if HEARD in _words(message.get("content"))]


def assert_never_shown(streams):
    for stream in streams:
        assert HEARD not in stream, "no reminder reaches the person's screen"


@pytest.mark.parametrize(
    "model",
    ["anthropic/claude-sonnet-5-5", "openai/gpt-4.1", "openai/qwen/qwen3-8b"],
)
def test_a_silent_job_gets_no_progress_reminder_from_this_bot(monkeypatch, provider, model):
    requests, streams = run_job(monkeypatch, provider, model, steps=8)
    for at, request in enumerate(requests):
        assert reminders_in(request) == [], f"request {at} carried a reminder from the Bot"
    assert HEARD not in json.dumps(provider[1]["thread"])
    assert_never_shown(streams)


def test_a_line_said_with_a_call_reaches_the_person_with_its_step(monkeypatch, provider):
    requests, streams = run_job(monkeypatch, provider, "anthropic/claude-sonnet-5-5", steps=14, lines=(5, 12))
    thread = provider[1]["thread"]
    said = [
        call["id"] for m in thread if m["role"] == "assistant" and m.get("content") == LINE
        for call in m.get("toolCalls") or []
    ]
    assert said == ["call_5", "call_12"], "the model's two lines reach the person, with their steps"
    assert_never_shown(streams)

SANITISED = "[System: Empty message content sanitised to satisfy protocol]"

# An earlier job in the thread, whose step was saved with LiteLLM's placeholder for its words.
EARLIER = [
    {"id": "u0", "role": "user", "content": "Read record R0."},
    {"id": "a0", "role": "assistant", "content": SANITISED, "toolCalls": [
        {"id": "call_0", "type": "function", "function": {"name": TOOL["name"], "arguments": '{"id": "R0"}'}},
    ]},
    {"id": "result-call_0", "role": "tool", "toolCallId": "call_0", "content": '{"id": "R0", "status": "paid"}'},
    {"id": "a0-answer", "role": "assistant", "content": "R0 is paid."},
]


def test_a_step_with_no_words_reaches_claude_as_its_tool_call_and_nothing_said(monkeypatch, provider):
    """A step that only called a tool is sent to Claude as that call, with no words in front of it,
    in this job and in a thread from before.

    LiteLLM sends Claude an empty turn as "[System: Empty message content sanitised to satisfy
    protocol]", as though the model had said it (BerriAI/litellm#24498), and Claude copies it from
    its own history and says it to the person. Every LiteLLM Bot sends its steps through one rule,
    shared/empty_turns.py, which also takes the placeholder out of a thread that already holds it.
    """
    requests, streams = run_job(
        monkeypatch, provider, "anthropic/claude-sonnet-5-5", steps=7, earlier=EARLIER
    )
    for index, request in enumerate(requests):
        assert "sanitised to satisfy protocol" not in json.dumps(request), (
            f"request {index} puts words in the model's mouth"
        )
    # The earlier step and each of this job's silent steps went out as just its call.
    steps = [
        content for m in requests[-1]["messages"] if m["role"] == "assistant"
        for content in [m["content"]]
        if isinstance(content, list) and any(block["type"] == "tool_use" for block in content)
    ]
    assert len(steps) == 8
    assert all([block["type"] for block in content] == ["tool_use"] for content in steps), steps
    assert_never_shown(streams)

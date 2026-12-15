"""A long job driven through a Bot's real AG-UI endpoint, for the progress reminder's tests.

`shared/progress_reminder.py` is the rule: after five silent tool steps in a row, the next model
call is sent a reminder to say a line, right after the fifth step's results, once per silent
stretch, and never where the person can see it. A harness test checks it where it matters: the
request bodies a scripted model provider receives, and the AG-UI events the person's screen is
drawn from.

`scripted_provider(steps, lines)` is an Anthropic- and OpenAI-compatible model on 127.0.0.1 that
answers each request with the next step of a job: an optional line for the person, then one call to
`read_record`, and after the last step a plain answer. It serves Messages, Chat Completions and
Responses, streamed and not, since which one a framework uses is its own choice.

`run_job(post)` drives the job as OpenBot's server does: each step is a run of its own, its call is
handed back, answered, and the whole thread sent back on the next run.
"""

import json
import re
import socket
import threading
import time
from contextlib import contextmanager
from typing import Any, Callable, Iterator

from harness_contract import run_events

QUESTION = "Go through the ledger from R1 to the end, one record at a time. JOB_QUESTION_7f3a"
LINE = "Ten records read so far, all paid. Moving on. JOB_LINE_7f3a"
ANSWER = "Every record is paid. JOB_ANSWER_7f3a"
TOOL = {
    "name": "read_record",
    "description": "Read one record of the ledger by its id.",
    "parameters": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]},
}
# The words of the reminder, whichever form it is sent in. Never shown to the person.
HEARD = "hasn't heard from you in a while"


def call_id(step: int) -> str:
    return f"call_{step}"


def result_of(step: int) -> str:
    """What the tool answers for a step: marked, so a request shows where each result sits."""
    return f"R{step}: paid. JOB_RESULT_{step}_7f3a"


@contextmanager
def scripted_provider(steps: int, lines: set[int] | None = None) -> Iterator[tuple[str, list[dict]]]:
    """A model that runs a `steps`-step job, saying LINE on the steps in `lines` (1-based).

    Yields `(base_url, bodies)`: every request body in arrival order. Request `i` is answered with
    step `i + 1`, and once every step is made, with ANSWER.
    """
    import uvicorn
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse, StreamingResponse

    said = lines or set()
    bodies: list[dict] = []
    app = FastAPI()

    def turn() -> tuple[str | None, dict | None]:
        index = len(bodies) - 1
        if index >= steps:
            return ANSWER, None
        step = index + 1
        return (LINE if step in said else None), {
            "id": call_id(step),
            "name": TOOL["name"],
            "arguments": json.dumps({"id": f"R{step}"}),
        }

    def sse(lines_out: list[str]) -> StreamingResponse:
        async def stream():
            for line in lines_out:
                yield line

        return StreamingResponse(stream(), media_type="text/event-stream")

    @app.post("/v1/messages")
    async def messages(request: Request):
        body = await request.json()
        bodies.append(body)
        text, call = turn()
        blocks: list[dict] = []
        if text:
            blocks.append({"type": "text", "text": text})
        if call:
            blocks.append(
                {"type": "tool_use", "id": call["id"], "name": call["name"], "input": json.loads(call["arguments"])}
            )
        stop = "tool_use" if call else "end_turn"
        message = {"id": "msg", "type": "message", "role": "assistant", "model": body.get("model", "claude"), "stop_sequence": None}
        if not body.get("stream"):
            return JSONResponse(
                {**message, "content": blocks, "stop_reason": stop, "usage": {"input_tokens": 1, "output_tokens": 1}}
            )
        events: list[tuple[str, dict]] = [
            ("message_start", {"type": "message_start", "message": {**message, "content": [], "stop_reason": None, "usage": {"input_tokens": 1, "output_tokens": 0}}}),
        ]
        for index, block in enumerate(blocks):
            if block["type"] == "text":
                events += [
                    ("content_block_start", {"type": "content_block_start", "index": index, "content_block": {"type": "text", "text": ""}}),
                    ("content_block_delta", {"type": "content_block_delta", "index": index, "delta": {"type": "text_delta", "text": block["text"]}}),
                ]
            else:
                events += [
                    ("content_block_start", {"type": "content_block_start", "index": index, "content_block": {**block, "input": {}}}),
                    ("content_block_delta", {"type": "content_block_delta", "index": index, "delta": {"type": "input_json_delta", "partial_json": json.dumps(block["input"])}}),
                ]
            events.append(("content_block_stop", {"type": "content_block_stop", "index": index}))
        events += [
            ("message_delta", {"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 1}}),
            ("message_stop", {"type": "message_stop"}),
        ]
        return sse([f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in events])

    @app.post("/v1/chat/completions")
    async def chat(request: Request):
        body = await request.json()
        bodies.append(body)
        text, call = turn()
        model = body.get("model", "job-model")
        tool_calls = [{"index": 0, "id": call["id"], "type": "function", "function": {"name": call["name"], "arguments": call["arguments"]}}] if call else []
        finish = "tool_calls" if call else "stop"
        if not body.get("stream"):
            message: dict[str, Any] = {"role": "assistant", "content": text}
            if tool_calls:
                message["tool_calls"] = [{k: v for k, v in c.items() if k != "index"} for c in tool_calls]
            return JSONResponse(
                {
                    "id": "c", "object": "chat.completion", "created": 0, "model": model,
                    "choices": [{"index": 0, "finish_reason": finish, "message": message}],
                    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
                }
            )
        chunk = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": model}
        out = []
        if text:
            out.append({**chunk, "choices": [{"index": 0, "delta": {"role": "assistant", "content": text}, "finish_reason": None}]})
        if tool_calls:
            out.append({**chunk, "choices": [{"index": 0, "delta": {"role": "assistant", "tool_calls": tool_calls}, "finish_reason": None}]})
        out.append({**chunk, "choices": [{"index": 0, "delta": {}, "finish_reason": finish}]})
        out.append({**chunk, "choices": [], "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}})
        return sse([f"data: {json.dumps(c)}\n\n" for c in out] + ["data: [DONE]\n\n"])

    @app.post("/v1/responses")
    async def responses(request: Request):
        body = await request.json()
        bodies.append(body)
        text, call = turn()
        items: list[dict] = []
        if text:
            items.append({"id": "msg", "type": "message", "role": "assistant", "status": "completed", "content": [{"type": "output_text", "text": text, "annotations": []}]})
        if call:
            items.append({"id": f"fc_{call['id']}", "type": "function_call", "status": "completed", "call_id": call["id"], "name": call["name"], "arguments": call["arguments"]})
        response = {
            "id": "resp", "object": "response", "created_at": 0, "model": body.get("model", "job-model"),
            "status": "completed", "output": items, "parallel_tool_calls": False, "tool_choice": "auto",
            "tools": [], "usage": {"input_tokens": 1, "output_tokens": 1, "total_tokens": 2},
        }
        if not body.get("stream"):
            return JSONResponse(response)
        events: list[dict] = [{"type": "response.created", "response": {**response, "status": "in_progress", "output": []}}]
        for index, item in enumerate(items):
            if item["type"] == "message":
                events += [
                    {"type": "response.output_item.added", "output_index": index, "item": {**item, "content": []}},
                    {"type": "response.output_text.delta", "output_index": index, "content_index": 0, "item_id": item["id"], "delta": text},
                ]
            else:
                events += [
                    {"type": "response.output_item.added", "output_index": index, "item": {**item, "arguments": ""}},
                    {"type": "response.function_call_arguments.delta", "output_index": index, "item_id": item["id"], "delta": item["arguments"]},
                    {"type": "response.function_call_arguments.done", "output_index": index, "item_id": item["id"], "arguments": item["arguments"]},
                ]
            events.append({"type": "response.output_item.done", "output_index": index, "item": item})
        events.append({"type": "response.completed", "response": response})
        return sse(
            [
                f"event: {event['type']}\ndata: {json.dumps({**event, 'sequence_number': index})}\n\n"
                for index, event in enumerate(events)
            ]
        )

    # Bound here and handed to the server, so the port is never free for another process.
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started and time.monotonic() < deadline:
        # exact-wait: polls a flag on this process's own server thread.
        time.sleep(0.01)
    try:
        yield f"http://127.0.0.1:{port}", bodies
    finally:
        server.should_exit = True
        thread.join(timeout=10)
        listener.close()


def _thread_after(events: list[dict], before: list[dict]) -> list[dict]:
    """The thread after a run: what was sent, then the assistant messages its events streamed."""
    added: dict[str, dict] = {}

    def assistant(message_id: str) -> dict:
        if message_id not in added:
            added[message_id] = {"id": message_id, "role": "assistant", "content": ""}
        return added[message_id]

    calls: dict[str, dict] = {}
    for event in events:
        kind = event.get("type")
        if kind == "TEXT_MESSAGE_START":
            assistant(str(event["messageId"]))
        elif kind == "TEXT_MESSAGE_CONTENT":
            message = assistant(str(event["messageId"]))
            message["content"] += event.get("delta") or ""
        elif kind == "TOOL_CALL_START":
            message = assistant(str(event.get("parentMessageId") or event["toolCallId"]))
            call = {"id": event["toolCallId"], "type": "function", "function": {"name": event["toolCallName"], "arguments": ""}}
            message.setdefault("toolCalls", []).append(call)
            calls[event["toolCallId"]] = call
        elif kind == "TOOL_CALL_ARGS":
            call = calls.get(event["toolCallId"])
            if call is not None:
                call["function"]["arguments"] += event.get("delta") or ""
    return [*before, *added.values()]


def run_job(
    post: Callable[[dict], str], *, model: str, runs: int = 64, earlier: list[dict] | None = None
) -> list[str]:
    """Drives the job to its answer through `post` (one AG-UI run, its SSE body back).

    The thread starts with the `earlier` messages, if any, before the job's question. Every run's
    handed-back call is answered with `result_of` its step and the whole thread sent back. Returns
    each run's SSE body, for what the person would see.
    """
    messages: list[dict] = [
        {"id": "standing-role:job-bot", "role": "system", "content": "You are Ledger Bot."},
        *(earlier or []),
        {"id": "u1", "role": "user", "content": QUESTION},
    ]
    streamed: list[str] = []
    for run in range(runs):
        text = post(
            {
                "threadId": "job-thread",
                "runId": f"job-run-{run}",
                "state": {},
                "messages": messages,
                "tools": [TOOL],
                "context": [],
                "forwardedProps": {"openbotModel": {"model": model}},
            }
        )
        streamed.append(text)
        events = run_events(text)
        types = [event["type"] for event in events]
        assert "RUN_FINISHED" in types and "RUN_ERROR" not in types, text
        thread = _thread_after(events, messages)
        answered = {message.get("toolCallId") for message in thread if message["role"] == "tool"}
        pending = [
            call
            for message in thread[len(messages) :]
            for call in message.get("toolCalls", [])
            if call["id"] not in answered
        ]
        if not pending:
            return streamed
        messages = [
            *thread,
            *(
                {
                    "id": f"result-{call['id']}",
                    "role": "tool",
                    "toolCallId": call["id"],
                    "content": result_of(int(call["id"].split("_")[-1])),
                }
                for call in pending
            ),
        ]
    raise AssertionError(f"the job did not end in {runs} runs")


def _sent(body: dict) -> str:
    """The conversation a request carried, as text, without cache markers (which move by design)."""

    def clean(value: Any) -> Any:
        if isinstance(value, dict):
            return {key: clean(item) for key, item in value.items() if key != "cache_control"}
        if isinstance(value, list):
            return [clean(item) for item in value]
        return value

    conversation = body.get("messages") if "messages" in body else body.get("input")
    return json.dumps(clean(conversation), sort_keys=True)


def reminders_in(body: dict) -> list[int]:
    """Where a request carried the reminder: the step whose result each one follows."""
    sent = _sent(body)
    found = []
    for match in re.finditer(re.escape(HEARD), sent):
        before = sent[: match.start()]
        steps = [int(step) for step in re.findall(r"JOB_RESULT_(\d+)_7f3a", before)]
        found.append(steps[-1] if steps else 0)
    return found


def prefix_through_reminders(body: dict) -> str:
    """The request's conversation up to the end of its last reminder: what must not change."""
    sent = _sent(body)
    end = sent.rfind(HEARD)
    return sent[: end + len(HEARD)] if end >= 0 else ""


def check_reminder_follows(body: dict, step: int) -> None:
    """The reminder sits right after `step`'s result: nothing of the next step comes between."""
    sent = _sent(body)
    result = sent.index(f"JOB_RESULT_{step}_7f3a")
    reminder = sent.index(HEARD, result)
    between = sent[result:reminder]
    assert call_id(step + 1) not in between and "JOB_RESULT_" not in between[1:] and LINE not in between, between


def check_each_request_extends_the_one_before(bodies: list[dict]) -> None:
    """Each request begins with the one before it: its `system`, `tools` and every message it sent.

    Claude Haiku, Sonnet and Opus 5.5 bind each thinking block to everything before it, and a request
    whose `system`, `tools` or earlier messages changed after a block was made is refused, "The block
    is bound to a different conversation" (platform.claude.com/docs/en/build-with-claude/
    preserved-thinking, read 2026-12-12); on every model it also starts the prompt cache over. So a
    Bot only adds to what it sends: the reminder, and anything that comes with it, goes at the end.
    FOUND LIVE, 12 Dec 2026: the Pydantic AI Bot on Claude Haiku 5.5 added a paragraph to its system
    prompt at the first reminder, and Claude refused that request and every one after it.
    """

    def clean(value: Any) -> Any:
        if isinstance(value, dict):
            return {key: clean(item) for key, item in value.items() if key != "cache_control"}
        if isinstance(value, list):
            return [clean(item) for item in value]
        return value

    def part(body: dict, key: str) -> str:
        return json.dumps(clean(body.get(key)), sort_keys=True)

    for at in range(1, len(bodies)):
        before, now = bodies[at - 1], bodies[at]
        for key in ("system", "instructions", "tools"):
            assert part(now, key) == part(before, key), f"request {at} changed `{key}`"
        conversation = "messages" if "messages" in before else "input"
        sent = clean(before.get(conversation) or [])
        assert clean((now.get(conversation) or [])[: len(sent)]) == sent, (
            f"request {at} changed what request {at - 1} sent"
        )


def check_never_shown(streamed: list[str]) -> None:
    """No run's events carry the reminder: not streamed text, not a snapshot."""
    for text in streamed:
        assert HEARD not in text, text

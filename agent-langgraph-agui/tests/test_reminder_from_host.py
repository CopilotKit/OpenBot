"""Progress reminders have one home: the host.

After five silent tool steps in a row, OpenBot's server adds a note in the person's turn, right
after the fifth step's results, for every Bot it runs over AG-UI. This Bot used to add its own copy
too, so it was reminded twice. Now it adds none, on every provider, and passes the host's note
through as it came.

Driven as the server drives a long job: each step is a run of its own, whose call is handed back,
answered, and sent back with the whole thread. Read where it matters: the requests that reach the
model provider at its HTTP boundary. Red before this Bot's copy was taken out (request 5 on carried
its note).
"""

import json
import sys
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

import httpx
import httpx2
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from test_model_choice import run, run_body
from test_progress_updates import sse
from test_provider_boundaries import _write_synthetic_chatgpt_store

LINE = "Ten records read so far; two are overdue. Carrying on."
TOOL_URL = "http://openbot.test/api/agent-tools/call"
ANTHROPIC = "http://anthropic.test"
# The words every progress reminder carries, the host's and this Bot's old one alike.
HEARD = "hasn't heard from you"
# The host's note, as OpenBot's server words it.
HOST_NOTE = (
    "(A note from the app running this conversation, not a message from the person.) "
    "The person hasn't heard from you in a while: say in a few words what you're doing, "
    "then continue."
)


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    for name in [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_BASE_URL",
        "BOT_MODEL",
        "BOT_PROVIDER",
        "CHATGPT_AUTH_FILE",
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
    ]:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", "synthetic-server-token")
    monkeypatch.setenv("AGENT_TOOL_TOKEN", "synthetic-tool-token")
    monkeypatch.setenv("OPENBOT_TOOL_URL", TOOL_URL)
    yield


def use(monkeypatch, provider):
    if provider == "anthropic":
        monkeypatch.setenv("BOT_PROVIDER", "anthropic")
        monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-synthetic")
        monkeypatch.setenv("ANTHROPIC_BASE_URL", ANTHROPIC)
    elif provider == "openai":
        monkeypatch.setenv("BOT_PROVIDER", "openai")
        monkeypatch.setenv("OPENAI_API_KEY", "sk-synthetic")
    elif provider == "compatible":
        monkeypatch.setenv("OPENAI_API_KEY", "synthetic-compatible-key")
        monkeypatch.setenv("OPENAI_BASE_URL", "http://compatible.test/v1")


def call_of(step):
    return {"id": f"call_{step}", "name": "read_record", "input": {"id": f"R{step}"}}


# Each provider's answer for one step: a line (or none) and a call, or the final words.


def anthropic_answer(body, step, line):
    updates = body.get("thinking", {}).get("display") == "updates"
    if step is None:
        blocks = [{"type": "text", "text": "All 30 records read: 10 are overdue."}]
    else:
        call = call_of(step)
        blocks = [{"type": "tool_use", **call}]
        if line and updates:
            # Claude Sonnet 5.5 under `display: "updates"`: its line is a signed thinking block.
            blocks.insert(0, {"type": "thinking", "thinking": line, "signature": f"sig-line-{step}"})
        elif line:
            blocks.insert(0, {"type": "text", "text": line})
        if updates:
            blocks.insert(0, {"type": "thinking", "thinking": "", "signature": f"sig-{step}"})
    stop = "end_turn" if step is None else "tool_use"
    return httpx2.Response(
        200, content=sse(body["model"], blocks, stop), headers={"content-type": "text/event-stream"}
    )


def chat_answer(body, step, line):
    delta = {"role": "assistant", "content": line or ("Done." if step is None else None)}
    if step is not None:
        call = call_of(step)
        delta["tool_calls"] = [
            {
                "index": 0,
                "id": call["id"],
                "type": "function",
                "function": {"name": call["name"], "arguments": json.dumps(call["input"])},
            }
        ]
    chunk = {
        "id": f"chatcmpl-{uuid4()}",
        "object": "chat.completion.chunk",
        "created": 0,
        "model": body["model"],
        "choices": [{"index": 0, "delta": delta, "finish_reason": None}],
    }
    done = {
        **chunk,
        "choices": [
            {"index": 0, "delta": {}, "finish_reason": "stop" if step is None else "tool_calls"}
        ],
    }
    return httpx2.Response(
        200,
        content=f"data: {json.dumps(chunk)}\n\ndata: {json.dumps(done)}\n\ndata: [DONE]\n\n".encode(),
        headers={"content-type": "text/event-stream"},
    )


def responses_answer(body, step, line):
    assert not line, "a Responses step here is always silent"
    if step is None:
        item = {
            "id": "msg-answer",
            "type": "message",
            "role": "assistant",
            "status": "completed",
            "content": [{"type": "output_text", "text": "Done.", "annotations": []}],
        }
    else:
        call = call_of(step)
        item = {
            "id": f"fc-{step}",
            "type": "function_call",
            "status": "completed",
            "call_id": call["id"],
            "name": call["name"],
            "arguments": json.dumps(call["input"]),
        }
    response = {
        "id": f"resp-{uuid4()}",
        "object": "response",
        "created_at": 0,
        "model": body["model"],
        "status": "completed",
        "output": [item],
        "parallel_tool_calls": False,
        "tool_choice": "auto",
        "tools": [],
        "usage": {"input_tokens": 1, "output_tokens": 1, "total_tokens": 2},
    }
    events = [
        {"type": "response.created", "response": {**response, "status": "in_progress", "output": []}},
        {"type": "response.output_item.added", "output_index": 0, "item": item},
        {"type": "response.output_item.done", "output_index": 0, "item": item},
        {"type": "response.completed", "response": response},
    ]
    return httpx2.Response(
        200,
        content="".join(
            f"event: {event['type']}\ndata: {json.dumps({**event, 'sequence_number': index})}\n\n"
            for index, event in enumerate(events)
        ).encode(),
        headers={"content-type": "text/event-stream"},
    )


@contextmanager
def provider(monkeypatch, steps, lines=(), refuse=None):
    """The model provider, answering request n with step n+1 until `steps`, then the answer.

    `refuse(body)` may answer a request with a refusal instead; it does not use up a step.
    """
    requests = []
    said = set(lines)
    model_send = httpx2.AsyncClient.send
    tool_send = httpx.AsyncClient.send

    async def model(client, request, **kwargs):
        if request.url.host not in ("anthropic.test", "api.openai.com", "compatible.test", "chatgpt.com"):
            return await model_send(client, request, **kwargs)
        body = json.loads(request.content)
        requests.append(body)
        refused = refuse(body) if refuse else None
        if refused is not None:
            refused.request = request
            return refused
        answered = len([r for r in requests if not (refuse and refuse(r))]) - 1
        step = answered + 1 if answered < steps else None
        line = LINE if step in said else None
        if request.url.path.endswith("/messages"):
            response = anthropic_answer(body, step, line)
        elif request.url.path.endswith("/responses"):
            response = responses_answer(body, step, line)
        else:
            response = chat_answer(body, step, line)
        response.request = request
        return response

    async def tool(client, request, **kwargs):
        if request.url.host != "openbot.test":
            return await tool_send(client, request, **kwargs)
        return httpx.Response(200, json={"text": "18C and dry"}, request=request)

    monkeypatch.setattr(httpx2.AsyncClient, "send", model)
    monkeypatch.setattr(httpx.AsyncClient, "send", tool)
    yield requests


def snapshot_of(events):
    return [event for event in events if event["type"] == "MESSAGES_SNAPSHOT"][-1]["messages"]


async def job(model, *, note_after=None):
    """One job, run to its answer the way the server runs it. Returns every event streamed.

    Each run's handed-back calls are answered and the thread sent back whole. With `note_after`,
    the caller adds the host's note in the person's turn right after that step's result, as
    OpenBot's server does after five silent steps.
    """
    body = run_body(model={"model": model}, tools=["read_record"], content="Go through the ledger.")
    streamed = []
    for step in range(1, 41):
        events = await run(body)
        streamed += events
        assert events[-1]["type"] == "RUN_FINISHED", events[-1]
        thread = snapshot_of(events)
        answered = {m.get("toolCallId") for m in thread if m["role"] == "tool"}
        pending = [
            call["id"]
            for m in thread
            if m["role"] == "assistant"
            for call in m.get("toolCalls") or []
            if call["id"] not in answered
        ]
        if not pending:
            return streamed
        body = {
            **body,
            "runId": str(uuid4()),
            "messages": [
                *thread,
                *(
                    {"id": f"result-{id}", "role": "tool", "toolCallId": id, "content": "18C and dry"}
                    for id in pending
                ),
                *(
                    [{"id": "host-note", "role": "user", "content": HOST_NOTE}]
                    if step == note_after
                    else []
                ),
            ],
        }
    raise AssertionError("the job never finished")


def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(
            part if isinstance(part, str) else str(part.get("text") or "")
            for part in content
            if isinstance(part, (str, dict))
        )
    return ""


def messages_of(body):
    return body.get("messages") or body.get("input") or []


def reminders_in(body):
    """The index of each message of a request that carries a progress reminder."""
    return [
        index
        for index, message in enumerate(messages_of(body))
        if HEARD in text_of(message.get("content"))
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("credential", "model"),
    [
        ("anthropic", "claude-sonnet-5-5"),
        ("anthropic", "claude-sonnet-5"),
        ("openai", "gpt-5.2"),
        ("compatible", "gemini-3.1-pro-preview"),
        ("plan", "gpt-5.6-sol"),
    ],
)
async def test_a_silent_job_gets_no_progress_reminder_from_this_bot_on_any_model(
    monkeypatch, tmp_path, credential, model
):
    if credential == "plan":
        auth_file = tmp_path / "chatgpt-auth.json"
        _write_synthetic_chatgpt_store(auth_file)
        monkeypatch.setenv("CHATGPT_AUTH_FILE", str(auth_file))
    else:
        use(monkeypatch, credential)
    with provider(monkeypatch, 8) as requests:
        events = await job(model)

    assert len(requests) == 9, "8 steps and the answer"
    for request in requests:
        assert reminders_in(request) == [], model
        # Nothing mid-thread from the harness: a system or developer message only at the top.
        roles = [message.get("role") for message in messages_of(request)]
        top = next(
            (at for at, role in enumerate(roles) if role not in ("system", "developer")),
            len(roles),
        )
        assert not [role for role in roles[top:] if role in ("system", "developer")], model
    assert not [e for e in events if HEARD in json.dumps(e)]


@pytest.mark.asyncio
async def test_the_hosts_note_reaches_the_model_once_after_the_fifth_steps_results(monkeypatch):
    use(monkeypatch, "anthropic")
    with provider(monkeypatch, 8) as requests:
        await job("claude-sonnet-5-5", note_after=5)

    assert len(requests) == 9
    for request in requests[:5]:
        assert reminders_in(request) == []
    # Request 5 makes step 6: the host's note ends what it is sent, in the person's turn, after
    # step 5's result, and nothing else is added beside it.
    sent = messages_of(requests[5])
    [at] = reminders_in(requests[5])
    assert at == len(sent) - 1
    assert sent[at]["role"] == "user"
    assert HOST_NOTE in text_of(sent[at]["content"])
    assert '"call_5"' in json.dumps(sent[at - 1 : at + 1]), "it follows step 5's result"
    assert not [message for message in sent if message.get("role") == "system"]

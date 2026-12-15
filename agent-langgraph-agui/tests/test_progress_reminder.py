"""A word now and then on a long job.

Live, Claude Sonnet 5.5 on this Bot wrote one line on a 30-step job, twice. After five silent tool
steps in a row, the next model call is sent a short reminder to say a line, right after the latest
results (Anthropic's harness reminder, progress_reminder.py). One per silent stretch, none on a
short job, a line from the model starts the count again, and the person never sees it.

Driven as the server drives a long job: each step is a run of its own, whose call is handed back,
answered, and sent back with the whole thread; and, for a deployment's own tools, as one run that
answers its calls itself step after step. Read where it matters: the requests that reach the model
provider at its HTTP boundary, and the AG-UI events the person's screen is drawn from.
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

from src import progress_reminder
from src.progress_reminder import REMINDER, REMINDER_IN_TURN
from test_model_choice import run, run_body
from test_progress_updates import sse
from test_provider_boundaries import _write_synthetic_chatgpt_store

LINE = "Ten records read so far; two are overdue. Carrying on."
TOOL_URL = "http://openbot.test/api/agent-tools/call"
ANTHROPIC = "http://anthropic.test"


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
    progress_reminder._system_refused.clear()
    yield
    progress_reminder._system_refused.clear()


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


async def job(model, *, deployment=False):
    """One job, run to its answer the way the server runs it. Returns every event streamed.

    Each run's handed-back calls are answered and the thread sent back whole; with `deployment`
    the tool is the deployment's, and one run answers every call itself.
    """
    body = run_body(model={"model": model}, tools=["read_record"], content="Go through the ledger.")
    if deployment:
        body["forwardedProps"]["openbotDeploymentTools"] = ["read_record"]
    streamed = []
    for _ in range(40):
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
    """The index of each message of a request that carries the reminder."""
    return [
        index
        for index, message in enumerate(messages_of(body))
        if REMINDER in text_of(message.get("content"))
    ]


def assert_never_shown(events):
    streamed = "".join(e["delta"] for e in events if e["type"] == "TEXT_MESSAGE_CONTENT")
    assert "hasn't heard" not in streamed, "no reminder streamed"
    # Not in any event, the LangChain events the integration passes on as RAW and `rawEvent`
    # included, nor in the snapshot the conversation is kept as.
    carrying = sorted({e["type"] for e in events if "hasn't heard" in json.dumps(e)})
    assert carrying == [], "no reminder in any event or snapshot"


def follows_call(body, index, call_id):
    """Whether the message before `index` carries the result of `call_id`."""
    return f'"{call_id}"' in json.dumps(messages_of(body)[index - 1])


@pytest.mark.asyncio
async def test_a_30_step_job_that_stays_silent_is_reminded_once_after_the_fifth_step_and_it_stays_there(
    monkeypatch,
):
    use(monkeypatch, "anthropic")
    with provider(monkeypatch, 30) as requests:
        events = await job("claude-sonnet-5-5")

    assert len(requests) == 31, "30 steps and the answer"
    # Requests 0 to 4 make steps 1 to 5: nothing yet.
    for request in requests[:5]:
        assert reminders_in(request) == []
    # Request 5 makes step 6, the first after five silent steps: the reminder ends what it is sent,
    # a system message right after step 5's result.
    first = messages_of(requests[5])
    [at] = reminders_in(requests[5])
    assert at == len(first) - 1, "after the latest results"
    assert first[at] == {"role": "system", "content": REMINDER}
    assert first[at - 1]["role"] == "user"
    assert follows_call(requests[5], at, "call_5"), "it follows step 5's result"
    # Every later request keeps it in the same place, everything before it unchanged, and gets no
    # second one: one per silent stretch.
    for request in requests[6:]:
        assert reminders_in(request) == [at]
        assert messages_of(request)[: at + 1] == first, "an unchanged prefix, so the cache holds"
    assert_never_shown(events)


@pytest.mark.asyncio
async def test_a_short_job_is_never_reminded(monkeypatch):
    use(monkeypatch, "anthropic")
    with provider(monkeypatch, 4) as requests:
        events = await job("claude-sonnet-5-5")

    assert len(requests) == 5
    for request in requests:
        assert reminders_in(request) == []
    assert_never_shown(events)


@pytest.mark.asyncio
async def test_a_line_from_the_model_starts_the_count_again(monkeypatch):
    # Steps 1-4 silent, 5 says a line, 6-10 silent, 11 silent, 12 says a line, 13-17 silent.
    use(monkeypatch, "anthropic")
    with provider(monkeypatch, 20, lines=[5, 12]) as requests:
        events = await job("claude-sonnet-5-5")

    reminded = [index for index, request in enumerate(requests) if reminders_in(request)]
    assert reminded[0] == 10, "the call after step 10, not after step 5"
    [first] = reminders_in(requests[10])
    assert follows_call(requests[10], first, "call_10")
    for request in requests[11:17]:
        assert reminders_in(request) == [first]
    # After step 12's line, five more silent steps (13-17) earn a second one, after step 17.
    second = reminders_in(requests[17])
    assert len(second) == 2 and second[0] == first
    assert follows_call(requests[17], second[1], "call_17")
    # The lines the model wrote are what the person sees, and only those.
    streamed = "".join(e["delta"] for e in events if e["type"] == "TEXT_MESSAGE_CONTENT")
    assert streamed.count(LINE) == 2
    assert_never_shown(events)


@pytest.mark.asyncio
async def test_a_run_that_answers_its_own_calls_is_reminded_the_same_way(monkeypatch):
    # A deployment's tool: the run answers each call itself, step after step, and a line said as a
    # progress update in this run (a thinking block, not yet the thread's text) counts as a line.
    use(monkeypatch, "anthropic")
    with provider(monkeypatch, 13, lines=[3]) as requests:
        events = await job("claude-sonnet-5-5", deployment=True)

    assert len(requests) == 14
    reminded = [index for index, request in enumerate(requests) if reminders_in(request)]
    assert reminded == list(range(8, 14)), "five silent steps after the line at step 3"
    [at] = reminders_in(requests[8])
    assert follows_call(requests[8], at, "call_8")
    for request in requests[9:]:
        assert reminders_in(request) == [at]
    assert_never_shown(events)


@pytest.mark.asyncio
async def test_a_claude_proxy_that_refuses_a_system_message_mid_thread_is_reminded_in_the_persons_turn(
    monkeypatch,
):
    def refuse(body):
        if not any(message["role"] == "system" for message in body["messages"]):
            return None
        return httpx2.Response(
            400,
            json={
                "type": "error",
                "error": {
                    "type": "invalid_request_error",
                    "message": "messages.12.role: Input should be 'user' or 'assistant', not 'system'",
                },
            },
        )

    use(monkeypatch, "anthropic")
    with provider(monkeypatch, 7, refuse=refuse) as requests:
        events = await job("claude-sonnet-5-5")

    refusals = [r for r in requests if any(m["role"] == "system" for m in r["messages"])]
    assert len(refusals) == 1, "refused once, then asked the other way"
    last = requests[-1]
    [at] = reminders_in(last)
    assert REMINDER_IN_TURN in text_of(messages_of(last)[at]["content"])
    assert_never_shown(events)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("credential", "model", "form"),
    [
        ("openai", "gpt-5.2", "system"),
        ("compatible", "gemini-3.1-pro-preview", "turn"),
        ("anthropic", "claude-sonnet-5", "turn"),
        ("plan", "gpt-5.6-sol", "turn"),
    ],
)
async def test_every_model_is_reminded_in_the_form_its_provider_takes(
    monkeypatch, tmp_path, credential, model, form
):
    if credential == "plan":
        # A ChatGPT plan: its integration folds every system message into the developer message at
        # the top of the input, so the reminder goes in the person's turn and that top stays as it
        # was.
        auth_file = tmp_path / "chatgpt-auth.json"
        _write_synthetic_chatgpt_store(auth_file)
        monkeypatch.setenv("CHATGPT_AUTH_FILE", str(auth_file))
    else:
        use(monkeypatch, credential)
    with provider(monkeypatch, 7) as requests:
        events = await job(model)

    assert len(requests) == 8
    for request in requests[:5]:
        assert reminders_in(request) == [], model
    for request in requests[5:]:
        assert len(reminders_in(request)) == 1, model
    reminder = messages_of(requests[5])[reminders_in(requests[5])[0]]
    if form == "system":
        assert reminder["role"] in ("system", "developer"), reminder
        assert text_of(reminder["content"]) == REMINDER
    else:
        assert reminder["role"] == "user", reminder
        assert REMINDER_IN_TURN in text_of(reminder["content"])
    if credential == "plan":
        assert not any("instructions" in request for request in requests)
        tops = {json.dumps(request["input"][0], sort_keys=True) for request in requests}
        assert len(tops) == 1, tops
        assert json.loads(tops.pop())["role"] == "developer"
    assert_never_shown(events)

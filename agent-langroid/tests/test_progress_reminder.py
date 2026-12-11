"""A word now and then on a long job.

Live, Claude Sonnet 5.5 on this Bot showed no line at all on a 30-step job: ag-ui-langroid drops
the words a model writes alongside a tool call, and the model wrote few. The words now go out with
the call, and after five silent tool steps in a row the next model call is sent a short reminder to
say a line, right after the latest results (Anthropic's harness reminder, shared/silent_steps.py).
One per silent stretch, none on a short job, a line from the model starts the count again, and the
person never sees it.

Driven as OpenBot's server drives a long job: each step is a run of its own, whose call is handed
back, answered, and sent back with the whole thread. The real Langroid and litellm stack, with only
the provider's HTTP replaced; read where it matters: what the provider receives, and the events the
person's screen is drawn from.
"""

import importlib
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))

from silent_steps import REMINDER, REMINDER_IN_TURN  # noqa: E402

TOKEN = "test-token"
LINE = "Ten records read so far; all paid. Carrying on."
TOOL = {
    "name": "read_record",
    "description": "Read one record of the ledger by its id.",
    "parameters": {
        "type": "object",
        "properties": {"id": {"type": "string"}},
        "required": ["id"],
    },
}


def _sse(events):
    return "".join(f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in events)


def _anthropic(body, step, line):
    """One Claude step: its words, if any, then a call; or the answer once the job is done."""
    content = []
    if line:
        content.append({"type": "text", "text": line})
    if step is not None:
        content.append(
            {"type": "tool_use", "id": f"call_{step}", "name": TOOL["name"], "input": {"id": f"R{step}"}}
        )
    stop = "tool_use" if step is not None else "end_turn"
    message = {"id": "msg", "type": "message", "role": "assistant", "model": body["model"], "stop_sequence": None}
    if not body.get("stream"):
        return "application/json", json.dumps(
            {**message, "content": content, "stop_reason": stop, "usage": {"input_tokens": 1, "output_tokens": 1}}
        )
    events = [
        ("message_start", {"type": "message_start", "message": {**message, "content": [], "stop_reason": None, "usage": {"input_tokens": 1, "output_tokens": 0}}}),
    ]
    for index, block in enumerate(content):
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
    return "text/event-stream", _sse(events)


def _openai(body, step, line):
    message = {"role": "assistant", "content": line or None}
    if step is not None:
        message["tool_calls"] = [
            {"id": f"call_{step}", "type": "function", "function": {"name": TOOL["name"], "arguments": json.dumps({"id": f"R{step}"})}}
        ]
    else:
        message["content"] = "All records read."
    finish = "tool_calls" if step is not None else "stop"
    if not body.get("stream"):
        return "application/json", json.dumps(
            {"id": "c", "object": "chat.completion", "created": 0, "model": body["model"],
             "choices": [{"index": 0, "message": message, "finish_reason": finish}],
             "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}
        )
    delta = dict(message)
    for index, call in enumerate(delta.get("tool_calls", [])):
        call["index"] = index
    base = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": body["model"]}
    chunks = [
        {**base, "choices": [{"index": 0, "delta": delta, "finish_reason": None}]},
        {**base, "choices": [{"index": 0, "delta": {}, "finish_reason": finish}]},
    ]
    return "text/event-stream", "".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n"


class _Provider:
    """Anthropic's and OpenAI's APIs, scripted: step after step of tool calls, then an answer."""

    def __init__(self, steps, lines):
        self.requests = []
        provider = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["content-length"])))
                index = len(provider.requests)
                provider.requests.append(body)
                step = index + 1 if index < steps else None
                line = LINE if step in lines else None
                answer = _anthropic if self.path.endswith("/messages") else _openai
                kind, data = answer(body, step, line)
                data = data.encode()
                self.send_response(200)
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base = f"http://127.0.0.1:{self.server.server_port}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)


def _environment(provider, model, base):
    if provider == "anthropic":
        # litellm reads ANTHROPIC_API_BASE for Anthropic's address.
        return {"BOT_PROVIDER": "anthropic", "BOT_MODEL": model, "ANTHROPIC_API_KEY": "test-key",
                "ANTHROPIC_BASE_URL": base, "ANTHROPIC_API_BASE": base, "OPENAI_API_KEY": "",
                "OPENAI_BASE_URL": ""}
    return {"BOT_PROVIDER": "openai", "BOT_MODEL": model, "OPENAI_API_KEY": "test-key",
            "OPENAI_BASE_URL": f"{base}/v1", "ANTHROPIC_API_KEY": "", "ANTHROPIC_BASE_URL": "",
            # Each test owns a different provider; don't reuse a client for a closed port.
            "OPENAI_USE_CACHED_CLIENT": "false"}


def _events(response):
    assert response.status_code == 200, response.text
    return [json.loads(line[5:]) for line in response.text.splitlines() if line.startswith("data:")]


def run_job(monkeypatch, *, steps, lines=(), provider="anthropic", model="claude-sonnet-5-5"):
    """One job, run to its answer the way the server runs it. Every provider request, every event."""
    fake = _Provider(steps, set(lines))
    try:
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        monkeypatch.delenv("ANTHROPIC_AUTH_TOKEN", raising=False)
        monkeypatch.delenv("OPENAI_API_BASE", raising=False)
        for key, value in _environment(provider, model, fake.base).items():
            monkeypatch.setenv(key, value)
        from src import main

        main = importlib.reload(main)
        client = TestClient(main.app)
        messages = [
            {"id": "standing-role:bot", "role": "system", "content": "You are Ledger Bot."},
            {"id": "u1", "role": "user", "content": "Read the ledger from R1 to the end."},
        ]
        events = []
        for runs in range(steps + 1):
            streamed = _events(
                client.post(
                    "/",
                    json={"threadId": "job", "runId": f"run-{runs}", "state": {}, "messages": messages,
                          "tools": [TOOL], "context": [], "forwardedProps": {}},
                    headers={"x-openbot-agent-token": TOKEN},
                )
            )
            events += streamed
            assert streamed[-1]["type"] == "RUN_FINISHED", streamed
            words = "".join(e["delta"] for e in streamed if e["type"] == "TEXT_MESSAGE_CONTENT")
            calls = [e for e in streamed if e["type"] == "TOOL_CALL_START"]
            if not calls:
                break
            # The thread as the server keeps it: the step's words and its call, then the result.
            messages = [
                *messages,
                {"id": calls[0]["parentMessageId"], "role": "assistant", "content": words,
                 "toolCalls": [{"id": c["toolCallId"], "type": "function",
                                "function": {"name": c["toolCallName"], "arguments": json.dumps({"id": f"R{runs + 1}"})}}
                               for c in calls]},
                *[{"id": f"result-{c['toolCallId']}", "role": "tool", "toolCallId": c["toolCallId"],
                   "content": f"result of step {runs + 1}"} for c in calls],
            ]
        return fake.requests, events
    finally:
        fake.close()


def _text(content):
    if isinstance(content, str):
        return content
    return "".join(part.get("text", "") for part in content or [] if isinstance(part, dict))


def _plain(messages):
    """Messages without a cache breakpoint, which a client may move to the latest turn on each call."""
    plain = []
    for message in messages:
        content = message.get("content")
        if isinstance(content, list):
            content = [{k: v for k, v in part.items() if k != "cache_control"} for part in content]
            if len(content) == 1 and content[0].get("type") == "text":
                content = content[0]["text"]
        plain.append({**message, "content": content})
    return plain


def reminders_in(request):
    """The index of each message of a request that carries the reminder."""
    return [i for i, m in enumerate(request["messages"]) if REMINDER in _text(m.get("content"))]


def assert_never_shown(events):
    streamed = json.dumps(events)
    assert "hasn't heard" not in streamed, "no reminder in what the person is sent"


def test_a_30_step_job_that_stays_silent_is_reminded_once_after_the_fifth_silent_step_and_it_stays_where_it_was_sent(monkeypatch):
    requests, events = run_job(monkeypatch, steps=30)
    assert len(requests) == 31, "30 steps and the answer"
    # Requests 0 to 4 make steps 1 to 5: nothing yet.
    for request in requests[:5]:
        assert reminders_in(request) == []
    # Request 5 makes step 6, the first after five silent steps: the reminder ends what it is sent,
    # in the person's turn and said to be the app's, right after step 5's result.
    # litellm sends it in the same turn as the results, after them.
    first = requests[5]["messages"]
    [at] = reminders_in(requests[5])
    assert at == len(first) - 1, "after the latest results"
    assert first[at]["role"] == "user"
    assert REMINDER_IN_TURN in _text(first[at]["content"])
    sent = json.dumps(first[at - 1 :])
    assert sent.index("result of step 5") < sent.index(REMINDER_IN_TURN), "it follows step 5's result"
    # Every later request keeps it in the same place, everything before it unchanged, and gets no
    # second one: one per silent stretch.
    for request in requests[6:]:
        assert reminders_in(request) == [at]
        assert _plain(request["messages"][: at + 1]) == _plain(first), "an unchanged prefix, so the cache holds"
    assert_never_shown(events)


def test_a_short_job_is_never_reminded(monkeypatch):
    requests, events = run_job(monkeypatch, steps=4)
    assert len(requests) == 5
    for request in requests:
        assert reminders_in(request) == []
    assert_never_shown(events)


def test_a_line_from_the_model_starts_the_count_again(monkeypatch):
    # Steps 1-4 silent, 5 says a line, 6-10 silent, 11 silent, 12 says a line, 13-17 silent.
    requests, events = run_job(monkeypatch, steps=20, lines=(5, 12))
    first_reminded = next(i for i, r in enumerate(requests) if reminders_in(r))
    assert first_reminded == 10, "the call after step 10, not after step 5"
    [first] = reminders_in(requests[10])
    assert "result of step 10" in json.dumps(requests[10]["messages"][first - 1 : first + 1])
    for request in requests[11:17]:
        assert reminders_in(request) == [first]
    # After step 12's line, five more silent steps (13-17) earn a second one, after step 17.
    second = reminders_in(requests[17])
    assert len(second) == 2
    assert "result of step 17" in json.dumps(requests[17]["messages"][second[1] - 1 : second[1] + 1])
    assert_never_shown(events)


def test_the_words_a_model_says_with_a_call_reach_the_person(monkeypatch):
    # ag-ui-langroid dropped them; they are the line the person sees while the job runs.
    requests, events = run_job(monkeypatch, steps=3, lines=(2,))
    texts = [e for e in events if e["type"] == "TEXT_MESSAGE_CONTENT"]
    assert [e["delta"] for e in texts][:1] == [LINE]
    # Sent as the message the call belongs to, so the screen shows them together.
    call = [e for e in events if e["type"] == "TOOL_CALL_START"][1]
    assert call["parentMessageId"] == texts[0]["messageId"]
    # And the model is sent its own words back with its call on the next step.
    assert LINE in json.dumps(requests[2]["messages"])


@pytest.mark.parametrize("model", ["gpt-4.1"])
def test_an_openai_model_is_reminded_with_a_system_message(monkeypatch, model):
    requests, events = run_job(monkeypatch, steps=7, provider="openai", model=model)
    for request in requests[:5]:
        assert reminders_in(request) == []
    for request in requests[5:]:
        assert len(reminders_in(request)) == 1
    sent = requests[5]["messages"]
    [at] = reminders_in(requests[5])
    assert sent[at - 1]["role"] == "tool"
    assert sent[at] == {"role": "system", "content": REMINDER}
    assert_never_shown(events)


SANITISED = "sanitised to satisfy protocol"


def test_a_silent_step_reaches_claude_as_its_tool_call_and_nothing_said(monkeypatch):
    """A step that only calls a tool is sent to Claude as that call, with no words in front of it.

    The thread hands back a step that only called a tool with empty words, and LiteLLM sends Claude
    an empty turn as "[System: Empty message content sanitised to satisfy protocol]", as though the
    model had said it (BerriAI/litellm#24498). Claude then copies the line from its own history and
    says it to the person, and each copy, being a line, starts the reminder's count again.
    """
    requests, events = run_job(monkeypatch, steps=7)
    for index, request in enumerate(requests):
        assert SANITISED not in json.dumps(request), f"request {index} puts words in the model's mouth"
    # Each silent step went out as just its call.
    steps = [m["content"] for m in requests[-1]["messages"] if m["role"] == "assistant"]
    assert len(steps) == 7
    assert all(
        [block["type"] for block in content] == ["tool_use"] for content in steps
    ), steps
    assert len(reminders_in(requests[5])) == 1, "the stretch was counted as silent"
    assert SANITISED not in json.dumps(events)

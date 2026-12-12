"""Claude's thinking goes back to it on every later step and turn, the AG-UI way.

Each step of a turn is a run of its own: the run ends at the step's calls, the server runs them and
sends the whole thread back. This harness carries a step on in the Claude Code query that made it
while that query still runs, and Claude Code keeps the step's thinking there itself. Every other run
is a new query, built from the thread alone (`replay`): the person's next message, a step whose
query ran out of time while the person decided, a restart, another replica. The thread kept each
step's words and calls and nothing else, so such a query was sent no thinking at all, and Claude
planned again from nothing (2.2x the time on Claude Opus 5.5, measured live on 11 Dec 2026).

Now each step's content goes out with its message as a REASONING_ENCRYPTED_VALUE in OpenBot's one
format (`shared/reasoning_carry.py`), and a new query resumes a Claude Code session made from the
thread (`session.py`), each step its own assistant message with its thinking back in place.

Run on the real Claude Code this harness ships, through the harness's own routes, against a stand-in
for the Messages API that refuses a thinking block it never signed (`shared/reasoning_contract.py`).
Each run's events are applied to the thread as AG-UI's client applies them, and the next run is sent
that thread, as the server sends it.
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
from harness_contract import run_events  # noqa: E402
from reasoning_carry import read_artefact  # noqa: E402
from reasoning_contract import (  # noqa: E402
    WEATHER,
    fake_reasoning_provider,
    label,
    pending_calls,
    reasoning_environment,
    run_two_turns,
    sent_back,
    thread_after,
)

TOKEN = "contract-token"
ASKED = {"id": "u1", "role": "user", "content": "What is the weather in Lima?"}
RESULT = '{"temp_c": 11, "conditions": "light rain"}'


@pytest.fixture
def app_for(monkeypatch, tmp_path):
    """The harness's app, started as its container starts it, with `environment`'s provider."""

    def build(environment):
        for name, value in environment.items():
            if name.startswith(("ANTHROPIC_",)):
                monkeypatch.setenv(name, value)
        monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
        monkeypatch.delenv("ENABLE_TOOL_SEARCH", raising=False)
        monkeypatch.setenv("CLAUDE_CODE_MAX_RETRIES", "0")
        monkeypatch.setenv("HOME", str(tmp_path))
        monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / ".claude"))
        monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
        from src import main

        return importlib.reload(main).app

    return build


def assistant_steps(body):
    return [m for m in body["messages"] if m.get("role") == "assistant" and isinstance(m.get("content"), list)]


@pytest.mark.parametrize("warm", [True, False], ids=["same-process", "fresh-process"])
def test_every_step_and_the_next_turn_send_claudes_thinking_back(app_for, warm):
    result = run_two_turns(app_for, "anthropic", token=TOKEN, warm=warm)
    requests = result["requests"]
    assert [r.get("refused") for r in requests if r.get("refused")] == []
    assert len(requests) == 4, [r["path"] for r in requests]
    # Within the turn Claude Code's own query carries each step's thinking; the next turn is a new
    # query, which now resumes a session made from the thread with every step's thinking in place.
    assert [sent_back(r) for r in requests] == [
        [],
        ["sig-1"],
        ["sig-1", "sig-2"],
        ["sig-1", "sig-2", "sig-3"],
    ]
    # Each step goes back as Claude answered it: its thinking first, then its call or its words.
    shapes = [[b["type"] for b in m["content"]] for m in assistant_steps(requests[3]["body"])]
    assert shapes == [["thinking", "tool_use"], ["thinking", "tool_use"], ["thinking", "text"]]
    # The thread holds every step's value on the step's own message, in OpenBot's one format.
    steps = [m for m in result["first"] if m.get("role") == "assistant"]
    assert len(steps) == 3
    for message in steps:
        value = read_artefact(message.get("encryptedValue"))
        assert value is not None and value["family"] == "anthropic", message
        assert [label(p.get("signature")) for p in value["parts"] if p["type"] == "thinking"]
    # And the replay never quotes a value back to the model as text.
    assert "openbot.reasoning" not in json.dumps(requests[3]["body"])


def test_a_step_answered_by_a_new_query_gets_its_thinking_back(app_for):
    """A step's result that reaches a process whose query is gone (a restart, another replica, a
    query that ran out of time while the person decided) is answered by a new query: it now resumes
    the session with the step's thinking, and the call's result as the result it is."""
    headers = {"x-openbot-agent-token": TOKEN}

    def run(client, run_id, messages):
        response = client.post(
            "/model",
            headers=headers,
            json={
                "threadId": "mid-turn",
                "runId": run_id,
                "state": {},
                "messages": messages,
                "tools": [WEATHER],
                "context": [],
                "forwardedProps": {"openbotModel": {"model": "claude-opus-5-5"}},
            },
        )
        assert response.status_code == 200, response.text
        events = run_events(response.text)
        assert [e for e in events if e.get("type") == "RUN_ERROR"] == []
        return thread_after(messages, events)

    with fake_reasoning_provider() as (base, requests):
        with TestClient(app_for(reasoning_environment("anthropic", base))) as client:
            thread = [ASKED]
            for step in range(3):
                thread = run(client, f"run-{step}", thread)
                # The query waiting on the browser is ended, as its time bound or a restart ends
                # it: no step is carried on in the query that made the step before it.
                cancelled = client.post("/model/cancel", headers=headers, json={"threadId": "mid-turn"})
                assert cancelled.status_code == 200
                pending = pending_calls(thread)
                if not pending:
                    break
                thread = [
                    *thread,
                    *({"id": f"result-{c}", "role": "tool", "toolCallId": c, "content": RESULT} for c in pending),
                ]

    assert [r.get("refused") for r in requests if r.get("refused")] == []
    assert [sent_back(r) for r in requests] == [[], ["sig-1"], ["sig-1", "sig-2"]]
    # The call's result reached the model as the result of its call, not as a line of history.
    second = requests[1]["body"]["messages"]
    results = [b for m in second if isinstance(m.get("content"), list) for b in m["content"] if b.get("type") == "tool_result"]
    assert [b["tool_use_id"] for b in results] == ["toolu_1"]
    assert "light rain" in json.dumps(results[0]["content"])


@pytest.fixture
def refusing_model():
    """A Messages API on a model that refuses a thinking block whose prefix changed, as Claude Fable
    5.2 and Mythos 5.1 and 5.2 do (400, "bound to a different conversation";
    https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks). Its
    first answer calls the weather tool with a signed thinking block; any later request that sends
    that block back is refused; one that does not is answered in words."""
    asked = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _send(self, status, payload, kind):
            self.send_response(status)
            self.send_header("content-type", kind)
            self.send_header("content-length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
            if not self.path.startswith("/v1/messages") or "count_tokens" in self.path:
                self._send(404, b"{}", "application/json")
                return
            tools = [t.get("name") for t in body.get("tools") or []]
            weather = next((name for name in tools if str(name).endswith("get_weather")), None)
            if weather is None:
                blocks = [{"type": "text", "text": "Weather in Lima"}]
            else:
                asked.append(body)
                carried = [
                    (at, place)
                    for at, message in enumerate(body["messages"])
                    if message.get("role") == "assistant" and isinstance(message.get("content"), list)
                    for place, block in enumerate(message["content"])
                    if block.get("type") == "thinking"
                ]
                if carried and len(asked) >= 2:
                    at, place = carried[0]
                    error = {
                        "type": "error",
                        "error": {
                            "type": "invalid_request_error",
                            "message": f"messages.{at}.content.{place}: The block is bound to a different conversation.",
                        },
                    }
                    self._send(400, json.dumps(error).encode(), "application/json")
                    return
                if len(asked) == 1:
                    blocks = [
                        {"type": "thinking", "thinking": "", "signature": "c2lnLTE="},
                        {"type": "tool_use", "id": "toolu_1", "name": weather, "input": {"city": "Lima"}},
                    ]
                else:
                    blocks = [{"type": "text", "text": "Rain in Lima."}]
            stop = "tool_use" if blocks[-1]["type"] == "tool_use" else "end_turn"
            head = {"id": f"msg_{len(asked)}", "type": "message", "role": "assistant", "model": body.get("model"), "stop_sequence": None}
            events = [{"type": "message_start", "message": {**head, "content": [], "stop_reason": None, "usage": {"input_tokens": 1, "output_tokens": 0}}}]
            for index, block in enumerate(blocks):
                if block["type"] == "thinking":
                    start, delta = {"type": "thinking", "thinking": "", "signature": ""}, {"type": "signature_delta", "signature": block["signature"]}
                elif block["type"] == "tool_use":
                    start, delta = {**block, "input": {}}, {"type": "input_json_delta", "partial_json": json.dumps(block["input"])}
                else:
                    start, delta = {"type": "text", "text": ""}, {"type": "text_delta", "text": block["text"]}
                events += [
                    {"type": "content_block_start", "index": index, "content_block": start},
                    {"type": "content_block_delta", "index": index, "delta": delta},
                    {"type": "content_block_stop", "index": index},
                ]
            events += [
                {"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 1}},
                {"type": "message_stop"},
            ]
            if body.get("stream"):
                payload = "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events)
                self._send(200, payload.encode(), "text/event-stream")
            else:
                message = {**head, "content": blocks, "stop_reason": stop, "usage": {"input_tokens": 1, "output_tokens": 1}}
                self._send(200, json.dumps(message).encode(), "application/json")

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}", asked
    finally:
        server.shutdown()
        server.server_close()


def test_a_model_that_refuses_the_carried_thinking_still_answers(app_for, refusing_model):
    """Where the model refuses a thinking block sent back, the turn still ends in an answer: the
    step goes again without it, as before this change, and the person never sees the refusal."""
    base, asked = refusing_model
    headers = {"x-openbot-agent-token": TOKEN}
    with TestClient(app_for({"ANTHROPIC_API_KEY": "contract-key", "ANTHROPIC_BASE_URL": base})) as client:

        def run(run_id, messages):
            response = client.post(
                "/model",
                headers=headers,
                json={
                    "threadId": "refused",
                    "runId": run_id,
                    "state": {},
                    "messages": messages,
                    "tools": [WEATHER],
                    "context": [],
                    "forwardedProps": {"openbotModel": {"model": "claude-fable-5-2"}},
                },
            )
            assert response.status_code == 200, response.text
            return run_events(response.text)

        first = run("run-1", [ASKED])
        thread = thread_after([ASKED], first)
        assert pending_calls(thread) == ["toolu_1"]
        client.post("/model/cancel", headers=headers, json={"threadId": "refused"})
        later = run("run-2", [*thread, {"id": "result-1", "role": "tool", "toolCallId": "toolu_1", "content": RESULT}])

    assert [e for e in later if e.get("type") == "RUN_ERROR"] == []
    assert "Rain in Lima." in "".join(e.get("delta", "") for e in later if e.get("type") == "TEXT_MESSAGE_CONTENT")
    # The thinking went back first, and the step that answered was sent without it.
    assert any("thinking" in json.dumps(body["messages"]) for body in asked[1:])
    assert "thinking" not in json.dumps(asked[-1]["messages"])

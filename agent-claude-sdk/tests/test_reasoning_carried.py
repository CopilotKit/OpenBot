"""Claude's thinking goes back to it on every later step and turn, the AG-UI way.

Each step of a turn is a run of its own: the run ends at the step's calls, the server runs them and
sends the whole thread back. This harness carries a step on in the Claude Code query that made it,
and Claude Code keeps the step's thinking there itself. The person's next message was always a new
query, sent the whole thread as one labelled message (`replay`): none of the thinking before it, and
nothing of the conversation as Claude Code had sent it, so nothing of it read from the cache either.

Now each step's content goes out with its message as a REASONING_ENCRYPTED_VALUE in OpenBot's one
format (`shared/reasoning_carry.py`), and a new turn goes on in the Claude Code session the last one
ended in, where that session still holds the thread (`session.py`).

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
from reasoning_carry import artefact, read_artefact  # noqa: E402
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
HEADERS = {"x-openbot-agent-token": TOKEN}
ASKED = {"id": "u1", "role": "user", "content": "What is the weather in Lima?"}
FOLLOW_UP = {"id": "u2", "role": "user", "content": "And tomorrow?"}
RESULT = '{"temp_c": 11, "conditions": "light rain"}'


@pytest.fixture
def app_for(monkeypatch, tmp_path):
    """The harness's app, started as its container starts it, with `environment`'s provider."""

    def build(environment):
        for name, value in environment.items():
            if name.startswith("ANTHROPIC_"):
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


def turn(client, thread_id, messages, model="claude-opus-5-5"):
    """One turn on the model endpoint, carried as the server carries it: run, apply the events,
    answer the calls left, run again. The thread after it."""
    thread = messages
    for step in range(6):
        response = client.post(
            "/model",
            headers=HEADERS,
            json={
                "threadId": thread_id,
                "runId": f"{thread_id}-{len(messages)}-{step}",
                "state": {},
                "messages": thread,
                "tools": [WEATHER],
                "context": [],
                "forwardedProps": {"openbotModel": {"model": model}},
            },
        )
        assert response.status_code == 200, response.text
        events = run_events(response.text)
        assert [e for e in events if e.get("type") == "RUN_ERROR"] == []
        thread = thread_after(thread, events)
        pending = pending_calls(thread)
        if not pending:
            return thread
        thread = [*thread, *({"id": f"result-{c}", "role": "tool", "toolCallId": c, "content": RESULT} for c in pending)]
    raise AssertionError("the turn never ended")


def plain(messages):
    """Messages without the cache marks Claude Code moves along the conversation each request:
    they say where to cache and are not content the prefix check compares."""
    return json.loads(
        json.dumps(messages), object_hook=lambda o: {k: v for k, v in o.items() if k != "cache_control"}
    )


def assistant_steps(body):
    return [m for m in body["messages"] if m.get("role") == "assistant" and isinstance(m.get("content"), list)]


def test_every_step_and_the_next_turn_send_claudes_thinking_back(app_for):
    result = run_two_turns(app_for, "anthropic", token=TOKEN, warm=True)
    requests = result["requests"]
    assert [r.get("refused") for r in requests if r.get("refused")] == []
    assert len(requests) == 4, [r["path"] for r in requests]
    # Within the turn Claude Code's own query carries each step's thinking; the next turn goes on
    # in the session the first one ended in, with every step's thinking where Claude wrote it.
    assert [sent_back(r) for r in requests] == [
        [],
        ["sig-1"],
        ["sig-1", "sig-2"],
        ["sig-1", "sig-2", "sig-3"],
    ]
    shapes = [[b["type"] for b in m["content"]] for m in assistant_steps(requests[3]["body"])]
    assert shapes == [["thinking", "tool_use"], ["thinking", "tool_use"], ["thinking", "text"]]
    # The second turn starts with the first turn's messages exactly as they were sent: the prefix
    # the thinking is bound to, and the one the prompt cache keys on.
    first_turn = plain(requests[2]["body"]["messages"])
    second_turn = plain(requests[3]["body"]["messages"])
    assert second_turn[: len(first_turn)] == first_turn
    assert "And tomorrow?" in json.dumps(second_turn[len(first_turn) :])
    # The thread holds every step's value on the step's own message, in OpenBot's one format.
    steps = [m for m in result["first"] if m.get("role") == "assistant"]
    assert len(steps) == 3
    for message in steps:
        value = read_artefact(message.get("encryptedValue"))
        assert value is not None and value["family"] == "anthropic", message
        assert [label(p.get("signature")) for p in value["parts"] if p["type"] == "thinking"]
    # And no value is ever quoted back to the model as text.
    assert all("openbot.reasoning" not in json.dumps(r["body"]) for r in requests)


def test_a_turn_after_an_edit_is_replayed_from_the_thread(app_for):
    """The session goes on only while it holds the thread. A person who edits an earlier message
    gets a turn answered from the thread as it now is, never from a session that holds the old
    words; so does a turn that reaches another process."""
    with fake_reasoning_provider() as (base, requests):
        with TestClient(app_for(reasoning_environment("anthropic", base))) as client:
            first = turn(client, "edited", [ASKED])
            edited = [{**ASKED, "content": "What is the weather in Cusco?"}, *first[1:], FOLLOW_UP]
            turn(client, "edited", edited)
    last = requests[-1]["body"]["messages"]
    assert assistant_steps(requests[-1]["body"]) == []
    assert "Cusco" in json.dumps(last) and "Continue this conversation" in json.dumps(last)


def gpt_step(message_id, words):
    """A step another engine answered on GPT, as the thread holds it: its words, and its reasoning
    item as OpenBot's format carries it (family `responses`), which only OpenAI may be sent."""
    value = artefact(
        "responses",
        "gpt-6.1-sol",
        [{"type": "reasoning", "id": "rs_gpt", "summary": [], "encrypted_content": GPT_REASONING}],
    )
    return {"id": message_id, "role": "assistant", "content": words, "encryptedValue": value}


GPT_REASONING = "Z3B0LXJlYXNvbmluZy1vbmx5LW9wZW5haS1yZWFkcy10aGlz"


def test_switching_claude_models_keeps_sending_the_thinking(app_for):
    """Anthropic: on a switch between Claude models, keep sending the whole conversation, thinking
    included; the API drops what the new model can't read, with no error and no bill, and reads it
    again on the switch back (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking,
    "Switch models and back"). Opus 5.5, then Sonnet 5.5, then Opus 5.5 again."""
    steps = [{"call": True}, {"text": "Rain in Lima."}, {"text": "Dry tomorrow."}, {"text": "Warm on Sunday."}]
    with fake_reasoning_provider(steps) as (base, requests):
        with TestClient(app_for(reasoning_environment("anthropic", base))) as client:
            first = turn(client, "switch", [ASKED], model="claude-opus-5-5")
            second = turn(client, "switch", [*first, FOLLOW_UP], model="claude-sonnet-5-5")
            third = turn(
                client,
                "switch",
                [*second, {"id": "u3", "role": "user", "content": "And on Sunday?"}],
                model="claude-opus-5-5",
            )
    assert [r.get("refused") for r in requests if r.get("refused")] == []
    assert third[-1]["role"] == "assistant" and third[-1]["content"] == "Warm on Sunday."
    assert [r["body"]["model"] for r in requests] == ["claude-opus-5-5", "claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-5-5"]
    # The session keeps every block, so none is lost for good: back on Opus, Opus's own blocks go
    # back again. Claude Code itself leaves another Claude model's blocks out of each request (here
    # Opus's on Sonnet's request, which Sonnet 5.5 can't read anyway, and Sonnet's on Opus's).
    assert [sent_back(r) for r in requests] == [[], ["sig-1"], [], ["sig-1", "sig-2"]]


def test_another_providers_reasoning_never_reaches_claude(app_for):
    """A thread holding a GPT step's reasoning, from another engine, reaches this Bot: nothing of it
    is sent to Claude (AG-UI: an encrypted value goes to the producer that issued it and no other),
    and Claude answers."""
    thread = [ASKED, gpt_step("gpt-1", "Light rain in Lima today."), FOLLOW_UP]
    with fake_reasoning_provider([{"text": "Dry tomorrow."}]) as (base, requests):
        with TestClient(app_for(reasoning_environment("anthropic", base))) as client:
            after = turn(client, "foreign", thread)
    assert after[-1]["content"] == "Dry tomorrow."
    sent = json.dumps([r["body"] for r in requests])
    assert GPT_REASONING not in sent and "openbot.reasoning" not in sent and "rs_gpt" not in sent
    # Its words are the conversation's, and reach Claude as such.
    assert "Light rain in Lima today." in sent


def test_claude_after_another_providers_turn_keeps_its_own_thinking(app_for):
    """Claude, then GPT on another engine, then Claude: Anthropic says another provider's turn goes
    at the end and leaves Claude's earlier thinking valid ("A turn from another provider's model").
    The next Claude turn goes on in Claude's own session, its blocks sent back, the GPT turn after
    them as conversation, and nothing of GPT's reasoning sent."""
    steps = [{"call": True}, {"text": "Rain in Lima."}, {"text": "Warm on Sunday."}]
    with fake_reasoning_provider(steps) as (base, requests):
        with TestClient(app_for(reasoning_environment("anthropic", base))) as client:
            first = turn(client, "between", [ASKED])
            elsewhere = [*first, FOLLOW_UP, gpt_step("gpt-2", "Dry tomorrow, says GPT.")]
            after = turn(client, "between", [*elsewhere, {"id": "u3", "role": "user", "content": "And on Sunday?"}])
    assert [r.get("refused") for r in requests if r.get("refused")] == []
    assert after[-1]["content"] == "Warm on Sunday."
    last = requests[-1]
    assert sent_back(last) == ["sig-1", "sig-2"]
    # The first turn's messages go first, exactly as Claude Code sent them: the blocks stay valid.
    assert plain(last["body"]["messages"])[: len(requests[1]["body"]["messages"])] == plain(requests[1]["body"]["messages"])
    sent = json.dumps(last["body"])
    assert "Dry tomorrow, says GPT." in sent
    assert GPT_REASONING not in sent and "openbot.reasoning" not in sent


@pytest.fixture
def refusing_model():
    """A Messages API on a model that refuses a thinking block whose prefix changed, as Claude Fable
    5.2 and Mythos 5.1 and 5.2 do (400, "bound to a different conversation";
    https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks). Its
    first answer calls the weather tool with a signed thinking block, its second answers in words;
    in the second turn it refuses any request that sends a thinking block back."""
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
            weather = next((t["name"] for t in body.get("tools") or [] if str(t.get("name")).endswith("get_weather")), None)
            if weather is None:
                blocks = [{"type": "text", "text": "Weather in Lima"}]
            else:
                asked.append(body)
                sent = json.dumps(body["messages"])
                carried = [
                    (at, place)
                    for at, message in enumerate(body["messages"])
                    if message.get("role") == "assistant" and isinstance(message.get("content"), list)
                    for place, block in enumerate(message["content"])
                    if block.get("type") == "thinking"
                ]
                if carried and "And tomorrow?" in sent:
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
                    blocks = [{"type": "text", "text": "Rain in Lima." if "And tomorrow?" not in sent else "Dry tomorrow."}]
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
    """Where the model refuses a thinking block sent back, the turn still ends in an answer: Claude
    Code sends the request again without it, and the person never sees the refusal."""
    base, asked = refusing_model
    with TestClient(app_for({"ANTHROPIC_API_KEY": "contract-key", "ANTHROPIC_BASE_URL": base})) as client:
        first = turn(client, "refused", [ASKED], model="claude-fable-5-2")
        second = turn(client, "refused", [*first, FOLLOW_UP], model="claude-fable-5-2")
    assert second[-1]["role"] == "assistant" and "Dry tomorrow." in second[-1]["content"]
    turn_two = [body for body in asked if "And tomorrow?" in json.dumps(body["messages"])]
    # The thinking went back first, and the request that answered was sent without it.
    assert "thinking" in json.dumps(turn_two[0]["messages"])
    assert "thinking" not in json.dumps(turn_two[-1]["messages"])

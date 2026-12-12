"""No sampling setting a Claude model refuses ever leaves Claude Code, as this harness runs it.

Claude 4.7 and later refuse `temperature`, `top_p` and `top_k` with a 400 ("`temperature` is
deprecated for this model."), and on API version 2026-10-21 any Claude model refuses any of them. A
framework can send one on its own (Agno sent 0.7 on every call, 12 Dec 2026). This harness sets
none; these run the real Claude Code it ships, on both of its routes (a Claude Agent SDK Bot, and
the model of a built-in Bot on a Claude plan), against a local Messages API that refuses a sampling
setting the shared model-call table (`sampling_to_drop`) says the model refuses, in Anthropic's own
words, under the `anthropic-version` each request was sent with.
"""

import asyncio
import importlib
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "shared"))
from model_call_policy import sampling_to_drop  # noqa: E402

TOKEN = "valid-test-token"
REPLY = "hello"


def _events(model):
    lines = [
        {
            "type": "message_start",
            "message": {
                "id": "msg_sampling",
                "type": "message",
                "role": "assistant",
                "model": model,
                "content": [],
                "stop_reason": None,
                "stop_sequence": None,
                "usage": {"input_tokens": 10, "output_tokens": 1},
            },
        },
        {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": REPLY}},
        {"type": "content_block_stop", "index": 0},
        {
            "type": "message_delta",
            "delta": {"stop_reason": "end_turn", "stop_sequence": None},
            "usage": {"output_tokens": 1},
        },
        {"type": "message_stop"},
    ]
    return "".join(f"event: {line['type']}\ndata: {json.dumps(line)}\n\n" for line in lines)


@pytest.fixture
def messages_api():
    """A local Messages API that refuses a sampling setting as Anthropic does, and keeps each
    request with the API version it was sent under."""
    asked = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _send(self, status, payload, content_type):
            self.send_response(status)
            self.send_header("content-type", content_type)
            self.send_header("content-length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
            if not self.path.startswith("/v1/messages") or "count_tokens" in self.path:
                self._send(404, b"{}", "application/json")
                return
            version = self.headers.get("anthropic-version")
            model = body.get("model", "claude-test")
            asked.append({"body": body, "version": version})
            refused = sampling_to_drop(model, body, version)
            if refused:
                error = {
                    "type": "error",
                    "error": {
                        "type": "invalid_request_error",
                        "message": f"`{refused[0]}` is deprecated for this model.",
                    },
                }
                self._send(400, json.dumps(error).encode(), "application/json")
                return
            if body.get("stream"):
                self._send(200, _events(model).encode(), "text/event-stream")
                return
            message = {
                "id": "msg_sampling",
                "type": "message",
                "role": "assistant",
                "model": model,
                "content": [{"type": "text", "text": REPLY}],
                "stop_reason": "end_turn",
                "stop_sequence": None,
                "usage": {"input_tokens": 10, "output_tokens": 1},
            }
            self._send(200, json.dumps(message).encode(), "application/json")

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}", asked
    finally:
        server.shutdown()
        server.server_close()


@pytest.fixture
def app(monkeypatch, tmp_path, messages_api):
    url, _ = messages_api
    monkeypatch.setenv("ANTHROPIC_API_KEY", "synthetic-test-key")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", url)
    monkeypatch.delenv("CLAUDE_CODE_OAUTH_TOKEN", raising=False)
    monkeypatch.setenv("CLAUDE_CODE_MAX_RETRIES", "0")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / ".claude"))
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    from src import main

    return importlib.reload(main).app


def _run(app, path, body):
    async def send():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://harness", timeout=120
        ) as client:
            return await client.post(
                path,
                headers={"x-openbot-agent-token": TOKEN, "accept": "text/event-stream"},
                json=body,
            )

    response = asyncio.run(send())
    assert response.status_code == 200
    events = [
        json.loads(line.removeprefix("data: "))
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]
    assert [event for event in events if event["type"] == "RUN_ERROR"] == []
    return "".join(event["delta"] for event in events if event["type"] == "TEXT_MESSAGE_CONTENT")


ROUTES = {
    "a Claude Agent SDK Bot": (
        "/",
        lambda model: {
            "threadId": "thread-sampling",
            "runId": "run-sampling",
            "state": {},
            "messages": [{"id": "m1", "role": "user", "content": "Say hello"}],
            "tools": [],
            "context": [],
            "forwardedProps": {"openbotModel": {"model": model}},
        },
    ),
    "a built-in Bot's model on a Claude plan": (
        "/model",
        lambda model: {
            "threadId": "b" * 64,
            "runId": "run-sampling",
            "state": None,
            "messages": [{"id": "m1", "role": "user", "content": "Say hello"}],
            "tools": [],
            "context": [{"description": "Built-in Bot instructions", "value": "You are Test Bot."}],
            "forwardedProps": {
                "openbotModelOnly": True,
                "openbotBotId": "personal-assistant",
                "openbotModel": {"model": model},
            },
        },
    ),
}


@pytest.mark.parametrize("route", list(ROUTES))
@pytest.mark.parametrize("model", ["claude-sonnet-5-5", "claude-opus-6"])
def test_claude_code_sends_no_sampling_its_model_refuses(app, messages_api, route, model):
    _, asked = messages_api
    path, body = ROUTES[route]

    answer = _run(app, path, body(model))

    assert answer == REPLY
    assert asked
    for request in asked:
        assert sampling_to_drop(request["body"].get("model"), request["body"], request["version"]) == []
